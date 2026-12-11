# Ignis validation log — 2026-10-23

> Historical validation notes for earlier builds. The current app is guest-only; references to Google sign-in and saved account history describe the previous version.

Historical record: see [FINAL_AUDIT.md](FINAL_AUDIT.md) for the latest results. Temporary local servers were stopped after the final audit.

## Phase 1 storage benchmark

- Source: first AlphaHack project shard + events metadata, 1,000 recognized rows.
- PostgreSQL: configured Neon database, pgvector installed, table originally empty.
- Model: `BAAI/bge-small-en-v1.5`, ONNX, 384 dimensions, all 1,000 vectors stored.
- `pg_total_relation_size('corpus_projects')`: approximately 11 MB; 11.1 KB/project including indexes and TOAST.
- The 1,000-row extrapolation suggested approximately 32,346 rows at 350 MB. Fixed index overhead made that estimate too conservative: the fully indexed 30,000-row corpus occupied 222 MB, or 7.6 KB per project.

## Full offline corpus

- AlphaHack rows examined: 265,088; supplementary dataset rows examined: 261,940.
- Recognized rows before dedupe: 106,904.
- Unique, dated projects within ten years: 55,003.
- Budget-selected final load: 40,000 rows; 29,185 with repository links, 10,815 most recent without links. This exceeds the plan's ~35,000 recognized-project target.
- Full source JSONL is kept locally under `backend/corpus_full.jsonl`; the budget-selected load file is `backend/corpus.jsonl`.
- The selected 40,000 rows were loaded and fully embedded with BGE ONNX in Neon. After correcting 10,676 overlong gap excerpts and re-embedding those rows, the HNSW-indexed `corpus_projects` relation is 319.99 MB, leaving about 30 MB under the 350 MB cap. It covers 6,158 hackathons from 2017-01-01 to 2026-04-30. All 40,000 rows have embeddings; 29,185 have repository links. No stored overview exceeds 500 characters and no gap excerpt exceeds 600 characters. The corpus currently contains Devpost records; curated Devfolio import is supported but none has been loaded.

## Provisional 50-pair retrieval check

The 50 queries in `backend/eval_pairs_provisional.jsonl` were paraphrased from public winner overviews by Gemini. This is a diagnostic test set, not a human-reviewed gold set; lexical and selection bias may inflate the results. `backend/eval_pairs_review.csv` provides the source links and blank human review fields. Model-generated pairs must be checked before locking a production threshold.

| Model | Recall@5 | Recall@12 | 5th-percentile positive cosine |
| --- | ---: | ---: | ---: |
| BAAI/bge-small-en-v1.5 | 98% | 100% | 0.598 |
| Snowflake/snowflake-arctic-embed-s | 96% | 96% | 0.675 |

BGE had higher recall on this provisional set. The runtime GitHub cutoff remains the loose `0.48` provisional value because the benchmark positive text is longer than GitHub descriptions. Arctic was evaluated with CPU PyTorch because its published ONNX export failed to load with the current Optimum package.

## Provider and pipeline checks

- The configured legacy Groq Llama model returned HTTP 404. The available `openai/gpt-oss-120b` model was selected for Pool B.
- Groq and Gemini can return schema-valid JSON for all four roles using provider JSON-schema output formats and Pydantic validation. Gemini Analyzer needed an explicit arrow pattern and correction prompt for reliable fallback.
- One real Normal-mode pipeline completed: five GitHub candidates screened, three kept cards, coverage matrix and verdict returned.
- One real Hackathon-mode pipeline completed while the corpus was partially embedded: 12 winner candidates, 10 kept cards, coverage matrix and verdict returned. GitHub search returned no separate cards for that particular query.
- A final real Hackathon-mode pipeline completed against all 40,000 indexed projects: 12 winner candidates and 2 GitHub candidates screened, 12 reviewed cards retained (10 winners and 2 repositories), coverage matrix returned, and a `Differentiate` verdict produced. A separate retrieval check returned 12 lecture/study submissions with relevant top titles and a complete coverage count.
- Ten distinct ideas passed all four live Pydantic JSON role contracts; output is in `backend/role_validation.jsonl`.
- Reviewer confidence calibration used 10 real cached READMEs at full and 100-character depth. All 10 thin versions were Low confidence; full versions were Medium or High.
- The configured Gemini free tier has a 20-request daily limit for `gemini-2.5-flash` and was exhausted during validation. Groq reported an 8,000-token limit for the available models. A separate Groq Qwen Reviewer fallback and input compaction were added and passed the confidence calibration.
- API/database smoke test passed for profile quota, SSE framing, explanation cache reuse, usage counters, and account deletion using a temporary test account. A real Google browser sign-in remains untested.
- Frontend production build and eleven deterministic Python tests passed after the final evidence check was added.

