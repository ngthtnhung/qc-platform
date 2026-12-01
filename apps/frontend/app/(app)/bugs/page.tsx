"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { api, type BugItem } from "@/lib/api";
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

type Meta = {
  sources: Record<string, number>;
  modules: string[];
  projects: string[];
  assignees: string[];
  approvers: string[];
  classifications: string[];
  years: string[];
  status_labels: Record<string, string>;
};

const PAGE_SIZE = 50;

export default function BugsPage() {
  const [q, setQ] = useState("");
  const [sort, setSort] = useState("created");
  const [filtersOpen, setFiltersOpen] = useState(false);

  const [project, setProject] = useState("");
  const [modules, setModules] = useState<string[]>([]);
  const [statuses, setStatuses] = useState<string[]>([]);
  const [closed, setClosed] = useState("");
  const [assignees, setAssignees] = useState<string[]>([]);
  const [approvers, setApprovers] = useState<string[]>([]);
  const [dateRange, setDateRange] = useState("week");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");

  const [page, setPage] = useState(1);
  const [meta, setMeta] = useState<Meta>({
    sources: {}, modules: [], projects: [], assignees: [], approvers: [], classifications: [], years: [], status_labels: {},
  });
  const [data, setData] = useState<{ total: number; items: BugItem[] }>({ total: 0, items: [] });
  const [loadErr, setLoadErr] = useState("");
  const [selected, setSelected] = useState<DrawerTask | null>(null);

  const moduleOptions = useMemo(() => withDv5sOption(meta.modules || []), [meta.modules]);
  const statusOptions = useMemo(
    () => Object.entries(meta.status_labels || {}).map(([k, v]) => ({ value: k, label: v })),
    [meta.status_labels],
  );
  const assigneeOptions = useMemo(
    () => (meta.assignees || []).map((a) => ({ value: a, label: a })),
    [meta.assignees],
  );
  const approverOptions = useMemo(
    () => (meta.approvers || []).map((a) => ({ value: a, label: a })),
    [meta.approvers],
  );

  const activeFilters =
    (project ? 1 : 0) +
    (modules.length ? 1 : 0) +
    (statuses.length ? 1 : 0) +
    (closed ? 1 : 0) +
    (assignees.length ? 1 : 0) +
    (approvers.length ? 1 : 0) +
    (dateRange !== "week" || dateFrom || dateTo ? 1 : 0);

  function clearFilters() {
    setProject("");
    setModules([]);
    setStatuses([]);
    setClosed("");
    setAssignees([]);
    setApprovers([]);
    setDateRange("week");
    setDateFrom("");
    setDateTo("");
    setPage(1);
  }

  const loadMeta = useCallback(() => {
    api<Meta>("/bugs/meta").then(setMeta).catch((err) => setLoadErr(err instanceof Error ? err.message : "Không tải được danh mục lọc"));
  }, []);
  useEffect(loadMeta, [loadMeta]);

  const load = useCallback(() => {
    const p = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String((page - 1) * PAGE_SIZE), sort });
    if (q.trim()) p.set("q", q.trim());
    if (project) p.set("project", project);
    const expandedMods = expandModuleSelection(modules);
    if (expandedMods.length) p.set("module", expandedMods.join(","));
    if (statuses.length) p.set("status", statuses.join(","));
    if (closed) p.set("closed", closed);
    if (assignees.length) p.set("assignee", assignees.join(","));
    if (approvers.length) p.set("approver", approvers.join(","));
    if (dateFrom || dateTo) {
      if (dateFrom) p.set("date_from", dateFrom);
      if (dateTo) p.set("date_to", dateTo);
    } else if (dateRange && dateRange !== "custom") {
      p.set("date_range", dateRange);
    }
    api<{ total: number; items: BugItem[] }>(`/bugs?${p.toString()}`)
      .then((res) => { setLoadErr(""); setData(res); })
      .catch((err) => setLoadErr(err instanceof Error ? err.message : "Không tải được danh sách Bug"));
  }, [q, sort, project, modules, statuses, closed, assignees, approvers, dateRange, dateFrom, dateTo, page]);

  useEffect(load, [load]);
  useEffect(() => {
    const onSynced = () => { load(); loadMeta(); };
    window.addEventListener("qc:synced", onSynced);
    window.addEventListener("qc:bugs-updated", onSynced);
    return () => {
      window.removeEventListener("qc:synced", onSynced);
      window.removeEventListener("qc:bugs-updated", onSynced);
    };
  }, [load, loadMeta]);

  return (
    <div>
      <div className="page-head">
        <div className="row" style={{ gap: 10 }}>
          <h2>Tra Cứu Bug</h2>
          <span className="badge ok">{data.total.toLocaleString("vi-VN")} bug</span>
        </div>
      </div>
      {loadErr && <div className="err" role="alert" style={{ marginBottom: 10 }}>{loadErr} <button className="sm" onClick={load}>Thử lại</button></div>}

      <div className="card">
        <FilterToolbar
          q={q}
          onQ={(v) => { setQ(v); setPage(1); }}
          placeholder="Tìm trong tiêu đề bug..."
          sort={sort}
          onSort={(v) => { setSort(v); setPage(1); }}
          sortOptions={[
            { value: "created", label: "Mới nhất" },
            { value: "priority", label: "Độ ưu tiên" },
          ]}
          filtersOpen={filtersOpen}
          onToggleFilters={() => setFiltersOpen((o) => !o)}
          activeFilterCount={activeFilters}
        />

        <FilterPanel open={filtersOpen} onClear={clearFilters} activeCount={activeFilters}>
          <div>
            <label>Dự án</label>
            <select value={project} onChange={(e) => { setProject(e.target.value); setPage(1); }}>
              <option value="">Tất cả</option>
              {(meta.projects || []).map((p) => <option key={p} value={p}>{p}</option>)}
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
            <label>Người duyệt</label>
            <MultiSelect
              options={approverOptions}
              value={approvers}
              onChange={(v) => { setApprovers(v); setPage(1); }}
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
              years={meta.years}
            />
          </div>
        </FilterPanel>

        <div className="bh-list-head has-deadline">
          <span>Module</span>
          <span />
          <span>Tên Bug</span>
          <span>Trạng thái</span>
          <span>Người duyệt</span>
          <span>Người thực hiện</span>
          <span className="bh-date">Hạn</span>
        </div>

        <div className="bh-list">
          {data.items.map((b) => {
            const isClosed = Boolean(b.closed);
            return (
              <TaskRowCard
                key={b.id}
                moduleCode={b.module_code}
                teamOrProject={b.project || b.source}
                priority={b.priority}
                priorityLabel={b.priority_label}
                title={b.title}
                statusCode={b.status}
                statusLabel={b.status_label || b.classification || "Mới"}
                approver={b.approver}
                assignee={b.assignee}
                date={b.created_at_ext}
                planStartAt={b.plan_start_at}
                planEndAt={b.plan_end_at}
                showDeadline
                closed={isClosed}
                onClick={() =>
                  setSelected({
                    kind: "bug",
                    externalId: b.external_id,
                    title: b.title,
                    moduleCode: b.module_code,
                    project: b.project || b.source,
                    statusCode: b.status,
                    statusLabel: b.status_label || b.classification,
                    priority: b.priority,
                    priorityLabel: b.priority_label,
                    createdBy: b.created_by,
                    assignee: b.assignee,
                    approver: b.approver,
                    createdAt: b.created_at_ext,
                    updatedAt: b.updated_at_ext,
                    closed: isClosed,
                    url: b.url,
                    additionalInfo: b.additional_info,
                  })
                }
              />
            );
          })}
          {data.items.length === 0 && (
            <div className="muted" style={{ textAlign: "center", padding: 24 }}>Không có bug nào khớp bộ lọc.</div>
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
