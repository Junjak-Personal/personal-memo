/**
 * 로그인 잠금 — IP별 지수 백오프 + 높은 전역 서킷 브레이커.
 *
 * - IP별(`CF-Connecting-IP`): 5회 실패 → 2분, 10회 → 10분, 15회+ → 30분 잠금.
 *   외부 공격자 1명이 틀린 비밀번호를 보내도 본인(다른 IP)의 로그인을 잠그지 못한다.
 * - 전역 서킷 브레이커: 15분 내 모든 IP 합산 50회 실패 시 5분 전역 냉각(분산 무차별 대입 방어).
 */
const IP_STEP = 5
const IP_BACKOFF_MS = [2 * 60 * 1000, 10 * 60 * 1000, 30 * 60 * 1000] as const
const IP_WINDOW_MS = 60 * 60 * 1000
const MAX_TRACKED_IPS = 2000

const GLOBAL_LIMIT = 50
const GLOBAL_WINDOW_MS = 15 * 60 * 1000
const GLOBAL_LOCK_MS = 5 * 60 * 1000

interface IpState {
  failures: number
  lockedUntil: number
  lastFailAt: number
}

const byIp = new Map<string, IpState>()
let globalFailures = 0
let globalWindowStart = 0
let globalLockedUntil = 0

function lockError(leftMs: number, scope: 'ip' | 'global') {
  const retryAfterSec = Math.max(1, Math.ceil(leftMs / 1000))
  const minutes = Math.max(1, Math.ceil(leftMs / 60_000))
  return createError({
    statusCode: 429,
    statusMessage: 'locked',
    message: `로그인 시도가 너무 많습니다. ${minutes}분 뒤에 다시 시도하세요`,
    data: {
      code: 'locked',
      scope,
      retryAfterSec,
      message: `로그인 시도가 너무 많습니다. ${minutes}분 뒤에 다시 시도하세요`,
    },
  })
}

function sweepStaleIps(now: number) {
  if (byIp.size < MAX_TRACKED_IPS) return
  for (const [key, state] of byIp) {
    if (state.lockedUntil <= now && now - state.lastFailAt > IP_WINDOW_MS) {
      byIp.delete(key)
    }
  }
  while (byIp.size >= MAX_TRACKED_IPS) {
    const oldest = byIp.keys().next().value
    if (oldest === undefined) break
    byIp.delete(oldest)
  }
}

export function assertLoginAllowed(ip = 'global', now = Date.now()) {
  const globalLeft = globalLockedUntil - now
  if (globalLeft > 0) throw lockError(globalLeft, 'global')

  const state = byIp.get(ip)
  if (!state) return
  const left = state.lockedUntil - now
  if (left > 0) throw lockError(left, 'ip')
}

export function recordLoginFailure(ip = 'global', now = Date.now()) {
  // 전역 서킷 브레이커 갱신
  if (now - globalWindowStart > GLOBAL_WINDOW_MS) {
    globalWindowStart = now
    globalFailures = 0
  }
  globalFailures++
  let globalLocked = false
  if (globalFailures >= GLOBAL_LIMIT) {
    globalLockedUntil = now + GLOBAL_LOCK_MS
    globalFailures = 0
    globalLocked = true
  }

  // IP별 지수 백오프 갱신
  sweepStaleIps(now)
  const prev = byIp.get(ip)
  const expired = !prev || (prev.lockedUntil <= now && now - prev.lastFailAt > IP_WINDOW_MS)
  const failures = expired ? 1 : prev.failures + 1
  let lockedUntil = expired ? 0 : prev.lockedUntil
  let ipLocked = false
  if (failures >= IP_STEP && failures % IP_STEP === 0) {
    const tier = Math.min(Math.floor(failures / IP_STEP) - 1, IP_BACKOFF_MS.length - 1)
    const duration = IP_BACKOFF_MS[tier]!
    lockedUntil = now + duration
    ipLocked = true
  }
  byIp.set(ip, { failures, lockedUntil, lastFailAt: now })

  return {
    failures,
    locked: ipLocked || globalLocked,
    scope: globalLocked ? ('global' as const) : ipLocked ? ('ip' as const) : null,
    retryAfterSec: Math.max(0, Math.ceil((Math.max(lockedUntil, globalLockedUntil) - now) / 1000)),
  }
}

export function recordLoginSuccess(ip = 'global') {
  byIp.delete(ip)
}

export function resetLoginGuard() {
  byIp.clear()
  globalFailures = 0
  globalWindowStart = 0
  globalLockedUntil = 0
}
