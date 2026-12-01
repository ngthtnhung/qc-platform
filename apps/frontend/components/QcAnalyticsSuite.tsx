"use client";

import { useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { MultiSelect } from "@/components/ListControls";
import { PersonName } from "@/components/TaskDrawer";

export type AnalyticsTask = {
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
  // Các trường tính toán chuẩn từ backend (analytics.py)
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
};

type MemberDef = { name: string; code: string };
type SectionTab = "all" | "overview" | "bugs" | "fn_rel" | "individual";

const WORK_TYPE_OPTS = [
  { value: "bug", label: "Bug" },
  { value: "function", label: "Task Function" },
  { value: "release", label: "Release Function" },
];

const SEVERITY_LABELS: Record<string, string> = {
  P1: "P1 · Critical (< 2h)",
  P2: "P2 · Major (< 8h)",
  P3: "P3 · Minor (24–48h)",
  P4: "P4 · Trivial (theo deadline)",
};

/** COUNT DISTINCT theo uid để đảm bảo không bao giờ đếm trùng task giữa các thành viên. */
function dedupeByUid(list: AnalyticsTask[]): AnalyticsTask[] {
  const seen = new Set<string>();
  const out: AnalyticsTask[] = [];
  for (const t of list) {
    if (!seen.has(t.uid)) {
      seen.add(t.uid);
      out.push(t);
    }
  }
  return out;
}

function vnDateStr(iso?: string | null): string {
  if (!iso) return "";
  const s = String(iso).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return s.slice(0, 10);
  return d.toLocaleDateString("sv-SE", { timeZone: "Asia/Ho_Chi_Minh" });
}

function getLifecycle(t: AnalyticsTask): "completed" | "cancelled" | "active" | "pending" {
  if (t.lifecycle) return t.lifecycle;
  if (t.status === 5) return "completed";
  if (t.status === 4 || t.status === 10 || t.status === 11 || t.closed || t.is_closed) return "cancelled";
  if (t.status === 1) return "active";
  return "pending";
}

function isOpen(t: AnalyticsTask): boolean {
  const lc = getLifecycle(t);
  return lc === "active" || lc === "pending";
}

function pctNum(part: number, total: number): number {
  if (!total) return 0;
  return Math.round((part / total) * 1000) / 10;
}

function pctStr(part: number, total: number): string {
  if (!total) return "0%";
  return `${Math.round((part / total) * 100)}%`;
}

function avgOf(nums: number[]): number {
  if (!nums.length) return 0;
  return Math.round((nums.reduce((a, b) => a + b, 0) / nums.length) * 10) / 10;
}

function medianOf(nums: number[]): number {
  if (!nums.length) return 0;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const val = sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
  return Math.round(val * 10) / 10;
}

function fmtMinutes(min: number | null | undefined): string {
  if (min === null || min === undefined || Number.isNaN(min)) return "—";
  if (min < 60) return `${Math.round(min)}p`;
  if (min < 24 * 60) return `${Math.round((min / 60) * 10) / 10}h`;
  return `${Math.round((min / 1440) * 10) / 10} ngày`;
}

function weekBucket(iso?: string | null): { key: string; label: string } | null {
  const ds = vnDateStr(iso);
  if (!ds || ds.length < 10) return null;
  const ms = Date.parse(`${ds}T00:00:00Z`);
  if (Number.isNaN(ms)) return null;
  const d = new Date(ms);
  const dow = (d.getUTCDay() + 6) % 7;
  const mon = new Date(ms - dow * 86_400_000);
  const key = mon.toISOString().slice(0, 10);
  const label = `${String(mon.getUTCDate()).padStart(2, "0")}/${String(mon.getUTCMonth() + 1).padStart(2, "0")}`;
  return { key, label };
}

/* ==================== Chart Primitives ==================== */

function ChartCardHead({ num, title, info, right }: { num: number; title: string; info: string; right?: ReactNode }) {
  return (
    <div className="chart-head">
      <div className="chart-head-left">
        <span className="chart-num-badge">#{num}</span>
        <div className="card-title" style={{ margin: 0, fontSize: 13.5 }}>{title}</div>
        <span className="chart-info-wrap" tabIndex={0} aria-label={`Giải thích: ${title}`}>
          <span className="chart-info-btn">i</span>
          <span className="chart-info-tip" role="tooltip">{info}</span>
        </span>
      </div>
      {right}
    </div>
  );
}

function DataGapNotice({ title, missingEvents }: { title: string; missingEvents: string }) {
  return (
    <div
      style={{
        padding: "14px 12px",
        borderRadius: 8,
        border: "1px dashed var(--line)",
        background: "var(--panel-alt)",
        fontSize: 12,
        lineHeight: 1.5,
      }}
    >
      <div style={{ fontWeight: 700, color: "var(--warn)", marginBottom: 4 }}>⚠️ {title}</div>
      <div className="muted">
        Không suy luận số liệu giả từ <code>updated_at</code>. Event/dữ liệu cần bổ sung: <strong>{missingEvents}</strong>.
      </div>
    </div>
  );
}

type LineSeries = {
  key: string;
  label: string;
  color: string;
  values: (number | null)[];
  tasksPerPoint?: AnalyticsTask[][];
};

function SvgLineChart({
  labels,
  series,
  unit = "",
  onPointClick,
}: {
  labels: string[];
  series: LineSeries[];
  unit?: string;
  onPointClick?: (title: string, items: AnalyticsTask[]) => void;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const W = 520;
  const H = 178;
  const padL = 40;
  const padR = 16;
  const padT = 14;
  const padB = 28;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const numericVals = series.flatMap((s) => s.values.filter((v): v is number => typeof v === "number"));
  const maxVal = Math.max(1, ...numericVals);
  const n = labels.length;
  const xAt = (i: number) => (n <= 1 ? padL + plotW / 2 : padL + (i / (n - 1)) * plotW);
  const yAt = (v: number) => padT + plotH - (v / maxVal) * plotH;

  if (n === 0 || numericVals.length === 0) {
    return <div className="muted" style={{ padding: "22px 0", textAlign: "center" }}>Chưa có đủ sự kiện timestamp hợp lệ trong kỳ lọc.</div>;
  }

  return (
    <div>
      <div className="row" style={{ gap: 12, marginBottom: 6, fontSize: 11.5 }}>
        {series.map((s) => (
          <span key={s.key} className="row" style={{ gap: 5 }}>
            <span className="legend-dot" style={{ background: s.color }} />
            <span>{s.label}</span>
          </span>
        ))}
      </div>

      <svg viewBox={`0 0 ${W} ${H}`} className="qc-svg-chart" role="img" aria-label="Line chart">
        {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
          const y = padT + plotH * (1 - frac);
          const v = Math.round(maxVal * frac * 10) / 10;
          return (
            <g key={frac}>
              <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="var(--line)" strokeWidth="1" />
              <text x={padL - 6} y={y + 3.5} textAnchor="end" fontSize="10" fill="var(--muted)">{v}</text>
            </g>
          );
        })}

        {hoverIdx !== null && (
          <line x1={xAt(hoverIdx)} y1={padT} x2={xAt(hoverIdx)} y2={padT + plotH} stroke="var(--brand)" strokeWidth="1" strokeDasharray="3 3" opacity="0.55" />
        )}

        {series.map((s) => {
          const validPts = s.values
            .map((v, i) => (typeof v === "number" ? { i, v } : null))
            .filter((x): x is { i: number; v: number } => x !== null);
          const pts = validPts.map((p) => `${xAt(p.i).toFixed(1)},${yAt(p.v).toFixed(1)}`).join(" ");
          return (
            <g key={s.key}>
              {validPts.length > 1 && <polyline fill="none" stroke={s.color} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" points={pts} />}
              {validPts.map((p) => (
                <circle
                  key={`${s.key}-${p.i}`}
                  cx={xAt(p.i)}
                  cy={yAt(p.v)}
                  r={hoverIdx === p.i ? 5 : 3.6}
                  fill={s.color}
                  stroke="var(--panel)"
                  strokeWidth="1.6"
                  style={{ cursor: onPointClick && s.tasksPerPoint?.[p.i]?.length ? "pointer" : "default" }}
                  onMouseEnter={() => setHoverIdx(p.i)}
                  onMouseLeave={() => setHoverIdx(null)}
                  onClick={() => {
                    const list = s.tasksPerPoint?.[p.i];
                    if (onPointClick && list && list.length > 0) {
                      onPointClick(`${s.label} · Tuần ${labels[p.i]} (${list.length})`, list);
                    }
                  }}
                />
              ))}
            </g>
          );
        })}

        {labels.map((lb, i) => (
          <text
            key={lb + i}
            x={xAt(i)}
            y={H - 8}
            textAnchor="middle"
            fontSize="10"
            fill={hoverIdx === i ? "var(--brand)" : "var(--muted)"}
            fontWeight={hoverIdx === i ? 700 : 500}
            style={{ cursor: "pointer" }}
            onMouseEnter={() => setHoverIdx(i)}
            onMouseLeave={() => setHoverIdx(null)}
          >
            {lb}
          </text>
        ))}
      </svg>

      <div className="chart-hover-hint">
        {hoverIdx !== null ? (
          <>
            <strong>Tuần {labels[hoverIdx]}:</strong>
            {series.map((s) => (
              <span key={s.key} className="row" style={{ gap: 4 }}>
                <span className="legend-dot" style={{ background: s.color }} />
                <span>
                  {s.label}: <strong>{typeof s.values[hoverIdx] === "number" ? `${s.values[hoverIdx]}${unit}` : "—"}</strong>
                </span>
              </span>
            ))}
          </>
        ) : (
          <span className="muted">Di chuột vào điểm để xem số liệu tuần; nhấn điểm để mở danh sách task cấu thành.</span>
        )}
      </div>
    </div>
  );
}

type DonutSlice = { label: string; value: number; color: string; tasks?: AnalyticsTask[] };

function InteractiveDonut({
  slices,
  total,
  unit = "task",
  onSliceClick,
}: {
  slices: DonutSlice[];
  total: number;
  unit?: string;
  onSliceClick?: (title: string, items: AnalyticsTask[]) => void;
}) {
  const [hovered, setHovered] = useState<string | null>(null);
  const safeTotal = total || 1;
  const radius = 44;
  const circ = 2 * Math.PI * radius;
  let acc = 0;

  const segs = slices
    .filter((s) => s.value > 0)
    .map((s) => {
      const len = (s.value / safeTotal) * circ;
      const seg = { ...s, len, dashOffset: -acc };
      acc += len;
      return seg;
    });
  const active = hovered ? slices.find((s) => s.label === hovered) || null : null;

  return (
    <div>
      <div className="donut-wrap">
        <div className="donut-svg-wrap">
          <svg width="116" height="116" viewBox="0 0 116 116" aria-hidden="true">
            <circle cx="58" cy="58" r={radius} fill="none" stroke="var(--panel-alt)" strokeWidth="18" />
            {segs.map((seg) => {
              const isAct = hovered === seg.label;
              return (
                <circle
                  key={seg.label}
                  cx="58"
                  cy="58"
                  r={radius}
                  fill="none"
                  stroke={seg.color}
                  strokeWidth={isAct ? 21 : 18}
                  strokeDasharray={`${seg.len} ${circ}`}
                  strokeDashoffset={seg.dashOffset}
                  transform="rotate(-90 58 58)"
                  style={{
                    cursor: onSliceClick && seg.tasks?.length ? "pointer" : "default",
                    opacity: hovered && !isAct ? 0.42 : 1,
                    transition: "opacity 0.14s ease, stroke-width 0.14s ease",
                  }}
                  onMouseEnter={() => setHovered(seg.label)}
                  onMouseLeave={() => setHovered(null)}
                  onClick={() => {
                    if (onSliceClick && seg.tasks?.length) onSliceClick(`${seg.label} (${seg.tasks.length})`, seg.tasks);
                  }}
                />
              );
            })}
          </svg>
          <div className="donut-center-label">
            <div className="donut-center-val">{active ? pctStr(active.value, total) : total}</div>
            <div className="donut-center-sub">{active ? `${active.value} ${unit}` : `Tổng ${unit}`}</div>
          </div>
        </div>
        <div className="legend-list">
          {slices.map((s) => (
            <div
              key={s.label}
              className={`legend-row legend-interactive${hovered === s.label ? " is-active" : ""}`}
              onMouseEnter={() => setHovered(s.label)}
              onMouseLeave={() => setHovered(null)}
              onClick={() => {
                if (onSliceClick && s.tasks?.length) onSliceClick(`${s.label} (${s.tasks.length})`, s.tasks);
              }}
            >
              <span className="row" style={{ gap: 6 }}>
                <span className="legend-dot" style={{ background: s.color }} />
                <span>{s.label}</span>
              </span>
              <strong>{s.value} ({pctStr(s.value, total)})</strong>
            </div>
          ))}
        </div>
      </div>
      <div className="chart-hover-hint">
        {active ? (
          <>
            <span className="legend-dot" style={{ background: active.color }} />
            <strong>{active.label}:</strong> {active.value} / {total} {unit} ({pctStr(active.value, total)})
          </>
        ) : (
          <span className="muted">Di chuột xem tỷ lệ; nhấn vào mục để mở danh sách task.</span>
        )}
      </div>
    </div>
  );
}

type HBarItem = {
  id: string;
  label: string;
  value: number;
  displayValue: string;
  color: string;
  detail: string;
  isTeamTotal?: boolean;
  isPerson?: boolean;
  tasks?: AnalyticsTask[];
};

function HorizontalBarChart({
  rows,
  maxVal,
  emptyText,
  onBarClick,
}: {
  rows: HBarItem[];
  maxVal: number;
  emptyText?: string;
  onBarClick?: (title: string, items: AnalyticsTask[]) => void;
}) {
  const [hovered, setHovered] = useState<HBarItem | null>(null);
  const safeMax = Math.max(maxVal, 1);

  return (
    <div>
      {rows.length === 0 ? (
        <div className="muted" style={{ padding: "14px 0" }}>{emptyText || "Chưa có dữ liệu."}</div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
          {rows.map((r) => {
            const pct = r.value > 0 ? Math.max(3, Math.min(100, (r.value / safeMax) * 100)) : 0;
            const clickable = Boolean(onBarClick && r.tasks && r.tasks.length > 0);
            return (
              <div
                key={r.id}
                className={`hbar-row${r.isTeamTotal ? " is-team-total" : ""}${hovered?.id === r.id ? " is-active" : ""}`}
                style={{ cursor: clickable ? "pointer" : "default" }}
                onMouseEnter={() => setHovered(r)}
                onMouseLeave={() => setHovered(null)}
                onClick={() => {
                  if (clickable && r.tasks) onBarClick?.(`${r.label} (${r.tasks.length})`, r.tasks);
                }}
              >
                <div className="legend-row" style={{ fontSize: 12 }}>
                  <span>
                    {r.isTeamTotal ? <strong>{r.label}</strong> : r.isPerson ? <PersonName name={r.label} highlightQcTeam /> : r.label}
                  </span>
                  <strong>{r.displayValue}</strong>
                </div>
                <div className="bar-track" style={{ height: 9 }}>
                  <div className="bar-fill" style={{ width: `${pct}%`, background: r.color, transition: "width 0.2s ease" }} />
                </div>
              </div>
            );
          })}
        </div>
      )}
      <div className="chart-hover-hint">
        {hovered ? (
          <>
            <span className="legend-dot" style={{ background: hovered.color }} />
            <strong>{hovered.label}:</strong> {hovered.detail}
          </>
        ) : (
          <span className="muted">Di chuột xem chi tiết; nhấn thanh để mở danh sách task.</span>
        )}
      </div>
    </div>
  );
}

type StackSeg = { key: string; label: string; value: number; color: string; tasks?: AnalyticsTask[] };
type StackRow = { id: string; label: string; isTeamTotal?: boolean; isPerson?: boolean; total: number; segments: StackSeg[] };

function StackedHBarChart({
  rows,
  legend,
  unit = "task",
  normalize100 = true,
  onSegClick,
}: {
  rows: StackRow[];
  legend: { key: string; label: string; color: string }[];
  unit?: string;
  normalize100?: boolean;
  onSegClick?: (title: string, items: AnalyticsTask[]) => void;
}) {
  const [hoverInfo, setHoverInfo] = useState<{ rowLabel: string; seg: StackSeg; total: number } | null>(null);
  const maxRowTotal = Math.max(1, ...rows.map((r) => r.total));

  return (
    <div>
      <div className="row" style={{ gap: 10, marginBottom: 8, fontSize: 11.5 }}>
        {legend.map((l) => (
          <span key={l.key} className="row" style={{ gap: 4 }}>
            <span className="legend-dot" style={{ background: l.color }} />
            <span>{l.label}</span>
          </span>
        ))}
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {rows.map((r) => {
          const denom = normalize100 ? (r.total || 1) : maxRowTotal;
          return (
            <div key={r.id} className={`sbar-row${r.isTeamTotal ? " is-team-total" : ""}`}>
              <div className="sbar-meta">
                <span className="sbar-name">
                  {r.isTeamTotal ? <strong>{r.label}</strong> : r.isPerson ? <PersonName name={r.label} highlightQcTeam /> : r.label}
                </span>
                <span className="muted" style={{ fontSize: 11.5, fontWeight: 600 }}>N = {r.total} {unit}</span>
              </div>
              <div className="sbar-track">
                {r.total === 0 ? (
                  <div className="sbar-empty">Chưa có dữ liệu</div>
                ) : (
                  r.segments.map((seg) => {
                    if (seg.value <= 0) return null;
                    const wPct = (seg.value / denom) * 100;
                    const realPct = (seg.value / (r.total || 1)) * 100;
                    return (
                      <div
                        key={seg.key}
                        className={`sbar-seg${hoverInfo?.rowLabel === r.label && hoverInfo?.seg.key === seg.key ? " is-active" : ""}`}
                        style={{ width: `${wPct}%`, background: seg.color }}
                        onMouseEnter={() => setHoverInfo({ rowLabel: r.label, seg, total: r.total })}
                        onMouseLeave={() => setHoverInfo(null)}
                        onClick={() => {
                          if (onSegClick && seg.tasks?.length) {
                            onSegClick(`${r.label} · ${seg.label} (${seg.tasks.length})`, seg.tasks);
                          }
                        }}
                      >
                        {wPct >= 12 ? (normalize100 ? `${Math.round(realPct)}%` : String(seg.value)) : ""}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          );
        })}
      </div>
      <div className="chart-hover-hint">
        {hoverInfo ? (
          <>
            <span className="legend-dot" style={{ background: hoverInfo.seg.color }} />
            <strong>{hoverInfo.rowLabel}</strong> · {hoverInfo.seg.label}: <strong>{hoverInfo.seg.value} / {hoverInfo.total}</strong> {unit} ({pctStr(hoverInfo.seg.value, hoverInfo.total)})
          </>
        ) : (
          <span className="muted">Di chuột vào từng đoạn màu xem chi tiết; nhấn để mở danh sách.</span>
        )}
      </div>
    </div>
  );
}

type ColGroup = {
  id: string;
  label: string;
  bars: { key: string; label: string; value: number; color: string; tasks?: AnalyticsTask[] }[];
};

function VerticalColumnChart({
  groups,
  legend,
  unit = "",
  stacked = false,
  onBarClick,
}: {
  groups: ColGroup[];
  legend: { key: string; label: string; color: string }[];
  unit?: string;
  stacked?: boolean;
  onBarClick?: (title: string, items: AnalyticsTask[]) => void;
}) {
  const [hoverInfo, setHoverInfo] = useState<{ groupLabel: string; barLabel: string; value: number; color: string } | null>(null);
  const maxVal = Math.max(
    1,
    ...groups.map((g) => (stacked ? g.bars.reduce((s, b) => s + b.value, 0) : Math.max(0, ...g.bars.map((b) => b.value)))),
  );

  return (
    <div>
      <div className="row" style={{ gap: 10, marginBottom: 8, fontSize: 11.5 }}>
        {legend.map((l) => (
          <span key={l.key} className="row" style={{ gap: 4 }}>
            <span className="legend-dot" style={{ background: l.color }} />
            <span>{l.label}</span>
          </span>
        ))}
      </div>
      <div className="vcol-chart">
        {groups.map((g) => {
          const totalG = g.bars.reduce((s, b) => s + b.value, 0);
          return (
            <div key={g.id} className="vcol-group">
              <div className={`vcol-bars${stacked ? " is-stacked" : ""}`}>
                {stacked ? (
                  <div className="vcol-stack-track" style={{ height: `${Math.max(totalG > 0 ? 8 : 0, (totalG / maxVal) * 100)}%` }}>
                    {g.bars.map((b) => {
                      if (b.value <= 0) return null;
                      const segH = (b.value / (totalG || 1)) * 100;
                      return (
                        <div
                          key={b.key}
                          className="vcol-seg"
                          style={{ height: `${segH}%`, background: b.color }}
                          onMouseEnter={() => setHoverInfo({ groupLabel: g.label, barLabel: b.label, value: b.value, color: b.color })}
                          onMouseLeave={() => setHoverInfo(null)}
                          onClick={() => {
                            if (onBarClick && b.tasks?.length) onBarClick(`${g.label} · ${b.label} (${b.tasks.length})`, b.tasks);
                          }}
                        />
                      );
                    })}
                  </div>
                ) : (
                  g.bars.map((b) => {
                    const h = b.value > 0 ? Math.max(6, (b.value / maxVal) * 100) : 2;
                    return (
                      <div
                        key={b.key}
                        className="vcol-bar"
                        style={{ height: `${h}%`, background: b.color }}
                        onMouseEnter={() => setHoverInfo({ groupLabel: g.label, barLabel: b.label, value: b.value, color: b.color })}
                        onMouseLeave={() => setHoverInfo(null)}
                        onClick={() => {
                          if (onBarClick && b.tasks?.length) onBarClick(`${g.label} · ${b.label} (${b.tasks.length})`, b.tasks);
                        }}
                      >
                        {b.value > 0 && <span className="vcol-val">{b.value}</span>}
                      </div>
                    );
                  })
                )}
              </div>
              <div className="vcol-label" title={g.label}>{g.label}</div>
            </div>
          );
        })}
      </div>
      <div className="chart-hover-hint">
        {hoverInfo ? (
          <>
            <span className="legend-dot" style={{ background: hoverInfo.color }} />
            <strong>{hoverInfo.groupLabel}</strong> · {hoverInfo.barLabel}: <strong>{hoverInfo.value}{unit}</strong>
          </>
        ) : (
          <span className="muted">Di chuột vào từng cột để xem giá trị chi tiết.</span>
        )}
      </div>
    </div>
  );
}

/* ==================== Main 21-Chart Analytics Suite ==================== */

export function QcAnalyticsSuite({
  tasks: rawTasks,
  allTasks: rawAllTasks,
  isTeam,
  members,
  currentUserName,
  onDrillDown,
}: {
  tasks: AnalyticsTask[];
  allTasks: AnalyticsTask[];
  isTeam: boolean;
  members: MemberDef[];
  currentUserName: string;
  onDrillDown: (title: string, items: AnalyticsTask[]) => void;
}) {
  const [section, setSection] = useState<SectionTab>("all");
  const [workTypeScope, setWorkTypeScope] = useState<"period" | "backlog">("period");
  const [waitMode, setWaitMode] = useState<"current" | "accumulated">("current");
  const [indMembers, setIndMembers] = useState<string[]>([]);
  const [indTypes, setIndTypes] = useState<string[]>([]);

  // COUNT DISTINCT theo uid — tuyệt đối không đếm trùng giữa các thành viên
  const tasks = useMemo(() => dedupeByUid(rawTasks), [rawTasks]);
  const allTasks = useMemo(() => dedupeByUid(rawAllTasks), [rawAllTasks]);

  const showSec = (s: Exclude<SectionTab, "all">) => section === "all" || section === s;

  const bugs = useMemo(() => tasks.filter((t) => t.kind === "bug"), [tasks]);
  const fns = useMemo(() => tasks.filter((t) => t.kind === "function"), [tasks]);
  const rels = useMemo(() => tasks.filter((t) => t.kind === "release"), [tasks]);

  // 7 KPI Cards Team Overview (đúng định nghĩa chuẩn)
  const overviewKpis = useMemo(() => {
    const active = tasks.filter((t) => isOpen(t));
    const completed = tasks.filter((t) => getLifecycle(t) === "completed");
    const overdue = tasks.filter((t) => Boolean(t.is_overdue));
    const dueSoon = tasks.filter((t) => Boolean(t.is_due_soon_24h));
    // Mẫu số On-time Rate CHỈ gồm task đã hoàn thành có deadline hợp lệ VÀ có completed_at xác thực
    const onTimeEligible = completed.filter((t) => t.is_on_time_completed !== null && t.is_on_time_completed !== undefined);
    const onTimeDone = onTimeEligible.filter((t) => t.is_on_time_completed === true);
    const pending = tasks.filter((t) => getLifecycle(t) === "pending");
    return { active, newAssigned: tasks, completed, overdue, dueSoon, onTimeEligible, onTimeDone, pending };
  }, [tasks]);

  // #1 Weekly Trend: Assigned theo qc_assigned_at (hoặc created_at), Completed theo completed_at (KHÔNG dùng created_at!)
  const weeklyWorkload = useMemo(() => {
    const src = allTasks;
    const assignedByWk = new Map<string, { label: string; items: AnalyticsTask[] }>();
    const completedByWk = new Map<string, { label: string; items: AnalyticsTask[] }>();
    const cancelledByWk = new Map<string, number>();

    for (const t of src) {
      const aWb = weekBucket(t.qc_assigned_at || t.created_at);
      if (aWb) {
        const b = assignedByWk.get(aWb.key) || { label: aWb.label, items: [] };
        b.items.push(t);
        assignedByWk.set(aWb.key, b);
      }
      if (getLifecycle(t) === "completed" && t.completed_at) {
        const cWb = weekBucket(t.completed_at);
        if (cWb) {
          const b = completedByWk.get(cWb.key) || { label: cWb.label, items: [] };
          b.items.push(t);
          completedByWk.set(cWb.key, b);
        }
      } else if (getLifecycle(t) === "cancelled") {
        const xWb = weekBucket(t.updated_at || t.created_at);
        if (xWb) cancelledByWk.set(xWb.key, (cancelledByWk.get(xWb.key) || 0) + 1);
      }
    }

    const allKeys = Array.from(new Set([...assignedByWk.keys(), ...completedByWk.keys()])).sort();
    let runningBacklog = 0;
    const timeline = allKeys.map((k) => {
      const asg = assignedByWk.get(k)?.items || [];
      const comp = completedByWk.get(k)?.items || [];
      const canc = cancelledByWk.get(k) || 0;
      const label = assignedByWk.get(k)?.label || completedByWk.get(k)?.label || k;
      runningBacklog = Math.max(0, runningBacklog + asg.length - comp.length - canc);
      return { key: k, label, assigned: asg, completed: comp, backlog: runningBacklog };
    });
    return timeline.slice(-8);
  }, [allTasks]);

  // #3 & #8 Weekly Bug Cohorts (dùng qc_assigned_at cho cohort!)
  const weeklyBugCohort = useMemo(() => {
    const srcBugs = allTasks.filter((t) => t.kind === "bug");
    const map = new Map<string, { label: string; bugs: AnalyticsTask[] }>();
    for (const b of srcBugs) {
      if (!b.qc_assigned_at) continue;
      const wb = weekBucket(b.qc_assigned_at);
      if (!wb) continue;
      const cur = map.get(wb.key) || { label: wb.label, bugs: [] };
      cur.bugs.push(b);
      map.set(wb.key, cur);
    }
    return Array.from(map.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .slice(-8)
      .map(([key, v]) => ({ key, ...v }));
  }, [allTasks]);

  const activeMembers = useMemo(
    () => (isTeam ? members : [{ name: currentUserName || "Cá nhân", code: "ME" }]),
    [isTeam, members, currentUserName],
  );

  // Attribution theo lịch sử assignment (`qc_owners_history`) kết hợp `qc_members`
  const tasksOfMember = (list: AnalyticsTask[], mName: string) =>
    isTeam
      ? list.filter((t) => (t.qc_owners_history?.length ? t.qc_owners_history.includes(mName) : (t.qc_members || []).includes(mName)))
      : list;

  // ===== BUG MANAGEMENT ANALYTICS (#3 .. #11) — CHUẨN P1–P4 =====
  const bugStats = useMemo(() => {
    const met = bugs.filter((b) => b.sla_status === "met");
    const breached = bugs.filter((b) => b.sla_status === "breached");
    const atRisk = bugs.filter((b) => b.sla_status === "at_risk");
    const inSla = bugs.filter((b) => b.sla_status === "in_sla");
    const noSevOrTarget = bugs.filter((b) => b.sla_status === "no_severity" || b.sla_status === "no_sla_target");

    const slaEvaluated = met.length + breached.length;
    const slaCompliancePct = pctNum(met.length, slaEvaluated);

    const qcPickupVals = bugs.map((b) => b.qc_pickup_minutes).filter((v): v is number => typeof v === "number");
    const e2eVals = bugs.map((b) => b.e2e_intake_minutes).filter((v): v is number => typeof v === "number");
    const pendingQcBugs = bugs.filter((b) => Boolean(b.pending_qc_intake));

    // #5 SLA Consumption theo từng nhóm Severity (KHÔNG gộp thành 1 SLA Target chung!)
    const bySeverity = (["P1", "P2", "P3", "P4"] as const).map((tier) => {
      const list = bugs.filter((b) => b.severity_tier === tier);
      const consVals = list.map((b) => b.sla_consumption_pct).filter((v): v is number => typeof v === "number");
      return {
        tier,
        label: SEVERITY_LABELS[tier],
        tasks: list,
        avgCons: consVals.length ? avgOf(consVals) : null,
        maxCons: consVals.length ? Math.max(...consVals) : null,
        measuredN: consVals.length,
      };
    });

    // #7 Missing fields
    const fieldNames = ["Khách hàng", "Ứng dụng", "Nền tảng", "Phân loại", "Độ nghiêm trọng"];
    const missingByField = fieldNames.map((fn) => {
      const hit = bugs.filter((b) => b.missing_fields.includes(fn));
      return { field: fn, tasks: hit, count: hit.length };
    });

    // #9, #10, #11 Stages: CX, QC, Dev, Release (phân biệt Waiting Aging hiện tại & Accumulated Waiting tích lũy)
    const stages = ["CX", "QC", "Dev", "Release"] as const;
    const byStage = stages.map((st) => {
      const currentList = bugs.filter((b) => b.stage === st);
      const currentHours = currentList
        .map((b) => (typeof b.current_waiting_minutes === "number" ? Math.round((b.current_waiting_minutes / 60) * 10) / 10 : null))
        .filter((v): v is number => v !== null);

      const accumList = bugs.filter((b) => (b.accumulated_waiting_minutes?.[st] || 0) > 0);
      const accumHours = accumList.map((b) => Math.round(((b.accumulated_waiting_minutes?.[st] || 0) / 60) * 10) / 10);

      const bucketOf = (b: AnalyticsTask) => (typeof b.current_waiting_minutes === "number" ? b.current_waiting_minutes / 60 : null);
      const bLt4 = currentList.filter((b) => { const h = bucketOf(b); return h !== null && h < 4; });
      const b4_24 = currentList.filter((b) => { const h = bucketOf(b); return h !== null && h >= 4 && h < 24; });
      const b1_3d = currentList.filter((b) => { const h = bucketOf(b); return h !== null && h >= 24 && h < 72; });
      const bGt3d = currentList.filter((b) => { const h = bucketOf(b); return h !== null && h >= 72; });

      return {
        stage: st,
        currentTasks: currentList,
        accumTasks: accumList,
        avgCurrentH: avgOf(currentHours),
        medCurrentH: medianOf(currentHours),
        avgAccumH: avgOf(accumHours),
        medAccumH: medianOf(accumHours),
        buckets: { bLt4, b4_24, b1_3d, bGt3d },
      };
    });

    return {
      met,
      breached,
      atRisk,
      inSla,
      noSevOrTarget,
      slaEvaluated,
      slaCompliancePct,
      avgQcPickupMin: qcPickupVals.length ? avgOf(qcPickupVals) : null,
      medQcPickupMin: qcPickupVals.length ? medianOf(qcPickupVals) : null,
      qcPickupN: qcPickupVals.length,
      avgE2eMin: e2eVals.length ? avgOf(e2eVals) : null,
      pendingQcBugs,
      bySeverity,
      missingByField,
      byStage,
    };
  }, [bugs]);

  // ===== INDIVIDUAL PERFORMANCE (#16 .. #21) =====
  const indFilteredTasks = useMemo(
    () => (indTypes.length === 0 ? tasks : tasks.filter((t) => indTypes.includes(t.kind))),
    [tasks, indTypes],
  );
  const indMemberList = useMemo(
    () => (!isTeam || indMembers.length === 0 ? activeMembers : activeMembers.filter((m) => indMembers.includes(m.name))),
    [isTeam, indMembers, activeMembers],
  );

  const indMetrics = useMemo(() => {
    return indMemberList.map((m) => {
      const mAll = tasksOfMember(indFilteredTasks, m.name);
      const mDone = mAll.filter((t) => getLifecycle(t) === "completed");
      const mActive = mAll.filter((t) => getLifecycle(t) === "active");
      const mPending = mAll.filter((t) => getLifecycle(t) === "pending");
      const mOnTimeElig = mDone.filter((t) => t.is_on_time_completed !== null && t.is_on_time_completed !== undefined);
      const mOnTime = mOnTimeElig.filter((t) => t.is_on_time_completed === true);

      const mBugs = tasksOfMember(bugs, m.name);
      const mPickupVals = mBugs.map((b) => b.qc_pickup_minutes).filter((v): v is number => typeof v === "number");
      const mMet = mBugs.filter((b) => b.sla_status === "met");
      const mBreach = mBugs.filter((b) => b.sla_status === "breached");
      const mSlaEval = mMet.length + mBreach.length;
      const mPendingQc = mBugs.filter((b) => Boolean(b.pending_qc_intake));
      const mPendingAgingVals = mPendingQc.map((b) => b.pending_intake_aging_minutes).filter((v): v is number => typeof v === "number");

      return {
        name: m.name,
        code: m.code,
        shortName: m.name.split(" ").slice(-2).join(" "),
        assigned: mAll,
        completed: mDone,
        active: mActive,
        pending: mPending,
        onTimeEligible: mOnTimeElig,
        onTime: mOnTime,
        completionRate: pctNum(mDone.length, mAll.length),
        onTimeRate: mOnTimeElig.length ? pctNum(mOnTime.length, mOnTimeElig.length) : null,
        avgIntake: mPickupVals.length ? avgOf(mPickupVals) : null,
        medIntake: mPickupVals.length ? medianOf(mPickupVals) : null,
        intakeN: mPickupVals.length,
        slaRate: mSlaEval > 0 ? pctNum(mMet.length, mSlaEval) : null,
        slaEvalN: mSlaEval,
        pendingAgingAvg: mPendingAgingVals.length ? avgOf(mPendingAgingVals) : null,
        pendingQcCount: mPendingQc.length,
        bugTasks: mBugs,
      };
    });
  }, [indMemberList, indFilteredTasks, bugs, isTeam]);

  const missingBugsAll = bugs.filter((b) => b.missing_fields.length > 0);
  const pendingApproval = tasks.filter((t) => isOpen(t) && (t.status === 3 || t.status === 6));

  // #2 scope: Phát sinh trong kỳ vs Backlog hiện tại
  const workTypeList = workTypeScope === "period" ? tasks : allTasks.filter((t) => isOpen(t));

  return (
    <div className="qc-analytics-suite">
      <div className="an-sec-nav" role="tablist" aria-label="Nhóm biểu đồ phân tích">
        <button type="button" className={`an-sec-pill${section === "all" ? " active" : ""}`} onClick={() => setSection("all")}>
          Tất cả (21 biểu đồ)
        </button>
        <button type="button" className={`an-sec-pill${section === "overview" ? " active" : ""}`} onClick={() => setSection("overview")}>
          1. Tổng quan QC (#1–#2)
        </button>
        <button type="button" className={`an-sec-pill${section === "bugs" ? " active" : ""}`} onClick={() => setSection("bugs")}>
          2. Quản lý Bug (#3–#11)
        </button>
        <button type="button" className={`an-sec-pill${section === "fn_rel" ? " active" : ""}`} onClick={() => setSection("fn_rel")}>
          3. Function &amp; Release (#12–#15)
        </button>
        <button type="button" className={`an-sec-pill${section === "individual" ? " active" : ""}`} onClick={() => setSection("individual")}>
          4. Hiệu suất cá nhân (#16–#21)
        </button>
      </div>

      {/* ==================== 1.1 TEAM OVERVIEW ==================== */}
      {showSec("overview") && (
        <section className="an-section">
          <div className="an-sec-title">1. Team Overview — Tổng quan hoạt động QC</div>

          <div className="an-kpi-7">
            <div className="an-kpi-mini" style={{ "--ak-c": "#3b82f6" } as CSSProperties} onClick={() => onDrillDown(`Active Workload (${overviewKpis.active.length})`, overviewKpis.active)}>
              <div className="an-kpi-mini-lbl">Active Workload</div>
              <div className="an-kpi-mini-val">{overviewKpis.active.length}</div>
              <div className="an-kpi-mini-sub">Chưa xong thuộc QC</div>
            </div>
            <div className="an-kpi-mini" style={{ "--ak-c": "#6366f1" } as CSSProperties} onClick={() => onDrillDown(`New Tasks Assigned (${overviewKpis.newAssigned.length})`, overviewKpis.newAssigned)}>
              <div className="an-kpi-mini-lbl">New Tasks Assigned</div>
              <div className="an-kpi-mini-val">{overviewKpis.newAssigned.length}</div>
              <div className="an-kpi-mini-sub">COUNT DISTINCT kỳ lọc</div>
            </div>
            <div className="an-kpi-mini" style={{ "--ak-c": "#10b981" } as CSSProperties} onClick={() => onDrillDown(`Completed Tasks (${overviewKpis.completed.length})`, overviewKpis.completed)}>
              <div className="an-kpi-mini-lbl">Completed Tasks</div>
              <div className="an-kpi-mini-val">{overviewKpis.completed.length}</div>
              <div className="an-kpi-mini-sub">Không gồm task hủy</div>
            </div>
            <div className="an-kpi-mini" style={{ "--ak-c": "#dc2626" } as CSSProperties} onClick={() => onDrillDown(`Overdue Tasks (${overviewKpis.overdue.length})`, overviewKpis.overdue)}>
              <div className="an-kpi-mini-lbl">Overdue Tasks</div>
              <div className="an-kpi-mini-val">{overviewKpis.overdue.length}</div>
              <div className="an-kpi-mini-sub">Chưa xong &gt; deadline</div>
            </div>
            <div className="an-kpi-mini" style={{ "--ak-c": "#f59e0b" } as CSSProperties} onClick={() => onDrillDown(`Tasks Due Soon 24h (${overviewKpis.dueSoon.length})`, overviewKpis.dueSoon)}>
              <div className="an-kpi-mini-lbl">Tasks Due Soon</div>
              <div className="an-kpi-mini-val">{overviewKpis.dueSoon.length}</div>
              <div className="an-kpi-mini-sub">Hạn trong 24 giờ tới</div>
            </div>
            <div className="an-kpi-mini" style={{ "--ak-c": "#059669" } as CSSProperties} onClick={() => onDrillDown(`Hoàn thành đúng hạn (${overviewKpis.onTimeDone.length})`, overviewKpis.onTimeDone)}>
              <div className="an-kpi-mini-lbl">On-time Rate</div>
              <div className="an-kpi-mini-val">
                {overviewKpis.onTimeEligible.length > 0 ? `${pctNum(overviewKpis.onTimeDone.length, overviewKpis.onTimeEligible.length)}%` : "—"}
              </div>
              <div className="an-kpi-mini-sub">
                {overviewKpis.onTimeEligible.length > 0 ? `${overviewKpis.onTimeDone.length}/${overviewKpis.onTimeEligible.length} có deadline` : "Thiếu completed_at"}
              </div>
            </div>
            <div className="an-kpi-mini" style={{ "--ak-c": "#8b5cf6" } as CSSProperties} onClick={() => onDrillDown(`Pending Tasks (${overviewKpis.pending.length})`, overviewKpis.pending)}>
              <div className="an-kpi-mini-lbl">Pending Tasks</div>
              <div className="an-kpi-mini-val">{overviewKpis.pending.length}</div>
              <div className="an-kpi-mini-sub">Mới / Tạm ngưng / Chờ duyệt</div>
            </div>
          </div>

          <div className="an-grid-overview">
            <div className="card" style={{ marginBottom: 0 }}>
              <ChartCardHead
                num={1}
                title="Xu hướng khối lượng công việc QC theo tuần"
                info="Assigned đếm task duy nhất theo tuần được giao QC (qc_assigned_at / created_at). Completed đếm task duy nhất theo tuần hoàn thành thực tế (completed_at). Backlog tính lũy kế = tồn đầu kỳ + giao mới - hoàn thành - hủy."
              />
              <SvgLineChart
                labels={weeklyWorkload.map((w) => w.label)}
                series={[
                  { key: "asg", label: "Assigned", color: "#3b82f6", values: weeklyWorkload.map((w) => w.assigned.length), tasksPerPoint: weeklyWorkload.map((w) => w.assigned) },
                  { key: "done", label: "Completed (completed_at)", color: "#10b981", values: weeklyWorkload.map((w) => w.completed.length), tasksPerPoint: weeklyWorkload.map((w) => w.completed) },
                  { key: "bl", label: "Backlog lũy kế", color: "#f59e0b", values: weeklyWorkload.map((w) => w.backlog) },
                ]}
                onPointClick={onDrillDown}
              />
            </div>

            <div className="card" style={{ marginBottom: 0 }}>
              <ChartCardHead
                num={2}
                title="Cơ cấu công việc theo loại"
                info="Phân bổ Bug, Task Function, Release Function theo COUNT DISTINCT task_id. Chọn chế độ để xem rõ cơ cấu phát sinh trong kỳ lọc hoặc backlog hiện tại đang mở."
                right={
                  <div className="row" style={{ gap: 4 }}>
                    <button type="button" className={`sm${workTypeScope === "period" ? " primary" : ""}`} onClick={() => setWorkTypeScope("period")} style={{ padding: "2px 7px", fontSize: 11 }}>
                      Phát sinh trong kỳ
                    </button>
                    <button type="button" className={`sm${workTypeScope === "backlog" ? " primary" : ""}`} onClick={() => setWorkTypeScope("backlog")} style={{ padding: "2px 7px", fontSize: 11 }}>
                      Backlog hiện tại
                    </button>
                  </div>
                }
              />
              <InteractiveDonut
                total={workTypeList.length}
                unit="task"
                slices={[
                  { label: "Bug", value: workTypeList.filter((t) => t.kind === "bug").length, color: "#3b82f6", tasks: workTypeList.filter((t) => t.kind === "bug") },
                  { label: "Task Function", value: workTypeList.filter((t) => t.kind === "function").length, color: "#7c3aed", tasks: workTypeList.filter((t) => t.kind === "function") },
                  { label: "Release Function", value: workTypeList.filter((t) => t.kind === "release").length, color: "#f59e0b", tasks: workTypeList.filter((t) => t.kind === "release") },
                ]}
                onSliceClick={onDrillDown}
              />
            </div>

            <div className="card" style={{ marginBottom: 0 }}>
              <div className="card-title" style={{ fontSize: 13.5, marginBottom: 10 }}>Cần Chú Ý</div>
              <div className="an-alert-2x2">
                <div className="an-alert-box" style={{ "--ab-c": "#dc2626" } as CSSProperties} onClick={() => onDrillDown(`Bug thiếu thông tin (${missingBugsAll.length})`, missingBugsAll)}>
                  <div className="an-alert-lbl">Bug thiếu thông tin</div>
                  <div className="an-alert-val">{pctNum(missingBugsAll.length, bugs.length)}%</div>
                  <div className="an-alert-sub">{missingBugsAll.length}/{bugs.length} bug</div>
                </div>
                <div className="an-alert-box" style={{ "--ab-c": "#f59e0b" } as CSSProperties} onClick={() => onDrillDown(`Overdue Tasks (${overviewKpis.overdue.length})`, overviewKpis.overdue)}>
                  <div className="an-alert-lbl">Task trễ hạn</div>
                  <div className="an-alert-val">{overviewKpis.overdue.length}</div>
                  <div className="an-alert-sub">Chưa xong quá deadline</div>
                </div>
                <div className="an-alert-box" style={{ "--ab-c": bugStats.slaEvaluated > 0 && bugStats.slaCompliancePct < 85 ? "#dc2626" : "#10b981" } as CSSProperties} onClick={() => onDrillDown(`Bug vi phạm SLA P1–P4 (${bugStats.breached.length})`, bugStats.breached)}>
                  <div className="an-alert-lbl">SLA Compliance (P1–P4)</div>
                  <div className="an-alert-val">{bugStats.slaEvaluated > 0 ? `${bugStats.slaCompliancePct}%` : "—"}</div>
                  <div className="an-alert-sub">
                    {bugStats.slaEvaluated > 0 ? `${bugStats.met.length}/${bugStats.slaEvaluated} đã đến hạn` : "Chưa có bug đến hạn SLA"}
                  </div>
                </div>
                <div className="an-alert-box" style={{ "--ab-c": "#7c3aed" } as CSSProperties} onClick={() => onDrillDown(`Task chờ duyệt (${pendingApproval.length})`, pendingApproval)}>
                  <div className="an-alert-lbl">Task chờ duyệt</div>
                  <div className="an-alert-val">{pendingApproval.length}</div>
                  <div className="an-alert-sub">Chờ QC / Pending Intake: {bugStats.pendingQcBugs.length}</div>
                </div>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* ==================== 1.2 BUG MANAGEMENT (#3 - #11) ==================== */}
      {showSec("bugs") && (
        <section className="an-section">
          <div className="an-sec-title">2. Bug Management — Tiếp nhận, SLA (P1–P4), Chất lượng &amp; Bottleneck</div>

          <div className="an-grid-3">
            {/* #3 — KHÔNG còn đường SLA 30 phút */}
            <div className="card" style={{ marginBottom: 0 }}>
              <ChartCardHead
                num={3}
                title="Thời gian tiếp nhận Bug trung bình theo tuần"
                info="Tách biệt Average QC Pickup Time (dev_assigned_at - qc_assigned_at) và Average End-to-end Intake Time (dev_assigned_at - created_at) theo tuần cohort qc_assigned_at. Chỉ tính trên Bug đã chuyển Dev và đủ timestamp hợp lệ. Không áp một đường SLA cố định cho mọi severity."
              />
              <SvgLineChart
                labels={weeklyBugCohort.map((w) => w.label)}
                unit="p"
                series={[
                  {
                    key: "qcPickup",
                    label: "QC Pickup Time (p)",
                    color: "#3b82f6",
                    values: weeklyBugCohort.map((w) => {
                      const vals = w.bugs.map((b) => b.qc_pickup_minutes).filter((v): v is number => typeof v === "number");
                      return vals.length ? avgOf(vals) : null;
                    }),
                    tasksPerPoint: weeklyBugCohort.map((w) => w.bugs.filter((b) => typeof b.qc_pickup_minutes === "number")),
                  },
                  {
                    key: "e2e",
                    label: "End-to-end Intake (p)",
                    color: "#7c3aed",
                    values: weeklyBugCohort.map((w) => {
                      const vals = w.bugs.map((b) => b.e2e_intake_minutes).filter((v): v is number => typeof v === "number");
                      return vals.length ? avgOf(vals) : null;
                    }),
                    tasksPerPoint: weeklyBugCohort.map((w) => w.bugs.filter((b) => typeof b.e2e_intake_minutes === "number")),
                  },
                ]}
                onPointClick={onDrillDown}
              />
            </div>

            {/* #4 — 4 trạng thái chuẩn theo SLA P1–P4 */}
            <div className="card" style={{ marginBottom: 0 }}>
              <ChartCardHead
                num={4}
                title="Tình trạng tuân thủ SLA tiếp nhận Bug (P1–P4)"
                info="Đánh giá theo SLA riêng từng severity: P1 < 2h, P2 < 8h, P3 24–48h (từ created_at), P4 theo deadline QC handoff thống nhất. SLA Compliance = Đạt SLA / (Đạt SLA + Vi phạm SLA). At Risk là ngưỡng cảnh báo cấu hình ≥ 80%."
              />
              <HorizontalBarChart
                maxVal={Math.max(1, bugStats.met.length, bugStats.breached.length, bugStats.inSla.length, bugStats.atRisk.length)}
                rows={[
                  { id: "met", label: "Đạt SLA", value: bugStats.met.length, displayValue: `${bugStats.met.length}`, color: "#10b981", detail: `Đã chuyển Dev đúng SLA P1–P4. SLA Compliance = ${bugStats.slaEvaluated > 0 ? `${bugStats.slaCompliancePct}% (${bugStats.met.length}/${bugStats.slaEvaluated})` : "chưa có mẫu"}.`, tasks: bugStats.met },
                  { id: "breach", label: "Vi phạm SLA", value: bugStats.breached.length, displayValue: `${bugStats.breached.length}`, color: "#dc2626", detail: `Chuyển Dev trễ hoặc đang chờ QC quá hạn SLA P1–P4.`, tasks: bugStats.breached },
                  { id: "risk", label: "At Risk (≥ 80% SLA)", value: bugStats.atRisk.length, displayValue: `${bugStats.atRisk.length}`, color: "#f59e0b", detail: `Đang chờ QC chuyển Dev và đã dùng ≥ 80% thời gian SLA (chưa tính vào mẫu số Compliance).`, tasks: bugStats.atRisk },
                  { id: "insla", label: "Đang trong SLA (< 80%)", value: bugStats.inSla.length, displayValue: `${bugStats.inSla.length}`, color: "#3b82f6", detail: `Đang chờ QC chuyển Dev trong vùng an toàn (chưa tính vào mẫu số Compliance).`, tasks: bugStats.inSla },
                  ...(bugStats.noSevOrTarget.length > 0
                    ? [{ id: "nosla", label: "Chưa có Severity / SLA P4", value: bugStats.noSevOrTarget.length, displayValue: `${bugStats.noSevOrTarget.length}`, color: "#94a3b8", detail: `Bug chưa điền Severity hoặc P4 chưa có trường qc_handoff_deadline riêng.`, tasks: bugStats.noSevOrTarget }]
                    : []),
                ]}
                onBarClick={onDrillDown}
              />
            </div>

            {/* #5 — SLA Consumption theo từng Severity (KHÔNG gộp thành 1 SLA Target chung) */}
            <div className="card" style={{ marginBottom: 0 }}>
              <ChartCardHead
                num={5}
                title="Mức độ sử dụng thời gian SLA theo Severity"
                info="SLA Consumption = (handoff_time hoặc now - SLA_start_time) / SLA_target × 100%, hiển thị tách biệt theo từng mức P1, P2, P3, P4. Vạch vàng là ngưỡng cảnh báo At Risk 80%."
              />
              <div style={{ display: "flex", flexDirection: "column", gap: 9 }}>
                {bugStats.bySeverity.map((row) => {
                  const pct = row.avgCons ?? 0;
                  const barColor = row.measuredN === 0 ? "#94a3b8" : pct < 80 ? "#10b981" : pct <= 100 ? "#f59e0b" : "#dc2626";
                  return (
                    <div
                      key={row.tier}
                      className="sla-prog-row"
                      style={{ cursor: row.tasks.length > 0 ? "pointer" : "default" }}
                      onClick={() => row.tasks.length > 0 && onDrillDown(`${row.label} (${row.tasks.length})`, row.tasks)}
                    >
                      <div className="legend-row" style={{ fontSize: 12, marginBottom: 4 }}>
                        <span><strong>{row.label}</strong> <span className="muted">(N={row.tasks.length})</span></span>
                        <strong style={{ color: barColor }}>
                          {row.tier === "P4"
                            ? "Chưa có qc_handoff_deadline"
                            : row.measuredN > 0
                              ? `TB ${row.avgCons}% (N đo=${row.measuredN})`
                              : "Chưa có mẫu đo"}
                        </strong>
                      </div>
                      <div className="sla-prog-track">
                        <div className="sla-prog-fill" style={{ width: `${Math.min(100, pct)}%`, background: barColor }} />
                        <div className="sla-prog-mark" style={{ left: "80%" }} title="Ngưỡng cảnh báo At Risk 80%" />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="an-grid-3" style={{ marginTop: 12 }}>
            {/* #6 */}
            <div className="card" style={{ marginBottom: 0 }}>
              <ChartCardHead
                num={6}
                title="Tình trạng đầy đủ thông tin Bug"
                info="Complete / Missing Information Rate chuẩn hóa 100% trên tổng Bug QC tiếp nhận. Mỗi Bug thiếu nhiều trường chỉ tính 1 lần ở tỷ lệ thiếu thông tin (thể hiện chất lượng đầu vào, không mặc định quy lỗi cá nhân QC)."
              />
              <StackedHBarChart
                normalize100
                unit="bug"
                legend={[
                  { key: "ok", label: "Đủ thông tin", color: "#10b981" },
                  { key: "miss", label: "Thiếu thông tin", color: "#f59e0b" },
                ]}
                rows={[
                  {
                    id: "__team__",
                    label: isTeam ? "Toàn Team QC" : (currentUserName || "Cá nhân"),
                    isTeamTotal: true,
                    total: bugs.length,
                    segments: [
                      { key: "ok", label: "Đủ thông tin", value: bugs.length - missingBugsAll.length, color: "#10b981", tasks: bugs.filter((b) => b.missing_fields.length === 0) },
                      { key: "miss", label: "Thiếu thông tin", value: missingBugsAll.length, color: "#f59e0b", tasks: missingBugsAll },
                    ],
                  },
                ]}
                onSegClick={onDrillDown}
              />
              <div className="muted" style={{ fontSize: 11, marginTop: 6 }}>
                Checklist đang kiểm từ Haraworks: Khách hàng, Ứng dụng, Nền tảng, Phân loại, Độ nghiêm trọng. Các trường SOP khác (Thiết bị, Phiên bản app Mobile, Mã người dùng, Evidence) cần bổ sung parser nội dung/cấu hình.
              </div>
            </div>

            {/* #7 */}
            <div className="card" style={{ marginBottom: 0 }}>
              <ChartCardHead
                num={7}
                title="Các trường thông tin Bug thường bị thiếu"
                info="Số Bug thiếu từng trường riêng lẻ (1 Bug thiếu nhiều trường có thể xuất hiện ở nhiều thanh). Nhấn thanh để mở đúng danh sách Bug thiếu trường đó."
              />
              <HorizontalBarChart
                maxVal={Math.max(1, ...bugStats.missingByField.map((f) => f.count))}
                rows={bugStats.missingByField.map((f) => ({
                  id: f.field,
                  label: f.field,
                  value: f.count,
                  displayValue: `${f.count} (${pctStr(f.count, bugs.length)})`,
                  color: f.count > 0 ? "#8b5cf6" : "#10b981",
                  detail: `${f.count} / ${bugs.length} bug đang thiếu trường "${f.field}".`,
                  tasks: f.tasks,
                }))}
                onBarClick={onDrillDown}
              />
            </div>

            {/* #8 — Cohort theo qc_assigned_at */}
            <div className="card" style={{ marginBottom: 0 }}>
              <ChartCardHead
                num={8}
                title="Xu hướng Bug thiếu thông tin theo tuần"
                info="Missing Information Rate (%) theo tuần, nhóm cohort theo thời điểm qc_assigned_at (không dùng created_at)."
              />
              <SvgLineChart
                labels={weeklyBugCohort.map((w) => w.label)}
                unit="%"
                series={[
                  {
                    key: "missRate",
                    label: "Missing Info Rate (%)",
                    color: "#f59e0b",
                    values: weeklyBugCohort.map((w) => pctNum(w.bugs.filter((b) => b.missing_fields.length > 0).length, w.bugs.length)),
                    tasksPerPoint: weeklyBugCohort.map((w) => w.bugs.filter((b) => b.missing_fields.length > 0)),
                  },
                ]}
                onPointClick={onDrillDown}
              />
            </div>
          </div>

          <div className="an-grid-3" style={{ marginTop: 12 }}>
            {/* #9 */}
            <div className="card" style={{ marginBottom: 0 }}>
              <ChartCardHead
                num={9}
                title="Số lượng Bug theo giai đoạn quy trình"
                info="Backlog Bug đang mở tại từng stage hiện tại: CX, QC, Dev, Release (đã loại trừ task Hoàn thành và task Hủy/Đóng)."
              />
              <HorizontalBarChart
                maxVal={Math.max(1, ...bugStats.byStage.map((s) => s.currentTasks.length))}
                rows={bugStats.byStage.map((s) => ({
                  id: s.stage,
                  label: `Chờ ${s.stage}`,
                  value: s.currentTasks.length,
                  displayValue: `${s.currentTasks.length} bug`,
                  color: s.stage === "CX" ? "#f59e0b" : s.stage === "QC" ? "#7c3aed" : s.stage === "Dev" ? "#3b82f6" : "#10b981",
                  detail: `${s.currentTasks.length} bug đang ở giai đoạn ${s.stage} · Aging TB: ${s.avgCurrentH}h.`,
                  tasks: s.currentTasks,
                }))}
                onBarClick={onDrillDown}
              />
            </div>

            {/* #10 — Phân biệt Waiting Aging (hiện tại) vs Accumulated Waiting Duration (tích lũy theo snapshot history) */}
            <div className="card" style={{ marginBottom: 0 }}>
              <ChartCardHead
                num={10}
                title="Thời gian chờ theo bộ phận phụ trách"
                info="So sánh Average và Median thời gian chờ (giờ) theo CX, QC, Dev, Release từ lịch sử BugSnapshot. Cho phép chuyển đổi giữa Waiting Aging (đang chờ hiện tại) và Accumulated Waiting (tổng thời gian chờ tích lũy qua các lần chuyển trạng thái). Blocked Duration chưa có event log riêng."
                right={
                  <div className="row" style={{ gap: 4 }}>
                    <button type="button" className={`sm${waitMode === "current" ? " primary" : ""}`} onClick={() => setWaitMode("current")} style={{ padding: "2px 6px", fontSize: 10.5 }}>
                      Hiện tại (Aging)
                    </button>
                    <button type="button" className={`sm${waitMode === "accumulated" ? " primary" : ""}`} onClick={() => setWaitMode("accumulated")} style={{ padding: "2px 6px", fontSize: 10.5 }}>
                      Tích lũy (History)
                    </button>
                  </div>
                }
              />
              <VerticalColumnChart
                unit="h"
                legend={[
                  { key: "avg", label: "TB (giờ)", color: "#3b82f6" },
                  { key: "med", label: "Trung vị (giờ)", color: "#7c3aed" },
                ]}
                groups={bugStats.byStage.map((s) => ({
                  id: s.stage,
                  label: s.stage,
                  bars:
                    waitMode === "current"
                      ? [
                          { key: "avg", label: "Aging TB", value: s.avgCurrentH, color: "#3b82f6", tasks: s.currentTasks },
                          { key: "med", label: "Aging Trung vị", value: s.medCurrentH, color: "#7c3aed", tasks: s.currentTasks },
                        ]
                      : [
                          { key: "avg", label: "Tích lũy TB", value: s.avgAccumH, color: "#3b82f6", tasks: s.accumTasks },
                          { key: "med", label: "Tích lũy Trung vị", value: s.medAccumH, color: "#7c3aed", tasks: s.accumTasks },
                        ],
                }))}
                onBarClick={onDrillDown}
              />
            </div>

            {/* #11 */}
            <div className="card" style={{ marginBottom: 0 }}>
              <ChartCardHead
                num={11}
                title="Phân bố thời gian chờ theo giai đoạn"
                info="Phân bố Bug đang mở theo các bucket Waiting Aging (<4h, 4–24h, 1–3 ngày, >3 ngày) tính từ thời điểm bắt đầu giai đoạn chờ hiện tại trong lịch sử snapshot."
              />
              <VerticalColumnChart
                stacked
                unit=" bug"
                legend={[
                  { key: "lt4", label: "< 4h", color: "#10b981" },
                  { key: "4_24", label: "4–24h", color: "#3b82f6" },
                  { key: "1_3d", label: "1–3 ngày", color: "#f59e0b" },
                  { key: "gt3d", label: "> 3 ngày", color: "#dc2626" },
                ]}
                groups={bugStats.byStage.map((s) => ({
                  id: s.stage,
                  label: s.stage,
                  bars: [
                    { key: "lt4", label: "< 4h", value: s.buckets.bLt4.length, color: "#10b981", tasks: s.buckets.bLt4 },
                    { key: "4_24", label: "4–24h", value: s.buckets.b4_24.length, color: "#3b82f6", tasks: s.buckets.b4_24 },
                    { key: "1_3d", label: "1–3 ngày", value: s.buckets.b1_3d.length, color: "#f59e0b", tasks: s.buckets.b1_3d },
                    { key: "gt3d", label: "> 3 ngày", value: s.buckets.bGt3d.length, color: "#dc2626", tasks: s.buckets.bGt3d },
                  ],
                }))}
                onBarClick={onDrillDown}
              />
            </div>
          </div>
        </section>
      )}

      {/* ==================== 1.3 FUNCTION & RELEASE (#12 - #15) ==================== */}
      {showSec("fn_rel") && (
        <section className="an-section">
          <div className="an-sec-title">3. Function &amp; Release Management — Tiến độ &amp; Thời gian chờ</div>

          <div className="grid-2" style={{ marginBottom: 12 }}>
            {/* #12 */}
            <div className="card" style={{ marginBottom: 0 }}>
              <ChartCardHead
                num={12}
                title="Tiến độ xử lý Task Function"
                info="COUNT DISTINCT Task Function theo trạng thái vòng đời: Đã hoàn thành, Đang xử lý (Active), Đang chờ (Pending). Đã loại trừ task hủy/đóng không hoàn thành."
              />
              <StackedHBarChart
                normalize100={false}
                unit="task"
                legend={[
                  { key: "done", label: "Đã hoàn thành", color: "#10b981" },
                  { key: "active", label: "Đang xử lý", color: "#3b82f6" },
                  { key: "wait", label: "Đang chờ", color: "#f59e0b" },
                ]}
                rows={[
                  {
                    id: "__team__",
                    label: isTeam ? "Toàn Team QC" : (currentUserName || "Cá nhân"),
                    isTeamTotal: true,
                    total: fns.length,
                    segments: [
                      { key: "done", label: "Đã hoàn thành", value: fns.filter((t) => getLifecycle(t) === "completed").length, color: "#10b981", tasks: fns.filter((t) => getLifecycle(t) === "completed") },
                      { key: "active", label: "Đang xử lý", value: fns.filter((t) => getLifecycle(t) === "active").length, color: "#3b82f6", tasks: fns.filter((t) => getLifecycle(t) === "active") },
                      { key: "wait", label: "Đang chờ", value: fns.filter((t) => getLifecycle(t) === "pending").length, color: "#f59e0b", tasks: fns.filter((t) => getLifecycle(t) === "pending") },
                    ],
                  },
                ]}
                onSegClick={onDrillDown}
              />
            </div>

            {/* #13 */}
            <div className="card" style={{ marginBottom: 0 }}>
              <ChartCardHead
                num={13}
                title="Tỷ lệ hoàn thành Task Function đúng hạn"
                info="On-time Rate = Task Function hoàn thành đúng hạn / Task Function hoàn thành có deadline hợp lệ & completed_at xác thực. Không dùng updated_at để thay thế completed_at."
              />
              {(() => {
                const fnElig = fns.filter((t) => t.is_on_time_completed !== null && t.is_on_time_completed !== undefined);
                if (fnElig.length === 0) {
                  return (
                    <DataGapNotice
                      title="Chưa đủ timestamp completed_at cho Task Function"
                      missingEvents="status_history / completed_at khi Task Function chuyển sang status=5 (hiện source_passages chỉ lưu updated_at)."
                    />
                  );
                }
                const onTime = fnElig.filter((t) => t.is_on_time_completed === true);
                const late = fnElig.filter((t) => t.is_on_time_completed === false);
                return (
                  <InteractiveDonut
                    total={fnElig.length}
                    unit="function"
                    slices={[
                      { label: "Hoàn thành đúng hạn", value: onTime.length, color: "#10b981", tasks: onTime },
                      { label: "Hoàn thành trễ hạn", value: late.length, color: "#dc2626", tasks: late },
                    ]}
                    onSliceClick={onDrillDown}
                  />
                );
              })()}
            </div>
          </div>

          <div className="grid-2">
            {/* #14 */}
            <div className="card" style={{ marginBottom: 0 }}>
              <ChartCardHead
                num={14}
                title="Tình trạng Task Release Function"
                info="Phân bổ COUNT DISTINCT Task Release Function: Đã hoàn thành, Đang chờ build/duyệt và Đang xử lý/chưa xong."
              />
              <StackedHBarChart
                normalize100
                unit="release"
                legend={[
                  { key: "done", label: "Đã hoàn thành", color: "#10b981" },
                  { key: "wait", label: "Đang chờ", color: "#f59e0b" },
                  { key: "open", label: "Đang thực hiện", color: "#3b82f6" },
                ]}
                rows={[
                  {
                    id: "__rel__",
                    label: "Release Function",
                    isTeamTotal: true,
                    total: rels.length,
                    segments: [
                      { key: "done", label: "Đã hoàn thành", value: rels.filter((r) => getLifecycle(r) === "completed").length, color: "#10b981", tasks: rels.filter((r) => getLifecycle(r) === "completed") },
                      { key: "wait", label: "Đang chờ", value: rels.filter((r) => getLifecycle(r) === "pending").length, color: "#f59e0b", tasks: rels.filter((r) => getLifecycle(r) === "pending") },
                      { key: "open", label: "Đang thực hiện", value: rels.filter((r) => getLifecycle(r) === "active").length, color: "#3b82f6", tasks: rels.filter((r) => getLifecycle(r) === "active") },
                    ],
                  },
                ]}
                onSegClick={onDrillDown}
              />
            </div>

            {/* #15 — Đánh dấu trung thực thiếu release_wait_started_at / completed_at */}
            <div className="card" style={{ marginBottom: 0 }}>
              <ChartCardHead
                num={15}
                title="Thời gian chờ Build/Release"
                info="Release Waiting Time = thời điểm hoàn tất build/release - thời điểm bắt đầu chờ build/release."
              />
              <DataGapNotice
                title="Chưa đủ dữ liệu lịch sử sự kiện Build/Release"
                missingEvents="release_wait_started_at và release_completed_at (hiện release_build lưu trong source_passages chưa có bảng status_history)."
              />
            </div>
          </div>
        </section>
      )}

      {/* ==================== 1.4 INDIVIDUAL PERFORMANCE (#16 - #21) ==================== */}
      {showSec("individual") && (
        <section className="an-section">
          <div className="row" style={{ justifyContent: "space-between", alignItems: "center", marginBottom: 10, flexWrap: "wrap", gap: 8 }}>
            <div>
              <div className="an-sec-title" style={{ marginBottom: 2 }}>4. Individual Performance — Hiệu suất từng thành viên QC</div>
              <div className="muted" style={{ fontSize: 12 }}>
                Tính theo lịch sử assignment; không dùng điểm Performance Score tổng hợp để xếp hạng.
              </div>
            </div>
            <div className="row" style={{ gap: 8 }}>
              {isTeam && (
                <div style={{ width: 200 }}>
                  <MultiSelect
                    options={members.map((m) => ({ value: m.name, label: m.name }))}
                    value={indMembers}
                    onChange={setIndMembers}
                    placeholder="Lọc thành viên QC"
                  />
                </div>
              )}
              <div style={{ width: 180 }}>
                <MultiSelect
                  options={WORK_TYPE_OPTS}
                  value={indTypes}
                  onChange={setIndTypes}
                  placeholder="Tất cả Work Type"
                />
              </div>
            </div>
          </div>

          <div className="card" style={{ padding: "12px 14px", marginBottom: 12 }}>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Thành viên QC</th>
                    <th>Assigned (N)</th>
                    <th>Completion Rate</th>
                    <th>On-time Rate</th>
                    <th>QC Pickup (Avg / Med)</th>
                    <th>SLA Compliance (P1–P4)</th>
                    <th>Pending QC Intake</th>
                  </tr>
                </thead>
                <tbody>
                  {indMetrics.map((m) => (
                    <tr key={m.code} style={{ cursor: "pointer" }} onClick={() => onDrillDown(`${m.name} (${m.assigned.length})`, m.assigned)}>
                      <td><PersonName name={m.name} highlightQcTeam /></td>
                      <td><strong>{m.assigned.length}</strong></td>
                      <td><strong>{m.completionRate}%</strong> <span className="muted">({m.completed.length}/{m.assigned.length})</span></td>
                      <td>
                        {m.onTimeRate !== null ? (
                          <><strong>{m.onTimeRate}%</strong> <span className="muted">({m.onTime.length}/{m.onTimeEligible.length})</span></>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                      <td>
                        {m.intakeN > 0 ? `${fmtMinutes(m.avgIntake)} / ${fmtMinutes(m.medIntake)} (N=${m.intakeN})` : "—"}
                      </td>
                      <td>
                        <span className={`badge ${m.slaRate === null ? "" : m.slaRate >= 85 ? "ok" : m.slaRate >= 65 ? "warn" : "bad"}`}>
                          {m.slaRate !== null ? `${m.slaRate}% (${m.slaEvalN})` : "—"}
                        </span>
                      </td>
                      <td>
                        {m.pendingQcCount > 0 ? `${m.pendingQcCount} bug (TB ${fmtMinutes(m.pendingAgingAvg)})` : "0"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="an-grid-3">
            {/* #16 */}
            <div className="card" style={{ marginBottom: 0 }}>
              <ChartCardHead
                num={16}
                title="Khối lượng công việc theo thành viên"
                info="So sánh Assigned, Completed, Active và Pending của từng thành viên (đã loại trừ task hủy khỏi Completed/Active/Pending)."
              />
              <VerticalColumnChart
                unit=" task"
                legend={[
                  { key: "asg", label: "Assigned", color: "#6366f1" },
                  { key: "done", label: "Completed", color: "#10b981" },
                  { key: "act", label: "Active", color: "#3b82f6" },
                  { key: "pend", label: "Pending", color: "#f59e0b" },
                ]}
                groups={indMetrics.map((m) => ({
                  id: m.code,
                  label: m.shortName,
                  bars: [
                    { key: "asg", label: "Assigned", value: m.assigned.length, color: "#6366f1", tasks: m.assigned },
                    { key: "done", label: "Completed", value: m.completed.length, color: "#10b981", tasks: m.completed },
                    { key: "act", label: "Active", value: m.active.length, color: "#3b82f6", tasks: m.active },
                    { key: "pend", label: "Pending", value: m.pending.length, color: "#f59e0b", tasks: m.pending },
                  ],
                }))}
                onBarClick={onDrillDown}
              />
            </div>

            {/* #17 */}
            <div className="card" style={{ marginBottom: 0 }}>
              <ChartCardHead
                num={17}
                title="Tỷ lệ hoàn thành công việc theo thành viên"
                info="Completion Rate (%) = Completed / Assigned theo cùng cohort thành viên."
              />
              <HorizontalBarChart
                maxVal={100}
                rows={indMetrics.map((m) => ({
                  id: m.code,
                  label: m.name,
                  isPerson: true,
                  value: m.completionRate,
                  displayValue: `${m.completionRate}% (${m.completed.length}/${m.assigned.length})`,
                  color: "#3b82f6",
                  detail: `Hoàn thành ${m.completed.length} / ${m.assigned.length} task (${m.completionRate}%).`,
                  tasks: m.completed,
                }))}
                onBarClick={onDrillDown}
              />
            </div>

            {/* #18 */}
            <div className="card" style={{ marginBottom: 0 }}>
              <ChartCardHead
                num={18}
                title="Tỷ lệ hoàn thành đúng hạn theo thành viên"
                info="On-time Completion Rate (%) = hoàn thành đúng hạn / tổng task hoàn thành có deadline hợp lệ và completed_at xác thực."
              />
              <HorizontalBarChart
                maxVal={100}
                rows={indMetrics.map((m) => ({
                  id: m.code,
                  label: m.name,
                  isPerson: true,
                  value: m.onTimeRate ?? 0,
                  displayValue: m.onTimeRate !== null ? `${m.onTimeRate}% (${m.onTime.length}/${m.onTimeEligible.length})` : "Thiếu mẫu có deadline",
                  color: m.onTimeRate === null ? "#94a3b8" : m.onTimeRate >= 85 ? "#10b981" : m.onTimeRate >= 65 ? "#f59e0b" : "#dc2626",
                  detail: m.onTimeRate !== null ? `Đúng hạn ${m.onTime.length} / ${m.onTimeEligible.length} task có deadline.` : "Chưa có task hoàn thành đủ deadline + completed_at.",
                  tasks: m.onTime,
                }))}
                onBarClick={onDrillDown}
              />
            </div>
          </div>

          <div className="an-grid-3" style={{ marginTop: 12 }}>
            {/* #19 */}
            <div className="card" style={{ marginBottom: 0 }}>
              <ChartCardHead
                num={19}
                title="Thời gian tiếp nhận Bug theo thành viên"
                info="Average và Median QC Pickup Time (dev_assigned_at - qc_assigned_at, đơn vị phút), chỉ tính trên các Bug đã chuyển Dev và đủ timestamp hợp lệ."
              />
              <VerticalColumnChart
                unit="p"
                legend={[
                  { key: "avg", label: "Average (p)", color: "#3b82f6" },
                  { key: "med", label: "Median (p)", color: "#7c3aed" },
                ]}
                groups={indMetrics.map((m) => ({
                  id: m.code,
                  label: m.shortName,
                  bars: [
                    { key: "avg", label: "Average QC Pickup", value: m.avgIntake ?? 0, color: "#3b82f6", tasks: m.bugTasks },
                    { key: "med", label: "Median QC Pickup", value: m.medIntake ?? 0, color: "#7c3aed", tasks: m.bugTasks },
                  ],
                }))}
                onBarClick={onDrillDown}
              />
            </div>

            {/* #20 */}
            <div className="card" style={{ marginBottom: 0 }}>
              <ChartCardHead
                num={20}
                title="Tỷ lệ tuân thủ SLA Bug theo thành viên"
                info="Bug Intake SLA Compliance (%) theo chuẩn P1–P4 = Đạt SLA / (Đạt SLA + Vi phạm SLA), không tính Bug chưa đến hạn SLA."
              />
              <HorizontalBarChart
                maxVal={100}
                rows={indMetrics.map((m) => ({
                  id: m.code,
                  label: m.name,
                  isPerson: true,
                  value: m.slaRate ?? 0,
                  displayValue: m.slaRate !== null ? `${m.slaRate}% (N=${m.slaEvalN})` : "Chưa có mẫu SLA",
                  color: m.slaRate === null ? "#94a3b8" : m.slaRate >= 85 ? "#10b981" : m.slaRate >= 65 ? "#f59e0b" : "#dc2626",
                  detail: m.slaRate !== null ? `Đạt SLA P1–P4 trên ${m.slaRate}% trong ${m.slaEvalN} bug đã đến hạn đánh giá.` : "Chưa có bug có Severity P1–P3 đã đến hạn đánh giá SLA.",
                  tasks: m.bugTasks,
                }))}
                onBarClick={onDrillDown}
              />
            </div>

            {/* #21 — Đánh dấu trung thực thiếu status_history cho Function Active vs Waiting Time */}
            <div className="card" style={{ marginBottom: 0 }}>
              <ChartCardHead
                num={21}
                title="Thời gian xử lý và chờ của Task Function"
                info="Active Time (thời gian QC thực sự xử lý) và Waiting Time (thời gian chờ Dev/retest) chỉ tính khi có status_history đáng tin cậy."
              />
              <DataGapNotice
                title="Chưa đủ dữ liệu status_history cho Task Function"
                missingEvents="status_history & assignment_history (active_started_at, waiting_dev_started_at, retest_started_at, completed_at) cho qc_function_child."
              />
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
