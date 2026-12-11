export type Role = 'analyzer' | 'reviewer' | 'synthesizer' | 'explainer';
export type Stage = Role | 'retrieval';
export type StageStatus = 'idle' | 'active' | 'waiting' | 'done' | 'warning' | 'skipped' | 'stopped';
export type RunKind = 'profile' | 'analysis' | 'explain';
export type StageState = {
  status: StageStatus; detail: string; provider?: string; model?: string;
  calls: number; failures: number; startedAt?: number; finishedAt?: number;
};
export type Telemetry = {
  kind: RunKind | null;
  status: 'idle' | 'running' | 'complete' | 'attention' | 'stopped';
  message: string;
  stages: Record<Stage, StageState>;
  sources: Record<'github' | 'corpus', { status: StageStatus; count: number | null; partial?: true }>;
  documents: number | null; reviewed: number | null; matches: number | null;
};
const idle = (): StageState => ({ status: 'idle', detail: 'Awaiting a request', calls: 0, failures: 0 });

export function initialTelemetry(mode: string): Telemetry {
  return {
    kind: null, status: 'idle', message: 'Your next idea starts here.',
    stages: { analyzer: idle(), retrieval: idle(), reviewer: idle(), synthesizer: idle(), explainer: { ...idle(), detail: 'On demand, when you explore a repository' } },
    sources: { github: { status: 'idle', count: null }, corpus: { status: mode === 'normal' ? 'skipped' : 'idle', count: null } },
    documents: null, reviewed: null, matches: null,
  };
}

export function beginTelemetry(previous: Telemetry, kind: RunKind, mode: string, now: number): Telemetry {
  const state = kind === 'explain' ? { ...previous, stages: { ...previous.stages, explainer: {
    ...idle(), calls: previous.stages.explainer.calls, failures: previous.stages.explainer.failures,
  } } } : initialTelemetry(mode);
  if (kind === 'analysis') state.stages.analyzer = { ...previous.stages.analyzer };
  const stage: Stage = kind === 'profile' ? 'analyzer' : kind === 'analysis' ? 'retrieval' : 'explainer';
  return { ...state, kind, status: 'running', message: 'Request sent. Waiting for the server.',
    stages: { ...state.stages, [stage]: { ...state.stages[stage], status: 'active', detail: 'Request sent', startedAt: now } } };
}