## Current implementation audit

- The original full-text query combined many Analyzer terms as an implicit AND expression and returned zero lexical hits for the lecture case. It now uses three selected terms joined by OR. An independent Python calculation of the top-40 full-text and top-40 vector ranks reproduced the production RRF top 12 exactly, including deterministic tie ordering. Both GIN and HNSW indexes were used in the final query plan; the measured SQL execution time was 8.02 ms for the lecture case, within the plan's 40 ms target.
- A live Reviewer initially counted a project's "What's next" flashcard plan as an implemented feature. The Reviewer prompt and winner fallback now explicitly separate shipped functionality from challenges/future plans. A targeted live re-review no longer counted those planned features. GitHub README roadmap sections are stripped before review.
- A live Explainer initially inferred a translation feature from a language flag and cited a filename present only in the folder tree as workflow evidence. The cleaner now removes emoji-prefixed setup headings; Explainer validation rejects unsupported filenames and translation claims in workflow/concepts. In a fresh real call, its first provider attempt was rejected, the corrected second attempt passed, and a second HTTP request reused the cached answer. The final answer described README-backed captioning steps and marked folder-tree inferences.
- A complete API run in each of Normal and Hackathon modes reached real Analyzer, Reviewer, and Synthesizer provider calls, returned SSE stages, evidence cards, arithmetic coverage counts, and a verdict; an early-exit run skipped Synthesizer as designed. The on-demand Explain endpoint made one real Groq call from cached README/tree data, and a repeated click used cached output. These runs predated the corrected hybrid query; final post-repair checks are tracked below.

## Retrieval and role audit on the fully indexed corpus

`backend/retrieval_audit.jsonl` records 10 distinct ideas in each mode, using real Groq Analyzer profiles, the live GitHub Search API, local embedding screening, and (in Hackathon mode) the live Postgres corpus. The final version 4 replay passed **10/10 Normal** and **10/10 Hackathon** cases after the query cleaner update. Normal returned 72 screened GitHub repositories in total (3–8 per case); Hackathon returned 120 corpus candidates (12 per case) and 70 screened GitHub repositories (3–8 per case). These are retrieval candidates, not 12 or 8 guaranteed relevant final cards: the Reviewer still rejects or downgrades them. Four of the 20 cases used a single bounded Analyzer retry to broaden thin GitHub searches. The replay reused the saved real Analyzer profiles from version 3 and made fresh live GitHub and corpus searches. The report records each structured profile, cleaned query, star tier, returned title, similarity, and retry status; these are actual source results, not fixtures or hardcoded UI records.

| Idea | Normal GitHub | Hackathon winners | Hackathon GitHub | Top winner after final hybrid repair |
| --- | ---: | ---: | ---: | --- |
| Lecture study | 8 | 12 | 8 | StudyAI |
| Food waste | 8 | 12 | 8 | Food for Everyone |
| Plant disease | 8 | 12 | 8 | Agri Lens |
| Receipt budget | 8 | 12 | 8 | A Simple Expense Tracker |
| Sign language | 8 | 12 | 8 | Sign Savvy |
| Disaster relief | 3 | 12 | 3 | Relief Connect |
| Medication reminders | 6 | 12 | 8 | Pill Prompt |
| Mental health journal | 8 | 12 | 7 | Journally - Smart Sounding Board |
| Carbon footprint | 7 | 12 | 8 | CO2 CARculator |
| Fake news | 8 | 12 | 4 | Real-Time AI Fact-Checking Agent |

