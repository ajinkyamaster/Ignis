"""One real-provider end-to-end case with complete candidate evidence capture.

Run cases separately, allowing at least 120 seconds between completed cases.
Only Google ID-token verification is simulated for signed-in cases.
"""
import argparse
import asyncio
import hashlib
import json
import sys
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import app.main as main
import app.pipeline.orchestrator as orchestrator
from app.db.session import database, close_pool

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'final_live_audit'
SELF_RAG = ('Self-RAG (Inference-Time Adaptive Retrieval): an inquiry assistant that decides when facts need '
            'retrieval, rejects irrelevant passages, cites verified evidence, and critiques answer grounding.')
SELF_RAG_PROBLEM = ('Virtual assistants waste time retrieving simple answers and trust irrelevant handbook articles. '
                    'Build an assistant that retrieves external records only when needed and verifies every claim.')

CASES = {
    'lecture_guest_normal': {
        'idea': 'An app that converts lecture videos into searchable transcripts, summaries, flashcards, and spaced repetition reminders.',
        'mode': 'normal', 'auth': 'guest', 'group': 'lecture',
    },
    'lecture_guest_repeat': {
        'idea': 'An app that converts lecture videos into searchable transcripts, summaries, flashcards, and spaced repetition reminders.',
        'mode': 'normal', 'auth': 'guest', 'group': 'lecture', 'cleanup': True,
    },
    'selfrag_signed_full': {
        'idea': SELF_RAG, 'mode': 'hackathon', 'auth': 'signed', 'group': 'selfrag',
        'problem_statement': SELF_RAG_PROBLEM, 'track': 'AI/ML',
    },
    'selfrag_signed_no_context': {
        'idea': SELF_RAG, 'mode': 'hackathon', 'auth': 'signed', 'group': 'selfrag', 'cleanup': True,
    },
    'food_guest_hackathon': {
        'idea': 'A restaurant app that reads inventory scans, tracks food waste, predicts surplus, and matches safe excess food with local donation pickup volunteers.',
        'mode': 'hackathon', 'auth': 'guest', 'group': 'food', 'cleanup': True,
        'problem_statement': 'Restaurants discard edible food while local charities struggle to find timely donations.',
        'track': 'Sustainability',
    },
    'access_signed_normal': {
        'idea': 'A route planner that combines wheelchair accessibility reports with public transit and sidewalk data to suggest usable journeys.',
        'mode': 'normal', 'auth': 'signed', 'group': 'access', 'cleanup': True,
    },
}


def events_from_sse(body):
    events = []
    for block in body.split('\n\n'):
        lines = block.splitlines()
        name = next((line[7:] for line in lines if line.startswith('event: ')), None)
        data = next((line[6:] for line in lines if line.startswith('data: ')), None)
        if name and data:
            events.append((name, json.loads(data)))
    return events


