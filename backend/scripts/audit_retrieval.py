"""Run live, resumable Normal and Hackathon retrieval cases through Analyzer and both sources."""
import asyncio
import datetime as dt
import json
import logging
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.config import settings
from app.llm.contracts import AnalyzerOutput
from app.llm.roles.analyzer import analyze
from app.pipeline import corpus_search, github_search
from app.pipeline.embedder import encode
from app.pipeline.repo_url import norm_repo

IDEAS = [
    ('lecture study', 'An app that converts lecture videos into searchable transcripts, summaries, flashcards, and spaced repetition reminders.', 'Education'),
    ('food waste', 'A restaurant dashboard that tracks food waste from inventory scans and suggests nearby donation pickups.', 'Sustainability'),
    ('plant disease', 'A mobile app that identifies crop diseases from leaf photos and gives farmers treatment guidance.', 'Agriculture'),
    ('receipt budget', 'A personal finance app that scans receipts, categorizes purchases, and predicts monthly overspending.', 'Fintech'),
    ('sign language', 'A video app that recognizes sign language gestures and produces live text captions for conversations.', 'Accessibility'),
    ('disaster relief', 'A map that matches disaster relief volunteers with nearby requests for supplies and safe routes.', 'Social Good'),
    ('medication reminders', 'A mobile app that scans medication labels and schedules dose reminders for older adults.', 'Healthcare'),
    ('mental health journal', 'A private mood journal that detects trends in daily entries and suggests coping exercises.', 'Healthcare'),
    ('carbon footprint', 'An app that estimates a household carbon footprint from travel and energy use and suggests reductions.', 'Sustainability'),
    ('fake news', 'A browser extension that checks news claims against cited sources and explains conflicting evidence.', 'Media'),
    ('water quality', 'A dashboard that maps water quality sensor readings and alerts communities to unsafe local sources.', 'Climate'),
    ('accessible navigation', 'A route planner that combines wheelchair accessibility reports with transit and sidewalk data.', 'Accessibility'),
    ('weather alerts', 'A mobile app that combines live weather forecasts with location alerts for dangerous storms.', 'Climate'),
    ('expense tracker', 'An app that imports bank transactions, groups spending, and shows monthly budget trends.', 'Fintech'),
    ('traffic prediction', 'A map that predicts traffic congestion from road sensor data and suggests alternate routes.', 'Smart Cities'),
    ('air quality', 'A dashboard that maps air quality sensors and alerts residents when local pollution rises.', 'Climate'),
    ('fitness tracker', 'An app that combines smartwatch activity data with workout goals and weekly progress reports.', 'Health'),
]

OUTPUT = Path(__file__).resolve().parents[1] / 'retrieval_audit.jsonl'
AUDIT_VERSION = 4


