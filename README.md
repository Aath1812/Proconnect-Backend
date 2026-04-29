# ProConnect — Event-Driven Resume Screening Engine

A production-grade, asynchronous ATS (Applicant Tracking System) built to solve the **Monolithic Blocking Problem** in HR tech.

## How It Works

1. **Recruiter pastes any Job Description** (no hardcoded roles)
2. **Candidate uploads their PDF resume**
3. **API Gateway** returns HTTP 202 instantly — the event loop never blocks
4. **BullMQ Worker** picks up the task from Redis and runs the pipeline:
   - Extracts text from the PDF
   - Scrubs PII (emails, phone numbers)
   - Segments resume into sections (Experience, Skills, Education)
   - **AI extracts required skills from the JD** (Qwen 2.5 via Hugging Face)
   - **Deterministic multi-factor scoring:** 40% Keyword Presence + 40% Sectional Priority + 20% Experience Duration
   - **AI generates actionable feedback** for the candidate
5. **Frontend** receives live results via Server-Sent Events (SSE)

## Project Structure

```
Proconnect-Backend/      ← Express API Gateway + BullMQ Worker
  api_gateway.js         ← HTTP server, auth, file upload, SSE stream
  background_processor.js  ← BullMQ worker pipeline
  database.js            ← MongoDB connection
  models/
    User.js              ← Auth user schema
    Application.js       ← Resume application schema
  services/
    ai.js                ← Hugging Face: JD keyword extraction + candidate feedback
    clean.js             ← PII scrubbing + tech token protection (C++, Node.js)
    score.js             ← Deterministic weighted ATS scoring algorithm
    segment.js           ← Resume section parser (Experience, Skills, Education)

Proconnect-Frontend/     ← React + Vite + Tailwind
  src/App.jsx            ← Single-page UI
```

## Local Setup

### Prerequisites
- Node.js 18+
- Docker Desktop (for MongoDB + Redis)

### Run the full stack
```bash
# From the root Proconnect-1/ directory
npm run dev
```
This starts Docker (Mongo + Redis), the API Gateway, the BullMQ Worker, and the Vite dev server simultaneously.

### Environment Variables (`Proconnect/.env`)
```env
MONGO_URI=mongodb://localhost:27017/proconnect
REDIS_URL=redis://localhost:6379
JWT_SECRET=your_secret_key_here
HUGGINGFACE_API_KEY=hf_your_token_here
PORT=3000
WORKER_HEALTH_PORT=3001
```

## API Endpoints

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/v1/auth/register` | Register a new user |
| `POST` | `/api/v1/auth/login` | Login, returns JWT |
| `POST` | `/api/v1/apply` | Submit resume + JD, returns 202 |
| `GET` | `/api/v1/status-stream/:id` | SSE stream for real-time results |
| `GET` | `/health` | Health check |

## Key Architecture Concepts Demonstrated

- **Thundering Herd Protection** — BullMQ buffers burst traffic; API stays responsive
- **Dead Letter Queue** — Failed jobs kept in Redis with `removeOnFail: false`
- **Token Protection** — Whitelist regex preserves `C++`, `Node.js` during cleaning
- **PII Scrubbing** — Emails and phone numbers redacted before analysis
- **Dynamic AI Parsing** — No hardcoded job roles; AI reads any JD on-the-fly
- **SSE Streaming** — Real-time results without polling overhead
