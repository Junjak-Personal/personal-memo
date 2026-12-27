/**
 * 경량 메모리 기반 IP별 고정 윈도우 속도 제한기 (/oauth/authorize, /oauth/token, /mcp).
 * 메모리 상한(MAX_KEYS)을 두어 임의 키 폭주에도 메모리가 무한정 늘지 않게 한다.
 */
export interface RateLimitResult {
  allowed: boolean
  remaining: number
  retryAfterSec: number
}

interface Bucket {
  count: number
  resetAt: number
}

const MAX_KEYS = 2000

export class IpRateLimiter {
  private readonly buckets = new Map<string, Bucket>()

  constructor(
    readonly limit: number,
    readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  consume(key: string): RateLimitResult {
    const t = this.now()
    const current = this.buckets.get(key)
    if (!current || current.resetAt <= t) {
      this.sweepIfNeeded(t)
      this.buckets.set(key, { count: 1, resetAt: t + this.windowMs })
      return { allowed: true, remaining: Math.max(0, this.limit - 1), retryAfterSec: 0 }
    }
    if (current.count >= this.limit) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterSec: Math.max(1, Math.ceil((current.resetAt - t) / 1000)),
      }
    }
    current.count++
    return { allowed: true, remaining: Math.max(0, this.limit - current.count), retryAfterSec: 0 }
  }

  reset() {
    this.buckets.clear()
  }

  private sweepIfNeeded(now: number) {
    if (this.buckets.size < MAX_KEYS) return
    for (const [k, b] of this.buckets) {
      if (b.resetAt <= now) this.buckets.delete(k)
    }
    while (this.buckets.size >= MAX_KEYS) {
      const oldest = this.buckets.keys().next().value
      if (oldest === undefined) break
      this.buckets.delete(oldest)
    }
  }
}

export const oauthAuthorizeLimiter = new IpRateLimiter(30, 10 * 60 * 1000)
export const oauthTokenLimiter = new IpRateLimiter(60, 10 * 60 * 1000)
export const mcpLimiter = new IpRateLimiter(240, 60 * 1000)

export function resetEndpointRateLimiters() {
  oauthAuthorizeLimiter.reset()
  oauthTokenLimiter.reset()
  mcpLimiter.reset()
}
