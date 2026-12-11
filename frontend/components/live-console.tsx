'use client';

import { useState } from 'react';
import type { Stage, StageState, Telemetry } from '../lib/telemetry';

const definitions: { id: Stage; name: string; glyph: string; description: string }[] = [
  { id: 'analyzer', name: 'Analyzer', glyph: '⌘', description: 'Your idea becomes a structured search profile.' },
  { id: 'retrieval', name: 'Retrieval', glyph: '⌕', description: 'Search sources and collect public documentation.' },
  { id: 'reviewer', name: 'Reviewer', glyph: '◈', description: 'Compare documented capabilities with your features.' },
  { id: 'synthesizer', name: 'Synthesizer', glyph: '✳', description: 'Turn the reviewed evidence into a recommendation.' },
];
const labels = { idle: 'Not started', active: 'Working', waiting: 'Waiting', done: 'Finished', warning: 'Needs attention', skipped: 'Not used', stopped: 'Stopped' };

function ModelIdentity({ stage }: { stage: StageState }) {
  return <span className="modelIdentity">{stage.provider ? <><b>{stage.provider}</b><span>{stage.model || 'Model not reported'}</span></> : <span>{stage.status === 'done' ? 'No model call reported for this request' : 'Model appears when a call starts'}</span>}</span>;
}

export function LiveConsole({ state, mode }: { state: Telemetry; mode: string }) {
  const [selected, setSelected] = useState<Stage | null>(null);
  const active = definitions.find(item => ['active', 'waiting'].includes(state.stages[item.id].status));
  const focused = selected || (['active', 'waiting'].includes(state.stages.explainer.status) ? 'explainer' : active?.id) || 'analyzer';
  const stage = state.stages[focused];
  const definition = definitions.find(item => item.id === focused);
  const calls = Object.values(state.stages).reduce((sum, item) => sum + item.calls, 0);
  const failures = Object.values(state.stages).reduce((sum, item) => sum + item.failures, 0);
  return <section id="live-run" className={`liveConsole run-${state.status}`} aria-labelledby="live-title">
    <div className="consoleHeading"><div><span className="sectionKicker">THE LIVE WORKFLOW</span><h2 id="live-title">An idea, in motion<span>.</span></h2></div><span className={`liveIndicator ${state.status}`}><i />{state.status === 'running' ? 'Receiving events' : state.status === 'idle' ? 'Ready when you are' : state.status === 'complete' ? 'Request finished' : state.status === 'stopped' ? 'Request stopped' : 'Needs attention'}</span></div>
    <p className="consoleMessage" role="status">{state.message}</p>
    <div className="flowGrid">{definitions.map((item, index) => {
      const node = state.stages[item.id];
      return <button key={item.id} className={`flowNode ${node.status} ${focused === item.id ? 'focused' : ''}`} aria-pressed={focused === item.id} onClick={() => setSelected(selected === item.id ? null : item.id)}>
        <span className="nodeTop"><span className="nodeGlyph" aria-hidden="true">{item.glyph}</span><span className="nodeIndex">0{index + 1}</span></span>
        <strong>{item.name}</strong><span className="nodeState"><i />{labels[node.status]}</span><span className="nodeDetail">{node.status === 'idle' ? item.description : node.detail}</span>
      </button>;
    })}</div>
    <div className="sourceLane"><span className="laneLabel">RETRIEVAL SOURCES</span><div className={`sourceChip ${state.sources.github.status}`}><i /><span>GitHub</span><strong>{state.sources.github.count ?? '—'}</strong><small>repos{state.sources.github.status === 'warning' ? ' · partial' : ''}</small></div><div className={`sourceChip ${state.sources.corpus.status}`}><i /><span>Awarded corpus</span><strong>{mode === 'normal' ? 'Off' : state.sources.corpus.count ?? '—'}</strong><small>{mode === 'normal' ? 'normal mode' : `submissions${state.sources.corpus.status === 'warning' ? ' · partial' : ''}`}</small></div><span className="sourceNote">Counts arrive from retrieval</span></div>
    <div className="consoleBottom"><div className="stageInspector"><span className="inspectorTitle">{definition?.name || 'Explainer'} <span> / {labels[stage.status]}</span></span>{focused === 'retrieval' ? <p>GitHub API{mode === 'hackathon' ? ' + PostgreSQL keyword and vector search' : ''}. Retrieval itself does not use a generative model.</p> : <ModelIdentity stage={stage}/>}<p>{stage.detail}</p>{stage.startedAt && stage.finishedAt && <small>{((stage.finishedAt - stage.startedAt) / 1000).toFixed(1)}s between observed start and finish</small>}</div>
      <div className="runMetrics" aria-label="Observed run counts"><div><strong>{state.kind ? calls : '—'}</strong><span>Call starts</span></div><div><strong>{state.documents ?? '—'}</strong><span>Usable docs</span></div><div><strong>{state.reviewed ?? '—'}</strong><span>Reviewed</span></div><div><strong>{state.matches ?? '—'}</strong><span>Matches</span></div>{failures > 0 && <p>{failures} failed {failures === 1 ? 'attempt' : 'attempts'} reported · follow the live trace for fallback details</p>}</div>
    </div>
    <button className={`explainerDock ${state.stages.explainer.status}`} aria-pressed={focused === 'explainer'} onClick={() => setSelected(selected === 'explainer' ? null : 'explainer')}><span className="dockIcon">↳</span><strong>Explainer</strong><span>On demand · README + repository structure</span><b>{state.stages.explainer.status === 'idle' ? 'Open a project to begin' : labels[state.stages.explainer.status]}</b></button>
    {state.status === 'complete' && state.kind !== 'explain' && <a className="consoleNext" href={state.kind === 'profile' ? '#search-profile' : '#analysis-results'}>{state.kind === 'profile' ? 'Review your search profile' : 'Explore the results'} <span>↓</span></a>}
  </section>;
}
