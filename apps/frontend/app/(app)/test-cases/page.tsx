"use client";

import { Fragment, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  api,
  ApiError,
  type Account,
  type AutomationMode,
  type AutoTask,
  type BugItem,
  type Environment,
  type ModuleInfo,
  type TaskFunctionItem,
  type TaskParam,
  type TestCaseDraft,
  type TestFolder,
  type TestStep,
} from "@/lib/api";
import { ScriptEditor } from "@/components/ScriptEditor";
import { Icon } from "@/components/Icon";
import { LiveRunModal } from "@/components/LiveRunModal";
import { getModuleColor } from "@/lib/ui-prefs";
import { parseStepsFromScript } from "@/lib/steps";

const MODE_LABEL: Record<AutomationMode, { label: string; cls: string }> = {
  AUTO: { label: "Tự động", cls: "ok" },
  SEMI_AUTO: { label: "Bán tự động", cls: "warn" },
  MANUAL: { label: "Thủ công", cls: "" },
};

const SCENARIO_CHOICES = [
  { key: "happy_path", label: "Luồng chính" },
  { key: "edge_case", label: "Biên & Ngoại lệ" },
  { key: "negative", label: "Dữ liệu sai" },
  { key: "regression", label: "Hồi quy" },
];

function fmtDateTime(iso?: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("vi-VN", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function SwitchToggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <div
      className="qc-toggle-row"
      role="switch"
      aria-checked={checked}
      tabIndex={0}
      onClick={() => onChange(!checked)}
      onKeyDown={(e) => {
        if (e.key === " " || e.key === "Enter") {
          e.preventDefault();
          onChange(!checked);
        }
      }}
    >
      <span style={{ fontSize: 12.5, fontWeight: 500 }}>{label}</span>
      <span className={`qc-switch${checked ? " on" : ""}`}>
        <span className="qc-switch-thumb" />
      </span>
    </div>
  );
}

