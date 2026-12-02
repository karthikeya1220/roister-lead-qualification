export function StatusBadge({ status }: { status: string }) {
  const styles: Record<string, string> = {
    completed: "bg-emerald-50 text-emerald-700 border-emerald-200",
    fit: "bg-emerald-50 text-emerald-700 border-emerald-200",
    passed: "bg-emerald-50 text-emerald-700 border-emerald-200",
    match: "bg-emerald-50 text-emerald-700 border-emerald-200",
    processing: "bg-blue-50 text-blue-700 border-blue-200",
    importing: "bg-blue-50 text-blue-700 border-blue-200",
    queued: "bg-indigo-50 text-indigo-700 border-indigo-200",
    paused: "bg-amber-50 text-amber-700 border-amber-200",
    review: "bg-amber-50 text-amber-700 border-amber-200",
    no_fit: "bg-rose-50 text-rose-700 border-rose-200",
    mismatch: "bg-rose-50 text-rose-700 border-rose-200",
    failed: "bg-rose-50 text-rose-700 border-rose-200",
    error: "bg-rose-50 text-rose-700 border-rose-200",
  };

  const labels: Record<string, string> = {
    fit: "Fit",
    no_fit: "No Fit",
    completed: "Completed",
    processing: "Processing",
    importing: "Importing",
    queued: "Queued",
    paused: "Paused",
    failed: "Failed",
    review: "Review",
    mismatch: "Mismatch",
    match: "Match",
    error: "Error",
  };

  if (status === "skipped" || status === "pending") {
    return <span className="text-sm text-slate-400">—</span>;
  }

  const cls = styles[status] ?? "bg-slate-100 text-slate-700 border-slate-200";
  return (
    <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${cls}`}>
      {labels[status] ?? status}
    </span>
  );
}
