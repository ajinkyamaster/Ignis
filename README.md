# Ignis

Ignis checks a software idea against recognized hackathon submissions and GitHub repositories. It combines PostgreSQL full-text search, vector similarity, GitHub search, README evidence, and a four-role LLM pipeline. Anyone can use the app without an account. Analyses are not saved as user history; users can download their evidence report.

**Project status:** This repository is a source-first portfolio project. There is no hosted demo at present. The app runs locally with a PostgreSQL/pgvector database, a GitHub token, and Groq/Gemini API keys. Automated tests use mocks and do not consume provider quota.

## How it works

1. **Analyzer** turns the idea into an editable profile of its users, workflow, stated features, and GitHub search queries.
2. **Retrieval** combines full-text and pgvector search of hackathon submissions with GitHub API search, then fetches bounded README or submission evidence. Normal mode searches GitHub; Hackathon mode also searches the winner corpus.
3. **Reviewer** judges retrieved candidates in batches against the stated features. Python evidence checks remove feature credits that the supplied text does not support.
4. **Coverage matrix** is built deterministically from the supported judgments. **Synthesizer** uses that matrix to suggest a direction and possible differentiators. **Explainer** runs only when a user opens a repository walkthrough.

See [orchestrator.py](backend/app/pipeline/orchestrator.py), [corpus_search.py](backend/app/pipeline/corpus_search.py), [github_search.py](backend/app/pipeline/github_search.py), and [matrix_math.py](backend/app/pipeline/matrix_math.py) for the pipeline. [router.py](backend/app/llm/router.py) handles structured provider calls, fallback, and the temporary role cache.

## Run locally

Use Python 3.12, Node.js, and PostgreSQL with the `vector` extension. From the repository root:

```bash
python3.12 -m venv .venv
.venv/bin/pip install -r backend/requirements.txt
source .venv/bin/activate
cp .env.example .env
```

