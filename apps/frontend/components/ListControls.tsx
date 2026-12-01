"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

export const DV5S_SUBMODULES = ["MAINT", "IOT", "SCM"] as const;

/** Mở rộng danh sách module đã chọn: nếu có DV5S thì tự động bao gồm MAINT, IOT, SCM. */
export function expandModuleSelection(selected: string[]): string[] {
  const out = new Set<string>();
  for (const raw of selected) {
    const up = String(raw || "").trim().toUpperCase();
    if (!up) continue;
    out.add(up);
    if (up === "DV5S") {
      for (const sub of DV5S_SUBMODULES) out.add(sub);
    }
  }
  return Array.from(out);
}

/** Chuẩn hóa danh sách option module, luôn thêm DV5S nếu có MAINT/IOT/SCM. */
export function withDv5sOption(modules: string[]): { value: string; label: string }[] {
  const set = new Set(modules.map((m) => String(m || "").trim().toUpperCase()).filter(Boolean));
  if (DV5S_SUBMODULES.some((sub) => set.has(sub))) {
    set.add("DV5S");
  }
  return Array.from(set)
    .sort()
    .map((m) => ({
      value: m,
      label: m === "DV5S" ? "DV5S (MAINT, IOT, SCM)" : m,
    }));
}

export function MultiSelect({
  options,
  value,
  onChange,
  placeholder = "Tất cả",
  autoExpandDv5s = false,
}: {
  options: { value: string; label: string }[];
  value: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  autoExpandDv5s?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const selectedSet = useMemo(() => new Set(value), [value]);
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return options;
    return options.filter((o) => o.label.toLowerCase().includes(q) || o.value.toLowerCase().includes(q));
  }, [options, search]);

  function toggle(v: string) {
    const next = new Set(selectedSet);
    if (next.has(v)) {
      next.delete(v);
      if (autoExpandDv5s && v === "DV5S") {
        for (const sub of DV5S_SUBMODULES) next.delete(sub);
      }
    } else {
      next.add(v);
      if (autoExpandDv5s && v === "DV5S") {
        for (const sub of DV5S_SUBMODULES) next.add(sub);
      }
    }
    onChange(Array.from(next));
  }

  const labelText = useMemo(() => {
    if (value.length === 0) return placeholder;
    if (value.length === 1) {
      return options.find((o) => o.value === value[0])?.label || value[0];
    }
    if (autoExpandDv5s && selectedSet.has("DV5S") && value.length === 4 && DV5S_SUBMODULES.every((s) => selectedSet.has(s))) {
      return "DV5S (MAINT, IOT, SCM)";
    }
    if (value.length === 2) {
      return value.map((v) => options.find((o) => o.value === v)?.label || v).join(", ");
    }
    return `Đã chọn ${value.length} mục`;
  }, [value, options, placeholder, autoExpandDv5s, selectedSet]);

  return (
    <div className="ms-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`ms-trigger${value.length > 0 ? " has-val" : ""}`}
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        title={value.length > 0 ? value.join(", ") : placeholder}
      >
        <span className="ms-label">{labelText}</span>
        <span className="ms-caret" aria-hidden="true">▾</span>
      </button>
      {open && (
        <div className="ms-menu" role="listbox" aria-multiselectable="true">
          {options.length > 7 && (
            <div className="ms-search-box">
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Tìm nhanh..."
                autoFocus
              />
            </div>
          )}
          <div className="ms-actions">
            <button
              type="button"
              className="sm"
              onClick={() => onChange(options.map((o) => o.value))}
              disabled={value.length === options.length && options.length > 0}
            >
              Chọn tất cả
            </button>
            <button type="button" className="sm" onClick={() => onChange([])} disabled={value.length === 0}>
              Bỏ chọn
            </button>
          </div>
          <div className="ms-list">
            {filtered.map((o) => (
              <label key={o.value} className="ms-opt">
                <input
                  type="checkbox"
                  checked={selectedSet.has(o.value)}
                  onChange={() => toggle(o.value)}
                />
                <span>{o.label}</span>
              </label>
            ))}
            {filtered.length === 0 && <div className="muted" style={{ padding: "8px 10px", fontSize: 12 }}>Không tìm thấy.</div>}
          </div>
        </div>
      )}
    </div>
  );
}