/** Every displayed count and model name comes from an observed server event. */
export function receiveTelemetry(previous: Telemetry, name: string, data: Record<string, any>, now: number): Telemetry {
  const state: Telemetry = { ...previous, stages: { ...previous.stages }, sources: { ...previous.sources } };
  const stage = (id: Stage, status: StageStatus, detail: string) => {
    const old = state.stages[id];
    state.stages[id] = { ...old, status, detail,
      startedAt: old.startedAt ?? (status === 'active' ? now : undefined),
      finishedAt: ['done', 'warning', 'stopped'].includes(status) ? now : undefined };
  };
  const source = (id: 'github' | 'corpus', status: StageStatus, count = state.sources[id].count) => {
    const partial = state.sources[id].partial || status === 'warning';
    state.sources[id] = { status: status === 'done' && partial ? 'warning' : status, count, ...(partial ? { partial: true } : {}) };
  };
  const count = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) ? value : null;
  const role = ['analyzer', 'reviewer', 'synthesizer', 'explainer'].includes(data.role) ? data.role as Role : null;

  if (role && name.startsWith('provider_')) {
    const old = state.stages[role];
    const provider = typeof data.provider === 'string' ? data.provider : old.provider;
    const model = typeof data.model === 'string' ? data.model : provider === old.provider ? old.model : undefined;
    state.stages[role] = { ...old, provider, model };
    if (name === 'provider_cache_hit') stage(role, 'active', 'Reusing a recent response · no model call');
    if (name === 'provider_call_started') {
      stage(role, 'active', `Calling ${provider} · attempt ${data.attempt}`);
      state.stages[role].calls = old.calls + 1;
      state.message = `${role[0].toUpperCase() + role.slice(1)} is working with ${provider}.`;
    }
    if (name === 'provider_call_succeeded') stage(role, 'active', 'Response validated; processing output');
    if (name === 'provider_call_failed') {
      stage(role, 'waiting', `Call failed: ${data.reason || 'provider unavailable'}`);
      state.stages[role].failures = old.failures + 1;
    }
    if (name === 'provider_retry_wait') { stage(role, 'waiting', `Provider retry wait · about ${data.seconds}s`); state.message = `${role[0].toUpperCase() + role.slice(1)} is waiting for a provider retry.`; }
    if (name === 'provider_skipped') stage(role, 'waiting', `${provider} unavailable; checking alternatives`);
    if (name === 'provider_format_fallback') stage(role, 'active', 'Retrying with validated JSON mode');
    if (name === 'provider_context_reduced') stage(role, 'active', 'Reducing context to fit provider limits');
  }
  if (name === 'profile_started') stage('analyzer', 'active', 'Identifying features and search queries');
  if (name === 'profile_complete') {
    stage('analyzer', 'done', `${data.features?.length ?? 0} features · ${data.github_queries?.length ?? 0} search queries`);
    state.status = 'complete'; state.message = 'Your search profile is ready to review.';
  }
  if (name === 'embedding_started') stage('retrieval', 'active', `Encoding with ${data.model}`);
  if (name === 'embedding_ready') stage('retrieval', 'active', `${data.dimensions}-dimension embedding ready`);
  if (name === 'corpus_search_started') { source('corpus', 'active'); stage('retrieval', 'active', 'Searching awarded submissions'); }
  if (name === 'corpus_search_finished') source('corpus', data.partial ? 'warning' : 'done', count(data.count));
  if (name === 'github_search_started' || name === 'github_retry_started') {
    source('github', 'active'); stage('retrieval', 'active', name === 'github_retry_started' ? 'Broadening GitHub search' : `${data.queries} structured GitHub queries`);
  }
  if (name === 'github_search_finished' || name === 'github_retry_finished') source('github', data.partial ? 'warning' : 'done', count(data.count));
  if (name === 'candidates_screened') {
    source('github', state.sources.github.status === 'warning' ? 'warning' : 'done', count(data.github));
    if (state.sources.corpus.status !== 'skipped') source('corpus', state.sources.corpus.status === 'warning' ? 'warning' : 'done', count(data.winners));
    state.message = 'Candidates retrieved. Gathering evidence for review.';
  }
  if (name === 'evidence_fetch_started') stage('retrieval', 'active', `Reading ${data.count} candidate documents`);
  if (name === 'evidence_fetch_finished') { state.documents = count(data.usable); stage('retrieval', 'done', `${data.usable} usable documents`); }
  if (name === 'review_batch_started') { stage('retrieval', 'done', state.stages.retrieval.detail); stage('reviewer', 'active', `Batch ${data.batch} of ${data.total_batches} · ${data.candidates} candidates`); }
  if (name === 'review_batch_finished') { state.reviewed = count(data.reviewed); stage('reviewer', 'active', `${data.reviewed} candidates reviewed so far`); }
  if (name === 'review_batch_split') stage('reviewer', 'active', 'Resizing a batch for provider capacity');
  if (name === 'review_ready') {
    state.reviewed = count(data.reviewed_candidates); state.matches = data.cards?.length ?? null;
    stage('retrieval', 'done', 'Retrieval finished'); stage('reviewer', 'done', `${state.matches ?? 'Unknown'} matches supported by evidence`);
    state.message = 'Evidence reviewed. Preparing your recommendation.';
  }
  if (name === 'synthesis_started') stage('synthesizer', 'active', `Comparing ${data.reviewed_cards} reviewed matches`);
  if (name === 'synthesis_finished') stage('synthesizer', 'done', data.direction);
  if (name === 'explain_started') stage('explainer', 'active', 'Reading documentation and repository structure');
  if (name === 'explain_cache_hit') stage('explainer', 'active', 'Reusing a cached walkthrough · no new model call');
  if (name === 'explain_complete') { stage('explainer', 'done', 'Project walkthrough ready'); state.status = 'complete'; state.message = 'Repository walkthrough ready.'; }
  if (name === 'complete') {
    stage('synthesizer', 'done', data.verdict?.verdict_direction || 'Recommendation returned');
    state.matches = data.matrix?.cards?.length ?? state.matches;
    state.status = 'complete'; state.message = 'Evidence gathered. Your next move is yours.';
  }
  if (name === 'early_exit') {
    state.status = 'complete'; state.message = data.message;
    for (const id of ['retrieval', 'reviewer', 'synthesizer'] as Stage[]) {
      if (state.stages[id].status === 'idle') stage(id, 'skipped', 'Not needed for this result');
      else if (state.stages[id].status === 'active') stage(id, 'done', state.stages[id].detail);
    }
  }
  if (['error', 'request_stopped', 'review_unavailable', 'synthesis_unavailable'].includes(name)) {
    const stopped = name === 'request_stopped';
    state.status = stopped ? 'stopped' : 'attention'; state.message = data.message || 'The request could not finish.';
    if (name === 'review_unavailable') { state.reviewed = count(data.reviewed_candidates); state.matches = data.matrix?.cards?.length ?? null; }
    if (name === 'review_unavailable') stage('reviewer', 'warning', 'Review could not finish');
    if (name === 'synthesis_unavailable') stage('synthesizer', 'warning', 'Recommendation unavailable');
    for (const id of Object.keys(state.stages) as Stage[]) {
      if (['active', 'waiting'].includes(state.stages[id].status)) stage(id, stopped ? 'stopped' : 'warning', stopped ? 'Request stopped' : 'Request interrupted');
    }
    for (const id of ['corpus', 'github'] as const) if (state.sources[id].status === 'active') source(id, stopped ? 'stopped' : 'warning');
  }
  return state;
}
