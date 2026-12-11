import { test, expect } from '@playwright/test';
import { initialTelemetry, beginTelemetry, receiveTelemetry } from '../lib/telemetry';

test('unknown counts stay unknown and normal mode disables the corpus lane', () => {
  const idle = initialTelemetry('normal');
  expect(idle.sources.corpus).toEqual({ status: 'skipped', count: null });
  expect(idle.sources.github.count).toBeNull();
  let state = beginTelemetry(idle, 'analysis', 'normal', 100);
  state = receiveTelemetry(state, 'candidates_screened', { github: 0, winners: 0 }, 200);
  expect(state.sources.github.count).toBe(0);
  expect(state.sources.corpus.status).toBe('skipped');
  expect(state.reviewed).toBeNull();
  expect(state.matches).toBeNull();
});

test('fallback follows actual model identity, call starts, failures and role completion', () => {
  let state = beginTelemetry(initialTelemetry('hackathon'), 'analysis', 'hackathon', 100);
  state = receiveTelemetry(state, 'provider_call_started', { role: 'reviewer', provider: 'gemini', model: 'fixture-primary', attempt: 1 }, 200);
  state = receiveTelemetry(state, 'provider_call_failed', { role: 'reviewer', provider: 'gemini', reason: 'quota' }, 300);
  state = receiveTelemetry(state, 'provider_retry_wait', { role: 'reviewer', provider: 'groq', seconds: 2 }, 400);
  expect(state.stages.reviewer.model).toBeUndefined();
  expect(state.stages.reviewer.status).toBe('waiting');
  state = receiveTelemetry(state, 'provider_call_started', { role: 'reviewer', provider: 'groq', model: 'fixture-fallback', attempt: 1 }, 500);
  state = receiveTelemetry(state, 'provider_call_succeeded', { role: 'reviewer', provider: 'groq', model: 'fixture-fallback' }, 600);
  expect(state.stages.reviewer.status).toBe('active');
  state = receiveTelemetry(state, 'review_ready', { cards: [{ id: 'real-returned-id' }], reviewed_candidates: 7 }, 700);
  expect(state.stages.reviewer).toMatchObject({ status: 'done', calls: 2, failures: 1, model: 'fixture-fallback', finishedAt: 700 });
  expect(state.reviewed).toBe(7);
  expect(state.matches).toBe(1);
});

test('early exits do not claim the reviewer or synthesizer ran', () => {
  let state = beginTelemetry(initialTelemetry('hackathon'), 'analysis', 'hackathon', 100);
  state = receiveTelemetry(state, 'early_exit', { message: 'No candidates' }, 200);
  expect(state.stages.retrieval.status).toBe('done');
  expect(state.stages.reviewer.status).toBe('skipped');
  expect(state.stages.synthesizer.status).toBe('skipped');
  expect(state.stages.explainer.status).toBe('idle');
  expect(state.stages.reviewer.calls).toBe(0);
});

test('stop terminates active stages without discarding received source counts', () => {
  let state = beginTelemetry(initialTelemetry('hackathon'), 'analysis', 'hackathon', 100);
  state = receiveTelemetry(state, 'corpus_search_finished', { count: 3, partial: true }, 200);
  state = receiveTelemetry(state, 'github_search_started', { queries: 4 }, 300);
  state = receiveTelemetry(state, 'request_stopped', { message: 'Stopped by user' }, 400);
  expect(state.status).toBe('stopped');
  expect(state.stages.retrieval.status).toBe('stopped');
  expect(state.sources.github.status).toBe('stopped');
  expect(state.sources.corpus).toMatchObject({ status: 'warning', count: 3 });
});

test('a broader search retains the partial coverage notice', () => {
  let state = beginTelemetry(initialTelemetry('hackathon'), 'analysis', 'hackathon', 100);
  state = receiveTelemetry(state, 'github_search_finished', { count: 1, partial: true }, 200);
  state = receiveTelemetry(state, 'github_retry_started', {}, 300);
  state = receiveTelemetry(state, 'github_retry_finished', { count: 3 }, 400);
  expect(state.sources.github).toMatchObject({ count: 3, status: 'warning', partial: true });
});

test('cached explanations do not fabricate provider calls and new analysis resets old retrieval', () => {
  let state = beginTelemetry(initialTelemetry('hackathon'), 'profile', 'hackathon', 100);
  state = receiveTelemetry(state, 'provider_call_started', { role: 'analyzer', provider: 'groq', model: 'fixture', attempt: 1 }, 200);
  state = receiveTelemetry(state, 'profile_complete', { features: [{}], github_queries: ['query'] }, 300);
  state = beginTelemetry(state, 'analysis', 'hackathon', 400);
  state = receiveTelemetry(state, 'candidates_screened', { github: 4, winners: 3 }, 500);
  state = beginTelemetry(state, 'explain', 'hackathon', 600);
  state = receiveTelemetry(state, 'explain_cache_hit', {}, 700);
  state = receiveTelemetry(state, 'explain_complete', {}, 800);
  expect(state.stages.explainer).toMatchObject({ status: 'done', calls: 0 });
  expect(state.stages.explainer.model).toBeUndefined();
  expect(state.sources.github.count).toBe(4);
  state = beginTelemetry(state, 'analysis', 'hackathon', 900);
  expect(state.sources.github.count).toBeNull();
  expect(state.stages.analyzer.calls).toBe(1);
  expect(state.stages.explainer.status).toBe('idle');
});
