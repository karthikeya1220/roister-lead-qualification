import { campaignErrors, getDb } from "@roister/shared";
import { desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const db = getDb();
    const errors = await db
      .select()
      .from(campaignErrors)
      .where(eq(campaignErrors.campaignId, id))
      .orderBy(desc(campaignErrors.createdAt))
      .limit(200);

    return NextResponse.json({ errors });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to load errors" },
      { status: 500 }
    );
  }
}
