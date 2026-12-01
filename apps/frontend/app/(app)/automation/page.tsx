"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  api,
  apiForm,
  ApiError,
  type Account,
  type ActiveSourceCard,
  type AutomationOverview,
  type AutoTask,
  type Environment,
  type Execution,
  type TaskParam,
} from "@/lib/api";
import { LiveRunModal } from "@/components/LiveRunModal";
import { TaskDrawer, type DrawerTask } from "@/components/TaskDrawer";
import { formatDateBadge, getModuleColor } from "@/lib/ui-prefs";

const ESTATUS: Record<string, { label: string; cls: string }> = {
  QUEUED: { label: "Đang chờ", cls: "warn" },
  CLAIMED: { label: "Runner nhận", cls: "warn" },
  RUNNING: { label: "Đang chạy", cls: "ai" },
  PASSED: { label: "Đạt", cls: "ok" },
  FAILED: { label: "Lỗi", cls: "bad" },
  CANCELLED: { label: "Đã hủy", cls: "" },
};

const DV5S_TARGETS = ["MAINT", "SCM", "IOT"];

function fmtMmSs(ms?: number | null): string {
  if (!ms || ms <= 0) return "00:00";
  const totalSec = Math.max(1, Math.round(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function FileParam({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  const [err, setErr] = useState("");
  const ids = value.split(",").map((s) => s.trim()).filter(Boolean);
  async function upload(f: File) {
    setErr("");
    try {
      const form = new FormData();
      form.append("file", f);
      const r = await apiForm<{ id: string }>("/files", form);
      onChange([...ids, r.id].join(","));
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Không tải lên được tệp");
    }
  }
  return (
    <div>
      <div className="row" style={{ gap: 6 }}>
        <input
          type="file"
          aria-label={`Tải tệp cho ${label}`}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void upload(f);
            e.target.value = "";
          }}
        />
        {ids.length > 0 && <span className="badge ok">{ids.length} tệp</span>}
        {ids.length > 0 && (
          <button type="button" className="sm" onClick={() => onChange("")}>Xóa</button>
        )}
      </div>
      {err && <div className="err">{err}</div>}
    </div>
  );
}

function ParamInput({
  p,
  value,
  onChange,
}: {
  p: TaskParam;
  value: string;
  onChange: (v: string) => void;
}) {
  if (p.type === "file") return <FileParam value={value} onChange={onChange} label={p.label} />;
  if (p.type === "select" && (p.options || []).length > 0) {
    return (
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">-- Chọn {p.label} --</option>
        {(p.options || []).map((opt) => (
          <option key={opt} value={opt}>{opt}</option>
        ))}
      </select>
    );
  }
  if (p.type === "multiline" || p.type === "list") {
    return <textarea rows={2} value={value} onChange={(e) => onChange(e.target.value)} />;
  }
  return (
    <input
      type={p.type === "number" ? "number" : p.type === "date" ? "date" : "text"}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

type Schedule = {
  id: string;
  task_id: string;
  interval_minutes: number;
  run_count: number;
  enabled: boolean;
  target_module?: string | null;
  next_run_at: string;
  last_run_at: string | null;
  last_status: string;
  account_id?: string | null;
};

function AutomationContent() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const [overview, setOverview] = useState<AutomationOverview | null>(null);
  const [tasks, setTasks] = useState<AutoTask[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [envs, setEnvs] = useState<Environment[]>([]);
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadErr, setLoadErr] = useState("");

  const [tab, setTab] = useState<"runs" | "run" | "schedules">("runs");
  const [sourcePage, setSourcePage] = useState(0);
  const [sourceFilter, setSourceFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [runsQ, setRunsQ] = useState("");
  const [openMenuSource, setOpenMenuSource] = useState<string | null>(null);

  // Chi tiết lần chạy
  const [detailId, setDetailId] = useState<string | null>(null);
  const batchId = searchParams.get("batch") || "";
  const openParam = searchParams.get("open") || "";
  const [batchExecs, setBatchExecs] = useState<Execution[]>([]);
  const openedRef = useRef("");
  const [drawerTask, setDrawerTask] = useState<DrawerTask | null>(null);

  // Tab Chạy kịch bản (Run Suite / Test Case)
  const [selectedTaskIds, setSelectedTaskIds] = useState<string[]>([]);
  const [focusedTaskId, setFocusedTaskId] = useState("");
  const [runAccountId, setRunAccountId] = useState("");
  const [runTargetMod, setRunTargetMod] = useState("MAINT");
  const [runCount, setRunCount] = useState(1);
  const [paramValues, setParamValues] = useState<Record<string, Record<string, string>>>({});
  const [runMsg, setRunMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [running, setRunning] = useState(false);

  // Tab Lịch chạy
  const [schedTaskId, setSchedTaskId] = useState("");
  const [schedAccountId, setSchedAccountId] = useState("");
  const [schedTargetMod, setSchedTargetMod] = useState("");
  const [schedInterval, setSchedInterval] = useState(60);
  const [schedMsg, setSchedMsg] = useState("");

  const loadAll = useCallback(async () => {
    try {
      const [ov, ts, accs, es, sc] = await Promise.all([
        api<AutomationOverview>("/automation/overview"),
        api<AutoTask[]>("/automation/tasks"),
        api<Account[]>("/accounts"),
        api<Environment[]>("/environments"),
        api<Schedule[]>("/automation/schedules"),
      ]);
      setOverview(ov);
      setTasks(ts);
      setAccounts(accs);
      setEnvs(es);
      setSchedules(sc);
      setLoadErr("");

      const initParams: Record<string, Record<string, string>> = {};
      for (const t of ts) {
        initParams[t.id] = Object.fromEntries(t.params.map((p) => [p.key, p.value]));
      }
      setParamValues((prev) => ({ ...initParams, ...prev }));
    } catch (e) {
      setLoadErr(e instanceof Error ? e.message : "Không tải được dữ liệu kiểm thử tự động");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
    const t = setInterval(() => void loadAll(), 8000);
    return () => clearInterval(t);
  }, [loadAll]);

  useEffect(() => {
    const tParam = searchParams.get("tab");
    const taskParam = searchParams.get("task_id");
    if (tParam === "run" || tParam === "runs" || tParam === "schedules") {
      setTab(tParam);
    }
    if (taskParam) {
      setFocusedTaskId(taskParam);
      setSelectedTaskIds((prev) => (prev.includes(taskParam) ? prev : [taskParam]));
      setSchedTaskId(taskParam);
    }
  }, [searchParams]);

  const loadBatch = useCallback(async () => {
    if (!batchId) {
      setBatchExecs([]);
      return;
    }
    try {
      const rows = await api<Execution[]>(`/automation/executions?batch_id=${encodeURIComponent(batchId)}&limit=200`);
      const list = Array.isArray(rows) ? rows : [];
      list.sort((a, b) => (a.queued_at || "").localeCompare(b.queued_at || ""));
      setBatchExecs(list);
    } catch {
      /* giữ dữ liệu cũ */
    }
  }, [batchId]);

  useEffect(() => {
    void loadBatch();
    if (!batchId) return;
    const t = setInterval(() => void loadBatch(), 5000);
    return () => clearInterval(t);
  }, [loadBatch, batchId]);

  // Tự mở popup kết quả đúng 1 lần cho id trong ?open=
  useEffect(() => {
    if (openParam && openedRef.current !== openParam) {
      openedRef.current = openParam;
      setDetailId(openParam);
    }
  }, [openParam]);

  const stagingEnvIds = useMemo(
    () => new Set(envs.filter((e) => e.type === "STAGING" && e.is_active).map((e) => e.id)),
    [envs],
  );
  const stagingAccounts = useMemo(
    () => accounts.filter((a) => stagingEnvIds.has(a.environment_id)),
    [accounts, stagingEnvIds],
  );
  useEffect(() => {
    if (!runAccountId && stagingAccounts.length > 0) {
      setRunAccountId(stagingAccounts[0].id);
    }
    if (!schedAccountId && stagingAccounts.length > 0) {
      setSchedAccountId(stagingAccounts[0].id);
    }
  }, [stagingAccounts, runAccountId, schedAccountId]);

  const runnableTasks = useMemo(() => tasks.filter((t) => t.runnable), [tasks]);
  useEffect(() => {
    if (!focusedTaskId && runnableTasks.length > 0) {
      setFocusedTaskId(runnableTasks[0].id);
    }
    if (!schedTaskId && runnableTasks.length > 0) {
      setSchedTaskId(runnableTasks[0].id);
    }
  }, [runnableTasks, focusedTaskId, schedTaskId]);

  const sources = overview?.active_sources || [];
  const pageSize = 4;
  const totalSourcePages = Math.max(1, Math.ceil(sources.length / pageSize));
  const safeSourcePage = Math.min(sourcePage, totalSourcePages - 1);
  const visibleSources = sources.slice(safeSourcePage * pageSize, safeSourcePage * pageSize + pageSize);

  const filteredRuns = useMemo(() => {
    const kw = runsQ.trim().toLowerCase();
    const base = batchId ? batchExecs : overview?.recent_runs || [];
    return base.filter((ex) => {
      if (sourceFilter && (ex.module_code || "").toUpperCase() !== sourceFilter) return false;
      if (statusFilter && ex.status !== statusFilter) return false;
      if (kw) {
        const hay = `${ex.case_code || ""} ${ex.task_name || ""} ${ex.module_code || ""} ${ex.account_name || ""} ${ex.source?.title || ""}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });
  }, [overview, batchId, batchExecs, sourceFilter, statusFilter, runsQ]);

  const filteredRunnableTasks = useMemo(() => {
    if (!sourceFilter) return runnableTasks;
    return runnableTasks.filter(
      (t) => t.module_code.toUpperCase() === sourceFilter || (t.target_modules || []).includes(sourceFilter),
    );
  }, [runnableTasks, sourceFilter]);

  async function queueSelectedRuns() {
    const targets = selectedTaskIds.length > 0 ? selectedTaskIds : focusedTaskId ? [focusedTaskId] : [];
    if (targets.length === 0) return;
    setRunning(true);
    setRunMsg(null);
    let queuedTotal = 0;
    let firstExecId: string | null = null;
    try {
      for (const tid of targets) {
        const taskObj = tasks.find((x) => x.id === tid);
        const r = await api<{ executions: { id: string }[] }>(`/automation/tasks/${tid}/run`, {
          method: "POST",
          body: {
            account_id: runAccountId || null,
            params: paramValues[tid] || {},
            count: runCount,
            ...(taskObj?.module_code === "DV5S" ? { target_module: runTargetMod } : {}),
          },
        });
        queuedTotal += r.executions?.length || 1;
        if (!firstExecId && r.executions?.[0]?.id) firstExecId = r.executions[0].id;
      }
      setRunMsg({ ok: true, text: `Đã xếp hàng ${queuedTotal} lượt chạy trên Staging. Đang mở nhật ký thực thi thời gian thực.` });
      setTab("runs");
      if (firstExecId) setDetailId(firstExecId);
      await loadAll();
    } catch (e) {
      setRunMsg({ ok: false, text: e instanceof ApiError ? e.message : "Không xếp hàng chạy được" });
    } finally {
      setRunning(false);
    }
  }

  async function createNewSchedule() {
    if (!schedTaskId) return;
    setSchedMsg("");
    try {
      await api("/automation/schedules", {
        method: "POST",
        body: {
          task_id: schedTaskId,
          interval_minutes: schedInterval,
          account_id: schedAccountId || null,
          ...(schedTargetMod ? { target_module: schedTargetMod } : {}),
        },
      });
      await loadAll();
    } catch (e) {
      setSchedMsg(e instanceof ApiError ? e.message : "Không tạo được lịch chạy");
    }
  }

  const m = overview?.metrics;
  const focusedTask = tasks.find((t) => t.id === focusedTaskId) || runnableTasks[0] || null;
  const tasksMap = useMemo(() => Object.fromEntries(tasks.map((t) => [t.id, t])), [tasks]);

  return (
    <div>
      <div className="page-head">
        <div className="row" style={{ gap: 10, alignItems: "center" }}>
          <h2 style={{ margin: 0 }}>Thực thi &amp; Báo cáo Automation</h2>
          {sourceFilter && (
            <button type="button" className="sm" onClick={() => setSourceFilter("")}>
              Đang lọc Module: <b>{sourceFilter}</b> (bỏ lọc)
            </button>
          )}
        </div>
        <div className="row" style={{ gap: 8 }}>
          <button type="button" className="sm" style={{ whiteSpace: "nowrap" }} onClick={() => router.push("/test-cases")}>
            Kho Test Case
          </button>
          <button type="button" className="primary sm" style={{ whiteSpace: "nowrap" }} onClick={() => setTab("run")}>
            Chạy kịch bản mới
          </button>
        </div>
      </div>

      {loadErr && <div className="err" role="alert" style={{ marginBottom: 12 }}>{loadErr}</div>}

      {/* 1. Rich test result metrics & highlights */}
      <div className="tm-kpi-grid">
        <div className="tm-kpi-card" style={{ "--kpi-c": "#1d9bf0" } as React.CSSProperties}>
          <div className="muted" style={{ fontSize: 11.5, fontWeight: 700 }}>TỔNG LƯỢT CHẠY</div>
          <div className="tm-kpi-val">{m?.total_runs ?? 0}</div>
          <div className="muted" style={{ fontSize: 11.5 }}>
            {m?.active_runs ? `${m.active_runs} đang thực thi` : "Runner sẵn sàng"}
          </div>
        </div>
        <div className="tm-kpi-card" style={{ "--kpi-c": "#3bb55d" } as React.CSSProperties}>
          <div className="muted" style={{ fontSize: 11.5, fontWeight: 700 }}>TỶ LỆ ĐẠT</div>
          <div className="tm-kpi-val" style={{ color: "#16a34a" }}>{m?.pass_rate_pct ?? 0}%</div>
          <div className="bar-track" style={{ height: 6, marginTop: 4 }}>
            <div
              className="bar-fill"
              style={{
                width: `${m?.pass_rate_pct ?? 0}%`,
                background: (m?.pass_rate_pct ?? 0) >= 80 ? "#3bb55d" : "#f59e0b",
              }}
            />
          </div>
          <div className="muted" style={{ fontSize: 11, marginTop: 3 }}>
            {m?.passed_runs ?? 0} Đạt · {m?.failed_runs ?? 0} Lỗi
          </div>
        </div>
        <div className="tm-kpi-card" style={{ "--kpi-c": "#8b5cf6" } as React.CSSProperties}>
          <div className="muted" style={{ fontSize: 11.5, fontWeight: 700 }}>ĐỘ PHỦ SCRIPT AUTO</div>
          <div className="tm-kpi-val">{m?.auto_ready_cases ?? 0}/{m?.total_cases ?? 0}</div>
          <div className="muted" style={{ fontSize: 11.5 }}>
            {m?.coverage_pct ?? 0}% Test Case có Script chạy
          </div>
        </div>
        <div className="tm-kpi-card" style={{ "--kpi-c": "#f59e0b" } as React.CSSProperties}>
          <div className="muted" style={{ fontSize: 11.5, fontWeight: 700 }}>THỜI GIAN TB / RUN</div>
          <div className="tm-kpi-val">{fmtMmSs(m?.avg_duration_ms)}</div>
          <div className="muted" style={{ fontSize: 11.5 }}>Phút : Giây trung bình</div>
        </div>
        <div className="tm-kpi-card" style={{ "--kpi-c": (m?.online_runners ?? 0) > 0 ? "#16a34a" : "#ef4444" } as React.CSSProperties}>
          <div className="muted" style={{ fontSize: 11.5, fontWeight: 700 }}>TRÌNH DUYỆT TỰ ĐỘNG</div>
          <div className="tm-kpi-val" style={{ fontSize: 18 }}>
            {(m?.online_host_runners ?? 0) > 0
              ? "Chrome Windows hiển thị"
              : (m?.online_runners ?? 0) > 0
                ? "Chạy ngầm tự động"
                : "Chưa sẵn sàng"}
          </div>
          <div className="muted" style={{ fontSize: 11.5 }}>
            {(m?.online_host_runners ?? 0) > 0
              ? "Mở cửa sổ trình duyệt khi chạy"
              : (m?.online_runners ?? 0) > 0
                ? "Xem trực tiếp cửa sổ Chromium trong Kết quả"
                : "Kiểm tra dịch vụ runner-docker trong Docker Compose"}
          </div>
        </div>
      </div>

      {/* 2. Báo cáo theo Module */}
      <div className="tm-sources-head">
        <div className="tm-sources-title">BÁO CÁO THEO MODULE</div>
        <div className="tm-pager">
          <button
            type="button"
            disabled={safeSourcePage === 0}
            onClick={() => setSourcePage((p) => Math.max(0, p - 1))}
            aria-label="Trang Module trước"
          >
            Trước
          </button>
          <span>{safeSourcePage + 1}/{totalSourcePages}</span>
          <button
            type="button"
            disabled={safeSourcePage >= totalSourcePages - 1}
            onClick={() => setSourcePage((p) => Math.min(totalSourcePages - 1, p + 1))}
            aria-label="Trang Module tiếp"
          >
            Sau
          </button>
        </div>
      </div>

      {loading ? (
        <div className="card muted" style={{ textAlign: "center", padding: 24 }}>Đang tải báo cáo theo Module…</div>
      ) : visibleSources.length === 0 ? (
        <div className="card notice" style={{ marginBottom: 16 }}>
          Chưa có Module nào có Test Case / Script hoạt động. Hãy vào <a href="/test-cases">Kho Test Case</a> để tạo Test Case &amp; Script!
        </div>
      ) : (
        <div className="tm-sources-grid">
          {visibleSources.map((src: ActiveSourceCard) => {
            const padCount = Math.max(0, 20 - src.bars.length);
            const selected = sourceFilter === src.source_code;
            const durationDisplay = fmtMmSs(src.last_duration_ms || src.avg_duration_ms);
            const passPct = src.total_runs > 0 ? Math.round((src.passed_runs / src.total_runs) * 100) : 0;
            return (
              <div
                key={src.source_code}
                className={`tm-source-card${selected ? " selected" : ""}`}
                style={{ position: "relative" }}
              >
                <div className="tm-source-top">
                  <div className="tm-source-ident">
                    <span className={`tm-status-dot ${src.status}`} title={`Trạng thái gần nhất: ${src.status}`} />
                    <span
                      className="badge"
                      style={{ background: getModuleColor(src.source_code), color: "#fff", border: 0, fontWeight: 700 }}
                    >
                      {src.source_code}
                    </span>
                    <button
                      type="button"
                      className="tm-source-name"
                      onClick={() => setSourceFilter((cur) => (cur === src.source_code ? "" : src.source_code))}
                      title={`Bấm để lọc báo cáo theo module ${src.module_name}`}
                    >
                      {src.module_name || src.source_code}
                    </button>
                    <span className="badge" style={{ fontSize: 10.5 }}>{src.case_count} TC</span>
                  </div>
                  <div style={{ position: "relative" }}>
                    <button
                      type="button"
                      className="sm"
                      style={{ border: 0, background: "transparent", fontSize: 15, padding: "2px 6px" }}
                      onClick={() => setOpenMenuSource((cur) => (cur === src.source_code ? null : src.source_code))}
                      aria-label={`Menu module ${src.source_code}`}
                    >
                      Menu
                    </button>
                    {openMenuSource === src.source_code && (
                      <div
                        className="card"
                        style={{
                          position: "absolute",
                          right: 0,
                          top: "100%",
                          zIndex: 40,
                          minWidth: 190,
                          padding: 6,
                          boxShadow: "0 8px 24px rgba(15,23,42,0.18)",
                          display: "flex",
                          flexDirection: "column",
                          gap: 4,
                        }}
                      >
                        <button
                          type="button"
                          className="sm"
                          style={{ justifyContent: "flex-start" }}
                          onClick={() => {
                            setSourceFilter(src.source_code);
                            setTab("run");
                            setOpenMenuSource(null);
                          }}
                        >
                          Chạy kịch bản module này
                        </button>
                        <button
                          type="button"
                          className="sm"
                          style={{ justifyContent: "flex-start" }}
                          onClick={() => router.push("/test-cases")}
                        >
                          Mở Kho Test Case
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                {/* 20 lần chạy gần nhất theo Module */}
                <div className="tm-bars-wrap" title="20 lần chạy gần nhất: Xanh đạt, Đỏ lỗi">
                  {Array.from({ length: padCount }).map((_, idx) => (
                    <div key={`pad-${idx}`} className="tm-bar-col empty" />
                  ))}
                  {src.bars.map((bar) => {
                    const tip = `${bar.status} · ${fmtMmSs(bar.duration_ms)} · ${new Date(bar.at).toLocaleString("vi-VN")}`;
                    if (bar.failed > 0) {
                      return (
                        <div
                          key={bar.execution_id}
                          className="tm-bar-col"
                          title={tip}
                          onClick={() => setDetailId(bar.execution_id)}
                        >
                          <div className="tm-bar-fail" style={{ height: "16%" }} />
                          <div className="tm-bar-pass" style={{ height: "72%" }} />
                        </div>
                      );
                    }
                    if (bar.passed > 0) {
                      return (
                        <div
                          key={bar.execution_id}
                          className="tm-bar-col"
                          title={tip}
                          onClick={() => setDetailId(bar.execution_id)}
                        >
                          <div className="tm-bar-pass" style={{ height: "84%" }} />
                        </div>
                      );
                    }
                    return (
                      <div
                        key={bar.execution_id}
                        className="tm-bar-col"
                        title={tip}
                        onClick={() => setDetailId(bar.execution_id)}
                      >
                        <div className="tm-bar-run" style={{ height: "55%" }} />
                      </div>
                    );
                  })}
                </div>

                <div className="tm-source-foot">
                  <span>
                    ⚙ {src.total_runs.toLocaleString("vi-VN")} lượt chạy ·{" "}
                    <b style={{ color: "#16a34a" }}>{src.passed_runs}</b> Đạt /{" "}
                    <b style={{ color: "#dc2626" }}>{src.failed_runs}</b> Lỗi · {passPct}%
                  </span>
                  <span>🕒 {durationDisplay}</span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* 3. Tabs Test Runs / Run Suite / Schedules */}
      <div className="tabs" style={{ marginBottom: 12 }}>
        <button type="button" className={tab === "runs" ? "active" : ""} onClick={() => setTab("runs")}>
          Lịch sử Test Runs · {filteredRuns.length}
        </button>
        <button type="button" className={tab === "run" ? "active" : ""} onClick={() => setTab("run")}>
          Chạy kịch bản trên Staging · {filteredRunnableTasks.length}
        </button>
        <button type="button" className={tab === "schedules" ? "active" : ""} onClick={() => setTab("schedules")}>
          Lịch chạy định kỳ · {schedules.length}
        </button>
      </div>

      {tab === "runs" && (
        <div className="card">
          <div className="row" style={{ gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
            <input
              className="grow"
              value={runsQ}
              onChange={(e) => setRunsQ(e.target.value)}
              placeholder="Tìm theo mã TC-..., tên Test Case, nguồn Bug/Function, tài khoản..."
              style={{ minWidth: 220 }}
            />
            <select value={sourceFilter} onChange={(e) => setSourceFilter(e.target.value)} style={{ width: 170 }}>
              <option value="">Module: Tất cả</option>
              {sources.map((s) => (
                <option key={s.source_code} value={s.source_code}>
                  {s.source_code} — {s.module_name || s.source_code}
                </option>
              ))}
            </select>
            <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} style={{ width: 150 }}>
              <option value="">Trạng thái: Tất cả</option>
              <option value="PASSED">Đạt</option>
              <option value="FAILED">Lỗi</option>
              <option value="RUNNING">Đang chạy</option>
              <option value="QUEUED">Đang chờ</option>
            </select>
          </div>

          {batchId && (
            <div className="row" style={{ gap: 10, marginBottom: 10, flexWrap: "wrap", alignItems: "center" }}>
              <button
                type="button"
                className="sm"
                style={{ whiteSpace: "nowrap" }}
                title="Bỏ lọc theo lô chạy"
                onClick={() => router.replace("/automation?tab=runs")}
              >
                Lô chạy: <b>{batchExecs[0]?.task_name || "script"}</b> · {batchExecs.length} lần (bỏ lọc)
              </button>
              <span style={{ fontSize: 13 }}>
                {batchExecs.length} lần: <b style={{ color: "var(--ok)" }}>{batchExecs.filter((x) => x.status === "PASSED").length} đạt</b>,{" "}
                <b style={{ color: "var(--bad)" }}>{batchExecs.filter((x) => x.status === "FAILED").length} lỗi</b>
                {batchExecs.some((x) => x.status === "QUEUED" || x.status === "CLAIMED" || x.status === "RUNNING") ? " (còn lượt đang chạy)" : ""}
              </span>
            </div>
          )}

          {filteredRuns.length === 0 ? (
            <div className="empty" style={{ padding: 24 }}>
              Chưa có lượt chạy nào. Chuyển sang tab <b>Chạy kịch bản trên Staging</b> để chạy thử Test Case ngay.
            </div>
          ) : (
            <div style={{ overflowX: "auto" }}>
              <table>
                <thead>
                  <tr>
                    <th style={{ width: 110 }}>Trạng thái</th>
                    <th>Test Case &amp; Liên kết nguồn</th>
                    <th style={{ width: 115 }}>Module</th>
                    <th style={{ width: 145 }}>Tài khoản</th>
                    <th style={{ width: 85 }}>Thời lượng</th>
                    <th style={{ width: 130 }}>Thời điểm</th>
                    <th style={{ width: 115 }}>Chi tiết</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredRuns.map((ex: Execution) => {
                    const st = ESTATUS[ex.status] || { label: ex.status, cls: "" };
                    return (
                      <tr key={ex.id}>
                        <td><span className={`badge ${st.cls}`}>{st.label}</span></td>
                        <td>
                          <div className="row" style={{ gap: 6, alignItems: "center" }}>
                            {ex.is_login_run ? (
                              <>
                                <span className="badge ai">Đăng nhập</span>
                                {ex.login_target_url ? (
                                  <a
                                    href={ex.login_target_url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    style={{ fontWeight: 600 }}
                                  >
                                    {ex.task_name || "Đăng nhập tự động"}
                                  </a>
                                ) : (
                                  <a href="/environments" style={{ fontWeight: 600 }}>
                                    {ex.task_name || "Đăng nhập tự động"}
                                  </a>
                                )}
                              </>
                            ) : (
                              <>
                                {ex.case_code && (
                                  <span className="badge ai" style={{ fontFamily: "ui-monospace, monospace", fontSize: 11 }}>
                                    {ex.case_code}
                                  </span>
                                )}
                                <a
                                  href={`/test-cases?case_id=${encodeURIComponent(ex.task_id)}`}
                                  style={{ fontWeight: 600 }}
                                >
                                  {ex.task_name || ex.task_id}
                                </a>
                              </>
                            )}
                          </div>
                          {ex.is_login_run && ex.login_target_url && (
                            <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>
                              {ex.login_target_url}
                            </div>
                          )}
                          {ex.source?.title && (
                            <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>
                              {ex.source.kind === "bug" ? "🐞 Bug:" : "📋 Function:"}{" "}
                              {ex.source.external_id ? (
                                <button
                                  type="button"
                                  className="sm"
                                  style={{ border: 0, padding: 0, background: "transparent", color: "var(--brand)", fontSize: 11.5 }}
                                  onClick={() =>
                                    setDrawerTask({
                                      kind: ex.source?.kind === "bug" ? "bug" : "function",
                                      externalId: ex.source?.external_id || "",
                                      title: ex.source?.title || "",
                                      moduleCode: ex.module_code || "",
                                      url: ex.source?.url || "",
                                    })
                                  }
                                >
                                  {ex.source.title}
                                </button>
                              ) : (
                                ex.source.title
                              )}
                            </div>
                          )}
                          {ex.error && (
                            <div style={{ color: "#dc2626", fontSize: 11.5, marginTop: 2 }}>
                              {ex.error.slice(0, 120)}
                            </div>
                          )}
                        </td>
                        <td>
                          {ex.is_login_run || ex.module_code === "LOGIN" ? (
                            <span className="badge">Đăng nhập</span>
                          ) : ex.module_code ? (
                            <span
                              className="badge"
                              style={{ background: getModuleColor(ex.module_code), color: "#fff", border: 0 }}
                            >
                              {ex.module_code}
                            </span>
                          ) : null}
                        </td>
                        <td>{ex.account_name || "—"}</td>
                        <td>{fmtMmSs(ex.duration_ms)}</td>
                        <td className="muted" style={{ fontSize: 12 }}>{formatDateBadge(ex.queued_at)}</td>
                        <td>
                          <div className="row" style={{ gap: 4 }}>
                            <button type="button" className="sm" style={{ whiteSpace: "nowrap" }} onClick={() => setDetailId(ex.id)}>Kết quả</button>
                            {(ex.status === "QUEUED" || ex.status === "RUNNING") && (
                              <button
                                type="button"
                                className="sm danger"
                                style={{ whiteSpace: "nowrap" }}
                                onClick={() => void api(`/automation/executions/${ex.id}/cancel`, { method: "POST" }).then(loadAll)}
                              >
                                Hủy chạy
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === "run" && (
        <div className="card">
          {runMsg && (
            <div className={runMsg.ok ? "notice" : "err"} role={runMsg.ok ? "status" : "alert"} style={{ marginBottom: 12 }}>
              {runMsg.text}
            </div>
          )}
          <div className="tc-studio-grid">
            <div>
              <div className="row" style={{ justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                <strong>1. Chọn Test Case đã có Script · {filteredRunnableTasks.length}</strong>
                <button
                  type="button"
                  className="sm"
                  onClick={() =>
                    setSelectedTaskIds((prev) =>
                      prev.length === filteredRunnableTasks.length ? [] : filteredRunnableTasks.map((t) => t.id),
                    )
                  }
                >
                  {selectedTaskIds.length === filteredRunnableTasks.length && filteredRunnableTasks.length > 0 ? "Bỏ chọn tất cả" : "Chọn tất cả"}
                </button>
              </div>
              {filteredRunnableTasks.length === 0 ? (
                <div className="empty" style={{ padding: 20 }}>
                  Chưa có Test Case nào sẵn sàng chạy trong bộ lọc này. Vào <a href="/test-cases">Kho Test Case</a> để dùng AI sinh &amp; kích hoạt Script!
                </div>
              ) : (
                <div style={{ maxHeight: 380, overflowY: "auto", display: "flex", flexDirection: "column", gap: 6 }}>
                  {filteredRunnableTasks.map((t) => {
                    const checked = selectedTaskIds.includes(t.id);
                    const focused = focusedTask?.id === t.id;
                    return (
                      <div
                        key={t.id}
                        className="row"
                        style={{
                          gap: 8,
                          padding: "8px 10px",
                          border: `1.5px solid ${focused ? "var(--brand)" : "var(--line)"}`,
                          borderRadius: 8,
                          background: focused ? "rgba(37,99,235,0.06)" : "var(--panel-alt)",
                          cursor: "pointer",
                        }}
                        onClick={() => setFocusedTaskId(t.id)}
                      >
                        <button
                          type="button"
                          className={`choice-chip${checked ? " active" : ""}`}
                          style={{ padding: "3px 9px", fontSize: 11.5, whiteSpace: "nowrap" }}
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedTaskIds((prev) =>
                              checked ? prev.filter((x) => x !== t.id) : [...prev, t.id],
                            );
                          }}
                        >
                          {checked ? "Đã chọn" : "Chọn"}
                        </button>
                        <div className="grow" style={{ minWidth: 0 }}>
                          <div className="row" style={{ gap: 6, alignItems: "center" }}>
                            <strong style={{ fontSize: 11.5, fontFamily: "ui-monospace, monospace", color: "var(--brand)" }}>
                              {t.case_code || "TC"}
                            </strong>
                            <span className="badge">{t.module_code}</span>
                            <span className="badge ok">✓ Có Script</span>
                            {t.script_updated_at && (
                              <span className="muted" style={{ fontSize: 11 }}>
                                Cập nhật {formatDateBadge(t.script_updated_at)}
                              </span>
                            )}
                          </div>
                          <div style={{ fontWeight: 600, fontSize: 13, marginTop: 2 }}>{t.name}</div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div>
              <strong>2. Cấu hình tài khoản chạy &amp; Tham số kiểm thử</strong>
              <p className="muted" style={{ fontSize: 12, marginTop: 4 }}>
                Bạn có thể chọn bất kỳ tài khoản Staging nào muốn dùng để chạy thử — vai trò gợi ý trên Test Case chỉ mang tính tham khảo.
              </p>

              <label>Tài khoản Staging</label>
              <select value={runAccountId} onChange={(e) => setRunAccountId(e.target.value)}>
                {stagingAccounts.length === 0 && <option value="">Chưa có tài khoản Staging</option>}
                {stagingAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} · {a.username_ref}{a.role_label ? ` · ${a.role_label}` : ""}
                  </option>
                ))}
              </select>

              <div className="grid-2" style={{ gap: 8 }}>
                <div>
                  <label>Số lần lặp chạy</label>
                  <input type="number" min={1} max={50} value={runCount} onChange={(e) => setRunCount(Math.max(1, Math.min(50, Number(e.target.value) || 1)))} />
                </div>
                {focusedTask?.module_code === "DV5S" && (
                  <div>
                    <label>Module đích DV5S</label>
                    <select value={runTargetMod} onChange={(e) => setRunTargetMod(e.target.value)}>
                      {DV5S_TARGETS.map((mCode) => (
                        <option key={mCode} value={mCode}>{mCode}</option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              {focusedTask && (
                <div style={{ marginTop: 10, paddingTop: 10, borderTop: "1px solid var(--line)" }}>
                  <div className="row" style={{ justifyContent: "space-between", marginBottom: 6 }}>
                    <strong style={{ fontSize: 12.5 }}>Tham số của {focusedTask.case_code || focusedTask.name}</strong>
                    <a href={`/test-cases?case_id=${focusedTask.id}`} style={{ fontSize: 12 }}>Mở Studio sửa code</a>
                  </div>
                  {focusedTask.required_roles?.length > 0 && (
                    <div className="muted" style={{ fontSize: 11.5, marginBottom: 6 }}>
                      Gợi ý vai trò nên test: <b>{focusedTask.required_roles.join(", ")}</b>
                    </div>
                  )}
                  {focusedTask.params.length === 0 ? (
                    <div className="muted" style={{ fontSize: 12 }}>Script này không có tham số đầu vào.</div>
                  ) : (
                    focusedTask.params.map((p) => (
                      <div key={p.key} style={{ marginBottom: 6 }}>
                        <label style={{ fontSize: 12 }}>{p.label} · <code>{p.key}</code></label>
                        <ParamInput
                          p={p}
                          value={(paramValues[focusedTask.id] || {})[p.key] ?? p.value}
                          onChange={(val) =>
                            setParamValues((prev) => ({
                              ...prev,
                              [focusedTask.id]: { ...(prev[focusedTask.id] || {}), [p.key]: val },
                            }))
                          }
                        />
                      </div>
                    ))
                  )}
                </div>
              )}

              <div className="row" style={{ justifyContent: "flex-end", marginTop: 12 }}>
                <button
                  type="button"
                  className="primary"
                  disabled={running || stagingAccounts.length === 0 || (selectedTaskIds.length === 0 && !focusedTask)}
                  onClick={() => void queueSelectedRuns()}
                >
                  {running ? "Đang xếp hàng…" : `Thực thi ${selectedTaskIds.length || (focusedTask ? 1 : 0)} kịch bản · ${runCount} lượt`}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {tab === "schedules" && (
        <div className="card">
          <h3 style={{ marginTop: 0, fontSize: 14 }}>Tạo lịch chạy tự động định kỳ</h3>
          <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "end", marginBottom: 14 }}>
            <div className="grow" style={{ minWidth: 220 }}>
              <label style={{ marginTop: 0 }}>Test Case</label>
              <select value={schedTaskId} onChange={(e) => setSchedTaskId(e.target.value)}>
                {runnableTasks.map((t) => (
                  <option key={t.id} value={t.id}>[{t.case_code || t.module_code}] {t.name}</option>
                ))}
              </select>
            </div>
            <div style={{ width: 210 }}>
              <label style={{ marginTop: 0 }}>Tài khoản Staging</label>
              <select value={schedAccountId} onChange={(e) => setSchedAccountId(e.target.value)}>
                {stagingAccounts.map((a) => (
                  <option key={a.id} value={a.id}>{a.name} · {a.username_ref}</option>
                ))}
              </select>
            </div>
            <div style={{ width: 130 }}>
              <label style={{ marginTop: 0 }}>Chu kỳ tối thiểu 5 phút</label>
              <input type="number" min={5} value={schedInterval} onChange={(e) => setSchedInterval(Number(e.target.value) || 60)} />
            </div>
            <div style={{ width: 120 }}>
              <label style={{ marginTop: 0 }}>Module đích</label>
              <select value={schedTargetMod} onChange={(e) => setSchedTargetMod(e.target.value)}>
                <option value="">Mặc định</option>
                {DV5S_TARGETS.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
            <button type="button" className="primary" disabled={!schedTaskId} onClick={() => void createNewSchedule()}>
              Tạo lịch
            </button>
          </div>
          {schedMsg && <div className="err" style={{ marginBottom: 10 }}>{schedMsg}</div>}

          {schedules.length === 0 ? (
            <div className="empty" style={{ padding: 20 }}>Chưa có lịch chạy định kỳ nào.</div>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Test Case</th>
                  <th>Chu kỳ</th>
                  <th>Lần tới</th>
                  <th>Trạng thái gần nhất</th>
                  <th>Thao tác</th>
                </tr>
              </thead>
              <tbody>
                {schedules.map((s) => {
                  const t = tasksMap[s.task_id];
                  return (
                    <tr key={s.id}>
                      <td>
                        <b>{t?.case_code ? `[${t.case_code}] ` : ""}{t?.name || s.task_id}</b>
                        {s.target_module && <span className="badge" style={{ marginLeft: 6 }}>{s.target_module}</span>}
                      </td>
                      <td>Mỗi {s.interval_minutes} phút</td>
                      <td>{new Date(s.next_run_at).toLocaleString("vi-VN")}</td>
                      <td>
                        <span className={`badge ${s.enabled ? "ok" : "warn"}`}>{s.enabled ? "Đang bật" : "Đã tắt"}</span>
                        {s.last_status && <span className="muted" style={{ marginLeft: 6 }}>{s.last_status}</span>}
                      </td>
                      <td>
                        <div className="row" style={{ gap: 6 }}>
                          <button
                            type="button"
                            className="sm"
                            onClick={() => void api(`/automation/schedules/${s.id}`, { method: "PUT", body: { enabled: !s.enabled } }).then(loadAll)}
                          >
                            {s.enabled ? "Tắt" : "Bật"}
                          </button>
                          <button
                            type="button"
                            className="sm danger"
                            onClick={() => void api(`/automation/schedules/${s.id}`, { method: "DELETE" }).then(loadAll)}
                          >
                            Xóa
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* Modal nhật ký chạy thời gian thực */}
      <LiveRunModal
        executionId={detailId}
        siblings={batchId ? batchExecs : undefined}
        onSwitch={(id) => setDetailId(id)}
        onClose={() => setDetailId(null)}
        onOpenStudio={(tid, eid) => router.push(`/test-cases?case_id=${encodeURIComponent(tid)}&fix_exec=${encodeURIComponent(eid)}`)}
        onFinished={() => {
          void loadAll();
          void loadBatch();
        }}
      />

      {drawerTask && <TaskDrawer task={drawerTask} onClose={() => setDrawerTask(null)} />}
    </div>
  );
}

export default function AutomationPage() {
  return (
    <Suspense fallback={<div className="muted" style={{ padding: 24 }}>Đang tải báo cáo Automation…</div>}>
      <AutomationContent />
    </Suspense>
  );
}
