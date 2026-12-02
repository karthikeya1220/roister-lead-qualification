import { campaignCompanies, campaigns, getDb } from "@roister/shared";
import { and, eq, ne, sql } from "drizzle-orm";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const db = getDb();

    const [campaign] = await db
      .select()
      .from(campaigns)
      .where(eq(campaigns.id, id));

    if (!campaign) {
      return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
    }

    const [companyAgg] = await db
      .select({
        totalCompanies: sql<number>`count(*)::int`,
        scoredCompanies: sql<number>`count(*) filter (where ${campaignCompanies.companyFit} != 'pending')::int`,
      })
      .from(campaignCompanies)
      .where(and(eq(campaignCompanies.campaignId, id), ne(campaignCompanies.companyKey, "")));

    return NextResponse.json({
      campaign,
      companies: {
        total: companyAgg?.totalCompanies ?? 0,
        scored: companyAgg?.scoredCompanies ?? 0,
      },
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to load campaign" },
      { status: 500 }
    );
  }
}
