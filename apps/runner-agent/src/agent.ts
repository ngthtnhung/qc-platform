import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ServerApi, ApiError, type Job } from "./api.js";
import { runScript, ShaMismatchError, type RunResult, type StepResult } from "./kit.js";
import { runLogin } from "./login.js";

export class BrowserStepError extends Error {
  constructor(
    message: string,
    public shot?: Uint8Array | null,
    public url?: string,
    public html?: string,
    public video?: Uint8Array | null,
  ) {
    super(message);
  }
}

export type AgentConfig = {
  server: string;
  token: string;
  pollMs: number;
  headless: boolean;
  /** CHỈ để kiểm thử giao thức trên máy dev: bỏ đăng nhập và không lấy mật khẩu. Cần đặt tường minh. */
  skipLogin: boolean;
  profileDir: string;
};

export type Diagnostics = { url: string; title: string; html: string; errors: string[] };
export type BrowserSession = {
  page: unknown;
  screenshot: () => Promise<Uint8Array | null>;
  /** Chẩn đoán khi script lỗi: trang đang ở đâu, lỗi JS của trang, DOM lúc đó (để biết trang trắng/sập hay selector sai). */
  diagnostics?: () => Promise<Diagnostics>;
  finalizeVideo?: () => Promise<Uint8Array | null>;
  close: () => Promise<void>;
};
export type BrowserFactory = (
  job: Job,
  cfg: AgentConfig,
  password: string | null,
  onLog?: (msg: string) => void,
  onFrame?: (jpeg: Uint8Array, url: string) => void,
) => Promise<BrowserSession>;

const safe = (s: string) => s.replace(/[^\w.-]/g, "_");

type PageLike = {
  goto(url: string, o?: { waitUntil?: "domcontentloaded"; timeout?: number }): Promise<unknown>;
  waitForLoadState(state: "networkidle", o?: { timeout?: number }): Promise<unknown>;
  waitForTimeout(ms: number): Promise<unknown>;
  evaluate<T>(fn: () => T): Promise<T>;
};

/** Mở trang đích và đợi tải xong hẳn. Trang Staging đôi khi trắng/sập ngay sau đăng nhập (JS lỗi + 403 do phiên chưa sẵn sàng):
 *  nếu nội dung trống thì tải lại tối đa `tries` lần trước khi giao cho script. Trả về true nếu trang có nội dung. */
export async function openStartUrl(page: PageLike, url: string, onLog?: (m: string) => void, tries = 3, settleMs = 1500): Promise<boolean> {
  for (let attempt = 1; attempt <= tries; attempt++) {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => {});
    await page.waitForTimeout(settleMs);
    const healthy = await page.evaluate(() => (document.body?.innerText ?? "").trim().length > 80).catch(() => false);
    if (healthy) return true;
    onLog?.(`[điều hướng] Trang đích đang trắng hoặc lỗi (lần ${attempt}/${tries}), đợi rồi tải lại`);
    await page.waitForTimeout(settleMs * attempt);
  }
  return false;
}