The `backend/corpus_audit.json` final post-repair check independently returned 12 live winners for each of the ten ideas. The hybrid implementation uses top-40 full-text and top-40 vector ranks and combines them in SQL with `1/(60+r_fts) + 1/(60+r_vec)`, then mild recency/theme weights. `backend/scripts/audit_hybrid.py` independently recomputed and matched the exact production top 12 for the lecture case. Its SQL plan used both the GIN full-text index and HNSW vector index and executed in 8.02 ms, below the plan's 40 ms query target. This timing excludes embedding and network/database connection overhead.

The final GitHub query cleaner also removes Boolean filler such as `AND` before taking three significant terms. The complete 20-case version 4 replay passed with no final partial-source warnings. Seventeen cases stepped to the 30-star tier; the other three stopped at 1000, 300, or 100 stars according to their candidate pools.

`backend/live_api_audit_hackathon.json` and `backend/live_api_audit_normal.json` contain the final-code API responses. Both used real Groq Analyzer and Synthesizer calls and a real Gemini Reviewer call. They passed the ordered SSE stages, per-card evidence fields, matrix arithmetic, and strict 10-winner/5-repository display caps. Hackathon kept 4 winner and 5 GitHub cards (all Related) with a `Build on Existing` verdict; Normal kept 5 GitHub cards (all Related) with a `Proceed` verdict. The Hackathon feature counts were 5, 1, 5, 3, 4; Normal counts were 1, 1, 1, 4. Each number exactly matched the saved cards. No single retained project covered the whole stated workflow in either mode. The Hackathon run flagged partial GitHub search coverage after repeated audit traffic, which is surfaced in the response. These examples show nonstatic role output, but they do not prove that every judgment is correct on arbitrary ideas. The prior pooled run is preserved in the corresponding `*_pre_grounding.json` files.

Before connection reuse, the Hackathon end-to-end API check took **82.0 s** and Normal took **72.0 s**. Direct measurements showed a new Neon connection cost 2.3–3.25 s per checkout and the first local ONNX embedding load cost 10.19 s; a repeat embedding took 0.01 s. A bounded `psycopg_pool` (one warm, four maximum connections) reduced repeated serial database checkouts to approximately 0.76 s. The first pooled two-mode run took **44.23 s Normal** and **55.19 s Hackathon**. The final-code two-mode run took **53.96 s Normal** and **62.51 s Hackathon**, with Reviewer calls taking 23.68 s and 39.12 s respectively. Both final runs met the SRS's under-two-minute goal but missed the implementation plan's <45 s gate. The Hackathon GitHub source was partial in both pooled runs after repeated audit requests; the separate version 4 retrieval audit completed all 20 source searches without final partial warnings. The local frontend and Next API proxy returned HTTP 200; the frontend production build, eleven deterministic tests, backend compilation, and API/DB smoke test passed after the relevant changes. Browser Google OAuth with a real user remains untested.

After those full runs, the verdict input/UI was updated to show a code-counted Strong-match total. A separate real Synthesizer call on the recorded Hackathon matrix received `strong_match_count=1` and explicitly described one strong match in its summary; the frontend build passed after this change.

The on-click Explainer was tested with a fresh cached `free-spaced-repetition-scheduler` README and folder tree: one real Groq call returned a bounded, README-backed answer with folder roles marked as inferences; an identical second HTTP request returned cached JSON with zero extra LLM calls. A separate `agent-caption` probe caught and corrected an unsupported translation inference before returning an answer. Reviewer guardrails also prevented a live project's future flashcard plans from being counted as shipped features. These checks reduce specific hallucination modes; they cannot establish a universal zero-hallucination guarantee.

## 2026-10-23 continuation: source-grounding reconfirmation

Manual inspection of the saved full API cards against the cached source text found three specific overcounts. `lecture-to-notes` showed a timestamped transcript but did not document transcript search in the text supplied to Reviewer. The StudyAI submission described searchable study materials and flashcards but did not explicitly document transcript search or key-concept extraction. `true-recall` generated flashcards from selected text but did not document key-concept extraction as a separate capability. The Reviewer instruction now names these failure modes. A conservative post-Reviewer evidence gate checks transcript-search and concept-extraction claims against the text actually supplied to Reviewer and removes unconfirmed feature IDs before the matrix is counted. When it removes an ID, the card reason is regenerated from the supported and unconfirmed feature sets. Reviewer reasons and Synthesizer summaries are also scoped to the supplied evidence or reviewed sample rather than asserting that an undocumented feature is absent. This gate can cause false negatives for unusual paraphrases; it is a safeguard against the observed false positives, not a proof of universal factual accuracy.

