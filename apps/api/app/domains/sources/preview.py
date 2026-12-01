"""Render bản xem trước hoàn chỉnh (full document preview HTML) cho tệp nguồn (.docx, .html, .md, .txt, .pdf)."""
from __future__ import annotations

import base64
import html
import io
import re

_DOC_CSS = """
  body {
    margin: 0;
    padding: 28px 36px;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
    font-size: 14px;
    line-height: 1.65;
    color: #1e293b;
    background: #ffffff;
    max-width: 880px;
    margin-left: auto;
    margin-right: auto;
    word-break: break-word;
  }
  h1 { font-size: 22px; margin: 18px 0 10px; padding-bottom: 6px; border-bottom: 1px solid #e2e8f0; color: #0f172a; }
  h2 { font-size: 18px; margin: 16px 0 8px; color: #0f172a; }
  h3 { font-size: 15.5px; margin: 14px 0 6px; color: #1e293b; }
  h4, h5, h6 { font-size: 14px; margin: 12px 0 4px; color: #334155; }
  p { margin: 6px 0 10px; }
  ul, ol { margin: 6px 0 10px; padding-left: 24px; }
  li { margin: 3px 0; }
  table { width: 100%; border-collapse: collapse; margin: 12px 0 16px; font-size: 13px; }
  th, td { border: 1px solid #cbd5e1; padding: 7px 10px; text-align: left; vertical-align: top; }
  tr:first-child th, tr:first-child td { background: #f8fafc; font-weight: 600; }
  pre, code { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 12.5px; }
  code { background: #f1f5f9; padding: 1px 5px; border-radius: 4px; }
  pre { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 12px 14px; overflow-x: auto; white-space: pre-wrap; }
  blockquote { margin: 10px 0; padding: 8px 14px; border-left: 3px solid #3b82f6; background: #f8fafc; color: #334155; }
  img { max-width: 100%; height: auto; border-radius: 6px; margin: 8px 0; border: 1px solid #e2e8f0; }
  hr { border: 0; border-top: 1px solid #e2e8f0; margin: 16px 0; }
  a { color: #2563eb; text-decoration: underline; }
"""


def _wrap_doc(body_html: str) -> str:
    return (
        "<!doctype html><html><head><meta charset='utf-8'>"
        f"<style>{_DOC_CSS}</style></head><body>{body_html}</body></html>"
    )


def _sanitize_html(raw: str) -> str:
    """Loại bỏ script/iframe/event handler nguy hiểm nhưng giữ nguyên bố cục HTML tài liệu."""
    s = re.sub(r"<(script|iframe|object|embed|form|meta|base)\b[^>]*>.*?</\1>", "", raw, flags=re.I | re.S)
    s = re.sub(r"<(script|iframe|object|embed|meta|base)\b[^>]*/?>", "", s, flags=re.I)
    s = re.sub(r"\s+on[a-z]+\s*=\s*(?:\"[^\"]*\"|'[^']*'|[^\s>]+)", "", s, flags=re.I)
    s = re.sub(r"(href|src)\s*=\s*([\"'])\s*javascript:[^\"']*\2", r"\1=\2#\2", s, flags=re.I)
    if "<html" in s.lower() and "<body" in s.lower():
        return s
    return _wrap_doc(s)


def _render_docx_runs(p_el, doc) -> str:
    from docx.oxml.ns import qn

    out: list[str] = []
    for child in p_el:
        tag = child.tag
        if tag == qn("w:r"):
            # Kiểm tra ảnh nhúng trong run
            for blip in child.iter(qn("a:blip")):
                rid = blip.get(qn("r:embed"))
                if rid and rid in doc.part.related_parts:
                    rel_part = doc.part.related_parts[rid]
                    ctype = getattr(rel_part, "content_type", "") or "image/png"
                    if ctype.startswith("image/"):
                        b64 = base64.b64encode(rel_part.blob).decode("ascii")
                        out.append(f'<img src="data:{ctype};base64,{b64}" alt="image" />')
            txt_parts = []
            for sub in child:
                if sub.tag == qn("w:t") and sub.text:
                    txt_parts.append(html.escape(sub.text))
                elif sub.tag == qn("w:tab"):
                    txt_parts.append("&emsp;")
                elif sub.tag == qn("w:br"):
                    txt_parts.append("<br/>")
            text_html = "".join(txt_parts)
            if not text_html:
                continue
            rpr = child.find(qn("w:rPr"))
            if rpr is not None:
                if rpr.find(qn("w:b")) is not None:
                    text_html = f"<strong>{text_html}</strong>"
                if rpr.find(qn("w:i")) is not None:
                    text_html = f"<em>{text_html}</em>"
                if rpr.find(qn("w:u")) is not None:
                    text_html = f"<u>{text_html}</u>"
                if rpr.find(qn("w:strike")) is not None:
                    text_html = f"<s>{text_html}</s>"
            out.append(text_html)
        elif tag == qn("w:hyperlink"):
            inner = _render_docx_runs(child, doc)
            rid = child.get(qn("r:id"))
            href = ""
            if rid and rid in doc.part.rels:
                href = str(doc.part.rels[rid].target_ref or "")
            if href and re.match(r"^https?://", href, re.I):
                out.append(f'<a href="{html.escape(href, quote=True)}" target="_blank" rel="noopener noreferrer">{inner}</a>')
            else:
                out.append(inner)
    return "".join(out)