function StepCardsEditor({
  steps,
  onChange,
}: {
  steps: TestStep[];
  onChange: (next: TestStep[]) => void;
}) {
  function addStep() {
    onChange([
      ...steps,
      { step_no: steps.length + 1, action: "", test_data: "", expected_result: "" },
    ]);
  }
  function updateStep(idx: number, patch: Partial<TestStep>) {
    onChange(steps.map((s, i) => (i === idx ? { ...s, ...patch, step_no: i + 1 } : s)));
  }
  function removeStep(idx: number) {
    const next = steps.filter((_, i) => i !== idx).map((s, i) => ({ ...s, step_no: i + 1 }));
    onChange(next.length > 0 ? next : [{ step_no: 1, action: "", test_data: "", expected_result: "" }]);
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
        <strong style={{ fontSize: 13 }}>Bảng các bước kiểm thử · {steps.length} bước</strong>
        <button type="button" className="sm" onClick={addStep}>+ Thêm bước</button>
      </div>
      <div className="tc-step-table-wrap">
        <table className="tc-step-table">
          <thead>
            <tr>
              <th style={{ width: 34, textAlign: "center" }}>#</th>
              <th style={{ width: "38%" }}>Hành động thao tác</th>
              <th style={{ width: "28%" }}>Dữ liệu đầu vào</th>
              <th>Kết quả kỳ vọng</th>
              <th style={{ width: 36 }}></th>
            </tr>
          </thead>
          <tbody>
            {steps.map((st, idx) => (
              <tr key={idx}>
                <td style={{ textAlign: "center", fontWeight: 700, color: "var(--muted)" }}>{idx + 1}</td>
                <td>
                  <input
                    value={st.action}
                    onChange={(e) => updateStep(idx, { action: e.target.value })}
                    placeholder="Thao tác trên màn hình..."
                  />
                </td>
                <td>
                  <input
                    value={st.test_data || ""}
                    onChange={(e) => updateStep(idx, { test_data: e.target.value })}
                    placeholder="VD: Tên = Bảo trì..."
                  />
                </td>
                <td>
                  <input
                    value={st.expected_result || ""}
                    onChange={(e) => updateStep(idx, { expected_result: e.target.value })}
                    placeholder="Hiển thị kết quả mong muốn"
                  />
                </td>
                <td style={{ textAlign: "center" }}>
                  <button
                    type="button"
                    className="sm danger"
                    style={{ padding: "2px 6px" }}
                    onClick={() => removeStep(idx)}
                    title="Xóa bước"
                  >
                    Xóa
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function TestCasesContent() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const [tasks, setTasks] = useState<AutoTask[]>([]);
  const [folders, setFolders] = useState<TestFolder[]>([]);
  const [modules, setModules] = useState<ModuleInfo[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [envs, setEnvs] = useState<Environment[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadErr, setLoadErr] = useState("");

  // Tree Directory Explorer state (Thư mục & Kéo thả / Copy-Cut-Paste)
  const [modFilter, setModFilter] = useState("");
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  const [expandedNodes, setExpandedNodes] = useState<Record<string, boolean>>({});
  const [clipboardItem, setClipboardItem] = useState<{
    kind: "folder" | "task";
    mode: "copy" | "cut";
    id: string;
    label: string;
  } | null>(null);
  const [selectedTreeNode, setSelectedTreeNode] = useState<{
    kind: "folder" | "task" | "module";
    id: string;
    moduleCode: string;
    label: string;
  } | null>(null);
  const [dragItem, setDragItem] = useState<{ kind: "folder" | "task"; id: string } | null>(null);
  const [dragOverKey, setDragOverKey] = useState<string | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{
    x: number;
    y: number;
    kind: "module" | "folder" | "task";
    id: string;
    moduleCode: string;
    label: string;
  } | null>(null);
  const [folderDialog, setFolderDialog] = useState<{
    mode: "create" | "rename";
    moduleCode: string;
    parentId: string | null;
    folderId?: string;
    name: string;
  } | null>(null);
  const [q, setQ] = useState("");
  const [scriptFilter, setScriptFilter] = useState("");

  // Studio Test Case -> Test Script
  const [studioTask, setStudioTask] = useState<AutoTask | null>(null);
  const [studioTitle, setStudioTitle] = useState("");
  const [studioSection, setStudioSection] = useState("");
  const [studioFolderId, setStudioFolderId] = useState<string>("");
  const [studioMode, setStudioMode] = useState<AutomationMode>("AUTO");
  const [studioStartUrl, setStudioStartUrl] = useState("");
  const [studioRolesText, setStudioRolesText] = useState("");
  const [studioWrites, setStudioWrites] = useState(false);
  const [studioPreconditions, setStudioPreconditions] = useState("");
  const [studioScript, setStudioScript] = useState("");
  const [studioParams, setStudioParams] = useState<TaskParam[]>([]);
  const [hasUnsavedScript, setHasUnsavedScript] = useState(false);

  // Khung AI thống nhất ở cột phải Studio
  const [aiPromptInStudio, setAiPromptInStudio] = useState("");
  const [showSelectorBox, setShowSelectorBox] = useState(false);
  const [studioLocatorSnippet, setStudioLocatorSnippet] = useState("");
  const [saveLocatorToMod, setSaveLocatorToMod] = useState(true);
  const [studioMsg, setStudioMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [selectorNotes, setSelectorNotes] = useState<string[]>([]);
  const [studioBusy, setStudioBusy] = useState(false);
  const [studioBusySec, setStudioBusySec] = useState(0);
  const [studioBusyMode, setStudioBusyMode] = useState<"gen" | "refine" | null>(null);
  const [fixExecId, setFixExecId] = useState<string | null>(null);

  // Chạy thử trực tiếp & LiveRunModal
  const [runAccountId, setRunAccountId] = useState("");
  const [runTargetMod, setRunTargetMod] = useState("");
  const [liveModalExecId, setLiveModalExecId] = useState<string | null>(null);
  const [runCount, setRunCount] = useState(1);
  const [studioQueued, setStudioQueued] = useState(0);
  const [notice, setNotice] = useState("");
  const [expandedFlows, setExpandedFlows] = useState<Record<string, boolean>>({});
  const [attachSel, setAttachSel] = useState<Record<string, string>>({});
  const tasksRef = useRef<AutoTask[]>([]);

  // Modal Ngữ cảnh Selector dùng chung cho Module
  const [modCtxModalOpen, setModCtxModalOpen] = useState(false);
  const [modCtxCode, setModCtxCode] = useState("MAINT");
  const [modCtxText, setModCtxText] = useState("");
  const [modCtxCodegen, setModCtxCodegen] = useState("");
  const [modCtxBusy, setModCtxBusy] = useState(false);
  const [modCtxMsg, setModCtxMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Modal AI Sinh Test Case từ Bug / Task Function
  const [aiModalOpen, setAiModalOpen] = useState(false);
  const [aiSourceTab, setAiSourceTab] = useState<"bug" | "function" | "manual">("bug");
  const [bugsList, setBugsList] = useState<BugItem[]>([]);
  const [funcsList, setFuncsList] = useState<TaskFunctionItem[]>([]);
  const [pickerQ, setPickerQ] = useState("");
  const [selectedSourceId, setSelectedSourceId] = useState("");
  const [selectedSourceUrl, setSelectedSourceUrl] = useState("");
  const [aiModCode, setAiModCode] = useState("MAINT");
  const [aiTitle, setAiTitle] = useState("");
  const [aiDesc, setAiDesc] = useState("");
  const [previewLoading, setPreviewLoading] = useState(false);
  const [sourceEmptyNotice, setSourceEmptyNotice] = useState(false);
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiIncludeKb, setAiIncludeKb] = useState(true);
  const [aiScenarios, setAiScenarios] = useState<string[]>(["happy_path", "edge_case", "negative", "regression"]);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiErr, setAiErr] = useState("");
  const [aiKbUsed, setAiKbUsed] = useState<{ id: string; source: string }[]>([]);
  const [aiDrafts, setAiDrafts] = useState<TestCaseDraft[]>([]);
  const [savingDrafts, setSavingDrafts] = useState(false);

  // Modal Tạo Test Case thủ công
  const [newCaseOpen, setNewCaseOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newMod, setNewMod] = useState("MAINT");
  const [newSection, setNewSection] = useState("");
  const [newMode, setNewMode] = useState<AutomationMode>("AUTO");
  const [newSteps, setNewSteps] = useState<TestStep[]>([
    { step_no: 1, action: "Mở màn hình chức năng", test_data: "", expected_result: "Màn hình tải đầy đủ" },
  ]);
  const [newBusy, setNewBusy] = useState(false);

  const loadAll = useCallback(async (silent = false): Promise<AutoTask[] | null> => {
    if (!silent) setLoading(true);
    try {
      const [ts, fls, ms, accs, es] = await Promise.all([
        api<AutoTask[]>("/automation/tasks"),
        api<TestFolder[]>("/automation/folders"),
        api<ModuleInfo[]>("/library/modules"),
        api<Account[]>("/accounts"),
        api<Environment[]>("/environments"),
      ]);
      setTasks(ts);
      setFolders(fls);
      setModules(ms);
      setAccounts(accs);
      setEnvs(es);
      setLoadErr("");
      return ts;
    } catch (e) {
      setLoadErr(e instanceof Error ? e.message : "Không tải được Kho test case & test script");
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    tasksRef.current = tasks;
  }, [tasks]);

  const stagingEnvIds = useMemo(
    () => new Set(envs.filter((e) => e.type === "STAGING" && e.is_active).map((e) => e.id)),
    [envs],
  );
  const stagingAccounts = useMemo(
    () => accounts.filter((a) => stagingEnvIds.has(a.environment_id)),
    [accounts, stagingEnvIds],
  );

  useEffect(() => {
    if (!runAccountId && stagingAccounts.length > 0) {
      setRunAccountId(stagingAccounts[0].id);
    }
  }, [stagingAccounts, runAccountId]);

  const fetchSourcePreview = useCallback(async (kind: "bug" | "function", sourceId: string, fallbackTitle?: string, fallbackDesc?: string) => {
    setPreviewLoading(true);
    setSourceEmptyNotice(false);
    try {
      const res = await api<{
        external_id: string;
        title: string;
        module_code: string;
        description: string;
        url: string;
        empty_in_source: boolean;
      }>(`/ai/source-preview?kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(sourceId)}`);
      if (res.title) setAiTitle(res.title);
      if (res.module_code) setAiModCode(res.module_code);
      if (res.url) setSelectedSourceUrl(res.url);
      const nextDesc = (res.description || fallbackDesc || "").trim();
      setAiDesc(nextDesc);
      setSourceEmptyNotice(!nextDesc);
    } catch {
      if (fallbackTitle) setAiTitle(fallbackTitle);
      if (fallbackDesc) setAiDesc(fallbackDesc);
    } finally {
      setPreviewLoading(false);
    }
  }, []);

  const openStudio = useCallback(async (taskIn: AutoTask, fixExec?: string | null) => {
    // Test case thuộc một luồng -> mở Studio của luồng đó (mỗi luồng chỉ có một script dùng chung)
    const task: AutoTask = taskIn.flow_task_id
      ? tasksRef.current.find((x) => x.id === taskIn.flow_task_id) || { ...taskIn, id: taskIn.flow_task_id }
      : taskIn;
    setStudioMsg(null);
    setSelectorNotes([]);
    setStudioQueued(0);
    setRunCount(1);
    setHasUnsavedScript(false);
    setFixExecId(fixExec || null);
    setAiPromptInStudio(fixExec ? "Sửa lỗi từ lần chạy thất bại gần nhất và giữ nguyên comment ánh xạ từng bước." : "");
    setShowSelectorBox(false);
    try {
      const full = await api<AutoTask & { script_by_version?: Record<string, string> }>(`/automation/tasks/${task.id}`);
      setStudioTask(full);
      setStudioTitle(full.name);
      setStudioSection((full.section || "").trim());
      setStudioFolderId(full.folder_id || "");
      setStudioMode((full.automation_mode as AutomationMode) || "AUTO");
      setStudioStartUrl(full.start_url || "/");
      setStudioRolesText((full.required_roles || []).join(", "));
      setStudioWrites(Boolean(full.writes));
      setStudioPreconditions((full.preconditions || []).join("\n"));
      setStudioParams(full.params || []);
      const vMap = full.script_by_version || {};
      const preferredVer = full.approved_version || full.versions[0]?.version_no;
      setStudioScript(preferredVer ? vMap[String(preferredVer)] || "" : "");
      setRunTargetMod(full.module_code === "DV5S" ? "MAINT" : "");
    } catch (e) {
      setStudioMsg({ ok: false, text: e instanceof Error ? e.message : "Không tải được chi tiết luồng" });
    }
  }, []);

  // Điều hướng từ TaskDrawer hoặc /automation
  useEffect(() => {
    const aiFrom = searchParams.get("ai_from");
    const srcId = searchParams.get("source_id") || "";
    const caseId = searchParams.get("case_id") || "";
    const fixEx = searchParams.get("fix_exec") || "";

    if (aiFrom === "bug" || aiFrom === "function") {
      setAiSourceTab(aiFrom);
      setAiModalOpen(true);
      setAiDrafts([]);
      setAiErr("");
      let seedTitle = "";
      let seedDesc = "";
      let usedId = srcId;
      try {
        const raw = window.sessionStorage.getItem("qc_ai_tc_seed");
        if (raw) {
          const seed = JSON.parse(raw) as {
            externalId?: string;
            title?: string;
            moduleCode?: string;
            description?: string;
            url?: string;
          };
          window.sessionStorage.removeItem("qc_ai_tc_seed");
          usedId = seed.externalId || srcId;
          seedTitle = seed.title || "";
          seedDesc = seed.description || "";
          setSelectedSourceId(usedId);
          setSelectedSourceUrl(seed.url || "");
          setAiTitle(seedTitle);
          setAiDesc(seedDesc);
          if (seed.moduleCode) setAiModCode(seed.moduleCode.toUpperCase());
        } else if (srcId) {
          setSelectedSourceId(srcId);
        }
      } catch {
        if (srcId) setSelectedSourceId(srcId);
      }
      if (usedId) {
        void fetchSourcePreview(aiFrom, usedId, seedTitle, seedDesc);
      }
    } else if (caseId && tasks.length > 0) {
      const target = tasks.find((t) => t.id === caseId);
      if (target) {
        void openStudio(target, fixEx || null);
      }
    }
  }, [searchParams, tasks, openStudio, fetchSourcePreview]);

  // Nạp danh sách Bug / Task Function cho AI picker
  const loadSourcesPicker = useCallback(async (kind: "bug" | "function", query: string) => {
    try {
      if (kind === "bug") {
        const res = await api<{ items: BugItem[] }>(`/bugs?limit=25${query ? `&q=${encodeURIComponent(query)}` : ""}`);
        setBugsList(res.items || []);
      } else if (kind === "function") {
        const res = await api<{ items: TaskFunctionItem[] }>(`/sources/task-functions?limit=25${query ? `&q=${encodeURIComponent(query)}` : ""}`);
        setFuncsList(res.items || []);
      }
    } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    if (!aiModalOpen || aiSourceTab === "manual") return;
    void loadSourcesPicker(aiSourceTab, pickerQ);
  }, [aiModalOpen, aiSourceTab, pickerQ, loadSourcesPicker]);

  // Đóng context menu khi click ra ngoài
  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [ctxMenu]);

  const folderMap = useMemo(() => Object.fromEntries(folders.map((f) => [f.id, f])), [folders]);

  const folderPathNames = useMemo(() => {
    const out: string[] = [];
    let cur = selectedFolderId ? folderMap[selectedFolderId] : undefined;
    const seen = new Set<string>();
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      out.unshift(cur.name);
      cur = cur.parent_id ? folderMap[cur.parent_id] : undefined;
    }
    return out;
  }, [selectedFolderId, folderMap]);

  const getDescendantIds = useCallback(
    (rootId: string): Set<string> => {
      const set = new Set<string>([rootId]);
      let added = true;
      while (added) {
        added = false;
        for (const f of folders) {
          if (f.parent_id && set.has(f.parent_id) && !set.has(f.id)) {
            set.add(f.id);
            added = true;
          }
        }
      }
      return set;
    },
    [folders],
  );

  // Danh sách Module hiển thị ở cây thư mục bên trái
  const treeModules = useMemo(() => {
    const set = new Set<string>();
    for (const t of tasks) set.add((t.module_code || "GEN").toUpperCase());
    for (const f of folders) set.add((f.module_code || "GEN").toUpperCase());
    if (modFilter) set.add(modFilter.toUpperCase());
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [tasks, folders, modFilter]);

  const modMap = useMemo(() => Object.fromEntries(modules.map((m) => [m.code.toUpperCase(), m])), [modules]);

  // Phân loại: luồng (có script dùng chung) / test case (nằm dưới luồng) / test case chưa gắn luồng
  const { flowTasks, orphanTasks, casesByFlow } = useMemo(() => {
    const flows: AutoTask[] = [];
    const orphans: AutoTask[] = [];
    const byFlow: Record<string, AutoTask[]> = {};
    for (const t of tasks) {
      if (t.flow_task_id) {
        (byFlow[t.flow_task_id] ||= []).push(t);
      } else if (!t.has_script && !t.runnable && !(t.case_count && t.case_count > 0) && !(byFlow[t.id]?.length)) {
        orphans.push(t);
      } else {
        flows.push(t);
      }
    }
    // Luồng không có script nhưng đã có case bên dưới (case đến sau luồng trong danh sách)
    const stillOrphans = orphans.filter((o) => !(byFlow[o.id]?.length));
    const promoted = orphans.filter((o) => byFlow[o.id]?.length);
    return { flowTasks: [...flows, ...promoted], orphanTasks: stillOrphans, casesByFlow: byFlow };
  }, [tasks]);

  const caseTotal = useMemo(() => tasks.filter((t) => t.flow_task_id).length, [tasks]);

  const caseHay = useCallback(
    (c: AutoTask) => `${c.case_code || ""} ${c.name} ${c.source?.title || ""}`.toLowerCase(),
    [],
  );

  const flowOwnHay = useCallback(
    (t: AutoTask) =>
      `${t.case_code || ""} ${t.name} ${t.section || ""} ${t.module_code} ${t.folder_id ? folderMap[t.folder_id]?.name || "" : ""} ${t.source?.title || ""}`.toLowerCase(),
    [folderMap],
  );

  const filteredFlows = useMemo(() => {
    const kw = q.trim().toLowerCase();
    const allowedFolders = selectedFolderId ? getDescendantIds(selectedFolderId) : null;
    return flowTasks.filter((t) => {
      if (modFilter && t.module_code.toUpperCase() !== modFilter) return false;
      if (allowedFolders && (!t.folder_id || !allowedFolders.has(t.folder_id))) return false;
      if (scriptFilter === "has_script" && !t.runnable && !t.has_script) return false;
      if (scriptFilter === "no_script" && (t.has_script || t.automation_mode === "MANUAL")) return false;
      if (scriptFilter === "manual" && t.automation_mode !== "MANUAL") return false;
      if (kw) {
        const cases = casesByFlow[t.id] || [];
        const hit = flowOwnHay(t).includes(kw) || cases.some((c) => caseHay(c).includes(kw));
        if (!hit) return false;
      }
      return true;
    });
  }, [flowTasks, casesByFlow, modFilter, selectedFolderId, getDescendantIds, scriptFilter, q, flowOwnHay, caseHay]);

  const filteredOrphans = useMemo(() => {
    const kw = q.trim().toLowerCase();
    const allowedFolders = selectedFolderId ? getDescendantIds(selectedFolderId) : null;
    return orphanTasks.filter((t) => {
      if (modFilter && t.module_code.toUpperCase() !== modFilter) return false;
      if (allowedFolders && (!t.folder_id || !allowedFolders.has(t.folder_id))) return false;
      if (kw && !flowOwnHay(t).includes(kw)) return false;
      return true;
    });
  }, [orphanTasks, modFilter, selectedFolderId, getDescendantIds, q, flowOwnHay]);

  // Đồng bộ lần chạy gần nhất của luồng đang mở trong Studio khi danh sách được tải lại
  useEffect(() => {
    if (!studioTask) return;
    const fresh = tasks.find((x) => x.id === studioTask.id);
    if (!fresh) return;
    if (JSON.stringify(fresh.last_run ?? null) !== JSON.stringify(studioTask.last_run ?? null) || fresh.case_count !== studioTask.case_count) {
      setStudioTask((prev) => (prev && prev.id === fresh.id ? { ...prev, last_run: fresh.last_run ?? null, case_count: fresh.case_count } : prev));
    }
  }, [tasks, studioTask]);

  const attachCaseToFlow = useCallback(
    async (caseId: string, flowId: string) => {
      if (!flowId) return;
      try {
        await api(`/automation/tasks/${caseId}`, { method: "PATCH", body: { flow_task_id: flowId } });
        const flow = tasksRef.current.find((x) => x.id === flowId);
        setNotice(`Đã gắn test case vào luồng ${flow?.name || ""}`.trim());
        await loadAll(true);
      } catch (e) {
        setLoadErr(e instanceof ApiError ? e.message : "Không gắn được test case vào luồng");
      }
    },
    [loadAll],
  );

  const moveTaskTo = useCallback(
    async (taskId: string, targetModule: string, targetFolderId: string | null) => {
      try {
        await api(`/automation/tasks/${taskId}`, {
          method: "PATCH",
          body: targetFolderId
            ? { folder_id: targetFolderId, module_code: targetModule }
            : { clear_folder: true, module_code: targetModule },
        });
        await loadAll();
      } catch (e) {
        setLoadErr(e instanceof ApiError ? e.message : "Không di chuyển được Test Case");
      }
    },
    [loadAll],
  );

  const moveFolderTo = useCallback(
    async (folderId: string, targetModule: string, targetParentId: string | null) => {
      if (targetParentId && getDescendantIds(folderId).has(targetParentId)) return;
      try {
        await api(`/automation/folders/${folderId}`, {
          method: "PATCH",
          body: targetParentId
            ? { parent_id: targetParentId, module_code: targetModule }
            : { clear_parent: true, module_code: targetModule },
        });
        await loadAll();
      } catch (e) {
        setLoadErr(e instanceof ApiError ? e.message : "Không di chuyển được thư mục");
      }
    },
    [getDescendantIds, loadAll],
  );

  const duplicateTaskTo = useCallback(
    async (taskId: string, targetModule?: string, targetFolderId?: string | null) => {
      try {
        await api(`/automation/tasks/${taskId}/duplicate`, {
          method: "POST",
          body: {
            ...(targetModule ? { target_module_code: targetModule } : {}),
            ...(targetFolderId !== undefined ? { target_folder_id: targetFolderId } : {}),
          },
        });
        await loadAll();
      } catch (e) {
        setLoadErr(e instanceof ApiError ? e.message : "Không nhân bản được Test Case");
      }
    },
    [loadAll],
  );

  const copyFolderTo = useCallback(
    async (folderId: string, targetModule: string, targetParentId: string | null) => {
      try {
        await api(`/automation/folders/${folderId}/copy`, {
          method: "POST",
          body: { target_module_code: targetModule, target_parent_id: targetParentId },
        });
        await loadAll();
      } catch (e) {
        setLoadErr(e instanceof ApiError ? e.message : "Không sao chép được thư mục");
      }
    },
    [loadAll],
  );

  const pasteClipboardInto = useCallback(
    async (targetModule: string, targetFolderId: string | null) => {
      if (!clipboardItem) return;
      if (clipboardItem.kind === "task") {
        if (clipboardItem.mode === "copy") {
          await duplicateTaskTo(clipboardItem.id, targetModule, targetFolderId);
        } else {
          await moveTaskTo(clipboardItem.id, targetModule, targetFolderId);
          setClipboardItem(null);
        }
      } else {
        if (clipboardItem.mode === "copy") {
          await copyFolderTo(clipboardItem.id, targetModule, targetFolderId);
        } else {
          await moveFolderTo(clipboardItem.id, targetModule, targetFolderId);
          setClipboardItem(null);
        }
      }
    },
    [clipboardItem, duplicateTaskTo, moveTaskTo, copyFolderTo, moveFolderTo],
  );

  const deleteFolderConfirm = useCallback(
    async (folderId: string, folderName: string) => {
      const ids = getDescendantIds(folderId);
      const countInside = tasks.filter((t) => t.folder_id && ids.has(t.folder_id)).length;
      const msg =
        countInside > 0
          ? `Xóa thư mục "${folderName}"? (${countInside} Test Case bên trong sẽ được chuyển ra gốc Module)`
          : `Xóa thư mục "${folderName}"?`;
      if (!window.confirm(msg)) return;
      try {
        await api(`/automation/folders/${folderId}`, { method: "DELETE" });
        if (selectedFolderId && ids.has(selectedFolderId)) setSelectedFolderId(null);
        await loadAll();
      } catch (e) {
        setLoadErr(e instanceof ApiError ? e.message : "Không xóa được thư mục");
      }
    },
    [getDescendantIds, tasks, selectedFolderId, loadAll],
  );

  const deleteTaskConfirm = useCallback(
    async (task: AutoTask) => {
      if (!window.confirm(`Xóa Test Case "${task.case_code || ""} ${task.name}"?`)) return;
      try {
        await api(`/automation/tasks/${task.id}`, { method: "DELETE" });
        await loadAll();
      } catch (e) {
        setLoadErr(e instanceof ApiError ? e.message : "Không xóa được Test Case");
      }
    },
    [loadAll],
  );

  async function submitFolderDialog(e: React.FormEvent) {
    e.preventDefault();
    if (!folderDialog || !folderDialog.name.trim()) return;
    try {
      if (folderDialog.mode === "create") {
        const created = await api<TestFolder>("/automation/folders", {
          method: "POST",
          body: {
            name: folderDialog.name.trim(),
            module_code: folderDialog.moduleCode,
            parent_id: folderDialog.parentId,
          },
        });
        setExpandedNodes((prev) => ({
          ...prev,
          [`mod:${folderDialog.moduleCode}`]: true,
          ...(folderDialog.parentId ? { [`fld:${folderDialog.parentId}`]: true } : {}),
        }));
        setSelectedFolderId(created.id);
        setModFilter(created.module_code);
      } else if (folderDialog.folderId) {
        await api(`/automation/folders/${folderDialog.folderId}`, {
          method: "PATCH",
          body: { name: folderDialog.name.trim() },
        });
      }
      setFolderDialog(null);
      await loadAll();
    } catch (err) {
      setLoadErr(err instanceof ApiError ? err.message : "Không lưu được thư mục");
    }
  }

  // Hỗ trợ Ctrl+C / Ctrl+X / Ctrl+V trên cây thư mục khi không gõ trong input
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (studioTask || aiModalOpen || newCaseOpen || folderDialog) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (!(e.ctrlKey || e.metaKey)) return;
      const k = e.key.toLowerCase();
      if ((k === "c" || k === "x") && selectedTreeNode && selectedTreeNode.kind !== "module") {
        e.preventDefault();
        setClipboardItem({
          kind: selectedTreeNode.kind,
          mode: k === "x" ? "cut" : "copy",
          id: selectedTreeNode.id,
          label: selectedTreeNode.label,
        });
      } else if (k === "v" && clipboardItem) {
        const targetMod = selectedTreeNode?.moduleCode || modFilter || "MAINT";
        const targetFld = selectedFolderId;
        e.preventDefault();
        void pasteClipboardInto(targetMod, targetFld);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [studioTask, aiModalOpen, newCaseOpen, folderDialog, selectedTreeNode, clipboardItem, modFilter, selectedFolderId, pasteClipboardInto]);

  async function quickRunTask(t: AutoTask) {
    setLoadErr("");
    if (stagingAccounts.length === 0) {
      setLoadErr("Chưa có tài khoản Staging đang hoạt động để chạy nhanh. Hãy mở Môi trường & Tài khoản để thêm.");
      return;
    }
    const chosenAcc = runAccountId || stagingAccounts[0].id;
    try {
      const override = Object.fromEntries((t.params || []).map((p) => [p.key, p.value]));
      const r = await api<{ executions: { id: string }[] }>(`/automation/tasks/${t.id}/run`, {
        method: "POST",
        body: {
          account_id: chosenAcc,
          params: override,
          count: 1,
          ...(t.module_code === "DV5S" ? { target_module: "MAINT" } : {}),
        },
      });
      if (r.executions?.[0]?.id) setLiveModalExecId(r.executions[0].id);
    } catch (e) {
      setLoadErr(e instanceof ApiError ? e.message : "Không thể chạy luồng");
    }
  }

  function openModCtxModal(code: string) {
    const up = (code || "MAINT").toUpperCase();
    setModCtxCode(up);
    setModCtxText(modMap[up]?.locator_context || "");
    setModCtxCodegen("");
    setModCtxMsg(null);
    setModCtxModalOpen(true);
  }

  async function saveModCtx() {
    setModCtxBusy(true);
    setModCtxMsg(null);
    try {
      const res = await api<{ locator_context: string }>(`/library/modules/${encodeURIComponent(modCtxCode)}/locator-context`, {
        method: "PUT",
        body: { locator_context: modCtxText, raw_codegen: modCtxCodegen, append: false },
      });
      setModCtxText(res.locator_context || "");
      setModCtxCodegen("");
      setModCtxMsg({ ok: true, text: `Đã lưu ngữ cảnh Selector dùng chung cho Module ${modCtxCode}.` });
      await loadAll();
    } catch (e) {
      setModCtxMsg({ ok: false, text: e instanceof ApiError ? e.message : "Không lưu được ngữ cảnh Selector" });
    } finally {
      setModCtxBusy(false);
    }
  }

  async function runAiGenerateCases() {
    setAiBusy(true);
    setAiErr("");
    setAiDrafts([]);
    setAiKbUsed([]);
    try {
      const res = await api<{
        provider: string;
        model: string;
        module_code: string;
        source: { kind?: string; external_id?: string; title?: string; url?: string };
        kb_citations_used: { id: string; source: string }[];
        drafts: TestCaseDraft[];
      }>("/ai/test-cases/generate", {
        method: "POST",
        body: {
          source_kind: aiSourceTab,
          source_id: selectedSourceId,
          module_code: aiModCode,
          title: aiTitle,
          description: aiDesc,
          custom_prompt: aiPrompt,
          scenario_types: aiScenarios,
          include_kb_rules: aiIncludeKb,
          max_cases: 5,
        },
      });
      setAiKbUsed(res.kb_citations_used || []);
      setAiDrafts((res.drafts || []).map((d) => ({ ...d, selected: true, section: "", source: d.source || res.source })));
      if (res.module_code) setAiModCode(res.module_code);
    } catch (e) {
      setAiErr(e instanceof ApiError ? e.message : "Không sinh được Test Case từ AI");
    } finally {
      setAiBusy(false);
    }
  }

  // Flow đang được chọn trên cây (nếu có) và thư mục đích khi thêm test case
  const targetFlow = useMemo(() => {
    if (selectedTreeNode?.kind !== "task") return null;
    const t = tasks.find((x) => x.id === selectedTreeNode.id);
    return t && !t.flow_task_id ? t : null;
  }, [selectedTreeNode, tasks]);
  const targetFolderId = selectedFolderId || targetFlow?.folder_id || null;
  const targetLabel = targetFlow
    ? `luồng ${targetFlow.name}`
    : targetFolderId && folderMap[targetFolderId]
      ? `thư mục ${folderMap[targetFolderId].name}`
      : "";

  function summarizeCreated(items: AutoTask[], fresh: AutoTask[] | null): string {
    const byName: Record<string, number> = {};
    let loose = 0;
    for (const it of items) {
      if (it.flow_task_id) {
        const f = (fresh || tasksRef.current).find((x) => x.id === it.flow_task_id);
        const nm = f?.name || "luồng đã chọn";
        byName[nm] = (byName[nm] || 0) + 1;
      } else {
        loose += 1;
      }
    }
    const parts = Object.entries(byName).map(([nm, n]) => `Đã thêm ${n} test case vào luồng ${nm}`);
    if (loose > 0) parts.push(`${loose} test case chưa gắn luồng`);
    return parts.join(". ");
  }

  async function saveSelectedDrafts() {
    const picked = aiDrafts.filter((d) => d.selected !== false);
    if (picked.length === 0) return;
    setSavingDrafts(true);
    setAiErr("");
    try {
      const res = await api<{ items: AutoTask[] }>("/automation/test-cases/batch", {
        method: "POST",
        body: {
          items: picked.map((d) => ({
            name: d.title,
            module_code: d.module_code || aiModCode,
            section: (d.section || "").trim() || targetFlow?.section || "",
            folder_id: targetFolderId,
            flow_code: d.flow_code || targetFlow?.flow_code || "",
            automation_mode: d.automation_mode || "AUTO",
            required_roles: d.required_roles || [],
            writes: Boolean(d.writes),
            preconditions: d.preconditions || [],
            test_steps: d.test_steps || [],
            expected_criteria: d.expected_criteria || [],
            source: d.source || { kind: aiSourceTab, external_id: selectedSourceId, title: aiTitle, url: selectedSourceUrl },
            activate_immediately: true,
          })),
        },
      });
      setAiModalOpen(false);
      const fresh = await loadAll(true);
      setNotice(summarizeCreated(res.items || [], fresh));
    } catch (e) {
      setAiErr(e instanceof ApiError ? e.message : "Không lưu được danh sách Test Case");
    } finally {
      setSavingDrafts(false);
    }
  }

  async function saveManualNewCase() {
    if (!newTitle.trim()) return;
    setNewBusy(true);
    try {
      const created = await api<AutoTask>("/automation/tasks", {
        method: "POST",
        body: {
          name: newTitle.trim(),
          module_code: newMod,
          section: newSection.trim(),
          folder_id: targetFolderId,
          automation_mode: newMode,
          test_steps: newSteps.filter((s) => s.action.trim()),
          activate_immediately: true,
        },
      });
      setNewCaseOpen(false);
      setNewTitle("");
      const fresh = await loadAll(true);
      if (created.flow_task_id) {
        setNotice(summarizeCreated([created], fresh));
      }
      await openStudio(created);
    } catch (e) {
      setLoadErr(e instanceof ApiError ? e.message : "Không tạo được luồng mới");
    } finally {
      setNewBusy(false);
    }
  }

  async function saveStudioMetadata() {
    if (!studioTask) return;
    setStudioBusy(true);
    setStudioMsg(null);
    try {
      const updated = await api<AutoTask>(`/automation/tasks/${studioTask.id}`, {
        method: "PATCH",
        body: {
          name: studioTitle.trim(),
          section: studioSection.trim(),
          ...(studioFolderId ? { folder_id: studioFolderId } : { clear_folder: true }),
          automation_mode: studioMode,
          start_url: studioStartUrl.trim() || "/",
          required_roles: studioRolesText.split(",").map((s) => s.trim()).filter(Boolean),
          writes: studioWrites,
          preconditions: studioPreconditions.split("\n").map((s) => s.trim()).filter(Boolean),
        },
      });
      setStudioTask((prev) => ({ ...updated, last_run: updated.last_run ?? prev?.last_run ?? null }));
      setStudioMsg({ ok: true, text: "Đã lưu thông tin luồng." });
      await loadAll(true);
    } catch (e) {
      setStudioMsg({ ok: false, text: e instanceof ApiError ? e.message : "Không lưu được thông tin luồng" });
    } finally {
      setStudioBusy(false);
    }
  }

  useEffect(() => {
    if (!studioBusy) {
      setStudioBusySec(0);
      return;
    }
    setStudioBusySec(0);
    const t = setInterval(() => setStudioBusySec((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [studioBusy]);

  async function runUnifiedAiScript(refineExisting: boolean, failedExecId?: string) {
    if (!studioTask) return;
    const t0 = Date.now();
    setStudioBusy(true);
    setStudioBusyMode(refineExisting ? "refine" : "gen");
    setStudioMsg(null);
    try {
      const res = await api<{
        script: string;
        start_url: string;
        test_steps?: TestStep[] | null;
        params: TaskParam[];
        explanation: string;
        selector_notes: string[];
        version_no: number | null;
        provider: string;
        model?: string;
      }>(`/ai/test-cases/${studioTask.id}/generate-script`, {
        method: "POST",
        body: {
          instruction:
            aiPromptInStudio.trim() ||
            (failedExecId ? "Sửa lỗi từ lần chạy thất bại gần nhất và giữ nguyên comment ánh xạ từng bước." : ""),
          locator_snippet: studioLocatorSnippet,
          save_locator_to_module: saveLocatorToMod && Boolean(studioLocatorSnippet.trim()),
          current_script: refineExisting ? studioScript : "",
          execution_id: failedExecId || fixExecId || null,
          use_latest_failure: Boolean(failedExecId || fixExecId),
          auto_save_version: false,
          activate_immediately: false,
        },
      });
      setStudioScript(res.script);
      setStudioParams(res.params || []);
      const syncedStepsCount = parseStepsFromScript(res.script).length;
      if (res.start_url) setStudioStartUrl(res.start_url);
      setSelectorNotes(res.selector_notes || []);
      setAiPromptInStudio("");
      setStudioLocatorSnippet("");
      setHasUnsavedScript(true);
      const secStr = ((Date.now() - t0) / 1000).toFixed(1);
      const modelTag = res.model || res.provider;
      setStudioMsg({
        ok: true,
        text: `AI (${secStr}s · ${modelTag}) đã tạo bản nháp${syncedStepsCount ? ` và tự đồng bộ ${syncedStepsCount} bước kiểm thử` : ""}. Bấm "Lưu thay đổi" để lưu & kích hoạt. ${res.explanation}`,
      });
    } catch (e) {
      setStudioMsg({ ok: false, text: e instanceof ApiError ? e.message : "Không sinh được Script từ Test Case" });
    } finally {
      setStudioBusy(false);
      setStudioBusyMode(null);
    }
  }

  async function saveScriptAndParamsNow() {
    if (!studioTask) return;
    setStudioBusy(true);
    setStudioMsg(null);
    try {
      await api<AutoTask>(`/automation/tasks/${studioTask.id}`, {
        method: "PATCH",
        body: {
          name: studioTitle.trim(),
          section: studioSection.trim(),
          ...(studioFolderId ? { folder_id: studioFolderId } : { clear_folder: true }),
          automation_mode: studioMode,
          start_url: studioStartUrl.trim() || "/",
          writes: studioWrites,
          preconditions: studioPreconditions.split("\n").map((s) => s.trim()).filter(Boolean),
        },
      });

      const savedParams = await api<TaskParam[]>(`/automation/tasks/${studioTask.id}/params`, {
        method: "PUT",
        body: { params: studioParams },
      });
      setStudioParams(savedParams);

      let msgText = "Đã lưu tham số";
      if (studioScript.trim()) {
        await api<{ version_no: number }>(`/automation/tasks/${studioTask.id}/versions`, {
          method: "POST",
          body: {
            script: studioScript,
            origin: "human",
            note: "Lưu thay đổi trong Studio",
            activate_immediately: true,
          },
        });
        msgText = "Đã lưu thay đổi Script & Tham số sẵn sàng chạy.";
      }
      setHasUnsavedScript(false);
      setStudioMsg({ ok: true, text: msgText });
      await loadAll(true);
      const latest = await api<AutoTask>(`/automation/tasks/${studioTask.id}`);
      setStudioTask((prev) => ({
        ...latest,
        last_run: latest.last_run !== undefined ? latest.last_run : prev?.last_run ?? null,
        case_count: latest.case_count ?? prev?.case_count,
      }));
    } catch (e) {
      setStudioMsg({ ok: false, text: e instanceof ApiError ? e.message : "Không lưu được Script & Tham số" });
    } finally {
      setStudioBusy(false);
    }
  }

  async function runFromStudio() {
    if (!studioTask) return;
    if (hasUnsavedScript) {
      setStudioMsg({ ok: false, text: 'Bạn có thay đổi AI/code chưa lưu. Hãy bấm "Lưu thay đổi" trước khi chạy thử.' });
      return;
    }
    setStudioBusy(true);
    setStudioMsg(null);
    try {
      const override = Object.fromEntries(studioParams.map((p) => [p.key, p.value]));
      const r = await api<{ executions: { id: string }[] }>(`/automation/tasks/${studioTask.id}/run`, {
        method: "POST",
        body: {
          account_id: runAccountId || null,
          params: override,
          count: runCount,
          ...(runTargetMod ? { target_module: runTargetMod } : {}),
        },
      });
      const eid = r.executions?.[0]?.id || null;
      setStudioQueued(r.executions?.length || runCount);
      if (eid) setLiveModalExecId(eid);
    } catch (e) {
      setStudioMsg({ ok: false, text: e instanceof ApiError ? e.message : "Không xếp hàng chạy được" });
    } finally {
      setStudioBusy(false);
    }
  }

  const liveSteps = useMemo(
    () => parseStepsFromScript(studioScript, studioTask?.test_steps || []),
    [studioScript, studioTask],
  );
  const failedRun = studioTask?.last_run?.status === "FAILED" ? studioTask.last_run : null;
  const studioFolderName = studioFolderId ? folderMap[studioFolderId]?.name || "" : "";
  const studioVersion = studioTask?.approved_version || studioTask?.latest_version || null;
  const NOWRAP = { whiteSpace: "nowrap" } as const;

  return (
    <div>
      <div className="page-head">
        <div className="row" style={{ gap: 10, alignItems: "center" }}>
          <h2 style={{ margin: 0 }}>Kho test case &amp; test script</h2>
          <span className="badge ok">{flowTasks.length} luồng</span>
          <span className="badge">{caseTotal} test case</span>
        </div>
        <div className="row" style={{ gap: 8, flexWrap: "nowrap" }}>
          <button type="button" className="sm" style={NOWRAP} onClick={() => openModCtxModal(modFilter || "MAINT")}>
            Selector mẫu theo Module
          </button>
          <button type="button" className="sm" style={NOWRAP} onClick={() => setNewCaseOpen(true)}>
            Tạo luồng mới
          </button>
          <button
            type="button"
            className="primary sm"
            style={NOWRAP}
            onClick={() => {
              setAiDrafts([]);
              setAiErr("");
              setAiModalOpen(true);
            }}
          >
            Sinh test case bằng AI
          </button>
        </div>
      </div>

      {loadErr && <div className="err" role="alert" style={{ marginBottom: 10 }}>{loadErr}</div>}
      {notice && (
        <div className="notice row" role="status" style={{ marginBottom: 10, justifyContent: "space-between", alignItems: "center", gap: 8 }}>
          <span>{notice}</span>
          <button type="button" className="sm" style={NOWRAP} onClick={() => setNotice("")}>Đóng</button>
        </div>
      )}

      <div className="tc-shell">
        {/* Cây Thư mục Directory Explorer (Kéo thả, Copy/Cut/Paste, Thêm/Xóa/Đổi tên) */}
        <aside className="tc-tree tree-sidebar">
          <div className="row" style={{ justifyContent: "space-between", alignItems: "center", gap: 4 }}>
            <span style={{ fontSize: 11.5, fontWeight: 700, textTransform: "uppercase", color: "var(--muted)" }}>
              Module &amp; luồng
            </span>
            <div className="row" style={{ gap: 3 }}>
              <button
                type="button"
                className="sm"
                title="Tạo thư mục mới trong vị trí đang chọn"
                style={{ padding: "2px 7px", fontSize: 11 }}
                onClick={() =>
                  setFolderDialog({
                    mode: "create",
                    moduleCode: modFilter || treeModules[0] || "MAINT",
                    parentId: selectedFolderId,
                    name: "",
                  })
                }
              >
                + Thư mục
              </button>
              {clipboardItem && (
                <button
                  type="button"
                  className="sm primary"
                  title={`Dán "${clipboardItem.label}" vào ${selectedFolderId ? "thư mục đang chọn" : modFilter || "MAINT"} (Ctrl+V)`}
                  style={{ padding: "2px 7px", fontSize: 11 }}
                  onClick={() => void pasteClipboardInto(modFilter || treeModules[0] || "MAINT", selectedFolderId)}
                >
                  Dán
                </button>
              )}
            </div>
          </div>

          {clipboardItem && (
            <div className="row" style={{ justifyContent: "space-between", fontSize: 11, background: "var(--panel-alt)", padding: "4px 8px", borderRadius: 6, border: "1px solid var(--line)" }}>
              <span className="truncate" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {clipboardItem.mode === "cut" ? "Đang cắt:" : "Đã chép:"} <b>{clipboardItem.label}</b>
              </span>
              <button type="button" className="sm" style={{ border: 0, padding: "0 4px" }} onClick={() => setClipboardItem(null)} title="Bỏ clipboard">Bỏ</button>
            </div>
          )}

          <div className="tree-scroll">
            <div
              className={`tree-node${modFilter === "" && !selectedFolderId ? " active" : ""}`}
              onClick={() => {
                setModFilter("");
                setSelectedFolderId(null);
                setSelectedTreeNode(null);
              }}
            >
              <span className="tree-caret">•</span>
              <span>🗂</span>
              <span className="tree-node-name">Tất cả Module</span>
              <span className="tree-count">{flowTasks.length}</span>
            </div>

            {(() => {
              const renderFolderSubtree = (mCode: string, parentId: string | null, depth: number): React.ReactNode => {
                const subFolders = folders
                  .filter((f) => f.module_code.toUpperCase() === mCode && (f.parent_id || null) === parentId)
                  .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name));
                const directTasks = flowTasks
                  .filter((t) => t.module_code.toUpperCase() === mCode && (t.folder_id || null) === parentId)
                  .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0) || a.name.localeCompare(b.name));

                return (
                  <>
                    {subFolders.map((fld) => {
                      const key = `fld:${fld.id}`;
                      const isExp = Boolean(expandedNodes[key]);
                      const isCut = clipboardItem?.kind === "folder" && clipboardItem.mode === "cut" && clipboardItem.id === fld.id;
                      const isSel = selectedFolderId === fld.id;
                      const descIds = getDescendantIds(fld.id);
                      const countInFld = flowTasks.filter((t) => t.folder_id && descIds.has(t.folder_id)).length;
                      return (
                        <div key={fld.id}>
                          <div
                            draggable
                            onDragStart={(e) => {
                              e.stopPropagation();
                              setDragItem({ kind: "folder", id: fld.id });
                              e.dataTransfer.effectAllowed = "move";
                            }}
                            onDragEnd={() => {
                              setDragItem(null);
                              setDragOverKey(null);
                            }}
                            onDragOver={(e) => {
                              if (!dragItem) return;
                              if (dragItem.kind === "folder" && getDescendantIds(dragItem.id).has(fld.id)) return;
                              e.preventDefault();
                              setDragOverKey(key);
                            }}
                            onDragLeave={() => {
                              if (dragOverKey === key) setDragOverKey(null);
                            }}
                            onDrop={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              setDragOverKey(null);
                              if (!dragItem) return;
                              if (dragItem.kind === "task") {
                                void moveTaskTo(dragItem.id, mCode, fld.id);
                              } else {
                                void moveFolderTo(dragItem.id, mCode, fld.id);
                              }
                              setExpandedNodes((prev) => ({ ...prev, [key]: true }));
                              setDragItem(null);
                            }}
                            onClick={() => {
                              setModFilter(mCode);
                              setSelectedFolderId(fld.id);
                              setSelectedTreeNode({ kind: "folder", id: fld.id, moduleCode: mCode, label: fld.name });
                              setExpandedNodes((prev) => ({ ...prev, [key]: true }));
                            }}
                            onContextMenu={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              setSelectedTreeNode({ kind: "folder", id: fld.id, moduleCode: mCode, label: fld.name });
                              setCtxMenu({ x: e.clientX, y: e.clientY, kind: "folder", id: fld.id, moduleCode: mCode, label: fld.name });
                            }}
                            className={`tree-node${isSel ? " active" : ""}${dragOverKey === key ? " drag-over" : ""}${isCut ? " cut-dim" : ""}`}
                            style={{ paddingLeft: 8 + depth * 14 }}
                            title={`${fld.name} · Chuột phải để thêm, đổi tên, sao chép, di chuyển`}
                          >
                            <span
                              className="tree-caret"
                              onClick={(e) => {
                                e.stopPropagation();
                                setExpandedNodes((prev) => ({ ...prev, [key]: !isExp }));
                              }}
                            >
                              {isExp ? "▾" : "▸"}
                            </span>
                            <span>{isExp ? "📂" : "📁"}</span>
                            <span className="tree-node-name">{fld.name}</span>
                            <span className="tree-count">{countInFld}</span>
                          </div>
                          {isExp && renderFolderSubtree(mCode, fld.id, depth + 1)}
                        </div>
                      );
                    })}
                    {directTasks.map((t) => {
                      const isCut = clipboardItem?.kind === "task" && clipboardItem.mode === "cut" && clipboardItem.id === t.id;
                      const isSel = selectedTreeNode?.kind === "task" && selectedTreeNode.id === t.id;
                      return (
                        <div
                          key={t.id}
                          draggable
                          onDragStart={(e) => {
                            e.stopPropagation();
                            setDragItem({ kind: "task", id: t.id });
                            e.dataTransfer.effectAllowed = "move";
                          }}
                          onDragEnd={() => {
                            setDragItem(null);
                            setDragOverKey(null);
                          }}
                          onClick={() => {
                            setSelectedTreeNode({ kind: "task", id: t.id, moduleCode: mCode, label: t.case_code || t.name });
                            setQ(t.case_code || t.name);
                          }}
                          onDoubleClick={() => void openStudio(t)}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            setSelectedTreeNode({ kind: "task", id: t.id, moduleCode: mCode, label: t.case_code || t.name });
                            setCtxMenu({ x: e.clientX, y: e.clientY, kind: "task", id: t.id, moduleCode: mCode, label: t.case_code || t.name });
                          }}
                          className={`tree-node${isSel ? " active" : ""}${isCut ? " cut-dim" : ""}`}
                          style={{ paddingLeft: 12 + depth * 14 }}
                          title={`${t.case_code ? `[${t.case_code}] ` : ""}${t.name} (Nhấp đúp mở Studio, kéo để chuyển thư mục) · ${casesByFlow[t.id]?.length || 0} test case`}
                        >
                          <span className="tree-caret"></span>
                          <span>{t.has_script ? "📜" : "📝"}</span>
                          <span className="tree-node-name" style={{ fontSize: 12 }}>
                            {t.case_code ? `${t.case_code} · ` : ""}{t.name}
                          </span>
                          {(t.case_count || casesByFlow[t.id]?.length) ? (
                            <span className="tree-count">{t.case_count ?? casesByFlow[t.id]?.length}</span>
                          ) : null}
                        </div>
                      );
                    })}
                  </>
                );
              };

              return treeModules.map((mCode) => {
                const modKey = `mod:${mCode}`;
                const isModExp = expandedNodes[modKey] ?? (modFilter === mCode);
                const isModActive = modFilter === mCode && !selectedFolderId;
                const countInMod = flowTasks.filter((t) => t.module_code.toUpperCase() === mCode).length;
                const hasCtx = modMap[mCode]?.has_locator_context;
                return (
                  <div key={mCode} style={{ marginTop: 2 }}>
                    <div
                      className={`tree-node${isModActive ? " active" : ""}${dragOverKey === modKey ? " drag-over" : ""}`}
                      onDragOver={(e) => {
                        if (!dragItem) return;
                        e.preventDefault();
                        setDragOverKey(modKey);
                      }}
                      onDragLeave={() => {
                        if (dragOverKey === modKey) setDragOverKey(null);
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        setDragOverKey(null);
                        if (!dragItem) return;
                        if (dragItem.kind === "task") {
                          void moveTaskTo(dragItem.id, mCode, null);
                        } else {
                          void moveFolderTo(dragItem.id, mCode, null);
                        }
                        setExpandedNodes((prev) => ({ ...prev, [modKey]: true }));
                        setDragItem(null);
                      }}
                      onClick={() => {
                        setModFilter(mCode);
                        setSelectedFolderId(null);
                        setSelectedTreeNode({ kind: "module", id: mCode, moduleCode: mCode, label: mCode });
                        setExpandedNodes((prev) => ({ ...prev, [modKey]: true }));
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setSelectedTreeNode({ kind: "module", id: mCode, moduleCode: mCode, label: mCode });
                        setCtxMenu({ x: e.clientX, y: e.clientY, kind: "module", id: mCode, moduleCode: mCode, label: mCode });
                      }}
                    >
                      <span
                        className="tree-caret"
                        onClick={(e) => {
                          e.stopPropagation();
                          setExpandedNodes((prev) => ({ ...prev, [modKey]: !isModExp }));
                        }}
                      >
                        {isModExp ? "▾" : "▸"}
                      </span>
                      <span
                        className="badge"
                        style={{ background: getModuleColor(mCode), color: "#fff", border: 0, fontSize: 10.5 }}
                      >
                        {mCode}
                      </span>
                      {hasCtx && <span title="Module đã lưu Selector mẫu">🎯</span>}
                      <span className="tree-node-name" style={{ fontSize: 11.5, color: "var(--muted)" }}>
                        {modMap[mCode]?.name || ""}
                      </span>
                      <span className="tree-count">{countInMod}</span>
                    </div>
                    {isModExp && renderFolderSubtree(mCode, null, 1)}
                  </div>
                );
              });
            })()}
          </div>
          <div className="muted" style={{ fontSize: 11, borderTop: "1px solid var(--line)", paddingTop: 6 }}>
            Kéo thả để chuyển thư mục · Chuột phải hoặc Ctrl+C / Ctrl+X / Ctrl+V
          </div>
        </aside>

        {/* Bảng Test Case bên phải */}
        <div className="card" style={{ marginBottom: 0 }}>
          {(modFilter || selectedFolderId) && (
            <div className="row" style={{ gap: 6, alignItems: "center", marginBottom: 10, fontSize: 12.5, flexWrap: "wrap" }}>
              <button
                type="button"
                className="sm"
                onClick={() => {
                  setModFilter("");
                  setSelectedFolderId(null);
                }}
              >
                Tất cả
              </button>
              {modFilter && (
                <>
                  <span className="muted">›</span>
                  <button
                    type="button"
                    className="sm"
                    onClick={() => setSelectedFolderId(null)}
                  >
                    {modFilter}
                  </button>
                </>
              )}
              {folderPathNames.map((fn, idx) => (
                <span key={idx} className="row" style={{ gap: 6, alignItems: "center" }}>
                  <span className="muted">›</span>
                  <span className="badge ai">{fn}</span>
                </span>
              ))}
            </div>
          )}

          <div className="row" style={{ gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
            <input
              className="grow"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Tìm luồng hoặc test case theo mã, tên, module, thư mục, nguồn Bug / Task Function..."
              style={{ minWidth: 220 }}
            />
            <select value={scriptFilter} onChange={(e) => setScriptFilter(e.target.value)} style={{ width: 195 }}>
              <option value="">Trạng thái Script: Tất cả</option>
              <option value="has_script">Đã có Script sẵn sàng</option>
              <option value="no_script">Chưa sinh Script</option>
              <option value="manual">Kiểm tra thủ công</option>
            </select>
          </div>

          {loading ? (
            <div className="muted" style={{ padding: 24, textAlign: "center" }}>Đang tải danh sách luồng…</div>
          ) : filteredFlows.length === 0 && filteredOrphans.length === 0 ? (
            <div className="empty" style={{ padding: 28 }}>
              Chưa có luồng hoặc test case nào khớp bộ lọc. Hãy bấm <b>Sinh test case bằng AI</b> để tạo nhanh từ Bug hoặc Task Function.
            </div>
          ) : (
            <div style={{ overflowX: "auto" }}>
              <table>
                <thead>
                  <tr>
                    <th style={{ width: 118 }}>Mã</th>
                    <th>Luồng thao tác &amp; Test case</th>
                    <th style={{ width: 82 }}>Bước</th>
                    <th style={{ width: 190 }}>Test script &amp; Cập nhật cuối</th>
                    <th style={{ width: 230 }}>Thao tác</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredFlows.map((t) => {
                    const mm = MODE_LABEL[(t.automation_mode || "AUTO") as AutomationMode] || MODE_LABEL.AUTO;
                    const stepCount = t.test_steps?.length || t.steps?.length || 0;
                    const updatedLabel = fmtDateTime(t.script_updated_at || t.updated_at);
                    const kw = q.trim().toLowerCase();
                    const allCases = casesByFlow[t.id] || [];
                    const ownHit = !kw || flowOwnHay(t).includes(kw);
                    const shownCases = ownHit ? allCases : allCases.filter((c) => caseHay(c).includes(kw));
                    const caseN = t.case_count ?? allCases.length;
                    const isExp = expandedFlows[t.id] ?? (Boolean(kw) && !ownHit && shownCases.length > 0);
                    return (
                      <Fragment key={t.id}>
                        <tr onDoubleClick={() => void openStudio(t)}>
                          <td>
                            <strong style={{ fontSize: 12, fontFamily: "ui-monospace, monospace", color: "var(--brand)" }}>
                              {t.case_code || "FLOW"}
                            </strong>
                            <div>
                              <span
                                className="badge"
                                style={{ background: getModuleColor(t.module_code), color: "#fff", border: 0, fontSize: 10, marginTop: 2 }}
                              >
                                {t.module_code}
                              </span>
                            </div>
                          </td>
                          <td>
                            <div
                              style={{ fontWeight: 600, cursor: "pointer", lineHeight: 1.38 }}
                              onClick={() => void openStudio(t)}
                              title="Nhấp để mở Studio (nhấp đúp cả dòng cũng mở)"
                            >
                              {t.name}
                            </div>
                            <div className="row" style={{ gap: 6, marginTop: 4, flexWrap: "wrap", alignItems: "center" }}>
                              <button
                                type="button"
                                className="sm"
                                style={{ ...NOWRAP, padding: "1px 8px", fontSize: 11 }}
                                disabled={caseN === 0}
                                onClick={() => setExpandedFlows((prev) => ({ ...prev, [t.id]: !isExp }))}
                                title="Xem các test case được ghi nhận dưới luồng này"
                              >
                                {isExp ? "Thu gọn" : "Xem"} {caseN} test case
                              </button>
                              {t.folder_id && folderMap[t.folder_id] && <span className="badge">{folderMap[t.folder_id].name}</span>}
                              {t.section &&
                                t.section.trim().toLowerCase() !== (t.folder_id ? folderMap[t.folder_id]?.name || "" : "").trim().toLowerCase() && (
                                  <span className="badge">{t.section}</span>
                                )}
                              {t.source?.title && (
                                <span className="badge ai" style={{ whiteSpace: "normal", textAlign: "left" }}>
                                  {t.source.kind === "bug" ? "Bug:" : t.source.kind === "function" ? "Task Function:" : "Nguồn:"}{" "}
                                  {t.source.url ? (
                                    <a href={t.source.url} target="_blank" rel="noopener noreferrer">{t.source.title}</a>
                                  ) : (
                                    t.source.title
                                  )}
                                </span>
                              )}
                            </div>
                          </td>
                          <td>{stepCount} bước</td>
                          <td>
                            <div className="row" style={{ gap: 6 }}>
                              <span className={`badge ${mm.cls}`}>{mm.label}</span>
                              {t.automation_mode !== "MANUAL" && (
                                t.runnable || t.has_script ? (
                                  <span style={{ color: "#16a34a", fontWeight: 700, fontSize: 12 }}>Đã có script</span>
                                ) : (
                                  <span className="muted" style={{ fontSize: 12 }}>Chưa sinh script</span>
                                )
                              )}
                            </div>
                            {t.has_script && updatedLabel && (
                              <div className="muted" style={{ fontSize: 11, marginTop: 3 }}>
                                Cập nhật: {updatedLabel}
                              </div>
                            )}
                          </td>
                          <td style={{ whiteSpace: "nowrap" }}>
                            <div className="row" style={{ gap: 5, flexWrap: "nowrap", alignItems: "center" }}>
                              <button
                                type="button"
                                className="icon-btn primary"
                                title={t.has_script ? "Mở Studio (sửa script)" : "Sinh script"}
                                aria-label={t.has_script ? "Mở Studio" : "Sinh script"}
                                onClick={() => void openStudio(t)}
                              >
                                <Icon name="edit" />
                              </button>
                              {t.automation_mode !== "MANUAL" && (t.runnable || t.has_script) && (
                                <button
                                  type="button"
                                  className="icon-btn"
                                  title="Chạy ngay và xem log thời gian thực"
                                  aria-label="Chạy script"
                                  onClick={() => void quickRunTask(t)}
                                >
                                  <Icon name="play" />
                                </button>
                              )}
                              <button
                                type="button"
                                className="icon-btn"
                                title="Nhân bản luồng"
                                aria-label="Nhân bản luồng"
                                onClick={() => void duplicateTaskTo(t.id, t.module_code, t.folder_id || null)}
                              >
                                <Icon name="copy" />
                              </button>
                              <button
                                type="button"
                                className="icon-btn danger"
                                title="Xóa script / luồng này"
                                aria-label="Xóa luồng"
                                onClick={() => void deleteTaskConfirm(t)}
                              >
                                <Icon name="trash" />
                              </button>
                            </div>
                          </td>
                        </tr>
                        {isExp && shownCases.length > 0 && (
                          <tr>
                            <td colSpan={5} style={{ background: "var(--panel-alt)", padding: "6px 12px 8px 36px" }}>
                              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                                {shownCases.map((c) => (
                                  <div
                                    key={c.id}
                                    className="row"
                                    style={{ gap: 10, alignItems: "baseline", fontSize: 12.5, cursor: "pointer" }}
                                    onClick={() => void openStudio(c)}
                                    title="Mở Studio của luồng chứa test case này"
                                  >
                                    <span style={{ fontFamily: "ui-monospace, monospace", color: "var(--brand)", minWidth: 84 }}>
                                      {c.case_code || "TC"}
                                    </span>
                                    <span>{c.name}</span>
                                  </div>
                                ))}
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                  {filteredOrphans.length > 0 && (
                    <>
                      <tr>
                        <td colSpan={5} style={{ background: "var(--panel-alt)", fontWeight: 700, fontSize: 12.5 }}>
                          Chưa gắn luồng · {filteredOrphans.length} test case
                          <span className="muted" style={{ fontWeight: 400, marginLeft: 8 }}>
                            Chọn luồng cùng module rồi bấm Gắn để test case dùng chung script của luồng đó.
                          </span>
                        </td>
                      </tr>
                      {filteredOrphans.map((c) => {
                        const choices = flowTasks.filter((f) => f.module_code.toUpperCase() === c.module_code.toUpperCase());
                        const sel = attachSel[c.id] || "";
                        return (
                          <tr key={c.id}>
                            <td>
                              <strong style={{ fontSize: 12, fontFamily: "ui-monospace, monospace", color: "var(--brand)" }}>
                                {c.case_code || "TC-GEN"}
                              </strong>
                              <div>
                                <span
                                  className="badge"
                                  style={{ background: getModuleColor(c.module_code), color: "#fff", border: 0, fontSize: 10, marginTop: 2 }}
                                >
                                  {c.module_code}
                                </span>
                              </div>
                            </td>
                            <td colSpan={2}>
                              <div style={{ fontWeight: 600 }}>{c.name}</div>
                              {c.section && <span className="badge" style={{ marginTop: 4 }}>{c.section}</span>}
                            </td>
                            <td colSpan={2}>
                              <div className="row" style={{ gap: 6, flexWrap: "nowrap", alignItems: "center" }}>
                                <select
                                  value={sel}
                                  onChange={(e) => setAttachSel((prev) => ({ ...prev, [c.id]: e.target.value }))}
                                  style={{ minWidth: 160, flex: 1 }}
                                >
                                  <option value="">-- Chọn luồng --</option>
                                  {choices.map((f) => (
                                    <option key={f.id} value={f.id}>{f.name}</option>
                                  ))}
                                </select>
                                <button
                                  type="button"
                                  className="sm primary"
                                  style={NOWRAP}
                                  disabled={!sel}
                                  onClick={() => void attachCaseToFlow(c.id, sel)}
                                >
                                  Gắn
                                </button>
                                <button
                                  type="button"
                                  className="sm"
                                  style={NOWRAP}
                                  title="Dùng test case này làm luồng mới và sinh script cho nó"
                                  onClick={() => void openStudio(c)}
                                >
                                  Dùng làm luồng
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* ================= Studio luồng: các bước (trái) + AI / Script / Chạy (phải) ================= */}
      {studioTask && (
        <div
          className="modal-backdrop"
          onClick={() => setStudioTask(null)}
          role="dialog"
          aria-modal="true"
          aria-label="Studio luồng và test script"
        >
          <div
            className="modal-box"
            style={{ maxWidth: 1280, width: "96vw", maxHeight: "94vh" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-head">
              <div className="row" style={{ gap: 8, alignItems: "center", minWidth: 0, flexWrap: "wrap" }}>
                <span
                  className="badge"
                  style={{ background: getModuleColor(studioTask.module_code), color: "#fff", border: 0 }}
                >
                  {studioTask.module_code}
                </span>
                <strong style={{ fontSize: 15, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 540 }}>
                  {studioTitle}
                </strong>
                {studioFolderName && <span className="badge" title="Thư mục">{studioFolderName}</span>}
                {studioVersion ? (
                  <span className="badge ok" title="Phiên bản script đang dùng">
                    Phiên bản {studioVersion}
                    {studioTask.script_updated_at ? ` · ${fmtDateTime(studioTask.script_updated_at)}` : ""}
                  </span>
                ) : (
                  <span className="badge">Chưa có script</span>
                )}
                {studioTask.case_count ? <span className="badge ai">{studioTask.case_count} test case</span> : null}
                {hasUnsavedScript && <span className="badge warn">Có bản nháp chưa lưu</span>}
              </div>
              <button type="button" className="sm" style={NOWRAP} onClick={() => setStudioTask(null)}>Đóng</button>
            </div>

            <div className="modal-body" style={{ overflowY: "auto" }}>
              <details className="card" style={{ marginBottom: 10, padding: "8px 12px" }}>
                <summary style={{ cursor: "pointer", fontWeight: 600, fontSize: 13 }}>Thông tin luồng</summary>
                <div style={{ marginTop: 8 }}>
                  <div className="notice" style={{ marginBottom: 8, padding: "6px 10px", fontSize: 12.5 }}>
                    <strong>Nguồn gốc: </strong>
                    {studioTask.source?.title ? (
                      <>
                        <span>{studioTask.source.kind === "bug" ? "Bug: " : "Task Function: "}</span>
                        {studioTask.source.url ? (
                          <a href={studioTask.source.url} target="_blank" rel="noopener noreferrer" style={{ fontWeight: 600 }}>
                            {studioTask.source.title}
                          </a>
                        ) : (
                          <b>{studioTask.source.title}</b>
                        )}
                      </>
                    ) : (
                      <span className="muted">Luồng tạo trực tiếp trong kho</span>
                    )}
                  </div>
                  <label style={{ marginTop: 0 }}>Tên luồng</label>
                  <input value={studioTitle} onChange={(e) => setStudioTitle(e.target.value)} />
                  <div className="grid-2" style={{ gap: 8 }}>
                    <div>
                      <label>Thư mục lưu trữ</label>
                      <select value={studioFolderId} onChange={(e) => setStudioFolderId(e.target.value)}>
                        <option value="">-- Gốc Module {studioTask.module_code} --</option>
                        {folders
                          .filter((f) => f.module_code.toUpperCase() === studioTask.module_code.toUpperCase())
                          .map((f) => (
                            <option key={f.id} value={f.id}>{f.name}</option>
                          ))}
                      </select>
                    </div>
                    <div>
                      <label>Nhóm luồng</label>
                      <input
                        value={studioSection}
                        onChange={(e) => setStudioSection(e.target.value)}
                        placeholder="Ví dụ: Tạo phiếu bảo trì"
                      />
                    </div>
                    <div>
                      <label>Chế độ kiểm thử</label>
                      <select value={studioMode} onChange={(e) => setStudioMode(e.target.value as AutomationMode)}>
                        <option value="AUTO">Tự động hoàn toàn</option>
                        <option value="SEMI_AUTO">Bán tự động</option>
                        <option value="MANUAL">Kiểm tra thủ công</option>
                      </select>
                    </div>
                    <div>
                      <label>Đường dẫn trang bắt đầu</label>
                      <input value={studioStartUrl} onChange={(e) => setStudioStartUrl(e.target.value)} placeholder="/ hoặc https://..." />
                    </div>
                    <div>
                      <label>Vai trò gợi ý để tham khảo</label>
                      <input value={studioRolesText} onChange={(e) => setStudioRolesText(e.target.value)} placeholder="Ví dụ: Quản trị viên" />
                    </div>
                  </div>
                  <label>Tiền điều kiện</label>
                  <textarea rows={2} value={studioPreconditions} onChange={(e) => setStudioPreconditions(e.target.value)} placeholder="Mỗi dòng một điều kiện tiên quyết..." />
                  <div style={{ margin: "10px 0" }}>
                    <SwitchToggle
                      checked={studioWrites}
                      onChange={setStudioWrites}
                      label="Tạo hoặc sửa dữ liệu trên Staging với tiền tố [AI TEST]"
                    />
                  </div>
                  <div className="row" style={{ justifyContent: "flex-end" }}>
                    <button type="button" className="sm" style={NOWRAP} disabled={studioBusy} onClick={() => void saveStudioMetadata()}>
                      Lưu thông tin
                    </button>
                  </div>
                </div>
              </details>

              {studioMsg && (
                <div className={studioMsg.ok ? "notice" : "err"} role={studioMsg.ok ? "status" : "alert"} style={{ marginBottom: 10 }}>
                  {studioMsg.text}
                </div>
              )}

              {failedRun && (
                <div className="err" role="alert" style={{ marginBottom: 10 }}>
                  <div style={{ fontWeight: 600 }}>
                    Lần chạy gần nhất thất bại{failedRun.failed_step ? ` tại bước: ${failedRun.failed_step}` : ""}
                  </div>
                  {failedRun.error && (
                    <div style={{ whiteSpace: "pre-wrap", fontSize: 12, marginTop: 4, maxHeight: 120, overflowY: "auto" }}>
                      {failedRun.error}
                    </div>
                  )}
                  <div className="row" style={{ gap: 6, marginTop: 8, flexWrap: "nowrap" }}>
                    <button type="button" className="sm" style={NOWRAP} onClick={() => setLiveModalExecId(failedRun.id)}>
                      Xem kết quả
                    </button>
                    <button
                      type="button"
                      className="sm primary"
                      style={NOWRAP}
                      disabled={studioBusy || studioMode === "MANUAL"}
                      onClick={() => void runUnifiedAiScript(Boolean(studioScript.trim()), failedRun.id)}
                    >
                      Sửa bằng AI
                    </button>
                  </div>
                </div>
              )}

              <div className="tc-studio-grid">
                {/* Cột trái: Các bước thao tác (chỉ đọc, đọc trực tiếp từ code trong trình soạn) */}
                <div className="card" style={{ marginBottom: 0, alignSelf: "start" }}>
                  <div className="row" style={{ justifyContent: "space-between", alignItems: "baseline", marginBottom: 4 }}>
                    <strong>Các bước thao tác</strong>
                    <span className="muted" style={{ fontSize: 12 }}>{liveSteps.length} bước</span>
                  </div>
                  <p className="muted" style={{ fontSize: 12, marginTop: 0, marginBottom: 10 }}>
                    Danh sách tự cập nhật theo các lệnh <code>step(...)</code> trong code bên phải.
                  </p>
                  {liveSteps.length === 0 ? (
                    <div className="muted" style={{ fontSize: 12.5 }}>
                      Chưa có bước nào. Hãy sinh script bằng AI hoặc thêm lệnh step vào code.
                    </div>
                  ) : (
                    <ol style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 10 }}>
                      {liveSteps.map((st) => (
                        <li key={st.step_no} style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                          <span
                            style={{
                              flexShrink: 0,
                              width: 22,
                              height: 22,
                              borderRadius: 11,
                              background: "var(--panel-alt)",
                              border: "1px solid var(--line)",
                              fontSize: 11.5,
                              fontWeight: 700,
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                            }}
                          >
                            {st.step_no}
                          </span>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontSize: 13, fontWeight: 600, lineHeight: 1.4 }}>{st.action}</div>
                            {st.test_data ? (
                              <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>Dữ liệu: {st.test_data}</div>
                            ) : null}
                            {st.expected_result ? (
                              <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>Kỳ vọng: {st.expected_result}</div>
                            ) : null}
                          </div>
                        </li>
                      ))}
                    </ol>
                  )}
                </div>

                {/* Cột phải: Khung AI + ScriptEditor + Chạy */}
                <div style={{ display: "flex", flexDirection: "column", gap: 10, minWidth: 0 }}>
                  <div className="card" style={{ marginBottom: 0 }}>
                    <strong style={{ display: "block", marginBottom: 4 }}>
                      AI sinh &amp; tinh chỉnh script Playwright
                    </strong>
                    <div className="muted" style={{ fontSize: 12, marginBottom: 8 }}>
                      Sinh mới script cho luồng, hoặc nhập yêu cầu chỉnh sửa trực tiếp cho script đang mở.
                    </div>

                    <textarea
                      rows={2}
                      value={aiPromptInStudio}
                      onChange={(e) => setAiPromptInStudio(e.target.value)}
                      placeholder="Nhập yêu cầu cho AI, ví dụ: Đổi nút tìm kiếm sang ô lọc theo mã, hoặc thêm bước kiểm tra thông báo thành công..."
                    />

                    <div className="row" style={{ justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "nowrap", marginTop: 8 }}>
                      <button
                        type="button"
                        className="sm"
                        style={{ flexShrink: 0, ...NOWRAP }}
                        onClick={() => setShowSelectorBox((v) => !v)}
                      >
                        {showSelectorBox ? "Ẩn selector" : "Selector mẫu"}
                      </button>

                      <div className="row" style={{ gap: 6, flexShrink: 0, flexWrap: "nowrap" }}>
                        <button
                          type="button"
                          className="primary sm"
                          style={NOWRAP}
                          disabled={studioBusy || studioMode === "MANUAL"}
                          onClick={() => void runUnifiedAiScript(false)}
                        >
                          {studioBusy && studioBusyMode === "gen"
                            ? `Đang sinh… ${studioBusySec}s`
                            : studioScript
                              ? "Sinh lại"
                              : "Sinh bằng AI"}
                        </button>
                        {studioScript.trim() && (
                          <button
                            type="button"
                            className="sm"
                            style={NOWRAP}
                            disabled={studioBusy || studioMode === "MANUAL"}
                            onClick={() => void runUnifiedAiScript(true)}
                          >
                            {studioBusy && studioBusyMode === "refine"
                              ? `Đang sửa… ${studioBusySec}s`
                              : "AI sửa code"}
                          </button>
                        )}
                      </div>
                    </div>

                    {showSelectorBox && (
                      <div style={{ marginTop: 8, padding: 10, borderRadius: 8, border: "1px solid var(--line)", background: "var(--panel-alt)" }}>
                        <textarea
                          rows={4}
                          value={studioLocatorSnippet}
                          onChange={(e) => setStudioLocatorSnippet(e.target.value)}
                          placeholder="Chỉ dán vào đây nếu bước nào trên UI dùng nút đặc thù mà AI chưa đoán trúng..."
                          style={{ fontFamily: "ui-monospace, monospace", fontSize: 12 }}
                        />
                        <div style={{ marginTop: 6 }}>
                          <SwitchToggle
                            checked={saveLocatorToMod}
                            onChange={setSaveLocatorToMod}
                            label={`Lưu selector này dùng chung cho các luồng khác của Module ${studioTask.module_code}`}
                          />
                        </div>
                      </div>
                    )}

                    {selectorNotes.length > 0 && (
                      <div className="notice" style={{ fontSize: 12, marginTop: 8 }}>
                        <strong>Lưu ý Locator từ AI:</strong>
                        <ul style={{ margin: "4px 0 0 18px", padding: 0 }}>
                          {selectorNotes.map((n, i) => <li key={i}>{n}</li>)}
                        </ul>
                      </div>
                    )}

                    <ScriptEditor
                      script={studioScript}
                      params={studioParams}
                      onChangeScript={(val) => {
                        setStudioScript(val);
                        setHasUnsavedScript(true);
                      }}
                      onChangeParams={(val) => {
                        setStudioParams(val);
                        setHasUnsavedScript(true);
                      }}
                      minHeight={350}
                    />

                    <div className="row" style={{ justifyContent: "space-between", alignItems: "center", marginTop: 8, gap: 8 }}>
                      <span className="muted" style={{ fontSize: 12 }}>
                        {hasUnsavedScript ? "Bạn đang xem bản nháp chưa lưu vào hệ thống." : ""}
                      </span>
                      <button
                        type="button"
                        className="sm primary"
                        style={NOWRAP}
                        disabled={studioBusy}
                        onClick={() => void saveScriptAndParamsNow()}
                      >
                        Lưu thay đổi
                      </button>
                    </div>
                  </div>

                  {/* Chạy trên Staging */}
                  <div className="card" style={{ marginBottom: 0 }}>
                    <strong style={{ fontSize: 12.5 }}>Chạy script của luồng</strong>
                    <div className="row" style={{ gap: 8, marginTop: 6, flexWrap: "wrap", alignItems: "end" }}>
                      <div className="grow" style={{ minWidth: 180 }}>
                        <label style={{ marginTop: 0, fontSize: 11.5 }}>Tài khoản Staging muốn dùng</label>
                        <select value={runAccountId} onChange={(e) => setRunAccountId(e.target.value)}>
                          {stagingAccounts.length === 0 && <option value="">Chưa có tài khoản Staging</option>}
                          {stagingAccounts.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.name} · {a.username_ref}{a.role_label ? ` · ${a.role_label}` : ""}
                            </option>
                          ))}
                        </select>
                      </div>
                      {studioTask.module_code === "DV5S" && (
                        <div style={{ width: 120 }}>
                          <label style={{ marginTop: 0, fontSize: 11.5 }}>Module đích</label>
                          <select value={runTargetMod} onChange={(e) => setRunTargetMod(e.target.value)}>
                            <option value="MAINT">MAINT</option>
                            <option value="SCM">SCM</option>
                            <option value="IOT">IOT</option>
                          </select>
                        </div>
                      )}
                      <div style={{ width: 100 }}>
                        <label style={{ marginTop: 0, fontSize: 11.5, whiteSpace: "nowrap" }}>Số lần chạy</label>
                        <input
                          type="number"
                          min={1}
                          max={50}
                          value={runCount}
                          onChange={(e) => {
                            const v = parseInt(e.target.value, 10);
                            setRunCount(Number.isNaN(v) ? 1 : Math.min(50, Math.max(1, v)));
                          }}
                        />
                      </div>
                      <button
                        type="button"
                        className="primary sm"
                        style={NOWRAP}
                        disabled={studioBusy || !studioScript.trim() || stagingAccounts.length === 0 || studioMode === "MANUAL" || hasUnsavedScript}
                        title={hasUnsavedScript ? 'Hãy bấm "Lưu thay đổi" trước khi chạy' : "Chạy trên Runner và xem log thời gian thực"}
                        onClick={() => void runFromStudio()}
                      >
                        {runCount > 1 ? `Chạy ${runCount} lần` : "Chạy"}
                      </button>
                    </div>
                    <div className="muted" style={{ fontSize: 11.5, marginTop: 6 }}>
                      Mỗi lần chạy mở một Chrome mới; chỉ xem trực tiếp được một Chrome.
                    </div>
                    {studioQueued > 0 && !liveModalExecId && (
                      <div className="muted" style={{ fontSize: 12, marginTop: 4 }} role="status">
                        Đã xếp hàng {studioQueued} lần chạy, hệ thống sẽ báo khi xong
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================= Modal AI Sinh Test Case từ Bug / Task Function ================= */}
      {aiModalOpen && (
        <div
          className="modal-backdrop"
          onClick={() => setAiModalOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-label="AI Sinh Test Case từ Bug hoặc Task Function"
        >
          <div className="modal-box" style={{ maxWidth: 1060, width: "95vw", maxHeight: "92vh" }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <strong>Sinh test case bằng AI từ Bug / Task Function</strong>
              <button type="button" className="sm" onClick={() => setAiModalOpen(false)}>Đóng</button>
            </div>
            <div className="modal-body" style={{ overflowY: "auto" }}>
              <div className="subtabs" style={{ marginBottom: 12 }}>
                <button
                  type="button"
                  className={`subtab${aiSourceTab === "bug" ? " active" : ""}`}
                  onClick={() => setAiSourceTab("bug")}
                >
                  Từ danh sách Bug
                </button>
                <button
                  type="button"
                  className={`subtab${aiSourceTab === "function" ? " active" : ""}`}
                  onClick={() => setAiSourceTab("function")}
                >
                  Từ Task Function
                </button>
                <button
                  type="button"
                  className={`subtab${aiSourceTab === "manual" ? " active" : ""}`}
                  onClick={() => setAiSourceTab("manual")}
                >
                  Tự nhập mô tả
                </button>
              </div>

              {aiSourceTab !== "manual" && (
                <div className="card" style={{ background: "var(--panel-alt)", marginBottom: 10 }}>
                  <div className="row" style={{ gap: 8, marginBottom: 6 }}>
                    <input
                      className="grow"
                      value={pickerQ}
                      onChange={(e) => setPickerQ(e.target.value)}
                      placeholder={aiSourceTab === "bug" ? "Tìm Bug theo tiêu đề hoặc mã..." : "Tìm Task Function theo tên chức năng..."}
                    />
                  </div>
                  <div style={{ maxHeight: 165, overflowY: "auto", display: "flex", flexDirection: "column", gap: 4 }}>
                    {aiSourceTab === "bug"
                      ? bugsList.map((b) => {
                          const picked = selectedSourceId === b.external_id || selectedSourceId === b.id;
                          return (
                            <button
                              key={b.id}
                              type="button"
                              className={`tc-tree-item${picked ? " active" : ""}`}
                              style={{ border: "1px solid var(--line)", background: picked ? "rgba(37,99,235,0.12)" : "var(--panel)" }}
                              onClick={() => {
                                const sid = b.external_id || b.id;
                                setSelectedSourceId(sid);
                                setSelectedSourceUrl(b.url || "");
                                setAiTitle(b.title);
                                if (b.description) setAiDesc(b.description);
                                if (b.module_code) setAiModCode(b.module_code.toUpperCase());
                                void fetchSourcePreview("bug", sid, b.title, b.description);
                              }}
                            >
                              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                <b>[{b.module_code || "GEN"}]</b> {b.title}
                              </span>
                              <span className="badge">{b.status_label || "Bug"}</span>
                            </button>
                          );
                        })
                      : funcsList.map((fn) => {
                          const picked = selectedSourceId === fn.task_id || selectedSourceId === fn.id;
                          return (
                            <button
                              key={fn.id}
                              type="button"
                              className={`tc-tree-item${picked ? " active" : ""}`}
                              style={{ border: "1px solid var(--line)", background: picked ? "rgba(37,99,235,0.12)" : "var(--panel)" }}
                              onClick={() => {
                                const sid = fn.task_id || fn.id;
                                setSelectedSourceId(sid);
                                setSelectedSourceUrl(fn.url || "");
                                setAiTitle(fn.title);
                                setAiDesc(fn.description || "");
                                void fetchSourcePreview("function", sid, fn.title, fn.description);
                              }}
                            >
                              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                <b>[{fn.module || fn.team || "FN"}]</b> {fn.title}
                              </span>
                              <span className="badge">{fn.status_label || "Function"}</span>
                            </button>
                          );
                        })}
                  </div>
                </div>
              )}

              <div className="grid-2" style={{ gap: 10 }}>
                <div>
                  <label>Module</label>
                  <select value={aiModCode} onChange={(e) => setAiModCode(e.target.value)}>
                    {Array.from(new Set([aiModCode, ...modules.map((m) => m.code.toUpperCase()), "MAINT", "SCM", "IOT", "DV5S", "4RUM"]).values())
                      .filter(Boolean)
                      .map((c) => (
                        <option key={c} value={c}>{c}</option>
                      ))}
                  </select>
                </div>
                <div>
                  <label>Tiêu đề Bug hoặc Chức năng</label>
                  <input value={aiTitle} onChange={(e) => setAiTitle(e.target.value)} placeholder="Ví dụ: Xuất danh sách phiếu bảo trì" />
                </div>
              </div>

              <label>
                Mô tả chi tiết
                {previewLoading && <span className="muted" style={{ marginLeft: 8, fontWeight: 400 }}>Đang nạp mô tả công việc…</span>}
              </label>
              <textarea
                rows={4}
                value={aiDesc}
                onChange={(e) => {
                  setAiDesc(e.target.value);
                  if (e.target.value.trim()) setSourceEmptyNotice(false);
                }}
                placeholder="Nội dung mô tả nghiệp vụ, điều kiện lỗi, các trường trên form..."
              />
              {sourceEmptyNotice && (
                <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
                  Công việc này hiện chưa có phần mô tả chi tiết trong dữ liệu đồng bộ — bạn có thể bổ sung thêm ngữ cảnh ở đây hoặc bấm sinh trực tiếp theo tiêu đề.
                </div>
              )}

              <div style={{ marginTop: 10 }}>
                <label style={{ marginTop: 0 }}>Phạm vi kịch bản cần sinh</label>
                <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                  {SCENARIO_CHOICES.map((sc) => {
                    const active = aiScenarios.includes(sc.key);
                    return (
                      <button
                        key={sc.key}
                        type="button"
                        className={`choice-chip${active ? " active" : ""}`}
                        onClick={() =>
                          setAiScenarios((prev) =>
                            active ? (prev.length > 1 ? prev.filter((x) => x !== sc.key) : prev) : [...prev, sc.key],
                          )
                        }
                      >
                        <span>{sc.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div style={{ marginTop: 10 }}>
                <SwitchToggle
                  checked={aiIncludeKb}
                  onChange={setAiIncludeKb}
                  label="Đối chiếu thêm tài liệu BA và Wiki Rule của Module trong kho"
                />
              </div>

              <label>Ghi chú &amp; Yêu cầu bổ sung cho AI</label>
              <textarea
                rows={3}
                value={aiPrompt}
                onChange={(e) => setAiPrompt(e.target.value)}
                placeholder="Ví dụ: Ưu tiên kiểm thử phân quyền xuất Excel và các trường hợp lọc ngày rỗng..."
              />

              <div className="row" style={{ justifyContent: "flex-end", marginTop: 10 }}>
                <button type="button" className="primary" disabled={aiBusy} onClick={() => void runAiGenerateCases()}>
                  {aiBusy ? "AI đang phân tích…" : "Sinh test case"}
                </button>
              </div>

              {aiErr && <div className="err" role="alert" style={{ marginTop: 10 }}>{aiErr}</div>}

              {aiKbUsed.length > 0 && (
                <div className="notice" style={{ marginTop: 10, fontSize: 12 }}>
                  <strong>Đã tham chiếu {aiKbUsed.length} tài liệu/rule của Module {aiModCode}:</strong>{" "}
                  {aiKbUsed.map((x) => x.id).join(", ")}
                </div>
              )}

              {aiDrafts.length > 0 && (
                <div style={{ marginTop: 14 }}>
                  <div className="row" style={{ justifyContent: "space-between", alignItems: "center", marginBottom: 8, flexWrap: "wrap" }}>
                    <div>
                      <strong>Xem trước &amp; Rà soát {aiDrafts.length} test case do AI đề xuất</strong>
                      <div className="muted" style={{ fontSize: 12 }}>
                        {targetLabel
                          ? `Sẽ thêm vào ${targetLabel}.`
                          : "Chưa chọn luồng/thư mục: hệ thống tự gắn vào luồng cùng module và tên luồng nếu tìm thấy."}
                      </div>
                    </div>
                    <div className="row" style={{ gap: 6 }}>
                      <button type="button" className="sm primary" style={NOWRAP} disabled={savingDrafts} onClick={() => void saveSelectedDrafts()}>
                        {savingDrafts ? "Đang lưu…" : "Lưu vào luồng"}
                      </button>
                    </div>
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                    {aiDrafts.map((d, dIdx) => {
                      const picked = d.selected !== false;
                      return (
                        <div key={dIdx} className="card" style={{ marginBottom: 0, borderLeft: `4px solid ${picked ? "var(--brand)" : "var(--line)"}` }}>
                          <div className="row" style={{ gap: 8, alignItems: "center", marginBottom: 8, flexWrap: "wrap" }}>
                            <button
                              type="button"
                              className={`choice-chip${picked ? " active" : ""}`}
                              onClick={() =>
                                setAiDrafts((prev) => prev.map((x, j) => (j === dIdx ? { ...x, selected: !picked } : x)))
                              }
                            >
                              {picked ? "Chọn lưu" : "Bỏ qua"}
                            </button>
                            <input
                              className="grow"
                              value={d.title}
                              onChange={(e) =>
                                setAiDrafts((prev) => prev.map((x, j) => (j === dIdx ? { ...x, title: e.target.value } : x)))
                              }
                              style={{ fontWeight: 600 }}
                            />
                            <input
                              value={d.section || ""}
                              onChange={(e) =>
                                setAiDrafts((prev) => prev.map((x, j) => (j === dIdx ? { ...x, section: e.target.value } : x)))
                              }
                              placeholder="Luồng của bạn"
                              style={{ width: 170 }}
                            />
                            <select
                              value={d.automation_mode}
                              onChange={(e) =>
                                setAiDrafts((prev) =>
                                  prev.map((x, j) => (j === dIdx ? { ...x, automation_mode: e.target.value as AutomationMode } : x)),
                                )
                              }
                              style={{ width: 130 }}
                            >
                              <option value="AUTO">Tự động</option>
                              <option value="SEMI_AUTO">Bán tự động</option>
                              <option value="MANUAL">Thủ công</option>
                            </select>
                          </div>
                          <StepCardsEditor
                            steps={d.test_steps}
                            onChange={(nextSteps) =>
                              setAiDrafts((prev) => prev.map((x, j) => (j === dIdx ? { ...x, test_steps: nextSteps } : x)))
                            }
                          />
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ================= Modal Ngữ cảnh Selector dùng chung cho Module ================= */}
      {modCtxModalOpen && (
        <div className="modal-backdrop" onClick={() => setModCtxModalOpen(false)} role="dialog" aria-modal="true">
          <div className="modal-box" style={{ maxWidth: 820 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <strong>Selector mẫu dùng chung cho Module</strong>
              <button type="button" className="sm" onClick={() => setModCtxModalOpen(false)}>Đóng</button>
            </div>
            <div className="modal-body">
              <p className="muted" style={{ marginTop: 0, fontSize: 12.5 }}>
                Tùy chọn nâng cao: lưu danh sách selector hoặc một đoạn <code>playwright codegen</code> đại diện của Module để AI ưu tiên khớp đúng nút đặc thù trên DOM.
              </p>
              <label>Chọn Module</label>
              <select
                value={modCtxCode}
                onChange={(e) => {
                  const c = e.target.value;
                  setModCtxCode(c);
                  setModCtxText(modMap[c]?.locator_context || "");
                }}
              >
                {Array.from(new Set([...modules.map((m) => m.code.toUpperCase()), "MAINT", "SCM", "IOT", "DV5S", "4RUM"])).map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
              <label>Selector / Ghi chú UI hiện tại của Module {modCtxCode}</label>
              <textarea
                rows={6}
                value={modCtxText}
                onChange={(e) => setModCtxText(e.target.value)}
                style={{ fontFamily: "ui-monospace, monospace", fontSize: 12 }}
              />
              <label>Hoặc dán nhanh đoạn Playwright codegen để tự lọc và gộp vào</label>
              <textarea
                rows={4}
                value={modCtxCodegen}
                onChange={(e) => setModCtxCodegen(e.target.value)}
                placeholder="Dán codegen thô tại đây..."
                style={{ fontFamily: "ui-monospace, monospace", fontSize: 12 }}
              />
              {modCtxMsg && <div className={modCtxMsg.ok ? "notice" : "err"} style={{ marginTop: 8 }}>{modCtxMsg.text}</div>}
              <div className="row" style={{ justifyContent: "flex-end", marginTop: 10 }}>
                <button type="button" className="primary" disabled={modCtxBusy} onClick={() => void saveModCtx()}>
                  {modCtxBusy ? "Đang lưu…" : `Lưu ngữ cảnh cho ${modCtxCode}`}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================= Modal Tạo Test Case thủ công ================= */}
      {newCaseOpen && (
        <div className="modal-backdrop" onClick={() => setNewCaseOpen(false)} role="dialog" aria-modal="true">
          <div className="modal-box" style={{ maxWidth: 820 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <strong>Tạo luồng mới</strong>
              <button type="button" className="sm" onClick={() => setNewCaseOpen(false)}>Đóng</button>
            </div>
            <div className="modal-body">
              <div className="grid-2" style={{ gap: 10 }}>
                <div>
                  <label>Module</label>
                  <select value={newMod} onChange={(e) => setNewMod(e.target.value)}>
                    {Array.from(new Set([...modules.map((m) => m.code.toUpperCase()), "MAINT", "SCM", "IOT", "DV5S", "4RUM"])).map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label>Nhóm luồng (tùy chọn)</label>
                  <input value={newSection} onChange={(e) => setNewSection(e.target.value)} placeholder="Ví dụ: Tạo phiếu bảo trì" />
                </div>
                <div>
                  <label>Chế độ kiểm thử</label>
                  <select value={newMode} onChange={(e) => setNewMode(e.target.value as AutomationMode)}>
                    <option value="AUTO">Tự động</option>
                    <option value="SEMI_AUTO">Bán tự động</option>
                    <option value="MANUAL">Thủ công</option>
                  </select>
                </div>
              </div>
              <label>Tên luồng</label>
              <input value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder="Ví dụ: Kiểm tra tìm kiếm phiếu theo mã..." />
              <div style={{ marginTop: 10 }}>
                <StepCardsEditor steps={newSteps} onChange={setNewSteps} />
              </div>
              <div className="row" style={{ justifyContent: "flex-end", marginTop: 12 }}>
                <button type="button" className="primary" disabled={newBusy || !newTitle.trim()} onClick={() => void saveManualNewCase()}>
                  {newBusy ? "Đang tạo…" : "Tạo luồng & mở Studio"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Context Menu Cây Thư mục */}
      {ctxMenu && (
        <div
          className="ctx-menu"
          style={{ left: Math.min(ctxMenu.x, window.innerWidth - 210), top: Math.min(ctxMenu.y, window.innerHeight - 250) }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => {
              setFolderDialog({
                mode: "create",
                moduleCode: ctxMenu.moduleCode,
                parentId: ctxMenu.kind === "folder" ? ctxMenu.id : null,
                name: "",
              });
              setCtxMenu(null);
            }}
          >
            <span>Tạo thư mục con</span>
          </button>
          {ctxMenu.kind === "folder" && (
            <button
              type="button"
              onClick={() => {
                setFolderDialog({
                  mode: "rename",
                  moduleCode: ctxMenu.moduleCode,
                  parentId: null,
                  folderId: ctxMenu.id,
                  name: ctxMenu.label,
                });
                setCtxMenu(null);
              }}
            >
              <span>Đổi tên thư mục</span>
            </button>
          )}
          {ctxMenu.kind !== "module" && (
            <>
              <div className="ctx-menu-sep" />
              <button
                type="button"
                onClick={() => {
                  setClipboardItem({ kind: ctxMenu.kind as "folder" | "task", mode: "copy", id: ctxMenu.id, label: ctxMenu.label });
                  setCtxMenu(null);
                }}
              >
                <span>Sao chép</span>
                <span className="muted">Ctrl+C</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setClipboardItem({ kind: ctxMenu.kind as "folder" | "task", mode: "cut", id: ctxMenu.id, label: ctxMenu.label });
                  setCtxMenu(null);
                }}
              >
                <span>Cắt di chuyển</span>
                <span className="muted">Ctrl+X</span>
              </button>
              {ctxMenu.kind === "task" && (
                <button
                  type="button"
                  onClick={() => {
                    const t = tasks.find((x) => x.id === ctxMenu.id);
                    setCtxMenu(null);
                    if (t) void duplicateTaskTo(t.id, t.module_code, t.folder_id || null);
                  }}
                >
                  <span>Nhân bản tại chỗ</span>
                </button>
              )}
            </>
          )}
          {clipboardItem && (ctxMenu.kind === "module" || ctxMenu.kind === "folder") && (
            <button
              type="button"
              onClick={() => {
                const targetFld = ctxMenu.kind === "folder" ? ctxMenu.id : null;
                void pasteClipboardInto(ctxMenu.moduleCode, targetFld);
                setCtxMenu(null);
              }}
            >
              <span>Dán &ldquo;{clipboardItem.label}&rdquo;</span>
              <span className="muted">Ctrl+V</span>
            </button>
          )}
          {ctxMenu.kind !== "module" && (
            <>
              <div className="ctx-menu-sep" />
              <button
                type="button"
                className="danger-item"
                onClick={() => {
                  const id = ctxMenu.id;
                  const lbl = ctxMenu.label;
                  const k = ctxMenu.kind;
                  setCtxMenu(null);
                  if (k === "folder") {
                    void deleteFolderConfirm(id, lbl);
                  } else {
                    const t = tasks.find((x) => x.id === id);
                    if (t) void deleteTaskConfirm(t);
                  }
                }}
              >
                <span>Xóa</span>
              </button>
            </>
          )}
        </div>
      )}

      {/* Modal Tạo / Đổi tên Thư mục */}
      {folderDialog && (
        <div className="modal-backdrop" onClick={() => setFolderDialog(null)} role="dialog" aria-modal="true">
          <div className="modal-box" style={{ maxWidth: 420 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <strong>{folderDialog.mode === "create" ? "Tạo thư mục mới" : "Đổi tên thư mục"}</strong>
              <button type="button" className="sm" onClick={() => setFolderDialog(null)}>Đóng</button>
            </div>
            <form onSubmit={submitFolderDialog} className="modal-body" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div>
                <label style={{ marginTop: 0 }}>Tên thư mục</label>
                <input
                  value={folderDialog.name}
                  onChange={(e) => setFolderDialog({ ...folderDialog, name: e.target.value })}
                  placeholder="VD: Luồng Tạo & Duyệt phiếu"
                  autoFocus
                  required
                />
              </div>
              <div className="row" style={{ justifyContent: "flex-end", gap: 8 }}>
                <button type="button" onClick={() => setFolderDialog(null)}>Hủy</button>
                <button type="submit" className="primary">Lưu</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Nhật ký chạy thời gian thực */}
      <LiveRunModal
        executionId={liveModalExecId}
        onClose={() => setLiveModalExecId(null)}
        onFinished={() => {
          // Tải lại danh sách để lần chạy gần nhất (last_run) của luồng được cập nhật
          void loadAll(true);
        }}
        onOpenStudio={(tid, eid) => {
          const target = tasks.find((x) => x.id === tid);
          if (target) void openStudio(target, eid);
        }}
      />
    </div>
  );
}

export default function TestCasesPage() {
  return (
    <Suspense fallback={<div className="muted" style={{ padding: 24 }}>Đang tải Kho test case &amp; test script…</div>}>
      <TestCasesContent />
    </Suspense>
  );
}
