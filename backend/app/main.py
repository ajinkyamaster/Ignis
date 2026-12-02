import json
import logging
import os
import uuid
import hashlib
import asyncio
from contextlib import asynccontextmanager
from collections.abc import Callable, Awaitable
from fastapi import FastAPI, Depends, HTTPException, Header, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from google.oauth2 import id_token
from google.auth.transport import requests as google_requests
from app.config import settings
from app.db.session import database, close_pool
from app.llm.contracts import AnalyzerOutput
from app.llm.roles.analyzer import analyze
from app.llm.roles.explainer import explain
from app.llm.router import provider_events, ModelUnavailable
from app.pipeline.orchestrator import run
from app.pipeline.readme_prep import cache_get, ensure_full_tree
from app.pipeline.github_search import norm_repo

@asynccontextmanager
async def lifespan(app: FastAPI):
    try:
        yield
    finally:
        await close_pool()


app = FastAPI(title='Ignis', version='1.0.0', lifespan=lifespan)
logger = logging.getLogger(__name__)

async def event_stream(job: Callable[[Callable[[str, dict], None]], Awaitable[None]]):
    queue: asyncio.Queue[tuple[str | None, dict]] = asyncio.Queue()
    def send(name: str, payload: dict) -> None:
        queue.put_nowait((name, payload))
    async def runner():
        token = provider_events.set(send)
        try:
            await job(send)
        except HTTPException as exc:
            send('error', {'message': str(exc.detail)})
        except ModelUnavailable:
            logger.exception('LLM providers unavailable')
            send('error', {'message': 'The model providers are temporarily unavailable or rate-limited. Please try again later.'})
        except Exception:
            logger.exception('Analysis failed')
            send('error', {'message': 'Analysis could not complete. Please try again.'})
        finally:
            provider_events.reset(token)
            queue.put_nowait((None, {}))
    task = asyncio.create_task(runner())
    try:
        while True:
            name, payload = await queue.get()
            if name is None:
                break
            yield f'event: {name}\ndata: {json.dumps(payload, default=str)}\n\n'
    finally:
        if not task.done():
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass

class ProfileRequest(BaseModel):
    idea: str = Field(min_length=10, max_length=5000)
    mode: str
    problem_statement: str = Field(default='', max_length=3000)
    track: str = Field(default='', max_length=300)

class AnalysisRequest(ProfileRequest):
    profile: AnalyzerOutput

class ExplainRequest(BaseModel):
    repo_url: str

def mode_context(request: ProfileRequest) -> tuple[str, str]:
    """Normal mode must ignore Hackathon-only fields, including stale UI state."""
    return (request.problem_statement, request.track) if request.mode == 'hackathon' else ('', '')

async def optional_account(authorization: str = Header(default='')):
    if not authorization.startswith('Bearer '):
        return None
    audience = os.getenv('GOOGLE_CLIENT_ID', '').strip()
    if not audience:
        raise HTTPException(503, 'GOOGLE_CLIENT_ID is not configured')
    try:
        claims = id_token.verify_oauth2_token(authorization[7:], google_requests.Request(), audience)
    except Exception:
        raise HTTPException(401, 'Invalid sign-in token')
    subject = claims['sub']
    async with database() as conn:
        async with conn.cursor() as cur:
            await cur.execute('''INSERT INTO user_accounts(id, auth_provider, auth_subject_id) VALUES (%s,'google',%s)
                ON CONFLICT(auth_subject_id) DO NOTHING''', (uuid.uuid4(), subject))
            await cur.execute('SELECT id FROM user_accounts WHERE auth_subject_id=%s', (subject,))
            return (await cur.fetchone())['id']

async def account(user_id=Depends(optional_account)):
    if user_id is None:
        raise HTTPException(401, 'Sign in required')
    return user_id

def guest_key(request: Request) -> str:
    guest_id = request.headers.get('X-Ignis-Guest-ID', '')
    try:
        guest_id = str(uuid.UUID(guest_id))
    except ValueError:
        guest_id = ''
    identity = guest_id or (request.client.host if request.client else 'unknown')
    return hashlib.sha256(identity.encode()).hexdigest()

