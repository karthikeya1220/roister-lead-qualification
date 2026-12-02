import { campaigns, generatePromptsFromIcp, getDb } from "@roister/shared";
import { desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import pdfParse from "pdf-parse";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET() {
  try {
    const db = getDb();
    const list = await db
      .select({
        id: campaigns.id,
        name: campaigns.name,
        status: campaigns.status,
        currentStage: campaigns.currentStage,
        totalImported: campaigns.totalImported,
        finalQualifiedCount: campaigns.finalQualifiedCount,
        createdAt: campaigns.createdAt,
      })
      .from(campaigns)
      .orderBy(desc(campaigns.createdAt));

    return NextResponse.json({ campaigns: list });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to fetch campaigns" },
      { status: 500 }
    );
  }
}

export async function POST(req: Request) {
  let campaignId: string | null = null;
  try {
    const formData = await req.formData();
    const name = String(formData.get("name") || "Untitled Campaign").trim().slice(0, 200);
    const csvFilename = String(formData.get("csvFilename") || "leads.csv");
    const csvHeadersRaw = String(formData.get("csvHeaders") || "[]");
    const csvHeaders = JSON.parse(csvHeadersRaw) as string[];
    const icpPdf = formData.get("icpPdf");

    if (!(icpPdf instanceof File)) {
      return NextResponse.json({ error: "ICP PDF file is required" }, { status: 400 });
    }
    if (icpPdf.size > 4 * 1024 * 1024) {
      return NextResponse.json({ error: "ICP PDF exceeds 4 MB limit" }, { status: 413 });
    }

    const db = getDb();
    const [created] = await db
      .insert(campaigns)
      .values({
        name,
        status: "importing",
        currentStage: "import",
        csvFilename,
        icpFilename: icpPdf.name || "icp.pdf",
        csvHeaders,
      })
      .returning({ id: campaigns.id });

    campaignId = created!.id;

    const pdfBuffer = Buffer.from(await icpPdf.arrayBuffer());
    const pdfResult = await pdfParse(pdfBuffer);
    const icpText = (pdfResult.text ?? "").trim();
    if (icpText.length < 20) {
      throw new Error("Could not extract readable text from ICP PDF (may be scanned/empty)");
    }

    const prompts = await generatePromptsFromIcp(icpText);

    await db
      .update(campaigns)
      .set({
        icpExtractedText: icpText,
        companyFitPrompt: prompts.company_fit_prompt,
        titleFitPrompt: prompts.title_fit_prompt,
        updatedAt: new Date(),
      })
      .where(eq(campaigns.id, campaignId));

    return NextResponse.json({ campaignId }, { status: 201 });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to initialize campaign";
    if (campaignId) {
      const db = getDb();
      await db
        .update(campaigns)
        .set({ status: "failed", errorMessage: message, updatedAt: new Date() })
        .where(eq(campaigns.id, campaignId));
    }
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