async def one_case(label: str, idea: str, track: str, mode: str, old: dict | None) -> dict:
    if old and old.get('profile'):
        profile = AnalyzerOutput.model_validate(old['profile'])
    else:
        profile = await analyze(idea, mode, 'Improve access and outcomes for the target users' if mode == 'hackathon' else '', track if mode == 'hackathon' else '')
    vector = (await asyncio.to_thread(encode, [profile.core_workflow + ' ' + profile.problem]))[0]
    winners = await corpus_search.search(profile, vector, settings.embedding_model, theme=track if mode == 'hackathon' else None) if mode == 'hackathon' else []
    excluded = {n for n in (norm_repo(w.get('repo_url')) for w in winners) if n}
    async def run_queries(queries, max_terms=3):
        found, report = await github_search.search(queries, vector, excluded, max_terms=max_terms)
        for retry in range(3):
            if not report['partial']:
                break
            wait = max(2, github_search._cooldown_until - __import__('time').monotonic() + 1)
            print(f'{label}/{mode}: GitHub partial; retrying in {wait:.0f}s', flush=True)
            await asyncio.sleep(wait)
            found, report = await github_search.search(queries, vector, excluded, max_terms=max_terms)
        return found, report
    repos, stats = await run_queries(profile.github_queries)
    assert stats['query_terms'] == github_search.base_queries(profile.github_queries)
    assert stats['tiers_tried'][0] == 1000
    assert stats['tiers_tried'] == list(github_search.STEPS[:len(stats['tiers_tried'])])
    assert not stats['partial'], f'GitHub search partial: {stats}'
    retry_stats = None
    if len(repos) < 2:
        broadened = await analyze(idea, mode, 'Improve access and outcomes for the target users' if mode == 'hackathon' else '',
                                  track if mode == 'hackathon' else '', profile.github_queries)
        additional, retry_stats = await run_queries(broadened.github_queries, max_terms=2)
        assert not retry_stats['partial'], f'GitHub retry partial: {retry_stats}'
        known = {norm_repo(r['html_url']) for r in repos}
        repos = sorted(repos + [r for r in additional if norm_repo(r['html_url']) not in known],
                       key=lambda r: r['similarity'], reverse=True)[:8]
    assert len(repos) > 0, f'No GitHub matches after embedding cutoff: {stats}'
    if mode == 'hackathon':
        assert len(winners) > 0, 'No winner matches'
    oldest_push = dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=365*3+2)
    for repo in repos:
        assert not repo.get('fork') and not repo.get('archived')
        assert repo['stargazers_count'] >= 30
        assert float(repo['similarity']) >= settings.similarity_cutoff
        assert norm_repo(repo['html_url']) not in excluded
        assert dt.datetime.fromisoformat(repo['pushed_at'].replace('Z', '+00:00')) >= oldest_push
    return {'audit_version': AUDIT_VERSION, 'label': label, 'mode': mode, 'idea': idea, 'track': track, 'profile': profile.model_dump(),
            'winner_count': len(winners), 'winner_titles': [w['title'] for w in winners[:3]],
            'repo_count': len(repos), 'repo_names': [r['full_name'] for r in repos[:3]],
            'repo_similarities': [round(float(r['similarity']), 3) for r in repos[:3]],
            'github_stats': stats, 'github_retry_stats': retry_stats, 'success': True}


async def main():
    logging.getLogger('app.llm.router').setLevel(logging.WARNING)
    prior = {}
    if OUTPUT.exists():
        for line in OUTPUT.read_text().splitlines():
            item = json.loads(line)
            prior[(item['label'], item['mode'])] = item
    for label, idea, track in IDEAS:
        for mode in ('normal', 'hackathon'):
            old = prior.get((label, mode))
            if old and old.get('success') and old.get('audit_version') == AUDIT_VERSION:
                print(f'{label}/{mode}: cached successful audit', flush=True)
                continue
            if old and old.get('audit_version') == AUDIT_VERSION and not old.get('success'):
                print(f'{label}/{mode}: cached failed audit', flush=True)
                continue
            try:
                result = await one_case(label, idea, track, mode, old)
            except Exception as exc:
                result = {'audit_version': AUDIT_VERSION, 'label': label, 'mode': mode, 'idea': idea, 'track': track,
                          'profile': old.get('profile') if old else None,
                          'success': False, 'error': type(exc).__name__ + ': ' + str(exc)[:300]}
            with OUTPUT.open('a') as file:
                file.write(json.dumps(result, default=str) + '\n')
            prior[(label, mode)] = result
            print(f"{label}/{mode}: {'OK' if result['success'] else result['error']}"
                  + (f" winners={result['winner_count']} repos={result['repo_count']} stars={result['github_stats']['star_tier']} calls={result['github_stats']['api_calls']}" if result['success'] else ''), flush=True)
            counts = {m: sum(v.get('success') and v.get('audit_version') == AUDIT_VERSION and v['mode'] == m
                             for v in prior.values()) for m in ('normal', 'hackathon')}
            if min(counts.values()) >= 10:
                print('TARGET_MET', counts, flush=True)
                return
    counts = {m: sum(v.get('success') and v.get('audit_version') == AUDIT_VERSION and v['mode'] == m
                     for v in prior.values()) for m in ('normal', 'hackathon')}
    print('FINAL', counts, flush=True)
    if min(counts.values()) < 10:
        sys.exit(1)


if __name__ == '__main__':
    asyncio.run(main())
