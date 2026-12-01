"use client";

import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { api, ApiError, type BugAdditionalInfo, type User } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { formatDateBadge, getModuleColor, getProjectColor, getTeamRowVars } from "@/lib/ui-prefs";

export function statusClass(status: number | null | undefined): string {
  if (status === null || status === undefined) return "bh-st-old";
  if (status === 0) return "bh-st-new";
  if (status === 1) return "bh-st-doing";
  if (status === 2 || status === 3 || status === 6) return "bh-st-wait";
  if (status === 5) return "bh-st-done";
  if (status === 4 || status === 10 || status === 11) return "bh-st-rej";
  return "bh-st-new";
}

export function PriorityFlag({ priority, label }: { priority?: number | null; label?: string }) {
  const p = Number(priority);
  const cls = p >= 1 && p <= 2 ? "bh-pr-high" : p === 3 ? "bh-pr-mid" : "bh-pr-low";
  const tip = `Độ ưu tiên: ${label || (p >= 1 && p <= 2 ? "Ưu tiên cao" : p === 3 ? "Ưu tiên" : "Không ưu tiên")}`;
  return (
    <span className={`bh-priority ${cls}`} title={tip} aria-label={tip}>
      <svg viewBox="0 0 16 18" aria-hidden="true">
        <path d="M2 1h2v16H2V1zm3 1h9l-2 4.5L14 11H5V2z" />
      </svg>
    </span>
  );
}

function foldVi(s?: string | null): string {
  return String(s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[đĐ]/g, "d")
    .toLowerCase()
    .trim();
}

export function isCurrentUserName(text: string | null | undefined, user: User | null | undefined): boolean {
  if (!text || !user) return false;
  const f = foldVi(text.replace(/^@+/, ""));
  if (!f) return false;
  const disp = foldVi(user.display_name);
  const emp = foldVi(user.employee_code);
  const uname = foldVi(user.username);
  if (disp.length >= 3 && f.includes(disp)) return true;
  if (emp.length >= 3 && f.includes(emp)) return true;
  if (uname.length >= 3 && (f === uname || f.split(/[\s,()[\]/:;-]+/).includes(uname))) return true;
  return false;
}

export type PersonRole = "creator" | "assignee" | "approver" | "comment_author" | "neutral";

const ROLE_CLASS: Record<PersonRole, string> = {
  creator: "pn-creator",
  assignee: "pn-assignee",
  approver: "pn-approver",
  comment_author: "pn-comment-author",
  neutral: "",
};

export const QC_TEAM_MEMBERS = [
  { name: "Nguyễn Thị Tuyết Nhung", code: "SC017007" },
  { name: "Nguyễn Duy Luật", code: "SC007866" },
  { name: "Lâm Ngô Khánh", code: "SC007872" },
  { name: "Huỳnh Hiếu Nghĩa", code: "SC016771" },
] as const;

const QC_TEAM_TOKENS = QC_TEAM_MEMBERS.flatMap((m) => [foldVi(m.name), foldVi(m.code)]);

export function isQcTeamMember(text: string | null | undefined): boolean {
  const f = foldVi(text);
  if (!f) return false;
  return QC_TEAM_TOKENS.some((tok) => tok.length >= 3 && f.includes(tok));
}

export function PersonName({
  name,
  role = "neutral",
  fallback = "-",
  highlightQcTeam = false,
}: {
  name?: string | null;
  role?: PersonRole;
  fallback?: string;
  highlightQcTeam?: boolean;
}) {
  const { user } = useAuth();
  const clean = String(name || "").trim();
  if (!clean) return <span>{fallback}</span>;
  const parts = clean.split(/(\s*,\s*)/);
  const roleCls = ROLE_CLASS[role];
  return (
    <>
      {parts.map((part, idx) => {
        if (/^\s*,\s*$/.test(part)) return <span key={idx}>, </span>;
        const trimmed = part.trim();
        if (!trimmed) return null;
        const me = isCurrentUserName(trimmed, user);
        const cls = me ? "pn-me" : highlightQcTeam && isQcTeamMember(trimmed) ? "pn-qc-team" : roleCls;
        return cls ? (
          <span key={idx} className={cls}>
            {trimmed}
          </span>
        ) : (
          <span key={idx}>{trimmed}</span>
        );
      })}
    </>
  );
}

function toVnYmd(iso?: string | null): string {
  const s = String(iso || "").trim();
  if (!s) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("sv-SE", { timeZone: "Asia/Ho_Chi_Minh" });
}

function fmtDdMmYyyy(ymd: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return "";
  const [y, m, d] = ymd.split("-");
  return `${d}/${m}/${y}`;
}

export function formatDeadlineRange(planStart?: string | null, planEnd?: string | null): string {
  const s = toVnYmd(planStart);
  const e = toVnYmd(planEnd);
  if (s && e) {
    return s === e ? fmtDdMmYyyy(e) : `${fmtDdMmYyyy(s)}-${fmtDdMmYyyy(e)}`;
  }
  if (e) return fmtDdMmYyyy(e);
  if (s) return fmtDdMmYyyy(s);
  return "-";
}

export function isDeadlineTodayVn(planEnd?: string | null): boolean {
  const e = toVnYmd(planEnd);
  if (!e) return false;
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Ho_Chi_Minh" });
  return e === today;
}