Two fresh ASGI API flows then used actual Groq Analyzer/Synthesizer calls and actual Gemini Reviewer calls. Normal mode returned five GitHub cards, no partial-source warning, a `Proceed` verdict, and feature counts of 1, 0, 1, 1, 4 for transcription, transcript search, summaries, flashcards, and spaced repetition. It took 54.6 seconds. Hackathon mode returned nine winner cards and two GitHub cards, no partial-source warning, one Strong match, a `Differentiate` verdict, and feature counts of 10, 2, 2, 3, 0 for transcription, searchable transcripts, concept extraction, flashcards, and spaced repetition. It took 69.1 seconds. The responses in `backend/live_api_audit_normal.json` and `backend/live_api_audit_hackathon.json` were refreshed by these runs. The Hackathon response differed substantially from the earlier one, including its retrieved projects, card counts, Strong-match count, and verdict; it was generated from live retrieval and LLM judgments, not a fixed response template. Twelve local tests and backend compilation passed after these changes. A final deterministic wording adjustment after the live calls scopes “no project” to “no reviewed project is evidenced to provide”; the saved JSON is an audit artifact from just before that adjustment.

Further live quality probes found that a broad education-domain match let a LeetCode tracker through as Related to lecture study; a tighter Reviewer instruction classified it as No match while preserving directly reusable spaced-repetition libraries. A combined Analyzer feature (`Export & LMS Integration`) also let Anki export be counted as LMS support. The latest Analyzer instruction removes a forced 4–8-feature minimum, requires only capabilities stated in the idea, and keeps separate capabilities atomic. Three fresh Groq profiles then returned four stated lecture features, two plant-disease features, and three receipt-budget features without the earlier invented LMS/offline/export additions. The final UI calls unconfirmed features “Not mentioned in evidence.” Synthesizer input now uses that same language; a real call on the saved Hackathon matrix reported two strong matches in natural prose without claiming unseen features were absent. The combined-feature Reviewer probe still marked Anki export as covering the old composite feature, so deterministic matrix code now requires evidence for each side of a combined feature name. It rejected that exact saved `true-recall`/LMS case. This conservative check may omit legitimate paraphrased matches. The final full API runs used these prompt and matrix refinements and produced the profiles, cards, and counts described above.

## Requirements status against the three supplied PDFs

The later user request made sign-in optional and asked for signed-in overview history. The backend now accepts guest Profile, Analyze, and Explain requests with the same daily numeric limits as accounts. A random browser guest identifier is hashed for quota counting; no guest idea or result is stored. Signed-in completed analyses save the idea, mode, verdict summary, feature counts, and up to five source links in `analysis_overviews`; account deletion cascades to those rows. The homepage has an explicit **Sign in / Sign up** control, a guest continuation path, and a signed-in history panel. New Google users are created by the existing token verification path.

An API smoke test using the real database and simulated Google verification returned 200 for guest Profile, Analyze, and Explain; 401 for guest History; one saved overview after a signed-in Analyze; and zero overview rows after account deletion. A separate real guest Normal-mode run through the Next.js proxy made actual model/retrieval calls, completed all five SSE stages in 40.2 seconds, and left zero saved overview rows. The frontend production build, backend compilation, and twelve local tests passed. The served homepage and both health URLs returned HTTP 200 after restarting the services. A real browser Google sign-in remains for manual verification.

## Self-RAG failure and live progress repair — 2026-10-23

The user's screenshot `Screenshot_20261023_214553.png` showed 12 winner and 8 GitHub candidates screened, then a generic “Analysis could not complete” error and empty-looking result sections. The backend log identified the cause after retrieval: Gemini Reviewer returned HTTP 429, and the large fallback Reviewer request was rejected by Groq with HTTP 413/429. The previous UI rendered zero reviewed matches even though review had failed; that was misleading.

