"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  ArrowLeft,
  Check,
  Copy,
  Download,
  Pause,
  Play,
  RotateCcw,
  Save,
} from "lucide-react";
import { StatusBadge } from "@/components/StatusBadge";

interface CampaignDetail {
  id: string;
  name: string;
  status: string;
  currentStage: string;
  pauseRequested: boolean;
  csvFilename: string | null;
  icpFilename: string | null;
  icpExtractedText: string | null;
  companyFitPrompt: string | null;
  titleFitPrompt: string | null;
  totalImported: number;
  parseErrorsCount: number;
  droppedBlankEmail: number;
  droppedMalformedEmail: number;
  droppedDuplicateEmail: number;
  remainingAfterCleaning: number;
  companyFitCount: number;
  companyNoFitCount: number;
  companyErrorCount: number;
  titleFitCount: number;
  titleNoFitCount: number;
  titleErrorCount: number;
  droppedPersonalEmail: number;
  droppedDomainMismatch: number;
  domainReviewCount: number;
  cleaningFailedCount: number;
  finalQualifiedCount: number;
  errorMessage: string | null;
}

interface LeadRow {
  id: string;
  rowNumber: number;
  rawEmail: string | null;
  normalizedEmail: string | null;
  rawFirstName: string | null;
  cleanedFirstName: string | null;
  title: string | null;
  rawCompanyName: string | null;
  cleanedCompanyName: string | null;
  preprocessingStatus: string;
  companyFit: string;
  titleFit: string;
  personalEmailStatus: string;
  domainCheckStatus: string;
  cleaningStatus: string;
  isQualified: boolean;
}

interface CampaignErrorRow {
  id: string;
  rowNumber: number | null;
  stage: string;
  errorMessage: string;
  createdAt: string;
}

const STAGES = [
  { key: "import", label: "Import" },
  { key: "clean", label: "Clean" },
  { key: "company_fit", label: "Company Fit" },
  { key: "title_fit", label: "Title Fit" },
  { key: "finalize", label: "Finalize" },
];

