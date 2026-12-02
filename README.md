  
# Roister Lead List Qualification

Full-stack TypeScript application for qualifying and cleaning B2B lead lists against an Ideal Customer Profile (ICP) PDF.

## Architecture

- **Frontend & Control Plane (`apps/web` — Next.js App Router on Vercel):**
  - Implements the 6-screen workflow: Campaigns Dashboard, Create Campaign Upload, Live Processing Progress View, ICP & Prompts Editor, Filterable/Paginated Leads Table, and Campaign Overview/Breakdown.
  - Serves lightweight API routes backed by **Supabase PostgreSQL** via **Drizzle ORM** and streams qualified CSV exports using keyset pagination (`1,000` rows/chunk).
- **Ingestion & Background Worker (`apps/worker` — Persistent Node.js on Railway):**
  - Accepts large multipart uploads (`CSV <= 100 MB`, `ICP PDF <= 10 MB`) directly from the browser using short-lived **HMAC-SHA256** upload tokens signed by Next.js.
  - Streams CSV files via `csv-parse` into `500`-row PostgreSQL transactions (constant memory footprint for 30,000+ rows).
  - Extracts ICP PDF text via `pdf-parse` and auto-generates editable Company-Fit and Title-Fit prompts via **OpenRouter**.
  - Runs an atomic PostgreSQL-leased worker loop (`FOR UPDATE SKIP LOCKED`, 60s lease, 15s heartbeat) supporting **Pause / Resume** and **crash recovery** from the last committed batch.
- **Shared Core (`packages/shared`):**
  - Drizzle PostgreSQL schema & indexes.
  - 100% deterministic data-cleaning & validation engine (independent of LLM scoring): email normalization/validation, personal email check with company-domain exception, eTLD+1 domain validation (`match` / `mismatch` / `review`), and person/company name cleaning.

### Handling Large Datasets (30,000+ Leads)

1. **No Serverless Payload/Timeout Bottlenecks:** Large CSVs stream directly to the Railway Node.js service (avoiding Vercel's 4.5 MB body limit and serverless execution timeouts).
2. **Constant-Memory Streaming:** CSV ingestion pipes directly into 500-row DB batches; CSV export streams via keyset pagination (`row_number > lastRow LIMIT 1000`).
3. **Company-Level Deduplication:** Safe deduplication (`normalized_company_name | registrable_domain` when a valid non-third-party website exists) avoids redundant Company-Fit LLM calls across leads at the same company.
4. **Batched, Zod-Validated LLM Calls:** OpenRouter calls run outside DB transactions (`20` companies/batch, `40` titles/batch) with exponential backoff, batch bisection, and isolated error logging (`campaign_errors`).
5. **Strict 6-Condition Qualification Gate:** Leads qualify only when preprocessing passed, Company Fit = `fit`, Title Fit = `fit`, personal email check passed, domain check = `match`, and required name cleaning passed.

---

## Local Development

### Prerequisites

- Node.js `>= 20`
- A **Supabase PostgreSQL** database (`DATABASE_URL`)
- An **OpenRouter** API key (`OPENROUTER_API_KEY`)

### Setup

1. **Install dependencies:**

   ```bash
   npm install
   ```

2. **Configure environment variables:**
   Copy `.env.example` to `.env` (and `.env.local` inside `apps/web` if running Next.js separately) and fill in your credentials:

   ```bash
   cp .env.example .env
   ```

3. **Push the database schema to Supabase:**

   ```bash
   npx drizzle-kit push
   ```

4. **Build shared package & run tests:**

   ```bash
   npm run build --workspace=@roister/shared
   npm test
   ```

5. **Start the worker & web app (in two terminals):**

   ```bash
   npm run dev:worker
   npm run dev:web
   ```

   Open [http://localhost:3000](http://localhost:3000).
