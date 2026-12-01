"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { CreatedDateFilter, MultiSelect } from "@/components/ListControls";
import { QcAnalyticsSuite } from "@/components/QcAnalyticsSuite";
import { PersonName, QC_TEAM_MEMBERS, TaskDrawer, type DrawerTask } from "@/components/TaskDrawer";
import { formatDateBadge, getModuleColor, getTeamRowVars } from "@/lib/ui-prefs";

type SubTab = "kanban" | "gantt" | "charts" | "personal";

export type DashTask = {
  uid: string;
  kind: "bug" | "function" | "release";
  external_id: string;
  title: string;
  module: string;
  project: string;
  status: number | null;
  status_label: string;
  closed: boolean;
  is_closed?: boolean;
  priority: number | null;
  priority_label: string;
  assignee: string;
  approver: string;
  role: "assignee" | "approver";
  is_assignee: boolean;
  is_approver: boolean;
  qc_members?: string[];
  plan_start_at: string;
  plan_end_at: string;
  created_at: string;
  updated_at: string;
  url: string;
  missing_fields: string[];
  lifecycle?: "completed" | "cancelled" | "active" | "pending";
  severity_tier?: "P1" | "P2" | "P3" | "P4" | "UNSET";
  qc_assigned_at?: string;
  dev_assigned_at?: string;
  completed_at?: string;
  has_valid_deadline?: boolean;
  is_overdue?: boolean;
  is_due_soon_24h?: boolean;
  is_on_time_completed?: boolean | null;
  qc_pickup_minutes?: number | null;
  e2e_intake_minutes?: number | null;
  pending_qc_intake?: boolean;
  pending_intake_aging_minutes?: number | null;
  sla_target_minutes?: number | null;
  sla_consumption_pct?: number | null;
  sla_status?: "met" | "breached" | "at_risk" | "in_sla" | "no_severity" | "no_sla_target" | "not_applicable";
  stage?: string;
  current_waiting_minutes?: number | null;
  accumulated_waiting_minutes?: Record<string, number>;
  blocked_duration_minutes?: number | null;
  qc_owners_history?: string[];
  has_workflow_history?: boolean;
  source_team?: string;
  source_function?: { id: string; title: string; url: string } | null;
};

const TYPE_OPTIONS = [
  { value: "bug", label: "Bug" },
  { value: "function", label: "Task Function" },
  { value: "release", label: "Release Function" },
];

type TodoItem = {
  id: string;
  text: string;
  dueDate: string;
  done: boolean;
  linkedTask?: { kind: string; title: string; url?: string } | null;
  createdAt: string;
};

type NoteItem = {
  id: string;
  title: string;
  content: string;
  linkedTask?: { kind: string; title: string; url?: string } | null;
  updatedAt: string;
};

function foldVi(s?: string | null): string {
  return String(s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[đĐ]/g, "d")
    .toLowerCase()
    .trim();
}

function vnDateStr(iso?: string | null): string {
  if (!iso) return "";
  const s = String(iso).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return s.slice(0, 10);
  return d.toLocaleDateString("sv-SE", { timeZone: "Asia/Ho_Chi_Minh" });
}

function todayVnStr(): string {
  return new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Ho_Chi_Minh" });
}

function statusBarColor(status: number | null): string {
  if (status === 1) return "#3b82f6";
  if (status === 2 || status === 3 || status === 6) return "#f59e0b";
  if (status === 4 || status === 10 || status === 11) return "#e11d48";
  if (status === 5) return "#10b981";
  return "#64748b";
}

function displayModuleCode(t: DashTask): string {
  const m = String(t.module || "").trim().toUpperCase();
  if (!m || m === "QC") return "";
  return m;
}

function toDrawer(t: DashTask): DrawerTask {
  return {
    kind: t.kind === "release" ? "build" : t.kind,
    externalId: t.external_id,
    title: t.title,
    moduleCode: displayModuleCode(t),
    project: t.project,
    team: t.project,
    sourceTeam: t.source_team,
    sourceFunction: t.source_function,
    statusCode: t.status,
    statusLabel: t.status_label,
    priority: t.priority,
    priorityLabel: t.priority_label,
    assignee: t.assignee,
    approver: t.approver,
    createdAt: t.created_at,
    updatedAt: t.updated_at,
    closed: t.is_closed ?? t.closed,
    url: t.url,
  };
}

function isTaskDoneOrClosed(t: DashTask): boolean {
  return Boolean(t.closed || t.is_closed || t.status === 5 || t.status === 4 || t.status === 10 || t.status === 11);
}

function DeadlinePill({
  task,
  overdue,
  dueToday,
}: {
  task: DashTask;
  overdue: boolean;
  dueToday: boolean;
}) {
  if (overdue) {
    return (
      <span className="bh-due-overdue" title={`Trễ hạn: ${formatDateBadge(task.plan_end_at)}`}>
        Trễ hạn {formatDateBadge(task.plan_end_at)}
      </span>
    );
  }
  if (dueToday) {
    return (
      <span className="bh-due-today" title={`Đến hạn hôm nay: ${formatDateBadge(task.plan_end_at)}`}>
        <span className="bh-flame-ico" aria-hidden="true">🔥</span>
        <span>Hạn hôm nay</span>
      </span>
    );
  }
  return (
    <span className="muted" style={{ fontSize: 11.5 }}>
      {task.plan_end_at ? `Hạn ${formatDateBadge(task.plan_end_at)}` : formatDateBadge(task.created_at)}
    </span>
  );
}

function pctStr(part: number, total: number): string {
  if (!total) return "0%";
  return `${Math.round((part / total) * 100)}%`;
}

