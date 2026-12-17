"""Independently recompute corpus FTS/vector RRF and compare with production ranking."""
import asyncio
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.config import settings
from app.db.session import database
from app.llm.contracts import AnalyzerOutput
from app.pipeline import corpus_search
from app.pipeline.orchestrator import retrieval_text
from app.pipeline.embedder import encode


async def main():
    path = Path(__file__).resolve().parents[1] / 'retrieval_audit.jsonl'
    records = [json.loads(line) for line in path.read_text().splitlines()]
    sample = next(row for row in records if row.get('success') and row['mode'] == 'normal')
    profile = AnalyzerOutput.model_validate(sample['profile'])
    vector = encode([retrieval_text(profile)])[0]
    actual = await corpus_search.search(profile, vector, settings.embedding_model)
    query = corpus_search.lexical_query(profile)
    vec = '[' + ','.join(f'{x:.6f}' for x in vector) + ']'
    async with database() as conn:
        async with conn.cursor() as cur:
            await cur.execute('''SELECT id, ts_rank_cd(search_vector, websearch_to_tsquery('english', %s)) *
                (1 + CASE WHEN to_tsvector('english', coalesce(title,'')) @@ websearch_to_tsquery('english', %s)
                 THEN .35 ELSE 0 END) AS rank
                FROM corpus_projects WHERE search_vector @@ websearch_to_tsquery('english', %s)
                AND hackathon_date >= CURRENT_DATE - INTERVAL '10 years'
                ORDER BY rank DESC, id ASC LIMIT 40''', (query, query, query))
            lexical = [dict(r) for r in await cur.fetchall()]
            await cur.execute('''SELECT id, 1 - (embedding <=> %s::vector) AS similarity
                FROM corpus_projects WHERE embedding IS NOT NULL AND embedding_model = %s
                AND hackathon_date >= CURRENT_DATE - INTERVAL '10 years'
                ORDER BY embedding <=> %s::vector LIMIT 40''', (vec, settings.embedding_model, vec))
            semantic = [dict(r) for r in await cur.fetchall()]
            ids = list({r['id'] for r in lexical + semantic})
            await cur.execute('''SELECT id, title, overview, hackathon_date >= CURRENT_DATE - INTERVAL '3 years' AS recent
                FROM corpus_projects WHERE id = ANY(%s)''', (ids,))
            metadata = {r['id']: dict(r) for r in await cur.fetchall()}
            recency = {key: row['recent'] for key, row in metadata.items()}
            await cur.execute('EXPLAIN (ANALYZE, FORMAT JSON) ' + corpus_search.SQL,
                              {'query': query, 'vector': vec, 'model': settings.embedding_model,
                               'platform': None, 'date_from': None, 'theme': None})
            explain = (await cur.fetchone())['QUERY PLAN'][0]
            plan = explain['Plan']
            await cur.execute("SELECT indexname FROM pg_indexes WHERE tablename='corpus_projects' AND (indexdef ILIKE '%using gin%' OR indexdef ILIKE '%using hnsw%')")
            available_indexes = [r['indexname'] for r in await cur.fetchall()]
    f_rank = {r['id']: i for i, r in enumerate(lexical, 1)}
    v_rank = {r['id']: i for i, r in enumerate(semantic, 1)}
    scores = {project_id: (1/(60 + f_rank[project_id]) if project_id in f_rank else 0)
              + (1/(60 + v_rank[project_id]) if project_id in v_rank else 0)
              for project_id in set(f_rank) | set(v_rank)}
    scores = {project_id: score * (1.05 if recency[project_id] else 1)
              for project_id, score in scores.items()}
    ranked = sorted(scores, key=lambda project_id: (-scores[project_id], project_id))[:24]
    expected = [r['id'] for r in corpus_search.distinct_projects([metadata[i] for i in ranked])]
    got = [r['id'] for r in actual]
    if got != expected:
        print('ranking_debug', json.dumps([{'id': project_id, 'fts_rank': f_rank.get(project_id),
            'vec_rank': v_rank.get(project_id), 'python_score': scores.get(project_id),
            'sql_score': float(next((r['score'] for r in actual if r['id'] == project_id), 0))}
            for project_id in dict.fromkeys(got + expected)], default=str), flush=True)
    assert got == expected, {'got': got, 'expected': expected}
    assert any(x in v_rank for x in got)
    def nodes(item):
        yield item.get('Node Type'), item.get('Index Name')
        for child in item.get('Plans', []):
            yield from nodes(child)
    used = [name for _, name in nodes(plan) if name]
    print(json.dumps({'idea': sample['label'], 'fts_hits': len(lexical), 'vector_hits': len(semantic),
                      'overlap': len(set(f_rank) & set(v_rank)), 'returned': len(got),
                      'exact_rank_match': True, 'query_ms': round(explain['Execution Time'], 2),
                      'indexes_in_plan': used, 'search_indexes_available': available_indexes,
                      'top_titles': [r['title'] for r in actual[:5]]}))


if __name__ == '__main__':
    asyncio.run(main())
