"use client";

export default function SettingsPage() {
  return (
    <div className="mx-auto max-w-3xl">
      <h1 className="mb-2 text-2xl font-semibold text-slate-900">Settings</h1>
      <p className="mb-6 text-sm text-slate-500">
        System architecture status and pipeline configuration.
      </p>

      <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex items-center justify-between border-b border-slate-100 pb-4">
          <div>
            <div className="text-sm font-medium text-slate-900">Vercel Serverless Step Runner</div>
            <div className="text-xs text-slate-500">
              Chunked CSV ingestion + bounded batch execution (/api/campaigns/[id]/step)
            </div>
          </div>
          <span className="rounded-full bg-emerald-50 px-3 py-1 text-xs font-medium text-emerald-700">
            Active
          </span>
        </div>

        <div className="grid grid-cols-2 gap-4 text-sm">
          <div>
            <div className="text-xs font-medium uppercase text-slate-400">CSV Import Chunks</div>
            <div className="mt-1 font-medium text-slate-800">500 rows / request</div>
          </div>
          <div>
            <div className="text-xs font-medium uppercase text-slate-400">LLM Scoring Batches</div>
            <div className="mt-1 font-medium text-slate-800">20 companies · 40 titles</div>
          </div>
          <div>
            <div className="text-xs font-medium uppercase text-slate-400">LLM Provider</div>
            <div className="mt-1 font-medium text-slate-800">OpenRouter (Free Models)</div>
          </div>
          <div>
            <div className="text-xs font-medium uppercase text-slate-400">Database</div>
            <div className="mt-1 font-medium text-slate-800">Supabase PostgreSQL (Drizzle ORM)</div>
          </div>
        </div>
      </div>
    </div>
  );
}
