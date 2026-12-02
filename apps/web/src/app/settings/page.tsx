"use client";

import { useEffect, useState } from "react";

export default function SettingsPage() {
  const workerUrl = process.env.NEXT_PUBLIC_WORKER_URL || "http://localhost:4000";
  const [health, setHealth] = useState<"checking" | "online" | "offline">("checking");

  useEffect(() => {
    fetch(`${workerUrl}/health`)
      .then((r) => (r.ok ? setHealth("online") : setHealth("offline")))
      .catch(() => setHealth("offline"));
  }, [workerUrl]);

  return (
    <div className="mx-auto max-w-3xl">
      <h1 className="mb-2 text-2xl font-semibold text-slate-900">Settings</h1>
      <p className="mb-6 text-sm text-slate-500">
        System architecture status and background worker configuration.
      </p>

      <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex items-center justify-between border-b border-slate-100 pb-4">
          <div>
            <div className="text-sm font-medium text-slate-900">Railway Ingestion &amp; Worker Service</div>
            <div className="text-xs text-slate-500">{workerUrl}</div>
          </div>
          <span
            className={`rounded-full px-3 py-1 text-xs font-medium ${
              health === "online"
                ? "bg-emerald-50 text-emerald-700"
                : health === "offline"
                ? "bg-rose-50 text-rose-700"
                : "bg-slate-100 text-slate-600"
            }`}
          >
            {health === "online" ? "Online" : health === "offline" ? "Unreachable" : "Checking..."}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-4 text-sm">
          <div>
            <div className="text-xs font-medium uppercase text-slate-400">CSV Stream Batch</div>
            <div className="mt-1 font-medium text-slate-800">500 rows / transaction</div>
          </div>
          <div>
            <div className="text-xs font-medium uppercase text-slate-400">LLM Scoring Batches</div>
            <div className="mt-1 font-medium text-slate-800">20 companies · 40 titles</div>
          </div>
          <div>
            <div className="text-xs font-medium uppercase text-slate-400">Upload Limits</div>
            <div className="mt-1 font-medium text-slate-800">CSV ≤ 100 MB · PDF ≤ 10 MB</div>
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
