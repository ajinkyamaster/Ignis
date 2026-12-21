"""Exercise auth, mode context, history, repeat, and quota failures without LLM calls."""
import asyncio
import hashlib
import itertools
import json
import sys
import uuid
from pathlib import Path
from unittest.mock import patch

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import app.main as main
from app.config import settings
from app.db.session import database, close_pool
from app.llm.contracts import AnalyzerOutput, ExplainerOutput, NumberedFeature
from app.llm.router import ModelUnavailable


def sse(body):
    out = []
    for block in body.split('\n\n'):
        lines = block.splitlines()
        name = next((line[7:] for line in lines if line.startswith('event: ')), None)
        data = next((line[6:] for line in lines if line.startswith('data: ')), None)
        if name and data:
            out.append((name, json.loads(data)))
    return out


async def run():
    prefix = 'ignis-final-' + uuid.uuid4().hex[:12]
    guest_ids = []
    observed_profiles = []
    observed_runs = []
    repo_url = f'https://github.com/{prefix}/sample'
    profile = AnalyzerOutput(
        problem='Organize lecture materials', target_users='Students',
        core_workflow='lecture recording → transcript extraction → study cards',
        features=[NumberedFeature(id=1, name='Transcript extraction', description='Convert speech to text')],
        synonyms=['lecture', 'transcript'],
        github_queries=['lecture transcript', 'speech study cards', 'video note taking', 'study transcript'],
    )

    async def fake_analyze(idea, mode, statement='', track='', *_):
        observed_profiles.append((idea, mode, statement, track))
        return profile

    async def fake_run(supplied, idea, mode, statement='', track=''):
        observed_runs.append((idea, mode, statement, track, supplied.model_dump()))
        yield 'candidates_screened', {'winners': 0, 'github': 0, 'screened': [], 'partial': []}
        yield 'complete', {
            'matrix': {'cards': [], 'counts': {1: 0}, 'uncovered_features': ['Transcript extraction']},
            'verdict': {'verdict_direction': 'Proceed', 'crowdedness_summary': f'Reviewed case: {idea}',
                        'addon_clusters': [], 'differentiation_strategy': []},
            'coverage': {}, 'partial': [],
        }

    def fake_verify(token, request, audience):
        return {'sub': prefix + '-' + token}

    transport = httpx.ASGITransport(app=main.app, raise_app_exceptions=False)
    cases = list(itertools.product(('guest', 'signed'), ('normal', 'hackathon'),
                                   (False, True), (False, True), (False, True)))
    try:
        with patch.object(main.id_token, 'verify_oauth2_token', side_effect=fake_verify), \
             patch.object(main, 'analyze', side_effect=fake_analyze), \
             patch.object(main, 'run', side_effect=fake_run):
            async with httpx.AsyncClient(transport=transport, base_url='http://ignis.local', timeout=30) as client:
                for index, (auth, mode, repeated, has_statement, has_track) in enumerate(cases):
                    idea = ('A lecture study assistant with searchable notes.' if repeated else
                            f'A lecture study assistant with searchable notes, case {index}.')
                    statement = 'Help students retain difficult concepts' if has_statement else ''
                    track = 'Education' if has_track else ''
                    headers = ({'Authorization': f'Bearer case-{index}'} if auth == 'signed' else
                               {'X-Ignis-Guest-ID': str(uuid.uuid4())})
                    if auth == 'guest':
                        guest_ids.append(headers['X-Ignis-Guest-ID'])
                    request = {'idea': idea, 'mode': mode, 'problem_statement': statement, 'track': track}
                    before = len(observed_profiles)
                    response = await client.post('/api/profile/stream', json=request, headers=headers)
                    events = sse(response.text)
                    assert response.status_code == 200 and events[-1][0] == 'profile_complete', (index, response.text[:400])
                    assert len(observed_profiles) == before + 1
                    expected_context = (statement, track) if mode == 'hackathon' else ('', '')
                    assert observed_profiles[-1] == (idea, mode, *expected_context)
                    edited = {**profile.model_dump(), 'problem': f'Edited problem {index}'}
                    response = await client.post('/api/analyze', json={**request, 'profile': edited}, headers=headers)
                    events = sse(response.text)
                    assert response.status_code == 200 and events[-1][0] == 'complete', (index, response.text[:400])
                    assert observed_runs[-1][:4] == (idea, mode, *expected_context)
                    assert observed_runs[-1][4]['problem'] == f'Edited problem {index}'
                    history = await client.get('/api/history', headers=headers)
                    if auth == 'signed':
                        assert history.status_code == 200 and len(history.json()) == 1
                        assert history.json()[0]['idea'] == idea
                    else:
                        assert history.status_code == 401
                    if (index + 1) % 8 == 0:
                        print(f'scenario_matrix {index + 1}/32 passed', flush=True)

                # A second search for the identical idea still traverses both
                # API stages; a changed idea is sent verbatim, never templated.
                for auth in ('guest', 'signed'):
                    headers = ({'Authorization': 'Bearer reopened'} if auth == 'signed' else
                               {'X-Ignis-Guest-ID': str(uuid.uuid4())})
                    if auth == 'guest':
                        guest_ids.append(headers['X-Ignis-Guest-ID'])
                    request = {'idea': 'A repeated lecture study assistant.', 'mode': 'normal', 'profile': profile.model_dump()}
                    before = len(observed_runs)
                    for _ in range(2):
                        response = await client.post('/api/analyze', json=request, headers=headers)
                        assert sse(response.text)[-1][0] == 'complete'
                    assert len(observed_runs) == before + 2
                    history = await client.get('/api/history', headers=headers)
                    assert len(history.json()) == 2 if auth == 'signed' else history.status_code == 401

                # A bad token must not silently become a guest session.
                with patch.object(main.id_token, 'verify_oauth2_token', side_effect=ValueError('invalid')):
                    invalid = await client.get('/api/history', headers={'Authorization': 'Bearer invalid'})
                    assert invalid.status_code == 401

        failed_guest = str(uuid.uuid4())
        guest_ids.append(failed_guest)
        failure_headers = {'X-Ignis-Guest-ID': failed_guest}

        async def provider_unavailable(*_args, **_kwargs):
            raise ModelUnavailable('simulated provider outage')

        async def pipeline_unavailable(*_args, **_kwargs):
            raise ModelUnavailable('simulated provider outage')
            yield 'unreachable', {}

        async with database() as conn:
            async with conn.cursor() as cur:
                await cur.execute('''INSERT INTO repo_cache(repo_url, trimmed_readme, folder_tree,
                    tree_complete, readme_present) VALUES (%s, %s, '[]'::jsonb, TRUE, TRUE)''',
                    (repo_url, 'A repository about lecture notes.'))
        with patch.object(main, 'analyze', side_effect=provider_unavailable), \
             patch.object(main, 'run', side_effect=pipeline_unavailable), \
             patch.object(main, 'explain', side_effect=provider_unavailable):
            async with httpx.AsyncClient(transport=transport, base_url='http://ignis.local', timeout=30) as client:
                request = {'idea': 'A detailed lecture study assistant.', 'mode': 'normal'}
                direct_profile = await client.post('/api/profile', json=request, headers=failure_headers)
                streamed_profile = await client.post('/api/profile/stream', json=request, headers=failure_headers)
                failed_analysis = await client.post('/api/analyze', json={**request, 'profile': profile.model_dump()}, headers=failure_headers)
                direct_explain = await client.post('/api/explain', json={'repo_url': repo_url}, headers=failure_headers)
                streamed_explain = await client.post('/api/explain/stream', json={'repo_url': repo_url}, headers=failure_headers)
                assert direct_profile.status_code == direct_explain.status_code == 503
                assert sse(streamed_profile.text)[-1][0] == 'error'
                assert sse(failed_analysis.text)[-1][0] == 'error'
                assert sse(streamed_explain.text)[-1][0] == 'error'
        key = hashlib.sha256(failed_guest.encode()).hexdigest()
        async with database() as conn:
            async with conn.cursor() as cur:
                await cur.execute('''SELECT daily_profiles_used, daily_analyses_used, daily_explains_used
                    FROM guest_usage WHERE guest_key=%s''', (key,))
                usage = await cur.fetchone()
                assert tuple(usage.values()) == (0, 0, 0), usage
                await cur.execute('UPDATE guest_usage SET daily_profiles_used=%s WHERE guest_key=%s',
                                  (settings.analysis_daily_limit, key))
        with patch.object(main, 'analyze', side_effect=fake_analyze):
            async with httpx.AsyncClient(transport=transport, base_url='http://ignis.local', timeout=30) as client:
                limited = await client.post('/api/profile', json=request, headers=failure_headers)
                assert limited.status_code == 429

        report = {'scenario_cases': len(cases), 'auth_variants': ['guest', 'signed'],
                  'modes': ['normal', 'hackathon'], 'reopened_vs_unique': True,
                  'problem_statement_and_track_variants': True, 'edited_profile_forwarded': True,
                  'signed_history_only': True, 'invalid_token_rejected': True,
                  'provider_failure_refunds': True, 'daily_quota_enforced': True,
                  'llm_calls': 0}
        output = Path(__file__).resolve().parents[1] / 'final_audit_matrix.json'
        output.write_text(json.dumps(report, indent=2) + '\n')
        print(json.dumps(report), flush=True)
    finally:
        keys = [hashlib.sha256(value.encode()).hexdigest() for value in guest_ids]
        async with database() as conn:
            async with conn.cursor() as cur:
                await cur.execute('DELETE FROM repo_cache WHERE repo_url=%s', (repo_url,))
                await cur.execute('DELETE FROM user_accounts WHERE auth_subject_id LIKE %s', (prefix + '%',))
                await cur.execute('DELETE FROM guest_usage WHERE guest_key = ANY(%s)', (keys,))
        await close_pool()


if __name__ == '__main__':
    asyncio.run(run())
