import type { IncomingMessage } from "node:http";
import Busboy from "busboy";
import { parse as csvParse } from "csv-parse";
import pdfParse from "pdf-parse";
import {
  buildCompanyDedupeKey,
  campaignCompanies,
  campaignErrors,
  campaigns,
  cleanCompanyName,
  getDb,
  isValidEmailFormat,
  leads,
  normalizeEmail,
  parseRegistrableHost,
} from "@roister/shared";
import { eq, inArray, and } from "drizzle-orm";
import { syncCampaignCounters } from "./counters.js";
import { generatePromptsFromIcp } from "./openrouter.js";

const MAX_CSV_BYTES = 100 * 1024 * 1024; // 100 MB
const MAX_PDF_BYTES = 10 * 1024 * 1024; // 10 MB
const BATCH_SIZE = 500;

interface ParsedLeadBufferRow {
  rowNumber: number;
  rawEmail: string;
  normalizedEmail: string;
  rawFirstName: string;
  rawLastName: string;
  title: string;
  rawCompanyName: string;
  companyWebsite: string;
  rawData: Record<string, string>;
  preprocessingStatus: "passed" | "dropped_blank" | "dropped_malformed" | "dropped_duplicate";
  companyKey: string | null;
  companyPayload: {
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
  } | null;
}

