/**
 * 클라이언트 IP 추출·구조화 보안 감사 로그·선택적 Discord 알림.
 *
 * 🔴 `CF-Connecting-IP` 는 컨테이너가 127.0.0.1 뒤에서 cloudflared 로만 연결될 때(루프백 소켓)에만 신뢰한다.
 * 🔴 비밀번호·세션 쿠키·토큰·메모 본문은 절대 로그나 알림에 싣지 않는다.
 */
import type { H3Event } from 'h3'

const LOOPBACK_ADDRS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])
const MAX_IP_LEN = 64
const MAX_UA_LEN = 160
const MAX_RAY_LEN = 48

function sanitizeField(value: string | undefined, max: number): string {
  return (value ?? '-').replace(/[^\x20-\x7e가-힣]/g, '?').trim().slice(0, max) || '-'
}

function getHeader(event: H3Event, name: string): string | undefined {
  if (typeof getRequestHeader === 'function') {
    const val = getRequestHeader(event, name)
    if (typeof val === 'string') return val
  }
  const raw = event?.node?.req?.headers?.[name.toLowerCase()]
  if (typeof raw === 'string') return raw
  if (Array.isArray(raw)) return raw[0]
  return undefined
}

/**
 * 실제 클라이언트 IP. 루프백 프록시(cloudflared) 뒤일 때만 `CF-Connecting-IP` 를 사용한다.
 * 직접 접속(비루프백 소켓)이면 스푸핑 방지를 위해 소켓 원격 주소만 사용한다.
 */
export function getClientIp(event: H3Event): string {
  const remote = event?.node?.req?.socket?.remoteAddress
  const trustedProxy = !remote || LOOPBACK_ADDRS.has(remote)
  if (trustedProxy) {
    const cfIp = getHeader(event, 'cf-connecting-ip')
    if (cfIp && /^[0-9a-fA-F:.]{2,64}$/.test(cfIp.trim())) {
      return cfIp.trim().slice(0, MAX_IP_LEN)
    }
  }
  if (remote) {
    const cleaned = remote.startsWith('::ffff:') ? remote.slice(7) : remote
    return sanitizeField(cleaned, MAX_IP_LEN)
  }
  return 'unknown'
}

export function getClientMeta(event: H3Event) {
  return {
    ip: getClientIp(event),
    ray: sanitizeField(getHeader(event, 'cf-ray'), MAX_RAY_LEN),
    ua: sanitizeField(getHeader(event, 'user-agent'), MAX_UA_LEN),
  }
}

export type SecurityEventType =
  | 'auth.login.ok'
  | 'auth.login.fail'
  | 'auth.login.locked'
  | 'auth.logout'
  | 'auth.logout_all'
  | 'auth.csrf.blocked'
  | 'oauth.approve'
  | 'oauth.deny'
  | 'oauth.revoke'
  | 'oauth.revoke_all'
  | 'mcp.401'
  | 'mcp.403'
  | 'mcp.rate_limited'
  | 'mcp.tool'

export function securityLog(event: H3Event | null, type: SecurityEventType, fields: Record<string, unknown> = {}) {
  const meta = event ? getClientMeta(event) : { ip: 'internal', ray: '-', ua: '-' }
  const entry = {
    ts: new Date().toISOString(),
    component: 'memo-security',
    event: type,
    ip: meta.ip,
    ray: meta.ray,
    ua: meta.ua,
    ...fields,
  }
  console.info(JSON.stringify(entry))
  return entry
}

type AlertSeverity = 'info' | 'warn' | 'error'

const ALERT_COLORS: Record<AlertSeverity, number> = {
  info: 3066993,
  warn: 15105570,
  error: 15158332,
}

const cooldowns = new Map<string, number>()
const MAX_COOLDOWN_KEYS = 200
const seenLoginIps = new Set<string>()
const MAX_SEEN_IPS = 200

export function markLoginIpSeen(ip: string): boolean {
  if (seenLoginIps.has(ip)) return false
  if (seenLoginIps.size >= MAX_SEEN_IPS) {
    const first = seenLoginIps.values().next().value
    if (first !== undefined) seenLoginIps.delete(first)
  }
  seenLoginIps.add(ip)
  return true
}

export function resetSecurityAlerts() {
  cooldowns.clear()
  seenLoginIps.clear()
}

function resolveWebhookUrl(): string {
  try {
    if (typeof useRuntimeConfig === 'function') {
      const cfg = useRuntimeConfig() as { alertWebhookUrl?: unknown }
      if (typeof cfg?.alertWebhookUrl === 'string' && cfg.alertWebhookUrl.trim()) {
        return cfg.alertWebhookUrl.trim()
      }
    }
  } catch {
    // 단위 테스트에서 runtimeConfig 없음
  }
  return (process.env.NUXT_ALERT_WEBHOOK_URL || process.env.ALERT_WEBHOOK_URL || '').trim()
}

/**
 * 선택적 Discord 웹훅 알림 (비차단, 쿨다운 적용). 설정이 없으면 조용히 건너뛴다.
 */
export function sendSecurityAlert(
  severity: AlertSeverity,
  title: string,
  fields: Record<string, string | number | boolean | undefined>,
  options: { cooldownKey?: string; cooldownMs?: number; fetchImpl?: typeof fetch } = {},
) {
  const url = resolveWebhookUrl()
  if (!url) return false

  const now = Date.now()
  const cooldownMs = options.cooldownMs ?? 60_000
  if (options.cooldownKey && cooldownMs > 0) {
    const until = cooldowns.get(options.cooldownKey) ?? 0
    if (until > now) return false
    if (cooldowns.size >= MAX_COOLDOWN_KEYS) {
      const oldest = cooldowns.keys().next().value
      if (oldest !== undefined) cooldowns.delete(oldest)
    }
    cooldowns.set(options.cooldownKey, now + cooldownMs)
  }

  const embedFields = Object.entries(fields)
    .filter(([, v]) => v !== undefined && v !== '')
    .slice(0, 12)
    .map(([name, value]) => ({
      name: name.slice(0, 64),
      value: String(value).slice(0, 256),
      inline: true,
    }))

  const payload = JSON.stringify({
    embeds: [
      {
        title: `[${severity.toUpperCase()}] ${title}`.slice(0, 250),
        color: ALERT_COLORS[severity],
        timestamp: new Date(now).toISOString(),
        fields: embedFields,
      },
    ],
  })

  const doFetch = options.fetchImpl ?? fetch
  void doFetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: payload,
    signal: AbortSignal.timeout(5000),
  }).catch(() => {
    // 알림 실패가 본 요청을 막으면 안 된다
  })
  return true
}
