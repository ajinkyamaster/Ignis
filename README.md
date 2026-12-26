# Ignis

Ignis checks a finalized software idea against recognized hackathon submissions and maintained GitHub repositories. It follows the four-role, eight-step pipeline in the three documents under `../docs/`: Analyzer → deterministic retrieval and README preparation → Reviewer → deterministic coverage matrix → Synthesizer. Explainer runs only after a card click. Guests can use the full analysis workflow without saving ideas or result overviews. Signed-in users can review saved overviews of completed analyses.

## Project layout

- `backend/app`: FastAPI, four strict Pydantic LLM roles, Postgres/pgvector search, GitHub API discovery, cache, SSE orchestration.
- `backend/scripts/build_corpus.py`: adapted from the supplied script; dataset download, corpus build, manual imports, load, embed, prune, stats.
- `backend/scripts/eval_pipeline.py`: Phase 1 50-pair retrieval benchmark and similarity gate calibration.
- `frontend`: Next.js UI, optional Google sign-in/sign-up, guest access, signed-in overview history, editable profile gate, live process panel, winner/repo cards, coverage matrix, verdict, Explain drawer.

## Phase 1: validation before production backfill

The implementation plan calls for live checks before locking operational constants. Prepare a Neon Postgres database with `pgvector`, Google OAuth web client, GitHub token, and Groq/Gemini keys. Copy `.env.example` to a private `.env` and populate it; the backend and corpus CLI load it automatically. Never commit secrets. `GOOGLE_CLIENT_ID` must match `NEXT_PUBLIC_GOOGLE_CLIENT_ID` in the frontend environment.

Use 50 **human-labeled** idea-workflow and positive-project pairs in JSONL form. The provisional set is prepared in `backend/eval_pairs_review.csv`: inspect each linked project, mark `human_valid` as `yes` or `no`, and replace rejected pairs until at least 50 are valid. Export and evaluate with:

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

A local Python environment with `pip install -r backend/requirements.txt` is required. The first ONNX model download needs outbound network access. The database needs the `vector` extension. Record KB per row before running the full backfill.

## Phase 2: corpus backfill and maintenance

After the benchmark, run `build` without `--limit`. If the full corpus exceeds the measured capacity, run `select-budget --input corpus_full.jsonl --out corpus.jsonl --max-rows 40000` before `load`, then run `embed` and `prune --budget-mb 350` when over budget or when expired records need removal. The current 40,000-row corpus measures about 274 MB with its HNSW index after compaction; see `VALIDATION.md`. `python backend/scripts/refresh_corpus.py` runs the refresh cycle. The local systemd user timer in `ops/ignis-corpus-refresh.timer` is enabled for 03:00 IST on January, March, May, July, September, and November 1; `Persistent=true` catches missed runs after login. Verify with `systemctl --user list-timers ignis-corpus-refresh.timer` and inspect runs with `journalctl --user -u ignis-corpus-refresh.service`. The timer is local to this workstation; deployment needs its own scheduler. `import-manual --input file.jsonl` accepts curated recognized Devfolio/Devpost projects; each row needs `submission_url`, `title`, `prizes`, `hackathon_date`, and `platform`, plus optional descriptions, tags, and repo URL. It appends to `corpus.jsonl`; `load` deduplicates on URL and skips unchanged rows. No live Devpost scraping is included. The script strips email addresses and never reads team member fields. A refresh can only ingest data available from its configured datasets or manual imports; as of 2026-10-24, the newest source winner is dated 2026-04-30.

The AlphaHack source repeats project-wide awards on each event submission row. Ignis deduplicates those awards and labels the awarding event as unverified; the displayed hackathon is a listed submission, not a verified winning event. The configured upstream datasets have not added a winner newer than 2026-04-30, so the two-month refresh cannot guarantee a current corpus without another permitted data source.