export function TaskRowCard({
  moduleCode,
  teamOrProject,
  priority,
  priorityLabel,
  title,
  statusCode,
  statusLabel,
  approver,
  assignee,
  date,
  planStartAt,
  planEndAt,
  showDeadline = false,
  hideApprover = false,
  closed,
  onClick,
}: {
  moduleCode?: string;
  teamOrProject?: string;
  priority?: number | null;
  priorityLabel?: string;
  title: string;
  statusCode?: number | null;
  statusLabel?: string;
  approver?: string;
  assignee?: string;
  date?: string | null;
  planStartAt?: string | null;
  planEndAt?: string | null;
  showDeadline?: boolean;
  hideApprover?: boolean;
  closed?: boolean;
  onClick: () => void;
}) {
  const tint = getTeamRowVars(teamOrProject);
  const modColor = moduleCode ? getModuleColor(moduleCode) : "#64748b";
  const rowStyle = {
    "--row-bg": tint.bg,
    "--row-bg-dark": tint.bgDark,
    "--row-border": tint.border,
  } as CSSProperties;
  const modStyle = moduleCode
    ? ({ "--label-color": modColor, "--label-bg": `${modColor}18` } as CSSProperties)
    : undefined;
  const deadlineText = showDeadline ? formatDeadlineRange(planStartAt, planEndAt) : "";
  const dueToday = showDeadline && !closed && isDeadlineTodayVn(planEndAt);

  return (
    <article
      className={`bh-card${closed ? " is-closed" : ""}${hideApprover ? " no-approver" : ""}${showDeadline ? " has-deadline" : ""}`}
      style={rowStyle}
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onClick(); } }}
      title={teamOrProject ? `Dự án: ${teamOrProject}${closed ? " (Đã đóng)" : ""}` : undefined}
    >
      <span className="bh-mod" style={modStyle} title={moduleCode || "Chưa rõ module"}>
        {moduleCode || "-"}
      </span>
      <PriorityFlag priority={priority} label={priorityLabel} />
      <span className="bh-card-title" title={title}>{title}</span>
      <span className={`bh-st ${statusClass(statusCode)}`} title="Trạng thái">
        {statusLabel || "-"}
      </span>
      {!hideApprover && (
        <span className="bh-cell" title={`Người duyệt: ${approver || "-"}`}>
          <PersonName name={approver} role="approver" fallback="-" highlightQcTeam />
        </span>
      )}
      <span className="bh-cell" title={`Người thực hiện: ${assignee || "-"}`}>
        <PersonName name={assignee} role="assignee" fallback="-" highlightQcTeam />
      </span>
      {showDeadline ? (
        <span className="bh-cell bh-date" title={dueToday ? `Đến hạn hôm nay: ${deadlineText}` : `Hạn: ${deadlineText}`}>
          {dueToday ? (
            <span className="bh-due-today">
              <span className="bh-flame-ico" aria-hidden="true">🔥</span>
              <span>{deadlineText}</span>
            </span>
          ) : (
            deadlineText
          )}
        </span>
      ) : (
        <span className="bh-cell bh-date" title="Ngày tạo">{formatDateBadge(date) || "-"}</span>
      )}
    </article>
  );
}

type MediaItem = { url: string; name?: string; kind: string };
type HwDetail = {
  id: string;
  project_id?: string;
  project?: string;
  name: string;
  description: string;
  description_media: MediaItem[];
  status: number | null;
  status_label: string;
  closed?: boolean;
  active_status?: boolean | null;
  priority?: number | null;
  priority_label: string;
  additional_info?: BugAdditionalInfo;
  plan_end_at: string;
  created_at: string;
  updated_at: string;
  created_by: { name: string } | null;
  updated_by: { name: string } | null;
  assignee: { name: string; dept?: string } | null;
  approver: { name: string; dept?: string } | null;
  followers: { name: string }[];
  supporters: { name: string }[];
  attachments: MediaItem[];
  childs: { id: string; name: string; status_label: string; assignee: string; url: string }[];
  logs: { type: number; value: string; reason: string; at: string; by: string; info: Record<string, string> }[];
  comments: {
    total: number;
    items: {
      id: string;
      text: string;
      at: string;
      by: string;
      attachments: MediaItem[];
      media: MediaItem[];
      replies: { id: string; text: string; at: string; by: string }[];
    }[];
  };
};

type BuildCheckRes = {
  appBuilds: { id: string; title: string; status_label: string; assignee: string; date: string; url: string }[];
  functionBuilds: { id: string; title: string; status_label: string; assignee: string; date: string; url: string }[];
  total: number;
};

const LOG_TYPE: Record<number, string> = {
  1: "Tạo công việc",
  2: "Cập nhật trạng thái",
  3: "Đổi tên công việc",
  4: "Cập nhật mô tả",
  5: "Thay đổi ngày bắt đầu",
  6: "Đóng / Mở công việc",
  7: "Thay đổi người thực hiện",
  8: "Thay đổi người theo dõi",
  9: "Thêm tệp đính kèm",
  10: "Xóa tệp đính kèm",
  11: "Thay đổi độ ưu tiên",
  12: "Thay đổi dự án",
  13: "Thêm bình luận",
  14: "Thêm công việc con",
  15: "Thay đổi người duyệt",
  16: "Thay đổi người hỗ trợ",
  17: "Cập nhật thông tin bổ sung",
  18: "Phê duyệt công việc",
  19: "Gửi duyệt / Chuyển trạng thái duyệt",
  20: "Từ chối duyệt",
};

const STATUS_CODE_NAME: Record<string, string> = {
  "0": "Mới",
  "1": "Đang thực hiện",
  "2": "Tạm ngưng",
  "3": "Chờ duyệt",
  "4": "Từ chối",
  "5": "Hoàn thành",
  "6": "Cần duyệt",
  "10": "Không xử lý",
  "11": "Không thực hiện",
};

const PRIORITY_CODE_NAME: Record<string, string> = {
  "1": "Ưu tiên cao",
  "2": "Ưu tiên cao",
  "3": "Ưu tiên",
  "4": "Không ưu tiên",
};

