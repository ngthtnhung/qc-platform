import { NextResponse, type NextRequest } from "next/server";
import { apiTarget } from "@/lib/apiTarget";

export const dynamic = "force-dynamic";
export const maxDuration = 180;

async function proxyAi(req: NextRequest): Promise<Response> {
  const target = apiTarget(process.env.API_INTERNAL_URL, req.nextUrl.pathname, req.nextUrl.search);
  const headers = new Headers();
  for (const name of ["cookie", "x-csrf-token", "content-type", "accept", "x-correlation-id"]) {
    const val = req.headers.get(name);
    if (val) headers.set(name, val);
  }

  const method = req.method.toUpperCase();
  const body = method === "GET" || method === "HEAD" ? undefined : await req.arrayBuffer();

  try {
    const upstream = await fetch(target.toString(), {
      method,
      headers,
      body,
      cache: "no-store",
      signal: AbortSignal.timeout(180_000),
    });

    const resHeaders = new Headers();
    const ct = upstream.headers.get("content-type");
    if (ct) resHeaders.set("content-type", ct);
    const cid = upstream.headers.get("x-correlation-id");
    if (cid) resHeaders.set("x-correlation-id", cid);
    const buf = await upstream.arrayBuffer();
    return new NextResponse(buf, { status: upstream.status, headers: resHeaders });
  } catch (err) {
    const isTimeout = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    return NextResponse.json(
      {
        error: {
          code: isTimeout ? "AI_TIMEOUT" : "UPSTREAM_UNREACHABLE",
          message: isTimeout
            ? "AI xử lý quá lâu quá 180 giây, vui lòng thu gọn mô tả hoặc thử lại."
            : "Không kết nối được tới máy chủ API để xử lý AI.",
        },
      },
      { status: isTimeout ? 504 : 502 },
    );
  }
}

export const GET = proxyAi;
export const POST = proxyAi;
export const PUT = proxyAi;
export const PATCH = proxyAi;
export const DELETE = proxyAi;