export function DashboardView({ mode }: { mode: "personal" | "team" }) {
  const { user } = useAuth();
  const isTeam = mode === "team";
  const [subtab, setSubtab] = useState<SubTab>("kanban");
  const [tasks, setTasks] = useState<DashTask[]>([]);
  const [members, setMembers] = useState<{ name: string; code: string }[]>(() =>
    QC_TEAM_MEMBERS.map((m) => ({ name: m.name, code: m.code })),
  );
  const [selected, setSelected] = useState<DrawerTask | null>(null);

  const [q, setQ] = useState("");
  const [selectedMembers, setSelectedMembers] = useState<string[]>([]);
  const [dateRange, setDateRange] = useState("week");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [projectFilter, setProjectFilter] = useState("");
  const [selectedTypes, setSelectedTypes] = useState<string[]>([]);
  const [ganttWeekOffset, setGanttWeekOffset] = useState(0);
  const [kpiModal, setKpiModal] = useState<{ title: string; items: DashTask[] } | null>(null);
  const [loadErr, setLoadErr] = useState("");

  // Personal Todo & Notes (chỉ dùng ở mode="personal")
  const todoKey = `qc_personal_todos_v2_${user?.id || "me"}`;
  const notesKey = `qc_personal_notes_v2_${user?.id || "me"}`;
  const [todos, setTodos] = useState<TodoItem[]>([]);
  const [notes, setNotes] = useState<NoteItem[]>([]);
  const [todoText, setTodoText] = useState("");
  const [todoDue, setTodoDue] = useState("");
  const [todoLinked, setTodoLinked] = useState<{ kind: string; title: string; url?: string } | null>(null);
  const [noteTitle, setNoteTitle] = useState("");
  const [noteContent, setNoteContent] = useState("");
  const [noteLinked, setNoteLinked] = useState<{ kind: string; title: string; url?: string } | null>(null);
  const [pickerFor, setPickerFor] = useState<"todo" | "note" | null>(null);
  const [pickerQ, setPickerQ] = useState("");

  const loadData = useCallback(() => {
    const endpoint = isTeam ? "/sources/team-dashboard" : "/sources/dashboard";
    api<{ members?: { name: string; code: string }[]; items: DashTask[] }>(endpoint)
      .then((r) => {
        setLoadErr("");
        setTasks(r.items || []);
        if (r.members && r.members.length > 0) setMembers(r.members);
      })
      .catch((err) => setLoadErr(err instanceof Error ? err.message : "Không tải được dữ liệu Dashboard"));
  }, [isTeam]);

  useEffect(loadData, [loadData]);
  useEffect(() => {
    window.addEventListener("qc:synced", loadData);
    window.addEventListener("qc:bugs-updated", loadData);
    return () => {
      window.removeEventListener("qc:synced", loadData);
      window.removeEventListener("qc:bugs-updated", loadData);
    };
  }, [loadData]);

  useEffect(() => {
    if (isTeam || typeof window === "undefined") return;
    try {
      const tRaw = window.localStorage.getItem(todoKey);
      if (tRaw) setTodos(JSON.parse(tRaw));
      const nRaw = window.localStorage.getItem(notesKey);
      if (nRaw) setNotes(JSON.parse(nRaw));
    } catch { /* ignore */ }
  }, [isTeam, todoKey, notesKey]);

  function persistTodos(next: TodoItem[]) {
    setTodos(next);
    try { window.localStorage.setItem(todoKey, JSON.stringify(next)); } catch { /* ignore */ }
  }
  function persistNotes(next: NoteItem[]) {
    setNotes(next);
    try { window.localStorage.setItem(notesKey, JSON.stringify(next)); } catch { /* ignore */ }
  }

  const projects = useMemo(() => Array.from(new Set(tasks.map((t) => t.project).filter(Boolean))).sort(), [tasks]);
  const years = useMemo(() => {
    const s = new Set<string>();
    for (const t of tasks) {
      const d = vnDateStr(t.created_at);
      if (d.length >= 4 && /^\d{4}$/.test(d.slice(0, 4))) s.add(d.slice(0, 4));
    }
    return Array.from(s).sort((a, b) => b.localeCompare(a));
  }, [tasks]);

  const memberOptions = useMemo(
    () => members.map((m) => ({ value: m.name, label: m.name })),
    [members],
  );
  const today = todayVnStr();

  /** Kiểm tra vai trò Thực hiện / Duyệt (trên Team sẽ tính theo tập thành viên đang lọc hoặc toàn bộ Team QC). */
  const resolveRoleFlags = useCallback(
    (t: DashTask): { asg: boolean; app: boolean } => {
      if (!isTeam || selectedMembers.length === 0) {
        return { asg: t.is_assignee, app: t.is_approver };
      }
      const asgF = foldVi(t.assignee);
      const appF = foldVi(t.approver);
      const toks = selectedMembers.flatMap((name) => {
        const found = members.find((m) => m.name === name);
        return [foldVi(name), foldVi(found?.code)].filter((x) => x.length >= 3);
      });
      return {
        asg: Boolean(asgF && toks.some((tk) => asgF.includes(tk))),
        app: Boolean(appF && toks.some((tk) => appF.includes(tk))),
      };
    },
    [isTeam, selectedMembers, members],
  );

  // Tập lọc chung KHÔNG gồm thời gian (dùng cho Gantt tuần)
  const nonDateFiltered = useMemo(() => {
    const ql = q.trim().toLowerCase();
    return tasks.filter((t) => {
      if (isTeam && selectedMembers.length > 0) {
        const flags = resolveRoleFlags(t);
        if (!flags.asg && !flags.app) return false;
      }
      if (selectedTypes.length > 0 && !selectedTypes.includes(t.kind)) return false;
      if (projectFilter && t.project !== projectFilter) return false;
      if (ql && !`${t.title} ${t.module} ${t.project} ${t.assignee} ${t.approver}`.toLowerCase().includes(ql)) return false;
      return true;
    });
  }, [tasks, isTeam, selectedMembers, resolveRoleFlags, selectedTypes, projectFilter, q]);

  // Tập lọc theo bộ lọc Thời gian tạo (đồng bộ với 3 menu danh sách: tính theo created_at giờ VN)
  const filtered = useMemo(() => {
    const now = new Date();
    const dayOfWeek = (now.getDay() + 6) % 7;
    const weekStart = new Date(now);
    weekStart.setDate(now.getDate() - dayOfWeek);
    const weekStartStr = weekStart.toLocaleDateString("sv-SE", { timeZone: "Asia/Ho_Chi_Minh" });
    const monthPrefix = today.slice(0, 7);
    const d30 = new Date(now.getTime() - 30 * 86_400_000).toLocaleDateString("sv-SE", { timeZone: "Asia/Ho_Chi_Minh" });

    return nonDateFiltered.filter((t) => {
      const created = vnDateStr(t.created_at);
      if (dateFrom || dateTo) {
        if (!created) return false;
        const from = dateFrom || dateTo;
        const to = dateTo || dateFrom;
        return created >= from && created <= to;
      }
      if (!dateRange || dateRange === "custom") return true;
      if (!created) return true;
      if (dateRange === "today") return created === today;
      if (dateRange === "week") return created >= weekStartStr;
      if (dateRange === "month") return created.startsWith(monthPrefix);
      if (dateRange === "30d") return created >= d30;
      if (/^\d{4}$/.test(dateRange)) return created.startsWith(dateRange);
      return true;
    });
  }, [nonDateFiltered, dateRange, dateFrom, dateTo, today]);

  const isInTodayTimeline = useCallback(
    (t: DashTask) => {
      const ps = vnDateStr(t.plan_start_at);
      const pe = vnDateStr(t.plan_end_at);
      const cr = vnDateStr(t.created_at);
      if (ps && pe) return ps <= today && today <= pe;
      if (pe) return pe === today;
      if (ps) return ps === today;
      return cr === today;
    },
    [today],
  );

  const isOverdueTask = useCallback(
    (t: DashTask) => {
      if (isTaskDoneOrClosed(t)) return false;
      const pe = vnDateStr(t.plan_end_at);
      return Boolean(pe && pe < today);
    },
    [today],
  );

  const isDueTodayTask = useCallback(
    (t: DashTask) => {
      if (isTaskDoneOrClosed(t)) return false;
      const pe = vnDateStr(t.plan_end_at);
      return Boolean(pe && pe === today);
    },
    [today],
  );

  const kpi = useMemo(() => {
    const nowMs = Date.now();
    const todoToday = filtered.filter((t) => {
      if (isTaskDoneOrClosed(t)) return false;
      const overdue = isOverdueTask(t);
      const inToday = isInTodayTimeline(t);
      const rf = resolveRoleFlags(t);
      if (t.kind === "bug") return rf.asg || (rf.app && inToday) || overdue;
      if (t.kind === "function") return inToday || overdue;
      const hasPlanDate = Boolean(vnDateStr(t.plan_start_at) || vnDateStr(t.plan_end_at));
      return hasPlanDate && (inToday || overdue);
    });
    const overdue = filtered.filter(isOverdueTask);
    const dueToday = filtered.filter(isDueTodayTask);
    const incompleteBugs = filtered.filter((t) => t.kind === "bug" && t.missing_fields.length > 0);
    const recent24h = filtered.filter((t) => {
      const rf = resolveRoleFlags(t);
      if (t.kind !== "bug" || !rf.asg || isTaskDoneOrClosed(t)) return false;
      const ts = new Date(t.created_at).getTime();
      return !Number.isNaN(ts) && nowMs - ts <= 86_400_000;
    });
    return { todoToday, overdue, dueToday, incompleteBugs, recent24h, totalFiltered: filtered.length };
  }, [filtered, isOverdueTask, isDueTodayTask, isInTodayTimeline, resolveRoleFlags]);

  const kanbanCols = useMemo(() => {
    const todo = filtered
      .filter((t) => t.status === 0 || t.status === null)
      .sort((a, b) => {
        const pa = a.priority ?? 99;
        const pb = b.priority ?? 99;
        if (pa !== pb) return pa - pb;
        return String(b.created_at).localeCompare(String(a.created_at));
      });
    const doing = filtered.filter((t) => t.status === 1);
    const waiting = filtered.filter((t) => t.status === 2 || t.status === 3 || t.status === 4 || t.status === 6 || t.status === 10 || t.status === 11);
    const done = filtered.filter((t) => t.status === 5);
    return [
      { key: "todo", label: "TO DO · MỚI", color: "#64748b", items: todo },
      { key: "doing", label: "IN PROGRESS · ĐANG THỰC HIỆN", color: "#3b82f6", items: doing },
      { key: "waiting", label: "CHỜ DUYỆT", color: "#f59e0b", items: waiting },
      { key: "done", label: "HOÀN THÀNH", color: "#10b981", items: done },
    ];
  }, [filtered]);

  // Gantt Chart: CHỈ hiển thị theo tuần (Thứ 2 -> Chủ Nhật), KHÔNG áp dụng bộ lọc thời gian tạo!
  const ganttWeek = useMemo(() => {
    const DAY_MS = 86_400_000;
    const todayMs = Date.parse(`${today}T00:00:00Z`);
    const todayDow = (new Date(todayMs).getUTCDay() + 6) % 7; // 0 = Mon
    const weekStartMs = todayMs - todayDow * DAY_MS + ganttWeekOffset * 7 * DAY_MS;
    const weekEndMs = weekStartMs + 6 * DAY_MS;
    const days = Array.from({ length: 7 }, (_, i) => {
      const ms = weekStartMs + i * DAY_MS;
      const d = new Date(ms);
      const iso = d.toISOString().slice(0, 10);
      const wd = d.getUTCDay();
      const wdLabel = wd === 0 ? "CN" : `T${wd + 1}`;
      return {
        ms,
        iso,
        ddmm: `${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")}`,
        wdLabel,
        isToday: iso === today,
        isWeekend: wd === 0 || wd === 6,
      };
    });
    const wsIso = days[0].iso;
    const weIso = days[6].iso;

    const inWeek = nonDateFiltered.filter((t) => {
      const ps = vnDateStr(t.plan_start_at);
      const pe = vnDateStr(t.plan_end_at);
      const cr = vnDateStr(t.created_at);
      const start = ps || pe || cr;
      const end = pe || ps || cr;
      if (!start && !end) return false;
      // Giữ task giao với tuần đang xem, hoặc task chưa đóng bị trễ hạn khi đang xem tuần hiện tại
      if (ganttWeekOffset === 0 && !t.closed && pe && pe < wsIso) return true;
      return start <= weIso && end >= wsIso;
    });

    const bugApprove = inWeek.filter((t) => {
      const rf = resolveRoleFlags(t);
      return t.kind === "bug" && rf.app && !rf.asg;
    });
    const bugAssign = inWeek.filter((t) => {
      const rf = resolveRoleFlags(t);
      return t.kind === "bug" && rf.asg;
    });
    const fnQc = inWeek.filter((t) => t.kind === "function");
    const relFn = inWeek.filter((t) => t.kind === "release");

    const groups = [
      { key: "bug_app", title: `Bug — ${isTeam ? "Team QC duyệt" : "Tôi duyệt"} (${bugApprove.length})`, items: bugApprove },
      { key: "bug_asg", title: `Bug — ${isTeam ? "Team QC thực hiện" : "Tôi thực hiện"} (${bugAssign.length})`, items: bugAssign },
      { key: "fn_qc", title: `Task Function (QC) (${fnQc.length})`, items: fnQc },
      { key: "rel_fn", title: `Release Function (${relFn.length})`, items: relFn },
    ];

    return { days, weekStartMs, weekEndMs, groups, label: `${days[0].ddmm} – ${days[6].ddmm}` };
  }, [today, ganttWeekOffset, nonDateFiltered, resolveRoleFlags, isTeam]);

  function addTodo() {
    if (!todoText.trim()) return;
    persistTodos([
      {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        text: todoText.trim(),
        dueDate: todoDue,
        done: false,
        linkedTask: todoLinked,
        createdAt: new Date().toISOString(),
      },
      ...todos,
    ]);
    setTodoText("");
    setTodoDue("");
    setTodoLinked(null);
  }

  function addNote() {
    if (!noteTitle.trim() && !noteContent.trim()) return;
    persistNotes([
      {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        title: noteTitle.trim() || "Ghi chú không tiêu đề",
        content: noteContent.trim(),
        linkedTask: noteLinked,
        updatedAt: new Date().toISOString(),
      },
      ...notes,
    ]);
    setNoteTitle("");
    setNoteContent("");
    setNoteLinked(null);
  }

  const pickerMatches = useMemo(() => {
    const ql = pickerQ.trim().toLowerCase();
    return tasks.filter((t) => !ql || `${t.title} ${t.module} ${t.project}`.toLowerCase().includes(ql)).slice(0, 25);
  }, [tasks, pickerQ]);

  const roleBadgeLabel = (t: DashTask): string => {
    const rf = resolveRoleFlags(t);
    if (rf.asg && rf.app) return "Thực hiện & Duyệt";
    return rf.asg ? "Thực hiện" : "Duyệt";
  };

  return (
    <div>
      <div className="page-head">
        <div>
          <h2>{isTeam ? "Dashboard Team QC" : "Dashboard Cá Nhân"}</h2>
          {isTeam ? (
            <div className="muted">
              Tổng hợp toàn bộ {members.length} thành viên QC:{" "}
              {members.map((m, idx) => (
                <span key={m.code || m.name}>
                  {idx > 0 ? " · " : ""}
                  <PersonName name={m.name} highlightQcTeam />
                </span>
              ))}
            </div>
          ) : (
            <div className="muted">
              <strong>{user?.display_name}</strong>
              {user?.employee_code ? ` · Mã NV: ${user.employee_code}` : (
                <> · <Link href="/settings">Cập nhật Tên & Mã NV trong Cài đặt</Link></>
              )}
            </div>
          )}
        </div>
        <div className="seg-tabs" role="tablist">
          <button className={`seg-tab${subtab === "kanban" ? " active" : ""}`} onClick={() => setSubtab("kanban")}>Kanban Board</button>
          <button className={`seg-tab${subtab === "gantt" ? " active" : ""}`} onClick={() => setSubtab("gantt")}>Gantt Chart</button>
          <button className={`seg-tab${subtab === "charts" ? " active" : ""}`} onClick={() => setSubtab("charts")}>Biểu Đồ & Phân Tích</button>
          {!isTeam && (
            <button className={`seg-tab${subtab === "personal" ? " active" : ""}`} onClick={() => setSubtab("personal")}>To-do & Note cá nhân</button>
          )}
        </div>
      </div>

      {loadErr && <div className="err" role="alert" style={{ marginBottom: 10 }}>{loadErr} <button className="sm" onClick={loadData}>Thử lại</button></div>}
      <div className="card" style={{ padding: "10px 14px" }}>
        <div className="row" style={{ alignItems: "flex-start" }}>
          <input
            className="grow"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={isTeam ? "Lọc task theo tên, mã module, thành viên..." : "Lọc task theo tên, mã module, khách hàng..."}
          />
          {isTeam && (
            <div style={{ width: 200 }}>
              <MultiSelect
                options={memberOptions}
                value={selectedMembers}
                onChange={setSelectedMembers}
                placeholder="Tất cả thành viên QC"
              />
            </div>
          )}
          <div style={{ width: 205 }}>
            <CreatedDateFilter
              dateRange={dateRange}
              onDateRange={setDateRange}
              dateFrom={dateFrom}
              onDateFrom={setDateFrom}
              dateTo={dateTo}
              onDateTo={setDateTo}
              years={years}
            />
          </div>
          <select style={{ width: 170 }} value={projectFilter} onChange={(e) => setProjectFilter(e.target.value)} title="Lọc theo dự án / team">
            <option value="">Tất cả dự án</option>
            {projects.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
          <div style={{ width: 185 }}>
            <MultiSelect
              options={TYPE_OPTIONS}
              value={selectedTypes}
              onChange={setSelectedTypes}
              placeholder="Tất cả loại"
            />
          </div>
        </div>
      </div>

      {/* 5 thẻ KPI — chỉ hiển thị ở 2 tab đầu (Kanban & Gantt), ẩn khỏi tab Biểu Đồ & Phân Tích */}
      {(subtab === "kanban" || subtab === "gantt") && (
      <div className="kpi-grid-5">
        <div
          className="kpi-accent"
          style={{ "--kpi-c": "#1e3a5f", cursor: "pointer" } as CSSProperties}
          onClick={() => setKpiModal({ title: `Tổng task cần làm hôm nay (${kpi.todoToday.length})`, items: kpi.todoToday })}
        >
          <div className="kpi-label">Tổng task cần làm</div>
          <div className="kpi-val">{kpi.todoToday.length}</div>
          <div className="kpi-sub">Trong hôm nay (Tổng lọc: {kpi.totalFiltered})</div>
        </div>
        <div
          className="kpi-accent"
          style={{ "--kpi-c": "#ef4444", cursor: "pointer" } as CSSProperties}
          onClick={() => setKpiModal({ title: `Task trễ hạn (${kpi.overdue.length})`, items: kpi.overdue })}
        >
          <div className="kpi-label">Trễ hạn</div>
          <div className="kpi-val">{kpi.overdue.length}</div>
          <div className="kpi-sub">Cần xử lý gấp</div>
        </div>
        <div
          className="kpi-accent"
          style={{ "--kpi-c": "#f59e0b", cursor: "pointer" } as CSSProperties}
          onClick={() => setKpiModal({ title: `Hết hạn hôm nay (${kpi.dueToday.length})`, items: kpi.dueToday })}
        >
          <div className="kpi-label">Hết hạn hôm nay</div>
          <div className="kpi-val">{kpi.dueToday.length}</div>
          <div className="kpi-sub">Trước 16:30</div>
        </div>
        <div
          className="kpi-accent"
          style={{ "--kpi-c": "#8b5cf6", cursor: "pointer" } as CSSProperties}
          onClick={() => setKpiModal({ title: `Bug chưa đủ thông tin (${kpi.incompleteBugs.length})`, items: kpi.incompleteBugs })}
        >
          <div className="kpi-label">Bug chưa đủ thông tin</div>
          <div className="kpi-val">{kpi.incompleteBugs.length}</div>
          <div className="kpi-sub">Cần bổ sung trường</div>
        </div>
        <div
          className="kpi-accent"
          style={{ "--kpi-c": "#06b6d4", cursor: "pointer" } as CSSProperties}
          onClick={() => setKpiModal({ title: `Gán mới trong 24h (${kpi.recent24h.length})`, items: kpi.recent24h })}
        >
          <div className="kpi-label">Gán mới trong 24h</div>
          <div className="kpi-val">{kpi.recent24h.length}</div>
          <div className="kpi-sub">Chưa xử lý</div>
        </div>
      </div>
      )}

      {/* Subtab 1: Kanban Board */}
      {subtab === "kanban" && (
        <div className="kanban-grid">
          {kanbanCols.map((col) => (
            <div key={col.key} className="kanban-col" style={{ "--col-c": col.color } as CSSProperties}>
              <div className="kanban-head">
                <span>{col.label}</span>
                <span className="badge">{col.items.length}</span>
              </div>
              <div className="kanban-list">
                {col.items.map((t) => {
                  const tint = getTeamRowVars(t.project);
                  const mod = displayModuleCode(t);
                  const modColor = mod ? getModuleColor(mod) : "#64748b";
                  const overdue = isOverdueTask(t);
                  const dueToday = isDueTodayTask(t);
                  return (
                    <div
                      key={t.uid}
                      className={`kanban-card${dueToday ? " due-today" : ""}`}
                      style={{ "--row-border": tint.border } as CSSProperties}
                      onClick={() => setSelected(toDrawer(t))}
                    >
                      <div className="row" style={{ gap: 4 }}>
                        <span className={`badge ${t.kind === "bug" ? "bad" : t.kind === "release" ? "ai" : "ok"}`}>
                          {t.kind === "release" ? "RELEASE" : t.kind.toUpperCase()}
                        </span>
                        <span className="badge">{roleBadgeLabel(t)}</span>
                        {mod && (
                          <span className="badge" style={{ color: modColor, borderColor: `${modColor}55`, background: `${modColor}14` }}>
                            {mod}
                          </span>
                        )}
                      </div>
                      <div className="kanban-title" title={t.title}>{t.title}</div>
                      {isTeam && t.qc_members && t.qc_members.length > 0 && (
                        <div style={{ fontSize: 11, marginBottom: 4 }}>
                          <PersonName name={t.qc_members.join(", ")} highlightQcTeam />
                        </div>
                      )}
                      {t.missing_fields.length > 0 && (
                        <div style={{ fontSize: 11, color: "var(--bad)", marginBottom: 4 }}>
                          Thiếu: {t.missing_fields.join(", ")}
                        </div>
                      )}
                      <div className="kanban-foot" style={{ justifyContent: "flex-end" }}>
                        <DeadlinePill task={t} overdue={overdue} dueToday={dueToday} />
                      </div>
                    </div>
                  );
                })}
                {col.items.length === 0 && <div className="muted" style={{ textAlign: "center", padding: 16 }}>Trống</div>}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Subtab 2: Gantt Chart — CHỈ hiển thị theo tuần (7 ngày), KHÔNG áp dụng bộ lọc thời gian tạo */}
      {subtab === "gantt" && (() => {
        const COL_W = 92;
        const DAY_MS = 86_400_000;
        const { days, weekStartMs, groups, label } = ganttWeek;
        const gridW = days.length * COL_W;
        const todayIdx = days.findIndex((d) => d.isToday);
        const parseDay = (s: string): number | null => {
          const d = vnDateStr(s);
          if (!d) return null;
          const ts = Date.parse(`${d}T00:00:00Z`);
          return Number.isNaN(ts) ? null : ts;
        };

        return (
          <div className="card" style={{ padding: "14px 16px" }}>
            <div className="row" style={{ justifyContent: "space-between", marginBottom: 10, flexWrap: "wrap", gap: 8 }}>
              <div className="row" style={{ gap: 8 }}>
                <div className="card-title" style={{ margin: 0 }}>Gantt Chart Theo Tuần ({label})</div>
                <button type="button" className="sm" onClick={() => setGanttWeekOffset((w) => w - 1)}>‹ Tuần trước</button>
                {ganttWeekOffset !== 0 && (
                  <button type="button" className="sm" onClick={() => setGanttWeekOffset(0)}>Tuần này</button>
                )}
                <button type="button" className="sm" onClick={() => setGanttWeekOffset((w) => w + 1)}>Tuần sau ›</button>
              </div>
              <div className="row" style={{ fontSize: 11.5, gap: 10 }}>
                <span className="row" style={{ gap: 4 }}><span className="legend-dot" style={{ background: "#64748b" }} /> Mới</span>
                <span className="row" style={{ gap: 4 }}><span className="legend-dot" style={{ background: "#3b82f6" }} /> Đang thực hiện</span>
                <span className="row" style={{ gap: 4 }}><span className="legend-dot" style={{ background: "#f59e0b" }} /> Chờ duyệt</span>
                <span className="row" style={{ gap: 4 }}><span className="legend-dot" style={{ background: "#e11d48" }} /> Từ chối</span>
                <span className="row" style={{ gap: 4 }}><span className="legend-dot" style={{ background: "#10b981" }} /> Hoàn thành</span>
              </div>
            </div>

            <div className="gantt-scroll">
              <div style={{ minWidth: 320 + gridW }}>
                <div className="gantt-header-row">
                  <div className="gantt-left-col gantt-sticky-head">Công việc</div>
                  <div className="gantt-timeline-head" style={{ width: gridW }}>
                    {days.map((d) => (
                      <div key={d.iso} className={`gantt-day-cell${d.isToday ? " is-today" : ""}${d.isWeekend ? " is-weekend" : ""}`} style={{ width: COL_W }}>
                        <div style={{ fontSize: 10, opacity: 0.75 }}>{d.wdLabel}</div>
                        <div style={{ fontSize: 11.5, fontWeight: d.isToday ? 700 : 600 }}>{d.ddmm}</div>
                      </div>
                    ))}
                  </div>
                </div>

                {groups.map((grp) => (
                  <div key={grp.key}>
                    <div className="gantt-group-bar">
                      <div className="gantt-left-col" style={{ fontWeight: 700, fontSize: 12.5 }}>{grp.title}</div>
                      <div style={{ width: gridW }} />
                    </div>
                    {grp.items.length === 0 ? (
                      <div className="muted" style={{ padding: "8px 12px", fontSize: 12.5 }}>Không có task nào trong tuần này.</div>
                    ) : (
                      grp.items.slice(0, 35).map((t) => {
                        const mod = displayModuleCode(t);
                        const isCompleted = t.status === 5 || Boolean(t.closed || t.is_closed);
                        const barColor = isCompleted ? "#10b981" : statusBarColor(t.status);
                        const dueToday = !isCompleted && isDueTodayTask(t);
                        const overdue = !isCompleted && isOverdueTask(t);
                        const rawStart = parseDay(t.plan_start_at) ?? parseDay(t.plan_end_at) ?? parseDay(t.created_at) ?? weekStartMs;
                        const rawEnd = parseDay(t.plan_end_at) ?? rawStart;
                        const sMs = Math.min(rawStart, rawEnd);
                        const eMs = Math.max(rawStart, rawEnd);
                        const startIdx = Math.max(0, Math.min(6, Math.floor((sMs - weekStartMs) / DAY_MS)));
                        const endIdx = Math.max(startIdx, Math.min(6, Math.floor((eMs - weekStartMs) / DAY_MS)));
                        const leftPx = startIdx * COL_W + 4;
                        const widthPx = Math.max(COL_W - 8, (endIdx - startIdx + 1) * COL_W - 8);
                        const barText = isCompleted
                          ? (t.status === 5 ? (t.status_label || "Hoàn thành") : t.status_label || "Hoàn thành")
                          : dueToday
                            ? `${t.status_label}`
                            : t.status_label;
                        return (
                          <div key={t.uid} className="gantt-task-row" onClick={() => setSelected(toDrawer(t))}>
                            <div className="gantt-left-col gantt-task-label">
                              {mod && (
                                <span
                                  className="badge"
                                  style={{
                                    background: `${getModuleColor(mod)}18`,
                                    color: getModuleColor(mod),
                                    borderColor: `${getModuleColor(mod)}55`,
                                    fontSize: 10.5,
                                    flexShrink: 0,
                                  }}
                                >
                                  {mod}
                                </span>
                              )}
                              <span className="gantt-task-name">
                                {overdue ? "Quá hạn · " : dueToday ? "Hôm nay · " : ""}{t.title}
                              </span>
                            </div>
                            <div className="gantt-track" style={{ width: gridW }}>
                              {days.map((d, idx) => (
                                <div key={d.iso} className={`gantt-grid-cell${d.isWeekend ? " is-weekend" : ""}${d.isToday ? " is-today-col" : ""}`} style={{ left: idx * COL_W, width: COL_W }} />
                              ))}
                              {todayIdx >= 0 && <div className="gantt-today-line" style={{ left: todayIdx * COL_W + COL_W / 2 }} />}
                              <div
                                className={`gantt-bar-item${dueToday ? " gantt-bar-due-today" : ""}${overdue ? " gantt-bar-overdue" : ""}`}
                                style={{ left: leftPx, width: widthPx, background: barColor }}
                                title={`${t.title} · Trạng thái: ${barText}${overdue ? " (Quá hạn)" : ""}`}
                              >
                                <span className="gantt-bar-text">{barText}</span>
                              </div>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        );
      })()}

      {/* Subtab 3: Biểu Đồ & Phân Tích — Bộ 21 biểu đồ QC theo 4 nhóm (click KPI/biểu đồ để drill-down danh sách task) */}
      {subtab === "charts" && (
        <QcAnalyticsSuite
          tasks={filtered}
          allTasks={nonDateFiltered}
          isTeam={isTeam}
          members={members}
          currentUserName={user?.display_name || "Cá nhân"}
          onDrillDown={(title, items) => setKpiModal({ title, items: items as DashTask[] })}
        />
      )}

      {/* Subtab 4: To-do & Note cá nhân (chỉ có ở Dashboard Cá Nhân) */}
      {!isTeam && subtab === "personal" && (
        <div className="grid-2">
          <div className="card">
            <div className="row" style={{ justifyContent: "space-between", marginBottom: 8 }}>
              <div className="card-title" style={{ margin: 0 }}>To-do List Cá Nhân</div>
              <span className="badge">{todos.filter((t) => !t.done).length} cần làm / {todos.length}</span>
            </div>
            <input
              value={todoText}
              onChange={(e) => setTodoText(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") addTodo(); }}
              placeholder="Nhập việc cần làm..."
              style={{ marginBottom: 8 }}
            />
            <div className="row" style={{ marginBottom: 8 }}>
              <input type="date" style={{ width: 155 }} value={todoDue} onChange={(e) => setTodoDue(e.target.value)} />
              <button type="button" className="sm" onClick={() => { setPickerFor("todo"); setPickerQ(""); }}>
                + Gán Task (Bug / Function / Build)
              </button>
              <button type="button" className="primary sm" onClick={addTodo}>Thêm To-do</button>
            </div>
            {todoLinked && (
              <div className="row" style={{ marginBottom: 8 }}>
                <span className="badge ok">Gắn: [{todoLinked.kind.toUpperCase()}] {todoLinked.title.slice(0, 48)}</span>
                <button className="sm" onClick={() => setTodoLinked(null)}>Bỏ</button>
              </div>
            )}
            <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 8 }}>
              {todos.map((t) => (
                <div key={t.id} className="row" style={{ padding: "7px 9px", border: "1px solid var(--line)", borderRadius: 7 }}>
                  <input
                    type="checkbox"
                    style={{ width: "auto" }}
                    checked={t.done}
                    onChange={() => persistTodos(todos.map((x) => (x.id === t.id ? { ...x, done: !x.done } : x)))}
                  />
                  <div className="grow" style={{ textDecoration: t.done ? "line-through" : undefined, opacity: t.done ? 0.6 : 1 }}>
                    <div style={{ fontWeight: 500 }}>{t.text}</div>
                    <div className="row" style={{ gap: 6, marginTop: 3 }}>
                      {t.dueDate && <span className="badge warn">Hạn: {t.dueDate}</span>}
                      {t.linkedTask && (
                        <span className="badge ok">[{t.linkedTask.kind.toUpperCase()}] {t.linkedTask.title.slice(0, 40)}</span>
                      )}
                      <span className="badge date">{formatDateBadge(t.createdAt)}</span>
                    </div>
                  </div>
                  <button className="sm danger" onClick={() => persistTodos(todos.filter((x) => x.id !== t.id))}>Xóa</button>
                </div>
              ))}
              {todos.length === 0 && <div className="muted">Chưa có to-do nào.</div>}
            </div>
          </div>

          <div className="card">
            <div className="row" style={{ justifyContent: "space-between", marginBottom: 8 }}>
              <div className="card-title" style={{ margin: 0 }}>Note / Ghi Chú Cá Nhân</div>
              <span className="badge">{notes.length} ghi chú</span>
            </div>
            <input
              value={noteTitle}
              onChange={(e) => setNoteTitle(e.target.value)}
              placeholder="Tiêu đề ghi chú..."
              style={{ marginBottom: 8 }}
            />
            <textarea
              rows={4}
              value={noteContent}
              onChange={(e) => setNoteContent(e.target.value)}
              placeholder="Nội dung ghi chú, checklist, kịch bản test..."
              style={{ marginBottom: 8 }}
            />
            <div className="row" style={{ marginBottom: 8 }}>
              <button type="button" className="sm" onClick={() => { setPickerFor("note"); setPickerQ(""); }}>
                + Gán Task
              </button>
              <button type="button" className="primary sm" onClick={addNote}>Lưu Note</button>
            </div>
            {noteLinked && (
              <div className="row" style={{ marginBottom: 8 }}>
                <span className="badge ok">Gắn: [{noteLinked.kind.toUpperCase()}] {noteLinked.title.slice(0, 48)}</span>
                <button className="sm" onClick={() => setNoteLinked(null)}>Bỏ</button>
              </div>
            )}
            <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 8 }}>
              {notes.map((n) => (
                <div key={n.id} style={{ padding: "8px 10px", border: "1px solid var(--line)", borderRadius: 7, background: "var(--panel-alt)" }}>
                  <div className="row" style={{ justifyContent: "space-between" }}>
                    <strong>{n.title}</strong>
                    <div className="row">
                      <span className="badge date">{formatDateBadge(n.updatedAt)}</span>
                      <button className="sm danger" onClick={() => persistNotes(notes.filter((x) => x.id !== n.id))}>Xóa</button>
                    </div>
                  </div>
                  {n.linkedTask && (
                    <div style={{ marginTop: 4 }}>
                      <span className="badge ok">[{n.linkedTask.kind.toUpperCase()}] {n.linkedTask.title.slice(0, 55)}</span>
                    </div>
                  )}
                  <div style={{ whiteSpace: "pre-wrap", marginTop: 6, fontSize: 12.5 }}>{n.content}</div>
                </div>
              ))}
              {notes.length === 0 && <div className="muted">Chưa có ghi chú nào.</div>}
            </div>
          </div>
        </div>
      )}

      {!isTeam && pickerFor && (
        <div className="modal-backdrop" onClick={() => setPickerFor(null)}>
          <div className="modal-box" style={{ maxWidth: 640 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <strong>Chọn Task để gắn</strong>
              <button className="sm" onClick={() => setPickerFor(null)}>Đóng</button>
            </div>
            <div className="modal-body">
              <input value={pickerQ} onChange={(e) => setPickerQ(e.target.value)} placeholder="Tìm tên task..." style={{ marginBottom: 10 }} />
              <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                {pickerMatches.map((t) => (
                  <button
                    key={t.uid}
                    type="button"
                    style={{ justifyContent: "flex-start", textAlign: "left", padding: "8px 10px" }}
                    onClick={() => {
                      const picked = { kind: t.kind, title: t.title, url: t.url };
                      if (pickerFor === "todo") setTodoLinked(picked);
                      else setNoteLinked(picked);
                      setPickerFor(null);
                    }}
                  >
                    <span className={`badge ${t.kind === "bug" ? "bad" : t.kind === "release" ? "ai" : "ok"}`}>{t.kind.toUpperCase()}</span>
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t.title}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Popup danh sách task của thẻ KPI — luôn hiện rõ thiếu thông tin gì */}
      {kpiModal && (
        <div className="modal-backdrop" onClick={() => setKpiModal(null)} role="dialog" aria-modal="true" aria-label={kpiModal.title}>
          <div className="modal-box" style={{ maxWidth: 780, maxHeight: "85vh" }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <strong style={{ fontSize: 15 }}>{kpiModal.title}</strong>
              <button className="sm" onClick={() => setKpiModal(null)}>Đóng</button>
            </div>
            <div className="modal-body">
              {kpiModal.items.length === 0 ? (
                <div className="muted" style={{ textAlign: "center", padding: 24 }}>Không có task nào trong nhóm này.</div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {kpiModal.items.map((t) => {
                    const mod = displayModuleCode(t);
                    const overdue = isOverdueTask(t);
                    const dueToday = isDueTodayTask(t);
                    return (
                      <div
                        key={t.uid}
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: 12,
                          padding: "10px 12px",
                          border: "1px solid var(--line)",
                          borderRadius: 8,
                          background: "var(--panel)",
                        }}
                      >
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div className="row" style={{ gap: 6, marginBottom: 4 }}>
                            <span className={`badge ${t.kind === "bug" ? "bad" : t.kind === "release" ? "ai" : "ok"}`}>
                              {t.kind === "release" ? "RELEASE" : t.kind.toUpperCase()}
                            </span>
                            <span className="badge ok">{roleBadgeLabel(t)}</span>
                            <span className="badge">{t.status_label}</span>
                            {mod && <span className="badge">{mod}</span>}
                          </div>
                          <button
                            type="button"
                            onClick={() => { setKpiModal(null); setSelected(toDrawer(t)); }}
                            style={{
                              border: 0,
                              background: "transparent",
                              padding: 0,
                              textAlign: "left",
                              fontWeight: 600,
                              color: "var(--brand)",
                              cursor: "pointer",
                            }}
                          >
                            {t.title}
                          </button>
                          {isTeam && t.qc_members && t.qc_members.length > 0 && (
                            <div style={{ fontSize: 11.5, marginTop: 3 }}>
                              <PersonName name={t.qc_members.join(", ")} highlightQcTeam />
                            </div>
                          )}
                          {t.missing_fields.length > 0 && (
                            <div style={{ color: "var(--bad)", fontSize: 12, fontWeight: 600, marginTop: 4 }}>
                              Thiếu thông tin: {t.missing_fields.join(", ")}
                            </div>
                          )}
                        </div>
                        <div style={{ textAlign: "right", flexShrink: 0, display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 6 }}>
                          <DeadlinePill task={t} overdue={overdue} dueToday={dueToday} />
                          {t.url && (
                            <a className="btn sm" href={t.url} target="_blank" rel="noopener noreferrer">
                              Mở task
                            </a>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {selected && <TaskDrawer task={selected} onClose={() => setSelected(null)} />}
    </div>
  );
}
