"""Run real-provider Ignis API flow; only Google ID verification is simulated."""
import argparse
import asyncio
import json
import logging
import sys
import time
import uuid
from collections import Counter
from pathlib import Path
from unittest.mock import patch

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import app.main as main
import app.pipeline.orchestrator as orchestrator
from app.db.session import close_pool

IDEAS = {
    'normal': 'An app that converts lecture videos into searchable transcripts, summaries, flashcards, and spaced repetition reminders.',
    'hackathon': 'An app that turns recorded lecture videos into searchable transcripts, key concepts, flashcards, and spaced repetition study reminders.',
}


def events_from_sse(body: str) -> list[tuple[str, dict]]:
    events = []
    for block in body.split('\n\n'):
        lines = block.splitlines()
        name = next((line[7:] for line in lines if line.startswith('event: ')), None)
        data = next((line[6:] for line in lines if line.startswith('data: ')), None)
        if name and data:
            events.append((name, json.loads(data)))
    return events


async def audit(mode: str) -> None:
    logger = logging.getLogger('app.llm.router')
    if not any(getattr(handler, '_ignis_audit', False) for handler in logger.handlers):
        handler = logging.StreamHandler()
        handler._ignis_audit = True
        logger.addHandler(handler)
    logger.setLevel(logging.INFO)
    logger.propagate = False
    counts = Counter()
    durations = {}
    real_profile = main.analyze
    real_retry = orchestrator.analyze
    real_review = orchestrator.review
    real_synthesize = orchestrator.synthesize
    real_github = orchestrator.github_search.search
    real_corpus = orchestrator.corpus_search.search
    real_prepare = orchestrator.readme_prep.prepare

    async def timed(name, function, *args, **kwargs):
        start = time.monotonic()
        try:
            return await function(*args, **kwargs)
        finally:
            durations.setdefault(name, []).append(round(time.monotonic() - start, 2))

    async def profile_call(*args, **kwargs):
        counts['analyzer'] += 1
        return await timed('analyzer', real_profile, *args, **kwargs)

    async def retry_call(*args, **kwargs):
        counts['analyzer_retry'] += 1
        return await timed('analyzer_retry', real_retry, *args, **kwargs)

    async def review_call(*args, **kwargs):
        counts['reviewer'] += 1
        return await timed('reviewer', real_review, *args, **kwargs)

    async def synthesize_call(*args, **kwargs):
        counts['synthesizer'] += 1
        return await timed('synthesizer', real_synthesize, *args, **kwargs)

    async def github_call(*args, **kwargs):
        return await timed('github', real_github, *args, **kwargs)

    async def corpus_call(*args, **kwargs):
        return await timed('corpus', real_corpus, *args, **kwargs)

    async def prepare_call(*args, **kwargs):
        return await timed('readme', real_prepare, *args, **kwargs)

    subject = 'ignis-live-audit-' + uuid.uuid4().hex
    with patch.object(main.id_token, 'verify_oauth2_token', return_value={'sub': subject}), \
         patch.object(main, 'analyze', side_effect=profile_call), \
         patch.object(orchestrator, 'analyze', side_effect=retry_call), \
         patch.object(orchestrator, 'review', side_effect=review_call), \
         patch.object(orchestrator, 'synthesize', side_effect=synthesize_call), \
         patch.object(orchestrator.github_search, 'search', side_effect=github_call), \
         patch.object(orchestrator.corpus_search, 'search', side_effect=corpus_call), \
         patch.object(orchestrator.readme_prep, 'prepare', side_effect=prepare_call):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=main.app),
                                     base_url='http://ignis.local', timeout=180) as client:
            headers = {'Authorization': 'Bearer audit-token'}
            request = {'idea': IDEAS[mode], 'mode': mode,
                       'problem_statement': 'Help students retain lecture concepts' if mode == 'hackathon' else '',
                       'track': 'Education' if mode == 'hackathon' else ''}
            start = time.monotonic()
            try:
                profile_response = await client.post('/api/profile', json=request, headers=headers)
                assert profile_response.status_code == 200, profile_response.text[:400]
                profile = profile_response.json()
                assert [f['id'] for f in profile['features']] == list(range(1, len(profile['features']) + 1))
                assert 4 <= len(profile['github_queries']) <= 6
                response = await client.post('/api/analyze', json={**request, 'profile': profile}, headers=headers)
                assert response.status_code == 200, response.text[:400]
                events = events_from_sse(response.text)
                names = [name for name, _ in events]
                assert names[:2] == ['profile_ready', 'waking_db'], names
                assert names.index('embedding_started') < names.index('candidates_screened'), names
                assert names.index('candidates_screened') < names.index('evidence_fetch_started'), names
                assert names[-1] in ('complete', 'early_exit'), names
                assert 'error' not in names, events[-1]
                if names[-1] == 'complete':
                    result = events[-1][1]
                    cards = result['matrix']['cards']
                    assert sum(c['source'] == 'winner' for c in cards) <= (10 if mode == 'hackathon' else 0)
                    assert sum(c['source'] == 'github' for c in cards) <= 5
                    assert all(c['project'].get('evidence_excerpt') and c['project'].get('evidence_basis') for c in cards)
                    for feature in profile['features']:
                        actual = sum(feature['id'] in c['covered_feature_ids'] for c in cards)
                        assert result['matrix']['counts'][str(feature['id'])] == actual
                    assert 1 <= counts['reviewer'] <= 4 and counts['synthesizer'] == 1, counts
                    print('cards', dict(Counter(c['source'] for c in cards)),
                          'labels', dict(Counter(c['label'] for c in cards)),
                          'verdict', result['verdict']['verdict_direction'])
                    print('crowdedness', result['verdict']['crowdedness_summary'][:500])
                    print('strategy', result['verdict']['differentiation_strategy'][:3])
                    (Path(__file__).resolve().parents[1] / f'live_api_audit_{mode}.json').write_text(
                        json.dumps({'idea': request['idea'], 'profile': profile, 'result': result,
                                    'role_calls': dict(counts), 'durations': durations,
                                    'events': names,
                                    'elapsed_seconds': round(time.monotonic() - start, 2)}, indent=2, default=str) + '\n')
                    for card in cards[:5]:
                        print('card', card['id'], card['project'].get('title'), card['label'], card['confidence'],
                              'basis=', card['project'].get('evidence_basis'),
                              'reason=', card['reason'][:160],
                              'excerpt=', card['project']['evidence_excerpt'][:180])
                else:
                    assert 0 <= counts['reviewer'] <= 4 and counts['synthesizer'] == 0, counts
                    print('early_exit', events[-1][1]['message'])
                assert counts['analyzer'] == 1 and counts['analyzer_retry'] <= 1, counts
                print('mode', mode, 'events', names, 'role_calls', dict(counts),
                      'durations', durations,
                      'elapsed_seconds', round(time.monotonic() - start, 1))
            finally:
                deleted = await client.delete('/api/account', headers=headers)
                assert deleted.status_code == 200, deleted.text[:200]


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mode', choices=[*IDEAS, 'both'])
    args = parser.parse_args()
    async def main_audit():
        try:
            for mode in (IDEAS if args.mode == 'both' else [args.mode]):
                await audit(mode)
        finally:
            await close_pool()
    asyncio.run(main_audit())
