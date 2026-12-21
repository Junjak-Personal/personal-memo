import { describe, expect, it, vi } from 'vitest'
import { createEmojiDataLoader, hasEmojiShortcode } from './editor-emoji'
import { memoExtensions } from './editor-extensions'

describe('이모지 비동기 청크 분리와 단축코드 판별', () => {
  it('단축코드 포함 여부만 선별해 타임스탬프·URL로 불필요한 청크를 부르지 않는다', () => {
    expect(hasEmojiShortcode('안녕 :rocket:')).toBe(true)
    expect(hasEmojiShortcode(':+1: 좋습니다')).toBe(true)
    expect(hasEmojiShortcode('(:tada:)')).toBe(true)
    expect(hasEmojiShortcode('일반 메모와 🚀 유니코드 이모지')).toBe(false)
    expect(hasEmojiShortcode('시각은 12:30:00 입니다')).toBe(false)
    expect(hasEmojiShortcode('https://example.com:8080/path:bar')).toBe(false)
  })

  it('load 호출 전에는 이모지 데이터를 로드하지 않고 동시 호출은 1회로 합친다', async () => {
    const importer = vi.fn(async () => ({
      emojiMenuItems: [{ name: 'rocket', emoji: '🚀', shortcodes: ['rocket'], tags: ['space'] }],
      lookupEmoji: (name: string) => (name === 'rocket' ? '🚀' : undefined),
    }))
    const loader = createEmojiDataLoader(importer)

    expect(loader.isLoaded()).toBe(false)
    expect(loader.getItems()).toEqual([])
    expect(loader.lookup('rocket')).toBeUndefined()
    expect(importer).not.toHaveBeenCalled()

    const [a, b] = await Promise.all([loader.load(), loader.load()])
    expect(importer).toHaveBeenCalledTimes(1)
    expect(a).toBe(b)
    expect(loader.isLoaded()).toBe(true)
    expect(loader.getItems()).toHaveLength(1)
    expect(loader.lookup('rocket')).toBe('🚀')
  })

  it('실제 비동기 데이터 청크가 regional_indicator_* 를 제외하고 gitHubEmojis 단축코드를 해석한다', async () => {
    const loader = createEmojiDataLoader()
    const data = await loader.load()
    expect(data.emojiMenuItems.length).toBeGreaterThan(1000)
    expect(data.emojiMenuItems.some(item => item.name.startsWith('regional_indicator_'))).toBe(false)
    expect(data.lookupEmoji('rocket')).toBe('🚀')
    expect(data.lookupEmoji('+1')).toBe('👍')
    expect(data.lookupEmoji('not_a_real_emoji_xyz')).toBeUndefined()
  })

  it('공개 뷰어 기본 확장(memoExtensions)에는 emoji 확장이 포함되지 않는다', () => {
    const extensions = memoExtensions({
      toDisplay: src => src,
      toStored: src => src,
    })
    expect(extensions.some(ext => ext.name === 'emoji')).toBe(false)
  })
})
