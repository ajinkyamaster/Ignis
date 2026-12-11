import { test, expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { profile, analysisEvents, sse } from './fixtures';

async function mockApi(page: Page, options: { interrupted?: boolean; quota?: boolean; delayProfile?: boolean; delayExplain?: boolean } = {}) {
  const calls: string[] = [];
  // Every API request is intercepted. These tests never use provider quota.
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    calls.push(path);
    let events: [string, unknown][] = [];
    if (path === '/api/profile/stream') {
      if (options.delayProfile) await new Promise(resolve => setTimeout(resolve, 1500));
      events = [['profile_complete', profile]];
    } else if (path === '/api/analyze') {
      events = analysisEvents(route.request().postDataJSON().mode === 'normal');
      if (options.interrupted) events = events.slice(0, 2);
      if (options.quota) events = [events[0], ['review_unavailable', { reviewed_candidates: 0, screened_candidates: 2, message: 'FIXTURE: reviewer quota unavailable' }]];
    } else if (path === '/api/explain/stream') {
      if (options.delayExplain) await new Promise(resolve => setTimeout(resolve, 1500));
      events = [['explain_complete', { scope_disclaimer: 'FIXTURE: documentation and tree only', workflow_explanation: 'FIXTURE walkthrough.', core_concepts: ['Retrieval'], folder_roles: ['src: source folder'], repository_structure: ['README.md', 'src/main.py'], structure_complete: true }]];
    } else { await route.abort(); return; }
    await route.fulfill({ contentType: 'text/event-stream', body: sse(events) }).catch(() => {});
  });
  return calls;
}

async function runAnalysis(page: Page, normal = false) {
  await page.goto('/');
  if (normal) await page.getByRole('button', { name: 'Normal', exact: true }).click();
  await page.getByLabel('YOUR FINALIZED PROJECT IDEA').fill('An adaptive retrieval assistant that checks citations.');
  await page.getByRole('button', { name: 'Read my idea' }).click();
  await expect(page.getByRole('heading', { name: 'What Ignis understood' })).toBeVisible();
  await page.getByRole('button', { name: 'Search prior art' }).click();
  await expect(page.getByRole('button', { name: 'Search prior art' })).toBeEnabled();
}

test('guest can filter evidence and export the full report without extra API calls', async ({ page }) => {
  const calls = await mockApi(page);
  await runAnalysis(page);
  await expect(page.locator('.resultCard')).toHaveCount(2);
  await page.locator('.featureRadar').getByRole('button', { name: /F2 Citation checking/ }).click();
  await expect(page.locator('.resultCard')).toHaveCount(1);
  await expect(page.locator('.resultCard')).toContainText('Citation Studio');
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download evidence report' }).click();
  const download = await downloadPromise;
  const text = await readFile((await download.path())!, 'utf-8');
  expect(text).toContain('FIXTURE Retrieval Lab');
  expect(text).toContain('FIXTURE Citation Studio');
  expect(text).toContain('2 displayed matches');
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await page.getByLabel('Search evidence').fill('not-in-any-evidence');
  await expect(page.locator('.resultCard')).toHaveCount(0);
  await expect(page.getByText('No matches meet these filters.', { exact: false })).toBeVisible();
  expect(calls).toEqual(['/api/profile/stream', '/api/analyze']);
  const stored = await page.evaluate(() => ({ ...localStorage }));
  expect(Object.keys(stored)).toEqual(['ignis_guest_id']);
});

test('normal mode shows only GitHub evidence and editing the profile clears old results', async ({ page }) => {
  await mockApi(page);
  await runAnalysis(page, true);
  await expect(page.getByLabel('PROBLEM STATEMENT')).toHaveCount(0);
  await expect(page.locator('.resultCard')).toHaveCount(1);
  await expect(page.getByRole('combobox', { name: 'Source', exact: true })).toHaveCount(0);
  await page.getByLabel('Feature 1 name', { exact: true }).fill('Updated retrieval requirement');
  await expect(page.locator('.resultCard')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Download evidence report' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Differentiate', exact: true })).toHaveCount(0);
});

test('an interrupted analysis retains reviewed evidence and reports the interruption', async ({ page }) => {
  await mockApi(page, { interrupted: true });
  await runAnalysis(page);
  await expect(page.locator('.results .error')).toContainText('connection ended');
  await expect(page.locator('.processBadge')).toHaveText('Needs attention');
  await expect(page.locator('.resultCard')).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'Download evidence report' })).toBeEnabled();
});

test('provider quota failure remains distinct from no matches', async ({ page }) => {
  await mockApi(page, { quota: true });
  await runAnalysis(page);
  await expect(page.locator('.results .error')).toContainText('reviewer quota unavailable');
  await expect(page.locator('.screenedCard')).toHaveCount(2);
  await expect(page.locator('.resultCard')).toHaveCount(0);
  await expect(page.locator('.processBadge')).toHaveText('Needs attention');
});

test('stopping a pending profile prevents late data from replacing the UI', async ({ page }) => {
  await mockApi(page, { delayProfile: true });
  await page.goto('/');
  await page.getByRole('button', { name: 'Adaptive retrieval' }).click();
  await page.getByRole('button', { name: 'Read my idea' }).click();
  await page.getByRole('button', { name: 'Stop request' }).click();
  await expect(page.getByRole('button', { name: 'Read my idea' })).toBeEnabled();
  await page.waitForTimeout(1700);
  await expect(page.getByRole('heading', { name: 'What Ignis understood' })).toHaveCount(0);
  await expect(page.locator('.results .error')).toContainText('may still count toward its quota');
});

