/**
 * 모든 API 는 로그인이 필요하다 — 읽기도 (설계문서 §11). 이미지 경로(/api/files)도 여기에 걸린다.
 * 화면(HTML)은 SPA 껍데기뿐이라 열려 있어도 내용이 없다.
 * 예외: 외부 공개(/api/ext/, §11.2) — `public: true` 인 메모만 저장소가 내준다.
 *
 * 추가 경계:
 * - 상태 변경 API(`POST`/`PUT`/`PATCH`/`DELETE`)에 정확 출처(Exact-Origin) CSRF 검사 적용
 *   (`SameSite=Lax` 만으로는 형제 서브도메인 `*.jun-devlog.win` 간 요청을 막지 못한다).
 * - 세션 쿠키가 아예 없는 미인증 요청은 `requireUserSession` 을 부르지 않고 바로 401 을 반환해
 *   빈 `Set-Cookie` 헤더가 매번 발급되지 않게 한다.
 * - 서버 측 `session-epoch` 를 검증해 「모든 기기 로그아웃」 이후 이전 쿠키를 즉시 무효화한다.
 */
import type { H3Event } from 'h3'
import { securityLog } from '../utils/client-info'
import { assertNotDemoMode } from '../utils/demo-mode'
import { getSessionEpoch, isSessionEpochValid } from '../utils/session-epoch'

const OPEN = new Set(['/api/auth/login', '/api/health'])
const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

function readHeader(event: H3Event, name: string): string | undefined {
  if (typeof getRequestHeader === 'function') {
    const val = getRequestHeader(event, name)
    if (typeof val === 'string') return val
  }
  const raw = event?.node?.req?.headers?.[name.toLowerCase()]
  if (typeof raw === 'string') return raw
  if (Array.isArray(raw)) return raw[0]
  return undefined
}

function expectedOrigin(event: H3Event): string | null {
  try {
    if (typeof useRuntimeConfig === 'function') {
      const siteUrl = (useRuntimeConfig() as { siteUrl?: unknown })?.siteUrl
      if (typeof siteUrl === 'string' && siteUrl.trim()) {
        return new URL(siteUrl.trim()).origin
      }
    }
  } catch {
    // fallback to request URL origin
  }
  try {
    return getRequestURL(event).origin
  } catch {
    return null
  }
}

function originOf(value: string): string | null {
  if (!value || value === 'null') return null
  try {
    return new URL(value).origin
  } catch {
    return null
  }
}

export function assertSameOriginCsrf(event: H3Event) {
  const method = (event?.method ?? event?.node?.req?.method ?? 'GET').toUpperCase()
  if (!MUTATING.has(method)) return

  const secFetchSite = readHeader(event, 'sec-fetch-site')?.trim().toLowerCase()
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    securityLog(event, 'auth.csrf.blocked', { reason: 'sec_fetch_site', secFetchSite, method })
    throw createError({ statusCode: 403, statusMessage: 'csrf_blocked', message: '허용되지 않은 출처의 요청입니다' })
  }

  const allowed = expectedOrigin(event)
  const origin = readHeader(event, 'origin')?.trim()
  if (origin !== undefined && origin !== '') {
    const parsed = originOf(origin)
    if (!parsed || !allowed || parsed !== allowed) {
      securityLog(event, 'auth.csrf.blocked', { reason: 'origin_mismatch', origin: origin.slice(0, 120), method })
      throw createError({ statusCode: 403, statusMessage: 'csrf_blocked', message: '허용되지 않은 출처의 요청입니다' })
    }
    return
  }

  const referer = readHeader(event, 'referer')?.trim()
  if (referer) {
    const parsed = originOf(referer)
    if (!parsed || !allowed || parsed !== allowed) {
      securityLog(event, 'auth.csrf.blocked', { reason: 'referer_mismatch', method })
      throw createError({ statusCode: 403, statusMessage: 'csrf_blocked', message: '허용되지 않은 출처의 요청입니다' })
    }
  }
}

function sessionCookieName(): string {
  try {
    if (typeof useRuntimeConfig === 'function') {
      const name = (useRuntimeConfig() as { session?: { name?: unknown } })?.session?.name
      if (typeof name === 'string' && name) return name
    }
  } catch {
    // default
  }
  return 'memo-session'
}

export default defineEventHandler(async (event) => {
  const path = getRequestURL(event).pathname
  if (!path.startsWith('/api/')) return
  // WKWebView가 재실행 때 이전 세션 응답을 재사용하면 로그아웃한 화면이 다시 열린다.
  // 인증 상태·개인 메모 응답은 HTTP 캐시에 남기지 않는다 (데스크톱 MVP 실측).
  setResponseHeader(event, 'cache-control', 'no-store')

  // 모든 상태 변경 API 에 정확 출처 CSRF 방어 적용
  assertSameOriginCsrf(event)

  if (path.startsWith('/api/ext/')) {
    assertNotDemoMode('외부 공개')
    return
  }
  if (path.startsWith('/api/oauth/')) {
    assertNotDemoMode('AI 연결(OAuth)')
  }

  // nuxt-auth-utils 의 세션 조회(/api/_auth/session)는 로그인 전에도 «비어 있음»을 답해야 한다.
  // 아이콘(/api/_nuxt_icon)은 공개 아이콘 데이터라 막지 않는다 — 막으면 로그인 화면의 아이콘이 빠진다.
  if (OPEN.has(path) || path.startsWith('/api/_auth/') || path.startsWith('/api/_nuxt_icon/')) return

  // 세션 쿠키가 아예 없으면 requireUserSession 을 호출하지 않고 401 반환 (불필요한 빈 Set-Cookie 방지)
  if (typeof getCookie === 'function') {
    const cookieVal = getCookie(event, sessionCookieName())
    if (!cookieVal) {
      throw createError({ statusCode: 401, message: 'Unauthorized' })
    }
  }

  const session = await requireUserSession(event)
  const currentEpoch = await getSessionEpoch()
  if (!isSessionEpochValid((session as { epoch?: unknown } | undefined)?.epoch, currentEpoch)) {
    if (typeof deleteCookie === 'function') {
      deleteCookie(event, sessionCookieName(), { path: '/' })
    }
    throw createError({ statusCode: 401, message: 'Unauthorized' })
  }
})
