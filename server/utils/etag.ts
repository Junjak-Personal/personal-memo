import { createHash } from 'node:crypto'
import type { Memo } from '../../shared/types/memo'

const ETAG_TOKEN = /(?:W\/)?"[^"]*"/g

function stripWeakPrefix(tag: string): string {
  return tag.startsWith('W/') ? tag.slice(2) : tag
}

/**
 * RFC 9110 §13.1.2 `If-None-Match` 약한 비교.
 * 프록시(Cloudflare 등)가 압축 과정에서 `W/` 접두사를 붙여도 304 판정이 정상 동작한다.
 */
export function matchesIfNoneMatch(header: string | undefined, etag: string): boolean {
  if (!header) return false
  const trimmed = header.trim()
  if (trimmed === '*') return true
  const target = stripWeakPrefix(etag.trim())
  if (!target) return false
  const tokens = trimmed.match(ETAG_TOKEN)
  if (!tokens) return false
  return tokens.some((token) => stripWeakPrefix(token) === target)
}

/**
 * 메모 `version` 기반 ETag.
 * `versionOf()`가 의도적으로 제외하는 상태 필드(`path`, `done`, `priority`, `public*`, `unreadable`)까지
 * 함께 해시해 메모 본문뿐 아니라 폴더 이동·할 일 체크·공개 상태 변화도 조건부 요청에서 누락하지 않는다.
 */
export function memoEtag(memo: Memo): string {
  const metaHash = createHash('sha256')
    .update(JSON.stringify([
      memo.path,
      memo.done,
      memo.priority,
      memo.public,
      memo.publicDirect ?? null,
      memo.publicInherited ?? null,
      memo.publicId ?? null,
      memo.unreadable,
    ]))
    .digest('hex')
    .slice(0, 16)
  return `"${memo.version}-${metaHash}"`
}
