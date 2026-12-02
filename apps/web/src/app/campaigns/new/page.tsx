"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { FileText, Loader2, Upload } from "lucide-react";

function parseCsvText(text: string): { headers: string[]; rows: string[][] } {
  const clean = text.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i]!;
    if (inQuotes) {
      if (ch === '"' && clean[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell.replace(/\r$/, ""));
      if (row.length > 1 || (row[0] ?? "").trim() !== "") {
        rows.push(row);
      }
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell.replace(/\r$/, ""));
    if (row.length > 1 || (row[0] ?? "").trim() !== "") {
      rows.push(row);
    }
  }

  const headers = rows[0] ?? [];
  return { headers, rows: rows.slice(1) };
}

export default function NewCampaignPage() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [csvFile, setCsvFile] = useState<File | null>(null);
  const [icpPdf, setIcpPdf] = useState<File | null>(null);
  const [autoStart, setAutoStart] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [progressLabel, setProgressLabel] = useState("");
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError("Please enter a campaign name.");
      return;
    }
    if (!csvFile || !icpPdf) {
      setError("Please upload both a Leads CSV file and an ICP PDF file.");
      return;
    }

    setSubmitting(true);
    setError(null);
    setProgressLabel("Parsing CSV & extracting ICP...");

    let campaignId: string | null = null;

    try {
      const csvText = await csvFile.text();
      const { headers, rows } = parseCsvText(csvText);
      if (headers.length === 0) {
        throw new Error("CSV file appears to be empty or missing headers.");
      }

      const formData = new FormData();
      formData.append("name", name.trim());
      formData.append("csvFilename", csvFile.name);
      formData.append("csvHeaders", JSON.stringify(headers));
      formData.append("icpPdf", icpPdf);

      const createRes = await fetch("/api/campaigns", {
        method: "POST",
        body: formData,
      });
      const createData = (await createRes.json()) as { campaignId?: string; error?: string };
      if (!createRes.ok || !createData.campaignId) {
        throw new Error(createData.error || "Failed to create campaign");
      }

      campaignId = createData.campaignId;

      const CHUNK_SIZE = 500;
      const total = rows.length;
      for (let i = 0; i < total; i += CHUNK_SIZE) {
        const slice = rows.slice(i, i + CHUNK_SIZE);
        const chunkPayload = slice.map((r, offset) => {
          const data: Record<string, string> = {};
          headers.forEach((h, colIdx) => {
            data[h] = r[colIdx] ?? "";
          });
          return { rowNumber: i + offset + 1, data };
        });

        setProgressLabel(
          `Importing leads (${Math.min(i + CHUNK_SIZE, total).toLocaleString()} / ${total.toLocaleString()})...`
        );

        const chunkRes = await fetch(`/api/campaigns/${campaignId}/ingest-chunk`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ rows: chunkPayload }),
        });
        if (!chunkRes.ok) {
          const errData = (await chunkRes.json()) as { error?: string };
          throw new Error(errData.error || "Failed to import CSV batch");
        }
      }

      await fetch(`/api/campaigns/${campaignId}/ingest-complete`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ autoStart, parseErrorsCount: 0 }),
      });

      router.push(`/campaigns/${campaignId}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Upload failed";
      if (campaignId) {
        await fetch(`/api/campaigns/${campaignId}/ingest-complete`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ failed: true, errorMessage: msg }),
        }).catch(() => {});
      }
      setError(msg);
      setSubmitting(false);
      setProgressLabel("");
    }
  };

  return (
    <div className="mx-auto max-w-2xl">
      <div className="mb-6">
        <h1 className="text-2xl font-semibold text-slate-900">Create Campaign</h1>
        <p className="mt-1 text-sm text-slate-500">
          Upload your raw leads CSV and Ideal Customer Profile PDF to begin qualification.
        </p>
      </div>

      <form
        onSubmit={handleSubmit}
        className="space-y-6 rounded-xl border border-slate-200 bg-white p-6 shadow-sm"
      >
        {error && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
            {error}
          </div>
        )}

        <div>
          <label htmlFor="campaign-name" className="mb-1.5 block text-sm font-medium text-slate-800">
            Campaign Name
          </label>
          <input
            id="campaign-name"
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Honeybadger – Tech Companies"
            className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
            disabled={submitting}
          />
        </div>

        <div>
          <span className="mb-1.5 block text-sm font-medium text-slate-800">Upload Leads CSV</span>
          <label className="flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed border-slate-300 bg-slate-50/60 px-6 py-8 text-center transition hover:border-blue-400 hover:bg-blue-50/30">
            <Upload className="mb-2 h-6 w-6 text-slate-400" />
            {csvFile ? (
              <div className="text-sm font-medium text-slate-800">
                {csvFile.name}{" "}
                <span className="text-slate-500">
                  ({(csvFile.size / (1024 * 1024)).toFixed(2)} MB)
                </span>
              </div>
            ) : (
              <>
                <span className="text-sm text-slate-600">
                  Drag and drop your CSV here, or{" "}
                  <span className="font-medium text-blue-600">choose file</span>
                </span>
                <span className="mt-1 text-xs text-slate-400">CSV (up to ~30,000+ rows)</span>
              </>
            )}
            <input
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              disabled={submitting}
              onChange={(e) => setCsvFile(e.target.files?.[0] ?? null)}
            />
          </label>
        </div>

        <div>
          <span className="mb-1.5 block text-sm font-medium text-slate-800">Upload ICP (PDF)</span>
          <label className="flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed border-slate-300 bg-slate-50/60 px-6 py-8 text-center transition hover:border-blue-400 hover:bg-blue-50/30">
            <FileText className="mb-2 h-6 w-6 text-slate-400" />
            {icpPdf ? (
              <div className="text-sm font-medium text-slate-800">
                {icpPdf.name}{" "}
                <span className="text-slate-500">({(icpPdf.size / 1024).toFixed(1)} KB)</span>
              </div>
            ) : (
              <>
                <span className="text-sm text-slate-600">
                  Drag and drop your ICP here, or{" "}
                  <span className="font-medium text-blue-600">choose file</span>
                </span>
                <span className="mt-1 text-xs text-slate-400">
                  PDF (ICP / Targeting Definition, max 4 MB)
                </span>
              </>
            )}
            <input
              type="file"
              accept=".pdf,application/pdf"
              className="hidden"
              disabled={submitting}
              onChange={(e) => setIcpPdf(e.target.files?.[0] ?? null)}
            />
          </label>
        </div>

        <label className="flex items-center gap-2.5 text-sm text-slate-700">
          <input
            type="checkbox"
            checked={autoStart}
            onChange={(e) => setAutoStart(e.target.checked)}
            disabled={submitting}
            className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
          />
          Start qualification immediately after import &amp; prompt generation
        </label>

        <div className="flex items-center justify-end gap-3 border-t border-slate-100 pt-4">
          <Link
            href="/"
            className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Cancel
          </Link>
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-5 py-2 text-sm font-medium text-white shadow-sm hover:bg-blue-700 disabled:opacity-60"
          >
            {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
            {submitting ? progressLabel || "Importing..." : "Create Campaign"}
          </button>
        </div>
      </form>
    </div>
  );
}
