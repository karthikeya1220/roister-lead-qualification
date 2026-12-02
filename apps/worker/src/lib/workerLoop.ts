import {
  campaignCompanies,
  campaignErrors,
  campaigns,
  checkPersonalEmail,
  cleanCompanyName,
  cleanFirstName,
  cleanFullName,
  cleanLastName,
  getDb,
  leads,
  validateDomainMatch,
  type Campaign,
} from "@roister/shared";
import { and, asc, eq, gt, inArray, sql } from "drizzle-orm";
import pLimit from "p-limit";
import { syncCampaignCounters } from "./counters.js";
import { scoreCompanyBatch, scoreTitleBatch } from "./openrouter.js";

class LeaseLostError extends Error {
  constructor(campaignId: string) {
    super(`Worker ${WORKER_ID} lost lease on campaign ${campaignId}`);
    this.name = "LeaseLostError";
  }
}

async function assertLeaseOwned(
  executor: Pick<ReturnType<typeof getDb>, "select">,
  campaignId: string
): Promise<void> {
  const [row] = await executor
    .select({ workerId: campaigns.workerId, status: campaigns.status })
    .from(campaigns)
    .where(eq(campaigns.id, campaignId));
  if (!row || row.workerId !== WORKER_ID || row.status !== "processing") {
    throw new LeaseLostError(campaignId);
  }
}

