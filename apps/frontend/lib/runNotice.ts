export type RunDone = {
  key: string;
  batch_id: string;
  task_id: string;
  task_name: string;
  total: number;
  passed: number;
  failed: number;
  finished_at: string;
  execution_id: string;
};

export function runResultsUrl(r: Pick<RunDone, "batch_id" | "execution_id">): string {
  const parts = ["tab=runs"];
  if (r.batch_id) parts.push(`batch=${encodeURIComponent(r.batch_id)}`);
  if (r.execution_id) parts.push(`open=${encodeURIComponent(r.execution_id)}`);
  return `/automation?${parts.join("&")}`;
}

export function runNoticeText(r: Pick<RunDone, "task_name" | "total" | "passed" | "failed">): string {
  if (r.total === 1) return `Đã chạy xong script “${r.task_name}”: ${r.failed > 0 ? "Lỗi" : "Đạt"}`;
  return `Đã chạy xong ${r.total} lần script “${r.task_name}” (${r.passed} đạt, ${r.failed} lỗi)`;
}

/** Lọc các lô chưa thông báo (dedupe theo key + finished_at). */
export function pickNewRuns(items: RunDone[], seen: Set<string>): RunDone[] {
  return items.filter((r) => !seen.has(`${r.key}@${r.finished_at}`));
}

export function maxFinishedAt(items: Pick<RunDone, "finished_at">[], prev: string): string {
  let best = prev;
  for (const r of items) {
    if (!best || new Date(r.finished_at).getTime() > new Date(best).getTime()) best = r.finished_at;
  }
  return best;
}
