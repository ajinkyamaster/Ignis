"""Guest-only API contract; no database or model provider calls."""
import unittest
import sys
from pathlib import Path
from unittest.mock import AsyncMock, patch

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.main import app
from app.llm.contracts import AnalyzerOutput, NumberedFeature


class GuestApiTests(unittest.IsolatedAsyncioTestCase):
    async def test_profile_is_open_and_account_routes_are_absent(self):
        profile = AnalyzerOutput(
            problem='Organize lecture material', target_users='Students',
            core_workflow='lecture → transcription → notes',
            features=[NumberedFeature(id=1, name='Transcription', description='Convert speech to text')],
            synonyms=['lecture'],
            github_queries=['lecture transcript', 'speech study', 'video notes', 'audio transcription'],
        )
        with patch('app.main.charge', new_callable=AsyncMock) as charge, \
             patch('app.main.analyze', new_callable=AsyncMock, return_value=profile) as analyze:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                         base_url='http://test') as client:
                response = await client.post('/api/profile', json={
                    'idea': 'An app that transcribes lectures into notes', 'mode': 'normal'})
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.json()['problem'], profile.problem)
                self.assertEqual((await client.get('/api/history')).status_code, 404)
                self.assertEqual((await client.post('/api/auth/google', json={})).status_code, 404)
                self.assertEqual((await client.delete('/api/account')).status_code, 404)
        charge.assert_awaited_once()
        analyze.assert_awaited_once()
