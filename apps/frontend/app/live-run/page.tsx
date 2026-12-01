"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { api, ApiError, type ExecutionDetail } from "@/lib/api";
import { getTheme } from "@/lib/ui-prefs";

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

function LiveRunStandaloneInner() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const executionId = searchParams.get("id");

  const [detail, setDetail] = useState<ExecutionDetail | null>(null);
  const [err, setErr] = useState("");
  const [cancelling, setCancelling] = useState(false);
  const [showDrawer, setShowDrawer] = useState(true);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [liveImgUrl, setLiveImgUrl] = useState<string | null>(null);
  const [livePageUrl, setLivePageUrl] = useState("");

  const liveEtagRef = useRef("");
  const liveObjUrlRef = useRef<string | null>(null);
  const logBoxRef = useRef<HTMLPreElement | null>(null);

  useEffect(() => {
    document.documentElement.dataset.theme = getTheme();
  }, []);

  useEffect(() => {
    liveEtagRef.current = "";
    setLivePageUrl("");
    setLiveImgUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      liveObjUrlRef.current = null;
      return null;
    });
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

  useEffect(() => {
    if (detail) {
      document.title = `${detail.case_code ? `[${detail.case_code}] ` : ""}${detail.task_name || "Cửa sổ Chromium"} — QC Platform`;
    }
  }, [detail]);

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

  if (!executionId) {
    return (
      <div className="live-standalone-shell" style={{ justifyContent: "center", alignItems: "center", padding: 24 }}>
        <div className="card" style={{ maxWidth: 460, textAlign: "center" }}>
          <strong>Thiếu mã phiên chạy</strong>
          <p className="muted" style={{ marginTop: 6 }}>
            Hãy bấm nút <b>Cửa sổ riêng</b> từ kết quả thực thi để mở cửa sổ xem trực tiếp phiên Chromium.
          </p>
        </div>
      </div>
    );
  }

  const statusInfo = detail ? STATUS_META[detail.status] || { label: detail.status, cls: "" } : { label: "Đang tải", cls: "warn" };
  const startAnchor = detail?.started_at ? Date.parse(detail.started_at) : detail?.queued_at ? Date.parse(detail.queued_at) : nowMs;
  const elapsedMs = detail?.duration_ms != null && !isActive ? detail.duration_ms : Math.max(0, nowMs - startAnchor);
  const failedStep = detail?.status === "FAILED" ? (detail.steps || []).find((s) => s.status !== "PASS" && s.status !== "RUNNING") : undefined;
  const videos = (detail?.artifacts || []).filter((a) => a.kind === "video");
  const screenshots = (detail?.artifacts || []).filter((a) => a.kind === "screenshot");

  return (
    <div className="live-standalone-shell">
      <header className="live-standalone-head">
        <span className={`badge ${statusInfo.cls}`} style={{ flexShrink: 0, fontSize: 16, padding: "4px 14px", fontWeight: 700, whiteSpace: "nowrap" }}>
          {statusInfo.label}
        </span>
        <strong style={{ maxWidth: 320, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flexShrink: 1 }}>
          {detail?.case_code ? `[${detail.case_code}] ` : ""}{detail?.task_name || "Phiên Chromium"}
        </strong>
        <span className="muted" style={{ fontSize: 12, flexShrink: 0 }}>
          Thời lượng: {fmtMmSs(elapsedMs)}{detail?.account_name ? ` · ${detail.account_name}` : ""}
        </span>
        {isActive && (
          <span className="live-pill-badge">
            <span className="live-dot-pulse" /> LIVE · Chromium
          </span>
        )}
        <div className="live-url-pill" title={livePageUrl || "about:blank"}>
          {livePageUrl || "Đang khởi chạy cửa sổ Chromium..."}
        </div>
        <div className="row" style={{ gap: 6, flexShrink: 0, flexWrap: "nowrap" }}>
          {isActive && detail && (
            <button type="button" className="sm danger" style={{ whiteSpace: "nowrap" }} disabled={cancelling} onClick={() => void handleCancel()}>
              {cancelling ? "Đang hủy..." : "Hủy chạy"}
            </button>
          )}
          {!isActive && detail && !detail.is_login_run && (
            <button
              type="button"
              className="sm primary"
              style={{ whiteSpace: "nowrap" }}
              onClick={() => router.push(`/test-cases?case_id=${encodeURIComponent(detail.task_id)}`)}
            >
              Mở Studio
            </button>
          )}
          <button type="button" className="sm" style={{ whiteSpace: "nowrap" }} onClick={() => setShowDrawer((v) => !v)}>
            {showDrawer ? "Ẩn nhật ký" : "Nhật ký & Bước"}
          </button>
        </div>
      </header>

      <div className="live-standalone-main">
        <div className="live-standalone-canvas">
          {!isActive && videos.length > 0 ? (
            <video
              controls
              autoPlay
              playsInline
              preload="metadata"
              src={`/api/v1/files/${videos[0].file_id}/download?inline=true`}
              style={{ width: "100%", height: "100%", objectFit: "contain", background: "#000" }}
            />
          ) : liveImgUrl ? (
            /* eslint-disable-next-line @next/next/no-img-element */
            <img
              src={liveImgUrl}
              alt="Cửa sổ Chromium đang chạy trực tiếp"
              style={{ width: "100%", height: "100%", objectFit: "contain", display: "block" }}
            />
          ) : !isActive && screenshots.length > 0 ? (
            /* eslint-disable-next-line @next/next/no-img-element */
            <img
              src={`/api/v1/files/${screenshots[0].file_id}/download?inline=true`}
              alt="Ảnh chụp kết quả Chromium"
              style={{ width: "100%", height: "100%", objectFit: "contain", display: "block" }}
            />
          ) : (
            <div className="live-browser-waiting">
                            <div>Đang mở phiên Chromium mới và kết nối hình ảnh trực tiếp...</div>
            </div>
          )}
        </div>

        {showDrawer && (
          <aside className="live-standalone-drawer">
            {err && <div className="err">{err}</div>}
            {(failedStep?.error || detail?.error) && (
              <div className="err" style={{ whiteSpace: "pre-wrap" }}>
                {failedStep ? `Bước lỗi: ${failedStep.name}
` : ""}
                {failedStep?.error || detail?.error}
              </div>
            )}

            <div>
              <strong style={{ fontSize: 13 }}>Tiến trình từng bước · {detail?.steps?.length || 0}</strong>
              <div style={{ marginTop: 6, display: "flex", flexDirection: "column", gap: 5 }}>
                {!detail?.steps?.length ? (
                  <div className="muted" style={{ fontSize: 12 }}>
                    {isActive ? "Đang chờ bước đầu tiên từ trình duyệt..." : "Chưa ghi nhận bước thực thi nào."}
                  </div>
                ) : (
                  detail.steps.map((s, i) => (
                    <div
                      key={i}
                      style={{
                        padding: "6px 9px",
                        border: "1px solid var(--line)",
                        borderRadius: 8,
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "flex-start",
                        gap: 8,
                        background:
                          s.status === "PASS"
                            ? "rgba(34, 197, 94, 0.08)"
                            : s.status === "RUNNING"
                              ? "rgba(59, 130, 246, 0.08)"
                              : "rgba(239, 68, 68, 0.08)",
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 12.5 }}>
                          <span className={`badge ${s.status === "PASS" ? "ok" : s.status === "RUNNING" ? "ai" : "bad"}`} style={{ marginRight: 6 }}>{s.status === "PASS" ? "Đạt" : s.status === "RUNNING" ? "Đang chạy" : "Lỗi"}</span><b>{s.name}</b>
                        </div>
                        {s.error && <div style={{ color: "#dc2626", fontSize: 11.5, marginTop: 2 }}>{s.error}</div>}
                      </div>
                      <span className="muted" style={{ fontSize: 11.5, flexShrink: 0 }}>
                        {s.status === "RUNNING" ? "..." : `${s.ms}ms`}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
              <strong style={{ fontSize: 13 }}>Console Log thời gian thực</strong>
              <pre ref={logBoxRef} className="live-console" style={{ marginTop: 6, maxHeight: "none", flex: 1 }}>
                {detail?.log?.length ? detail.log.join("\n") : isActive ? "[hệ thống] Đang đợi phản hồi..." : "Không có nhật ký chi tiết."}
              </pre>
            </div>

            {!isActive && (videos.length > 0 || screenshots.length > 0) && (
              <div>
                <strong style={{ fontSize: 13 }}>Video và ảnh chụp màn hình</strong>
                <div className="row" style={{ gap: 6, flexWrap: "wrap", marginTop: 6 }}>
                  {videos.map((a, i) => (
                    <a key={a.id} className="btn sm" style={{ whiteSpace: "nowrap" }} href={`/api/v1/files/${a.file_id}/download?inline=true`} target="_blank" rel="noopener noreferrer">
                      Video {i + 1}
                    </a>
                  ))}
                  {screenshots.map((a, i) => (
                    <a key={a.id} className="btn sm" style={{ whiteSpace: "nowrap" }} href={`/api/v1/files/${a.file_id}/download?inline=true`} target="_blank" rel="noopener noreferrer">
                      Ảnh {i + 1}
                    </a>
                  ))}
                </div>
              </div>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}

export default function LiveRunStandalonePage() {
  return (
    <Suspense
      fallback={
        <div className="live-standalone-shell" style={{ justifyContent: "center", alignItems: "center" }}>
          <div className="muted">Đang tải cửa sổ Chromium...</div>
        </div>
      }
    >
      <LiveRunStandaloneInner />
    </Suspense>
  );
}
