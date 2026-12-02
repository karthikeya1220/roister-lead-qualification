import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

export const CAMPAIGN_STATUSES = [
  "importing",
  "queued",
  "processing",
  "paused",
  "completed",
  "failed",
] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];

export const PIPELINE_STAGES = [
  "import",
  "clean",
  "company_fit",
  "title_fit",
  "finalize",
] as const;
export type PipelineStage = (typeof PIPELINE_STAGES)[number];

export const FitResultItemSchema = z.object({
  id: z.string().min(1),
  fit: z.enum(["fit", "no_fit"]),
  reason: z.string().optional(),
});

export const FitBatchResponseSchema = z.object({
  results: z.array(FitResultItemSchema),
});

export const PromptGenerationResponseSchema = z.object({
  company_fit_prompt: z.string().min(20),
  title_fit_prompt: z.string().min(20),
});

export interface UploadTokenPayload {
  nonce: string;
  exp: number;
}

/**
 * Signs a short-lived HMAC-SHA256 upload token shared between Next.js and Railway.
 */
export function signUploadToken(
  secret: string,
  ttlSeconds = 300
): string {
  const payload: UploadTokenPayload = {
    nonce: crypto.randomUUID(),
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = createHmac("sha256", secret).update(encoded).digest("base64url");
  return `${encoded}.${sig}`;
}

/**
 * Verifies an HMAC-SHA256 upload token, checks expiration, and returns its payload.
 */
export function verifyUploadToken(
  token: string,
  secret: string
): UploadTokenPayload | null {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;

  const expectedSig = createHmac("sha256", secret).update(encoded).digest("base64url");
  const sigBuf = Buffer.from(sig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (sigBuf.length !== expectedBuf.length) return null;
  if (!timingSafeEqual(sigBuf, expectedBuf)) return null;

  try {
    const payload = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8")
    ) as UploadTokenPayload;
    if (typeof payload.exp !== "number" || typeof payload.nonce !== "string") return null;
    if (payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}