test('closing the walkthrough cancels it and a late response cannot reopen it', async ({ page }) => {
  await mockApi(page, { delayExplain: true });
  await runAnalysis(page);
  const explain = page.getByRole('button', { name: 'Explore project' }).filter({ visible: true });
  // The submission with no linked repository cannot request an explanation.
  await expect(explain.first()).toBeDisabled();
  await explain.last().click();
  await expect(page.getByRole('dialog', { name: 'Repository walkthrough' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(1700);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(explain.last()).toBeEnabled();
});

test('walkthrough exposes the complete returned structure and traps keyboard focus', async ({ page }) => {
  await mockApi(page);
  await runAnalysis(page, true);
  await page.getByRole('button', { name: 'Explore project' }).click();
  const dialog = page.getByRole('dialog', { name: 'Repository walkthrough' });
  await expect(dialog).toContainText('FIXTURE walkthrough.');
  await dialog.locator('summary').filter({ hasText: /^src/ }).click();
  await expect(dialog.getByRole('link', { name: 'src/main.py' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Close walkthrough' }).focus();
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('link', { name: 'src/main.py' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('button', { name: 'Close walkthrough' })).toBeFocused();
});

for (const width of [1440, 390]) {
  test(`evidence layout stays within the ${width}px viewport`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 });
    await mockApi(page);
    await runAnalysis(page);
    await page.getByRole('heading', { name: 'See where your idea stands.' }).scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (width === 1440) {
      expect(await page.locator('.processPanel').evaluate(element => getComputedStyle(element).position)).toBe('fixed');
    }
    await page.screenshot({ path: testInfo.outputPath(`evidence-${width}.png`) });
  });
}


test('evidence map traces real feature IDs and opens the returned excerpt locally', async ({ page }, testInfo) => {
  const calls = await mockApi(page);
  await runAnalysis(page);
  await expect(page.locator('.mapWires path')).toHaveCount(3);
  const map = page.locator('.evidenceMap');
  await map.getByRole('button', { name: /FIXTURE Citation Studio/ }).click();
  await expect(page.locator('.mapEvidence blockquote')).toHaveText('Retrieves passages and validates citations.');
  await map.getByRole('button', { name: /F2 Citation checking/ }).click();
  await expect(page.locator('.mapWires path.lit')).toHaveCount(1);
  await map.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('evidence-map.png') });
  await expect(page.locator('.resultCard')).toHaveCount(1);
  expect(calls).toEqual(['/api/profile/stream', '/api/analyze']);
});

test('workflow updates while the event stream is still open', async ({ page }, testInfo) => {
  await mockApi(page);
  await page.addInitScript(() => {
    const originalFetch = window.fetch;
    window.fetch = async (...args) => {
      if (args[0] === '/api/analyze') return new Response(new ReadableStream({
        start(controller) { (window as any).__testEvents = controller; },
      }), { headers: { 'Content-Type': 'text/event-stream' } });
      return originalFetch(...args);
    };
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Adaptive retrieval' }).click();
  await page.getByRole('button', { name: 'Read my idea' }).click();
  await page.getByRole('button', { name: 'Search prior art' }).click();
  async function emit(name: string, data: unknown) {
    await page.evaluate(({name, data}) => (window as any).__testEvents.enqueue(new TextEncoder().encode(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`)), {name, data});
  }
  await emit('corpus_search_finished', { count: 5 });
  await emit('github_search_finished', { count: 9 });
  await emit('evidence_fetch_finished', { usable: 11, requested: 14 });
  await emit('review_batch_started', { batch: 1, total_batches: 2, candidates: 6 });
  await emit('provider_call_started', { role: 'reviewer', provider: 'gemini', model: 'fixture-model', attempt: 1 });
  const console = page.locator('.liveConsole');
  await expect(console.locator('.liveIndicator')).toHaveText('Receiving events');
  await expect(console.locator('.stageInspector')).toContainText('fixture-model');
  await expect(console.locator('.sourceChip').first()).toContainText('9');
  await expect(console.locator('.sourceChip').last()).toContainText('5');
  await expect(page.getByRole('button', { name: 'Stop request' })).toBeVisible();
  await console.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('live-workflow.png') });
  await emit('provider_retry_wait', { role: 'reviewer', provider: 'gemini', seconds: 8 });
  await expect(console.locator('.stageInspector')).toContainText('about 8s');
  await emit('review_ready', { cards: [], counts: {}, uncovered_features: [], reviewed_candidates: 11 });
  await emit('early_exit', { message: 'No overlap confirmed by the test reviewer.' });
  await page.evaluate(() => (window as any).__testEvents.close());
  await expect(console.locator('.liveIndicator')).toHaveText('Request finished');
  await expect(console.getByRole('button', { name: /Synthesizer/ })).toContainText('Not used');
});

for (const width of [1440, 390]) {
  test(`landing and live console fit a ${width}px viewport`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 });
    await mockApi(page);
    await page.goto('/');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`landing-${width}.png`) });
    await page.locator('.liveConsole').scrollIntoViewIfNeeded();
    await expect(page.locator('.liveConsole .liveIndicator')).toHaveText('Ready when you are');
    await page.screenshot({ path: testInfo.outputPath(`idle-console-${width}.png`) });
  });
}
