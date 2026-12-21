"""Check that a real Explainer provider call uses cached public README/tree and is reused."""
import asyncio
import argparse
import json
import logging
import sys
import uuid
from pathlib import Path
from unittest.mock import patch

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import app.main as main
from app.pipeline.readme_prep import cache_get


async def run(repo_url: str, out: str | None = None):
    context = await cache_get(repo_url)
    assert context, 'No cached README without an explanation is available'
    assert context['readme_present'] and context['explainer_json'] is None
    router_logger = logging.getLogger('app.llm.router')
    router_logger.addHandler(logging.StreamHandler())
    router_logger.setLevel(logging.INFO)
    router_logger.propagate = False
    count = 0
    provider_payload = None
    original = main.explain
    async def counted(payload):
        nonlocal count, provider_payload
        count += 1
        provider_payload = payload
        assert payload['repo_url'] == context['repo_url']
        assert payload['trimmed_readme']
        assert len(payload['folder_tree']) >= len(context['folder_tree'])
        return await original(payload)
    subject = 'ignis-explain-audit-' + uuid.uuid4().hex
    with patch.object(main.id_token, 'verify_oauth2_token', return_value={'sub': subject}), \
         patch.object(main, 'explain', side_effect=counted):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=main.app),
                                     base_url='http://ignis.local', timeout=90) as client:
            headers = {'Authorization': 'Bearer audit-token'}
            try:
                first = await client.post('/api/explain', json={'repo_url': context['repo_url']}, headers=headers)
                assert first.status_code == 200, first.text[:300]
                second = await client.post('/api/explain', json={'repo_url': context['repo_url']}, headers=headers)
                assert second.status_code == 200 and second.json() == first.json()
                assert count == 1
                answer = first.json()
                assert answer['workflow_explanation']
                assert 'cached README and folder tree' in answer['scope_disclaimer']
                assert all(x.startswith('[Inferred from folder tree]') for x in answer['folder_roles'])
                assert answer['repository_structure'] and answer['structure_complete']
                report = {'repo_url': context['repo_url'], 'llm_calls': count,
                          'second_request_cached': True,
                          'readme_characters': len(provider_payload['trimmed_readme']),
                          'tree_paths': len(answer['repository_structure']),
                          'answer': answer}
                if out:
                    Path(out).write_text(json.dumps(report, indent=2) + '\n')
                print(json.dumps({key: value for key, value in report.items() if key != 'answer'}))
            finally:
                deleted = await client.delete('/api/account', headers=headers)
                assert deleted.status_code == 200


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--repo', default='https://github.com/ahkamboh/agent-caption')
    parser.add_argument('--out')
    args = parser.parse_args()
    asyncio.run(run(args.repo, args.out))
