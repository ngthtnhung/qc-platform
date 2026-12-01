import type { TestStep } from "@/lib/api";

const STEP_RE = /\bstep\(\s*(['"`])((?:\\.|(?!\1).)*)\1/;
const PREFIX_RE = /^\s*B(?:ư|u)ớc\s*\d+(?:\s*-\s*\d+)?\s*[:.)\-]?\s*/i;

function unescapeStr(s: string): string {
  return s.replace(/\\(['"`\\])/g, "$1");
}

function parseCommentData(lines: string[]): { test_data: string; expected_result: string } {
  let test_data = "";
  let expected_result = "";
  for (const raw of lines) {
    const body = raw.replace(/^\s*\/\/\s*/, "");
    const m = body.match(/^Dữ liệu\s*:\s*(.*?)(?:\s*\|\s*Kỳ vọng\s*:\s*(.*))?$/i);
    if (m) {
      test_data = (m[1] || "").trim();
      if (m[2] !== undefined) expected_result = m[2].trim();
      continue;
    }
    const k = body.match(/^Kỳ vọng\s*:\s*(.*)$/i);
    if (k) expected_result = k[1].trim();
  }
  return { test_data, expected_result };
}

/** Mirrors the backend: derive numbered test steps from `step('Bước 1: ...')` calls. */
export function parseStepsFromScript(script: string, fallback: TestStep[] = []): TestStep[] {
  const out: TestStep[] = [];
  let comments: string[] = [];
  for (const line of (script || "").split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    if (t.startsWith("//")) {
      comments.push(t);
      continue;
    }
    const m = STEP_RE.exec(line);
    if (m) {
      const action = unescapeStr(m[2]).replace(PREFIX_RE, "").trim();
      const { test_data, expected_result } = parseCommentData(comments);
      out.push({ step_no: out.length + 1, action, test_data, expected_result });
    }
    comments = [];
  }
  return out.length ? out : fallback;
}