Reviewer input is now split into batches of at most six candidates. Groq fallback evidence is compacted to a bounded size, and a rate-limit response triggers a bounded retry delay. If all Reviewer providers fail, the API emits `review_unavailable` with the screened candidate list and any completed review cards; it does not claim there are no matches. A Synthesizer outage similarly leaves reviewed cards and the matrix visible. The UI shows screened projects separately from confirmed matches, including when review finishes with no close match.

The Analyzer and analysis endpoints now stream actual stage and provider events through a Next.js route that preserves SSE streaming. A timed proxy run confirmed `profile_started` and the Groq Analyzer call at 4.3 seconds, Analyzer completion at 7.0 seconds, embedding start at 8.3 seconds, and corpus/GitHub candidate screening at 29.6 seconds. The earlier Next.js rewrite delivered all stages together only after the request ended. The left process panel now displays these events as they arrive, including provider failures, retries, Reviewer batch progress, and Synthesizer completion. The on-click Explainer also has a streamed route for its provider calls and cache hits. This is process telemetry from running code, not a timer-based animation.

The Self-RAG idea also exposed a retrieval miss. A generated GitHub query used a non-ASCII hyphen and extra ANDed words; the official `AkariAsai/self-rag` repository was excluded from the eight screened candidates despite satisfying the star/activity gates. The pipeline now preserves a short hyphenated framework name stated at the beginning of an idea as an exact GitHub query and ranks a repository with that exact name ahead of generic semantic matches while retaining its real cosine score. A direct live GitHub search then screened `AkariAsai/self-rag` first; a real Groq Reviewer call on its cached README labeled it **Strong**. In a subsequent full guest Hackathon run through the streaming frontend route with the exact user idea, problem statement, and `AI/ML` track, the API screened 12 winners and 8 repositories, reviewed all 20 candidates in four bounded batches, displayed `self-rag` as **Strong** alongside related projects, and returned a `Differentiate` verdict in 84.7 seconds. Gemini was still rate-limited, so the real Groq fallback handled review. No response text or match list was hardcoded for this idea. The frontend build and thirteen deterministic tests passed after this repair.

| Requirement group | Status and evidence |
| --- | --- |
| Fixed eight-step pipeline and four bounded roles | Implemented. Analyzer/profile → code retrieval/README preparation → batched Reviewer → code matrix → Synthesizer, with Explainer only on click. Full API checks exercised all stages and separate Explain check exercised Role 4. |
| Both modes, editable structured profile, source cards, matrix, verdict | Implemented and exercised by live API runs. Frontend renders the controls and results; a production build passed. Real browser sign-in and streamed UI interaction still require a user session. |
| Recognized winner corpus, ten-year retention, short excerpts, local embeddings | 40,000 awarded Devpost projects, 6,158 hackathons, 40,000 embeddings, 280.14 MB relation after the 2026-10-24 refresh; CLI supports manual import, stats, prune, and takedown. Devfolio has no loaded records. |
| Hybrid corpus and live starred GitHub search | Implemented and measured as above. Winner/repository URL overlap exclusion, star stepping, recent activity/fork/archive gates, local cosine screening, caching, and a single Analyzer retry are exercised by the retrieval audit. |
| Evidence, confidence, and unsupported-feature control | Implemented with evidence excerpt/basis on cards and deterministic feature counts. Reviewed examples and targeted fixes passed. Human review of broader judgment quality is still needed. |
| Provider routing and schema contracts | Groq/Gemini strict JSON roles passed ten live idea contract checks. Primary/fallback routing exists; free-tier availability and rate limits remain external dependencies. |
| Privacy, source compliance, and operations | Guest ideas/results are not stored in the DB; signed-in completed analyses save an overview only. Secrets are env based; offline public datasets are attributed with original links; no live Devpost scraping. Manual refresh and takedown CLIs exist. A local systemd user timer was enabled on 2026-10-24 for every other month; hosted scheduling remains to be configured at deployment. |
| Zero-cost hosting and account sign-in | Render Free backend and Vercel Hobby frontend are configured in source but not published. The lighter ONNX-only container was tested under Render Free's 512 MB and 0.1 CPU limits; real browser OAuth and hosted HTTPS remain outstanding. |

