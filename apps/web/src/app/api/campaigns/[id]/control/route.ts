import { campaignCompanies, campaigns, getDb, leads } from "@roister/shared";
import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const body = (await req.json()) as {
      action: "start" | "pause" | "resume" | "rerun";
    };

    const db = getDb();
    const [campaign] = await db
      .select()
      .from(campaigns)
      .where(eq(campaigns.id, id));

    if (!campaign) {
      return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
    }

    if (body.action === "pause") {
      await db
        .update(campaigns)
        .set({
          pauseRequested: true,
          status: campaign.status === "queued" ? "paused" : campaign.status,
          updatedAt: new Date(),
        })
        .where(eq(campaigns.id, id));
      return NextResponse.json({ ok: true, status: "pausing" });
    }

    if (body.action === "start" || body.action === "resume") {
      await db
        .update(campaigns)
        .set({
          status: "queued",
          pauseRequested: false,
          errorMessage: null,
          updatedAt: new Date(),
        })
        .where(eq(campaigns.id, id));
      return NextResponse.json({ ok: true, status: "queued" });
    }

    if (body.action === "rerun") {
      await db.transaction(async (tx) => {
        await tx
          .update(campaignCompanies)
          .set({ companyFit: "pending", companyFitReason: null, scoredAt: null })
          .where(eq(campaignCompanies.campaignId, id));

        await tx
          .update(leads)
          .set({
            companyFit: "pending",
            titleFit: "pending",
            personalEmailStatus: "pending",
            domainCheckStatus: "pending",
            cleaningStatus: "pending",
            isQualified: false,
          })
          .where(and(eq(leads.campaignId, id), eq(leads.preprocessingStatus, "passed")));

        await tx
          .update(campaigns)
          .set({
            status: "queued",
            currentStage: "company_fit",
            pauseRequested: false,
            workerId: null,
            leaseExpiresAt: null,
            companyFitCount: 0,
            companyNoFitCount: 0,
            companyErrorCount: 0,
            titleFitCount: 0,
            titleNoFitCount: 0,
            titleErrorCount: 0,
            droppedPersonalEmail: 0,
            droppedDomainMismatch: 0,
            domainReviewCount: 0,
            cleaningFailedCount: 0,
            finalQualifiedCount: 0,
            errorMessage: null,
            completedAt: null,
            updatedAt: new Date(),
          })
          .where(eq(campaigns.id, id));
      });
      return NextResponse.json({ ok: true, status: "queued" });
    }

    return NextResponse.json({ error: "Invalid action" }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Control action failed" },
      { status: 500 }
    );
  }
}
