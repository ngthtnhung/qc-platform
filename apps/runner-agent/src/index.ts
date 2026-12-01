#!/usr/bin/env node
/**
 * QC Runner Agent (Host hoặc Docker).
 *   QC_SERVER_URL=https://qc.noi-bo.local RUNNER_TOKEN=rn_... node dist/index.js
 * Token do QC tạo ở trang "Runner" (chỉ hiện một lần). Không có mật khẩu mặc định, không ghi bí mật ra đĩa.
 */
import os from "node:os";
import path from "node:path";
import { playwrightBrowser, runLoop, type AgentConfig } from "./agent.js";
import { ServerApi } from "./api.js";
import { checkServerUrl } from "./serverUrl.js";

function need(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) {
    console.error(`Thiếu biến môi trường ${name}`);
    process.exit(1);
  }
  return v;
}

const server = need("QC_SERVER_URL");
const urlError = checkServerUrl(server, process.env.RUNNER_ALLOW_HTTP === "1");
if (urlError) {
  console.error(urlError);
  process.exit(1);
}
const skipLogin = process.env.RUNNER_SKIP_LOGIN === "1";
if (skipLogin) console.warn("CẢNH BÁO: RUNNER_SKIP_LOGIN=1 — bỏ qua đăng nhập, chỉ dùng để kiểm thử giao thức trên máy dev.");

const runnerName = (process.env.RUNNER_NAME?.trim() || os.hostname()).slice(0, 80);
const runnerType = process.env.RUNNER_TYPE === "host" ? "host" : process.platform === "win32" || process.platform === "darwin" ? "host" : "docker";

async function resolveToken(): Promise<string> {
  const direct = process.env.RUNNER_TOKEN?.trim();
  if (direct) return direct;
  const secret = process.env.RUNNER_BOOTSTRAP_SECRET?.trim();
  if (!secret) {
    console.error("Thiếu RUNNER_TOKEN hoặc RUNNER_BOOTSTRAP_SECRET");
    process.exit(1);
  }
  // Host Runner tự khởi động cùng Windows, lúc đó Docker/API có thể chưa lên: Host chờ vô hạn, Docker giữ giới hạn cũ
  const maxAttempts = runnerType === "host" ? Infinity : 12;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const booted = await ServerApi.bootstrap(server, secret, runnerName, runnerType);
      console.log(`Đã cấp phát runner "${booted.name}" (${booted.type}) từ máy chủ.`);
      return booted.token;
    } catch (e) {
      console.warn(`Đợi máy chủ API sẵn sàng để đăng ký runner (lần ${attempt}/${maxAttempts}): ${(e as Error).message}`);
      await new Promise((r) => setTimeout(r, Math.min(3000 + attempt * 1000, 15000)));
    }
  }
  console.error("Không thể tự đăng ký runner với máy chủ API.");
  process.exit(1);
}

const token = await resolveToken();

const cfg: AgentConfig = {
  server,
  token,
  pollMs: Number(process.env.RUNNER_POLL_MS ?? 3000),
  headless: process.env.RUNNER_HEADLESS === "1" || process.env.RUNNER_HEADLESS === undefined && process.platform === "linux",
  skipLogin,
  profileDir: process.env.RUNNER_PROFILE_DIR ?? path.join(os.homedir(), ".qc-runner", "profiles"),
};

const concurrency = Math.max(1, Math.min(5, Number(process.env.RUNNER_CONCURRENCY ?? 1) || 1));

const ac = new AbortController();
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => ac.abort());
if (concurrency <= 1) {
  await runLoop(cfg, playwrightBrowser, (m) => console.log(`${new Date().toISOString()} ${m}`), ac.signal);
} else {
  console.log(`${new Date().toISOString()} Khởi chạy ${concurrency} luồng Chromium độc lập song song (${runnerName}).`);
  await Promise.all(
    Array.from({ length: concurrency }, async (_, i) => {
      await new Promise((r) => setTimeout(r, i * 150));
      return runLoop(cfg, playwrightBrowser, (m) => console.log(`${new Date().toISOString()} [slot-${i + 1}] ${m}`), ac.signal);
    }),
  );
}
