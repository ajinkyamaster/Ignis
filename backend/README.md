# Ignis API

FastAPI backend for Ignis. The Docker image includes the ONNX BGE-small model
and API dependencies only. It reads the winner corpus from the existing
Postgres/pgvector database; corpus ingestion runs separately.

Configure `DATABASE_URL`, `GITHUB_TOKEN`, `GROQ_API_KEY`, and `GEMINI_API_KEY`
in a private local `.env` to run the complete app. The service exposes
`GET /api/health` and listens on the host-provided `PORT` in Docker.

The single-worker service limits active jobs and outbound LLM calls, and keeps
validated role outputs in a bounded, temporary in-memory cache. Defaults and
optional tuning variables are documented in the root README and `.env.example`.

See the root `README.md` for local setup, corpus preparation, and validation status.