async def charge(user_id, field: str, limit: int, request: Request):
    if field not in ('daily_profiles_used', 'daily_analyses_used', 'daily_explains_used'):
        raise ValueError('Invalid quota field')
    async with database() as conn:
        async with conn.cursor() as cur:
            if user_id is None:
                key = guest_key(request)
                await cur.execute('''INSERT INTO guest_usage(guest_key) VALUES (%s)
                    ON CONFLICT(guest_key) DO NOTHING''', (key,))
                await cur.execute('''UPDATE guest_usage SET daily_profiles_used=CASE WHEN quota_reset_date<CURRENT_DATE THEN 0 ELSE daily_profiles_used END,
                    daily_analyses_used=CASE WHEN quota_reset_date<CURRENT_DATE THEN 0 ELSE daily_analyses_used END,
                    daily_explains_used=CASE WHEN quota_reset_date<CURRENT_DATE THEN 0 ELSE daily_explains_used END,
                    quota_reset_date=CURRENT_DATE WHERE guest_key=%s''', (key,))
                await cur.execute(f'UPDATE guest_usage SET {field}={field}+1 WHERE guest_key=%s AND {field}<%s RETURNING guest_key', (key, limit))
                if not await cur.fetchone():
                    raise HTTPException(429, 'Daily quota reached')
                return
            await cur.execute('''UPDATE user_accounts SET daily_profiles_used=CASE WHEN quota_reset_date<CURRENT_DATE THEN 0 ELSE daily_profiles_used END,
                daily_analyses_used=CASE WHEN quota_reset_date<CURRENT_DATE THEN 0 ELSE daily_analyses_used END,
                daily_explains_used=CASE WHEN quota_reset_date<CURRENT_DATE THEN 0 ELSE daily_explains_used END,
                quota_reset_date=CURRENT_DATE WHERE id=%s''', (user_id,))
            await cur.execute(f'UPDATE user_accounts SET {field}={field}+1 WHERE id=%s AND {field}<%s RETURNING id', (user_id, limit))
            if not await cur.fetchone():
                raise HTTPException(429, 'Daily quota reached')

async def refund(user_id, field: str, request: Request):
    # An incomplete provider run should not spend a user's daily test allowance.
    if field not in ('daily_profiles_used', 'daily_analyses_used', 'daily_explains_used'):
        raise ValueError('Invalid quota field')
    async with database() as conn:
        async with conn.cursor() as cur:
            if user_id is None:
                await cur.execute(f'UPDATE guest_usage SET {field}=GREATEST(0,{field}-1) WHERE guest_key=%s',
                                  (guest_key(request),))
            else:
                await cur.execute(f'UPDATE user_accounts SET {field}=GREATEST(0,{field}-1) WHERE id=%s', (user_id,))

async def save_overview(user_id, request: 'AnalysisRequest', result: dict):
    cards = result['matrix']['cards']
    projects = [{'title': card['project'].get('title'),
                 'url': card['project'].get('submission_url') or card['project'].get('repo_url'),
                 'source': card['source'], 'label': card['label']}
                for card in cards[:5]]
    async with database() as conn:
        async with conn.cursor() as cur:
            await cur.execute('''INSERT INTO analysis_overviews
                (id, user_id, idea, mode, verdict_direction, crowdedness_summary, feature_counts, top_projects)
                VALUES (%s,%s,%s,%s,%s,%s,%s::jsonb,%s::jsonb)''',
                (uuid.uuid4(), user_id, request.idea, request.mode,
                 result['verdict']['verdict_direction'], result['verdict']['crowdedness_summary'],
                 json.dumps(result['matrix']['counts']), json.dumps(projects)))

@app.get('/api/health')
async def health():
    return {'status': 'ok'}

@app.post('/api/profile', response_model=AnalyzerOutput)
async def profile(request: ProfileRequest, http_request: Request, user_id=Depends(optional_account)):
    if request.mode not in ('hackathon', 'normal'):
        raise HTTPException(422, 'mode must be hackathon or normal')
    await charge(user_id, 'daily_profiles_used', settings.analysis_daily_limit, http_request)
    try:
        result = await analyze(request.idea, request.mode, *mode_context(request))
        return result
    except ModelUnavailable as exc:
        await refund(user_id, 'daily_profiles_used', http_request)
        raise HTTPException(503, 'The model providers are temporarily unavailable or rate-limited. Please try again later.') from exc
    except BaseException:
        await refund(user_id, 'daily_profiles_used', http_request)
        raise

@app.post('/api/profile/stream')
async def profile_stream(request: ProfileRequest, http_request: Request, user_id=Depends(optional_account)):
    if request.mode not in ('hackathon', 'normal'):
        raise HTTPException(422, 'mode must be hackathon or normal')
    await charge(user_id, 'daily_profiles_used', settings.analysis_daily_limit, http_request)
    async def job(send):
        completed = False
        try:
            send('profile_started', {'role': 'analyzer'})
            result = await analyze(request.idea, request.mode, *mode_context(request))
            send('profile_complete', result.model_dump())
            completed = True
        finally:
            if not completed:
                await refund(user_id, 'daily_profiles_used', http_request)
    return StreamingResponse(event_stream(job), media_type='text/event-stream', headers={'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no'})

