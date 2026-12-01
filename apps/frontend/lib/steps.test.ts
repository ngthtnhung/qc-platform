import { describe, expect, it } from "vitest";
import { parseStepsFromScript } from "./steps";

describe("parseStepsFromScript", () => {
  it("strips Bước prefixes and numbers sequentially", () => {
    const s = `await step('Bước 1: Mở trang', async () => {});\nawait step("Bước 2-3: Nhập tên", async () => {});`;
    const r = parseStepsFromScript(s);
    expect(r.map((x) => x.action)).toEqual(["Mở trang", "Nhập tên"]);
    expect(r.map((x) => x.step_no)).toEqual([1, 2]);
  });
  it("unescapes quotes", () => {
    const r = parseStepsFromScript(`await step('Bước 1: Nhấn nút \\'Lưu\\'', async () => {});`);
    expect(r[0].action).toBe("Nhấn nút 'Lưu'");
  });
  it("reads data and expected from comments above", () => {
    const s = `// Dữ liệu: abc | Kỳ vọng: thành công\nawait step('Nhập độ ưu tiên', async () => {});\n// Dữ liệu: x\nawait step('Bước 2: B', async () => {});`;
    const r = parseStepsFromScript(s);
    expect(r[0]).toMatchObject({ action: "Nhập độ ưu tiên", test_data: "abc", expected_result: "thành công" });
    expect(r[1]).toMatchObject({ test_data: "x", expected_result: "" });
  });
  it("resets comments after a code line", () => {
    const s = `// Dữ liệu: abc\nconst a = 1;\nawait step('A', async () => {});`;
    expect(parseStepsFromScript(s)[0].test_data).toBe("");
  });
  it("falls back when no steps", () => {
    const fb = [{ step_no: 1, action: "X" }];
    expect(parseStepsFromScript("const a = 1;", fb)).toBe(fb);
    expect(parseStepsFromScript("", [])).toEqual([]);
  });
});
