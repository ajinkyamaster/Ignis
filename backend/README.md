# Ignis API

FastAPI backend for Ignis. The Docker image includes the ONNX BGE-small model
and API dependencies only. It reads the winner corpus from the existing
Postgres/pgvector database; corpus ingestion runs separately.

The root `render.yaml` provisions a free Render web service. Configure
`DATABASE_URL`, `GITHUB_TOKEN`, `GROQ_API_KEY`, `GEMINI_API_KEY`, and
`GOOGLE_CLIENT_ID` as private environment variables. The service exposes
`GET /api/health` and listens on the host-provided `PORT`.

See the root `README.md` for deployment and corpus refresh instructions.