function formatLogDetail(l: { type: number; value: string; reason: string; info: Record<string, string> }): string {
  const clean = (v?: string | null) => {
    const s = String(v ?? "").trim();
    return !s || s.toLowerCase() === "null" || s.toLowerCase() === "undefined" ? "" : s;
  };
  const info = l.info && typeof l.info === "object" ? l.info : {};
  let action = LOG_TYPE[l.type] || `Cập nhật công việc (mã ${l.type})`;
  const parts: string[] = [];

  if (l.type === 9 && clean(info.Priority)) {
    action = "Thay đổi độ ưu tiên";
  } else if (l.type === 17 && (clean(info.StartPlan) || clean(info.EndPlan))) {
    action = "Thay đổi kế hoạch / hạn thực hiện";
  }

  const val = clean(l.value);
  if (val) {
    if (l.type === 2 && STATUS_CODE_NAME[val]) {
      parts.push(STATUS_CODE_NAME[val]);
    } else if (l.type === 6) {
      if (val.toLowerCase() === "true") parts.push("Đã đóng công việc");
      else if (val.toLowerCase() === "false") parts.push("Mở lại công việc");
      else parts.push(val);
    } else {
      parts.push(val);
    }
  }

  if (info.StartPlan || info.EndPlan) {
    const sp = clean(info.StartPlan);
    const ep = clean(info.EndPlan);
    if (sp && ep) parts.push(`${sp} → ${ep}`);
    else if (sp) parts.push(`Bắt đầu: ${sp}`);
    else if (ep) parts.push(`Hạn: ${ep}`);
  }

  for (const [k, rawV] of Object.entries(info)) {
    if (k === "StartPlan" || k === "EndPlan" || k === "NoteReason") continue;
    const v = clean(rawV);
    if (!v) continue;
    if (k === "Priority" && PRIORITY_CODE_NAME[v]) {
      parts.push(PRIORITY_CODE_NAME[v]);
    } else if (k.toLowerCase().includes("status") && STATUS_CODE_NAME[v]) {
      parts.push(`${k}: ${STATUS_CODE_NAME[v]}`);
    } else {
      parts.push(`${k}: ${v}`);
    }
  }

  const noteReason = clean(info.NoteReason);
  if (noteReason) parts.push(`Ghi chú: ${noteReason}`);
  const reason = clean(l.reason);
  if (reason) parts.push(`Lý do: ${reason}`);
  return parts.length ? `${action} — ${parts.join(" · ")}` : action;
}

function highlightMeInText(text: string, user: User | null | undefined): ReactNode {
  if (!text || !user) return text;
  const candidates = [user.display_name, user.employee_code].map((x) => String(x || "").trim()).filter((x) => x.length >= 3);
  if (!candidates.length) return text;
  const escaped = candidates.map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const re = new RegExp(`(${escaped.join("|")})`, "gi");
  const chunks = text.split(re);
  if (chunks.length <= 1) return text;
  return chunks.map((chunk, i) =>
    isCurrentUserName(chunk, user) ? (
      <span key={i} className="pn-me">
        {chunk}
      </span>
    ) : (
      chunk
    ),
  );
}

function vnTime(iso?: string | null): string {
  if (!iso) return "-";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("vi-VN");
}

const DIRECT_CDN_SUFFIXES = ["hrws.cloud", "hstatic.net", "cloudfront.net", "amazonaws.com", "storage.googleapis.com"];

function isDirectCdnUrl(rawUrl: string): boolean {
  try {
    const u = new URL((rawUrl || "").trim());
    const h = u.hostname.toLowerCase();
    return u.protocol === "https:" && DIRECT_CDN_SUFFIXES.some((s) => h === s || h.endsWith("." + s));
  } catch {
    return false;
  }
}

function mediaSrcUrl(rawUrl: string): string {
  const clean = (rawUrl || "").trim();
  if (isDirectCdnUrl(clean)) {
    return clean.split("#")[0];
  }
  return `/api/v1/sources/haraworks-media?url=${encodeURIComponent(clean)}`;
}

function inferPriorityCode(label?: string | null, rawCode?: number | null): number | null {
  if (rawCode !== null && rawCode !== undefined && !Number.isNaN(Number(rawCode))) {
    return Number(rawCode);
  }
  const f = foldVi(label);
  if (!f) return null;
  if (f.includes("cao") || f.includes("high") || f.includes("critical")) return 2;
  if (f.includes("khong uu tien") || f.includes("low")) return 4;
  if (f.includes("uu tien") || f.includes("medium")) return 3;
  return null;
}

function isBugClassification(val?: string | null): boolean {
  const f = foldVi(val);
  return f === "bug" || f === "loi";
}

function formatClassification(val?: string | null): string {
  const s = String(val || "").trim();
  if (!s) return "";
  return foldVi(s) === "bug" ? "Lỗi" : s;
}

