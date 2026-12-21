import { findChildren, mergeAttributes, Node, textblockTypeInputRule } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, Selection, TextSelection } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { EditorView } from '@tiptap/pm/view'
import type { HighlighterCore, LanguageRegistration, ThemeRegistrationRaw } from 'shiki/core'

export const CODE_BLOCK_THEMES = {
  light: 'material-theme-lighter',
  dark: 'material-theme-palenight',
} as const

type LanguageLoader = () => Promise<{ default: LanguageRegistration[] }>

const languageLoaders = {
  javascript: () => import('shiki/langs/javascript.mjs'),
  typescript: () => import('shiki/langs/typescript.mjs'),
  jsx: () => import('shiki/langs/jsx.mjs'),
  tsx: () => import('shiki/langs/tsx.mjs'),
  python: () => import('shiki/langs/python.mjs'),
  go: () => import('shiki/langs/go.mjs'),
  rust: () => import('shiki/langs/rust.mjs'),
  java: () => import('shiki/langs/java.mjs'),
  kotlin: () => import('shiki/langs/kotlin.mjs'),
  swift: () => import('shiki/langs/swift.mjs'),
  c: () => import('shiki/langs/c.mjs'),
  cpp: () => import('shiki/langs/cpp.mjs'),
  csharp: () => import('shiki/langs/csharp.mjs'),
  html: () => import('shiki/langs/html.mjs'),
  css: () => import('shiki/langs/css.mjs'),
  scss: () => import('shiki/langs/scss.mjs'),
  vue: () => import('shiki/langs/vue.mjs'),
  xml: () => import('shiki/langs/xml.mjs'),
  json: () => import('shiki/langs/json.mjs'),
  jsonc: () => import('shiki/langs/jsonc.mjs'),
  yaml: () => import('shiki/langs/yaml.mjs'),
  toml: () => import('shiki/langs/toml.mjs'),
  ini: () => import('shiki/langs/ini.mjs'),
  bash: () => import('shiki/langs/bash.mjs'),
  sql: () => import('shiki/langs/sql.mjs'),
  markdown: () => import('shiki/langs/markdown.mjs'),
  dockerfile: () => import('shiki/langs/dockerfile.mjs'),
  diff: () => import('shiki/langs/diff.mjs'),
  graphql: () => import('shiki/langs/graphql.mjs'),
  php: () => import('shiki/langs/php.mjs'),
  ruby: () => import('shiki/langs/ruby.mjs'),
  powershell: () => import('shiki/langs/powershell.mjs'),
  makefile: () => import('shiki/langs/makefile.mjs'),
  nginx: () => import('shiki/langs/nginx.mjs'),
  hcl: () => import('shiki/langs/hcl.mjs'),
  prisma: () => import('shiki/langs/prisma.mjs'),
  groovy: () => import('shiki/langs/groovy.mjs'),
} satisfies Record<string, LanguageLoader>

export type SupportedCodeLanguage = keyof typeof languageLoaders

export const SUPPORTED_CODE_LANGUAGES = Object.keys(languageLoaders) as SupportedCodeLanguage[]

export const CODE_LANGUAGE_ALIASES: Readonly<Record<string, SupportedCodeLanguage>> = {
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  node: 'javascript',
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  py: 'python',
  py3: 'python',
  python3: 'python',
  golang: 'go',
  rs: 'rust',
  kt: 'kotlin',
  kts: 'kotlin',
  h: 'c',
  'c++': 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  hh: 'cpp',
  hxx: 'cpp',
  'c#': 'csharp',
  cs: 'csharp',
  dotnet: 'csharp',
  htm: 'html',
  xhtml: 'html',
  sass: 'scss',
  svg: 'xml',
  json5: 'jsonc',
  yml: 'yaml',
  sh: 'bash',
  shell: 'bash',
  shellscript: 'bash',
  zsh: 'bash',
  console: 'bash',
  md: 'markdown',
  mdx: 'markdown',
  mkd: 'markdown',
  docker: 'dockerfile',
  patch: 'diff',
  gql: 'graphql',
  rb: 'ruby',
  ps: 'powershell',
  ps1: 'powershell',
  pwsh: 'powershell',
  make: 'makefile',
  mk: 'makefile',
  tf: 'hcl',
  terraform: 'hcl',
  conf: 'ini',
  properties: 'ini',
}

