"""Recheck Hackathon winner retrieval for all successful live test profiles."""
import asyncio
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.config import settings
from app.llm.contracts import AnalyzerOutput
from app.pipeline import corpus_search
from app.pipeline.embedder import encode


async def main():
    root = Path(__file__).resolve().parents[1]
    latest = {}
    for line in (root / 'retrieval_audit.jsonl').read_text().splitlines():
        item = json.loads(line)
        latest[(item['label'], item['mode'])] = item
    cases = [r for r in latest.values() if r.get('audit_version') == 4 and r.get('success')
             and r['mode'] == 'hackathon'][:10]
    assert len(cases) >= 10, f'Only {len(cases)} successful Hackathon profiles are available'
    profiles = [AnalyzerOutput.model_validate(r['profile']) for r in cases]
    vectors = encode([p.core_workflow + ' ' + p.problem for p in profiles])
    report = []
    for case, profile, vector in zip(cases, profiles, vectors):
        winners = await corpus_search.search(profile, vector, settings.embedding_model, theme=case['track'])
        assert winners, f"No corpus winners for {case['label']}"
        assert len(winners) <= 12
        row = {'label': case['label'], 'query': corpus_search.lexical_query(profile),
               'winners': len(winners), 'top_titles': [x['title'] for x in winners[:3]],
               'top_candidates': [{'title': x['title'], 'url': x['submission_url'],
                                   'overview': (x.get('overview') or '')[:300]}
                                  for x in winners[:3]],
               'top_scores': [round(float(x['score']), 4) for x in winners[:3]]}
        report.append(row)
        print(json.dumps(row), flush=True)
    (root / 'corpus_audit.json').write_text(json.dumps(report, indent=2) + '\n')
    print('TARGET_MET', len(report), 'Hackathon corpus cases', flush=True)


if __name__ == '__main__':
    asyncio.run(main())
