import { campaigns, getDb, syncCampaignCounters } from "@roister/shared";
import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id: campaignId } = await context.params;
    const body = (await req.json()) as {
      autoStart?: boolean;
      parseErrorsCount?: number;
      failed?: boolean;
      errorMessage?: string;
    };

    const db = getDb();

    if (body.failed) {
      await db
        .update(campaigns)
        .set({
          status: "failed",
          errorMessage: body.errorMessage || "Upload interrupted",
          updatedAt: new Date(),
        })
        .where(eq(campaigns.id, campaignId));
      return NextResponse.json({ ok: true, status: "failed" });
    }

    const nextStatus = body.autoStart === false ? "paused" : "queued";
    await db
      .update(campaigns)
      .set({
        status: nextStatus,
        currentStage: "company_fit",
        updatedAt: new Date(),
      })
      .where(eq(campaigns.id, campaignId));

    await syncCampaignCounters(db, campaignId, body.parseErrorsCount ?? 0);

    return NextResponse.json({ ok: true, status: nextStatus });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to finalize import" },
      { status: 500 }
    );
  }
}
