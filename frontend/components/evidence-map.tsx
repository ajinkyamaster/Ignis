'use client';

import { useState } from 'react';
import type { Card, Feature } from '../lib/evidence';

export function EvidenceMap({ cards, features, selectedFeature, onFeatureSelect }: {
  cards: Card[]; features: Feature[]; selectedFeature: number | null;
  onFeatureSelect: (id: number | null) => void;
}) {
  const [projectId, setProjectId] = useState<string | null>(null);
  const selected = cards.find(card => card.id === projectId);
  const height = Math.max(220, Math.max(features.length, cards.length) * 66 + 16);
  const y = (index: number, total: number) => (index + .5) * height / total;
  const edges = cards.flatMap((card, ci) => features.flatMap((feature, fi) =>
    card.covered_feature_ids.includes(feature.id) ? [{ card, feature, ci, fi }] : []));
  const connected = (card: Card, featureId: number) =>
    (selectedFeature === null || selectedFeature === featureId) && (!selected || selected.id === card.id);

  return <details className="evidenceMap" open>
    <summary><span><span className="sectionKicker">EVIDENCE CONNECTIONS</span><strong>Your idea meets the landscape.</strong></span><span className="mapCount">{edges.length} documented links <span aria-hidden="true">⌄</span></span></summary>
    <p className="mapIntro">Choose a feature or project to trace its connections. Each line represents a feature mentioned in reviewed evidence.</p>
    <div className="mapLegend"><span><i className="repoDot"/> GitHub</span><span><i className="winnerDot"/> Awarded submission</span><span>No line = no documented mention</span></div>
    <div className="mapScroll" tabIndex={0} role="region" aria-label="Feature to project connections; scroll to explore">
      <div className="mapCanvas" style={{ height: height + 30 }}>
        <div className="mapColumnLabel">YOUR FEATURES</div><div className="mapColumnLabel right">REVIEWED PROJECTS</div>
        <svg className="mapWires" viewBox={`0 0 1000 ${height}`} preserveAspectRatio="none" aria-hidden="true">
          {edges.map(({ card, feature, ci, fi }) => {
            const from = y(fi, features.length), to = y(ci, cards.length);
            return <path key={`${card.id}-${feature.id}`} className={`${card.source} ${connected(card, feature.id) ? 'lit' : 'muted'}`} d={`M 280 ${from} C 460 ${from}, 480 ${to}, 650 ${to}`} />;
          })}
        </svg>
        {features.map((feature, index) => <button key={feature.id} className={`mapNode feature ${selectedFeature === feature.id ? 'selected' : ''} ${selected && !selected.covered_feature_ids.includes(feature.id) ? 'dimmed' : ''}`} style={{ top: y(index, features.length) + 30 }} aria-pressed={selectedFeature === feature.id} onClick={() => onFeatureSelect(selectedFeature === feature.id ? null : feature.id)}><b>F{feature.id}</b><span>{feature.name}</span><i /></button>)}
        {cards.map((card, index) => <button key={card.id} className={`mapNode project ${card.source} ${selected?.id === card.id ? 'selected' : ''} ${selectedFeature !== null && !card.covered_feature_ids.includes(selectedFeature) ? 'dimmed' : ''}`} style={{ top: y(index, cards.length) + 30 }} aria-pressed={selected?.id === card.id} onClick={() => setProjectId(selected?.id === card.id ? null : card.id)}><i /><span>{card.project.title || 'Untitled project'}</span><b>{card.covered_feature_ids.length}</b></button>)}
      </div>
    </div>
    {selected ? <div className="mapEvidence" aria-live="polite"><div><span className="sectionKicker">{selected.project.evidence_basis || 'REVIEWED SOURCE'}</span><h3>{selected.project.title}</h3><p>{selected.reason}</p><blockquote>{selected.project.evidence_excerpt || 'No source excerpt was returned for this project.'}</blockquote><div className="mapSourceLinks">{selected.project.repo_url && <a href={selected.project.repo_url} target="_blank" rel="noreferrer">Repository ↗</a>}{selected.project.submission_url && <a href={selected.project.submission_url} target="_blank" rel="noreferrer">Submission ↗</a>}<button onClick={() => setProjectId(null)}>Clear project selection ×</button></div></div><span className="mapCoverage">{selected.covered_feature_ids.length}<small>of {features.length}<br/>features mentioned</small></span></div> : <div className="mapPrompt"><span aria-hidden="true">↖</span> Select a project node to inspect the supporting excerpt. No new model call needed.</div>}
  </details>;
}
