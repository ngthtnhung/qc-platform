"use client";

import { useEffect, useState } from "react";
import { api, ApiError } from "@/lib/api";
import { getModuleColor } from "@/lib/ui-prefs";

type SourceImage = { file_id: string; filename: string };

type PreviewRes = {
  mode: "html" | "pdf" | "figma" | "download";
  kind: string;
  url?: string;
  file_id?: string | null;
  filename?: string;
  html?: string;
  images?: SourceImage[];
};

export function SourceViewerModal({
  sourceId,
  title,
  moduleCode,
  url,
  fileId,
  onClose,
}: {
  sourceId: string;
  title: string;
  moduleCode?: string;
  url?: string;
  fileId?: string | null;
  highlightPassageId?: string;
  onClose: () => void;
}) {
  const [preview, setPreview] = useState<PreviewRes | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [zoomImg, setZoomImg] = useState<SourceImage | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setErr("");
    setPreview(null);
    api<PreviewRes>(`/sources/${sourceId}/preview`)
      .then((res) => {
        if (active) setPreview(res);
      })
      .catch((e) => {
        if (active) setErr(e instanceof ApiError ? e.message : "Không tải được bản xem trước tài liệu");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [sourceId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (zoomImg) setZoomImg(null);
        else onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, zoomImg]);

  const modColor = moduleCode ? getModuleColor(moduleCode) : "";
  const effectiveFileId = preview?.file_id || fileId;
  const effectiveUrl = preview?.url || url;
  const images = preview?.images || [];

  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label={`Xem nguồn ${title}`}>
      <div className="modal-box" style={{ maxWidth: 1020, width: "94vw", maxHeight: "92vh" }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div className="row" style={{ gap: 8, minWidth: 0, flex: 1 }}>
            <strong style={{ fontSize: 15, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{title}</strong>
            {moduleCode && (
              <span
                className="badge"
                style={{ background: `${modColor}18`, color: modColor, borderColor: `${modColor}55`, fontWeight: 600 }}
              >
                {moduleCode}
              </span>
            )}
          </div>
          <div className="row" style={{ gap: 6, flexShrink: 0 }}>
            {effectiveUrl && (
              <a className="btn sm primary" href={effectiveUrl} target="_blank" rel="noopener noreferrer">
                Mở liên kết gốc ↗
              </a>
            )}
            {effectiveFileId && (
              <a className="btn sm" href={`/api/v1/files/${effectiveFileId}/download`} target="_blank" rel="noopener noreferrer">
                Tải tệp gốc
              </a>
            )}
            <button className="sm" onClick={onClose}>Đóng ✕</button>
          </div>
        </div>

        <div className="modal-body" style={{ padding: 0, background: "var(--panel-alt)", display: "flex", flexDirection: "column" }}>
          {err && <div className="err" style={{ padding: "14px 18px" }}>{err}</div>}
          {loading ? (
            <div className="muted" style={{ padding: 36, textAlign: "center" }}>Đang dựng bản xem trước hoàn chỉnh…</div>
          ) : preview ? (
            <>
              {images.length > 0 && (
                <div style={{ padding: "16px 20px", borderBottom: "1px solid var(--line)", background: "var(--panel)" }}>
                  <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 10 }}>
                    Hình ảnh thiết kế ({images.length}) — nhấn vào ảnh để phóng to:
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(210px, 1fr))", gap: 10 }}>
                    {images.map((im) => (
                      <button
                        key={im.file_id}
                        type="button"
                        onClick={() => setZoomImg(im)}
                        style={{
                          padding: 6,
                          border: "1px solid var(--line)",
                          borderRadius: 8,
                          background: "var(--panel-alt)",
                          display: "flex",
                          flexDirection: "column",
                          gap: 6,
                          cursor: "zoom-in",
                          textAlign: "left",
                        }}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={`/api/v1/files/${im.file_id}/download?inline=1`}
                          alt={im.filename}
                          style={{ width: "100%", height: 150, objectFit: "cover", borderRadius: 5 }}
                        />
                        <span style={{ fontSize: 12, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", width: "100%" }}>
                          {im.filename}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {preview.mode === "pdf" && effectiveFileId ? (
                <iframe
                  src={`/api/v1/files/${effectiveFileId}/download?inline=1`}
                  title={title}
                  style={{ width: "100%", height: "78vh", border: 0, background: "#fff" }}
                />
              ) : preview.html ? (
                <iframe
                  srcDoc={preview.html}
                  title={title}
                  sandbox="allow-popups allow-popups-to-escape-sandbox"
                  style={{ width: "100%", height: images.length > 0 ? "52vh" : "78vh", border: 0, background: "#fff" }}
                />
              ) : preview.mode === "download" && effectiveFileId ? (
                <div style={{ padding: 36, textAlign: "center" }}>
                  <p className="muted">Định dạng tệp này không hỗ trợ xem trực tiếp.</p>
                  <a className="btn primary" href={`/api/v1/files/${effectiveFileId}/download`} target="_blank" rel="noopener noreferrer">
                    Tải tệp gốc ({preview.filename || "tệp"})
                  </a>
                </div>
              ) : images.length === 0 ? (
                <div className="muted" style={{ padding: 36, textAlign: "center" }}>Nguồn này chưa có nội dung để hiển thị.</div>
              ) : null}
            </>
          ) : null}
        </div>
      </div>

      {zoomImg && (
        <div className="bh-lightbox" onClick={() => setZoomImg(null)}>
          <div className="bh-lightbox-inner" onClick={(e) => e.stopPropagation()}>
            <div className="bh-lightbox-bar">
              <strong>{zoomImg.filename}</strong>
              <button className="sm" onClick={() => setZoomImg(null)}>Đóng</button>
            </div>
            <div className="bh-lightbox-body">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={`/api/v1/files/${zoomImg.file_id}/download?inline=1`} alt={zoomImg.filename} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
