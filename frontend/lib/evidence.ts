export type Feature = { id: number; name: string; description: string };
export type Profile = { problem: string; target_users: string; core_workflow: string; features: Feature[]; synonyms: string[]; github_queries: string[] };
export type Card = { id: string; source: string; label: string; confidence: string; reason: string; shared: string[]; lacking: string[]; addons: string[]; covered_feature_ids: number[]; project: Record<string, any> };
export type Matrix = { cards: Card[]; counts: Record<string, number>; uncovered_features: string[] };
export type Verdict = { addon_clusters: { theme: string; features: string[]; seen_in_projects: string[] }[]; verdict_direction: string; crowdedness_summary: string; differentiation_strategy: string[] };
export type EvidenceFilter = { query: string; source: string; label: string; feature: number | null; sort: 'review' | 'coverage' };

export function filterEvidence(cards: Card[], filter: EvidenceFilter): Card[] {
  const query = filter.query.trim().toLocaleLowerCase();
  const result = cards.filter(card =>
    (filter.source === 'all' || card.source === filter.source) &&
    (filter.label === 'all' || card.label === filter.label) &&
    (filter.feature === null || card.covered_feature_ids.includes(filter.feature)) &&
    (!query || [card.project.title, card.project.overview, card.project.tagline, card.reason,
      card.project.evidence_excerpt, ...card.shared, ...card.addons].filter(Boolean).join(' ').toLocaleLowerCase().includes(query))
  );
  return filter.sort === 'coverage'
    ? result.sort((a, b) => new Set(b.covered_feature_ids).size - new Set(a.covered_feature_ids).size)
    : result;
}

export function featureCoverage(features: Feature[], cards: Card[]) {
  return features.map(feature => ({
    ...feature, count: cards.filter(card => card.covered_feature_ids.includes(feature.id)).length,
  }));
}

// Source text stays text when the report is rendered as Markdown.
const md = (value: unknown) => String(value ?? '').replace(/[\\`*_{}\[\]<>#!|]/g, '\\$&').replace(/\r?\n/g, ' ');
function link(label: string, value: unknown) {
  try {
    const url = new URL(String(value));
    if (!['https:', 'http:'].includes(url.protocol)) return '';
    return `[${label}](<${url.href.replace(/</g, '%3C').replace(/>/g, '%3E')}>)`;
  } catch { return ''; }
}

export function evidenceReport(input: {
  idea: string; mode: string; statement: string; track: string; profile: Profile;
  matrix: Matrix; verdict: Verdict | null; partial: string[]; status: string;
  screened: number; reviewed: number | null;
}) {
  const { profile, matrix, verdict } = input;
  const lines = ['# Ignis · Evidence report', '', `Mode: ${md(input.mode)}`,
    `Run status: ${md(input.status)}`, '', '## Idea', md(input.idea), ''];
  if (input.mode === 'hackathon') {
    if (input.statement) lines.push(`Problem statement: ${md(input.statement)}`);
    if (input.track) lines.push(`Track: ${md(input.track)}`);
  }
  lines.push('', '## Search profile', `Problem: ${md(profile.problem)}`,
    `Target users: ${md(profile.target_users)}`, `Workflow: ${md(profile.core_workflow)}`, '',
    'GitHub queries:', ...profile.github_queries.map(query => `- ${md(query)}`), '',
    '## Coverage in displayed evidence',
    `${input.screened} retrieved · ${input.reviewed ?? 'Unknown number of'} reviewed · ${matrix.cards.length} displayed matches`, '',
    ...featureCoverage(profile.features, matrix.cards).map(f => `- F${f.id} ${md(f.name)}: ${f.count} matches. ${md(f.description)}`), '',
    'No mention in reviewed evidence is not proof of absence or novelty.', '');
  if (input.partial.length) lines.push('Partial source coverage:', ...input.partial.map(p => `- ${md(p)}`), '');
  lines.push('## Reviewed matches');
  for (const card of matrix.cards) {
    lines.push('', `### ${md(card.project.title || 'Untitled project')}`,
      `${md(card.source)} · ${md(card.label)} · ${md(card.confidence)} confidence`, '', md(card.reason), '',
      `Shared: ${card.shared.map(md).join('; ') || 'None evidenced'}`,
      `Add-ons: ${card.addons.map(md).join('; ') || 'None evidenced'}`,
      `Not mentioned: ${card.lacking.map(md).join('; ') || 'None listed'}`,
      `Evidence (${md(card.project.evidence_basis || 'Public source')}): ${md(card.project.evidence_excerpt || 'Excerpt unavailable')}`,
      [link('Repository', card.project.repo_url), link('Submission', card.project.submission_url)].filter(Boolean).join(' · '));
    if (card.project.award_scope) lines.push(`Award scope: ${md(card.project.award_scope)}`);
    if (card.project.source) lines.push(`Source: ${md(card.project.source)}`);
  }
  lines.push('', '## Recommendation');
  if (verdict) {
    lines.push(md(verdict.verdict_direction), '', md(verdict.crowdedness_summary), '',
      ...verdict.differentiation_strategy.map(s => `- ${md(s)}`), '', '### Add-ons found',
      ...verdict.addon_clusters.map(c => `- ${md(c.theme)}: ${c.features.map(md).join('; ')}. Seen in: ${c.seen_in_projects.map(md).join(', ')}`));
  } else lines.push('No final recommendation was returned. This report contains the available reviewed evidence only.');
  lines.push('', 'AI judgments are based on the retrieved public documentation, not a complete code audit. Verify original sources and licenses before reuse.', '');
  return lines.join('\n');
}
