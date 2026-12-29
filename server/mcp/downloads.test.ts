import { describe, expect, it } from 'vitest'
import { DOWNLOAD_TTL_MS, ImageDownloads, MAX_DOWNLOAD_PENDING } from './downloads'

const input = {
  memoId: 'm1',
  relPath: '업무/assets/01JB0000000000000000000001.png',
  original: false,
  family: 'f1',
  client: 'claude.ai',
}

describe('이미지 내려받기 링크', () => {
  it('보기는 몇 번이든, 쓰기는 한 번', () => {
    const downloads = new ImageDownloads()
    const { token } = downloads.create(input)
    expect(token).toMatch(/^[A-Za-z0-9_-]{32}$/)
    expect(downloads.peek(token)).toMatchObject(input)
    expect(downloads.peek(token)).not.toBeNull()
    expect(downloads.consume(token)).toBe(true)
    expect(downloads.consume(token)).toBe(false)
    expect(downloads.peek(token)).toBeNull()
    expect(downloads.peek('없는-링크')).toBeNull()
  })

  it('10분이 지나면 못 쓴다', () => {
    let now = 1_000
    const downloads = new ImageDownloads(() => now)
    const { token, expiresAt } = downloads.create(input)
    expect(expiresAt).toBe(1_000 + DOWNLOAD_TTL_MS)
    now += DOWNLOAD_TTL_MS - 1
    expect(downloads.peek(token)).not.toBeNull()
    now += 1
    expect(downloads.peek(token)).toBeNull()
  })

  it(`${MAX_DOWNLOAD_PENDING}개가 넘으면 가장 오래된 링크부터 버린다`, () => {
    const downloads = new ImageDownloads()
    const tokens = Array.from({ length: MAX_DOWNLOAD_PENDING + 1 }, (_, i) =>
      downloads.create({ ...input, memoId: `m${i}` }).token,
    )
    expect(downloads.peek(tokens[0]!)).toBeNull()
    expect(downloads.peek(tokens[1]!)).not.toBeNull()
    expect(downloads.peek(tokens[MAX_DOWNLOAD_PENDING]!)).toMatchObject({ memoId: `m${MAX_DOWNLOAD_PENDING}` })
  })
})