To create tables directly, run `psql "$DATABASE_URL" -f backend/app/db/schema.sql`. `load` also creates the schema. For an older installation, review and apply migrations before loading because `CREATE TABLE IF NOT EXISTS` does not add columns to existing tables.

The prune command deletes expired cache, projects older than ten years, low-value records, then oldest six-month groups as needed. If the relation remains over budget after deletion, it uses `VACUUM FULL` to reclaim physical size; schedule that operation outside peak usage because PostgreSQL locks the corpus table. Audit results appear in `ingestion_runs`.

## Run locally

```bash
cd backend
../.venv/bin/uvicorn app.main:app --reload --port 8000
```

In another terminal:

```bash
cd frontend
npm install
npm run dev
```

Open `http://localhost:3000`. Use Ignis as a guest immediately, or choose **Sign in / Sign up** to continue with Google and save completed analysis overviews. The first Google sign-in creates an account. The left process panel shows actual Analyzer, retrieval, evidence, Reviewer, provider fallback, and Synthesizer events as the request runs. Set `BACKEND_URL` for the streaming frontend API route (default `http://localhost:8000`). The frontend should receive `NEXT_PUBLIC_GOOGLE_CLIENT_ID`; the backend should receive the matching `GOOGLE_CLIENT_ID` and `DATABASE_URL` and provider credentials. Do not expose `DATABASE_URL` or API keys through `NEXT_PUBLIC_` variables.

