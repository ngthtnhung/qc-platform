"use client";

import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import type { TaskParam } from "@/lib/api";

type ParamUsage = {
  key: string;
  lines: number[];
  kind: "param" | "prefix";
};

type AdjustableLiteral = {
  id: string;
  line: number;
  method: string;
  quote: string;
  value: string;
  rawMatch: string;
  suggestedKey: string;
};

type HistorySnap = {
  value: string;
  selStart: number;
  selEnd: number;
};

type ScriptEditorProps = {
  script: string;
  params: TaskParam[];
  onChangeScript: (next: string) => void;
  onChangeParams?: (next: TaskParam[]) => void;
  readOnly?: boolean;
  minHeight?: number;
};

const PARAM_GRID: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "minmax(110px,1.1fr) minmax(100px,1fr) 100px minmax(140px,1.5fr) 64px 56px",
  gap: 6,
  alignItems: "center",
  minWidth: 640,
};
const PARAM_CELL: CSSProperties = {
  width: "100%",
  boxSizing: "border-box",
  height: 30,
  fontSize: 12,
  margin: 0,
  minWidth: 0,
};

function slugKey(raw: string, existing: Set<string>): string {
  const folded = raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[đĐ]/g, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  let base = folded || "gia_tri";
  if (/^\d/.test(base)) base = `p_${base}`;
  base = base.slice(0, 26);
  let k = base;
  let i = 2;
  while (existing.has(k)) {
    k = `${base.slice(0, 23)}_${i++}`;
  }
  return k;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

const LINE_TOKEN_RE =
  /(\/\/.*$)|(ctx\.(?:val|has|list)\(\s*(['"`])[^'"`]+\3(?:\s*,\s*(['"`])(?:\\.|[^\\])*?\4)?\s*\)|ctx\.params\.[A-Za-z0-9_]+|ctx\.params\[['"`][A-Za-z0-9_]+['"`]\]|ctx\.testPrefix|pickOption\([^)]+\)|attachFiles\([^)]+\))|(\b(?:step|assert|openPopup|expectDownload|pickOption|attachFiles|await|async|const|let|return|if|else|for|try|catch|finally|page)\b)|((['"`])(?:\\.|(?!\7)[^\\])*?\7)/g;

function highlightLineHtml(line: string): string {
  if (!line) return " ";
  let out = "";
  let last = 0;
  LINE_TOKEN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = LINE_TOKEN_RE.exec(line)) !== null) {
    if (m.index > last) out += escapeHtml(line.slice(last, m.index));
    const tok = m[0];
    if (m[1]) {
      const isStepComment = /^\s*\/\/\s*(?:Bước|Step|Kỳ vọng|Expected|Dữ liệu|Test Case|Nguồn gốc)\b/i.test(tok);
      out += `<span class="${isStepComment ? "se-tok-step-comment" : "se-tok-comment"}">${escapeHtml(tok)}</span>`;
    } else if (m[2]) {
      out += `<span class="se-tok-param">${escapeHtml(tok)}</span>`;
    } else if (m[5]) {
      out += `<span class="se-tok-kw">${escapeHtml(tok)}</span>`;
    } else if (m[6]) {
      out += `<span class="se-tok-str">${escapeHtml(tok)}</span>`;
    } else {
      out += escapeHtml(tok);
    }
    last = m.index + tok.length;
  }
  if (last < line.length) out += escapeHtml(line.slice(last));
  return out || " ";
}

export function ScriptEditor({
  script,
  params,
  onChangeScript,
  onChangeParams,
  readOnly = false,
  minHeight = 340,
}: ScriptEditorProps) {
  const taRef = useRef<HTMLTextAreaElement | null>(null);
  const preRef = useRef<HTMLPreElement | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);

  const [activeLine, setActiveLine] = useState<number | null>(null);
  const [newParamKey, setNewParamKey] = useState("");
  const [newParamVal, setNewParamVal] = useState("");
  const [showLiterals, setShowLiterals] = useState(false);
  const [showParamDetails, setShowParamDetails] = useState(false);

  // Undo / Redo stack chuẩn cho Controlled Textarea (hỗ trợ Ctrl+Z / Ctrl+Y)
  const historyRef = useRef<HistorySnap[]>([{ value: script || "", selStart: 0, selEnd: 0 }]);
  const histIdxRef = useRef(0);
  const internalEditRef = useRef(false);

  useEffect(() => {
    if (internalEditRef.current) {
      internalEditRef.current = false;
      return;
    }
    const cur = historyRef.current[histIdxRef.current]?.value ?? "";
    if ((script || "") !== cur) {
      const sliced = historyRef.current.slice(0, histIdxRef.current + 1);
      sliced.push({ value: script || "", selStart: 0, selEnd: 0 });
      if (sliced.length > 100) sliced.shift();
      historyRef.current = sliced;
      histIdxRef.current = sliced.length - 1;
    }
  }, [script]);

  function commitScriptChange(next: string, nextStart?: number, nextEnd?: number) {
    const start = nextStart ?? taRef.current?.selectionStart ?? next.length;
    const end = nextEnd ?? taRef.current?.selectionEnd ?? start;
    const base = historyRef.current.slice(0, histIdxRef.current + 1);
    if (base[base.length - 1]?.value !== next) {
      base.push({ value: next, selStart: start, selEnd: end });
      if (base.length > 100) base.shift();
      historyRef.current = base;
      histIdxRef.current = base.length - 1;
    }
    internalEditRef.current = true;
    onChangeScript(next);
  }

  function undoScript() {
    if (readOnly || histIdxRef.current <= 0) return;
    histIdxRef.current -= 1;
    const snap = historyRef.current[histIdxRef.current];
    if (!snap) return;
    internalEditRef.current = true;
    onChangeScript(snap.value);
    requestAnimationFrame(() => {
      if (taRef.current) {
        taRef.current.focus();
        taRef.current.setSelectionRange(snap.selStart, snap.selEnd);
      }
    });
  }

  function redoScript() {
    if (readOnly || histIdxRef.current >= historyRef.current.length - 1) return;
    histIdxRef.current += 1;
    const snap = historyRef.current[histIdxRef.current];
    if (!snap) return;
    internalEditRef.current = true;
    onChangeScript(snap.value);
    requestAnimationFrame(() => {
      if (taRef.current) {
        taRef.current.focus();
        taRef.current.setSelectionRange(snap.selStart, snap.selEnd);
      }
    });
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (readOnly) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.altKey) {
      const k = e.key.toLowerCase();
      if (k === "z" && !e.shiftKey) {
        e.preventDefault();
        undoScript();
        return;
      }
      if ((k === "z" && e.shiftKey) || k === "y") {
        e.preventDefault();
        redoScript();
        return;
      }
    }
    if (e.key === "Tab" && taRef.current) {
      e.preventDefault();
      const s = taRef.current.selectionStart;
      const en = taRef.current.selectionEnd;
      const next = (script || "").slice(0, s) + "  " + (script || "").slice(en);
      commitScriptChange(next, s + 2, s + 2);
      requestAnimationFrame(() => {
        if (taRef.current) {
          taRef.current.setSelectionRange(s + 2, s + 2);
        }
      });
    }
  }

  const lines = useMemo(() => (script || "").split("\n"), [script]);

  const highlightedHtml = useMemo(() => {
    return lines
      .map((l, i) => {
        const cls = activeLine === i + 1 ? "se-line is-active" : "se-line";
        return `<div class="${cls}">${highlightLineHtml(l)}</div>`;
      })
      .join("");
  }, [lines, activeLine]);

  // Quét vị trí các tham số thực sự & chuỗi nhập liệu có thể tham số hóa
  const { usages, literals } = useMemo(() => {
    const map = new Map<string, { lines: number[]; kind: "param" | "prefix" }>();
    const lits: AdjustableLiteral[] = [];
    const existingKeys = new Set(params.map((p) => p.key));

    lines.forEach((line, idx) => {
      const ln = idx + 1;
      const pRe =
        /ctx\.(?:val|has|list)\(\s*(['"`])([A-Za-z][A-Za-z0-9_]*)\1|ctx\.params\.([A-Za-z][A-Za-z0-9_]*)|ctx\.params\[(['"`])([A-Za-z][A-Za-z0-9_]*)\4\]|(?:pickOption|attachFiles)\([^,]+,\s*(['"`])([A-Za-z][A-Za-z0-9_]*)\6/g;
      let m: RegExpExecArray | null;
      while ((m = pRe.exec(line)) !== null) {
        const key = m[2] || m[3] || m[5] || m[7];
        if (!key) continue;
        const entry = map.get(key) || { lines: [], kind: "param" as const };
        if (!entry.lines.includes(ln)) entry.lines.push(ln);
        map.set(key, entry);
      }
      if (line.includes("ctx.testPrefix")) {
        const entry = map.get("testPrefix") || { lines: [], kind: "prefix" as const };
        if (!entry.lines.includes(ln)) entry.lines.push(ln);
        map.set("testPrefix", entry);
      }
      if (!/ctx\.val\(/.test(line)) {
        const fillRe = /\.(fill|selectOption)\(\s*(['"])([^'"\\]*(?:\\.[^'"\\]*)*)\2\s*\)/g;
        let fm: RegExpExecArray | null;
        while ((fm = fillRe.exec(line)) !== null) {
          lits.push({
            id: `${ln}-${fm.index}`,
            line: ln,
            method: fm[1],
            quote: fm[2],
            value: fm[3],
            rawMatch: fm[0],
            suggestedKey: slugKey(fm[3] || fm[1], existingKeys),
          });
        }
        const optRe = /getByRole\(\s*['"]option['"]\s*,\s*\{\s*name:\s*(['"])([^'"]+)\1/g;
        let om: RegExpExecArray | null;
        while ((om = optRe.exec(line)) !== null) {
          lits.push({
            id: `${ln}-opt-${om.index}`,
            line: ln,
            method: "option",
            quote: om[1],
            value: om[2],
            rawMatch: om[0],
            suggestedKey: slugKey(om[2], existingKeys),
          });
        }
      }
    });

    for (const p of params) {
      if (!map.has(p.key)) map.set(p.key, { lines: [], kind: "param" });
    }

    const outUsages: ParamUsage[] = Array.from(map.entries()).map(([key, v]) => ({
      key,
      lines: v.lines,
      kind: v.kind,
    }));
    return { usages: outUsages, literals: lits.slice(0, 12) };
  }, [lines, params]);

  function syncScroll() {
    if (!taRef.current) return;
    const { scrollTop, scrollLeft } = taRef.current;
    if (preRef.current) {
      preRef.current.scrollTop = scrollTop;
      preRef.current.scrollLeft = scrollLeft;
    }
    if (gutterRef.current) {
      gutterRef.current.scrollTop = scrollTop;
    }
  }

  function jumpToLine(lineNo: number) {
    setActiveLine(lineNo);
    if (!taRef.current) return;
    const lineHeight = 21;
    const targetTop = Math.max(0, (lineNo - 3) * lineHeight);
    taRef.current.scrollTop = targetTop;
    syncScroll();
    const pos = lines.slice(0, lineNo - 1).reduce((acc, l) => acc + l.length + 1, 0);
    taRef.current.focus();
    taRef.current.setSelectionRange(pos, pos + (lines[lineNo - 1]?.length ?? 0));
  }

  function updateParamValue(key: string, val: string) {
    if (!onChangeParams) return;
    const exists = params.some((p) => p.key === key);
    if (exists) {
      onChangeParams(params.map((p) => (p.key === key ? { ...p, value: val } : p)));
    } else {
      onChangeParams([...params, { key, label: key, type: "text", value: val, auto: true, fallback: "first" }]);
    }
  }

  function insertParamSnippet() {
    const cleanKey = slugKey(newParamKey || "tham_so", new Set(params.map((p) => p.key)));
    const val = newParamVal || "giá trị mới";
    if (onChangeParams) {
      onChangeParams([...params, { key: cleanKey, label: newParamKey.trim() || cleanKey, type: "text", value: val, auto: true, fallback: "first" }]);
    }
    const snippet = `\n// Tham số ${cleanKey}\nctx.val('${cleanKey}', ${JSON.stringify(val)})`;
    if (taRef.current && typeof taRef.current.selectionStart === "number") {
      const start = taRef.current.selectionStart;
      const end = taRef.current.selectionEnd;
      const next = script.slice(0, start) + snippet + script.slice(end);
      commitScriptChange(next, start + snippet.length, start + snippet.length);
    } else {
      commitScriptChange(script + snippet);
    }
    setNewParamKey("");
    setNewParamVal("");
  }

  function replaceLiteralValue(lit: AdjustableLiteral, nextVal: string) {
    const nextLines = [...lines];
    const lineIdx = lit.line - 1;
    if (!nextLines[lineIdx]) return;
    if (lit.method === "option") {
      nextLines[lineIdx] = nextLines[lineIdx].replace(
        lit.rawMatch,
        `getByRole('option', { name: ${lit.quote}${nextVal}${lit.quote}`,
      );
    } else {
      nextLines[lineIdx] = nextLines[lineIdx].replace(
        lit.rawMatch,
        `.${lit.method}(${lit.quote}${nextVal}${lit.quote})`,
      );
    }
    commitScriptChange(nextLines.join("\n"));
  }

  function parameterizeLiteral(lit: AdjustableLiteral) {
    if (!onChangeParams || lit.method === "option") return;
    const key = slugKey(lit.suggestedKey, new Set(params.map((p) => p.key)));
    onChangeParams([
      ...params,
      { key, label: lit.value || key, type: "text", value: lit.value, auto: true, fallback: "first" },
    ]);
    const nextLines = [...lines];
    const lineIdx = lit.line - 1;
    if (!nextLines[lineIdx]) return;
    nextLines[lineIdx] = nextLines[lineIdx].replace(
      lit.rawMatch,
      `.${lit.method}(ctx.val('${key}', ${JSON.stringify(lit.value)}))`,
    );
    commitScriptChange(nextLines.join("\n"));
    jumpToLine(lit.line);
  }

  const paramMetaMap = Object.fromEntries(params.map((p) => [p.key, p]));

  return (
    <div className="se-wrap">
      {/* 1 thanh Tham số gọn gàng duy nhất */}
      <div className="se-param-bar">
        <div className="row" style={{ justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <strong style={{ fontSize: 12.5 }}>
            Tham số biến thiên · {usages.length} mục
          </strong>
          <div className="row" style={{ gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            <div className="se-legend">
              <span className="se-leg-item"><i className="se-dot param" /> Tham số đổi được</span>
              <span className="se-leg-item"><i className="se-dot kw" /> Lệnh Playwright</span>
            </div>
            {!readOnly && onChangeParams && (
              <button
                type="button"
                className="sm"
                style={{ fontSize: 11.5, padding: "2px 8px" }}
                onClick={() => setShowParamDetails((v) => !v)}
              >
                {showParamDetails ? "Thu gọn cấu hình tham số" : "Cấu hình chi tiết tham số"}
              </button>
            )}
          </div>
        </div>

        {usages.length > 0 ? (
          <div className="se-chip-list">
            {usages.map((u) => {
              const p = paramMetaMap[u.key];
              const isPrefix = u.kind === "prefix";
              return (
                <div key={u.key} className="se-param-chip">
                  <button
                    type="button"
                    className="se-chip-loc"
                    onClick={() => u.lines[0] && jumpToLine(u.lines[0])}
                    disabled={u.lines.length === 0}
                    title={u.lines.length ? `Nhảy tới dòng ${u.lines.join(", ")}` : "Chưa dùng trong script"}
                  >
                    <span className="se-dot param" />
                    <code>{isPrefix ? "ctx.testPrefix" : u.key}</code>
                    <span className="se-line-tag">
                      {u.lines.length ? `Dòng ${u.lines.join(",")}` : "Chưa gắn"}
                    </span>
                  </button>
                  {!isPrefix && onChangeParams && !readOnly && (
                    p?.type === "select" && p.options?.length ? (
                      <select
                        value={p.value}
                        onChange={(e) => updateParamValue(u.key, e.target.value)}
                        style={{ width: "auto", padding: "2px 6px", fontSize: 12 }}
                        aria-label={`Chọn giá trị cho ${u.key}`}
                      >
                        {p.options.map((opt) => (
                          <option key={opt} value={opt}>{opt}</option>
                        ))}
                      </select>
                    ) : (
                      <input
                        value={p?.value ?? ""}
                        onChange={(e) => updateParamValue(u.key, e.target.value)}
                        placeholder="Giá trị mặc định…"
                        style={{ width: 150, padding: "2px 6px", fontSize: 12 }}
                        aria-label={`Giá trị tham số ${u.key}`}
                      />
                    )
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="muted" style={{ fontSize: 12 }}>
            Chưa có tham số <code>ctx.val</code> nào trong code.
          </div>
        )}

        {showParamDetails && !readOnly && onChangeParams && params.length > 0 && (
          <div style={{ display: "flex", flexDirection: "column", gap: 4, marginTop: 4, overflowX: "auto" }}>
            <div style={{ ...PARAM_GRID, fontSize: 11, fontWeight: 600, color: "var(--muted, #888)", whiteSpace: "nowrap" }}>
              <span>Nhãn</span>
              <span>Khóa</span>
              <span>Kiểu</span>
              <span>Giá trị</span>
              <span title="Khi chạy nhiều lần, tự thêm số 1..N vào giá trị" style={{ textAlign: "center", cursor: "help" }}>Đánh số</span>
              <span style={{ textAlign: "center" }}>Xóa</span>
            </div>
            {params.map((p, idx) => {
              const upd = (patch: Partial<TaskParam>) =>
                onChangeParams(params.map((x, j) => (j === idx ? { ...x, ...patch } : x)));
              return (
                <div key={idx} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <div style={PARAM_GRID}>
                  <input value={p.label} onChange={(e) => upd({ label: e.target.value })} placeholder="Nhãn hiển thị" style={PARAM_CELL} />
                  <input
                    value={p.key}
                    onChange={(e) => upd({ key: e.target.value })}
                    placeholder="Khóa biến"
                    style={{ ...PARAM_CELL, fontFamily: "ui-monospace, monospace" }}
                  />
                  <select value={p.type} onChange={(e) => upd({ type: e.target.value })} style={PARAM_CELL}>
                    <option value="text">Văn bản</option>
                    <option value="select">Lựa chọn</option>
                    <option value="number">Số</option>
                    <option value="date">Ngày</option>
                    <option value="multiline">Nhiều dòng</option>
                    <option value="list">Danh sách</option>
                  </select>
                  <input
                    value={p.value}
                    onChange={(e) => upd({ value: e.target.value })}
                    placeholder="Giá trị"
                    style={PARAM_CELL}
                  />
                  <span style={{ textAlign: "center" }}>
                    <input
                      type="checkbox"
                      checked={!!p.numbered}
                      onChange={(e) => upd({ numbered: e.target.checked })}
                      title="Khi chạy nhiều lần, tự thêm số 1..N vào giá trị"
                      style={{ width: 16, height: 16, margin: 0 }}
                    />
                  </span>
                  <button type="button" className="sm danger" style={{ ...PARAM_CELL, whiteSpace: "nowrap", padding: "0 4px" }} onClick={() => onChangeParams(params.filter((_, j) => j !== idx))}>
                    Xóa
                  </button>
                </div>
                {p.type === "select" && (
                  <input
                    value={(p.options || []).join(", ")}
                    onChange={(e) => upd({ options: e.target.value.split(",").map((x) => x.trim()).filter(Boolean) })}
                    placeholder="Các lựa chọn cách nhau dấu phẩy"
                    style={{ ...PARAM_CELL, minWidth: 640 }}
                  />
                )}
                </div>
              );
            })}
          </div>
        )}

        {literals.length > 0 && !readOnly && (
          <div style={{ marginTop: 2 }}>
            <button
              type="button"
              className="sm"
              style={{ fontSize: 11.5, padding: "2px 8px" }}
              onClick={() => setShowLiterals((s) => !s)}
            >
              {showLiterals ? "▾ Ẩn" : "▸ Tách thêm"} chuỗi nhập liệu thành tham số · {literals.length}
            </button>
            {showLiterals && (
              <div className="se-lit-list">
                {literals.map((lit) => (
                  <div key={lit.id} className="se-lit-row">
                    <button
                      type="button"
                      className="sm"
                      style={{ padding: "1px 6px", fontSize: 11 }}
                      onClick={() => jumpToLine(lit.line)}
                    >
                      Dòng {lit.line} · {lit.method}
                    </button>
                    <input
                      value={lit.value}
                      onChange={(e) => replaceLiteralValue(lit, e.target.value)}
                      style={{ width: 190, padding: "2px 6px", fontSize: 12 }}
                    />
                    {lit.method !== "option" && onChangeParams && (
                      <button
                        type="button"
                        className="sm"
                        style={{ padding: "2px 8px", fontSize: 11 }}
                        onClick={() => parameterizeLiteral(lit)}
                      >
                        Biến thành tham số
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {!readOnly && (
          <div className="row" style={{ marginTop: 4, gap: 6, flexWrap: "wrap", justifyContent: "space-between" }}>
            <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
              <input
                value={newParamKey}
                onChange={(e) => setNewParamKey(e.target.value)}
                placeholder="Tên tham số mới"
                style={{ width: 155, padding: "4px 8px", fontSize: 12 }}
              />
              <input
                value={newParamVal}
                onChange={(e) => setNewParamVal(e.target.value)}
                placeholder="Giá trị mặc định"
                style={{ width: 155, padding: "4px 8px", fontSize: 12 }}
              />
              <button type="button" className="sm" onClick={insertParamSnippet}>
                + Chèn tham số
              </button>
              <button
                type="button"
                className="sm"
                onClick={() => {
                  const addon =
                    (script ? script.trimEnd() + "\n\n" : "") +
                    "// Bước bổ sung\nawait step('Bước kiểm tra bổ sung', async () => {\n  assert(Boolean(page.url()), 'Kiểm tra điều kiện mong đợi');\n});\n";
                  commitScriptChange(addon);
                }}
              >
                + Thêm bước code
              </button>
            </div>
            <div className="row" style={{ gap: 4 }}>
              <button
                type="button"
                className="sm"
                onClick={undoScript}
                disabled={histIdxRef.current <= 0}
                title="Hoàn tác Ctrl+Z"
              >
                Hoàn tác
              </button>
              <button
                type="button"
                className="sm"
                onClick={redoScript}
                disabled={histIdxRef.current >= historyRef.current.length - 1}
                title="Làm lại Ctrl+Y"
              >
                Làm lại
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Trình soạn thảo code có đánh số dòng & tương phản cao cả Sáng/Tối */}
      <div className="se-editor-box" style={{ minHeight }}>
        <div className="se-gutter" ref={gutterRef} aria-hidden="true">
          {lines.map((_, i) => (
            <div key={i} className={`se-gline${activeLine === i + 1 ? " is-active" : ""}`}>
              {i + 1}
            </div>
          ))}
        </div>
        <div className="se-code-stack" style={{ minHeight }}>
          <pre
            ref={preRef}
            className="se-highlight"
            aria-hidden="true"
            dangerouslySetInnerHTML={{ __html: highlightedHtml }}
          />
          <textarea
            ref={taRef}
            className="se-textarea"
            value={script}
            readOnly={readOnly}
            spellCheck={false}
            autoCapitalize="off"
            autoComplete="off"
            autoCorrect="off"
            onScroll={syncScroll}
            onKeyDown={handleKeyDown}
            onChange={(e) => commitScriptChange(e.target.value, e.target.selectionStart, e.target.selectionEnd)}
            onClick={() => {
              if (!taRef.current) return;
              const upToCaret = script.slice(0, taRef.current.selectionStart);
              setActiveLine(upToCaret.split("\n").length);
            }}
            onKeyUp={() => {
              if (!taRef.current) return;
              const upToCaret = script.slice(0, taRef.current.selectionStart);
              setActiveLine(upToCaret.split("\n").length);
            }}
          />
        </div>
      </div>
    </div>
  );
}
