import { campaigns, getDb } from "@roister/shared";
import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const body = (await req.json()) as {
      companyFitPrompt?: string;
      titleFitPrompt?: string;
    };

    const db = getDb();
    const updates: Partial<typeof campaigns.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (typeof body.companyFitPrompt === "string") {
      updates.companyFitPrompt = body.companyFitPrompt;
    }
    if (typeof body.titleFitPrompt === "string") {
      updates.titleFitPrompt = body.titleFitPrompt;
    }

    const [updated] = await db
      .update(campaigns)
      .set(updates)
      .where(eq(campaigns.id, id))
      .returning();

    if (!updated) {
      return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
    }
    return NextResponse.json({ campaign: updated });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to update prompts" },
      { status: 500 }
    );
  }
}
