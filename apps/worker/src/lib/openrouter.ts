import {
  FitBatchResponseSchema,
  PromptGenerationResponseSchema,
  type CampaignCompany,
  type Lead,
} from "@roister/shared";
import { z } from "zod";

const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
const MAX_RETRIES = 3;

function getConfig() {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) throw new Error("OPENROUTER_API_KEY is not set");
  const model = process.env.OPENROUTER_MODEL || "openrouter/free";
  return { apiKey, model };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function callOpenRouterJson<T>(
  systemPrompt: string,
  userPrompt: string,
  schema: z.ZodType<T>
): Promise<T> {
  const { apiKey, model } = getConfig();
  let lastError: unknown;

  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    try {
      const res = await fetch(OPENROUTER_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "HTTP-Referer": process.env.ALLOWED_ORIGIN || "https://roister.ai",
          "X-Title": "Roister Lead Qualification",
        },
        body: JSON.stringify({
          model,
          temperature: 0.1,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userPrompt },
          ],
        }),
        signal: AbortSignal.timeout(45_000),
      });

      if (res.status === 429 || res.status >= 500) {
        const retryAfter = Number(res.headers.get("retry-after") || "0");
        const backoff = retryAfter > 0 ? retryAfter * 1000 : 1000 * 2 ** attempt;
        const jitter = Math.floor(Math.random() * 400);
        await sleep(backoff + jitter);
        lastError = new Error(`OpenRouter HTTP ${res.status}`);
        continue;
      }

      if (!res.ok) {
        const body = await res.text();
        throw new Error(`OpenRouter HTTP ${res.status}: ${body.slice(0, 300)}`);
      }

      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const content = data.choices?.[0]?.message?.content;
      if (!content) throw new Error("Empty OpenRouter response content");

      const cleaned = content
        .trim()
        .replace(/^```(?:json)?\s*/i, "")
        .replace(/\s*```$/i, "")
        .trim();
      const parsedJson = JSON.parse(cleaned);
      return schema.parse(parsedJson);
    } catch (err) {
      lastError = err;
      if (attempt < MAX_RETRIES - 1) {
        const jitter = Math.floor(Math.random() * 400);
        await sleep(1000 * 2 ** attempt + jitter);
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

export async function generatePromptsFromIcp(icpText: string): Promise<{
  company_fit_prompt: string;
  title_fit_prompt: string;
}> {
  const system = `You are a B2B outbound sales strategist. Given an Ideal Customer Profile (ICP) document, generate two concise, actionable evaluation prompts:
1. "company_fit_prompt": Instructions for scoring whether a company matches the ICP (industry, segment, headcount/size, geography, positive/negative/disqualifying signals).
2. "title_fit_prompt": Instructions for scoring whether a lead's job title matches the target decision-makers (primary & secondary buyer titles, seniority, department).
Return strictly valid JSON: { "company_fit_prompt": "...", "title_fit_prompt": "..." }`;

  const user = `ICP DOCUMENT:\n${icpText.slice(0, 12_000)}`;
  return callOpenRouterJson(system, user, PromptGenerationResponseSchema);
}

export interface ScoredBatchResult {
  results: Array<{ id: string; fit: "fit" | "no_fit"; reason?: string }>;
  errors: Array<{ id: string; error: string }>;
}

async function executeValidatedBatch<T extends { id: string }>(
  items: T[],
  runBatch: (subset: T[]) => Promise<Array<{ id: string; fit: "fit" | "no_fit"; reason?: string }>>
): Promise<ScoredBatchResult> {
  if (items.length === 0) return { results: [], errors: [] };

  try {
    const rawResults = await runBatch(items);
    const byId = new Map(rawResults.map((r) => [r.id, r]));
    const missing = items.filter((item) => !byId.has(item.id));
    if (missing.length > 0) {
      throw new Error(`LLM omitted ${missing.length} item(s) from response`);
    }
    return {
      results: items.map((item) => byId.get(item.id)!),
      errors: [],
    };
  } catch (err) {
    if (items.length === 1) {
      return {
        results: [],
        errors: [
          {
            id: items[0]!.id,
            error: err instanceof Error ? err.message : String(err),
          },
        ],
      };
    }
    // Bisect batch to isolate bad/problematic items
    const mid = Math.ceil(items.length / 2);
    const [left, right] = await Promise.all([
      executeValidatedBatch(items.slice(0, mid), runBatch),
      executeValidatedBatch(items.slice(mid), runBatch),
    ]);
    return {
      results: [...left.results, ...right.results],
      errors: [...left.errors, ...right.errors],
    };
  }
}

export async function scoreCompanyBatch(
  companyFitPrompt: string,
  icpText: string,
  companies: CampaignCompany[]
): Promise<ScoredBatchResult> {
  return executeValidatedBatch(companies, async (subset) => {
    const system = `You evaluate companies against an Ideal Customer Profile.
Criteria:
${companyFitPrompt}

Reference ICP Context:
${icpText.slice(0, 4_000)}

For EACH company in the input array, classify "fit" as either "fit" or "no_fit" and give a brief 1-sentence "reason".
Return strictly valid JSON: { "results": [ { "id": "<company id>", "fit": "fit" | "no_fit", "reason": "..." } ] }.
Every input id MUST appear exactly once in results.`;

    const payload = subset.map((c) => ({
      id: c.id,
      name: c.rawCompanyName,
      industry: c.industry,
      employee_count: c.employeeCount,
      company_size: c.companySize,
      country: c.country,
      website: c.website,
      description: (c.description ?? "").slice(0, 600),
    }));

    const parsed = await callOpenRouterJson(
      system,
      JSON.stringify({ companies: payload }),
      FitBatchResponseSchema
    );
    return parsed.results;
  });
}

export async function scoreTitleBatch(
  titleFitPrompt: string,
  icpText: string,
  leadsBatch: Lead[]
): Promise<ScoredBatchResult> {
  return executeValidatedBatch(leadsBatch, async (subset) => {
    const system = `You evaluate lead job titles against target decision-maker criteria.
Criteria:
${titleFitPrompt}

Reference ICP Context:
${icpText.slice(0, 3_000)}

For EACH lead in the input array, classify "fit" as either "fit" or "no_fit" and give a brief 1-sentence "reason".
Return strictly valid JSON: { "results": [ { "id": "<lead id>", "fit": "fit" | "no_fit", "reason": "..." } ] }.
Every input id MUST appear exactly once in results.`;

    const payload = subset.map((l) => ({
      id: l.id,
      title: l.title ?? "",
      seniority: l.rawData?.["Seniority"] ?? "",
      department: l.rawData?.["Department"] ?? "",
    }));

    const parsed = await callOpenRouterJson(
      system,
      JSON.stringify({ leads: payload }),
      FitBatchResponseSchema
    );
    return parsed.results;
  });
}