@app.post('/api/analyze')
async def analysis(request: AnalysisRequest, http_request: Request, user_id=Depends(optional_account)):
    if request.mode not in ('hackathon', 'normal'):
        raise HTTPException(422, 'mode must be hackathon or normal')
    await charge(user_id, 'daily_analyses_used', settings.analysis_daily_limit, http_request)
    async def job(send):
        send('profile_ready', request.profile.model_dump())
        terminal = None
        problem_statement, track = mode_context(request)
        try:
            async for name, payload in run(request.profile, request.idea, request.mode, problem_statement, track):
                if name == 'complete' and user_id is not None:
                    try:
                        await save_overview(user_id, request, payload)
                    except Exception:
                        logger.exception('Could not save signed-in analysis overview')
                        payload.setdefault('partial', []).append('Analysis completed, but history could not be saved')
                if name in ('complete', 'early_exit', 'review_unavailable', 'synthesis_unavailable'):
                    terminal = name
                send(name, payload)
        finally:
            if terminal not in ('complete', 'early_exit'):
                try:
                    await refund(user_id, 'daily_analyses_used', http_request)
                except Exception:
                    logger.exception('Could not refund incomplete analysis quota')
    return StreamingResponse(event_stream(job), media_type='text/event-stream', headers={'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no'})

@app.post('/api/explain')
async def explanation(request: ExplainRequest, http_request: Request, user_id=Depends(optional_account)):
    url = norm_repo(request.repo_url)
    if not url:
        raise HTTPException(422, 'Valid GitHub repository URL required')
    cached = await cache_get(url)
    if not cached:
        raise HTTPException(404, 'Repository context is not cached; run analysis first')
    if not cached['readme_present']:
        raise HTTPException(404, 'A usable README is unavailable; only the submission overview was reviewed')
    cached = await ensure_full_tree(url, cached)
    if cached.get('explainer_json') and cached['explainer_json'].get('explainer_version') == 2:
        return cached['explainer_json']
    await charge(user_id, 'daily_explains_used', settings.explain_daily_limit, http_request)
    try:
        result = await explain({'repo_url': url, 'trimmed_readme': cached['trimmed_readme'], 'folder_tree': cached['folder_tree']})
        output = {**result.model_dump(), 'explainer_version': 2, 'repository_structure': cached['folder_tree'],
                  'structure_complete': bool(cached.get('tree_complete'))}
        async with database() as conn:
            async with conn.cursor() as cur:
                await cur.execute('UPDATE repo_cache SET explainer_json=%s::jsonb WHERE repo_url=%s', (json.dumps(output), url))
        return output
    except ModelUnavailable as exc:
        await refund(user_id, 'daily_explains_used', http_request)
        raise HTTPException(503, 'The model providers are temporarily unavailable or rate-limited. Please try again later.') from exc
    except BaseException:
        await refund(user_id, 'daily_explains_used', http_request)
        raise

@app.post('/api/explain/stream')
async def explanation_stream(request: ExplainRequest, http_request: Request, user_id=Depends(optional_account)):
    url = norm_repo(request.repo_url)
    if not url:
        raise HTTPException(422, 'Valid GitHub repository URL required')
    async def job(send):
        send('explain_started', {'repo_url': url})
        cached = await cache_get(url)
        if not cached:
            send('error', {'message': 'Repository context is not cached; run analysis first'})
            return
        if not cached['readme_present']:
            send('error', {'message': 'A usable README is unavailable; only the submission overview was reviewed'})
            return
        cached = await ensure_full_tree(url, cached)
        send('explain_context_ready', {'repository_structure': cached['folder_tree'],
                                       'structure_complete': bool(cached.get('tree_complete'))})
        if cached.get('explainer_json') and cached['explainer_json'].get('explainer_version') == 2:
            send('explain_cache_hit', {'repo_url': url})
            send('explain_complete', cached['explainer_json'])
            return
        await charge(user_id, 'daily_explains_used', settings.explain_daily_limit, http_request)
        completed = False
        try:
            result = await explain({'repo_url': url, 'trimmed_readme': cached['trimmed_readme'], 'folder_tree': cached['folder_tree']})
            output = {**result.model_dump(), 'explainer_version': 2, 'repository_structure': cached['folder_tree'],
                      'structure_complete': bool(cached.get('tree_complete'))}
            async with database() as conn:
                async with conn.cursor() as cur:
                    await cur.execute('UPDATE repo_cache SET explainer_json=%s::jsonb WHERE repo_url=%s', (json.dumps(output), url))
            send('explain_complete', output)
            completed = True
        finally:
            if not completed:
                await refund(user_id, 'daily_explains_used', http_request)
    return StreamingResponse(event_stream(job), media_type='text/event-stream', headers={'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no'})

@app.get('/api/history')
async def history(user_id=Depends(account)):
    async with database() as conn:
        async with conn.cursor() as cur:
            await cur.execute('''SELECT id, idea, mode, verdict_direction, crowdedness_summary,
                feature_counts, top_projects, created_at FROM analysis_overviews
                WHERE user_id=%s ORDER BY created_at DESC LIMIT 25''', (user_id,))
            return await cur.fetchall()

@app.delete('/api/account')
async def delete_account(user_id=Depends(account)):
    async with database() as conn:
        async with conn.cursor() as cur:
            await cur.execute('DELETE FROM user_accounts WHERE id=%s', (user_id,))
    return {'deleted': True}
