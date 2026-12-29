import { describe, expect, it, vi } from 'vitest'
import { safeNext } from './safe-next'
import {
  buildLauncherUrl,
  clearMemoAutofocus,
  consumeMemoAutofocus,
  consumePendingQuickSearch,
  createActionGuard,
  deriveTitleFromText,
  LAUNCHER_URLS,
  parseUrlAction,
  requestMemoAutofocus,
  requestPendingQuickSearch,
  resolveNewMemoPayload,
  sanitizeActionFolder,
  sanitizeActionText,
  sanitizeActionTitle,
  stripActionQuery,
} from './url-actions'

describe('URL 딥링크 액션 파싱 (BTT · Floe · Raycast)', () => {
  it('/new 경로와 folder/title 파라미터를 파싱하고 정규화한다', () => {
    expect(parseUrlAction('/new', {})).toEqual({ kind: 'new', folder: '', title: '', content: '' })
    expect(parseUrlAction('/new', { folder: '/업무/회의/', title: ' 주간\n회의록 ' })).toEqual({
      kind: 'new',
      folder: '업무/회의',
      title: '주간 회의록',
      content: '',
    })
  })

  it('Floe ?text={text} 단일 줄 메모는 제목을 추출하고 본문에도 자연스럽게 남긴다', () => {
    expect(parseUrlAction('/new', { text: '우유 사기' })).toEqual({
      kind: 'new',
      folder: '',
      title: '우유 사기',
      content: '우유 사기',
    })
  })

  it('Floe ?text={text} 여러 줄 메모는 첫 줄을 제목, 나머지를 본문으로 분리한다', () => {
    expect(parseUrlAction('/new', { text: '장보기 목록\n- 우유\n- 계란' })).toEqual({
      kind: 'new',
      folder: '',
      title: '장보기 목록',
      content: '- 우유\n- 계란',
    })
    expect(parseUrlAction('/new', { text: '# 회의록\r\n\r\n안건 1\r\n안건 2' })).toEqual({
      kind: 'new',
      folder: '',
      title: '회의록',
      content: '안건 1\n안건 2',
    })
  })

  it('첫 줄이 길어 잘리거나 파일명 금지 문자뿐이면 본문 전체를 잃지 않는다', () => {
    const longLine = '가'.repeat(100)
    const longResult = resolveNewMemoPayload({ title: '', text: `${longLine}\n둘째 줄` })
    expect(longResult.title).toBe('가'.repeat(80))
    expect(longResult.content).toBe(`${longLine}\n둘째 줄`)

    const symbolsOnly = resolveNewMemoPayload({ title: '', text: '///:::***' })
    expect(symbolsOnly.title).toBe('')
    expect(symbolsOnly.content).toBe('///:::***')

    expect(deriveTitleFromText('...foo/bar:baz?')).toBe('foo bar baz')
  })

  it('title 이 명시되면 title 을 우선하고 text/content/body 를 본문으로 사용한다', () => {
    expect(parseUrlAction('/new', { title: '직접 제목', text: '첫 줄\n둘째 줄' })).toEqual({
      kind: 'new',
      folder: '',
      title: '직접 제목',
      content: '첫 줄\n둘째 줄',
    })
    expect(parseUrlAction('/new', { content: '컨텐츠 별칭' })).toEqual({
      kind: 'new',
      folder: '',
      title: '컨텐츠 별칭',
      content: '컨텐츠 별칭',
    })
    expect(parseUrlAction('/new', { body: '바디 별칭' })).toEqual({
      kind: 'new',
      folder: '',
      title: '바디 별칭',
      content: '바디 별칭',
    })
    expect(parseUrlAction('/new', { text: '   \n  ' })).toEqual({
      kind: 'new',
      folder: '',
      title: '',
      content: '',
    })
  })

  it('/?action=new|search|todos|calendar 와 별칭을 파싱한다', () => {
    expect(parseUrlAction('/', { action: 'new', folder: '개인', text: '빠른 메모' })).toEqual({
      kind: 'new',
      folder: '개인',
      title: '빠른 메모',
      content: '빠른 메모',
    })
    expect(parseUrlAction('/', { action: 'search' })).toEqual({ kind: 'search' })
    expect(parseUrlAction('/', { action: 'todos' })).toEqual({ kind: 'todos' })
    expect(parseUrlAction('/', { action: 'todo' })).toEqual({ kind: 'todos' })
    expect(parseUrlAction('/', { action: 'calendar' })).toEqual({ kind: 'calendar' })
    expect(parseUrlAction('/', { action: 'today' })).toEqual({ kind: 'calendar' })
    expect(parseUrlAction('/', { action: 'unknown' })).toBeNull()
    expect(parseUrlAction('/todo', { action: 'new' })).toBeNull()
  })

  it('stripActionQuery 는 액션 파라미터만 제거하고 나머지 쿼리는 보존한다', () => {
    expect(stripActionQuery({ action: 'search', folder: 'a', title: 'b', text: 'c', content: 'd', body: 'e', keep: '1' })).toEqual({
      keep: '1',
    })
  })

  it('파라미터 정규화가 제어 문자와 길이 상한을 지킨다', () => {
    expect(sanitizeActionFolder('/\u0000업무/')).toBe('업무')
    expect(sanitizeActionTitle('a'.repeat(250)).length).toBe(200)
    expect(sanitizeActionText('hello\u0007\r\nworld')).toBe('hello\nworld')
  })

  it('외부 런처 URL 목록에 Floe 빠른 메모 템플릿과 BTT 경로가 포함된다', () => {
    const floe = LAUNCHER_URLS.find((item) => item.id === 'floe')
    expect(floe?.path).toBe('/new?text={text}')
    expect(buildLauncherUrl('https://memo.jun-devlog.win/', floe!.path)).toBe('https://memo.jun-devlog.win/new?text={text}')
  })

  it('미로그인 복귀용 safeNext 가 /new?text=... 와 /?action=... 경로를 보존한다', () => {
    expect(safeNext('/new?text=%EC%9A%B0%EC%9C%A0')).toBe('/new?text=%EC%9A%B0%EC%9C%A0')
    expect(safeNext('/?action=search')).toBe('/?action=search')
    expect(safeNext('/?action=new&folder=work&text=hello')).toBe('/?action=new&folder=work&text=hello')
  })
})

