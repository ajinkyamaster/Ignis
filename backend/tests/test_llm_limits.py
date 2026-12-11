"""Verify cache hits save provider requests and limits fail closed."""
import sys
import unittest
from dataclasses import replace
from pathlib import Path
from unittest.mock import AsyncMock, patch

import httpx
from pydantic import BaseModel

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.config import settings
from app.llm import limits, router
from app.main import app
from app.llm.contracts import AnalyzerOutput, NumberedFeature


class SampleOutput(BaseModel):
    value: int


class LimitTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        limits.role_cache.items.clear()
        limits.role_cache.bytes = 0
        limits.daily_call_budget.day = None
        limits.daily_call_budget.used = 0
        limits.job_capacity.active = 0

    async def test_validated_cache_hit_avoids_call_and_budget(self):
        calls = []
        def respond(request):
            calls.append(request)
            return httpx.Response(200, json={'choices': [{'message': {'content': '{"value":7}'}}]})
        client_class = httpx.AsyncClient
        config = replace(settings, groq_key='test', gemini_key='', llm_daily_call_budget=1)
        with patch.object(router, 'settings', config), patch.object(limits, 'settings', config), \
             patch.object(httpx, 'AsyncClient', side_effect=lambda **kwargs: client_class(transport=httpx.MockTransport(respond), **kwargs)):
            first = await router.structured('analyzer', 'system', {'idea': 'one'}, SampleOutput)
            first.value = 99
            second = await router.structured('analyzer', 'system', {'idea': 'one'}, SampleOutput)
            self.assertEqual(second.value, 7)
            self.assertEqual(len(calls), 1)
            self.assertEqual(limits.daily_call_budget.used, 1)
            with self.assertRaises(limits.LLMBudgetExceeded):
                await router.structured('analyzer', 'system', {'idea': 'two'}, SampleOutput)
            self.assertEqual(len(calls), 1)

    async def test_capacity_rejects_before_quota_or_provider(self):
        config = replace(settings, max_concurrent_jobs=1)
        with patch.object(limits, 'settings', config), \
             patch('app.main.charge', new_callable=AsyncMock) as charge:
            self.assertTrue(limits.job_capacity.acquire())
            try:
                async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
                    response = await client.post('/api/profile', json={
                        'idea': 'A long enough project idea to profile', 'mode': 'normal'})
                self.assertEqual(response.status_code, 429)
                charge.assert_not_awaited()
            finally:
                limits.job_capacity.release()

    async def test_format_fallback_counts_two_outbound_requests(self):
        calls = []
        def respond(request):
            calls.append(request)
            if len(calls) == 1:
                return httpx.Response(400, json={'error': 'response_format unsupported'})
            return httpx.Response(200, json={'choices': [{'message': {'content': '{"value":8}'}}]})
        client_class = httpx.AsyncClient
        config = replace(settings, groq_key='test', gemini_key='', llm_daily_call_budget=2)
        with patch.object(router, 'settings', config), patch.object(limits, 'settings', config), \
             patch.object(httpx, 'AsyncClient', side_effect=lambda **kwargs: client_class(transport=httpx.MockTransport(respond), **kwargs)):
            result = await router.structured('analyzer', 'system', {'idea': 'fallback'}, SampleOutput)
            self.assertEqual(result.value, 8)
            self.assertEqual(limits.daily_call_budget.used, 2)
            self.assertEqual(len(calls), 2)

    async def test_stream_releases_capacity_after_completion(self):
        profile = AnalyzerOutput(
            problem='Organize lectures', target_users='Students',
            core_workflow='lecture → transcription → notes',
            features=[NumberedFeature(id=1, name='Transcription', description='Convert speech to text')],
            synonyms=['lecture'],
            github_queries=['lecture transcript', 'speech study', 'video notes', 'audio transcription'],
        )
        with patch('app.main.charge', new_callable=AsyncMock), \
             patch('app.main.analyze', new_callable=AsyncMock, return_value=profile):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
                response = await client.post('/api/profile/stream', json={
                    'idea': 'An app that transcribes lectures into notes', 'mode': 'normal'})
        self.assertEqual(response.status_code, 200)
        self.assertIn('event: profile_complete', response.text)
        self.assertEqual(limits.job_capacity.active, 0)

    async def test_stream_releases_capacity_after_budget_error(self):
        with patch('app.main.charge', new_callable=AsyncMock), \
             patch('app.main.refund', new_callable=AsyncMock), \
             patch('app.main.analyze', new_callable=AsyncMock,
                   side_effect=limits.LLMBudgetExceeded('Shared budget exhausted')):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
                response = await client.post('/api/profile/stream', json={
                    'idea': 'An app that transcribes lectures into notes', 'mode': 'normal'})
        self.assertIn('Shared budget exhausted', response.text)
        self.assertEqual(limits.job_capacity.active, 0)

    def test_cache_bounds_and_expiry(self):
        config = replace(settings, llm_cache_entries=1, llm_cache_mb=1, llm_cache_ttl_seconds=1)
        cache = limits.RoleCache()
        with patch.object(limits, 'settings', config):
            cache.put('first', SampleOutput(value=1))
            cache.put('second', SampleOutput(value=2))
            self.assertIsNone(cache.get('first'))
            self.assertEqual(cache.get('second').value, 2)
            with patch.object(limits.time, 'monotonic', return_value=10**12):
                self.assertIsNone(cache.get('second'))
