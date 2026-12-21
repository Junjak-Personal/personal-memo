import { describe, expect, it, vi } from 'vitest'
import type { HighlighterCore, LanguageRegistration } from 'shiki/core'
import {
  CODE_BLOCK_THEMES,
  createLazyCodeHighlighter,
  resolveCodeLanguage,
  SUPPORTED_CODE_LANGUAGES,
} from './editor-code-block'

const BLOCK_PROPERTIES_LANGUAGES = [
  'javascript', 'typescript', 'jsx', 'tsx',
  'python', 'go', 'rust', 'java', 'kotlin', 'swift',
  'c', 'cpp', 'csharp',
  'html', 'css', 'scss',
  'json', 'yaml', 'toml',
  'bash', 'sql', 'markdown', 'dockerfile',
] as const

describe('코드 블록 언어 해석과 alias 매핑', () => {
  it('BlockProperties 지원 언어 전체가 그대로 매핑된다', () => {
    for (const lang of BLOCK_PROPERTIES_LANGUAGES) {
      expect(resolveCodeLanguage(lang)).toBe(lang)
    }
  })

  it.each([
    ['js', 'javascript'],
    ['MJS', 'javascript'],
    ['ts', 'typescript'],
    ['  TypeScript  ', 'typescript'],
    ['py', 'python'],
    ['python3', 'python'],
    ['golang', 'go'],
    ['rs', 'rust'],
    ['kt', 'kotlin'],
    ['c++', 'cpp'],
    ['cxx', 'cpp'],
    ['c#', 'csharp'],
    ['cs', 'csharp'],
    ['yml', 'yaml'],
    ['sh', 'bash'],
    ['zsh', 'bash'],
    ['shell', 'bash'],
    ['md', 'markdown'],
    ['docker', 'dockerfile'],
    ['gql', 'graphql'],
    ['rb', 'ruby'],
    ['ps1', 'powershell'],
    ['tf', 'hcl'],
  ])('흔한 alias %s → %s 로 해석한다', (input, expected) => {
    expect(resolveCodeLanguage(input)).toBe(expected)
  })

  it.each([null, undefined, '', '   ', 'plain', 'plaintext', 'text', 'txt', 'unknown-lang-xyz'])(
    '평문 또는 미지원 언어 %s 는 null 로 fallback 한다',
    (input) => {
      expect(resolveCodeLanguage(input)).toBeNull()
    },
  )
})