For local Google sign-in, add `http://localhost:3000` (and Google's recommended `http://localhost`) to **Authorized JavaScript origins** on the same Google Cloud OAuth Web client used by both environment variables. The local frontend redirects `http://127.0.0.1:3000/` to `http://localhost:3000/` because Google treats those as distinct origins. A production frontend domain must be added separately. Guest analysis works without Google sign-in.

## API and limits

- `POST /api/profile`: structured idea profile. The user may edit it before searching.
- `POST /api/profile/stream`: streamed Analyzer start, provider attempts, and completed profile; used by the UI.
- `POST /api/analyze`: SSE events for embedding, corpus and GitHub search, candidate screening, README evidence, bounded Reviewer batches, provider attempts/fallback, matrix, and Synthesizer. A provider outage returns `review_unavailable` or `synthesis_unavailable` with the work already completed.
- `POST /api/explain`: an on-click project-working walkthrough grounded in a bounded excerpt of the cached README (up to 6,500 characters) and a representative folder sample. The UI separately receives every tracked GitHub folder/file path. Large GitHub trees are expanded subtree by subtree when the recursive response is truncated; a partial-tree flag is shown if GitHub cannot provide the full tree. Repeat clicks use cached JSON.
- `POST /api/explain/stream`: streamed Explainer status, provider attempts, cache hit, and the same walkthrough; used by the UI. File contents are not fetched or reviewed.
- `GET /api/history`: returns the latest 25 completed analysis overviews for the signed-in account; guests receive 401.
- `DELETE /api/account`: deletes identity, quota counters, and saved overviews.

Profile, analysis, and Explain work for guests and signed-in users with the same daily numeric limits. Guest usage is counted under a browser-generated random identifier; it does not save idea text or results. Signed-in completed analyses save the idea, mode, verdict summary, feature counts, and up to five source links. Early-exit and failed analyses do not create history entries. Signing out does not delete saved history; deleting the account does.

The retrieval shortlist is capped at 12 corpus submissions and 8 GitHub repositories; these are candidate limits, not guaranteed match counts. The review display keeps at most 10 winners and 5 GitHub repositories with verified overlap. Corpus search uses indexed PostgreSQL full text and pgvector nearest neighbors, then reciprocal rank fusion; its keyword branch spans several profile terms and boosts title matches. GitHub thresholds step through 1000, 300, 100, and 30 stars. GitHub search uses two distinctive terms per Analyzer query and reserves candidates across different query angles before filling the eight-repository screening pool by similarity. A short named framework at the start of an idea is also searched by its exact repository name. Search responses are cached in memory for 15 minutes, and rate-limit responses trigger a short cooldown. A thin pool triggers at most one broader Analyzer call. Zero candidates exits without Reviewer or Synthesizer. Reviewer requests use up to 12 candidates per batch and split further when a provider rejects a large batch. Groq fallback evidence retains feature-relevant excerpts within its token budget. The post-Reviewer gate removes feature credits without direct evidence, and cards with no verified user feature are excluded from confirmed matches. The UI shows the retrieved total, reviewed total, confirmed match count, and all retrieved links; missing feature coverage means “not mentioned in evidence.”

## Tests

```bash
python -m unittest discover -s backend/tests -v
python -m compileall -q backend
cd frontend && npm run build
```

The current local deterministic tests cover coverage set arithmetic, conservative feature evidence checks, repository URL normalization, named framework search, Devfolio section parsing, README noise removal, full repository tree expansion, budget selection, strict provider schemas, GitHub query stepping, grounded Explain output, bounded empty results, and Reviewer outage handling. Use `.venv/bin/python` if your system Python lacks the installed dependencies. Live database, provider, corpus, OAuth, and frontend build validation require the services and dependency installs above.

## Deployment

For a personal demo without a billing account, use the free Render web service in
[`render.yaml`](render.yaml) for the FastAPI container, Vercel Hobby for the
Next.js frontend, and the existing Neon Postgres/pgvector database. The Docker
image includes only the ONNX embedding runtime and caches BGE-small at build
time. It does not need a Hugging Face Space or a model download at startup.

1. Put this source in a private GitHub repository. Confirm `.env`,
   `frontend/.env.local`, corpus files, and local audit data are excluded before
   pushing. Do not expose provider keys in the repository.
2. In Render, create a Blueprint from this repository using `render.yaml`.
   Select only the **Free** web service plan. Provide `DATABASE_URL`,
   `GITHUB_TOKEN`, `GROQ_API_KEY`, `GEMINI_API_KEY`, and `GOOGLE_CLIENT_ID` in
   Render's private environment-variable prompt. Do not add a payment method.
   Wait for `https://<render-service>.onrender.com/api/health` to return
   `{"status":"ok"}` and note the service URL.
3. In Vercel, import the same repository as a Next.js project with root
   directory `frontend/` on the **Hobby** plan. Set server-side `BACKEND_URL`
   to the Render service URL and `NEXT_PUBLIC_GOOGLE_CLIENT_ID` to the same
   Google OAuth web-client ID used in Render. The API proxy's maximum duration
   is 300 seconds to allow streamed analyses.
4. Add the final Vercel URL as an Authorized JavaScript origin on that Google
   OAuth web client. Open the frontend as a guest, then check sign-in, profile,
   normal analysis, hackathon analysis, live process events, and Explain.
   Check the Render and Vercel dashboards still show their free plans.

Render Free has 512 MB RAM and 0.1 CPU, and sleeps after 15 minutes without
traffic. The first request after sleep may take about a minute to start. It
also has monthly instance-hour, bandwidth, and build limits; without a payment
method Render suspends the service or builds at the applicable limit rather
than charging. Vercel Hobby is for personal, non-commercial use. The deployed
API is public and still consumes the configured GitHub/LLM free-tier quotas
when visitors run analyses. A free-tier quota outage is surfaced to the user;
the application does not fabricate a completed analysis.

The API service does not perform corpus refresh while idle. The existing local
systemd timer updates the shared Neon database every two months after this
workstation runs; `Persistent=true` catches missed local runs at login. Hosted
refresh scheduling is a separate task if this computer will no longer be used
for maintenance. The current public winner source itself may still lag behind
the refresh interval, as explained above.

For the live ten-idea schema check, run `python backend/scripts/validate_roles.py` after keys and dependencies are available. Inspect the JSON output and provider dashboards. It makes 40 LLM calls, so run it deliberately within your quota. It exercises output contracts; human review is still required to judge workflow accuracy and thin-README confidence.
