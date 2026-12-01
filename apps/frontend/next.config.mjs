/** Proxy /api → API nằm ở middleware.ts (đọc API_INTERNAL_URL lúc chạy; `rewrites` bị đóng cứng lúc build). */

const MEDIA_CDN_HOSTS =
  "https://*.hrws.cloud https://*.hstatic.net https://*.haraworks.vn https://*.haravan.com https://*.haravan.vn https://*.cloudfront.net https://*.amazonaws.com https://storage.googleapis.com";

const BASE_SECURITY_HEADERS = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "no-referrer" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
];

const YOUTUBE_HOSTS = "https://www.youtube.com https://www.youtube-nocookie.com https://s.ytimg.com";

const APP_HEADERS = [
  ...BASE_SECURITY_HEADERS,
  { key: "X-Frame-Options", value: "DENY" },
  {
    key: "Content-Security-Policy",
    // 'unsafe-inline' cho script là yêu cầu của Next App Router khi chưa dùng nonce; ghi nhận là nợ kỹ thuật (SECURITY_REVIEW S-06)
    value: `default-src 'self'; script-src 'self' 'unsafe-inline' ${YOUTUBE_HOSTS}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://i.ytimg.com ${MEDIA_CDN_HOSTS}; media-src 'self' blob: ${MEDIA_CDN_HOSTS}; frame-src 'self' https://www.youtube.com https://www.youtube-nocookie.com ${MEDIA_CDN_HOSTS}; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`,
  },
];

const MEDIA_PROXY_HEADERS = [
  ...BASE_SECURITY_HEADERS,
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  {
    key: "Content-Security-Policy",
    value: "default-src 'self'; frame-ancestors 'self'",
  },
];

export default {
  output: "standalone",
  poweredByHeader: false,
  experimental: {
    proxyTimeout: 180000,
  },
  async headers() {
    return [
      { source: "/api/v1/sources/haraworks-media", headers: MEDIA_PROXY_HEADERS },
      { source: "/api/v1/files/:path*", headers: MEDIA_PROXY_HEADERS },
      { source: "/((?!api/v1/sources/haraworks-media|api/v1/files/).*)", headers: APP_HEADERS },
    ];
  },
};