describe('중복 메모 생성 방지 가드 (createActionGuard)', () => {
  it('동시 진입(busy)과 같은 토큰 재실행(duplicate)을 차단한다', async () => {
    const guard = createActionGuard()
    let release!: () => void
    const blocker = new Promise<void>((resolve) => { release = resolve })
    const task = vi.fn(async () => {
      await blocker
      return 'memo-1'
    })

    const first = guard.run('1:/new?text=hello', task)
    expect(guard.isInFlight()).toBe(true)

    const concurrent = await guard.run('1:/new?text=hello', task)
    expect(concurrent).toEqual({ status: 'busy' })

    release()
    expect(await first).toEqual({ status: 'executed', value: 'memo-1' })
    expect(guard.isInFlight()).toBe(false)
    expect(guard.hasCompleted('1:/new?text=hello')).toBe(true)

    const duplicate = await guard.run('1:/new?text=hello', task)
    expect(duplicate).toEqual({ status: 'duplicate' })
    expect(task).toHaveBeenCalledTimes(1)

    // 새 히스토리 위치의 호출은 정상 실행된다
    const nextRun = await guard.run('2:/new?text=hello', async () => 'memo-2')
    expect(nextRun).toEqual({ status: 'executed', value: 'memo-2' })
  })

  it('생성 실패 시에는 토큰을 소비하지 않아 수동 재시도를 허용한다', async () => {
    const guard = createActionGuard()
    await expect(guard.run('1:/new', async () => { throw new Error('network') })).rejects.toThrow('network')
    expect(guard.isInFlight()).toBe(false)
    expect(guard.hasCompleted('1:/new')).toBe(false)

    const retry = await guard.run('1:/new', async () => 'memo-retried')
    expect(retry).toEqual({ status: 'executed', value: 'memo-retried' })
  })
})

describe('일회성 자동 포커스·빠른 검색 신호', () => {
  it('요청한 메모 ID 에만 한 번 소비된다', () => {
    clearMemoAutofocus()
    requestMemoAutofocus('memo-abc')
    expect(consumeMemoAutofocus('memo-other')).toBe(false)
    expect(consumeMemoAutofocus('memo-abc')).toBe(true)
    expect(consumeMemoAutofocus('memo-abc')).toBe(false)
  })

  it('빠른 검색 열기 신호는 한 번만 소비된다', () => {
    expect(consumePendingQuickSearch()).toBe(false)
    requestPendingQuickSearch()
    expect(consumePendingQuickSearch()).toBe(true)
    expect(consumePendingQuickSearch()).toBe(false)
  })
})
