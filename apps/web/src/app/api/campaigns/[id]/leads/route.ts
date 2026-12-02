import { getDb, leads } from "@roister/shared";
import { and, asc, eq, ilike, or, sql, type SQL } from "drizzle-orm";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const url = new URL(req.url);
    const page = Math.max(1, Number(url.searchParams.get("page") || "1"));
    const pageSize = Math.min(100, Math.max(10, Number(url.searchParams.get("pageSize") || "50")));
    const companyFit = url.searchParams.get("companyFit") || "all";
    const titleFit = url.searchParams.get("titleFit") || "all";
    const status = url.searchParams.get("status") || "all";
    const search = (url.searchParams.get("search") || "").trim();

    const conditions: SQL[] = [eq(leads.campaignId, id)];

    if (companyFit !== "all") {
      conditions.push(eq(leads.companyFit, companyFit));
    }
    if (titleFit !== "all") {
      conditions.push(eq(leads.titleFit, titleFit));
    }
    if (status === "qualified") {
      conditions.push(eq(leads.isQualified, true));
    } else if (status === "dropped") {
      conditions.push(eq(leads.isQualified, false));
    } else if (status === "review") {
      conditions.push(eq(leads.domainCheckStatus, "review"));
    }

    if (search) {
      const pattern = `%${search}%`;
      conditions.push(
        or(
          ilike(leads.normalizedEmail, pattern),
          ilike(leads.rawFirstName, pattern),
          ilike(leads.rawCompanyName, pattern),
          ilike(leads.title, pattern)
        )!
      );
    }

    const db = getDb();
    const whereClause = and(...conditions);

    const [countRow] = await db
      .select({ total: sql<number>`count(*)::int` })
      .from(leads)
      .where(whereClause);

    const rows = await db
      .select({
        id: leads.id,
        rowNumber: leads.rowNumber,
        rawEmail: leads.rawEmail,
        normalizedEmail: leads.normalizedEmail,
        rawFirstName: leads.rawFirstName,
        cleanedFirstName: leads.cleanedFirstName,
        rawLastName: leads.rawLastName,
        cleanedLastName: leads.cleanedLastName,
        title: leads.title,
        rawCompanyName: leads.rawCompanyName,
        cleanedCompanyName: leads.cleanedCompanyName,
        preprocessingStatus: leads.preprocessingStatus,
        companyFit: leads.companyFit,
        titleFit: leads.titleFit,
        personalEmailStatus: leads.personalEmailStatus,
        domainCheckStatus: leads.domainCheckStatus,
        cleaningStatus: leads.cleaningStatus,
        isQualified: leads.isQualified,
      })
      .from(leads)
      .where(whereClause)
      .orderBy(asc(leads.rowNumber))
      .limit(pageSize)
      .offset((page - 1) * pageSize);

    return NextResponse.json({
      leads: rows,
      total: countRow?.total ?? 0,
      page,
      pageSize,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to load leads" },
      { status: 500 }
    );
  }
}
