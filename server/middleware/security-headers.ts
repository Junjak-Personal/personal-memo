/**
 * 전역 보안 응답 헤더.
 *
 * 모든 정상(200) HTML·API 응답에 클릭재킹·MIME 스니핑·리퍼러 유출·XSS 방어 헤더를 일관되게 붙인다.
 * Nuxt SPA(`ssr: false`) 초기 부팅 스크립트(`window.__NUXT__`, color-mode) 및 Excalidraw/ECharts/Pretendard CDN 과
 * 호환되는 CSP 를 적용한다.
 */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net",
  "font-src 'self' https://cdn.jsdelivr.net data:",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "frame-ancestors 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ')

export default defineEventHandler((event) => {
  const headers: Record<string, string> = {
    'x-frame-options': 'DENY',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'permissions-policy': 'camera=(), microphone=(), geolocation=()',
    'content-security-policy': CONTENT_SECURITY_POLICY,
  }
  if (process.env.NODE_ENV === 'production') {
    headers['strict-transport-security'] = 'max-age=31536000; includeSubDomains'
  }
  setResponseHeaders(event, headers)
  event?.node?.res?.removeHeader?.('x-powered-by')
})