const PLAINTEXT_NAMES = new Set(['', 'plain', 'plaintext', 'text', 'txt'])

export function resolveCodeLanguage(raw: string | null | undefined): SupportedCodeLanguage | null {
  if (typeof raw !== 'string') return null
  const normalized = raw.trim().toLowerCase()
  if (PLAINTEXT_NAMES.has(normalized)) return null
  if (Object.hasOwn(languageLoaders, normalized)) return normalized as SupportedCodeLanguage
  return Object.hasOwn(CODE_LANGUAGE_ALIASES, normalized) ? CODE_LANGUAGE_ALIASES[normalized]! : null
}

export interface LazyCodeHighlighterDeps {
  createCore: () => Promise<HighlighterCore>
  loadLanguageModule: (lang: SupportedCodeLanguage) => Promise<LanguageRegistration[]>
}

async function defaultCreateCore(): Promise<HighlighterCore> {
  const [{ createHighlighterCore }, { createJavaScriptRegexEngine }, light, dark] = await Promise.all([
    import('shiki/core'),
    import('shiki/engine/javascript'),
    import('shiki/themes/material-theme-lighter.mjs') as Promise<{ default: ThemeRegistrationRaw }>,
    import('shiki/themes/material-theme-palenight.mjs') as Promise<{ default: ThemeRegistrationRaw }>,
  ])
  return createHighlighterCore({
    themes: [light.default, dark.default],
    langs: [],
    engine: createJavaScriptRegexEngine({ forgiving: true }),
  })
}

async function defaultLoadLanguageModule(lang: SupportedCodeLanguage): Promise<LanguageRegistration[]> {
  const mod = await languageLoaders[lang]()
  return mod.default
}

export function createLazyCodeHighlighter(deps: Partial<LazyCodeHighlighterDeps> = {}) {
  const createCore = deps.createCore ?? defaultCreateCore
  const loadLanguageModule = deps.loadLanguageModule ?? defaultLoadLanguageModule
  let highlighter: HighlighterCore | null = null
  let initPromise: Promise<HighlighterCore> | null = null
  const langPromises = new Map<SupportedCodeLanguage, Promise<boolean>>()
  const failedLangs = new Set<SupportedCodeLanguage>()

  async function ensureHighlighter(): Promise<{ instance: HighlighterCore; initialized: boolean }> {
    if (highlighter) return { instance: highlighter, initialized: false }
    if (!initPromise) {
      initPromise = createCore().then((instance) => {
        highlighter = instance
        return instance
      }).catch((error) => {
        initPromise = null
        throw error
      })
    }
    const instance = await initPromise
    return { instance, initialized: true }
  }

  async function ensureLanguage(instance: HighlighterCore, lang: SupportedCodeLanguage): Promise<boolean> {
    if (failedLangs.has(lang) || instance.getLoadedLanguages().includes(lang)) return false
    const existing = langPromises.get(lang)
    if (existing) return existing
    const pending = loadLanguageModule(lang)
      .then(async (registration) => {
        await instance.loadLanguage(registration)
        return true
      })
      .catch(() => {
        failedLangs.add(lang)
        return false
      })
      .finally(() => {
        langPromises.delete(lang)
      })
    langPromises.set(lang, pending)
    return pending
  }

  async function ensureForLanguages(languages: readonly (string | null | undefined)[]): Promise<boolean> {
    let instance: HighlighterCore
    let initialized: boolean
    try {
      const result = await ensureHighlighter()
      instance = result.instance
      initialized = result.initialized
    } catch {
      return false
    }
    const unique = new Set<SupportedCodeLanguage>()
    for (const raw of languages) {
      const resolved = resolveCodeLanguage(raw)
      if (resolved) unique.add(resolved)
    }
    if (unique.size === 0) return initialized
    const loaded = await Promise.all([...unique].map(lang => ensureLanguage(instance, lang)))
    return initialized || loaded.some(Boolean)
  }

  function tokenize(code: string, rawLanguage: string | null | undefined) {
    if (!highlighter) return null
    const resolved = resolveCodeLanguage(rawLanguage)
    const lang = resolved && highlighter.getLoadedLanguages().includes(resolved) ? resolved : 'plaintext'
    return highlighter.codeToTokens(code, {
      lang,
      themes: CODE_BLOCK_THEMES,
    })
  }

  return {
    getHighlighter: () => highlighter,
    ensureForLanguages,
    tokenize,
  }
}

