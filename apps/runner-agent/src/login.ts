/**
 * Đăng nhập tự động cho tài khoản test (port từ apps/launcher/playwright-login.js).
 * - Mật khẩu do server cấp MỘT lần cho lần chạy này, chỉ giữ trong bộ nhớ, không ghi đĩa.
 * - Gặp CAPTCHA/OTP: dừng, KHÔNG vượt qua (runner báo lỗi để người dùng xử lý).
 * - Form đăng nhập nhiều bước (mã công ty → tài khoản → mật khẩu) được thích ứng theo từng bước.
 * CHƯA kiểm chứng với Staging thật (cần tài khoản test của bạn); logic giữ nguyên bản Node đang dùng.
 */
import type { Locator, Page } from "playwright-core";

export type LoginStatus = "LOGGED_IN" | "NEEDS_PASSWORD" | "NEEDS_USER" | "NEEDS_USER_CAPTCHA" | "NEEDS_USER_ORG";

const visible = (page: Page, sel: string): Locator => page.locator(sel).filter({ visible: true }).first();
const exists = async (loc: Locator) => (await loc.count()) > 0;
const isIdHost = (u: string) => /(^|\/\/)id\./.test(u);

export async function runLogin(
  page: Page,
  p: { loginUrl: string; orgCode?: string; username: string; password: string | null; onStatus?: (s: string) => void },
): Promise<LoginStatus> {
  p.onStatus?.(`Đang mở trang đăng nhập: ${p.loginUrl}`);
  await page.goto(p.loginUrl, { waitUntil: "domcontentloaded", timeout: 30_000 });
  await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});

  const isLoginPage = async () =>
    (await exists(visible(page, "input[type=password], #orgcode, input[name=OrgCode], input[placeholder*='mật khẩu' i], input[placeholder*='công ty' i]"))) || isIdHost(page.url());

  const readUiError = async () => {
    const errLoc = visible(page, ".ant-message-error, .ant-form-item-explain-error, [role='alert'], .error, .error-message, .text-danger, .text-red-500");
    if (await exists(errLoc)) {
      const txt = (await errLoc.innerText().catch(() => "")).trim().replace(/\s+/g, " ");
      if (txt) return txt.slice(0, 200);
    }
    return "";
  };

  for (let step = 0; step < 5; step++) {
    if (!(await isLoginPage())) {
      p.onStatus?.(`Đăng nhập thành công (${page.url()})`);
      return "LOGGED_IN";
    }
    if (await exists(visible(page, 'iframe[src*="captcha" i], iframe[src*="recaptcha" i], .g-recaptcha, [class*="captcha" i]'))) {
      return "NEEDS_USER_CAPTCHA";
    }
    const next = async () => {
      const btn = visible(
        page,
        "button[type=submit], input[type=submit], button:has-text('Đăng nhập'), button:has-text('Tiếp tục'), button:has-text('Next'), button:has-text('Login'), button:has-text('Sign in')",
      );
      await Promise.all([
        page.waitForLoadState("domcontentloaded", { timeout: 15_000 }).catch(() => {}),
        btn.click(),
      ]);
      await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => {});
      const errMsg = await readUiError();
      if (errMsg) p.onStatus?.(`Thông báo từ trang đăng nhập: ${errMsg}`);
    };

    const org = visible(page, "#orgcode, input[name=OrgCode], input[placeholder*='công ty' i], input[placeholder*='org' i]");
    if (await exists(org)) {
      if (!p.orgCode) return "NEEDS_USER_ORG";
      p.onStatus?.(`Điền mã công ty (${p.orgCode}) tại ${page.url()}`);
      await org.fill(p.orgCode);
      await next();
      continue;
    }
    const pw = visible(page, "input[type=password], input[placeholder*='mật khẩu' i]");
    const user = visible(
      page,
      "input[type=text], input[type=email], input[type=tel], input[placeholder*='tên đăng nhập' i], input[placeholder*='tài khoản' i], input[placeholder*='email' i], input:not([type])",
    );
    const hasPw = await exists(pw);
    if ((await exists(user)) && !(await user.inputValue().catch(() => ""))) {
      p.onStatus?.(`Điền tên đăng nhập (${p.username})`);
      await user.fill(p.username);
    }
    if (hasPw) {
      if (!p.password) return "NEEDS_PASSWORD";
      p.onStatus?.("Điền mật khẩu và gửi biểu mẫu đăng nhập");
      await pw.fill(p.password);
      await next();
      continue;
    }
    if (await exists(user)) {
      p.onStatus?.("Nhấn Tiếp tục sau bước nhập tài khoản");
      await next();
      continue;
    }
    break;
  }
  await page.waitForURL((u) => !isIdHost(u.toString()), { timeout: 15_000 }).catch(() => {});
  const ok = !(await isLoginPage());
  p.onStatus?.(ok ? `Hoàn tất đăng nhập (${page.url()})` : `Vẫn đang ở trang đăng nhập (${page.url()})`);
  return ok ? "LOGGED_IN" : "NEEDS_USER";
}