## Gates still to complete

- Review the 50 generated queries against their linked sources and calibrate on human-verified pairs.
- Test Google sign-in and the complete streamed UI interaction with a browser account after the GitHub push and hosted deployment.
- Reduce end-to-end latency if the implementation plan's <45 s gate must be met. The latest Self-RAG Hackathon run took 84.7 s with repeated Gemini quota failures and bounded Groq retries; the SRS's under-two-minute goal was met.
- Review broad or composite features during the profile gate. The matrix guard rejected the known Anki/LMS overcount, but absolute hallucination freedom remains unverified.
- Configure an independent two-month corpus refresh scheduler if the local workstation will no longer perform it; Render Free does not provide a free cron service. Add newer permitted winner data through the manual import path if the configured public datasets remain stale.

## 2026-10-24 local verification after repository walkthrough update

- The two-month systemd user timer is active; its next run is 2026-11-01 03:00 IST. A manually triggered full refresh exited successfully. The database then contained 40,000 recognized projects, 40,000 embeddings, and 6,158 hackathons. The newest project date is 2026-04-30, matching the latest configured upstream snapshot; the refresh schedule cannot create newer winner records until a configured source or manual import supplies them.
- A direct Postgres hybrid probe for the lecture-study profile found 40 FTS and 40 pgvector candidates. Of the final 12 RRF winners, 7 appeared in both branches, 3 in FTS only, and 2 in vector only. This confirms both branches contribute to actual results.
- A new live Hackathon analysis through the Next.js proxy screened 12 winners and 4 GitHub repositories. Groq Qwen reviewed batches of 12 and 4; Groq GPT-OSS synthesized 7 cards into `Differentiate`, with no partial-source warning in 89.1 seconds. A live Normal analysis screened 8 GitHub repositories, reviewed all 8 in one Qwen call, then synthesized one card into `Differentiate`, with no partial warning in 9.6 seconds. A separate live Analyzer request produced five distinct GitHub queries via Groq GPT-OSS.
- The on-click Explainer now upgrades old shallow repository caches, fetches the complete available GitHub tree, and uses up to 10,000 cleaned README characters. For `HHousen/lecture2notes`, the live API returned 115 paths, including deeply nested files, a detailed README-grounded workflow, and structural role notes. The response passed the revised input-method validator; a repeated request through the running frontend returned the cached version 2 response. The UI shows every path, conventional file-type labels, and direct GitHub links, while marking structural roles as inferences and admitting partial trees. GitHub's recursive tree has documented size limits, so the backend expands truncated subtrees and flags any remaining incompleteness.
- Python compilation, all 14 deterministic tests, and the Next.js production build passed. Local HTTP checks returned 200 for the frontend and backend documentation. The live frontend remains at `http://127.0.0.1:3000` and backend at `http://127.0.0.1:8000`.

## 2026-10-26 free-hosting preparation

- The API now uses ONNX Runtime directly, with the same BGE-small CLS pooling,
  tokenization, and L2 normalization as the former SentenceTransformer ONNX
  path. Four representative texts, including a long statement, matched the
  former vectors to a maximum absolute difference of 2.98e-8. Existing
  Postgres embeddings remain compatible.
- The Docker build context is 662 KB, excluding corpus files and audits. The
  API image builds successfully and does not install PyTorch or pyarrow. Under
  a 512 MB memory and 0.1 CPU Docker limit, encoding eight short texts took
  about 25 seconds and reached 276 MB peak RSS. A live Neon hybrid retrieval
  in the same constrained container returned 12 winners at 285 MB peak RSS.
- The constrained API container returned `{"status":"ok"}` at `/api/health`.
  The built Next.js server proxied the same endpoint successfully after the
  container started. All 28 deterministic backend tests and the frontend
  production build passed. No LLM quota was consumed in these hosting checks.
- `render.yaml` requests only Render's Free plan; the frontend targets Vercel
  Hobby. Neither service has been published yet. GitHub repository and hosting
  account access are still required, followed by hosted analysis, OAuth, and
  live streamed-UI checks. The local corpus refresh timer continues to update
  the shared Neon database when this workstation runs.
