/**
 * Thu gọn thanh menu trái của Haraworks (hrv-menu) sau khi bấm vào menu: ở màn hình hẹp thanh menu nổi đè lên nội dung
 * và che mất tab/nút của trang (ví dụ tab "Theo điều kiện"). Script gọi `await ctx.collapseMenu()` sau khi bấm menu.
 * Không làm gì nếu menu không che nội dung. Trả về true nếu cuối cùng menu đã thu gọn (hoặc vốn không che).
 */
export type MenuPage = {
  evaluate<T>(fn: () => T): Promise<T>;
  mouse: { click(x: number, y: number): Promise<void> };
  locator(selector: string): { first(): { click(o?: object): Promise<void> } };
  waitForTimeout(ms: number): Promise<void>;
};

const menuOpen = (page: MenuPage) =>
  page
    .evaluate(() => {
      const el = document.querySelector(".hrv-menu-container");
      if (!el) return false;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 60 && r.right > 60 && cs.visibility !== "hidden" && cs.display !== "none";
    })
    .catch(() => false);

export async function collapseMenu(page: MenuPage, tries = 3, pauseMs = 700): Promise<boolean> {
  for (let i = 0; i < tries; i++) {
    if (!(await menuOpen(page))) return true;
    // 1) bấm vùng trống bên phải, phía dưới nội dung (menu nổi thường đóng khi bấm ra ngoài)
    const [w, h] = await page.evaluate(() => [window.innerWidth, window.innerHeight]).catch(() => [1366, 768]);
    await page.mouse.click(Math.max(w - 40, 10), Math.round(h * 0.85)).catch(() => {});
    await page.waitForTimeout(pauseMs);
    if (!(await menuOpen(page))) return true;
    // 2) bấm biểu tượng ba gạch ở thanh tiêu đề để thu gọn
    await page.locator(".osc-header-icon-hamburger").first().click({ timeout: 3000 }).catch(() => {});
    await page.waitForTimeout(pauseMs);
  }
  return !(await menuOpen(page));
}