export function CreatedDateFilter({
  dateRange,
  onDateRange,
  dateFrom,
  onDateFrom,
  dateTo,
  onDateTo,
  years,
}: {
  dateRange: string;
  onDateRange: (v: string) => void;
  dateFrom: string;
  onDateFrom: (v: string) => void;
  dateTo: string;
  onDateTo: (v: string) => void;
  years?: string[];
}) {
  const yearList = useMemo(() => {
    const s = new Set<string>(["2026", "2025", "2024", ...(years || [])].filter((y) => /^\d{4}$/.test(y)));
    return Array.from(s).sort((a, b) => b.localeCompare(a));
  }, [years]);

  const isCustom = dateRange === "custom" || Boolean(dateFrom || dateTo);

  return (
    <div className="cdf-wrap">
      <select
        value={isCustom ? "custom" : dateRange}
        onChange={(e) => {
          const next = e.target.value;
          onDateRange(next);
          if (next !== "custom") {
            onDateFrom("");
            onDateTo("");
          }
        }}
      >
        <option value="week">Tuần này</option>
        <option value="today">Hôm nay</option>
        <option value="30d">30 ngày gần đây</option>
        <option value="month">Tháng này</option>
        {yearList.map((y) => (
          <option key={y} value={y}>Năm {y}</option>
        ))}
        <option value="custom">Chọn ngày cụ thể…</option>
        <option value="">Tất cả thời gian</option>
      </select>
      {isCustom && (
        <div className="cdf-dates">
          <input
            type="date"
            value={dateFrom}
            onChange={(e) => {
              onDateRange("custom");
              onDateFrom(e.target.value);
            }}
            title="Từ ngày (hoặc chọn 1 ngày cụ thể)"
            aria-label="Từ ngày"
          />
          <span className="muted" style={{ fontSize: 11 }}>–</span>
          <input
            type="date"
            value={dateTo}
            onChange={(e) => {
              onDateRange("custom");
              onDateTo(e.target.value);
            }}
            title="Đến ngày (để trống nếu lọc đúng 1 ngày)"
            aria-label="Đến ngày"
          />
        </div>
      )}
    </div>
  );
}

export function FilterToolbar({
  q,
  onQ,
  placeholder,
  sort,
  onSort,
  sortOptions,
  filtersOpen,
  onToggleFilters,
  activeFilterCount,
}: {
  q: string;
  onQ: (v: string) => void;
  placeholder: string;
  sort: string;
  onSort: (v: string) => void;
  sortOptions: { value: string; label: string }[];
  filtersOpen: boolean;
  onToggleFilters: () => void;
  activeFilterCount: number;
}) {
  return (
    <div className="bh-toolbar">
      <input
        className="grow"
        value={q}
        onChange={(e) => onQ(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
      />
      <div className="bh-sort-wrap" title="Sắp xếp danh sách">
        <span className="bh-icon-label" aria-hidden="true">⇅</span>
        <select value={sort} onChange={(e) => onSort(e.target.value)} aria-label="Sắp xếp">
          {sortOptions.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
      </div>
      <button
        type="button"
        className={`bh-filter-btn${filtersOpen || activeFilterCount > 0 ? " is-active" : ""}`}
        onClick={onToggleFilters}
        title="Mở / ẩn bộ lọc chi tiết"
        aria-expanded={filtersOpen}
      >
        <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
          <path d="M3 5h14l-5.5 6.2v4.3l-3-1.5v-2.8L3 5z" strokeLinejoin="round" />
        </svg>
        <span>Bộ lọc</span>
        {activeFilterCount > 0 && <span className="bh-filter-badge">{activeFilterCount}</span>}
      </button>
    </div>
  );
}

export function FilterPanel({
  open,
  onClear,
  activeCount,
  children,
}: {
  open: boolean;
  onClear: () => void;
  activeCount: number;
  children: ReactNode;
}) {
  if (!open) return null;
  return (
    <div className="bh-filter-panel">
      <div className="bh-filter-panel-head">
        <strong>Bộ lọc</strong>
        <button type="button" className="sm" onClick={onClear} disabled={activeCount === 0}>
          Xóa bộ lọc
        </button>
      </div>
      <div className="bh-filter-grid">{children}</div>
    </div>
  );
}

export function NumberedPagination({
  page,
  total,
  pageSize,
  onPage,
}: {
  page: number;
  total: number;
  pageSize: number;
  onPage: (p: number) => void;
}) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const pages: (number | "...")[] = [];
  if (totalPages <= 7) {
    for (let i = 1; i <= totalPages; i++) pages.push(i);
  } else {
    pages.push(1);
    if (page > 3) pages.push("...");
    const start = Math.max(2, page - 1);
    const end = Math.min(totalPages - 1, page + 1);
    for (let i = start; i <= end; i++) pages.push(i);
    if (page < totalPages - 2) pages.push("...");
    pages.push(totalPages);
  }

  return (
    <div className="bh-pagination">
      <span className="muted">
        Trang {page} / {totalPages} ({total.toLocaleString("vi-VN")} mục)
      </span>
      <div className="bh-page-nav">
        <button
          type="button"
          className="bh-page-btn"
          disabled={page <= 1}
          onClick={() => onPage(page - 1)}
          aria-label="Trang trước"
        >
          ‹
        </button>
        {pages.map((p, idx) =>
          p === "..." ? (
            <span key={`d-${idx}`} className="bh-page-dots">…</span>
          ) : (
            <button
              key={p}
              type="button"
              className={`bh-page-btn${p === page ? " active" : ""}`}
              onClick={() => onPage(p)}
              aria-current={p === page ? "page" : undefined}
            >
              {p}
            </button>
          )
        )}
        <button
          type="button"
          className="bh-page-btn"
          disabled={page >= totalPages}
          onClick={() => onPage(page + 1)}
          aria-label="Trang sau"
        >
          ›
        </button>
      </div>
    </div>
  );
}
