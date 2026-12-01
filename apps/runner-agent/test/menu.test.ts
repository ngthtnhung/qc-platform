import { describe, expect, it } from "vitest";
import { collapseMenu, type MenuPage } from "../src/menu.js";

function fakePage(closesOn: "outside" | "hamburger" | "never" | "already") {
  let open = closesOn !== "already";
  const clicks: string[] = [];
  const page: MenuPage & { clicks: string[] } = {
    clicks,
    evaluate: (async (fn: () => unknown) => {
      const src = String(fn);
      if (src.includes("innerWidth")) return [1366, 768];
      return open;
    }) as MenuPage["evaluate"],
    mouse: { click: async (x: number, y: number) => { clicks.push(`mouse ${x},${y}`); if (closesOn === "outside") open = false; } },
    locator: () => ({ first: () => ({ click: async () => { clicks.push("hamburger"); if (closesOn === "hamburger") open = false; } }) }),
    waitForTimeout: async () => {},
  };
  return page;
}

describe("collapseMenu", () => {
  it("không làm gì khi menu không che nội dung", async () => {
    const p = fakePage("already");
    expect(await collapseMenu(p, 3, 0)).toBe(true);
    expect(p.clicks).toEqual([]);
  });
  it("đóng bằng cách bấm ra vùng trống", async () => {
    const p = fakePage("outside");
    expect(await collapseMenu(p, 3, 0)).toBe(true);
    expect(p.clicks).toEqual(["mouse 1326,653"]);
  });
  it("không đóng được thì bấm biểu tượng ba gạch", async () => {
    const p = fakePage("hamburger");
    expect(await collapseMenu(p, 3, 0)).toBe(true);
    expect(p.clicks).toEqual(["mouse 1326,653", "hamburger"]);
  });
  it("không thể đóng thì trả về false sau số lần thử", async () => {
    const p = fakePage("never");
    expect(await collapseMenu(p, 2, 0)).toBe(false);
    expect(p.clicks.length).toBe(4);
  });
});
