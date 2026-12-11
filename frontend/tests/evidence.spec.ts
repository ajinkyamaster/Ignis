import { test, expect } from '@playwright/test';
import { filterEvidence, featureCoverage, evidenceReport, type EvidenceFilter } from '../lib/evidence';
import { cards, matrix, profile, verdict } from './fixtures';

const base: EvidenceFilter = { query: '', source: 'all', label: 'all', feature: null, sort: 'review' };

test('combines feature, source, label and text filters against returned evidence', () => {
  expect(filterEvidence(cards, { ...base, query: 'VALIDATES', feature: 2, source: 'winner', label: 'Strong' })).toEqual([cards[1]]);
  expect(filterEvidence(cards, { ...base, feature: 3 })).toEqual([]);
  expect(filterEvidence(cards, { ...base, feature: 2, source: 'github' })).toEqual([]);
});

test('sorting and filtering never change the original evidence or review order', () => {
  const before = JSON.stringify(cards);
  expect(filterEvidence(cards, { ...base, sort: 'coverage' }).map(c => c.id)).toEqual(['winner-1', 'repo-1']);
  expect(JSON.stringify(cards)).toBe(before);
  expect(filterEvidence(cards, base)).toEqual(cards);
  expect(featureCoverage(profile.features, cards).map(f => f.count)).toEqual([2, 1, 0]);
});

const reportInput = { idea: 'Test retrieval', mode: 'hackathon', statement: 'Check sources', track: 'AI', profile, matrix, verdict, partial: [], status: 'Analysis complete', screened: 2, reviewed: 2 };

test('report preserves full evidence, sources, scope and the recommendation', () => {
  const report = evidenceReport(reportInput);
  expect(report).toContain('2 retrieved · 2 reviewed · 2 displayed matches');
  expect(report).toContain('https://github.com/example/retrieval');
  expect(report).toContain('https://example.org/submission');
  expect(report).toContain('event unverified');
  expect(report).toContain('F3 Offline support: 0 matches');
  expect(report).toContain('not proof of absence or novelty');
  expect(report).toContain(verdict.differentiation_strategy[0]);
});

test('partial report does not invent a verdict or include hidden normal-mode context', () => {
  const report = evidenceReport({ ...reportInput, mode: 'normal', verdict: null, partial: ['Corpus unavailable'], status: 'Verdict could not finish' });
  expect(report).toContain('No final recommendation was returned');
  expect(report).toContain('Corpus unavailable');
  expect(report).not.toContain('Problem statement:');
  expect(report).not.toContain('Track:');
});

test('report escapes injected Markdown and rejects executable source URLs', () => {
  const report = evidenceReport({ ...reportInput, idea: '<script>hello</script> [fake](javascript:run())', matrix: { ...matrix, cards: [{ ...cards[0], project: { ...cards[0].project, repo_url: 'javascript:run()' } }] } });
  expect(report).not.toContain('<script>');
  expect(report).not.toContain('[fake]');
  expect(report).not.toContain('[Repository]');
});
