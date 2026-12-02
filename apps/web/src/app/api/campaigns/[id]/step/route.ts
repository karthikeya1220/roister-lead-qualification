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
  scoreCompanyBatch,
  scoreTitleBatch,
  syncCampaignCounters,
  validateDomainMatch,
} from "@roister/shared";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const COMPANY_BATCH_SIZE = 20;
const TITLE_BATCH_SIZE = 40;
const FINALIZE_BATCH_SIZE = 1000;

export async function POST(
  _req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id: campaignId } = await context.params;
  const db = getDb();
  const stepWorkerId = `vercel-${crypto.randomUUID().slice(0, 8)}`;

  try {
    // Atomically claim campaign for this single bounded step (30s lease)
    const claimed = await db.execute(sql`
      UPDATE campaigns
      SET
        status = 'processing',
        worker_id = ${stepWorkerId},
        lease_expires_at = NOW() + INTERVAL '45 seconds',
        heartbeat_at = NOW(),
        updated_at = NOW()
      WHERE id = ${campaignId}
        AND pause_requested = false
        AND (
          status = 'queued'
          OR (status = 'processing' AND (lease_expires_at IS NULL OR lease_expires_at < NOW()))
        )
      RETURNING id
    `);

    if (!claimed.rows || claimed.rows.length === 0) {
      const [current] = await db
        .select({
          status: campaigns.status,
          currentStage: campaigns.currentStage,
          pauseRequested: campaigns.pauseRequested,
        })
        .from(campaigns)
        .where(eq(campaigns.id, campaignId));

      if (current?.pauseRequested) {
        await db
          .update(campaigns)
          .set({
            status: "paused",
            pauseRequested: false,
            workerId: null,
            leaseExpiresAt: null,
            updatedAt: new Date(),
          })
          .where(eq(campaigns.id, campaignId));
        return NextResponse.json({ status: "paused", currentStage: current.currentStage, done: false });
      }

      return NextResponse.json({
        status: current?.status ?? "unknown",
        currentStage: current?.currentStage ?? "import",
        done: current?.status === "completed" || current?.status === "failed",
      });
    }

    const [campaign] = await db
      .select()
      .from(campaigns)
      .where(eq(campaigns.id, campaignId));
    if (!campaign) {
      return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
    }

    const releaseLease = async (nextStatus: string, nextStage?: string) => {
      await db
        .update(campaigns)
        .set({
          status: nextStatus,
          ...(nextStage ? { currentStage: nextStage } : {}),
          workerId: null,
          leaseExpiresAt: null,
          ...(nextStatus === "completed" ? { completedAt: new Date() } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(campaigns.id, campaignId), eq(campaigns.workerId, stepWorkerId)));
    };

    // STAGE 1: Company Fit (1 batch of 20)
    if (
      campaign.currentStage === "import" ||
      campaign.currentStage === "clean" ||
      campaign.currentStage === "company_fit"
    ) {
      const pendingCompanies = await db
        .select()
        .from(campaignCompanies)
        .where(
          and(
            eq(campaignCompanies.campaignId, campaignId),
            eq(campaignCompanies.companyFit, "pending")
          )
        )
        .orderBy(asc(campaignCompanies.id))
        .limit(COMPANY_BATCH_SIZE);

      if (pendingCompanies.length > 0) {
        const outcome = await scoreCompanyBatch(
          campaign.companyFitPrompt ?? "",
          campaign.icpExtractedText ?? "",
          pendingCompanies
        );

        await db.transaction(async (tx) => {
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
              .where(and(eq(leads.campaignId, campaignId), inArray(leads.companyId, fitIds)));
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
              .where(and(eq(leads.campaignId, campaignId), inArray(leads.companyId, noFitIds)));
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
              .where(and(eq(leads.campaignId, campaignId), inArray(leads.companyId, errIds)));
            await tx.insert(campaignErrors).values(
              outcome.errors.map((e) => ({
                campaignId,
                stage: "company_fit",
                entityId: e.id,
                errorMessage: e.error,
              }))
            );
          }
        });

        await syncCampaignCounters(db, campaignId);
        await releaseLease("queued", "company_fit");
        return NextResponse.json({ status: "processing", currentStage: "company_fit", done: false });
      }

      // No more pending companies -> advance to title_fit
      await releaseLease("queued", "title_fit");
      return NextResponse.json({ status: "processing", currentStage: "title_fit", done: false });
    }

    // STAGE 2: Title Fit (1 batch of 40)
    if (campaign.currentStage === "title_fit") {
      const pendingLeads = await db
        .select()
        .from(leads)
        .where(
          and(
            eq(leads.campaignId, campaignId),
            eq(leads.companyFit, "fit"),
            eq(leads.titleFit, "pending")
          )
        )
        .orderBy(asc(leads.rowNumber))
        .limit(TITLE_BATCH_SIZE);

      if (pendingLeads.length > 0) {
        const outcome = await scoreTitleBatch(
          campaign.titleFitPrompt ?? "",
          campaign.icpExtractedText ?? "",
          pendingLeads
        );

        await db.transaction(async (tx) => {
          const fitIds = outcome.results.filter((r) => r.fit === "fit").map((r) => r.id);
          const noFitIds = outcome.results.filter((r) => r.fit === "no_fit").map((r) => r.id);

          if (fitIds.length > 0) {
            await tx.update(leads).set({ titleFit: "fit" }).where(inArray(leads.id, fitIds));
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
                campaignId,
                stage: "title_fit",
                entityId: e.id,
                errorMessage: e.error,
              }))
            );
          }
        });

        await syncCampaignCounters(db, campaignId);
        await releaseLease("queued", "title_fit");
        return NextResponse.json({ status: "processing", currentStage: "title_fit", done: false });
      }

      // No more pending titles -> advance to finalize
      await releaseLease("queued", "finalize");
      return NextResponse.json({ status: "processing", currentStage: "finalize", done: false });
    }

    // STAGE 3: Deterministic Finalize (1 batch of 1,000)
    const pendingFinalize = await db
      .select()
      .from(leads)
      .where(
        and(
          eq(leads.campaignId, campaignId),
          eq(leads.companyFit, "fit"),
          eq(leads.titleFit, "fit"),
          eq(leads.personalEmailStatus, "pending")
        )
      )
      .orderBy(asc(leads.rowNumber))
      .limit(FINALIZE_BATCH_SIZE);

    if (pendingFinalize.length > 0) {
      await db.transaction(async (tx) => {
        for (const lead of pendingFinalize) {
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

      await syncCampaignCounters(db, campaignId);
      await releaseLease("queued", "finalize");
      return NextResponse.json({ status: "processing", currentStage: "finalize", done: false });
    }

    await syncCampaignCounters(db, campaignId);
    await releaseLease("completed", "finalize");
    return NextResponse.json({ status: "completed", currentStage: "finalize", done: true });
  } catch (err) {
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
      .where(and(eq(campaigns.id, campaignId), eq(campaigns.workerId, stepWorkerId)));
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