Fill in `DATABASE_URL`, `GITHUB_TOKEN`, `GROQ_API_KEY`, and `GEMINI_API_KEY` in the private `.env`. Build, load, and embed a corpus using the commands in [Evaluation and corpus preparation](#evaluation-and-corpus-preparation); `load` creates the database schema. The first embedding-model download needs network access.

Start the API:

```bash
cd backend
../.venv/bin/uvicorn app.main:app --reload --port 8000
```

In another terminal, start the frontend:

```bash
cd frontend
npm ci
npm run dev
```

Open `http://localhost:3000`. The frontend API proxy uses `http://localhost:8000` by default, or the server-side `BACKEND_URL` setting. Do not put provider keys in `NEXT_PUBLIC_` variables.

## Project layout

- `backend/app`: FastAPI, four strict Pydantic LLM roles, Postgres/pgvector search, GitHub API discovery, cache, SSE orchestration.
- `backend/scripts/build_corpus.py`: adapted from the supplied script; dataset download, corpus build, manual imports, load, embed, prune, stats.
- `backend/scripts/eval_pipeline.py`: Phase 1 50-pair retrieval benchmark and similarity gate calibration.
- `frontend`: Next.js UI, editable profile gate, live process panel, winner/repo cards, coverage matrix, verdict, Explain drawer, and downloadable evidence report.

## Evaluation and corpus preparation

The retrieval threshold still needs a human-labeled benchmark before it should be treated as calibrated. Use a PostgreSQL database with `pgvector`, a GitHub token, and Groq/Gemini keys. The backend and corpus CLI load the private `.env` automatically. Never commit secrets.

Use 50 **human-labeled** idea-workflow and positive-project pairs in JSONL form. The local provisional review CSV is excluded from Git; a fresh clone must prepare its own `backend/eval_pairs_review.csv` with `workflow`, `positive_text`, `source_url`, `title`, and `human_valid` columns. Inspect each linked project, mark `human_valid` as `yes` or `no`, and replace rejected pairs until at least 50 are valid. Export and evaluate with:

```bash
python backend/scripts/export_reviewed_pairs.py backend/eval_pairs_review.csv backend/eval_pairs_verified.jsonl
python backend/scripts/eval_pipeline.py backend/eval_pairs_verified.jsonl
```

Compare Recall@12 and the 5th-percentile true-positive cosine score. Set `SIMILARITY_CUTOFF` based on this calibration. The `0.48` example value is only a provisional starting value. Check current provider quotas in the Groq and Gemini consoles and run sample ideas through all four JSON roles. Review thin versus detailed README confidence judgments.

For the 1,000-row storage benchmark:

```bash
cd backend
python scripts/build_corpus.py download
python scripts/build_corpus.py build --limit 1000
python scripts/build_corpus.py load
python scripts/build_corpus.py embed
python scripts/build_corpus.py stats --budget-mb 350
```

Record KB per row before running the full backfill.

## Corpus maintenance

After the benchmark, run `build` without `--limit`. If the full corpus exceeds the measured capacity, run `select-budget --input corpus_full.jsonl --out corpus.jsonl --max-rows 40000` before `load`, then run `embed` and `prune --budget-mb 350` when over budget or when expired records need removal. The current 40,000-row corpus measures about 274 MB with its HNSW index after compaction; see `VALIDATION.md`. `python backend/scripts/refresh_corpus.py` runs the refresh cycle. An optional local systemd user timer is provided in `ops/ignis-corpus-refresh.timer`; it does not run for someone who only clones this repository. `import-manual --input file.jsonl` accepts curated recognized Devfolio/Devpost projects; each row needs `submission_url`, `title`, `prizes`, `hackathon_date`, and `platform`, plus optional descriptions, tags, and repo URL. It appends to `corpus.jsonl`; `load` deduplicates on URL and skips unchanged rows. No live Devpost scraping is included. The script strips email addresses and never reads team member fields. A refresh can only ingest data available from its configured datasets or manual imports; as of 2026-10-24, the newest source winner is dated 2026-04-30.

The AlphaHack source repeats project-wide awards on each event submission row. Ignis deduplicates those awards and labels the awarding event as unverified; the displayed hackathon is a listed submission, not a verified winning event. The configured upstream datasets have not added a winner newer than 2026-04-30, so the two-month refresh cannot guarantee a current corpus without another permitted data source.

To create tables directly, run `psql "$DATABASE_URL" -f backend/app/db/schema.sql`. `load` also creates the schema. For an older installation, review and apply migrations before loading because `CREATE TABLE IF NOT EXISTS` does not add columns to existing tables.

The prune command deletes expired cache, projects older than ten years, low-value records, then oldest six-month groups as needed. If the relation remains over budget after deletion, it uses `VACUUM FULL` to reclaim physical size; schedule that operation outside peak usage because PostgreSQL locks the corpus table. Audit results appear in `ingestion_runs`.

## API and limits

- `POST /api/profile`: structured idea profile. The user may edit it before searching.
- `POST /api/profile/stream`: streamed Analyzer start, provider attempts, and completed profile; used by the UI.
- `POST /api/analyze`: SSE events for embedding, corpus and GitHub search, candidate screening, README evidence, bounded Reviewer batches, provider attempts/fallback, matrix, and Synthesizer. A provider outage returns `review_unavailable` or `synthesis_unavailable` with the work already completed.
- `POST /api/explain`: an on-click project-working walkthrough grounded in a bounded excerpt of the cached README (up to 6,500 characters) and a representative folder sample. The UI separately receives every tracked GitHub folder/file path. Large GitHub trees are expanded subtree by subtree when the recursive response is truncated; a partial-tree flag is shown if GitHub cannot provide the full tree. Repeat clicks use cached JSON.
- `POST /api/explain/stream`: streamed Explainer status, provider attempts, cache hit, and the same walkthrough; used by the UI. File contents are not fetched or reviewed.
Profile, analysis, and Explain are open to everyone with daily numeric limits. Anonymous quota usage is counted under a browser-generated random identifier; new idea text and analysis results are not saved to the database. Validated model outputs, including profiles derived from ideas, may remain temporarily in backend memory for up to an hour. Download the evidence report to keep a copy. Account and overview tables from an older database deployment are not read by this version and require a separate data cleanup if they exist.

The API admits at most `MAX_CONCURRENT_JOBS` active profile, analysis, or Explain jobs (default 3); excess requests receive HTTP 429 and can be retried. `LLM_DAILY_CALL_BUDGET` (default 200) counts every outbound provider request, including failed attempts and format fallbacks, across all visitors in the running backend process. It resets at the next UTC day or when that process restarts. Only successful, validated role responses are cached, keyed by a SHA-256 hash of the exact role input, instructions, output schema, and configured model names. The cache has a one-hour TTL and caps of 256 entries and 32 MB by default. It lives in Python process memory; it is cleared on restart and is not shared between workers or servers. The included Docker command runs one worker. For multi-instance deployment, move the shared budget and cache to a common store such as Redis before scaling. Unique ideas still require their normal LLM calls.

The retrieval shortlist is capped at 12 corpus submissions and 8 GitHub repositories; these are candidate limits, not guaranteed match counts. The review display keeps at most 10 winners and 5 GitHub repositories with verified overlap. Corpus search uses indexed PostgreSQL full text and pgvector nearest neighbors, then reciprocal rank fusion; its keyword branch spans several profile terms and boosts title matches. GitHub thresholds step through 1000, 300, 100, and 30 stars. GitHub search uses two distinctive terms per Analyzer query and reserves candidates across different query angles before filling the eight-repository screening pool by similarity. A short named framework at the start of an idea is also searched by its exact repository name. Search responses are cached in memory for 15 minutes, and rate-limit responses trigger a short cooldown. A thin pool triggers at most one broader Analyzer call. Zero candidates exits without Reviewer or Synthesizer. Reviewer requests use up to 12 candidates per batch and split further when a provider rejects a large batch. Groq fallback evidence retains feature-relevant excerpts within its token budget. The post-Reviewer gate removes feature credits without direct evidence, and cards with no verified user feature are excluded from confirmed matches. The UI shows the retrieved total, reviewed total, confirmed match count, and all retrieved links; missing feature coverage means “not mentioned in evidence.”

## Tests

The frontend now includes an evidence explorer, feature filters, Markdown report downloads, request cancellation, and timestamped live events. See [frontend/README.md](frontend/README.md) for behavior and the offline browser regression suite. Exploration and report export use the returned evidence without additional provider calls.

```bash
python -m unittest discover -s backend/tests -v
python -m compileall -q backend
cd frontend && npm run build
```

The current local deterministic tests cover coverage set arithmetic, conservative feature evidence checks, repository URL normalization, named framework search, Devfolio section parsing, README noise removal, full repository tree expansion, budget selection, strict provider schemas, GitHub query stepping, grounded Explain output, bounded empty results, Reviewer outage handling, cache reuse, and LLM call limits. Use `.venv/bin/python` if your system Python lacks the installed dependencies. These tests do not establish live provider quality or retrieval recall.

## Current validation status

This repository has no public deployment. It includes a Dockerfile and `render.yaml` for a possible future deployment, but the portfolio claim is about the implemented pipeline and reproducible local workflow. Corpus data is excluded from Git, so a fresh clone must build and load its own corpus before Hackathon mode has winner results. Normal mode still needs the database for guest quotas and repository context.

The 50-pair retrieval benchmark is prepared for human review but is not yet a verified accuracy result. `VALIDATION.md` records earlier storage and pipeline checks; it should not be read as proof that every new idea will receive a correct verdict. For a deliberate live schema check after configuring keys, run `python backend/scripts/validate_roles.py`. It makes 40 LLM calls and verifies contracts rather than human judgment quality.
