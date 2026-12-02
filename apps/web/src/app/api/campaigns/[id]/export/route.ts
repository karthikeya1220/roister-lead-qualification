import { campaigns, getDb, leads } from "@roister/shared";
import { and, asc, eq, gt } from "drizzle-orm";

export const dynamic = "force-dynamic";

function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export async function GET(
  _req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const db = getDb();

  const [campaign] = await db
    .select({
      id: campaigns.id,
      name: campaigns.name,
      csvHeaders: campaigns.csvHeaders,
    })
    .from(campaigns)
    .where(eq(campaigns.id, id));

  if (!campaign) {
    return new Response(JSON.stringify({ error: "Campaign not found" }), {
      status: 404,
      headers: { "Content-Type": "application/json" },
    });
  }

  const headers =
    Array.isArray(campaign.csvHeaders) && campaign.csvHeaders.length > 0
      ? campaign.csvHeaders
      : ["First Name", "Last Name", "Full Name", "Title", "Company Name", "Email"];

  const safeFilename =
    campaign.name.replace(/[^a-z0-9-_]+/gi, "_").replace(/^_+|_+$/g, "") || "qualified_leads";

  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      try {
        controller.enqueue(encoder.encode(headers.map(escapeCsvCell).join(",") + "\r\n"));

        let lastRow = 0;
        const chunkSize = 1000;

        while (true) {
          const rows = await db
            .select({
              rowNumber: leads.rowNumber,
              rawData: leads.rawData,
              cleanedFirstName: leads.cleanedFirstName,
              cleanedLastName: leads.cleanedLastName,
              cleanedFullName: leads.cleanedFullName,
              cleanedCompanyName: leads.cleanedCompanyName,
            })
            .from(leads)
            .where(
              and(
                eq(leads.campaignId, id),
                eq(leads.isQualified, true),
                gt(leads.rowNumber, lastRow)
              )
            )
            .orderBy(asc(leads.rowNumber))
            .limit(chunkSize);

          if (rows.length === 0) break;
          lastRow = rows[rows.length - 1]!.rowNumber;

          let chunkText = "";
          for (const row of rows) {
            const raw = row.rawData ?? {};
            const line = headers.map((col) => {
              if (col === "First Name") return escapeCsvCell(row.cleanedFirstName ?? raw[col] ?? "");
              if (col === "Last Name") return escapeCsvCell(row.cleanedLastName ?? raw[col] ?? "");
              if (col === "Full Name") return escapeCsvCell(row.cleanedFullName ?? raw[col] ?? "");
              if (col === "Company Name")
                return escapeCsvCell(row.cleanedCompanyName ?? raw[col] ?? "");
              return escapeCsvCell(raw[col] ?? "");
            });
            chunkText += line.join(",") + "\r\n";
          }

          controller.enqueue(encoder.encode(chunkText));
        }

        controller.close();
      } catch (err) {
        controller.error(err);
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${safeFilename}_qualified.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
