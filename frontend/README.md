# Ignis frontend

## Evidence exploration

After review, the evidence explorer shows actual returned match counts and feature coverage. Select a feature, search evidence text, filter by source or match label, or sort by the number of covered features. These controls run locally and make no API calls. The full matrix and verdict always describe all displayed review results, regardless of card filters.

**Download evidence report** exports a Markdown file with the idea, profile, queries, coverage counts, source links, evidence excerpts, award scope, and available recommendation. Export includes all reviewed cards, even when the explorer is filtered. An interrupted or partial analysis is labeled accordingly; no verdict is invented. Downloads are explicit user actions. Guest ideas and results are not automatically persisted in browser storage.

The live trace includes event timestamps, request elapsed time, and a stop control. Stopping cancels the browser request and prevents late responses from updating the page; a provider call already sent may still consume quota. Closing a pending walkthrough also cancels its request. Editing the profile invalidates old results.

Idea starters only populate the input. They do not provide precomputed results or automatically call a provider.

## Live workflow and evidence map

The **live workflow** displays Analyzer → Retrieval → Reviewer → Synthesizer, with the Explainer separately available on demand. Stage states, provider/model identities, retries, source counts, usable documents, and reviewed matches follow the existing server events. Unknown values stay as dashes. A completed provider call does not mark a whole review complete; review completion requires its own event. The corpus lane is disabled in normal mode. Failed, stopped, skipped, cached, and partially covered paths have distinct states.

Select a stage to inspect its details; select it again to follow the active stage. “Call starts” counts observed provider call-start events in the current profile/analysis workflow, including subsequent explanations. It is not a token count or a remaining-quota estimate. Timings measure the interval between events received in the browser.

The **evidence map** connects feature IDs to reviewed projects using `covered_feature_ids`. Select a feature to filter the result cards, or a project to inspect its returned evidence excerpt and original source links. Lines express documented overlap, not similarity scores or proof of novelty. The map includes all reviewed matches, independently of text/source filters below it. Its scroll area contains large result sets on mobile; all nodes are keyboard accessible. Motion effects respect reduced-motion settings.

## Run locally

Use the environment configuration described in the root README. From this directory:

```sh
npm ci
npm run dev
```

## Repeatable verification

```sh
npm ci
npx playwright install chromium
npm run build
npm test
```

Tests start and stop a production frontend on `127.0.0.1:3100`. The browser suite intercepts every API request with deliberately synthetic fixtures; it never calls GitHub, the database, Groq, or Gemini. Tests cover guest use, both modes, profile invalidation, filtering, full-report downloads, interrupted streams, quota failures, cancellation, late responses, walkthrough navigation, keyboard focus, and desktop/mobile overflow. A controlled open stream verifies workflow updates before completion. Evidence-map connections, cached calls, fallback identities, skipped roles, and partial retrieval states also have regression coverage. Stream and report tests run through the same test command.

An installed Chromium-compatible browser can be used with `PLAYWRIGHT_CHROMIUM_EXECUTABLE=/absolute/path/to/browser npm test`. Screenshots and failure traces are written under the ignored `test-results/` directory. These checks verify the frontend behavior; they do not measure live provider answer quality or deployed service availability.

PostCSS is explicitly overridden to 8.5.32 to avoid the vulnerable transitive version bundled with this Next.js release. See the [PostCSS advisory](https://github.com/advisories/GHSA-fxqj-rqcc-2cmp). Revisit this override when updating Next.js.