const RICH_TOKEN_RE = /(https?:\/\/[^\s<>"')\]]+)|((?:^|[\s(\[{,:;])@(?:[\p{Lu}][\p{L}\p{N}._-]*(?:\s+[\p{Lu}][\p{L}\p{N}._-]*){0,4}|[\p{L}\p{N}._-]+))/gu;

function RichText({ text }: { text?: string | null }) {
  const { user } = useAuth();
  if (!text) return null;
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let key = 0;
  RICH_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = RICH_TOKEN_RE.exec(text)) !== null) {
    const full = match[0];
    const start = match.index;
    if (start > lastIndex) {
      nodes.push(text.slice(lastIndex, start));
    }
    if (match[1]) {
      let url = match[1];
      let trail = "";
      while (url.length > 0 && /[.,;:!?]/.test(url[url.length - 1])) {
        trail = url[url.length - 1] + trail;
        url = url.slice(0, -1);
      }
      nodes.push(
        <a key={`u-${key++}`} href={url} target="_blank" rel="noopener noreferrer" className="bh-link">
          {url}
        </a>,
      );
      if (trail) nodes.push(trail);
    } else if (match[2]) {
      const atIdx = full.indexOf("@");
      const prefix = full.slice(0, atIdx);
      const mention = full.slice(atIdx);
      const isMe = isCurrentUserName(mention, user);
      if (prefix) nodes.push(prefix);
      nodes.push(
        <span key={`m-${key++}`} className={`bh-mention${isMe ? " pn-me" : ""}`}>
          {mention}
        </span>,
      );
    }
    lastIndex = start + full.length;
  }
  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return <>{nodes}</>;
}

