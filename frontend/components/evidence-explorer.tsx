'use client';

import { useMemo, useState } from 'react';
import { filterEvidence, featureCoverage, type Card, type Feature, type EvidenceFilter } from '../lib/evidence';
import { EvidenceMap } from './evidence-map';

const initialFilter: EvidenceFilter = { query: '', source: 'all', label: 'all', feature: null, sort: 'review' };

export function EvidenceExplorer({ cards, features, mode, disabled, onExplain }: {
  cards: Card[]; features: Feature[]; mode: string; disabled: boolean; onExplain: (card: Card) => void;
}) {
  const [filter, setFilter] = useState<EvidenceFilter>(initialFilter);
  const visible = useMemo(() => filterEvidence(cards, filter), [cards, filter]);
  const coverage = featureCoverage(features, cards);
  const covered = coverage.filter(f => f.count > 0).length;
  const filtered = filter.query.trim() || filter.source !== 'all' || filter.label !== 'all' || filter.feature !== null;
  function update(patch: Partial<EvidenceFilter>) { setFilter(current => ({ ...current, ...patch })); }

  return <section className="evidenceExplorer" aria-labelledby="explorer-title">
    <div className="explorerHeading"><div><span className="sectionKicker">YOUR EVIDENCE LANDSCAPE</span><h2 id="explorer-title">See where your idea stands.</h2></div><span className="localBadge">Explore without extra AI calls</span></div>
    <div className="evidenceStats">
      <div><strong>{cards.length.toString().padStart(2, '0')}</strong><span>Reviewed matches</span></div>
      <div><strong>{cards.filter(c => c.label === 'Strong').length.toString().padStart(2, '0')}</strong><span>Strong overlaps</span></div>
      <div><strong>{covered}<small> / {features.length}</small></strong><span>Features with evidence</span></div>
      <div><strong>{(features.length - covered).toString().padStart(2, '0')}</strong><span>Features without mentions</span></div>
    </div>
    <EvidenceMap cards={cards} features={features} selectedFeature={filter.feature} onFeatureSelect={feature => update({ feature })}/>
    <div className="featureRadar"><div className="radarHeading"><h3>Follow a feature</h3><p>Select one to isolate its matches. Bars describe the displayed evidence.</p></div>
      <div className="featureSignals">{coverage.map(f => <button key={f.id} className={`featureSignal ${filter.feature === f.id ? 'selected' : ''}`} aria-pressed={filter.feature === f.id} onClick={() => update({ feature: filter.feature === f.id ? null : f.id })}>
        <span className="signalHeading"><b>F{f.id}</b><span>{f.name}</span><strong>{f.count}<small>/{cards.length}</small></strong></span>
        <span className="signalTrack" aria-hidden="true"><span style={{ width: `${cards.length ? f.count / cards.length * 100 : 0}%` }} /></span>
        <span className="signalCaption">{f.count ? 'Mentioned in reviewed evidence' : 'No mention in reviewed evidence'}</span>
      </button>)}</div>
    </div>
    <div className="evidenceToolbar">
      <label className="evidenceSearch">Search evidence<input type="search" placeholder="Project, capability, or evidence…" value={filter.query} onChange={e => update({ query: e.target.value })} /></label>
      {mode === 'hackathon' && <label>Source<select value={filter.source} onChange={e => update({ source: e.target.value })}><option value="all">All sources</option><option value="github">GitHub</option><option value="winner">Awarded submissions</option></select></label>}
      <label>Match<select value={filter.label} onChange={e => update({ label: e.target.value })}><option value="all">All matches</option><option value="Strong">Strong</option><option value="Related">Related</option></select></label>
      <label>Order<select value={filter.sort} onChange={e => update({ sort: e.target.value as EvidenceFilter['sort'] })}><option value="review">Review order</option><option value="coverage">Most features covered</option></select></label>
    </div>
    <div className="filterSummary"><p role="status">Showing <b>{visible.length}</b> of {cards.length} matches{filter.feature !== null && ` · F${filter.feature}: ${features.find(f => f.id === filter.feature)?.name}`}</p>{filtered && <button onClick={() => setFilter(initialFilter)}>Clear filters ×</button>}</div>
    {!visible.length ? <div className="empty">No matches meet these filters. Try another feature or clear the filters. This does not change the full coverage matrix or verdict.</div> : <>
      {mode === 'hackathon' && filter.source !== 'github' && <ResultSection title="Recognized winners" sub="Past awarded submissions, including honorable mentions" cards={visible.filter(c => c.source === 'winner')} disabled={disabled} onExplain={onExplain} />}
      {filter.source !== 'winner' && <ResultSection title="GitHub repositories" sub="Projects returned by live GitHub search" cards={visible.filter(c => c.source === 'github')} disabled={disabled} onExplain={onExplain} />}
    </>}
  </section>;
}

function ResultSection({title,sub,cards,disabled,onExplain}:{title:string;sub:string;cards:Card[];disabled:boolean;onExplain:(c:Card)=>void}){return <section className="cardsSection"><div className="listHeading"><div><h3>{title}</h3><p>{sub}</p></div><span>{cards.length} MATCHES</span></div>{cards.length===0?<p className="empty">No reviewed matches in this source.</p>:<div className="cardGrid">{cards.map(c=><article className="resultCard" key={c.id}><div className="cardMeta"><span className={c.label==='Strong'?'pill strong':'pill'}>{c.label}</span><span>{c.confidence} confidence</span></div><h4>{c.project.title||'Untitled project'}</h4><p className="cardDesc">{c.project.overview||c.project.tagline||'No overview provided.'}</p><p className="reason">{c.reason}</p>{c.project.evidence_excerpt&&<p className="evidence"><b>Evidence from {c.project.evidence_basis||'public source'}:</b> {c.project.evidence_excerpt}</p>}<div className="diff"><div><b>SHARED</b><p>{c.shared.join(' · ')||'None evidenced'}</p></div><div><b>THEIR ADD-ONS</b><p>{c.addons.join(' · ')||'None evidenced'}</p></div><div><b>NOT MENTIONED IN EVIDENCE</b><p>{c.lacking.join(' · ')||'All listed features mentioned'}</p></div></div>{c.project.gap_highlights&&<p className="gap">Stated gaps: {c.project.gap_highlights}</p>}<div className="cardBottom"><div><small>{c.project.award_scope?.startsWith('project-level')?'Listed submission: ':''}{c.project.hackathon_name||c.project.platform||'GitHub'} {c.project.hackathon_date||''}</small>{c.project.award_scope?.startsWith('project-level')&&<small>Award is reported for this project; the awarding event is unverified. Check the Devpost page.</small>}{c.project.stargazers_count&&<small>★ {c.project.stargazers_count.toLocaleString()} · {c.project.license_spdx||'License unknown'}</small>}{c.project.is_copyleft&&<small>Copyleft license: check reuse terms</small>}{c.project.pushed_at&&<small>Last activity: {new Date(c.project.pushed_at).toLocaleDateString()}</small>}{c.project.source&&<small>{c.project.source}</small>}</div><div>{c.project.submission_url&&<a href={c.project.submission_url} target="_blank" rel="noreferrer">Submission ↗</a>}{c.project.repo_url&&<a href={c.project.repo_url} target="_blank" rel="noreferrer">Repository ↗</a>}<button disabled={disabled||!c.project.repo_url} title={!c.project.repo_url?'No linked GitHub repository':'Read the README and repository structure'} onClick={()=>onExplain(c)}>Explore project →</button></div></div></article>)}</div>}</section>}
