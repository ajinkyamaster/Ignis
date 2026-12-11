// Deliberately synthetic responses, used only by the offline regression suite.
import type { Card, Matrix, Profile, Verdict } from '../lib/evidence';

export const profile: Profile = {
  problem: 'FIXTURE: verify retrieval evidence', target_users: 'Researchers', core_workflow: 'Retrieve, cite, verify',
  features: [
    { id: 1, name: 'Adaptive retrieval', description: 'Retrieve only when needed' },
    { id: 2, name: 'Citation checking', description: 'Validate cited passages' },
    { id: 3, name: 'Offline support', description: 'Work without a connection' },
  ], synonyms: ['retrieval'], github_queries: ['adaptive retrieval', 'citation checking'],
};
export const cards: Card[] = [
  { id: 'repo-1', source: 'github', label: 'Related', confidence: 'medium', reason: 'FIXTURE: retrieval is documented', shared: ['Adaptive retrieval'], lacking: ['Citation checking', 'Offline support'], addons: [], covered_feature_ids: [1], project: { title: 'FIXTURE Retrieval Lab', repo_url: 'https://github.com/example/retrieval', overview: 'A synthetic retrieval test project', evidence_basis: 'README', evidence_excerpt: 'Retrieves passages only when needed.', source: 'GitHub API' } },
  { id: 'winner-1', source: 'winner', label: 'Strong', confidence: 'high', reason: 'FIXTURE: retrieval and citations documented', shared: ['Adaptive retrieval', 'Citation checking'], lacking: ['Offline support'], addons: ['Export'], covered_feature_ids: [1, 2], project: { title: 'FIXTURE Citation Studio', submission_url: 'https://example.org/submission', overview: 'A synthetic awarded submission', evidence_basis: 'Submission', evidence_excerpt: 'Retrieves passages and validates citations.', award_scope: 'project-level dataset label; event unverified', source: 'Test dataset' } },
];
export const matrix: Matrix = { cards, counts: { '1': 2, '2': 1, '3': 0 }, uncovered_features: ['Offline support'] };
export const verdict: Verdict = { verdict_direction: 'Differentiate', crowdedness_summary: 'FIXTURE: two reviewed matches overlap.', differentiation_strategy: ['Investigate offline support; absence is unverified.'], addon_clusters: [] };
export function sse(events: [string, unknown][]) { return events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join(''); }
export function analysisEvents(normal = false): [string, unknown][] {
  const result = normal ? { ...matrix, cards: [cards[0]], counts: { '1': 1, '2': 0, '3': 0 }, uncovered_features: ['Citation checking', 'Offline support'] } : matrix;
  return [
    ['candidates_screened', { winners: normal ? 0 : 1, github: 1, screened: result.cards.map(c => ({ title: c.project.title, url: c.project.repo_url || c.project.submission_url, source: c.source })) }],
    ['review_ready', { ...result, reviewed_candidates: result.cards.length }],
    ['complete', { matrix: result, verdict, coverage: {}, partial: [] }],
  ];
}