function MediaList({ items, onPreview }: { items: MediaItem[]; onPreview: (m: MediaItem) => void }) {
  const [failedVideos, setFailedVideos] = useState<Record<string, boolean>>({});
  const seen = new Set<string>();
  const clean = (items || []).filter((m) => m && /^https?:\/\//i.test(m.url) && !seen.has(m.url) && (seen.add(m.url), true));
  if (!clean.length) return null;
  return (
    <div className="bh-media">
      {clean.map((m) => {
        const src = mediaSrcUrl(m.url);
        const direct = isDirectCdnUrl(m.url);
        if (m.kind === "image") {
          return (
            <button
              key={m.url}
              type="button"
              onClick={() => onPreview(m)}
              title={m.name || "Nhấn để xem phóng to"}
              style={{ padding: 0, border: 0, background: "transparent", cursor: "zoom-in" }}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={src} alt={m.name || "ảnh"} loading="lazy" referrerPolicy="no-referrer" />
            </button>
          );
        }
        if (m.kind === "video") {
          return (
            <div key={m.url} className="bh-video-card">
              <video
                controls
                preload="metadata"
                playsInline
                src={src}
                style={{ width: "100%", maxHeight: 340, borderRadius: 6, background: "#000", display: "block" }}
                onError={() => setFailedVideos((prev) => ({ ...prev, [m.url]: true }))}
              />
              <div className="bh-video-bar">
                <span className="muted" title={m.name || "Video"}>
                  {failedVideos[m.url]
                    ? "Link CDN video đã hết hạn hoặc bị chặn — thử mở trên Haraworks"
                    : m.name || "Video đính kèm"}
                </span>
                <div className="row" style={{ gap: 6, flexShrink: 0 }}>
                  <button type="button" className="sm" onClick={() => onPreview(m)}>
                    Phóng to
                  </button>
                  <a className="btn sm" href={src} target="_blank" rel="noopener noreferrer">
                    Mở tab mới ↗
                  </a>
                </div>
              </div>
            </div>
          );
        }
        if (m.kind === "audio") return <audio key={m.url} controls preload="metadata" src={src} style={{ width: "100%" }} />;
        if (m.kind === "pdf") {
          return (
            <div key={m.url} style={{ width: "100%", border: "1px solid var(--line)", borderRadius: 8, padding: 8, background: "var(--panel-alt)" }}>
              <div className="row" style={{ justifyContent: "space-between", marginBottom: 6 }}>
                <strong style={{ fontSize: 12 }}>PDF: {m.name || "Tài liệu PDF"}</strong>
                <div className="row" style={{ gap: 6 }}>
                  <button type="button" className="sm primary" onClick={() => onPreview(m)}>Xem toàn màn hình</button>
                  <a className="btn sm" href={src} target="_blank" rel="noopener noreferrer">Mở tab mới ↗</a>
                </div>
              </div>
              <iframe src={src} title={m.name || "PDF preview"} style={{ width: "100%", height: 260, border: "1px solid var(--line)", borderRadius: 6, background: "#fff" }} />
            </div>
          );
        }
        if (direct) {
          return (
            <a
              key={m.url}
              className="btn sm"
              href={src}
              target="_blank"
              rel="noopener noreferrer"
              title={`Mở ${m.name || "tệp đính kèm"} trong tab mới`}
            >
              📄 {m.name || "Tệp đính kèm"} ↗
            </a>
          );
        }
        return (
          <div key={m.url} className="row" style={{ gap: 4 }}>
            <button type="button" className="sm" onClick={() => onPreview(m)} title="Xem trước tệp đính kèm">
              📄 Xem trước: {m.name || "Tệp đính kèm"}
            </button>
            <a className="btn sm" href={src} target="_blank" rel="noopener noreferrer" title="Mở tab mới">
              ↗
            </a>
          </div>
        );
      })}
    </div>
  );
}

export type DrawerTask = {
  kind: "bug" | "function" | "build";
  externalId: string;
  title: string;
  moduleCode?: string;
  project?: string;
  team?: string;
  sourceTeam?: string;
  sourceFunction?: { id: string; title: string; url: string } | null;
  kindLabel?: string;
  statusCode?: number | null;
  statusLabel?: string;
  priority?: number | null;
  priorityLabel?: string;
  createdBy?: string;
  assignee?: string;
  approver?: string;
  createdAt?: string | null;
  updatedAt?: string | null;
  closed?: boolean;
  url?: string;
  fallbackDescription?: string;
  additionalInfo?: BugAdditionalInfo;
};

export function TaskDrawer({ task, onClose }: { task: DrawerTask; onClose: () => void }) {
  const router = useRouter();
  const { user } = useAuth();
  const [detail, setDetail] = useState<HwDetail | null>(null);
  const [detailErr, setDetailErr] = useState("");
  const [loading, setLoading] = useState(false);

  const [buildCheck, setBuildCheck] = useState<BuildCheckRes | null>(null);
  const [checkingBuild, setCheckingBuild] = useState(false);
  const [buildCheckErr, setBuildCheckErr] = useState("");
  const [previewItem, setPreviewItem] = useState<MediaItem | null>(null);
  const [fetchedAt, setFetchedAt] = useState<string>("");

  const allPreviewItems: MediaItem[] = (() => {
    if (!detail) return [];
    const seen = new Set<string>();
    const list: MediaItem[] = [];
    const pushAll = (arr?: MediaItem[]) => {
      for (const m of arr || []) {
        if (m && /^https?:\/\//i.test(m.url) && !seen.has(m.url)) {
          seen.add(m.url);
          list.push(m);
        }
      }
    };
    pushAll(detail.description_media);
    pushAll(detail.attachments);
    for (const c of detail.comments?.items || []) {
      pushAll(c.media);
      pushAll(c.attachments);
    }
    return list;
  })();

  const previewIndex = previewItem ? allPreviewItems.findIndex((x) => x.url === previewItem.url) : -1;
  const canStepPreview = previewIndex >= 0 && allPreviewItems.length > 1;
  const stepPreview = (delta: number) => {
    if (!canStepPreview) return;
    const nextIdx = (previewIndex + delta + allPreviewItems.length) % allPreviewItems.length;
    setPreviewItem(allPreviewItems[nextIdx]);
  };

  useEffect(() => {
    setDetail(null);
    setDetailErr("");
    setBuildCheck(null);
    setBuildCheckErr("");
    setPreviewItem(null);
    setFetchedAt("");
    if (!/^[0-9a-f]{24}$/i.test(task.externalId || "")) return;
    let active = true;
    setLoading(true);
    api<HwDetail>(`/sources/haraworks-detail/${encodeURIComponent(task.externalId)}`)
      .then((d) => {
        if (active) {
          setDetail(d);
          setFetchedAt(new Date().toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit", second: "2-digit" }));
        }
      })
      .catch((e) => { if (active) setDetailErr(e instanceof ApiError ? e.message : "Không tải được chi tiết từ Haraworks"); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [task.externalId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (previewItem) setPreviewItem(null);
        else onClose();
      } else if (previewItem && allPreviewItems.length > 1) {
        if (e.key === "ArrowLeft") {
          e.preventDefault();
          const idx = allPreviewItems.findIndex((x) => x.url === previewItem.url);
          if (idx >= 0) setPreviewItem(allPreviewItems[(idx - 1 + allPreviewItems.length) % allPreviewItems.length]);
        } else if (e.key === "ArrowRight") {
          e.preventDefault();
          const idx = allPreviewItems.findIndex((x) => x.url === previewItem.url);
          if (idx >= 0) setPreviewItem(allPreviewItems[(idx + 1) % allPreviewItems.length]);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, previewItem, allPreviewItems]);

  async function checkBuilds() {
    setCheckingBuild(true);
    setBuildCheckErr("");
    try {
      const qs = new URLSearchParams({ id: task.externalId || "", title: task.title || "" });
      setBuildCheck(await api<BuildCheckRes>(`/sources/builds/check?${qs.toString()}`));
    } catch (e) {
      setBuildCheckErr(e instanceof ApiError ? e.message : "Không kiểm tra được đợt build");
    } finally {
      setCheckingBuild(false);
    }
  }

  const openHwUrl =
    task.url ||
    (detail?.project_id && task.externalId
      ? `https://tasks.haraworks.vn/task/project/${detail.project_id}/${task.externalId}`
      : /^[0-9a-f]{24}$/i.test(task.externalId || "")
        ? `https://tasks.haraworks.vn/task/me/${task.externalId}`
        : "");

  const isClosed = detail?.closed ?? Boolean(task.closed);
  const projectName = detail?.project || task.team || task.project || "";
  const projectColor = projectName ? getProjectColor(projectName) : "";
  const modCode = task.moduleCode || "";
  const modColor = modCode ? getModuleColor(modCode) : "";
  const statusCode = detail?.status ?? task.statusCode;
  const statusLabel = detail?.status_label || task.statusLabel || "";
  const priorityLabel = detail?.priority_label || task.priorityLabel || "";
  const priorityCode = inferPriorityCode(priorityLabel, detail?.priority ?? task.priority);
  const creatorName = detail?.created_by?.name || task.createdBy || "";
  const assigneeName = detail?.assignee?.name || task.assignee || "";
  const approverName = detail?.approver?.name || task.approver || "";

  // 5 trường metadata Haraworks (Khách hàng, Ứng dụng, Nền tảng, Phân loại, Độ nghiêm trọng khi Phân loại = Lỗi)
  const ai = detail?.additional_info || task.additionalInfo || {};
  const customerVal = String(ai.customer || "").trim();
  const appVal = String(ai.app_module || "").trim();
  const platformVal = String(ai.platform || "").trim();
  const classificationRaw = String(ai.classification || "").trim();
  const classificationVal = formatClassification(classificationRaw);
  const showSeverity = isBugClassification(classificationRaw);
  const severityVal = String(ai.severity || "").trim();

  const metaFields: { label: string; value: string; required: boolean }[] = [
    { label: "Khách hàng", value: customerVal, required: true },
    { label: "Ứng dụng", value: appVal, required: true },
    { label: "Nền tảng", value: platformVal, required: true },
    { label: "Phân loại", value: classificationVal, required: true },
    ...(showSeverity ? [{ label: "Độ nghiêm trọng", value: severityVal, required: true }] : []),
  ];
  const hasAnyMeta = metaFields.some((f) => Boolean(f.value));
  const showMetaBox = task.kind === "bug" || hasAnyMeta;
  const missingMetaLabels = task.kind === "bug" ? metaFields.filter((f) => f.required && !f.value).map((f) => f.label) : [];

  return (
    <>
      <div className="bh-drawer-backdrop" onClick={onClose} />
      <aside className="bh-drawer-panel" role="dialog" aria-label="Chi tiết công việc">
        <div className="bh-drawer-head">
          <div className="bh-drawer-head-left">
            <span className={`bh-closed-badge ${isClosed ? "is-closed" : "is-open"}`}>
              {isClosed ? "Đã đóng" : "Đang mở"}
            </span>
            {projectName && (
              <span
                className="bh-proj-badge"
                style={{
                  color: projectColor,
                  backgroundColor: `${projectColor}18`,
                  borderColor: `${projectColor}55`,
                }}
                title={`Dự án: ${projectName}`}
              >
                {projectName}
              </span>
            )}
          </div>
          <button className="sm" onClick={onClose}>Đóng ✕</button>
        </div>

        <div className="bh-drawer-body">
          <h3 className="bh-d-title">{task.title}</h3>
          {(() => {
            const crIso = detail?.created_at || task.createdAt || "";
            const upIso = detail?.updated_at || task.updatedAt || "";
            const crMs = crIso ? Date.parse(crIso) : NaN;
            const upMs = upIso ? Date.parse(upIso) : NaN;
            const hasUpdate = Boolean(upIso) && (Number.isNaN(crMs) || Number.isNaN(upMs) || Math.abs(upMs - crMs) > 60_000);
            return (
              <div className={`bh-sync-strip${hasUpdate ? " is-updated" : ""}`}>
                <span className="bh-sync-dot" aria-hidden="true" />
                <span>
                  {hasUpdate ? `Đã cập nhật lúc ${vnTime(upIso)}` : "Chưa có cập nhật mới sau khi tạo"}
                </span>
                {fetchedAt && <span className="muted">· Tải lúc {fetchedAt}</span>}
              </div>
            );
          })()}

          {task.kind === "build" && task.kindLabel && (
            <div className="bh-row"><span>Loại build</span><b>{task.kindLabel}</b></div>
          )}
          <div className="bh-row">
            <span>Dự án / Team</span>
            <b>
              {projectName ? (
                <span
                  className="bh-proj-badge"
                  style={{
                    color: projectColor,
                    backgroundColor: `${projectColor}16`,
                    borderColor: `${projectColor}4d`,
                  }}
                >
                  {projectName}
                </span>
              ) : "-"}
            </b>
          </div>
          {task.kind === "build" && (
            <>
              <div className="bh-row"><span>Team / Dự án nguồn</span><b>{task.sourceTeam || "-"}</b></div>
              <div className="bh-row">
                <span>Task Function nguồn</span>
                <b>
                  {task.sourceFunction ? (
                    <a href={task.sourceFunction.url} target="_blank" rel="noopener noreferrer">
                      {task.sourceFunction.title} ↗
                    </a>
                  ) : (
                    <span className="muted">-</span>
                  )}
                </b>
              </div>
            </>
          )}
          <div className="bh-row">
            <span>Module</span>
            <b>
              {modCode ? (
                <span
                  className="bh-mod"
                  style={{ "--label-color": modColor, "--label-bg": `${modColor}1a` } as CSSProperties}
                >
                  {modCode}
                </span>
              ) : "-"}
            </b>
          </div>
          <div className="bh-row">
            <span>Trạng thái</span>
            <b>
              {statusLabel ? (
                <span className={`bh-st ${statusClass(statusCode)}`}>{statusLabel}</span>
              ) : "-"}
            </b>
          </div>
          <div className="bh-row">
            <span>Độ ưu tiên</span>
            <b>
              {priorityLabel ? (
                <span className="bh-prio-val">
                  <PriorityFlag priority={priorityCode} label={priorityLabel} />
                  <span>{priorityLabel}</span>
                </span>
              ) : "-"}
            </b>
          </div>
          <div className="bh-row"><span>Người thực hiện</span><b><PersonName name={assigneeName} role="assignee" fallback="-" /></b></div>
          <div className="bh-row"><span>Người tạo</span><b><PersonName name={creatorName} role="creator" fallback="-" /></b></div>
          <div className="bh-row"><span>Ngày tạo</span><b>{vnTime(detail?.created_at || task.createdAt)}</b></div>
          <div className="bh-row"><span>Người duyệt</span><b><PersonName name={approverName} role="approver" fallback="-" /></b></div>
          <div className="bh-row"><span>Cập nhật gần nhất</span><b>{vnTime(detail?.updated_at || task.updatedAt)}</b></div>

          {showMetaBox && (
            <div className="bh-meta-box">
              {missingMetaLabels.length > 0 && (
                <div className="bh-missing-alert" role="status">
                  <strong>⚠️ Lưu ý: Thiếu thông tin cần điền</strong>
                  <span>Vui lòng cập nhật trên Haraworks: {missingMetaLabels.join(", ")}</span>
                </div>
              )}
              <div className="bh-meta-grid">
                {metaFields.map((f) => (
                  <div key={f.label} className={`bh-meta-cell${!f.value && f.required && task.kind === "bug" ? " is-missing" : ""}`}>
                    <span className="bh-meta-k">{f.label}</span>
                    <b className="bh-meta-v">{f.value || "-"}</b>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="bh-drawer-actions">
            {openHwUrl && (
              <a className="btn sm primary" href={openHwUrl} target="_blank" rel="noopener noreferrer">
                Mở trên Haraworks ↗
              </a>
            )}
            {(task.kind === "bug" || task.kind === "function") && (
              <button
                type="button"
                className="sm bh-ai-btn"
                onClick={() => {
                  try {
                    window.sessionStorage.setItem(
                      "qc_ai_tc_seed",
                      JSON.stringify({
                        kind: task.kind,
                        externalId: task.externalId || "",
                        title: task.title || "",
                        moduleCode: task.moduleCode || "",
                        description: detail?.description || task.fallbackDescription || "",
                        url: openHwUrl || "",
                      }),
                    );
                  } catch { /* ignore */ }
                  onClose();
                  router.push(`/test-cases?ai_from=${encodeURIComponent(task.kind)}&source_id=${encodeURIComponent(task.externalId || "")}`);
                }}
              >
                ✨ AI Tạo Test Case
              </button>
            )}
            {task.kind === "bug" && task.externalId && (
              <a className="btn sm" href={`/lookup?bugId=${encodeURIComponent(task.externalId)}`}>
                Tra cứu nguồn cho bug này
              </a>
            )}
            {task.kind !== "build" && (
              <button className="sm" onClick={() => void checkBuilds()} disabled={checkingBuild}>
                {checkingBuild ? "Đang dò đợt build…" : "Kiểm tra đợt build"}
              </button>
            )}
          </div>

          {(buildCheck || buildCheckErr) && (
            <div className="build-check-box">
              {buildCheckErr ? (
                <div className="err" style={{ margin: 0 }}>{buildCheckErr}</div>
              ) : buildCheck && buildCheck.total === 0 ? (
                <div>
                  <strong>Kết quả kiểm tra đợt build:</strong>{" "}
                  <span className="muted">Chưa nằm trong đợt Build App Mobile hay Build Task Function nào.</span>
                </div>
              ) : buildCheck ? (
                <div>
                  {buildCheck.appBuilds.length > 0 && (
                    <div style={{ marginBottom: 6 }}>
                      <span className="badge ok">Build App Mobile ({buildCheck.appBuilds.length})</span>
                      {buildCheck.appBuilds.map((b) => (
                        <div key={b.id} className="build-check-item">
                          <div>
                            <a href={b.url} target="_blank" rel="noopener noreferrer" style={{ fontWeight: 600 }}>{b.title} ↗</a>
                            <div className="muted">{[b.status_label, formatDateBadge(b.date), b.assignee].filter(Boolean).join(" · ")}</div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                  {buildCheck.functionBuilds.length > 0 && (
                    <div>
                      <span className="badge ai">Build Task Function ({buildCheck.functionBuilds.length})</span>
                      {buildCheck.functionBuilds.map((b) => (
                        <div key={b.id} className="build-check-item">
                          <div>
                            <a href={b.url} target="_blank" rel="noopener noreferrer" style={{ fontWeight: 600 }}>{b.title} ↗</a>
                            <div className="muted">{[b.status_label, formatDateBadge(b.date), b.assignee].filter(Boolean).join(" · ")}</div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ) : null}
            </div>
          )}

          <div style={{ marginTop: 14 }}>
            {loading && <div className="muted">Đang tải chi tiết, lịch sử và bình luận từ Haraworks…</div>}
            {detailErr && <div className="notice">{detailErr}</div>}

            {!detail && task.fallbackDescription && (
              <div>
                <h4 style={{ margin: "10px 0 4px" }}>Mô tả</h4>
                <div style={{ whiteSpace: "pre-wrap" }}><RichText text={task.fallbackDescription} /></div>
              </div>
            )}

            {detail && (
              <>
                {(detail.plan_end_at || detail.followers.length > 0) && (
                  <>
                    <h4 style={{ margin: "10px 0 6px" }}>Chi tiết từ Haraworks</h4>
                    {detail.plan_end_at && <div className="bh-row"><span>Hạn thực hiện</span><b>{vnTime(detail.plan_end_at)}</b></div>}
                    {detail.followers.length > 0 && (
                      <div className="bh-row">
                        <span>Người theo dõi</span>
                        <b><PersonName name={detail.followers.map((f) => f.name).filter(Boolean).join(", ")} role="neutral" fallback="-" /></b>
                      </div>
                    )}
                  </>
                )}

                {(detail.description || detail.description_media.length > 0) && (
                  <>
                    <h4 style={{ margin: "12px 0 4px" }}>
                      {task.kind === "build" ? "Mô tả (Danh sách Bug / Function)" : "Mô tả"}
                    </h4>
                    {detail.description && <div style={{ whiteSpace: "pre-wrap" }}><RichText text={detail.description} /></div>}
                    <MediaList items={detail.description_media} onPreview={setPreviewItem} />
                  </>
                )}

                {detail.attachments.length > 0 && (
                  <>
                    <h4 style={{ margin: "12px 0 4px" }}>File đính kèm ({detail.attachments.length})</h4>
                    <MediaList items={detail.attachments} onPreview={setPreviewItem} />
                  </>
                )}

                {detail.childs.length > 0 && (
                  <>
                    <h4 style={{ margin: "12px 0 4px" }}>Task con ({detail.childs.length})</h4>
                    <ul className="bh-logs">
                      {detail.childs.map((ch) => (
                        <li key={ch.id}>
                          <a href={ch.url} target="_blank" rel="noopener noreferrer">{ch.name} ↗</a>
                          <div className="muted">{[ch.status_label, ch.assignee].filter(Boolean).join(" · ")}</div>
                        </li>
                      ))}
                    </ul>
                  </>
                )}

                <h4 style={{ margin: "12px 0 4px" }}>Lịch sử cập nhật ({detail.logs.length})</h4>
                {detail.logs.length === 0 ? (
                  <div className="muted">Không có.</div>
                ) : (
                  <ul className="bh-logs">
                    {[...detail.logs].sort((a, b) => String(b.at).localeCompare(String(a.at))).map((l, idx) => (
                      <li key={idx}>
                        <strong><PersonName name={l.by} role="neutral" fallback="-" /></strong>:{" "}
                        {highlightMeInText(formatLogDetail(l), user)}
                        <div className="muted">{vnTime(l.at)}</div>
                      </li>
                    ))}
                  </ul>
                )}

                <h4 style={{ margin: "12px 0 6px" }}>Bình luận ({detail.comments.total})</h4>
                {detail.comments.items.length === 0 ? (
                  <div className="muted">Chưa có bình luận.</div>
                ) : (
                  detail.comments.items.map((c) => (
                    <div key={c.id} className="bh-comment">
                      <strong><PersonName name={c.by} role="comment_author" fallback="-" /></strong>{" "}
                      <span className="muted" style={{ fontSize: 11 }}>{vnTime(c.at)}</span>
                      <div style={{ whiteSpace: "pre-wrap", marginTop: 3 }}><RichText text={c.text} /></div>
                      <MediaList items={[...(c.media || []), ...(c.attachments || [])]} onPreview={setPreviewItem} />
                      {c.replies.map((r) => (
                        <div key={r.id} className="bh-reply">
                          <strong><PersonName name={r.by} role="comment_author" fallback="-" /></strong>{" "}
                          <span className="muted" style={{ fontSize: 11 }}>{vnTime(r.at)}</span>
                          <div style={{ whiteSpace: "pre-wrap" }}><RichText text={r.text} /></div>
                        </div>
                      ))}
                    </div>
                  ))
                )}
              </>
            )}
          </div>
        </div>
      </aside>

      {previewItem && (
        <div
          className="modal-backdrop"
          style={{ zIndex: 1000 }}
          onClick={() => setPreviewItem(null)}
          role="dialog"
          aria-modal="true"
          aria-label="Xem trước tệp đính kèm"
        >
          <div className="modal-box" style={{ maxWidth: 1020, maxHeight: "92vh" }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <div className="row" style={{ gap: 8, minWidth: 0, flexWrap: "nowrap" }}>
                {canStepPreview && (
                  <span className="badge" style={{ flexShrink: 0 }}>
                    {previewIndex + 1} / {allPreviewItems.length}
                  </span>
                )}
                <strong style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {previewItem.name || "Xem trước tệp đính kèm"}
                </strong>
              </div>
              <div className="row" style={{ flexShrink: 0 }}>
                {canStepPreview && (
                  <>
                    <button type="button" className="sm" onClick={() => stepPreview(-1)} title="File trước (←)">
                      ← Trước
                    </button>
                    <button type="button" className="sm" onClick={() => stepPreview(1)} title="File tiếp theo (→)">
                      Tiếp →
                    </button>
                  </>
                )}
                <a className="btn sm" href={mediaSrcUrl(previewItem.url)} target="_blank" rel="noopener noreferrer">
                  Tải / Mở tab mới ↗
                </a>
                <button className="sm" onClick={() => setPreviewItem(null)}>Đóng ✕</button>
              </div>
            </div>
            <div className="modal-body bh-preview-stage">
              {canStepPreview && (
                <button
                  type="button"
                  className="bh-preview-arrow left"
                  onClick={() => stepPreview(-1)}
                  aria-label="File trước"
                  title="File trước (←)"
                >
                  ‹
                </button>
              )}
              {previewItem.kind === "image" ? (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img
                  key={previewItem.url}
                  src={mediaSrcUrl(previewItem.url)}
                  alt={previewItem.name || "preview"}
                  referrerPolicy="no-referrer"
                  style={{ maxWidth: "100%", maxHeight: "76vh", objectFit: "contain", borderRadius: 6 }}
                />
              ) : previewItem.kind === "video" ? (
                <video
                  key={previewItem.url}
                  controls
                  autoPlay
                  playsInline
                  src={mediaSrcUrl(previewItem.url)}
                  style={{ maxWidth: "100%", maxHeight: "76vh", borderRadius: 6, background: "#000" }}
                />
              ) : previewItem.kind === "audio" ? (
                <audio key={previewItem.url} controls autoPlay src={mediaSrcUrl(previewItem.url)} style={{ width: "80%" }} />
              ) : previewItem.kind === "file" && isDirectCdnUrl(previewItem.url) ? (
                <div style={{ textAlign: "center", padding: 32 }}>
                  <div style={{ fontSize: 36, marginBottom: 10 }}>📄</div>
                  <div style={{ fontWeight: 700, marginBottom: 6 }}>{previewItem.name || "Tệp đính kèm"}</div>
                  <div className="muted" style={{ marginBottom: 14 }}>Tệp này được lưu trên CDN Haraworks — nhấn nút bên dưới để xem trực tiếp trên tab mới.</div>
                  <a className="btn primary" href={mediaSrcUrl(previewItem.url)} target="_blank" rel="noopener noreferrer">
                    Mở tệp trên tab mới ↗
                  </a>
                </div>
              ) : (
                <iframe
                  key={previewItem.url}
                  src={mediaSrcUrl(previewItem.url)}
                  title={previewItem.name || "Document preview"}
                  style={{ width: "100%", height: "76vh", border: "1px solid var(--line)", borderRadius: 6, background: "#fff" }}
                />
              )}
              {canStepPreview && (
                <button
                  type="button"
                  className="bh-preview-arrow right"
                  onClick={() => stepPreview(1)}
                  aria-label="File tiếp theo"
                  title="File tiếp theo (→)"
                >
                  ›
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
