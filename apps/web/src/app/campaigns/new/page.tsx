"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { FileText, Loader2, Upload } from "lucide-react";

export default function NewCampaignPage() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [csvFile, setCsvFile] = useState<File | null>(null);
  const [icpPdf, setIcpPdf] = useState<File | null>(null);
  const [autoStart, setAutoStart] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const workerUrl = process.env.NEXT_PUBLIC_WORKER_URL || "http://localhost:4000";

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

    try {
      const tokenRes = await fetch("/api/uploads/token", { method: "POST" });
      const tokenData = (await tokenRes.json()) as { token?: string; error?: string };
      if (!tokenRes.ok || !tokenData.token) {
        throw new Error(tokenData.error || "Failed to obtain upload authorization token");
      }

      const formData = new FormData();
      formData.append("name", name.trim());
      formData.append("autoStart", autoStart ? "true" : "false");
      formData.append("csvFile", csvFile);
      formData.append("icpPdf", icpPdf);

      const uploadRes = await fetch(`${workerUrl}/worker/campaigns`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${tokenData.token}`,
        },
        body: formData,
      });

      const uploadData = (await uploadRes.json()) as { campaignId?: string; error?: string };
      if (!uploadRes.ok || !uploadData.campaignId) {
        throw new Error(uploadData.error || "Campaign upload failed");
      }

      router.push(`/campaigns/${uploadData.campaignId}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed");
      setSubmitting(false);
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
                <span className="mt-1 text-xs text-slate-400">CSV (up to ~30,000+ rows, max 100 MB)</span>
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
                  PDF (ICP / Targeting Definition, max 10 MB)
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
            {submitting ? "Importing & Generating Prompts..." : "Create Campaign"}
          </button>
        </div>
      </form>
    </div>
  );
}
