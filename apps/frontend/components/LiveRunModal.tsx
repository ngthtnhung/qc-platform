"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { api, ApiError, type Execution, type ExecutionDetail } from "@/lib/api";

const STATUS_META: Record<string, { label: string; cls: string }> = {
  QUEUED: { label: "Đang chờ", cls: "warn" },
  CLAIMED: { label: "Đang mở trình duyệt", cls: "warn" },
  RUNNING: { label: "Đang chạy", cls: "ai" },
  PASSED: { label: "Đạt", cls: "ok" },
  FAILED: { label: "Lỗi", cls: "bad" },
  CANCELLED: { label: "Đã hủy", cls: "" },
};

function fmtMmSs(ms?: number | null): string {
  if (!ms || ms <= 0) return "00:00";
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function LiveRunModal({
  executionId,
  onClose,
  onOpenStudio,
  onFinished,
  siblings,
  onSwitch,
}: {
  executionId: string | null;
  onClose: () => void;
  onOpenStudio?: (taskId: string, executionId: string) => void;
  onFinished?: (detail: ExecutionDetail) => void;
  /** Các lượt chạy cùng lô (nếu có) để chuyển qua lại ngay trong popup. */
  siblings?: Execution[];
  onSwitch?: (executionId: string) => void;
}) {
  const router = useRouter();
  const [detail, setDetail] = useState<ExecutionDetail | null>(null);
  const [err, setErr] = useState("");
  const [cancelling, setCancelling] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [liveImgUrl, setLiveImgUrl] = useState<string | null>(null);
  const [livePageUrl, setLivePageUrl] = useState("");
  const [liveExpanded, setLiveExpanded] = useState(false);
  const logBoxRef = useRef<HTMLPreElement | null>(null);
  const finishedNotifiedRef = useRef<string | null>(null);
  const onFinishedRef = useRef(onFinished);
  onFinishedRef.current = onFinished;
  const liveEtagRef = useRef<string>("");
  const liveObjUrlRef = useRef<string | null>(null);

  useEffect(() => {
    finishedNotifiedRef.current = null;
    setDetail(null);
    setErr("");
    if (!executionId) return;

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const poll = async () => {
      try {
        const d = await api<ExecutionDetail>(`/automation/executions/${executionId}`);
        if (cancelled) return;
        setDetail(d);
        setErr("");
        const active = d.status === "QUEUED" || d.status === "CLAIMED" || d.status === "RUNNING";
        if (active) {
          timer = setTimeout(() => void poll(), 1000);
        } else if (finishedNotifiedRef.current !== d.id) {
          finishedNotifiedRef.current = d.id;
          onFinishedRef.current?.(d);
        }
      } catch (e) {
        if (cancelled) return;
        setErr(e instanceof ApiError ? e.message : "Không tải được trạng thái thực thi");
        timer = setTimeout(() => void poll(), 2000);
      }
    };

    void poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [executionId]);

  const isActive = !detail || detail.status === "QUEUED" || detail.status === "CLAIMED" || detail.status === "RUNNING";

  useEffect(() => {
    liveEtagRef.current = "";
    setLivePageUrl("");
    setLiveExpanded(false);
    setLiveImgUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      liveObjUrlRef.current = null;
      return null;
    });
  }, [executionId]);

  useEffect(() => {
    if (!executionId || !isActive) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let activeCtrl: AbortController | null = null;

    const pullFrame = async () => {
      activeCtrl = new AbortController();
      try {
        const res = await fetch(`/api/v1/automation/executions/${executionId}/live-frame`, {
          credentials: "same-origin",
          cache: "no-store",
          signal: activeCtrl.signal,
          headers: liveEtagRef.current ? { "If-None-Match": liveEtagRef.current } : undefined,
        });
        if (cancelled) return;
        if (res.status === 200) {
          const etag = res.headers.get("etag") || "";
          const rawUrl = res.headers.get("x-page-url") || "";
          if (etag) liveEtagRef.current = etag;
          if (rawUrl) {
            try {
              setLivePageUrl(decodeURIComponent(rawUrl));
            } catch {
              setLivePageUrl(rawUrl);
            }
          }
          const blob = await res.blob();
          if (cancelled || blob.size === 0) return;
          const objUrl = URL.createObjectURL(blob);
          const prev = liveObjUrlRef.current;
          liveObjUrlRef.current = objUrl;
          setLiveImgUrl(objUrl);
          if (prev) URL.revokeObjectURL(prev);
        }
      } catch {
        /* bỏ qua lỗi tạm thời hoặc abort */
      } finally {
        if (!cancelled) {
          timer = setTimeout(() => void pullFrame(), 250);
        }
      }
    };

    void pullFrame();
    return () => {
      cancelled = true;
      activeCtrl?.abort();
      if (timer) clearTimeout(timer);
    };
  }, [executionId, isActive]);

  useEffect(() => {
    return () => {
      if (liveObjUrlRef.current) {
        URL.revokeObjectURL(liveObjUrlRef.current);
        liveObjUrlRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!executionId || !isActive) return;
    const t = setInterval(() => setNowMs(Date.now()), 500);
    return () => clearInterval(t);
  }, [executionId, isActive]);

  useEffect(() => {
    if (logBoxRef.current) {
      logBoxRef.current.scrollTop = logBoxRef.current.scrollHeight;
    }
  }, [detail?.log?.length]);

  if (!executionId) return null;

  const statusInfo = detail ? STATUS_META[detail.status] || { label: detail.status, cls: "" } : { label: "Đang tải", cls: "warn" };
  const startAnchor = detail?.started_at ? Date.parse(detail.started_at) : detail?.queued_at ? Date.parse(detail.queued_at) : nowMs;
  const elapsedMs = detail?.duration_ms != null && !isActive ? detail.duration_ms : Math.max(0, nowMs - startAnchor);

  async function handleCancel() {
    if (!detail) return;
    setCancelling(true);
    try {
      await api(`/automation/executions/${detail.id}/cancel`, { method: "POST" });
      const fresh = await api<ExecutionDetail>(`/automation/executions/${detail.id}`);
      setDetail(fresh);
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Không hủy được lượt chạy");
    } finally {
      setCancelling(false);
    }
  }

  const videos = (detail?.artifacts || []).filter((a) => a.kind === "video");
  const screenshots = (detail?.artifacts || []).filter((a) => a.kind === "screenshot");
  const otherArtifacts = (detail?.artifacts || []).filter((a) => a.kind !== "screenshot" && a.kind !== "video");
  const failedStep = detail?.status === "FAILED" ? (detail.steps || []).find((s) => s.status !== "PASS" && s.status !== "RUNNING") : undefined;
  const isLoginHelper = Boolean(detail?.is_login_run || detail?.task_name?.startsWith("Đăng nhập tự động"));

  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label="Nhật ký thực thi thời gian thực">
      <div
        className="modal-box"
        style={{ maxWidth: liveExpanded ? "96vw" : 1160, width: "96vw", maxHeight: "94vh" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head" style={{ gap: 12, alignItems: "center", flexWrap: "nowrap" }}>
          <div className="row" style={{ gap: 8, alignItems: "center", flex: 1, minWidth: 0, flexWrap: "wrap" }}>
            <strong style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {detail?.case_code ? `[${detail.case_code}] ` : ""}{detail?.task_name || "Kết quả thực thi"}
            </strong>
            <span className="muted" style={{ fontSize: 12, flexShrink: 0 }}>
              {detail?.account_name ? `Tài khoản: ${detail.account_name}` : ""}
            </span>
            {detail?.login_target_url && (
              <a
                href={detail.login_target_url}
                target="_blank"
                rel="noopener noreferrer"
                className="badge ai"
                style={{ textDecoration: "none", flexShrink: 0 }}
              >
                Mở trang
              </a>
            )}
          </div>
          <div className="row" style={{ gap: 6, flexShrink: 0, flexWrap: "nowrap", whiteSpace: "nowrap" }}>
            {(detail?.status === "QUEUED" || detail?.status === "CLAIMED" || detail?.status === "RUNNING") && (
              <button type="button" className="sm danger" style={{ whiteSpace: "nowrap" }} disabled={cancelling} onClick={() => void handleCancel()}>
                {cancelling ? "Đang hủy..." : "Hủy chạy"}
              </button>
            )}
            {detail && !isLoginHelper && !isActive && (
              <button
                type="button"
                className="sm primary"
                style={{ whiteSpace: "nowrap" }}
                onClick={() => {
                  const tid = detail.task_id;
                  const eid = detail.id;
                  onClose();
                  if (onOpenStudio) onOpenStudio(tid, eid);
                  else router.push(`/test-cases?case_id=${encodeURIComponent(tid)}`);
                }}
              >
                Mở Studio
              </button>
            )}
            <button type="button" className="sm" style={{ whiteSpace: "nowrap" }} onClick={onClose}>Đóng</button>
          </div>
        </div>

        <div className="modal-body live-run-body" style={{ overflowY: "auto", display: "flex", flexDirection: "column", gap: 12 }}>
          {err && <div className="err">{err}</div>}

          {siblings && siblings.length > 1 && (
            <div className="row" style={{ gap: 6, flexWrap: "wrap", alignItems: "center" }}>
              <span className="muted" style={{ fontSize: 12 }}>Các lần chạy trong lô:</span>
              {siblings.map((x, i) => {
                const color = x.status === "PASSED" ? "var(--ok)" : x.status === "FAILED" ? "var(--bad)" : "var(--muted)";
                return (
                  <button
                    key={x.id}
                    type="button"
                    className={`sm${x.id === executionId ? " primary" : ""}`}
                    style={{ whiteSpace: "nowrap", display: "inline-flex", alignItems: "center", gap: 6 }}
                    onClick={() => onSwitch?.(x.id)}
                    title={STATUS_META[x.status]?.label || x.status}
                  >
                    <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: 999, background: color, display: "inline-block" }} />
                    Lần {i + 1}
                  </button>
                );
              })}
            </div>
          )}

          <div
            className="card"
            style={{
              display: "flex",
              gap: 14,
              alignItems: "center",
              flexWrap: "wrap",
              borderColor: detail?.status === "FAILED" ? "var(--bad)" : detail?.status === "PASSED" ? "var(--ok)" : undefined,
            }}
          >
            <span className={`badge ${statusInfo.cls}`} style={{ fontSize: 20, padding: "6px 18px", fontWeight: 700, whiteSpace: "nowrap" }}>
              {statusInfo.label}
            </span>
            <span style={{ fontSize: 15, fontWeight: 600, whiteSpace: "nowrap" }}>Thời lượng: {fmtMmSs(elapsedMs)}</span>
            {failedStep && (
              <span style={{ fontSize: 13.5 }}>
                Bước lỗi: <b>{failedStep.name}</b>
              </span>
            )}
          </div>
          {(failedStep?.error || detail?.error) && (
            <div className="err" style={{ whiteSpace: "pre-wrap" }}>
              {failedStep?.error && detail?.error && failedStep.error !== detail.error
                ? `${failedStep.error}
${detail.error}`
                : failedStep?.error || detail?.error}
            </div>
          )}

          {detail?.status === "QUEUED" && detail.online_runners_count === 0 && (
            <div className="card" style={{ borderColor: "#f59e0b", background: "rgba(245, 158, 11, 0.1)" }}>
              <div>
                <strong style={{ color: "#b45309" }}>Trình duyệt tự động chưa sẵn sàng</strong>
                <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
                  Lệnh đang nằm ở hàng chờ. Hãy kiểm tra dịch vụ <code>runner-docker</code> trong Docker Compose đang hoạt động.
                </div>
              </div>
            </div>
          )}

          {detail?.status === "QUEUED" && (detail.online_runners_count ?? 0) > 0 && (
            <div className="card" style={{ borderColor: "var(--brand)", background: "rgba(59, 130, 246, 0.08)" }}>
              <span style={{ fontSize: 13 }}>
                Đang mở trình duyệt tự động... thường bắt đầu trong 1–3 giây.
              </span>
            </div>
          )}

          {(isActive || (liveImgUrl && videos.length === 0)) && (
            <div className="live-browser-window">
              <div className="live-browser-bar">
                <div className="live-browser-dots" aria-hidden="true">
                  <span style={{ background: "#ef4444" }} />
                  <span style={{ background: "#f59e0b" }} />
                  <span style={{ background: "#22c55e" }} />
                </div>
                {isActive && (
                  <span className="live-pill-badge">
                    <span className="live-dot-pulse" /> LIVE · Chromium
                  </span>
                )}
                <div className="live-url-pill" title={livePageUrl || "about:blank"}>
                  {livePageUrl || "Đang khởi chạy cửa sổ Chromium..."}
                </div>
                <button
                  type="button"
                  className="sm"
                  onClick={() => {
                    if (executionId) {
                      window.open(
                        `/live-run?id=${encodeURIComponent(executionId)}`,
                        `qc_live_${executionId}`,
                        "popup=yes,width=1360,height=860",
                      );
                    }
                  }}
                  style={{ flexShrink: 0, whiteSpace: "nowrap" }}
                  title="Mở thành cửa sổ Chromium riêng biệt để theo dõi toàn màn hình hoặc xem song song nhiều lượt"
                >
                  Cửa sổ riêng
                </button>
                <button
                  type="button"
                  className="sm"
                  onClick={() => setLiveExpanded((v) => !v)}
                  style={{ flexShrink: 0, whiteSpace: "nowrap" }}
                >
                  {liveExpanded ? "Thu gọn" : "Phóng to"}
                </button>
              </div>
              <div className={`live-browser-viewport${liveExpanded ? " is-expanded" : ""}`}>
                {liveImgUrl ? (
                  /* eslint-disable-next-line @next/next/no-img-element */
                  <img
                    src={liveImgUrl}
                    alt="Cửa sổ Chromium đang chạy trực tiếp"
                    style={{
                      width: "100%",
                      height: "100%",
                      objectFit: "contain",
                      display: "block",
                    }}
                  />
                ) : (
                  <div className="live-browser-waiting">
                                        <div>Đang mở cửa sổ Chromium và kết nối luồng hình ảnh trực tiếp...</div>
                  </div>
                )}
              </div>
            </div>
          )}

          {detail?.params && Object.keys(detail.params).filter((k) => !k.startsWith("__")).length > 0 && (
            <div className="card" style={{ background: "var(--panel-alt)", padding: "8px 12px" }}>
              <strong style={{ fontSize: 12 }}>Tham số đầu vào:</strong>
              <div className="row" style={{ gap: 6, flexWrap: "wrap", marginTop: 4 }}>
                {Object.entries(detail.params)
                  .filter(([k]) => !k.startsWith("__"))
                  .map(([k, v]) => (
                    <span key={k} className="badge" style={{ fontFamily: "ui-monospace, monospace" }}>
                      {k} = {String(v || '""')}
                    </span>
                  ))}
              </div>
            </div>
          )}

          <div>
            <strong style={{ fontSize: 13 }}>Tiến trình từng bước · {detail?.steps?.length || 0}</strong>
            <div style={{ marginTop: 6, display: "flex", flexDirection: "column", gap: 5 }}>
              {!detail?.steps?.length ? (
                <div className="muted" style={{ fontSize: 12.5 }}>
                  {isActive ? "Đang chờ bước đầu tiên từ trình duyệt..." : "Chưa ghi nhận bước thực thi nào."}
                </div>
              ) : (
                detail.steps.map((s, i) => (
                  <div
                    key={i}
                    style={{
                      padding: "7px 10px",
                      border: "1px solid var(--line)",
                      borderRadius: 8,
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "flex-start",
                      gap: 10,
                      background:
                        s.status === "PASS"
                          ? "rgba(34, 197, 94, 0.08)"
                          : s.status === "RUNNING"
                            ? "rgba(59, 130, 246, 0.08)"
                            : "rgba(239, 68, 68, 0.08)",
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 13 }}>
                        <span className={`badge ${s.status === "PASS" ? "ok" : s.status === "RUNNING" ? "ai" : "bad"}`} style={{ marginRight: 6 }}>
                          {s.status === "PASS" ? "Đạt" : s.status === "RUNNING" ? "Đang chạy" : "Lỗi"}
                        </span>
                        <b>{s.name}</b>
                      </div>
                      {s.error && <div style={{ color: "#dc2626", fontSize: 12, marginTop: 3 }}>{s.error}</div>}
                    </div>
                    <span className="muted" style={{ fontSize: 12, flexShrink: 0 }}>
                      {s.status === "RUNNING" ? "đang chạy..." : `${s.ms}ms`}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>

          <div>
            <strong style={{ fontSize: 13 }}>Console Log thời gian thực</strong>
            <pre ref={logBoxRef} className="live-console" style={{ marginTop: 6 }}>
              {detail?.log?.length
                ? detail.log.join("\n")
                : isActive
                  ? "[hệ thống] Đang đợi phản hồi trực tiếp từ Playwright Runner..."
                  : "Không có nhật ký chi tiết."}
            </pre>
          </div>

          {videos.length > 0 && (
            <div>
              <strong style={{ fontSize: 13 }}>Video quá trình chạy</strong>
              <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 6 }}>
                {videos.map((a) => (
                  <div
                    key={a.id}
                    style={{ border: "1px solid var(--line)", borderRadius: 10, overflow: "hidden", background: "#000" }}
                  >
                    <video
                      controls
                      playsInline
                      preload="metadata"
                      src={`/api/v1/files/${a.file_id}/download?inline=true`}
                      style={{ width: "100%", maxHeight: 380, display: "block" }}
                    />
                  </div>
                ))}
              </div>
            </div>
          )}

          {screenshots.length > 0 && (
            <div>
              <strong style={{ fontSize: 13 }}>Ảnh chụp màn hình kết quả</strong>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 10, marginTop: 6 }}>
                {screenshots.map((a) => (
                  <a
                    key={a.id}
                    href={`/api/v1/files/${a.file_id}/download?inline=true`}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ display: "block", border: "1px solid var(--line)", borderRadius: 10, overflow: "hidden", background: "var(--panel-alt)" }}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={`/api/v1/files/${a.file_id}/download?inline=true`}
                      alt="Ảnh chụp trình duyệt"
                      style={{ width: "100%", maxHeight: 340, objectFit: "contain", display: "block" }}
                    />
                  </a>
                ))}
              </div>
            </div>
          )}

          {otherArtifacts.length > 0 && (
            <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
              {otherArtifacts.map((a) => (
                <a key={a.id} className="btn sm" href={`/api/v1/files/${a.file_id}/download`} target="_blank" rel="noopener noreferrer">
                  Tải {a.kind}
                </a>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
