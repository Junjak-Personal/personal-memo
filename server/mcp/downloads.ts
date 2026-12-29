/**
 * MCP 이미지 내려받기 링크 — create_image_upload 의 대칭 구조.
 *
 * 이미지 바이트를 도구 응답(base64)으로 실어 보내면 AI 컨텍스트가 폭증한다.
 * 그래서 도구는 1회용 내려받기 링크(10분)만 주고, 셸이 있는 클라이언트(Orca·Claude Code 등)가
 * `curl -sS -o <파일> '<url>'` 로 직접 내려받는다. 메모는 외부 공개(public: true)하지 않고 비공개로 유지된다.
 * 링크는 메모·참조 이미지 한 건·10분·성공 한 번이며, 발급한 OAuth 연결이 끊기면 즉시 무효화된다.
 */
import { randomBytes } from 'node:crypto'

export const DOWNLOAD_TTL_MS = 10 * 60 * 1000
export const MAX_DOWNLOAD_PENDING = 40

export interface PendingDownload {
  memoId: string
  /** 저장소 루트 기준 상대경로 (`<폴더>/assets/<파일>` 또는 `assets/<파일>`) */
  relPath: string
  /** true 이면 원본(`.orig`)을 우선 내려받는다 */
  original: boolean
  /** 링크를 받은 OAuth 연결 — 연결을 끊으면 링크도 못 쓴다 */
  family: string
  /** 기록용 클라이언트 호스트 */
  client: string
  expiresAt: number
}

export class ImageDownloads {
  private readonly pending = new Map<string, PendingDownload>()

  constructor(private readonly now: () => number = Date.now) {}

  create(input: Omit<PendingDownload, 'expiresAt'>) {
    this.sweep()
    while (this.pending.size >= MAX_DOWNLOAD_PENDING) {
      const oldest = this.pending.keys().next()
      if (oldest.done) break
      this.pending.delete(oldest.value)
    }
    const token = randomBytes(24).toString('base64url')
    const expiresAt = this.now() + DOWNLOAD_TTL_MS
    this.pending.set(token, { ...input, expiresAt })
    return { token, expiresAt }
  }

  /** 유효한 링크인지 확인한다. 실제 소비는 파일·권한 검증 뒤 consume 으로 한 번만 한다. */
  peek(token: string): PendingDownload | null {
    const download = this.pending.get(token)
    if (!download) return null
    if (download.expiresAt <= this.now()) {
      this.pending.delete(token)
      return null
    }
    return download
  }

  /** 확인을 다 마친 뒤 소비한다. 같은 링크로 동시에 두 번 와도 true 는 한 번뿐이다. */
  consume(token: string) {
    return this.pending.delete(token)
  }

  private sweep() {
    const current = this.now()
    for (const [token, download] of this.pending) {
      if (download.expiresAt <= current) this.pending.delete(token)
    }
  }
}
