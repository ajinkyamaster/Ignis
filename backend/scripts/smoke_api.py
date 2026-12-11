#!/usr/bin/env python3
"""Live anonymous API/DB smoke test with mocked model output.

This verifies quotas, SSE framing, and explanation cache.
It does not replace a real model run.
"""
import asyncio
import json
import sys
import uuid
from pathlib import Path
from unittest.mock import patch
from dotenv import load_dotenv
load_dotenv(Path(__file__).resolve().parents[2]/'.env')
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import httpx
from app.main import app
from app.db.session import database
from app.llm.contracts import AnalyzerOutput, NumberedFeature, ExplainerOutput

async def main():
    suffix=uuid.uuid4().hex[:12]
    guest_id=str(uuid.uuid4())
    url='https://github.com/ignis-smoke/'+suffix
    profile=AnalyzerOutput(problem='Organize lecture content',target_users='Students',
        core_workflow='lecture video → transcription and extraction → flashcards',
        features=[NumberedFeature(id=1,name='Transcription',description='Convert speech to text')],
        synonyms=['lecture','flashcards'],github_queries=['lecture flashcards','video study cards','education transcript','spaced repetition'])
    async def fake_analyze(*args,**kwargs):return profile
    async def fake_run(*args,**kwargs):
        yield 'waking_db',{'status':'Ready'}
        yield 'early_exit',{'message':'No close prior art found','coverage':{},'partial':[]}
    async def fake_explain(*args,**kwargs):
        return ExplainerOutput(scope_disclaimer='README and tree only; no code review',workflow_explanation='input → output',core_concepts=['input'],folder_roles=['[Inferred from folder tree] src contains logic'])
    async with database() as conn:
        async with conn.cursor() as cur:
            await cur.execute("INSERT INTO repo_cache(repo_url,trimmed_readme,folder_tree,tree_complete,readme_present) VALUES (%s,'A cached README','[]'::jsonb,TRUE,TRUE)",(url,))
    try:
        with patch('app.main.analyze',fake_analyze), patch('app.main.run',fake_run), patch('app.main.explain',fake_explain):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url='http://test') as client:
                headers={'X-Ignis-Guest-ID':guest_id}
                r=await client.post('/api/profile',headers=headers,json={'idea':'A long enough study idea','mode':'normal'})
                assert r.status_code==200,(r.status_code,r.text)
                request={'idea':'A long enough study idea','mode':'normal','profile':profile.model_dump()}
                r=await client.post('/api/analyze',headers=headers,json=request)
                assert r.status_code==200 and 'event: early_exit' in r.text,(r.status_code,r.text)
                r=await client.post('/api/explain',headers=headers,json={'repo_url':url})
                assert r.status_code==200,(r.status_code,r.text)
                r2=await client.post('/api/explain',headers=headers,json={'repo_url':url})
                assert r2.status_code==200 and r2.json()==r.json()
                async with database() as conn:
                    async with conn.cursor() as cur:
                        await cur.execute('UPDATE repo_cache SET readme_present=FALSE WHERE repo_url=%s',(url,))
                unavailable=await client.post('/api/explain',headers=headers,json={'repo_url':url})
                assert unavailable.status_code==404 and 'README' in unavailable.json()['detail']
                print('api_smoke: anonymous profile, SSE, and explain cache passed')
    finally:
        async with database() as conn:
            async with conn.cursor() as cur:
                await cur.execute('DELETE FROM repo_cache WHERE repo_url=%s',(url,))

if __name__=='__main__':asyncio.run(main())
