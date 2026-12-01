"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { api, type TaskFunctionItem } from "@/lib/api";
import {
  CreatedDateFilter,
  expandModuleSelection,
  FilterPanel,
  FilterToolbar,
  MultiSelect,
  NumberedPagination,
  withDv5sOption,
} from "@/components/ListControls";
import { TaskDrawer, TaskRowCard, type DrawerTask } from "@/components/TaskDrawer";

const PAGE_SIZE = 50;

export default function FunctionsPage() {
  const [q, setQ] = useState("");
  const [sort, setSort] = useState("created");
  const [filtersOpen, setFiltersOpen] = useState(false);

  const [team, setTeam] = useState("");
  const [modules, setModules] = useState<string[]>([]);
  const [statuses, setStatuses] = useState<string[]>([]);
  const [closed, setClosed] = useState("");
  const [assignees, setAssignees] = useState<string[]>([]);
  const [dateRange, setDateRange] = useState("week");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");

  const [page, setPage] = useState(1);
  const [data, setData] = useState<{
    total: number;
    items: TaskFunctionItem[];
    teams: string[];
    modules: string[];
    assignees?: string[];
    statuses?: Record<string, string>;
    years?: string[];
  }>({ total: 0, items: [], teams: [], modules: [], assignees: [], statuses: {}, years: [] });
  const [selected, setSelected] = useState<DrawerTask | null>(null);

  const moduleOptions = useMemo(() => withDv5sOption(data.modules || []), [data.modules]);
  const statusOptions = useMemo(
    () => Object.entries(data.statuses || {}).map(([k, v]) => ({ value: k, label: v })),
    [data.statuses],
  );
  const assigneeOptions = useMemo(
    () => (data.assignees || []).map((a) => ({ value: a, label: a })),
    [data.assignees],
  );

  const activeFilters =
    (team ? 1 : 0) +
    (modules.length ? 1 : 0) +
    (statuses.length ? 1 : 0) +
    (closed ? 1 : 0) +
    (assignees.length ? 1 : 0) +
    (dateRange !== "week" || dateFrom || dateTo ? 1 : 0);

  function clearFilters() {
    setTeam("");
    setModules([]);
    setStatuses([]);
    setClosed("");
    setAssignees([]);
    setDateRange("week");
    setDateFrom("");
    setDateTo("");
    setPage(1);
  }

  const [loadErr, setLoadErr] = useState("");
  const load = useCallback(() => {
    const p = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String((page - 1) * PAGE_SIZE), sort });
    if (q.trim()) p.set("q", q.trim());
    if (team) p.set("team", team);
    const expandedMods = expandModuleSelection(modules);
    if (expandedMods.length) p.set("module", expandedMods.join(","));
    if (statuses.length) p.set("status", statuses.join(","));
    if (closed) p.set("closed", closed);
    if (assignees.length) p.set("assignee", assignees.join(","));
    if (dateFrom || dateTo) {
      if (dateFrom) p.set("date_from", dateFrom);
      if (dateTo) p.set("date_to", dateTo);
    } else if (dateRange && dateRange !== "custom") {
      p.set("date_range", dateRange);
    }
    api<typeof data>(`/sources/task-functions?${p.toString()}`)
      .then((res) => { setLoadErr(""); setData(res); })
      .catch((err) => setLoadErr(err instanceof Error ? err.message : "Không tải được Task Function"));
  }, [q, sort, team, modules, statuses, closed, assignees, dateRange, dateFrom, dateTo, page]);

  useEffect(load, [load]);
  useEffect(() => {
    window.addEventListener("qc:synced", load);
    return () => window.removeEventListener("qc:synced", load);
  }, [load]);

  return (
    <div>
      <div className="page-head">
        <div className="row" style={{ gap: 10 }}>
          <h2>Tra Cứu Task Function</h2>
          <span className="badge ok">{data.total.toLocaleString("vi-VN")} task Function</span>
        </div>
      </div>
      {loadErr && <div className="err" role="alert" style={{ marginBottom: 10 }}>{loadErr} <button className="sm" onClick={load}>Thử lại</button></div>}

      <div className="card">
        <FilterToolbar
          q={q}
          onQ={(v) => { setQ(v); setPage(1); }}
          placeholder="Tìm trong tiêu đề task Function..."
          sort={sort}
          onSort={(v) => { setSort(v); setPage(1); }}
          sortOptions={[
            { value: "created", label: "Mới nhất" },
            { value: "priority", label: "Độ ưu tiên" },
            { value: "updated", label: "Cập nhật gần nhất" },
          ]}
          filtersOpen={filtersOpen}
          onToggleFilters={() => setFiltersOpen((o) => !o)}
          activeFilterCount={activeFilters}
        />

        <FilterPanel open={filtersOpen} onClear={clearFilters} activeCount={activeFilters}>
          <div>
            <label>Team / Dự án</label>
            <select value={team} onChange={(e) => { setTeam(e.target.value); setPage(1); }}>
              <option value="">Tất cả</option>
              {data.teams.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </div>
          <div>
            <label>Module</label>
            <MultiSelect
              options={moduleOptions}
              value={modules}
              onChange={(v) => { setModules(v); setPage(1); }}
              autoExpandDv5s
            />
          </div>
          <div>
            <label>Trạng thái</label>
            <MultiSelect
              options={statusOptions}
              value={statuses}
              onChange={(v) => { setStatuses(v); setPage(1); }}
            />
          </div>
          <div>
            <label>Đóng / Mở</label>
            <select value={closed} onChange={(e) => { setClosed(e.target.value); setPage(1); }}>
              <option value="">Tất cả</option>
              <option value="open">Đang mở</option>
              <option value="closed">Đã đóng</option>
            </select>
          </div>
          <div>
            <label>Người thực hiện</label>
            <MultiSelect
              options={assigneeOptions}
              value={assignees}
              onChange={(v) => { setAssignees(v); setPage(1); }}
            />
          </div>
          <div>
            <label>Thời gian tạo</label>
            <CreatedDateFilter
              dateRange={dateRange}
              onDateRange={(v) => { setDateRange(v); setPage(1); }}
              dateFrom={dateFrom}
              onDateFrom={(v) => { setDateFrom(v); setPage(1); }}
              dateTo={dateTo}
              onDateTo={(v) => { setDateTo(v); setPage(1); }}
              years={data.years}
            />
          </div>
        </FilterPanel>

        <div className="bh-list-head no-approver">
          <span>Module</span>
          <span />
          <span>Tên Task Function</span>
          <span>Trạng thái</span>
          <span>Người thực hiện</span>
          <span className="bh-date">Ngày tạo</span>
        </div>

        <div className="bh-list">
          {data.items.map((item) => (
            <TaskRowCard
              key={item.id}
              moduleCode={item.module}
              teamOrProject={item.team || item.project}
              priority={item.priority}
              priorityLabel={item.priority_label}
              title={item.title}
              statusCode={item.status}
              statusLabel={item.status_label || "Mới"}
              assignee={item.assignee}
              date={item.created_at}
              hideApprover
              closed={item.closed}
              onClick={() =>
                setSelected({
                  kind: "function",
                  externalId: item.task_id,
                  title: item.title,
                  moduleCode: item.module,
                  team: item.team,
                  project: item.project,
                  statusCode: item.status,
                  statusLabel: item.status_label,
                  priority: item.priority,
                  priorityLabel: item.priority_label,
                  createdBy: item.created_by,
                  assignee: item.assignee,
                  approver: item.approver,
                  createdAt: item.created_at,
                  updatedAt: item.updated_at,
                  closed: item.closed,
                  url: item.url,
                  fallbackDescription: item.description,
                })
              }
            />
          ))}
          {data.items.length === 0 && (
            <div className="muted" style={{ textAlign: "center", padding: 24 }}>
              Chưa có Task Function nào khớp bộ lọc. Bấm nút <strong>Đồng bộ</strong> trên thanh trên cùng để kéo từ Haraworks.
            </div>
          )}
        </div>

        <NumberedPagination
          page={page}
          total={data.total}
          pageSize={PAGE_SIZE}
          onPage={(p) => { setPage(p); window.scrollTo({ top: 0, behavior: "smooth" }); }}
        />
      </div>

      {selected && <TaskDrawer task={selected} onClose={() => setSelected(null)} />}
    </div>
  );
}