describe('경량 Shiki 지연 로더', () => {
  it('초기에는 하이라이터를 생성하지 않고 코드블록 등장 시에만 요청 언어를 중복 없이 로드한다', async () => {
    const loaded = new Set<string>()
    const loadLanguage = vi.fn(async (reg: LanguageRegistration[]) => {
      for (const item of reg) loaded.add(item.name)
    })
    const codeToTokens = vi.fn((code: string, options: { lang: string }) => ({
      tokens: [[{ content: code, offset: 0, htmlStyle: { color: '#111', '--shiki-dark': '#eee' } }]],
      bg: '#fff;--shiki-dark-bg:#000',
      fg: '#111;--shiki-dark:#eee',
      lang: options.lang,
    }))
    const fakeCore = {
      getLoadedLanguages: () => [...loaded],
      loadLanguage,
      codeToTokens,
    } as unknown as HighlighterCore

    const createCore = vi.fn(async () => fakeCore)
    const loadLanguageModule = vi.fn(async (lang: string) => [{ name: lang }] as unknown as LanguageRegistration[])
    const service = createLazyCodeHighlighter({ createCore, loadLanguageModule })

    expect(service.getHighlighter()).toBeNull()
    expect(service.tokenize('const a = 1', 'ts')).toBeNull()
    expect(createCore).not.toHaveBeenCalled()

    // 동시 요청에서도 core·언어 모듈을 각각 1회만 로드한다
    const [first, second] = await Promise.all([
      service.ensureForLanguages(['ts', 'typescript']),
      service.ensureForLanguages(['typescript']),
    ])
    expect(first || second).toBe(true)
    expect(createCore).toHaveBeenCalledTimes(1)
    expect(loadLanguageModule).toHaveBeenCalledExactlyOnceWith('typescript')

    // 이미 로드된 언어는 다시 로드하지 않는다
    expect(await service.ensureForLanguages(['ts'])).toBe(false)
    expect(loadLanguageModule).toHaveBeenCalledTimes(1)

    // 미지원 언어는 모듈을 로드하지 않고 plaintext 로 안전하게 fallback 한다
    expect(await service.ensureForLanguages(['unknown-xyz'])).toBe(false)
    service.tokenize('hello', 'unknown-xyz')
    expect(codeToTokens).toHaveBeenLastCalledWith('hello', {
      lang: 'plaintext',
      themes: CODE_BLOCK_THEMES,
    })
  })

  it('언어 모듈 로드에 실패해도 예외를 던지지 않고 plaintext 로 fallback 하며 재시도 루프를 만들지 않는다', async () => {
    const fakeCore = {
      getLoadedLanguages: () => [],
      loadLanguage: vi.fn(),
      codeToTokens: vi.fn(() => ({ tokens: [], bg: '#fff', fg: '#000' })),
    } as unknown as HighlighterCore
    const loadLanguageModule = vi.fn(async () => { throw new Error('chunk load failed') })
    const service = createLazyCodeHighlighter({
      createCore: async () => fakeCore,
      loadLanguageModule,
    })

    expect(await service.ensureForLanguages(['python'])).toBe(true) // core 초기화
    expect(await service.ensureForLanguages(['python'])).toBe(false) // 실패 기억
    expect(loadLanguageModule).toHaveBeenCalledTimes(1)
    service.tokenize('print(1)', 'python')
    expect(fakeCore.codeToTokens).toHaveBeenCalledWith('print(1)', {
      lang: 'plaintext',
      themes: CODE_BLOCK_THEMES,
    })
  })

  it('실제 shiki/core JS 엔진으로 BlockProperties 언어와 듀얼 테마(light/dark)를 WASM 없이 하이라이트한다', async () => {
    const service = createLazyCodeHighlighter()
    expect(await service.ensureForLanguages(['ts', 'sh', 'unknown-lang'])).toBe(true)

    const tsTokens = service.tokenize('const answer = 42', 'js')
    // js 는 아직 로드되지 않았으므로 plaintext fallback
    expect(tsTokens?.tokens[0]?.length).toBe(1)

    const highlighted = service.tokenize('const answer = 42', 'ts')
    expect(highlighted).not.toBeNull()
    expect(highlighted?.bg).toContain('--shiki-dark-bg')
    expect(highlighted?.fg).toContain('--shiki-dark')
    const firstToken = highlighted?.tokens[0]?.[0]
    expect(firstToken?.content).toBe('const')
    expect(firstToken?.htmlStyle?.color).toBeTruthy()
    expect(firstToken?.htmlStyle?.['--shiki-dark']).toBeTruthy()

    const shHighlighted = service.tokenize('echo "hi"', 'zsh')
    expect(shHighlighted?.tokens[0]?.length).toBeGreaterThan(1)

    // 미지원 언어도 에러 없이 plaintext 로 토큰화한다
    const fallback = service.tokenize('raw text', 'not-a-real-lang')
    expect(fallback?.tokens[0]?.[0]?.content).toBe('raw text')
  })

  it('지원 언어 목록 전체가 JS 엔진에서 오류 없이 로드된다', async () => {
    const service = createLazyCodeHighlighter()
    const changed = await service.ensureForLanguages(SUPPORTED_CODE_LANGUAGES)
    expect(changed).toBe(true)
    const loaded = new Set(service.getHighlighter()?.getLoadedLanguages() ?? [])
    for (const lang of BLOCK_PROPERTIES_LANGUAGES) {
      expect(loaded.has(lang)).toBe(true)
    }
  })
})