const WORKER_ID = `worker-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
const COMPANY_BATCH_SIZE = 20;
const TITLE_BATCH_SIZE = 40;
const FINALIZE_BATCH_SIZE = 1000;
const LEASE_SECONDS = 60;
const HEARTBEAT_MS = 15_000;

let shuttingDown = false;
export function requestWorkerShutdown(): void {
  shuttingDown = true;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function claimNextCampaign(): Promise<Campaign | null> {
  const db = getDb();
  const result = await db.execute(sql`
    UPDATE campaigns
    SET
      status = 'processing',
      worker_id = ${WORKER_ID},
      lease_expires_at = NOW() + (${LEASE_SECONDS} || ' seconds')::interval,
      heartbeat_at = NOW(),
      updated_at = NOW()
    WHERE id = (
      SELECT id FROM campaigns
      WHERE status = 'queued'
         OR (status = 'processing' AND lease_expires_at < NOW())
      ORDER BY created_at ASC
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    )
    RETURNING *
  `);

  const row = result.rows?.[0] as Record<string, unknown> | undefined;
  if (!row) return null;

  const [campaign] = await db
    .select()
    .from(campaigns)
    .where(eq(campaigns.id, String(row.id)));
  return campaign ?? null;
}

async function isPauseOrShutdownRequested(campaignId: string): Promise<boolean> {
  if (shuttingDown) return true;
  const db = getDb();
  const [row] = await db
    .select({ pauseRequested: campaigns.pauseRequested, status: campaigns.status })
    .from(campaigns)
    .where(eq(campaigns.id, campaignId));
  return !row || row.pauseRequested || row.status === "paused";
}

async function releaseOnPauseOrShutdown(campaignId: string, isPause: boolean): Promise<void> {
  const db = getDb();
  await db
    .update(campaigns)
    .set({
      status: isPause ? "paused" : "queued",
      pauseRequested: false,
      workerId: null,
      leaseExpiresAt: null,
      updatedAt: new Date(),
    })
    .where(and(eq(campaigns.id, campaignId), eq(campaigns.workerId, WORKER_ID)));
}

async function runCompanyFitStage(campaign: Campaign): Promise<"done" | "paused"> {
  const db = getDb();
  const concurrency = Math.max(1, Number(process.env.WORKER_CONCURRENCY || "3"));
  const limit = pLimit(concurrency);

  const stageUpdated = await db
    .update(campaigns)
    .set({ currentStage: "company_fit", updatedAt: new Date() })
    .where(and(eq(campaigns.id, campaign.id), eq(campaigns.workerId, WORKER_ID)))
    .returning({ id: campaigns.id });
  if (stageUpdated.length === 0) throw new LeaseLostError(campaign.id);

  while (true) {
    if (await isPauseOrShutdownRequested(campaign.id)) {
      const [c] = await db
        .select({ pauseRequested: campaigns.pauseRequested })
        .from(campaigns)
        .where(eq(campaigns.id, campaign.id));
      await releaseOnPauseOrShutdown(campaign.id, Boolean(c?.pauseRequested));
      return "paused";
    }

    const pending = await db
      .select()
      .from(campaignCompanies)
      .where(
        and(
          eq(campaignCompanies.campaignId, campaign.id),
          eq(campaignCompanies.companyFit, "pending")
        )
      )
      .orderBy(asc(campaignCompanies.id))
      .limit(COMPANY_BATCH_SIZE * concurrency);

    if (pending.length === 0) break;

    const chunks: (typeof pending)[] = [];
    for (let i = 0; i < pending.length; i += COMPANY_BATCH_SIZE) {
      chunks.push(pending.slice(i, i + COMPANY_BATCH_SIZE));
    }

    const batchOutcomes = await Promise.all(
      chunks.map((chunk) =>
        limit(() =>
          scoreCompanyBatch(
            campaign.companyFitPrompt ?? "",
            campaign.icpExtractedText ?? "",
            chunk
          )
        )
      )
    );

    // Persist outside LLM I/O in a short transaction (fenced by lease ownership)
    await db.transaction(async (tx) => {
      await assertLeaseOwned(tx, campaign.id);
      for (const outcome of batchOutcomes) {
        const fitIds: string[] = [];
        const noFitIds: string[] = [];

        for (const r of outcome.results) {
          await tx
            .update(campaignCompanies)
            .set({
              companyFit: r.fit,
              companyFitReason: r.reason ?? null,
              scoredAt: new Date(),
            })
            .where(eq(campaignCompanies.id, r.id));

          if (r.fit === "fit") fitIds.push(r.id);
          else noFitIds.push(r.id);
        }

        if (fitIds.length > 0) {
          await tx
            .update(leads)
            .set({ companyFit: "fit" })
            .where(
              and(
                eq(leads.campaignId, campaign.id),
                inArray(leads.companyId, fitIds)
              )
            );
        }

        if (noFitIds.length > 0) {
          await tx
            .update(leads)
            .set({
              companyFit: "no_fit",
              titleFit: "skipped",
              personalEmailStatus: "skipped",
              domainCheckStatus: "skipped",
              cleaningStatus: "skipped",
            })
            .where(
              and(
                eq(leads.campaignId, campaign.id),
                inArray(leads.companyId, noFitIds)
              )
            );
        }

        if (outcome.errors.length > 0) {
          const errIds = outcome.errors.map((e) => e.id);
          await tx
            .update(campaignCompanies)
            .set({ companyFit: "error", scoredAt: new Date() })
            .where(inArray(campaignCompanies.id, errIds));

          await tx
            .update(leads)
            .set({
              companyFit: "error",
              titleFit: "skipped",
              personalEmailStatus: "skipped",
              domainCheckStatus: "skipped",
              cleaningStatus: "skipped",
            })
            .where(
              and(
                eq(leads.campaignId, campaign.id),
                inArray(leads.companyId, errIds)
              )
            );

          await tx.insert(campaignErrors).values(
            outcome.errors.map((e) => ({
              campaignId: campaign.id,
              stage: "company_fit",
              entityId: e.id,
              errorMessage: e.error,
            }))
          );
        }
      }
    });

    await syncCampaignCounters(db, campaign.id);
  }

  return "done";
}

async function runTitleFitStage(campaign: Campaign): Promise<"done" | "paused"> {
  const db = getDb();
  const concurrency = Math.max(1, Number(process.env.WORKER_CONCURRENCY || "3"));
  const limit = pLimit(concurrency);

  const stageUpdated = await db
    .update(campaigns)
    .set({ currentStage: "title_fit", updatedAt: new Date() })
    .where(and(eq(campaigns.id, campaign.id), eq(campaigns.workerId, WORKER_ID)))
    .returning({ id: campaigns.id });
  if (stageUpdated.length === 0) throw new LeaseLostError(campaign.id);

  while (true) {
    if (await isPauseOrShutdownRequested(campaign.id)) {
      const [c] = await db
        .select({ pauseRequested: campaigns.pauseRequested })
        .from(campaigns)
        .where(eq(campaigns.id, campaign.id));
      await releaseOnPauseOrShutdown(campaign.id, Boolean(c?.pauseRequested));
      return "paused";
    }

    const pending = await db
      .select()
      .from(leads)
      .where(
        and(
          eq(leads.campaignId, campaign.id),
          eq(leads.companyFit, "fit"),
          eq(leads.titleFit, "pending")
        )
      )
      .orderBy(asc(leads.rowNumber))
      .limit(TITLE_BATCH_SIZE * concurrency);

    if (pending.length === 0) break;

    const chunks: (typeof pending)[] = [];
    for (let i = 0; i < pending.length; i += TITLE_BATCH_SIZE) {
      chunks.push(pending.slice(i, i + TITLE_BATCH_SIZE));
    }

    const batchOutcomes = await Promise.all(
      chunks.map((chunk) =>
        limit(() =>
          scoreTitleBatch(
            campaign.titleFitPrompt ?? "",
            campaign.icpExtractedText ?? "",
            chunk
          )
        )
      )
    );

    await db.transaction(async (tx) => {
      await assertLeaseOwned(tx, campaign.id);
      for (const outcome of batchOutcomes) {
        const fitIds = outcome.results.filter((r) => r.fit === "fit").map((r) => r.id);
        const noFitIds = outcome.results.filter((r) => r.fit === "no_fit").map((r) => r.id);

        if (fitIds.length > 0) {
          await tx
            .update(leads)
            .set({ titleFit: "fit" })
            .where(inArray(leads.id, fitIds));
        }
        if (noFitIds.length > 0) {
          await tx
            .update(leads)
            .set({
              titleFit: "no_fit",
              personalEmailStatus: "skipped",
              domainCheckStatus: "skipped",
              cleaningStatus: "skipped",
            })
            .where(inArray(leads.id, noFitIds));
        }
        if (outcome.errors.length > 0) {
          const errIds = outcome.errors.map((e) => e.id);
          await tx
            .update(leads)
            .set({
              titleFit: "error",
              personalEmailStatus: "skipped",
              domainCheckStatus: "skipped",
              cleaningStatus: "skipped",
            })
            .where(inArray(leads.id, errIds));

          await tx.insert(campaignErrors).values(
            outcome.errors.map((e) => ({
              campaignId: campaign.id,
              stage: "title_fit",
              entityId: e.id,
              errorMessage: e.error,
            }))
          );
        }
      }
    });

    await syncCampaignCounters(db, campaign.id);
  }

  return "done";
}

async function runFinalizeStage(campaign: Campaign): Promise<"done" | "paused"> {
  const db = getDb();
  const stageUpdated = await db
    .update(campaigns)
    .set({ currentStage: "finalize", updatedAt: new Date() })
    .where(and(eq(campaigns.id, campaign.id), eq(campaigns.workerId, WORKER_ID)))
    .returning({ id: campaigns.id });
  if (stageUpdated.length === 0) throw new LeaseLostError(campaign.id);

  let lastRow = 0;

  while (true) {
    if (await isPauseOrShutdownRequested(campaign.id)) {
      const [c] = await db
        .select({ pauseRequested: campaigns.pauseRequested })
        .from(campaigns)
        .where(eq(campaigns.id, campaign.id));
      await releaseOnPauseOrShutdown(campaign.id, Boolean(c?.pauseRequested));
      return "paused";
    }

    const batch = await db
      .select()
      .from(leads)
      .where(
        and(
          eq(leads.campaignId, campaign.id),
          eq(leads.companyFit, "fit"),
          eq(leads.titleFit, "fit"),
          gt(leads.rowNumber, lastRow)
        )
      )
      .orderBy(asc(leads.rowNumber))
      .limit(FINALIZE_BATCH_SIZE);

    if (batch.length === 0) break;
    lastRow = batch[batch.length - 1]!.rowNumber;

    await db.transaction(async (tx) => {
      await assertLeaseOwned(tx, campaign.id);
      for (const lead of batch) {
        const normalizedEmail = lead.normalizedEmail ?? "";
        const personalEmailStatus = checkPersonalEmail(normalizedEmail, lead.companyWebsite);
        const domainResult =
          personalEmailStatus === "passed"
            ? validateDomainMatch(normalizedEmail, lead.companyWebsite)
            : { status: "skipped" as const };

        const cleanedFirst = cleanFirstName(lead.rawFirstName);
        const cleanedLast = cleanLastName(lead.rawLastName);
        const cleanedFull = cleanFullName(
          lead.rawData?.["Full Name"],
          cleanedFirst,
          cleanedLast
        );
        const cleanedCompany = cleanCompanyName(lead.rawCompanyName);

        const cleaningStatus =
          cleanedFirst.length > 0 && cleanedCompany.length > 0 ? "passed" : "failed";

        const isQualified =
          lead.preprocessingStatus === "passed" &&
          lead.companyFit === "fit" &&
          lead.titleFit === "fit" &&
          personalEmailStatus === "passed" &&
          domainResult.status === "match" &&
          cleaningStatus === "passed";

        await tx
          .update(leads)
          .set({
            personalEmailStatus,
            domainCheckStatus: domainResult.status,
            cleaningStatus,
            cleanedFirstName: cleanedFirst,
            cleanedLastName: cleanedLast,
            cleanedFullName: cleanedFull,
            cleanedCompanyName: cleanedCompany,
            isQualified,
          })
          .where(eq(leads.id, lead.id));
      }
    });

    await syncCampaignCounters(db, campaign.id);
  }

  return "done";
}

async function processCampaign(campaign: Campaign): Promise<void> {
  const db = getDb();
  const heartbeatTimer = setInterval(() => {
    void db
      .update(campaigns)
      .set({
        heartbeatAt: new Date(),
        leaseExpiresAt: sql`NOW() + (${LEASE_SECONDS} || ' seconds')::interval`,
      })
      .where(and(eq(campaigns.id, campaign.id), eq(campaigns.workerId, WORKER_ID)));
  }, HEARTBEAT_MS);

  try {
    // Re-fetch latest state
    const [latest] = await db
      .select()
      .from(campaigns)
      .where(eq(campaigns.id, campaign.id));
    if (!latest) return;

    if (latest.currentStage === "import" || latest.currentStage === "clean" || latest.currentStage === "company_fit") {
      const res = await runCompanyFitStage(latest);
      if (res === "paused") return;
    }

    const [afterCompany] = await db
      .select()
      .from(campaigns)
      .where(eq(campaigns.id, campaign.id));
    if (!afterCompany) return;

    if (afterCompany.currentStage === "company_fit" || afterCompany.currentStage === "title_fit") {
      const res = await runTitleFitStage(afterCompany);
      if (res === "paused") return;
    }

    const [afterTitle] = await db
      .select()
      .from(campaigns)
      .where(eq(campaigns.id, campaign.id));
    if (!afterTitle) return;

    const res = await runFinalizeStage(afterTitle);
    if (res === "paused") return;

    await syncCampaignCounters(db, campaign.id);
    await db
      .update(campaigns)
      .set({
        status: "completed",
        currentStage: "finalize",
        workerId: null,
        leaseExpiresAt: null,
        completedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(and(eq(campaigns.id, campaign.id), eq(campaigns.workerId, WORKER_ID)));
  } catch (err) {
    if (err instanceof LeaseLostError) {
      console.warn(`[worker] ${err.message}; aborting stale writes`);
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    await db
      .update(campaigns)
      .set({
        status: "failed",
        errorMessage: message,
        workerId: null,
        leaseExpiresAt: null,
        updatedAt: new Date(),
      })
      .where(and(eq(campaigns.id, campaign.id), eq(campaigns.workerId, WORKER_ID)));
  } finally {
    clearInterval(heartbeatTimer);
  }
}

export async function startWorkerLoop(): Promise<void> {
  console.log(`[worker] started with id=${WORKER_ID}`);
  while (!shuttingDown) {
    try {
      const campaign = await claimNextCampaign();
      if (campaign) {
        console.log(`[worker] claimed campaign=${campaign.id} (${campaign.name}) stage=${campaign.currentStage}`);
        await processCampaign(campaign);
      } else {
        await sleep(2000);
      }
    } catch (err) {
      console.error("[worker] loop error:", err);
      await sleep(3000);
    }
  }
  console.log("[worker] loop stopped cleanly");
}
