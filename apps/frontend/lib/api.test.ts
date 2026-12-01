import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACTIVE_ERRORS_STORAGE_KEY, api, ApiError, emitApiError, readStoredApiErrors } from "./api";

function makeStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => store.clear(),
  };
}

function res(status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("api client", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("document", { cookie: "csrf_token=abc123; other=1" });
    const localStorage = makeStorage();
    vi.stubGlobal("window", {
      localStorage,
      dispatchEvent: vi.fn(),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("gửi CSRF header cho thao tác ghi, không gửi cho GET", async () => {
    fetchMock.mockImplementation(async () => res(200, { ok: 1 }));
    await api("/x", { method: "POST", body: { a: 1 } });
    await api("/y");
    expect(fetchMock.mock.calls[0][1].headers["X-CSRF-Token"]).toBe("abc123");
    expect(fetchMock.mock.calls[1][1].headers["X-CSRF-Token"]).toBeUndefined();
  });

  it("401 ⇒ refresh một lần rồi thử lại", async () => {
    fetchMock
      .mockResolvedValueOnce(res(401, { error: { code: "INVALID_TOKEN", message: "hết hạn" } }))
      .mockResolvedValueOnce(res(200, {}))
      .mockResolvedValueOnce(res(200, { ok: true }));
    await expect(api("/me")).resolves.toEqual({ ok: true });
    expect(fetchMock.mock.calls[1][0]).toBe("/api/v1/auth/refresh");
  });

  it("refresh thất bại ⇒ ném ApiError 401, không lặp vô hạn", async () => {
    fetchMock
      .mockResolvedValueOnce(res(401, { error: { code: "INVALID_TOKEN", message: "hết hạn" } }))
      .mockResolvedValueOnce(res(401, {}));
    await expect(api("/me")).rejects.toMatchObject({ status: 401 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("không refresh khi chính lời gọi login bị 401", async () => {
    fetchMock.mockImplementation(async () => res(401, { error: { code: "INVALID_CREDENTIALS", message: "sai" } }));
    const err = (await api("/auth/login", { method: "POST", body: {} }).catch((e: unknown) => e)) as ApiError;
    expect(err).toBeInstanceOf(ApiError);
    expect(err.code).toBe("INVALID_CREDENTIALS");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("không gọi /auth/refresh khi 401 là HARAWORKS_AUTH hoặc AI_AUTH", async () => {
    fetchMock.mockResolvedValueOnce(res(401, { error: { code: "HARAWORKS_AUTH", message: "Cookie hết hạn" } }));
    const err = (await api("/bugs/sync").catch((e: unknown) => e)) as ApiError;
    expect(err).toBeInstanceOf(ApiError);
    expect(err.code).toBe("HARAWORKS_AUTH");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("emitApiError bỏ qua NETWORK_ERROR và 500 từ /jobs/ và /automation/executions/", () => {
    emitApiError({ status: 0, code: "NETWORK_ERROR", message: "Mất kết nối", path: "/jobs/af21f3e3-8693-4528-808c-4b891b864782", method: "GET" });
    emitApiError({ status: 500, code: "HTTP_500", message: "Lỗi máy chủ", path: "/automation/executions/1234", method: "GET" });
    expect(readStoredApiErrors()).toEqual({});
  });

  it("readStoredApiErrors tự động dọn entry data:/jobs/<uuid> cũ đang lưu trong localStorage", () => {
    window.localStorage.setItem(
      ACTIVE_ERRORS_STORAGE_KEY,
      JSON.stringify({
        "data:/jobs/af21f3e3-8693-4528-808c-4b891b864782": {
          key: "data:/jobs/af21f3e3-8693-4528-808c-4b891b864782",
          category: "data_load",
          status: 0,
          code: "NETWORK_ERROR",
          message: "Không kết nối được máy chủ API.",
          path: "/jobs/af21f3e3-8693-4528-808c-4b891b864782",
          at: new Date().toISOString(),
        },
        "integ:haraworks": {
          key: "integ:haraworks",
          category: "token_or_key",
          status: 401,
          code: "HARAWORKS_AUTH",
          message: "Cookie hết hạn",
          path: "/bugs/sync",
          at: new Date().toISOString(),
        },
      }),
    );
    const cleaned = readStoredApiErrors();
    expect(Object.keys(cleaned)).toEqual(["integ:haraworks"]);
  });

  it("GET thành công tự động xóa toàn bộ NETWORK_ERROR còn lưu", async () => {
    window.localStorage.setItem(
      ACTIVE_ERRORS_STORAGE_KEY,
      JSON.stringify({
        "data:/bugs": {
          key: "data:/bugs",
          category: "data_load",
          status: 0,
          code: "NETWORK_ERROR",
          message: "Không kết nối được máy chủ API.",
          path: "/bugs",
          at: new Date().toISOString(),
        },
      }),
    );
    fetchMock.mockResolvedValueOnce(res(200, { ok: true }));
    await api("/sources/pet-pulse");
    expect(readStoredApiErrors()).toEqual({});
  });
});