async def run_case(name):
    case = CASES[name]
    OUT.mkdir(exist_ok=True)
    previous = OUT / ('lecture_guest_normal.json' if name == 'lecture_guest_repeat' else
                      'selfrag_signed_full.json' if name == 'selfrag_signed_no_context' else 'none')
    if name.endswith(('repeat', 'no_context')) and not previous.exists():
        raise RuntimeError(f'Run the paired first case before {name}')

    test_id = uuid.uuid5(uuid.NAMESPACE_URL, 'ignis-final-live-' + case['group'])
    subject = 'ignis-final-live-' + case['group']
    headers = ({'Authorization': 'Bearer final-audit'} if case['auth'] == 'signed' else
               {'X-Ignis-Guest-ID': str(test_id)})
    request = {'idea': case['idea'], 'mode': case['mode'],
               'problem_statement': case.get('problem_statement', ''), 'track': case.get('track', '')}
    reviewer_inputs = {}
    judgments = []
    github_calls = []
    corpus_calls = []
    real_review = orchestrator.review
    real_github = orchestrator.github_search.search
    real_corpus = orchestrator.corpus_search.search

    async def captured_review(profile, candidates):
        reviewer_inputs.update({candidate['candidate_id']: candidate for candidate in candidates})
        print(f'Reviewer call with {len(candidates)} candidates', flush=True)
        result = await real_review(profile, candidates)
        judgments.extend(item.model_dump() for item in result.judgments)
        return result

    async def captured_github(*args, **kwargs):
        repos, stats = await real_github(*args, **kwargs)
        github_calls.append({'stats': stats, 'repos': [{
            'name': repo.get('full_name'), 'url': repo.get('html_url'),
            'stars': repo.get('stargazers_count'), 'similarity': repo.get('similarity')}
            for repo in repos]})
        print(f'GitHub: {len(repos)} screened, {stats["api_calls"]} API calls, {stats["cache_hits"]} cache hits', flush=True)
        return repos, stats

    async def captured_corpus(*args, **kwargs):
        rows = await real_corpus(*args, **kwargs)
        corpus_calls.append([{'title': row.get('title'), 'url': row.get('submission_url'),
                              'score': float(row.get('score') or 0), 'overview': row.get('overview')}
                             for row in rows])
        print(f'Corpus: {len(rows)} screened winners', flush=True)
        return rows

    started = time.monotonic()
    artifact = {'case': name, 'request': request, 'auth': case['auth'],
                'signed_identity_verification': 'simulated Google verifier' if case['auth'] == 'signed' else None,
                'started_at': datetime.now(timezone.utc).isoformat()}
    try:
        with patch.object(main.id_token, 'verify_oauth2_token', return_value={'sub': subject}), \
             patch.object(orchestrator, 'review', side_effect=captured_review), \
             patch.object(orchestrator.github_search, 'search', side_effect=captured_github), \
             patch.object(orchestrator.corpus_search, 'search', side_effect=captured_corpus):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=main.app),
                                         base_url='http://ignis.local', timeout=600) as client:
                response = await client.post('/api/profile/stream', json=request, headers=headers)
                profile_events = events_from_sse(response.text)
                artifact['profile_events'] = profile_events
                if response.status_code != 200 or not profile_events or profile_events[-1][0] != 'profile_complete':
                    raise AssertionError(f'Profile failed: HTTP {response.status_code}, {profile_events[-1:]!r}')
                profile = profile_events[-1][1]
                artifact['profile'] = profile
                print('Analyzer:', len(profile['features']), 'features,', len(profile['github_queries']), 'queries', flush=True)
                response = await client.post('/api/analyze', json={**request, 'profile': profile}, headers=headers)
                events = events_from_sse(response.text)
                artifact['analysis_events'] = events
                artifact['reviewer_inputs'] = reviewer_inputs
                artifact['reviewer_judgments'] = judgments
                artifact['github_calls'] = github_calls
                artifact['corpus_calls'] = corpus_calls
                if response.status_code != 200 or not events:
                    raise AssertionError(f'Analysis failed: HTTP {response.status_code}')
                artifact['terminal'] = events[-1][0]
                if events[-1][0] != 'complete':
                    raise AssertionError(f'Analysis ended with {events[-1][0]}: {events[-1][1]}')
                result = events[-1][1]
                artifact['result'] = result
                cards = result['matrix']['cards']
                screened = next(payload for event, payload in events if event == 'candidates_screened')
                assert case['mode'] == 'hackathon' or screened['winners'] == 0
                usable = next(payload['usable'] for event, payload in events if event == 'evidence_fetch_finished')
                assert len(judgments) == len(reviewer_inputs) == usable
                assert len({judgment['candidate_id'] for judgment in judgments}) == len(judgments)
                assert len([card for card in cards if card['source'] == 'winner']) <= 10
                assert len([card for card in cards if card['source'] == 'github']) <= 5
                assert all(card['label'] in ('Strong', 'Related') for card in cards)
                for feature in profile['features']:
                    expected = sum(feature['id'] in card['covered_feature_ids'] for card in cards)
                    assert result['matrix']['counts'][str(feature['id'])] == expected
                artifact['source_coverage_complete'] = not bool(result['partial'])
                assert any(event == 'provider_call_succeeded' and payload['role'] == 'reviewer'
                           for event, payload in events)
                assert any(event == 'provider_call_succeeded' and payload['role'] == 'synthesizer'
                           for event, payload in events)
                history = await client.get('/api/history', headers=headers)
                if case['auth'] == 'signed':
                    assert history.status_code == 200 and any(row['idea'] == case['idea'] for row in history.json())
                    artifact['history_count'] = len(history.json())
                else:
                    assert history.status_code == 401
                    artifact['history_count'] = 0
                print('Complete:', len(cards), 'cards,', result['verdict']['verdict_direction'], flush=True)
    except Exception as exc:
        artifact['failure'] = f'{type(exc).__name__}: {str(exc)[:700]}'
        raise
    finally:
        artifact['elapsed_seconds'] = round(time.monotonic() - started, 2)
        (OUT / f'{name}.json').write_text(json.dumps(artifact, indent=2, default=str) + '\n')
        if case.get('cleanup'):
            async with database() as conn:
                async with conn.cursor() as cur:
                    if case['auth'] == 'signed':
                        await cur.execute('DELETE FROM user_accounts WHERE auth_subject_id=%s', (subject,))
                    else:
                        key = hashlib.sha256(str(test_id).encode()).hexdigest()
                        await cur.execute('DELETE FROM guest_usage WHERE guest_key=%s', (key,))
        await close_pool()
    print('Audit saved:', name, artifact['elapsed_seconds'], 'seconds', flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('case', choices=CASES)
    args = parser.parse_args()
    asyncio.run(run_case(args.case))
