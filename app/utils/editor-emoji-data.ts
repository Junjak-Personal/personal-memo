import type { EditorEmojiMenuItem } from '@nuxt/ui'
import { gitHubEmojis } from '@tiptap/extension-emoji'

export const emojiMenuItems: EditorEmojiMenuItem[] = gitHubEmojis.filter(
  emoji => !emoji.name.startsWith('regional_indicator_'),
)

const shortcodeIndex = new Map<string, string>()

for (const item of gitHubEmojis) {
  if (!item.emoji) continue
  shortcodeIndex.set(item.name, item.emoji)
  for (const shortcode of item.shortcodes) {
    if (!shortcodeIndex.has(shortcode)) shortcodeIndex.set(shortcode, item.emoji)
  }
}

export function lookupEmoji(name: string): string | undefined {
  return shortcodeIndex.get(name)
}
