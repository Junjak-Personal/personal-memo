import { describe, expect, it } from 'vitest'
import { buildAgentPublishPrompt, formatAstroMarkdown, inferBlogCategory } from './blog-export'

describe('블로그 초안 내보내기 포매터', () => {
  it('폴더·제목·태그·시음 차트 블록을 기준으로 카테고리를 추정한다', () => {
    expect(inferBlogCategory({ content: '<div data-memo-taste-chart="{&quot;kind&quot;:&quot;sake&quot;}"></div>', title: '메모' })).toBe('Tasting')
    expect(inferBlogCategory({ folder: '일본여행', title: '도쿄 1일차' })).toBe('Travel')
    expect(inferBlogCategory({ tags: ['jpop', '가사'], title: '번역' })).toBe('Music')
    expect(inferBlogCategory({ folder: '게임/명일방주', title: '공략' })).toBe('Game')
    expect(inferBlogCategory({ folder: '일기', title: '12월 회고' })).toBe('Diary')
    expect(inferBlogCategory({ folder: '개발', title: 'Astro 7 업그레이드', tags: ['astro'] })).toBe('Web')
  })

  it('에이전트 발행 요청 프롬프트를 1줄로 만든다', () => {
    expect(
      buildAgentPublishPrompt({
        memoUrl: 'https://memo.jun-devlog.win/m/01JB0000000000000000000001',
        title: 'Nuxt 4  메모 정리',
        category: 'Web',
      }),
    ).toBe('https://memo.jun-devlog.win/m/01JB0000000000000000000001 (Nuxt 4 메모 정리) 메모를 astro-blog Web 카테고리 초안 PR로 발행해줘.')

    expect(
      buildAgentPublishPrompt({
        memoUrl: 'https://memo.jun-devlog.win/m/01JB0000000000000000000001',
        title: '   ',
        category: 'Diary',
      }),
    ).toBe('https://memo.jun-devlog.win/m/01JB0000000000000000000001 메모를 astro-blog Diary 카테고리 초안 PR로 발행해줘.')
  })

  it('Astro frontmatter를 만들고 특수문자가 있는 제목·태그를 안전하게 YAML로 직렬화한다', () => {
    const result = formatAstroMarkdown({
      title: 'Astro: MDX & #태그 정리',
      content: '본문입니다.',
      date: '2026-12-30',
      tags: ['astro', 'vue:3', '#nuxt'],
      category: 'Web',
    })

    expect(result.created).toBe('2026-12-30')
    expect(result.warnings).toEqual([])
    expect(result.markdown).toBe(
      [
        '---',
        'title: "Astro: MDX & #태그 정리"',
        'category: Web',
        'created: 2026-12-30',
        'tags: [astro, "vue:3", nuxt]',
        '---',
        '',
        '본문입니다.',
        '',
      ].join('\n'),
    )
  })

  it('date가 없으면 created ISO의 날짜, 둘 다 없으면 현재 KST 날짜를 사용한다', () => {
    const fromCreated = formatAstroMarkdown({
      title: '초안',
      content: '내용',
      created: '2026-11-17T22:10:00+09:00',
    })
    expect(fromCreated.created).toBe('2026-11-17')

    const fromNow = formatAstroMarkdown({
      title: '초안',
      content: '내용',
      now: new Date('2026-12-30T16:00:00Z'), // KST 2026-12-31 01:00
    })
    expect(fromNow.created).toBe('2026-12-31')
  })

  it('내부 링크를 일반 텍스트로 바꾸고 void HTML 태그와 메모 전용 블록을 정리한다', () => {
    const content = [
      '관련 글 [이전 메모](/m/01JB0000000000000000000001)과 <a href="/m/01JB0000000000000000000002">다른 메모</a>를 참고하세요.',
      '',
      '첨부 [설계서.pdf](/api/attachments/01JB0000000000000000000003) 확인.',
      '',
      '![화면](assets/01JB0000000000000000000004.webp)',
      '<img src="assets/01JB0000000000000000000005.png" alt="확대" width="600">',
      '줄바꿈<br>테스트',
      '',
      '<div data-memo-drawing="{&quot;version&quot;:1,&quot;height&quot;:420,&quot;scene&quot;:null}"></div>',
      '',
      '<div data-memo-taste-chart="{&quot;version&quot;:2,&quot;kind&quot;:&quot;sake&quot;}"></div>',
      '',
      '<div data-memo-columns="2"><div data-memo-column><p>좌</p></div><div data-memo-column><p>우</p></div></div>',
    ].join('\n')

    const result = formatAstroMarkdown({
      title: '복합 메모',
      content,
      date: '2026-12-30',
      category: 'Web',
    })

    expect(result.markdown).toContain('관련 글 이전 메모과 다른 메모를 참고하세요.')
    expect(result.markdown).not.toContain('/m/01JB')
    expect(result.markdown).toContain('첨부 설계서.pdf 확인.')
    expect(result.markdown).not.toContain('/api/attachments/')
    expect(result.markdown).toContain('<img src="assets/01JB0000000000000000000005.png" alt="확대" width="600" />')
    expect(result.markdown).toContain('줄바꿈<br />테스트')
    expect(result.markdown).toContain('{/* TODO(blog): Excalidraw 다이어그램을 Mermaid 또는 이미지로 변환하세요 */}')
    expect(result.markdown).toContain('{/* TODO(blog): 시음 차트 데이터를 Tasting frontmatter/본문으로 옮기세요 */}')
    expect(result.markdown).toContain('{/* TODO(blog): 다단 레이아웃(data-memo-columns)을 일반 문단으로 정리하세요 */}')
    expect(result.warnings).toEqual([
      { kind: 'image', count: 2, label: '이미지 2건' },
      { kind: 'drawing', count: 1, label: '다이어그램 1건' },
      { kind: 'taste-chart', count: 1, label: '시음 차트 1건' },
      { kind: 'columns', count: 1, label: '다단 블록 1건' },
      { kind: 'attachment', count: 1, label: '첨부파일 1건 제외' },
    ])
  })

  it('코드 블록과 인라인 코드 안의 링크·HTML 태그는 건드리지 않는다', () => {
    const content = [
      '인라인 예시 `[유지](/m/01JB0000000000000000000001)` 와 `<img src="assets/a.png">`.',
      '',
      '```md',
      '[코드 링크](/m/01JB0000000000000000000001)',
      '<img src="assets/code.png" width="100">',
      '<div data-memo-drawing="{}"></div>',
      '```',
    ].join('\n')

    const result = formatAstroMarkdown({
      title: '코드 보존',
      content,
      date: '2026-12-30',
      category: 'Web',
    })

    expect(result.markdown).toContain('`[유지](/m/01JB0000000000000000000001)`')
    expect(result.markdown).toContain('`<img src="assets/a.png">`')
    expect(result.markdown).toContain('[코드 링크](/m/01JB0000000000000000000001)')
    expect(result.markdown).toContain('<img src="assets/code.png" width="100">')
    expect(result.markdown).toContain('<div data-memo-drawing="{}"></div>')
    expect(result.warnings).toEqual([])
  })
})