/** Mở cửa sổ Chromium mới, stream khung hình trực tiếp, quay video toàn bộ phiên và đăng nhập. Mật khẩu không ghi đĩa. */
export const playwrightBrowser: BrowserFactory = async (job, cfg, password, onLog, onFrame) => {
  const { chromium } = await import("playwright-core");
  const videoDir = path.join(os.tmpdir(), "qc-runner-video", safe(job.execution_id));
  fs.mkdirSync(videoDir, { recursive: true });
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  let last: unknown;
  // Headless (Docker/Linux): ưu tiên Chromium đi kèm Playwright; có giao diện: Chrome/Edge thật của người dùng, rồi mới tới Chromium đi kèm
  const channels: (string | undefined)[] = cfg.headless ? [undefined, "chrome", "msedge"] : ["chrome", "msedge", undefined];
  const launchArgs = cfg.headless || process.platform === "linux"
    ? ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"]
    : ["--new-window", "--start-maximized"];
  onLog?.(`[trình duyệt] Khởi chạy ${cfg.headless ? "Chromium" : "cửa sổ Chrome mới"} cho tài khoản ${job.account.username}`);
  for (const channel of channels) {
    try {
      browser = await chromium.launch({
        channel,
        headless: cfg.headless,
        args: launchArgs,
      });
      break;
    } catch (e) {
      last = e;
    }
  }
  if (!browser) throw new Error(`Không mở được trình duyệt (Chrome/Edge/Chromium): ${String((last as Error)?.message).split("\n")[0]}`);
  const ctx = await browser.newContext({
    viewport: cfg.headless ? { width: 1366, height: 800 } : null,
    recordVideo: { dir: videoDir, size: { width: 1280, height: 720 } },
  });
  const page = await ctx.newPage();
  if (!cfg.headless) {
    await page.bringToFront().catch(() => {});
  }
  page.setDefaultTimeout(20_000);
  const videoHandle = page.video();
  let closed = false;

  // Phát trực tiếp màn hình Chromium qua CDP Screencast (~4-5 FPS) + fallback định kỳ cho trang tĩnh
  let lastFrameAt = 0;
  let fallbackCapturing = false;
  let fallbackTimer: NodeJS.Timeout | undefined;
  const cdp = onFrame ? await ctx.newCDPSession(page).catch(() => null) : null;
  if (cdp && onFrame) {
    cdp.on("Page.screencastFrame", (ev: { data: string; sessionId: number }) => {
      void cdp.send("Page.screencastFrameAck", { sessionId: ev.sessionId }).catch(() => {});
      if (closed) return;
      const now = Date.now();
      if (now - lastFrameAt < 180) return;
      lastFrameAt = now;
      try {
        const bytes = new Uint8Array(Buffer.from(ev.data, "base64"));
        onFrame(bytes, page.url());
      } catch { /* ignore */ }
    });
    await cdp
      .send("Page.startScreencast", {
        format: "jpeg",
        quality: 68,
        maxWidth: 1280,
        maxHeight: 760,
        everyNthFrame: 1,
      })
      .catch(() => {});
  }
  if (onFrame) {
    fallbackTimer = setInterval(() => {
      if (closed || fallbackCapturing) return;
      if (Date.now() - lastFrameAt < 1200) return;
      fallbackCapturing = true;
      void page
        .screenshot({ type: "jpeg", quality: 65 })
        .then((buf) => {
          if (!closed && buf) {
            lastFrameAt = Date.now();
            onFrame(new Uint8Array(buf), page.url());
          }
        })
        .catch(() => {})
        .finally(() => {
          fallbackCapturing = false;
        });
    }, 650);
  }

  const stopStream = async () => {
    if (fallbackTimer) {
      clearInterval(fallbackTimer);
      fallbackTimer = undefined;
    }
    if (cdp) {
      await cdp.send("Page.stopScreencast").catch(() => {});
      await cdp.detach().catch(() => {});
    }
  };

  const collectVideoAndClose = async (): Promise<Uint8Array | null> => {
    if (closed) return null;
    closed = true;
    try {
      await stopStream();
      await ctx.close().catch(() => {});
      const vPath = videoHandle ? await videoHandle.path().catch(() => "") : "";
      if (vPath && fs.existsSync(vPath)) {
        return new Uint8Array(fs.readFileSync(vPath));
      }
      return null;
    } catch {
      return null;
    } finally {
      await browser?.close().catch(() => {});
      fs.rmSync(videoDir, { recursive: true, force: true });
    }
  };

  const closeOnly = async () => {
    if (closed) return;
    closed = true;
    await stopStream();
    await ctx.close().catch(() => {});
    await browser?.close().catch(() => {});
    fs.rmSync(videoDir, { recursive: true, force: true });
  };

  const pageErrors: string[] = [];
  const keep = (m: string) => { if (pageErrors.length < 30) pageErrors.push(m.replace(/\s+/g, " ").slice(0, 300)); };
  page.on("pageerror", (e) => { keep(`[pageerror] ${e.message}`); onLog?.(`[pageerror] ${e.message}`); });
  page.on("console", (m) => { if (m.type() === "error") keep(`[console.error] ${m.text()}`); });
  page.on("crash", () => { keep("[crash] tab của trình duyệt bị sập"); onLog?.("[crash] tab của trình duyệt bị sập"); });
  let lastNav = "";
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) {
      const u = frame.url();
      if (u.startsWith("http") && u !== lastNav) {
        lastNav = u;
        onLog?.(`[điều hướng] ${u}`);
      }
    }
  });
  if (!cfg.skipLogin) {
    try {
      const status = await runLogin(page, {
        loginUrl: job.environment.login_url,
        orgCode: job.account.expected_org,
        username: job.account.username,
        password,
        onStatus: (s) => onLog?.(`[đăng nhập] ${s}`),
      });
      if (status !== "LOGGED_IN") {
        const shot = await page.screenshot({ type: "png" }).catch(() => null);
        const html = (await page.content().catch(() => "")).slice(0, 300_000);
        const u = page.url();
        const vid = await collectVideoAndClose();
        throw new BrowserStepError(`Đăng nhập chưa hoàn tất (${status}); cần người dùng xử lý rồi chạy lại`, shot, u, html, vid);
      }
      if (/^https?:\/\//.test(job.task.start_url)) {
        onLog?.(`[điều hướng] Mở trang đích ${job.task.start_url}`);
        await openStartUrl(page, job.task.start_url, onLog);
      }
    } catch (e) {
      if (e instanceof BrowserStepError) throw e;
      const shot = await page.screenshot({ type: "png" }).catch(() => null);
      const html = (await page.content().catch(() => "")).slice(0, 300_000);
      const u = page.url();
      const vid = await collectVideoAndClose();
      throw new BrowserStepError(`Lỗi khi mở trình duyệt/đăng nhập: ${(e as Error).message}`, shot, u, html, vid);
    }
  }
  return {
    page,
    screenshot: async () => page.screenshot({ type: "png" }).catch(() => null),
    diagnostics: async () => ({
      url: page.url(),
      title: await page.title().catch(() => ""),
      html: (await page.content().catch(() => "")).slice(0, 1_500_000),
      errors: [...pageErrors],
    }),
    finalizeVideo: collectVideoAndClose,
    close: closeOnly,
  };
};

