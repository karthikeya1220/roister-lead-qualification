import {
  buildCompanyDedupeKey,
  campaignCompanies,
  campaignErrors,
  cleanCompanyName,
  getDb,
  isValidEmailFormat,
  leads,
  normalizeEmail,
  parseRegistrableHost,
} from "@roister/shared";
import { and, eq, inArray } from "drizzle-orm";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

interface ChunkBody {
  rows: Array<{ rowNumber: number; data: Record<string, string> }>;
  parseErrors?: Array<{ rowNumber: number; errorMessage: string }>;
}

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id: campaignId } = await context.params;
    const body = (await req.json()) as ChunkBody;
    const rows = body.rows ?? [];
    const parseErrors = body.parseErrors ?? [];

    const db = getDb();

    // Pre-collect normalized valid emails in this chunk to check DB duplicates
    const candidateEmails = new Set<string>();
    for (const r of rows) {
      const norm = normalizeEmail(r.data["Email"]);
      if (norm && isValidEmailFormat(norm)) {
        candidateEmails.add(norm);
      }
    }

    const existingEmails = new Set<string>();
    if (candidateEmails.size > 0) {
      const found = await db
        .select({ email: leads.normalizedEmail })
        .from(leads)
        .where(
          and(
            eq(leads.campaignId, campaignId),
            inArray(leads.normalizedEmail, Array.from(candidateEmails))
          )
        );
      for (const f of found) {
        if (f.email) existingEmails.add(f.email);
      }
    }

    await db.transaction(async (tx) => {
      const companyMap = new Map<
        string,
        {
          companyKey: string;
          rawCompanyName: string;
          cleanedCompanyName: string;
          website: string;
          registrableDomain: string | null;
          industry: string;
          employeeCount: string;
          companySize: string;
          country: string;
          description: string;
        }
      >();

      const preparedLeads: Array<{
        rowNumber: number;
        rawEmail: string;
        normalizedEmail: string;
        rawFirstName: string;
        rawLastName: string;
        title: string;
        rawCompanyName: string;
        companyWebsite: string;
        rawData: Record<string, string>;
        preprocessingStatus:
          | "passed"
          | "dropped_blank"
          | "dropped_malformed"
          | "dropped_duplicate";
        companyKey: string | null;
      }> = [];

      for (const r of rows) {
        const record = r.data;
        const rawEmail = record["Email"] ?? "";
        const normalized = normalizeEmail(rawEmail);

        let preprocessingStatus:
          | "passed"
          | "dropped_blank"
          | "dropped_malformed"
          | "dropped_duplicate" = "passed";

        if (!normalized) {
          preprocessingStatus = "dropped_blank";
        } else if (!isValidEmailFormat(normalized)) {
          preprocessingStatus = "dropped_malformed";
        } else if (existingEmails.has(normalized)) {
          preprocessingStatus = "dropped_duplicate";
        } else {
          existingEmails.add(normalized);
        }

        const rawCompanyName = record["Company Name"] ?? record["Organization"] ?? "";
        const companyWebsite = record["Company Website"] ?? "";
        const companyKey =
          preprocessingStatus === "passed"
            ? buildCompanyDedupeKey(rawCompanyName, companyWebsite, r.rowNumber)
            : null;

        if (preprocessingStatus === "passed" && companyKey) {
          const webParsed = parseRegistrableHost(companyWebsite);
          companyMap.set(companyKey, {
            companyKey,
            rawCompanyName,
            cleanedCompanyName: cleanCompanyName(rawCompanyName),
            website: companyWebsite,
            registrableDomain: webParsed.root,
            industry: record["Company Industry"] ?? "",
            employeeCount: record["Company Employee Count"] ?? "",
            companySize: record["Company Size"] ?? "",
            country: record["Company Country"] ?? record["Country"] ?? "",
            description:
              record["Company Description"] ?? record["Company SEO Description"] ?? "",
          });
        }

        preparedLeads.push({
          rowNumber: r.rowNumber,
          rawEmail,
          normalizedEmail: normalized,
          rawFirstName: record["First Name"] ?? "",
          rawLastName: record["Last Name"] ?? "",
          title: record["Title"] ?? "",
          rawCompanyName,
          companyWebsite,
          rawData: record,
          preprocessingStatus,
          companyKey,
        });
      }

      const keyToCompanyId = new Map<string, string>();
      if (companyMap.size > 0) {
        await tx
          .insert(campaignCompanies)
          .values(
            Array.from(companyMap.values()).map((c) => ({
              campaignId,
              companyKey: c.companyKey,
              rawCompanyName: c.rawCompanyName,
              cleanedCompanyName: c.cleanedCompanyName,
              website: c.website,
              registrableDomain: c.registrableDomain,
              industry: c.industry,
              employeeCount: c.employeeCount,
              companySize: c.companySize,
              country: c.country,
              description: c.description,
              companyFit: "pending" as const,
            }))
          )
          .onConflictDoNothing({
            target: [campaignCompanies.campaignId, campaignCompanies.companyKey],
          });

        const existing = await tx
          .select({ id: campaignCompanies.id, companyKey: campaignCompanies.companyKey })
          .from(campaignCompanies)
          .where(
            and(
              eq(campaignCompanies.campaignId, campaignId),
              inArray(campaignCompanies.companyKey, Array.from(companyMap.keys()))
            )
          );
        for (const row of existing) {
          keyToCompanyId.set(row.companyKey, row.id);
        }
      }

      if (preparedLeads.length > 0) {
        await tx.insert(leads).values(
          preparedLeads.map((r) => {
            const passed = r.preprocessingStatus === "passed";
            return {
              campaignId,
              companyId:
                passed && r.companyKey ? (keyToCompanyId.get(r.companyKey) ?? null) : null,
              rowNumber: r.rowNumber,
              rawEmail: r.rawEmail,
              normalizedEmail: r.normalizedEmail || null,
              rawFirstName: r.rawFirstName,
              rawLastName: r.rawLastName,
              title: r.title,
              rawCompanyName: r.rawCompanyName,
              companyWebsite: r.companyWebsite,
              rawData: r.rawData,
              preprocessingStatus: r.preprocessingStatus,
              companyFit: passed ? "pending" : "skipped",
              titleFit: passed ? "pending" : "skipped",
              personalEmailStatus: passed ? "pending" : "skipped",
              domainCheckStatus: passed ? "pending" : "skipped",
              cleaningStatus: passed ? "pending" : "skipped",
              isQualified: false,
            };
          })
        );
      }

      if (parseErrors.length > 0) {
        await tx.insert(campaignErrors).values(
          parseErrors.map((e) => ({
            campaignId,
            rowNumber: e.rowNumber,
            stage: "import",
            errorMessage: e.errorMessage,
          }))
        );
      }
    });

    return NextResponse.json({ ok: true, inserted: rows.length });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to ingest chunk" },
      { status: 500 }
    );
  }
}
