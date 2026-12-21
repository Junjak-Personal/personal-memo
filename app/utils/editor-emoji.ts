/**
 * 이모지 (`:` 메뉴) — gitHubEmojis(~1,900항목)는 별도 비동기 청크(editor-emoji-data.ts)로 분리한다.
 * 마크다운에는 `:rocket:` 이 아니라 🚀 글자 그대로 쓴다 — 단축코드는 CommonMark 문법이 아니다.
 * 읽을 때는 다른 도구가 쓴 `:rocket:` 도 받는다 (깃허브 이모지 이름일 때만).
 */
import type { EditorEmojiMenuItem } from '@nuxt/ui'
import { InputRule, mergeAttributes, Node } from '@tiptap/core'

export interface EmojiDataModule {
  emojiMenuItems: EditorEmojiMenuItem[]
  lookupEmoji: (name: string) => string | undefined
}

const SHORTCODE_PATTERN = /(?:^|[\s(>["'`]):([a-zA-Z0-9_+-]+):/
const INLINE_SHORTCODE_REGEX = /^:([a-zA-Z0-9_+-]+):/
const INPUT_SHORTCODE_REGEX = /(?:^|\s):([a-zA-Z0-9_+-]+):$/

export function hasEmojiShortcode(markdown: string): boolean {
  return SHORTCODE_PATTERN.test(markdown)
}

export function createEmojiDataLoader(importer: () => Promise<EmojiDataModule> = () => import('./editor-emoji-data')) {
  let loaded: EmojiDataModule | null = null
  let pending: Promise<EmojiDataModule> | null = null

  function load(): Promise<EmojiDataModule> {
    if (loaded) return Promise.resolve(loaded)
    if (!pending) {
      pending = importer().then((mod) => {
        loaded = mod
        return mod
      }).catch((error) => {
        pending = null
        throw error
      })
    }
    return pending
  }

  return {
    load,
    isLoaded: () => loaded !== null,
    getItems: (): EditorEmojiMenuItem[] => loaded?.emojiMenuItems ?? [],
    lookup: (name: string): string | undefined => loaded?.lookupEmoji(name),
  }
}

const sharedEmojiLoader = createEmojiDataLoader()

export function loadEmojiData(): Promise<EmojiDataModule> {
  return sharedEmojiLoader.load()
}

export function getLoadedEmojiItems(): EditorEmojiMenuItem[] {
  return sharedEmojiLoader.getItems()
}

export function lookupLoadedEmoji(name: string): string | undefined {
  return sharedEmojiLoader.lookup(name)
}

export const MemoEmoji = Node.create({
  name: 'emoji',
  inline: true,
  group: 'inline',
  atom: true,
  selectable: false,

  addAttributes() {
    return {
      name: {
        default: null,
        parseHTML: element => element.getAttribute('data-name'),
        renderHTML: attributes => (attributes.name ? { 'data-name': attributes.name } : {}),
      },
    }
  },

  parseHTML() {
    return [{ tag: 'span[data-type="emoji"]' }]
  },

  renderHTML({ node, HTMLAttributes }) {
    const name = typeof node.attrs.name === 'string' ? node.attrs.name : ''
    const display = (name && lookupLoadedEmoji(name)) || (name ? `:${name}:` : '')
    return ['span', mergeAttributes(HTMLAttributes, { 'data-type': 'emoji' }), display]
  },

  markdownTokenName: 'emoji',

  markdownTokenizer: {
    name: 'emoji',
    level: 'inline',
    start: ':',
    tokenize(src) {
      const match = src.match(INLINE_SHORTCODE_REGEX)
      if (!match?.[1] || !lookupLoadedEmoji(match[1])) return undefined
      return { type: 'emoji', raw: match[0], name: match[1] }
    },
  },

  parseMarkdown(token, { createNode }) {
    return createNode('emoji', { name: token.name })
  },

  renderMarkdown(node) {
    const name = node.attrs?.name
    if (typeof name !== 'string') return ''
    return lookupLoadedEmoji(name) ?? `:${name}:`
  },

  addInputRules() {
    return [
      new InputRule({
        find: INPUT_SHORTCODE_REGEX,
        handler: ({ state, range, match }) => {
          const shortcode = match[1]
          if (!shortcode) return null
          const emoji = lookupLoadedEmoji(shortcode)
          if (!emoji) return null
          const leadingSpace = match[0].startsWith(':') ? 0 : 1
          state.tr.insertText(emoji, range.from + leadingSpace, range.to)
        },
      }),
    ]
  },
})
