import { describe, expect, it } from "vitest";
import { maxFinishedAt, pickNewRuns, runNoticeText, runResultsUrl } from "./runNotice";

describe("runNotice", () => {
  it("builds url", () => {
    expect(runResultsUrl({ batch_id: "b1", execution_id: "e1" })).toBe("/automation?tab=runs&batch=b1&open=e1");
    expect(runResultsUrl({ batch_id: "", execution_id: "e1" })).toBe("/automation?tab=runs&open=e1");
  });
  it("formats text", () => {
    expect(runNoticeText({ task_name: "A", total: 3, passed: 2, failed: 1 })).toBe("Đã chạy xong 3 lần script “A” (2 đạt, 1 lỗi)");
    expect(runNoticeText({ task_name: "A", total: 1, passed: 0, failed: 1 })).toBe("Đã chạy xong script “A”: Lỗi");
  });
  it("dedupes and tracks max", () => {
    const r = { key: "k", batch_id: "", task_id: "t", task_name: "A", total: 1, passed: 1, failed: 0, finished_at: "2026-01-02T00:00:00Z", execution_id: "e" };
    expect(pickNewRuns([r], new Set(["k@2026-01-02T00:00:00Z"]))).toHaveLength(0);
    expect(pickNewRuns([r], new Set())).toHaveLength(1);
    expect(maxFinishedAt([r], "2026-01-01T00:00:00Z")).toBe("2026-01-02T00:00:00Z");
  });
});