export async function handleMultipartCampaignUpload(
  req: IncomingMessage
): Promise<{ campaignId: string; status: string }> {
  const db = getDb();
  let campaignId: string | null = null;
  let campaignName = "Untitled Campaign";
  let autoStart = true;
  let csvFilename = "leads.csv";
  let icpFilename = "icp.pdf";
  let csvHeaders: string[] = [];

  const pdfChunks: Buffer[] = [];
  let pdfBytes = 0;
  let csvBytes = 0;
  let hasCsv = false;
  let hasPdf = false;
  let parseErrorsCount = 0;

  const seenEmails = new Set<string>();
  let rowNumber = 0;
  let pendingBatch: ParsedLeadBufferRow[] = [];
  let pendingErrors: Array<{ rowNumber: number; rawSnippet: string; errorMessage: string }> = [];

  const [created] = await db
    .insert(campaigns)
    .values({
      name: campaignName,
      status: "importing",
      currentStage: "import",
    })
    .returning({ id: campaigns.id });

  campaignId = created!.id;

  const flushBatch = async () => {
    if (!campaignId) return;
    const rowsToInsert = pendingBatch;
    const errorsToInsert = pendingErrors;
    pendingBatch = [];
    pendingErrors = [];

    if (rowsToInsert.length === 0 && errorsToInsert.length === 0) return;

    await db.transaction(async (tx) => {
      // 1. Upsert unique companies in this batch
      const companyMap = new Map<string, NonNullable<ParsedLeadBufferRow["companyPayload"]>>();
      for (const r of rowsToInsert) {
        if (r.preprocessingStatus === "passed" && r.companyPayload) {
          companyMap.set(r.companyPayload.companyKey, r.companyPayload);
        }
      }

      const keyToCompanyId = new Map<string, string>();
      if (companyMap.size > 0) {
        const companyValues = Array.from(companyMap.values()).map((c) => ({
          campaignId: campaignId!,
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
        }));

        await tx
          .insert(campaignCompanies)
          .values(companyValues)
          .onConflictDoNothing({
            target: [campaignCompanies.campaignId, campaignCompanies.companyKey],
          });

        const keys = Array.from(companyMap.keys());
        const existing = await tx
          .select({ id: campaignCompanies.id, companyKey: campaignCompanies.companyKey })
          .from(campaignCompanies)
          .where(
            and(
              eq(campaignCompanies.campaignId, campaignId!),
              inArray(campaignCompanies.companyKey, keys)
            )
          );
        for (const row of existing) {
          keyToCompanyId.set(row.companyKey, row.id);
        }
      }

      // 2. Insert leads batch
      if (rowsToInsert.length > 0) {
        await tx.insert(leads).values(
          rowsToInsert.map((r) => {
            const passed = r.preprocessingStatus === "passed";
            return {
              campaignId: campaignId!,
              companyId: passed && r.companyKey ? (keyToCompanyId.get(r.companyKey) ?? null) : null,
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

      // 3. Insert any CSV parse errors
      if (errorsToInsert.length > 0) {
        await tx.insert(campaignErrors).values(
          errorsToInsert.map((e) => ({
            campaignId: campaignId!,
            rowNumber: e.rowNumber,
            stage: "import",
            rawSnippet: e.rawSnippet.slice(0, 500),
            errorMessage: e.errorMessage,
          }))
        );
      }
    });
  };

  try {
    await new Promise<void>((resolve, reject) => {
      const busboy = Busboy({
        headers: req.headers,
        limits: {
          files: 2,
          fields: 10,
          fileSize: MAX_CSV_BYTES,
        },
      });

      const filePromises: Promise<void>[] = [];
      let aborted = false;

      const fail = (err: Error) => {
        if (aborted) return;
        aborted = true;
        req.unpipe(busboy);
        reject(err);
      };

      req.on("aborted", () => fail(new Error("Upload interrupted by client")));
      req.on("error", (err) => fail(err));
      busboy.on("error", (err: unknown) =>
        fail(err instanceof Error ? err : new Error(String(err)))
      );

      busboy.on("field", (fieldname, val) => {
        if (fieldname === "name" && val.trim()) {
          campaignName = val.trim().slice(0, 200);
        } else if (fieldname === "autoStart") {
          autoStart = val !== "false";
        }
      });

      busboy.on("file", (fieldname, fileStream, info) => {
        if (fieldname === "icpPdf") {
          hasPdf = true;
          icpFilename = info.filename || "icp.pdf";
          const p = new Promise<void>((resFile, rejFile) => {
            fileStream.on("data", (chunk: Buffer) => {
              pdfBytes += chunk.length;
              if (pdfBytes > MAX_PDF_BYTES) {
                fileStream.resume();
                rejFile(new Error("ICP PDF exceeds 10 MB limit"));
                return;
              }
              pdfChunks.push(chunk);
            });
            fileStream.on("limit", () => rejFile(new Error("ICP PDF exceeds size limit")));
            fileStream.on("end", () => resFile());
            fileStream.on("error", rejFile);
          });
          filePromises.push(p);
        } else if (fieldname === "csvFile") {
          hasCsv = true;
          csvFilename = info.filename || "leads.csv";
          const p = new Promise<void>((resFile, rejFile) => {
            fileStream.on("data", (chunk: Buffer) => {
              csvBytes += chunk.length;
              if (csvBytes > MAX_CSV_BYTES) {
                fileStream.resume();
                rejFile(new Error("CSV file exceeds 100 MB limit"));
              }
            });

            const parser = csvParse({
              bom: true,
              columns: (headers: string[]) => {
                csvHeaders = headers;
                return headers;
              },
              relax_column_count: true,
              skip_empty_lines: true,
              skip_records_with_error: true,
            });

            parser.on("skip", (err) => {
              rowNumber++;
              parseErrorsCount++;
              pendingErrors.push({
                rowNumber,
                rawSnippet: "",
                errorMessage: err.message,
              });
            });

            parser.on("readable", async () => {
              let record: Record<string, string> | null;
              while ((record = parser.read() as Record<string, string> | null) !== null) {
                rowNumber++;
                const rawEmail = record["Email"] ?? "";
                const normalized = normalizeEmail(rawEmail);

                let preprocessingStatus: ParsedLeadBufferRow["preprocessingStatus"] = "passed";
                if (!normalized) {
                  preprocessingStatus = "dropped_blank";
                } else if (!isValidEmailFormat(normalized)) {
                  preprocessingStatus = "dropped_malformed";
                } else if (seenEmails.has(normalized)) {
                  preprocessingStatus = "dropped_duplicate";
                } else {
                  seenEmails.add(normalized);
                }

                const rawCompanyName = record["Company Name"] ?? record["Organization"] ?? "";
                const companyWebsite = record["Company Website"] ?? "";
                const companyKey =
                  preprocessingStatus === "passed"
                    ? buildCompanyDedupeKey(rawCompanyName, companyWebsite, rowNumber)
                    : null;

                const webParsed = parseRegistrableHost(companyWebsite);

                pendingBatch.push({
                  rowNumber,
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
                  companyPayload:
                    preprocessingStatus === "passed" && companyKey
                      ? {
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
                        }
                      : null,
                });

                if (pendingBatch.length >= BATCH_SIZE) {
                  parser.pause();
                  try {
                    await flushBatch();
                    parser.resume();
                  } catch (err) {
                    rejFile(err);
                  }
                }
              }
            });

            parser.on("error", rejFile);
            parser.on("end", async () => {
              try {
                await flushBatch();
                resFile();
              } catch (err) {
                rejFile(err);
              }
            });

            fileStream.pipe(parser);
          });
          filePromises.push(p);
        } else {
          fileStream.resume();
        }
      });

      busboy.on("finish", async () => {
        try {
          await Promise.all(filePromises);
          if (!hasCsv || !hasPdf) {
            throw new Error("Both csvFile and icpPdf are required");
          }
          resolve();
        } catch (err) {
          reject(err);
        }
      });

      req.pipe(busboy);
    });

    // Extract ICP PDF text & generate prompts
    const pdfBuffer = Buffer.concat(pdfChunks);
    const pdfResult = await pdfParse(pdfBuffer);
    const icpText = (pdfResult.text ?? "").trim();
    if (icpText.length < 20) {
      throw new Error("Could not extract readable text from ICP PDF (may be scanned/empty)");
    }

    const prompts = await generatePromptsFromIcp(icpText);

    const nextStatus = autoStart ? "queued" : "paused";
    await db
      .update(campaigns)
      .set({
        name: campaignName,
        csvFilename,
        icpFilename,
        csvHeaders,
        icpExtractedText: icpText,
        companyFitPrompt: prompts.company_fit_prompt,
        titleFitPrompt: prompts.title_fit_prompt,
        status: nextStatus,
        currentStage: "company_fit",
        updatedAt: new Date(),
      })
      .where(eq(campaigns.id, campaignId));

    await syncCampaignCounters(db, campaignId, parseErrorsCount);

    return { campaignId, status: nextStatus };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (campaignId) {
      await db
        .update(campaigns)
        .set({
          status: "failed",
          errorMessage: message,
          updatedAt: new Date(),
        })
        .where(eq(campaigns.id, campaignId));
    }
    throw err;
  }
}