export default function CampaignDetailPage() {
  const params = useParams<{ id: string }>();
  const id = params.id;

  const [campaign, setCampaign] = useState<CampaignDetail | null>(null);
  const [companiesInfo, setCompaniesInfo] = useState({ total: 0, scored: 0 });
  const [tab, setTab] = useState<"overview" | "prompts" | "files" | "leads">("overview");
  const [loading, setLoading] = useState(true);

  // Prompts editor state
  const [companyPrompt, setCompanyPrompt] = useState("");
  const [titlePrompt, setTitlePrompt] = useState("");
  const [promptsDirty, setPromptsDirty] = useState(false);
  const [savingPrompts, setSavingPrompts] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  // Leads table state
  const [leadsList, setLeadsList] = useState<LeadRow[]>([]);
  const [leadsTotal, setLeadsTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [companyFilter, setCompanyFilter] = useState("all");
  const [titleFilter, setTitleFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [search, setSearch] = useState("");

  // Errors state
  const [errorsList, setErrorsList] = useState<CampaignErrorRow[]>([]);

  const loadCampaign = useCallback(async () => {
    const res = await fetch(`/api/campaigns/${id}`, { cache: "no-store" });
    if (!res.ok) return;
    const data = (await res.json()) as {
      campaign: CampaignDetail;
      companies: { total: number; scored: number };
    };
    setCampaign(data.campaign);
    setCompaniesInfo(data.companies);
    if (!promptsDirty) {
      setCompanyPrompt(data.campaign.companyFitPrompt ?? "");
      setTitlePrompt(data.campaign.titleFitPrompt ?? "");
    }
    setLoading(false);
  }, [id, promptsDirty]);

  const loadLeads = useCallback(async () => {
    const qs = new URLSearchParams({
      page: String(page),
      pageSize: "50",
      companyFit: companyFilter,
      titleFit: titleFilter,
      status: statusFilter,
      search,
    });
    const res = await fetch(`/api/campaigns/${id}/leads?${qs.toString()}`, {
      cache: "no-store",
    });
    if (!res.ok) return;
    const data = (await res.json()) as { leads: LeadRow[]; total: number };
    setLeadsList(data.leads);
    setLeadsTotal(data.total);
  }, [id, page, companyFilter, titleFilter, statusFilter, search]);

  const loadErrors = useCallback(async () => {
    const res = await fetch(`/api/campaigns/${id}/errors`, { cache: "no-store" });
    if (!res.ok) return;
    const data = (await res.json()) as { errors: CampaignErrorRow[] };
    setErrorsList(data.errors);
  }, [id]);

  useEffect(() => {
    void loadCampaign();
  }, [loadCampaign]);

  useEffect(() => {
    if (!campaign) return;
    const active = ["importing", "queued", "processing"].includes(campaign.status);
    if (!active) return;
    const timer = setInterval(() => void loadCampaign(), 2000);
    return () => clearInterval(timer);
  }, [campaign, loadCampaign]);

  // Step-driver loop for Vercel serverless execution (runs 1 bounded batch per request)
  useEffect(() => {
    if (!campaign) return;
    if (
      (campaign.status !== "queued" && campaign.status !== "processing") ||
      campaign.pauseRequested
    ) {
      return;
    }

    let cancelled = false;
    const runSteps = async () => {
      while (!cancelled) {
        try {
          const res = await fetch(`/api/campaigns/${id}/step`, { method: "POST" });
          const data = (await res.json()) as { done?: boolean; status?: string };
          await loadCampaign();
          if (!res.ok || data.done || data.status === "paused" || data.status === "failed") {
            break;
          }
        } catch {
          await new Promise((r) => setTimeout(r, 1500));
        }
      }
    };

    void runSteps();
    return () => {
      cancelled = true;
    };
  }, [id, campaign?.status, campaign?.pauseRequested, loadCampaign]);

  useEffect(() => {
    if (tab === "leads") void loadLeads();
    if (tab === "files") void loadErrors();
  }, [tab, loadLeads, loadErrors]);

  const handleControl = async (action: "start" | "pause" | "resume" | "rerun") => {
    await fetch(`/api/campaigns/${id}/control`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action }),
    });
    await loadCampaign();
  };

  const handleSavePrompts = async () => {
    setSavingPrompts(true);
    try {
      await fetch(`/api/campaigns/${id}/prompts`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          companyFitPrompt: companyPrompt,
          titleFitPrompt: titlePrompt,
        }),
      });
      setPromptsDirty(false);
      await loadCampaign();
    } finally {
      setSavingPrompts(false);
    }
  };

  const handleCopy = (field: string, text: string) => {
    void navigator.clipboard.writeText(text);
    setCopiedField(field);
    setTimeout(() => setCopiedField(null), 1500);
  };

  if (loading || !campaign) {
    return <div className="py-12 text-center text-sm text-slate-500">Loading campaign...</div>;
  }

  const isActive = ["importing", "queued", "processing"].includes(campaign.status);
  const stageIdx = STAGES.findIndex((s) => s.key === campaign.currentStage);

  const companiesProgress =
    companiesInfo.total > 0 ? companiesInfo.scored / companiesInfo.total : 0;
  const titlesScored =
    campaign.titleFitCount + campaign.titleNoFitCount + campaign.titleErrorCount;
  const titlesProgress =
    campaign.companyFitCount > 0 ? titlesScored / campaign.companyFitCount : 0;

  let progressPct = 100;
  if (campaign.status === "importing") progressPct = 15;
  else if (campaign.status === "queued") progressPct = 20;
  else if (campaign.status === "processing") {
    if (campaign.currentStage === "company_fit") {
      progressPct = Math.round(25 + companiesProgress * 35);
    } else if (campaign.currentStage === "title_fit") {
      progressPct = Math.round(60 + titlesProgress * 30);
    } else {
      progressPct = 95;
    }
  } else if (campaign.status === "paused") {
    progressPct = Math.round(25 + companiesProgress * 35 + titlesProgress * 30);
  }

  const totalPages = Math.max(1, Math.ceil(leadsTotal / 50));

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <Link
            href="/"
            className="rounded-lg border border-slate-200 bg-white p-2 text-slate-600 hover:bg-slate-50"
          >
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <div>
            <div className="flex items-center gap-3">
              <h1 className="text-2xl font-semibold text-slate-900">{campaign.name}</h1>
              <StatusBadge status={campaign.status} />
            </div>
            {campaign.errorMessage && (
              <p className="mt-1 text-xs text-rose-600">{campaign.errorMessage}</p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2.5">
          {(campaign.status === "queued" || campaign.status === "processing") && (
            <button
              onClick={() => void handleControl("pause")}
              disabled={campaign.pauseRequested}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              <Pause className="h-4 w-4" />
              {campaign.pauseRequested ? "Pausing..." : "Pause"}
            </button>
          )}
          {campaign.status === "paused" && (
            <button
              onClick={() => void handleControl("resume")}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-blue-700"
            >
              <Play className="h-4 w-4" />
              Resume
            </button>
          )}
          {(campaign.status === "completed" || campaign.status === "failed") && (
            <button
              onClick={() => void handleControl("rerun")}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              <RotateCcw className="h-4 w-4" />
              Re-run
            </button>
          )}
          <a
            href={`/api/campaigns/${id}/export`}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
          >
            <Download className="h-4 w-4" />
            Export CSV
          </a>
        </div>
      </div>

      {/* Screen 3: Live Progress View */}
      {(isActive || campaign.status === "paused") && (
        <div className="space-y-5 rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="flex items-center justify-between">
            {STAGES.map((stage, i) => {
              const done = campaign.status === "completed" || i < stageIdx;
              const current = i === stageIdx && campaign.status !== "completed";
              return (
                <div key={stage.key} className="flex flex-1 items-center">
                  <div className="flex flex-col items-center gap-1.5">
                    <div
                      className={`flex h-7 w-7 items-center justify-center rounded-full border-2 text-xs font-semibold ${
                        done
                          ? "border-blue-600 bg-blue-600 text-white"
                          : current
                          ? "border-blue-600 bg-white text-blue-600"
                          : "border-slate-300 bg-white text-slate-400"
                      }`}
                    >
                      {done ? <Check className="h-3.5 w-3.5" /> : i + 1}
                    </div>
                    <span
                      className={`text-xs font-medium ${
                        done || current ? "text-slate-900" : "text-slate-400"
                      }`}
                    >
                      {stage.label}
                    </span>
                  </div>
                  {i < STAGES.length - 1 && (
                    <div
                      className={`mx-2 h-0.5 flex-1 ${
                        done ? "bg-blue-600" : "bg-slate-200"
                      }`}
                    />
                  )}
                </div>
              );
            })}
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between text-sm">
              <span className="font-medium text-slate-700">
                {campaign.status === "paused" ? "Paused" : "Processing leads..."}
              </span>
              <span className="tabular-nums font-medium text-slate-700">{progressPct}%</span>
            </div>
            <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
              <div
                className="h-full rounded-full bg-blue-600 transition-all duration-500"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <KpiCard label="Leads Imported" value={campaign.totalImported} />
            <KpiCard label="After Cleaning" value={campaign.remainingAfterCleaning} />
            <KpiCard label="Companies Scored" value={companiesInfo.scored} />
            <KpiCard label="Titles Scored" value={titlesScored} />
          </div>
        </div>
      )}

      {/* Tabs */}
      <div className="border-b border-slate-200">
        <div className="flex gap-6">
          {(["overview", "prompts", "files", "leads"] as const).map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={`border-b-2 pb-3 text-sm font-medium capitalize transition ${
                tab === t
                  ? "border-blue-600 text-blue-600"
                  : "border-transparent text-slate-500 hover:text-slate-800"
              }`}
            >
              {t}
            </button>
          ))}
        </div>
      </div>

      {/* Screen 6: Overview / Summary */}
      {tab === "overview" && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <KpiCard label="Total Imported" value={campaign.totalImported} />
            <KpiCard label="After Cleaning" value={campaign.remainingAfterCleaning} />
            <KpiCard label="Company Fit" value={campaign.companyFitCount} />
            <KpiCard label="Title Fit" value={campaign.titleFitCount} />
            <KpiCard label="Dropped – Personal Email" value={campaign.droppedPersonalEmail} />
            <KpiCard label="Dropped – Domain Mismatch" value={campaign.droppedDomainMismatch} />
            <KpiCard
              label="Final Qualified Leads"
              value={campaign.finalQualifiedCount}
              highlight
            />
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
            <h2 className="mb-4 text-base font-semibold text-slate-900">Processing Breakdown</h2>
            <div className="divide-y divide-slate-100 text-sm">
              <BreakdownRow label="Blank emails (dropped)" value={campaign.droppedBlankEmail} />
              <BreakdownRow label="Malformed emails (dropped)" value={campaign.droppedMalformedEmail} />
              <BreakdownRow label="Duplicate emails (dropped)" value={campaign.droppedDuplicateEmail} />
              <BreakdownRow label="CSV parse errors" value={campaign.parseErrorsCount} />
              <BreakdownRow label="Company no fit" value={campaign.companyNoFitCount} />
              <BreakdownRow label="Company scoring errors" value={campaign.companyErrorCount} />
              <BreakdownRow label="Title no fit" value={campaign.titleNoFitCount} />
              <BreakdownRow label="Title scoring errors" value={campaign.titleErrorCount} />
              <BreakdownRow label="Personal emails (dropped)" value={campaign.droppedPersonalEmail} />
              <BreakdownRow label="Domain mismatch (dropped)" value={campaign.droppedDomainMismatch} />
              <BreakdownRow label="Domain review (excluded)" value={campaign.domainReviewCount} />
              <BreakdownRow label="Name cleaning failed (excluded)" value={campaign.cleaningFailedCount} />
            </div>
          </div>
        </div>
      )}

      {/* Screen 4: ICP & Prompts */}
      {tab === "prompts" && (
        <div className="space-y-6">
          <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900">Company-Fit Prompt</h2>
              <button
                onClick={() => handleCopy("company", companyPrompt)}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50"
              >
                {copiedField === "company" ? (
                  <Check className="h-3.5 w-3.5 text-emerald-600" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                {copiedField === "company" ? "Copied" : "Copy"}
              </button>
            </div>
            <textarea
              rows={7}
              value={companyPrompt}
              onChange={(e) => {
                setCompanyPrompt(e.target.value);
                setPromptsDirty(true);
              }}
              className="w-full rounded-lg border border-slate-300 p-3 text-sm text-slate-800 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
            />
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900">Title-Fit Prompt</h2>
              <button
                onClick={() => handleCopy("title", titlePrompt)}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50"
              >
                {copiedField === "title" ? (
                  <Check className="h-3.5 w-3.5 text-emerald-600" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                {copiedField === "title" ? "Copied" : "Copy"}
              </button>
            </div>
            <textarea
              rows={6}
              value={titlePrompt}
              onChange={(e) => {
                setTitlePrompt(e.target.value);
                setPromptsDirty(true);
              }}
              className="w-full rounded-lg border border-slate-300 p-3 text-sm text-slate-800 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
            />
          </div>

          <div className="flex justify-end gap-3">
            <button
              onClick={() => void handleSavePrompts()}
              disabled={!promptsDirty || savingPrompts}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              <Save className="h-4 w-4" />
              {savingPrompts ? "Saving..." : "Save Prompts"}
            </button>
          </div>
        </div>
      )}

      {/* Files & Errors Tab */}
      {tab === "files" && (
        <div className="space-y-6">
          <div className="grid gap-4 rounded-xl border border-slate-200 bg-white p-6 shadow-sm sm:grid-cols-2">
            <div>
              <div className="text-xs font-medium uppercase text-slate-400">Leads CSV File</div>
              <div className="mt-1 text-sm font-medium text-slate-900">
                {campaign.csvFilename ?? "leads.csv"}
              </div>
            </div>
            <div>
              <div className="text-xs font-medium uppercase text-slate-400">ICP PDF File</div>
              <div className="mt-1 text-sm font-medium text-slate-900">
                {campaign.icpFilename ?? "icp.pdf"}
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
            <h2 className="mb-3 text-base font-semibold text-slate-900">Extracted ICP Text</h2>
            <pre className="max-h-72 overflow-y-auto whitespace-pre-wrap rounded-lg bg-slate-50 p-4 text-xs text-slate-700">
              {campaign.icpExtractedText ?? "No ICP text extracted."}
            </pre>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
            <h2 className="mb-3 text-base font-semibold text-slate-900">
              Processing &amp; Parse Errors ({errorsList.length})
            </h2>
            {errorsList.length === 0 ? (
              <p className="text-sm text-slate-500">No errors recorded.</p>
            ) : (
              <div className="divide-y divide-slate-100 text-xs">
                {errorsList.map((e) => (
                  <div key={e.id} className="flex items-start justify-between gap-4 py-2.5">
                    <div>
                      <span className="font-semibold uppercase text-slate-600">[{e.stage}]</span>{" "}
                      {e.rowNumber ? `Row ${e.rowNumber}: ` : ""}
                      <span className="text-slate-800">{e.errorMessage}</span>
                    </div>
                    <span className="shrink-0 text-slate-400">
                      {new Date(e.createdAt).toLocaleTimeString()}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Screen 5: Leads – Results Table */}
      {tab === "leads" && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <select
                value={companyFilter}
                onChange={(e) => {
                  setCompanyFilter(e.target.value);
                  setPage(1);
                }}
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700"
              >
                <option value="all">Company Fit: All</option>
                <option value="fit">Company Fit: Fit</option>
                <option value="no_fit">Company Fit: No Fit</option>
                <option value="error">Company Fit: Error</option>
              </select>

              <select
                value={titleFilter}
                onChange={(e) => {
                  setTitleFilter(e.target.value);
                  setPage(1);
                }}
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700"
              >
                <option value="all">Title Fit: All</option>
                <option value="fit">Title Fit: Fit</option>
                <option value="no_fit">Title Fit: No Fit</option>
                <option value="error">Title Fit: Error</option>
              </select>

              <select
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value);
                  setPage(1);
                }}
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700"
              >
                <option value="all">Status: All</option>
                <option value="qualified">Status: Qualified</option>
                <option value="review">Status: Domain Review</option>
                <option value="dropped">Status: Dropped / Excluded</option>
              </select>

              <input
                type="text"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Search email, name, company..."
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 placeholder:text-slate-400"
              />
            </div>

            <a
              href={`/api/campaigns/${id}/export`}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              <Download className="h-4 w-4" />
              Export CSV
            </a>
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-4 py-3">Email</th>
                  <th className="px-4 py-3">First Name</th>
                  <th className="px-4 py-3">Title</th>
                  <th className="px-4 py-3">Company</th>
                  <th className="px-4 py-3">Company Fit</th>
                  <th className="px-4 py-3">Title Fit</th>
                  <th className="px-4 py-3">Domain</th>
                  <th className="px-4 py-3">Qualified</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {leadsList.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                      No leads match the selected filters.
                    </td>
                  </tr>
                ) : (
                  leadsList.map((l) => (
                    <tr key={l.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3 font-mono text-xs text-slate-800">
                        {l.normalizedEmail || l.rawEmail || <span className="text-slate-400">(blank)</span>}
                      </td>
                      <td className="px-4 py-3 text-slate-800">
                        {l.cleanedFirstName || l.rawFirstName || "—"}
                      </td>
                      <td className="max-w-[200px] truncate px-4 py-3 text-slate-600">
                        {l.title || "—"}
                      </td>
                      <td className="px-4 py-3 text-slate-800">
                        {l.cleanedCompanyName || l.rawCompanyName || "—"}
                      </td>
                      <td className="px-4 py-3">
                        <StatusBadge status={l.companyFit} />
                      </td>
                      <td className="px-4 py-3">
                        <StatusBadge status={l.titleFit} />
                      </td>
                      <td className="px-4 py-3">
                        <StatusBadge status={l.domainCheckStatus} />
                      </td>
                      <td className="px-4 py-3">
                        {l.isQualified ? (
                          <StatusBadge status="passed" />
                        ) : (
                          <span className="text-xs text-slate-400">No</span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <div className="flex items-center justify-between text-sm text-slate-600">
            <div>
              {leadsTotal === 0
                ? "0 results"
                : `${(page - 1) * 50 + 1}–${Math.min(page * 50, leadsTotal)} of ${leadsTotal.toLocaleString()}`}
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page <= 1}
                className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm disabled:opacity-40"
              >
                Previous
              </button>
              <span className="px-2 tabular-nums">
                Page {page} of {totalPages}
              </span>
              <button
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                disabled={page >= totalPages}
                className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function KpiCard({
  label,
  value,
  highlight = false,
}: {
  label: string;
  value: number;
  highlight?: boolean;
}) {
  return (
    <div
      className={`rounded-xl border p-4 shadow-sm ${
        highlight
          ? "border-emerald-200 bg-emerald-50/70"
          : "border-slate-200 bg-white"
      }`}
    >
      <div className="text-xs font-medium text-slate-500">{label}</div>
      <div className="mt-1.5 text-2xl font-bold tabular-nums text-slate-900">
        {value.toLocaleString()}
      </div>
    </div>
  );
}

function BreakdownRow({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex items-center justify-between py-2.5">
      <span className="text-slate-600">{label}</span>
      <span className="font-medium tabular-nums text-slate-900">{value.toLocaleString()}</span>
    </div>
  );
}