export type Logger = (msg: string) => void;

const safeName = (s: string) => s.replace(/[^\w.\- ]/g, "_").replace(/^\.+/, "").slice(0, 80) || "tep";

/** Tải file đính kèm của lần chạy về thư mục tạm riêng; trả về key → đường dẫn và hàm dọn dẹp (xóa ngay sau khi chạy). */
export async function fetchExecutionFiles(api: ServerApi, executionId: string, baseDir = os.tmpdir()): Promise<{ files: Record<string, string[]>; cleanup: () => void }> {
  const dir = path.join(baseDir, "qc-runner", safeName(executionId));
  const cleanup = () => fs.rmSync(dir, { recursive: true, force: true });
  const files: Record<string, string[]> = {};
  try {
    for (const f of await api.files(executionId)) {
      fs.mkdirSync(dir, { recursive: true });
      const dest = path.join(dir, `${f.file_id}_${safeName(f.name)}`);
      fs.writeFileSync(dest, await api.downloadFile(executionId, f.file_id));
      (files[f.key] ??= []).push(dest);
    }
  } catch (e) {
    cleanup();
    throw e;
  }
  return { files, cleanup };
}

/** Xử lý MỘT việc: lấy mật khẩu (một lần) → mở trình duyệt → kiểm tra sha → chạy → báo kết quả (+ ảnh khi lỗi). */
export async function handleJob(api: ServerApi, job: Job, cfg: AgentConfig, browser: BrowserFactory, log: Logger): Promise<RunResult | null> {
  let session: BrowserSession | null = null;
  let keepOpen = false;
  const startedAt = Date.now();
  const allLogs: string[] = [];
  let pendingLogs: string[] = [];
  let latestSteps: StepResult[] = [];
  let flushTimer: NodeJS.Timeout | undefined;
  let flushing = Promise.resolve();

  const flushProgress = async () => {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = undefined;
    }
    if (!pendingLogs.length && !latestSteps.length) return;
    const chunk = pendingLogs;
    pendingLogs = [];
    const stepsSnap = latestSteps.map((s) => ({ ...s }));
    flushing = flushing
      .then(() => api.progress(job.execution_id, { steps: stepsSnap, log_lines: chunk }))
      .catch(() => {});
    await flushing;
  };

  const pushLog = (msg: string) => {
    const line = `${new Date().toLocaleTimeString("vi-VN", { hour12: false })} ${msg}`;
    allLogs.push(line);
    pendingLogs.push(line);
    if (!flushTimer) {
      flushTimer = setTimeout(() => {
        void flushProgress();
      }, 500);
    }
  };

  try {
    await api.start(job.execution_id);
    pushLog(`[khởi tạo] Bắt đầu chạy "${job.task.name}" trên ${job.environment.code} (${job.account.username})`);
    await flushProgress();
    const password = cfg.skipLogin ? null : (await api.credentials(job.execution_id)).password;
    let frameInFlight = false;
    const onFrame = (jpeg: Uint8Array, url: string) => {
      if (frameInFlight) return;
      frameInFlight = true;
      void api
        .liveFrame(job.execution_id, jpeg, url)
        .catch(() => {})
        .finally(() => {
          frameInFlight = false;
        });
    };
    session = await browser(job, cfg, password, (m) => pushLog(m), onFrame);
    await flushProgress();
    const meta = job.param_meta?.length
      ? job.param_meta
      : Object.keys(job.params).map((key) => ({ key, value: job.params[key] }));
    const attached = await fetchExecutionFiles(api, job.execution_id);
    let result: RunResult;
    try {
      result = await runScript({
        script: job.script, expectedSha256: job.sha256, page: session.page, username: job.account.username,
        startUrl: job.task.start_url, params: job.params, paramMeta: meta, files: attached.files,
        testPrefix: job.test_prefix,
        onProgress: (snap) => {
          latestSteps = snap.steps;
          if (snap.newLogs.length) {
            for (const l of snap.newLogs) pushLog(l);
          } else if (!flushTimer) {
            flushTimer = setTimeout(() => {
              void flushProgress();
            }, 350);
          }
        },
      });
    } finally {
      attached.cleanup(); // file đính kèm bị xóa ngay sau khi chạy
    }
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = undefined;
    }
    await flushing.catch(() => {});
    // Merge timeline logs and final script logs without losing earlier browser/login milestones
    const mergedLogs = [...allLogs];
    for (const l of result.log) {
      if (!allLogs.some((x) => x.endsWith(l))) mergedLogs.push(l);
    }
    result.log = mergedLogs;
    const diag = result.status === "FAILED" ? await session.diagnostics?.().catch(() => undefined) : undefined;
    if (diag) {
      result.log.push(`[chẩn đoán] URL khi lỗi: ${diag.url}`, `[chẩn đoán] Tiêu đề: ${diag.title || "(trống)"}`, `[chẩn đoán] Kích thước DOM: ${diag.html.length} ký tự`);
      result.log.push(...diag.errors.map((e) => `[chẩn đoán] ${e}`));
    }
    if (result.status === "FAILED") {
      const shot = await session.screenshot();
      if (shot) await api.artifact(job.execution_id, "screenshot", "failure.png", shot, "image/png").catch((e) => log(`Không tải được ảnh: ${(e as Error).message}`));
      if (diag?.html) await api.artifact(job.execution_id, "log", "failure-dom.txt", new TextEncoder().encode(diag.html), "text/plain").catch((e) => log(`Không tải được DOM: ${(e as Error).message}`));
    } else if (job.keep_browser_open || job.task.name.includes("Đăng nhập") || session.finalizeVideo) {
      const shot = await session.screenshot();
      if (shot) await api.artifact(job.execution_id, "screenshot", "result.png", shot, "image/png").catch((e) => log(`Không tải được ảnh xem trước: ${(e as Error).message}`));
    }
    // Chạy có giao diện (máy người dùng): luôn giữ nguyên cửa sổ Chrome sau khi chạy xong, kể cả khi lỗi, để xem lại màn hình cuối
    if (!cfg.headless) {
      keepOpen = true;
      log(`Giữ cửa sổ Chrome đang mở cho việc ${job.execution_id}`);
    } else if (session.finalizeVideo) {
      if (!cfg.headless) await new Promise((r) => setTimeout(r, 600));
      const vid = await session.finalizeVideo();
      if (vid && vid.length > 0) {
        await api.artifact(job.execution_id, "video", "run-recording.webm", vid, "video/webm").catch((e) => log(`Không tải được video: ${(e as Error).message}`));
      }
    }
    await api.report(job.execution_id, result);
    return result;
  } catch (e) {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = undefined;
    }
    const msg = e instanceof ShaMismatchError ? e.message : (e as Error).message;
    log(`Việc ${job.execution_id} lỗi: ${msg}`);
    allLogs.push(`[lỗi] ${msg}`);
    if (e instanceof BrowserStepError) {
      if (e.shot) await api.artifact(job.execution_id, "screenshot", "login-error.png", e.shot, "image/png").catch(() => {});
      if (e.html) await api.artifact(job.execution_id, "log", "login-error-dom.txt", new TextEncoder().encode(e.html), "text/plain").catch(() => {});
      if (e.video && e.video.length > 0) await api.artifact(job.execution_id, "video", "login-error.webm", e.video, "video/webm").catch(() => {});
    }
    // sha lệch thì không có sha hợp lệ để báo: để lease hết hạn (server xếp lại hoặc đánh FAILED), không báo kết quả giả
    if (!(e instanceof ShaMismatchError) && !(e instanceof ApiError && e.status === 409)) {
      await api.report(job.execution_id, { status: "FAILED", sha256: job.sha256, steps: latestSteps, log: allLogs, error: msg.slice(0, 400), duration_ms: Date.now() - startedAt }).catch(() => {});
    }
    return null;
  } finally {
    if (!keepOpen) await session?.close();
  }
}

export async function runLoop(cfg: AgentConfig, browser: BrowserFactory, log: Logger, signal?: AbortSignal): Promise<void> {
  const api = new ServerApi(cfg.server, cfg.token);
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  log(`Runner sẵn sàng → ${cfg.server} (${os.hostname()})`);
  while (!signal?.aborted) {
    try {
      const job = await api.claim();
      if (job) {
        log(`Nhận việc ${job.execution_id}: ${job.task.name}`);
        await handleJob(api, job, cfg, browser, log);
        await api.heartbeat("ONLINE").catch(() => {});
        continue; // còn việc thì nhận tiếp ngay
      }
      await api.heartbeat("ONLINE");
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        log("Token runner không hợp lệ hoặc đã bị thu hồi. Dừng.");
        return;
      }
      log(`Lỗi kết nối: ${(e as Error).message}`);
    }
    await sleep(cfg.pollMs);
  }
}
