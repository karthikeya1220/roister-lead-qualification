# Roister Lead List Qualification

Full-stack TypeScript application for qualifying and cleaning B2B lead lists against an Ideal Customer Profile (ICP) PDF, deployed 100% on **Vercel** + **Supabase PostgreSQL**.

## Architecture

- **Frontend & Serverless API (`apps/web` — Next.js App Router on Vercel):**
  - Implements the 6-screen workflow: Campaigns Dashboard, Create Campaign Upload, Live Processing Progress View, ICP & Prompts Editor, Filterable/Paginated Leads Table, and Campaign Overview/Breakdown.
  - **Chunked CSV Ingestion:** The browser parses large CSVs locally and streams `500`-row chunks to `/api/campaigns/[id]/ingest-chunk`, staying well below Vercel's 4.5 MB request body limit and avoiding OOM.
  - **Bounded Step-Driven Processing:** `/api/campaigns/[id]/step` executes one bounded batch per request (`20` companies, `40` titles, or `1,000` post-fit leads) with atomic PostgreSQL lease locking (`FOR UPDATE` / `lease_expires_at`), avoiding serverless timeouts while supporting **Pause / Resume** and **crash recovery**.
  - **Streaming CSV Export:** `/api/campaigns/[id]/export` streams qualified leads from Supabase PostgreSQL via keyset pagination (`row_number > lastRow LIMIT 1000`), preserving all original CSV columns with cleaned person & company names.
- **Shared Core (`packages/shared`):**
  - Drizzle PostgreSQL schema & indexes.
  - OpenRouter LLM client with Zod validation, exponential backoff + jitter, batch bisection, and isolated error logging (`campaign_errors`).
  - 100% deterministic data-cleaning & validation engine (independent of LLM scoring): email normalization/validation, personal email check with company-domain exception, eTLD+1 domain validation (`match` / `mismatch` / `review`), and person/company name cleaning.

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
   Copy `.env.example` to `.env` and `apps/web/.env.local`, and fill in your Supabase `DATABASE_URL` and `OPENROUTER_API_KEY`:
   ```bash
   cp .env.example .env
   cp .env apps/web/.env.local
   ```
3. **Push the database schema to Supabase:**
   ```bash
   set -a && source .env && set +a
   npx drizzle-kit push
   ```
4. **Build & run tests:**
   ```bash
   npm run build
   npm test
   ```
5. **Start the app:**
   ```bash
   npm run dev:web
   ```
   Open [http://localhost:3000](http://localhost:3000).

---

## Deploying to Vercel

1. Import the GitHub repository into **Vercel**.
2. Set **Root Directory** to `apps/web` (Vercel will automatically build `@roister/shared` and Next.js).
3. Add Environment Variables in Vercel:
   - `DATABASE_URL` (your Supabase pooler URI)
   - `OPENROUTER_API_KEY`
   - `OPENROUTER_MODEL` (`openrouter/free`)
4. Deploy!