def render_docx_html(data: bytes) -> str:
    """Chuyển tệp .docx thành trang HTML hoàn chỉnh giữ nguyên thứ tự heading, đoạn văn, bảng biểu và ảnh nhúng."""
    from docx import Document
    from docx.oxml.ns import qn

    doc = Document(io.BytesIO(data))
    blocks: list[str] = []
    in_list = False

    def _close_list() -> None:
        nonlocal in_list
        if in_list:
            blocks.append("</ul>")
            in_list = False

    for child in doc.element.body:
        tag = child.tag
        if tag == qn("w:p"):
            inner = _render_docx_runs(child, doc)
            if not inner.strip():
                continue
            ppr = child.find(qn("w:pPr"))
            style_name = ""
            is_num = False
            if ppr is not None:
                pstyle = ppr.find(qn("w:pStyle"))
                if pstyle is not None:
                    style_name = str(pstyle.get(qn("w:val")) or "")
                is_num = ppr.find(qn("w:numPr")) is not None
            m_h = re.match(r"^(?:Heading|Title)\s*(\d)?$", style_name, re.I)
            if m_h:
                _close_list()
                lvl = min(6, max(1, int(m_h.group(1) or 1)))
                blocks.append(f"<h{lvl}>{inner}</h{lvl}>")
            elif is_num or "list" in style_name.lower():
                if not in_list:
                    blocks.append("<ul>")
                    in_list = True
                blocks.append(f"<li>{inner}</li>")
            else:
                _close_list()
                blocks.append(f"<p>{inner}</p>")
        elif tag == qn("w:tbl"):
            _close_list()
            rows_html: list[str] = []
            for r_idx, tr in enumerate(child.findall(qn("w:tr"))):
                cells_html: list[str] = []
                cell_tag = "th" if r_idx == 0 else "td"
                for tc in tr.findall(qn("w:tc")):
                    cell_parts = [_render_docx_runs(p, doc) for p in tc.findall(qn("w:p"))]
                    cell_body = "<br/>".join(x for x in cell_parts if x.strip()) or "&nbsp;"
                    cells_html.append(f"<{cell_tag}>{cell_body}</{cell_tag}>")
                if cells_html:
                    rows_html.append("<tr>" + "".join(cells_html) + "</tr>")
            if rows_html:
                blocks.append("<table>" + "".join(rows_html) + "</table>")

    _close_list()
    return _wrap_doc("".join(blocks) or "<p><em>Tài liệu trống.</em></p>")


def _md_inline(line: str) -> str:
    s = html.escape(line)
    s = re.sub(r"`([^`]+)`", r"<code>\1</code>", s)
    s = re.sub(r"\*\*([^*]+)\*\*", r"<strong>\1</strong>", s)
    s = re.sub(r"\*([^*]+)\*", r"<em>\1</em>", s)
    s = re.sub(
        r"\[([^\]]+)\]\((https?://[^)]+)\)",
        r'<a href="\2" target="_blank" rel="noopener noreferrer">\1</a>',
        s,
    )
    return s


def render_markdown_html(text: str) -> str:
    lines = text.replace("\r\n", "\n").split("\n")
    out: list[str] = []
    in_code = False
    in_list = False
    code_buf: list[str] = []

    def _close_list() -> None:
        nonlocal in_list
        if in_list:
            out.append("</ul>")
            in_list = False

    for line in lines:
        if line.strip().startswith("```"):
            _close_list()
            if in_code:
                out.append(f"<pre><code>{html.escape(chr(10).join(code_buf))}</code></pre>")
                code_buf.clear()
                in_code = False
            else:
                in_code = True
            continue
        if in_code:
            code_buf.append(line)
            continue
        s = line.strip()
        if not s:
            _close_list()
            continue
        mh = re.match(r"^(#{1,6})\s+(.+)$", s)
        if mh:
            _close_list()
            lvl = len(mh.group(1))
            out.append(f"<h{lvl}>{_md_inline(mh.group(2))}</h{lvl}>")
            continue
        if re.match(r"^[-*•]\s+", s) or re.match(r"^\d+\.\s+", s):
            if not in_list:
                out.append("<ul>")
                in_list = True
            item = re.sub(r"^(?:[-*•]|\d+\.)\s+", "", s)
            out.append(f"<li>{_md_inline(item)}</li>")
            continue
        _close_list()
        if s.startswith(">"):
            out.append(f"<blockquote>{_md_inline(s.lstrip('>').strip())}</blockquote>")
        elif re.match(r"^-{3,}$|^\*{3,}$", s):
            out.append("<hr/>")
        else:
            out.append(f"<p>{_md_inline(s)}</p>")
    _close_list()
    if in_code and code_buf:
        out.append(f"<pre><code>{html.escape(chr(10).join(code_buf))}</code></pre>")
    return _wrap_doc("".join(out) or "<p><em>Tài liệu trống.</em></p>")


def build_file_preview(data: bytes, filename: str, mime: str) -> dict:
    ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    if ext == "pdf" or mime == "application/pdf":
        return {"mode": "pdf", "filename": filename}
    if ext == "docx" or "wordprocessingml" in mime:
        return {"mode": "html", "html": render_docx_html(data), "filename": filename}
    if ext in ("html", "htm") or mime == "text/html":
        text = data.decode("utf-8-sig", errors="replace")
        return {"mode": "html", "html": _sanitize_html(text), "filename": filename}
    if ext == "md" or mime == "text/markdown":
        text = data.decode("utf-8-sig", errors="replace")
        return {"mode": "html", "html": render_markdown_html(text), "filename": filename}
    if mime.startswith("text/") or ext in ("txt", "log", "csv", "json"):
        text = data.decode("utf-8-sig", errors="replace")
        return {"mode": "html", "html": _wrap_doc(f"<pre>{html.escape(text)}</pre>"), "filename": filename}
    return {"mode": "download", "filename": filename}