export type LazyCodeHighlighter = ReturnType<typeof createLazyCodeHighlighter>

const sharedCodeHighlighter = createLazyCodeHighlighter()

const DEFAULT_TAB_SIZE = 4
const BACKTICK_INPUT_REGEX = /^```([a-zA-Z0-9_+#.-]+)?[\s\n]$/
const TILDE_INPUT_REGEX = /^~~~([a-zA-Z0-9_+#.-]+)?[\s\n]$/
const FORCE_DECORATION_META = 'memoShikiForceDecoration'

function formatStyle(style: Record<string, string>) {
  return Object.entries(style).map(([key, value]) => `${key}:${value}`).join(';')
}

function buildDecorations(doc: ProseMirrorNode, name: string, defaultLanguage: string | null, service: LazyCodeHighlighter): DecorationSet {
  if (!service.getHighlighter()) return DecorationSet.empty
  const decorations: Decoration[] = []
  for (const block of findChildren(doc, node => node.type.name === name)) {
    const language = typeof block.node.attrs.language === 'string' ? block.node.attrs.language : defaultLanguage
    const result = service.tokenize(block.node.textContent, language)
    if (!result) continue
    const nodeStyle: Record<string, string> = {}
    if (result.bg) nodeStyle['background-color'] = result.bg
    if (result.fg) nodeStyle.color = result.fg
    decorations.push(Decoration.node(block.pos, block.pos + block.node.nodeSize, {
      class: 'shiki',
      style: formatStyle(nodeStyle),
    }))
    let from = block.pos + 1
    for (const line of result.tokens) {
      for (const token of line) {
        const to = from + token.content.length
        const style = formatStyle(token.htmlStyle ?? {})
        if (style) decorations.push(Decoration.inline(from, to, { style }))
        from = to
      }
      from += 1
    }
  }
  return DecorationSet.create(doc, decorations)
}

function codeBlocksChanged(oldDoc: ProseMirrorNode, newDoc: ProseMirrorNode, name: string) {
  const oldBlocks = findChildren(oldDoc, node => node.type.name === name)
  const newBlocks = findChildren(newDoc, node => node.type.name === name)
  if (oldBlocks.length !== newBlocks.length) return true
  return oldBlocks.some((block, index) => !block.node.eq(newBlocks[index]!.node))
}

function createShikiPlugin(name: string, defaultLanguage: string | null, service: LazyCodeHighlighter) {
  const pluginKey = new PluginKey<DecorationSet>('memoShiki')
  return new Plugin<DecorationSet>({
    key: pluginKey,
    view(initialView) {
      let destroyed = false
      async function syncBlocks(view: EditorView) {
        const blocks = findChildren(view.state.doc, node => node.type.name === name)
        if (blocks.length === 0) return
        const languages = blocks.map(block => (typeof block.node.attrs.language === 'string' ? block.node.attrs.language : defaultLanguage))
        const changed = await service.ensureForLanguages(languages)
        if (!changed || destroyed || view.isDestroyed) return
        view.dispatch(view.state.tr.setMeta(FORCE_DECORATION_META, true))
      }
      void syncBlocks(initialView)
      return {
        update(view, prevState) {
          if (view.state.doc === prevState.doc) return
          if (codeBlocksChanged(prevState.doc, view.state.doc, name)) void syncBlocks(view)
        },
        destroy() {
          destroyed = true
        },
      }
    },
    state: {
      init(_config, { doc }) {
        return buildDecorations(doc, name, defaultLanguage, service)
      },
      apply(tr, oldDecorations, oldState, newState) {
        if (tr.getMeta(FORCE_DECORATION_META)) {
          return buildDecorations(newState.doc, name, defaultLanguage, service)
        }
        if (!tr.docChanged) return oldDecorations
        if (codeBlocksChanged(oldState.doc, newState.doc, name)) {
          return buildDecorations(newState.doc, name, defaultLanguage, service)
        }
        return oldDecorations.map(tr.mapping, tr.doc)
      },
    },
    props: {
      decorations(state) {
        return pluginKey.getState(state)
      },
    },
  })
}

export interface MemoCodeBlockOptions {
  languageClassPrefix: string
  exitOnTripleEnter: boolean
  exitOnArrowDown: boolean
  defaultLanguage: string | null
  enableTabIndentation: boolean
  tabSize: number
  HTMLAttributes: Record<string, string>
  highlighter: LazyCodeHighlighter
}

export const MemoCodeBlock = Node.create<MemoCodeBlockOptions>({
  name: 'codeBlock',
  content: 'text*',
  marks: '',
  group: 'block',
  code: true,
  defining: true,

  addOptions() {
    return {
      languageClassPrefix: 'language-',
      exitOnTripleEnter: true,
      exitOnArrowDown: true,
      defaultLanguage: null,
      enableTabIndentation: true,
      tabSize: DEFAULT_TAB_SIZE,
      HTMLAttributes: {},
      highlighter: sharedCodeHighlighter,
    }
  },

  addAttributes() {
    return {
      language: {
        default: this.options.defaultLanguage,
        parseHTML: (element) => {
          const { languageClassPrefix } = this.options
          if (!languageClassPrefix) return null
          const classNames = [...(element.firstElementChild?.classList ?? [])]
          const language = classNames
            .filter(name => name.startsWith(languageClassPrefix))
            .map(name => name.slice(languageClassPrefix.length))[0]
          return language || null
        },
        rendered: false,
      },
    }
  },

  parseHTML() {
    return [{ tag: 'pre', preserveWhitespace: 'full' }]
  },

  renderHTML({ node, HTMLAttributes }) {
    return [
      'pre',
      mergeAttributes(this.options.HTMLAttributes, HTMLAttributes),
      [
        'code',
        {
          class: node.attrs.language ? this.options.languageClassPrefix + node.attrs.language : null,
        },
        0,
      ],
    ]
  },

  markdownTokenName: 'code',

  parseMarkdown(token, helpers) {
    if (token.raw?.startsWith('```') === false && token.raw?.startsWith('~~~') === false && token.codeBlockStyle !== 'indented') {
      return []
    }
    return helpers.createNode(
      'codeBlock',
      { language: token.lang || null },
      token.text ? [helpers.createTextNode(token.text)] : [],
    )
  },

  renderMarkdown(node, helpers) {
    const language = typeof node.attrs?.language === 'string' ? node.attrs.language : ''
    if (!node.content) return `\`\`\`${language}\n\n\`\`\``
    return [`\`\`\`${language}`, helpers.renderChildren(node.content), '```'].join('\n')
  },

  addCommands() {
    return {
      setCodeBlock: (attributes?: { language?: string }) => ({ commands }) => commands.setNode(this.name, attributes),
      toggleCodeBlock: (attributes?: { language?: string }) => ({ commands }) => commands.toggleNode(this.name, 'paragraph', attributes),
    }
  },

  addKeyboardShortcuts() {
    return {
      'Mod-Alt-c': () => this.editor.commands.toggleCodeBlock(),
      Backspace: () => {
        const { empty, $anchor } = this.editor.state.selection
        const isAtStart = $anchor.pos === 1
        if (!empty || $anchor.parent.type.name !== this.name) return false
        if (isAtStart || !$anchor.parent.textContent.length) return this.editor.commands.clearNodes()
        return false
      },
      Tab: ({ editor }) => {
        if (!this.options.enableTabIndentation) return false
        const tabSize = this.options.tabSize ?? DEFAULT_TAB_SIZE
        const { state } = editor
        const { selection } = state
        const { $from, empty } = selection
        if ($from.parent.type !== this.type) return false
        const indent = ' '.repeat(tabSize)
        if (empty) return editor.commands.insertContent(indent)
        return editor.commands.command(({ tr }) => {
          const { from, to } = selection
          const text = state.doc.textBetween(from, to, '\n', '\n')
          const indented = text.split('\n').map(line => indent + line).join('\n')
          tr.replaceWith(from, to, state.schema.text(indented))
          return true
        })
      },
      'Shift-Tab': ({ editor }) => {
        if (!this.options.enableTabIndentation) return false
        const tabSize = this.options.tabSize ?? DEFAULT_TAB_SIZE
        const { state } = editor
        const { selection } = state
        const { $from, empty } = selection
        if ($from.parent.type !== this.type) return false
        if (empty) {
          return editor.commands.command(({ tr }) => {
            const { pos } = $from
            const start = $from.start()
            const end = $from.end()
            const lines = state.doc.textBetween(start, end, '\n', '\n').split('\n')
            let lineIndex = 0
            let offset = 0
            const relativePos = pos - start
            for (let i = 0; i < lines.length; i += 1) {
              if (offset + lines[i]!.length >= relativePos) {
                lineIndex = i
                break
              }
              offset += lines[i]!.length + 1
            }
            const leadingSpaces = lines[lineIndex]!.match(/^ */)?.[0] ?? ''
            const removeCount = Math.min(leadingSpaces.length, tabSize)
            if (removeCount === 0) return true
            let lineStart = start
            for (let i = 0; i < lineIndex; i += 1) lineStart += lines[i]!.length + 1
            tr.delete(lineStart, lineStart + removeCount)
            if (pos - lineStart <= removeCount) tr.setSelection(TextSelection.create(tr.doc, lineStart))
            return true
          })
        }
        return editor.commands.command(({ tr }) => {
          const { from, to } = selection
          const outdented = state.doc.textBetween(from, to, '\n', '\n')
            .split('\n')
            .map((line) => {
              const leadingSpaces = line.match(/^ */)?.[0] ?? ''
              return line.slice(Math.min(leadingSpaces.length, tabSize))
            })
            .join('\n')
          tr.replaceWith(from, to, state.schema.text(outdented))
          return true
        })
      },
      Enter: ({ editor }) => {
        if (!this.options.exitOnTripleEnter) return false
        const { state } = editor
        const { selection } = state
        const { $from, empty } = selection
        if (!empty || $from.parent.type !== this.type) return false
        const isAtEnd = $from.parentOffset === $from.parent.nodeSize - 2
        const endsWithDoubleNewline = $from.parent.textContent.endsWith('\n\n')
        if (!isAtEnd || !endsWithDoubleNewline) return false
        return editor.chain().command(({ tr }) => {
          tr.delete($from.pos - 2, $from.pos)
          return true
        }).exitCode().run()
      },
      ArrowDown: ({ editor }) => {
        if (!this.options.exitOnArrowDown) return false
        const { state } = editor
        const { selection, doc } = state
        const { $from, empty } = selection
        if (!empty || $from.parent.type !== this.type || $from.parentOffset !== $from.parent.nodeSize - 2) return false
        const after = $from.after()
        if (after === undefined) return false
        if (doc.nodeAt(after)) {
          return editor.commands.command(({ tr }) => {
            tr.setSelection(Selection.near(doc.resolve(after)))
            return true
          })
        }
        return editor.commands.exitCode()
      },
    }
  },

  addInputRules() {
    return [
      textblockTypeInputRule({
        find: BACKTICK_INPUT_REGEX,
        type: this.type,
        getAttributes: match => ({ language: match[1] }),
      }),
      textblockTypeInputRule({
        find: TILDE_INPUT_REGEX,
        type: this.type,
        getAttributes: match => ({ language: match[1] }),
      }),
    ]
  },

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey('codeBlockVSCodeHandler'),
        props: {
          handlePaste: (view, event) => {
            if (!event.clipboardData || this.editor.isActive(this.type.name)) return false
            const text = event.clipboardData.getData('text/plain')
            const vscodeData = event.clipboardData.getData('vscode-editor-data')
            if (!text || !vscodeData) return false
            let mode: unknown
            try {
              mode = (JSON.parse(vscodeData) as { mode?: unknown })?.mode
            } catch {
              return false
            }
            if (typeof mode !== 'string' || !mode) return false
            const { tr, schema } = view.state
            const textNode = schema.text(text.replace(/\r\n?/g, '\n'))
            tr.replaceSelectionWith(this.type.create({ language: mode }, textNode))
            if (tr.selection.$from.parent.type !== this.type) {
              tr.setSelection(TextSelection.near(tr.doc.resolve(Math.max(0, tr.selection.from - 2))))
            }
            tr.setMeta('paste', true)
            view.dispatch(tr)
            return true
          },
        },
      }),
      createShikiPlugin(this.name, this.options.defaultLanguage, this.options.highlighter),
    ]
  },
})
