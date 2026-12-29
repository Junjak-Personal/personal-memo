<script setup lang="ts">
/**
 * 메모 한 장 — 위 툴바 + 가운데 문서 (설계문서 §7.4, 에디터 템플릿과 같은 배치).
 * 에디터 기능은 nuxt-ui-templates/editor 에 있는 것 전부에서 멘션·AI·공동 편집을 뺀 것이다 (§7.3.1).
 * 저장은 useMemoAutosave, 폰의 네이티브 툴바는 useNativeBridge 가 맡는다.
 */
import type { EditorEmojiMenuItem } from '@nuxt/ui'
import type { Editor as CoreEditor, EditorEvents } from '@tiptap/core'
import type { EditorState } from '@tiptap/pm/state'
import { CellSelection } from '@tiptap/pm/tables'
import type { EditorView } from '@tiptap/pm/view'
import type { Editor, JSONContent } from '@tiptap/vue-3'
import type { RouteLocationNormalized } from 'vue-router'
import { MAX_MEMO_CONTENT_LENGTH, type Memo } from '#shared/types/memo'
import { toDisplaySrc, toOriginalSrc, toStoredSrc } from '#shared/utils/asset-path'
import { ATTACHMENT_NAME_HEADER } from '#shared/utils/attachments'
import { cleanTags, MAX_TAG_LENGTH, MAX_TAGS, sameTags, TAG_DELIMITER } from '#shared/utils/tags'
import { isScheduled } from '#shared/utils/todo'
import { MemoDrawingWithView } from '~/components/editor/memo-drawing-node-view'
import { MemoTasteChartWithView } from '~/components/editor/memo-taste-chart-node-view'
import { equivalentEditorMarkdown } from '~/utils/canonical-editor-markdown'
import { getLoadedEmojiItems, hasEmojiShortcode, loadEmojiData, MemoEmoji } from '~/utils/editor-emoji'
import { memoExtensions } from '~/utils/editor-extensions'
import { MemoBlockSelection } from '~/utils/editor-interactions'
import { MemoOutlineExtension } from '~/utils/memo-outline'
import { createDrawing, drawingMarkdown, type DrawingSize } from '~/utils/memo-drawing'
import { type MemoDraft, markDraftConflict, notifyDraftRemoved, notifyDraftUpserted, notifyMemoSaved, removeDraft, removeSavedDraft, writeDraft } from '~/utils/memo-drafts'
import { checkActiveMemoRefresh, defaultMemoRawFetcher, memoEtags } from '~/utils/memo-refresh'
import { consumeMemoAutofocus } from '~/utils/url-actions'
import { AttachmentDownload, AttachmentUpload } from './editor/AttachmentUploadExtension'
import { ImageUpload } from './editor/ImageUploadExtension'
import { blockHandleOptions, blockHandleUi } from './editor/drag-handle-options'
import MobileBlockMove from './editor/MobileBlockMove.vue'
import { applyMemoPaste, type MemoPasteMode } from '~/utils/editor-paste'
import {
  bubbleToolbarItems,
  editorHandlers,
  dragHandleItems,
  imageToolbarItems,
  mobileToolbarItems,
  suggestionItems,
  tableToolbarItems,
  toolbarItems,
} from './editor/items'
import LinkPopover from './editor/LinkPopover.vue'
import MemoActions from './MemoActions.vue'
import MemoCalendarSyncBadge from './MemoCalendarSyncBadge.vue'
import MemoSaveStatus from './MemoSaveStatus.vue'
import MemoOutline from './MemoOutline.vue'
import MemoBacklinks from './MemoBacklinks.vue'
import MemoLinkSuggestions from './MemoLinkSuggestions.vue'
import MemoFindReplace from './MemoFindReplace.vue'
import MemoListToolbar from './editor/MemoListToolbar.vue'
import MemoPasteMenu from './editor/MemoPasteMenu.vue'
import BlockProperties from './editor/BlockProperties.vue'
import { canonicalMarkdown, createMarkdownComparator, type SaveState, useMemoAutosave } from './useMemoAutosave'
import { useMemoImages } from './useMemoImages'
import { useNativeBridge } from './useNativeBridge'

const LinkDialog = defineAsyncComponent(() => import('./editor/LinkDialog.vue'))
const MemoDrawingDialog = defineAsyncComponent(() => import('./editor/MemoDrawingDialog.vue'))
const MemoSourceDialog = defineAsyncComponent(() => import('./MemoSourceDialog.vue'))

interface MenuContext {
  // 말풍선 툴바의 shouldShow 는 vue-3 Editor 가 아니라 core Editor 를 넘긴다
  editor: CoreEditor
  view: EditorView
  state: EditorState
}

const props = defineProps<{ memoId: string }>()

const emit = defineEmits<{ renamed: [from: string, to: string] }>()

const toast = useToast()
const route = useRoute()
const { tree, refresh: refreshTree } = useMemoTree()
const lastScreen = useLastScreen()
const activeMemo = useActiveMemo()
const mobileMenu = useMobileMenuNavigation()
const startup = useStartupLoading()
// await 뒤에 현재 route/id를 읽으면 새 요청으로 바뀔 수 있다. 이 문서를 만든 요청을 미리 고정한다.
const openingMemoId = props.memoId
const openingReloadTick = activeMemo.tick.value
const reloadScroll = useState<{ memoId: string; tick: number; top: number } | null>('memo-reload-scroll', () => null)
const menuSequence = mobileMenu.pending.value?.memoId === openingMemoId ? mobileMenu.pending.value.sequence : null
const calendarSync = useCalendarSyncStatus()
const todo = useTodo()
const navigation = useMemoNavigation()
const share = usePublicMemo()
const header = useAppHeader()

const { data: memo, error } = await useAsyncData(
  /*
   * tick 을 넣는다 — 같은 메모를 다시 세울 때([id].vue) 새 화면이 붙기 전까지 이전 화면이 떠 있어서, key 가 같으면
   * 이전 화면의 데이터를 나눠 쓰고 새로 받지 않는다 (폴더를 옮긴 뒤에도 옛 폴더·이미지 주소가 나왔다 — 2026-10-16 실측)
   */
  `memo-${openingMemoId}#${openingReloadTick}`,
  () => memoEtags.fetchFull(props.memoId, defaultMemoRawFetcher(), 15_000),
  // 열 때마다 서버에서 새로 받는다 — 옮기거나 밖에서 고친 뒤 다시 세울 때 옛 내용이 나오면 안 된다
  { getCachedData: () => undefined },
)

const restoredFallback = lastScreen.resolveRestoredMemo(openingMemoId, {
  status: apiStatus(error.value),
  unreadable: memo.value?.unreadable,
})
if (restoredFallback && route.path === memoPath(openingMemoId)) {
  await navigateTo('/', { replace: true })
}
if (!restoredFallback && memo.value?.content && hasEmojiShortcode(memo.value.content)) {
  await loadEmojiData().catch(() => {})
}

const rootRef = useTemplateRef('rootRef')
const titleRef = useTemplateRef<HTMLTextAreaElement>('titleRef')
// 타입을 적는다 — 템플릿이 autosave 를 쓰고 autosave 가 editorRef 를 써서 추론이 순환한다
const editorRef = useTemplateRef<{ editor?: Editor }>('editorRef')
const findReplaceRef = useTemplateRef<{ show: () => void; close: () => void }>('findReplaceRef')
const outlineRef = useTemplateRef<{ show: () => void; close: () => void; toggle: () => void; expandAll: () => void }>('outlineRef')
const blockMoveRef = useTemplateRef<{ enter: () => void; finish: () => void }>('blockMoveRef')
const sourceDialogRef = useTemplateRef<{ requestClose: () => void }>('sourceDialogRef')
const outlineCount = ref(0)
const showHeaderTitle = ref(false)
let titleObserver: IntersectionObserver | null = null
/** 입력칸의 제목 */
const title = ref(memo.value?.title ?? '')
/**
 * 저장에 싣는 제목. 제목이 바뀌면 파일 이름도 바뀌므로, 치는 도중의 「회」「회의」 마다 파일 이름이 바뀌지 않게
 * 입력이 5초 멈추거나 제목 칸을 벗어날 때만 확정한다 (본문은 1초 — 2026-10-07 사용자 요청).
 */
const savedTitle = ref(memo.value?.title ?? '')
const content = ref(memo.value?.content ?? '')
const date = ref(memo.value?.date ?? null)
const dateEnd = ref(memo.value?.dateEnd ?? null)
const tags = ref<string[]>(memo.value?.tags ?? [])
const currentFolder = ref(memo.value?.folder ?? '')
const liveMemoId = ref(memo.value?.id ?? props.memoId)
const referenceTitles = computed(() => tree.value ? new Map(tree.value.memos.filter(item => !item.unreadable).map(item => [item.id, item.title || '제목 없음'])) : null)
const selectedNode = ref<{ node: JSONContent | null; pos: number }>()
const blockMoveActive = ref(false)
const linkOpen = ref(false)
const drawingOpen = ref(false)
const drawingError = ref('')
const customHandlers = editorHandlers(openDrawingDialog)
let drawingTarget: { editor: Editor; position: () => number; release: () => void } | null = null

watch(drawingOpen, (open) => {
  if (!open) clearDrawingTarget()
})
const sourceOpen = ref(false)
const sourceContent = ref('')
const sourceSaving = ref(false)
const sourceOpening = ref(false)
const sourceError = ref('')
const sourceMemo = shallowRef<Memo | null>(null)
const sourceDraft = shallowRef<MemoDraft | null>(null)
const sourceStored = ref(true)
let sourceRequest: Promise<boolean> | null = null
let alive = true
let editRevision = 0
const remoteChanged = ref(false)
const remoteChecking = ref(false)
const remoteChangeMessage = '다른 곳에서 메모가 바뀌었습니다'
const formatChangeMessage = '앱에서 저장하면 문서 형식이 바뀝니다'
const blockProperties = useTemplateRef<{ show: () => void }>('blockProperties')
/** 원본 보기 창에 띄울 원본 주소 */
const originalUrl = ref<string | null>(null)
/** 원본 보기 — 화면에 맞춤 / 원래 크기 (확대가 막혀 있어서 원래 크기로 보고 밀어서 본다) */
const originalFit = ref(true)

const folder = memo.value?.folder ?? ''
/** 터치 화면에서는 글자 말풍선 툴바를 끈다 — iOS 복사/붙여넣기 메뉴와 같은 자리에 겹친다 (설계문서 §7.3) */
const coarsePointer = window.matchMedia('(pointer: coarse)').matches
/** PC/모바일 헤더 툴바를 활성 뷰포트에만 1개 마운트해 숨겨진 중복 리스너·dry-run을 막는다 */
const desktopMedia = window.matchMedia('(min-width: 1024px)')
const isDesktop = ref(desktopMedia.matches)
function onDesktopMediaChange(event: MediaQueryListEvent) {
  isDesktop.value = event.matches
}
const editorInstance = computed(() => editorRef.value?.editor)
const memoImageToolbarItems = computed(() =>
  editorInstance.value ? imageToolbarItems(editorInstance.value, { showOriginal, editProperties: editBlockProperties }) : [],
)
const memoTableToolbarItems = computed(() =>
  editorInstance.value ? tableToolbarItems(editorInstance.value) : [],
)
const memoDragHandleItems = computed(() =>
  editorInstance.value ? dragHandleItems(editorInstance.value, selectedNode.value) : [],
)
const autosave = memo.value
  ? useMemoAutosave({
      memo: memo.value,
      read: () => ({ title: savedTitle.value, content: content.value, date: date.value, dateEnd: dateEnd.value, tags: tags.value }),
      normalize: (markdown) => {
        const manager = editorRef.value?.editor?.markdown
        return manager ? manager.serialize(manager.parse(markdown)) : markdown
      },
      formatEquivalent: (original, roundTrip) => {
        const manager = editorRef.value?.editor?.markdown
        return !!manager && equivalentEditorMarkdown(manager.instance, original, roundTrip)
      },
      onSaved,
    })
  : null
const { uploadImage, insertImageFiles, onPaste } = useMemoImages({
  getEditor: () => editorRef.value?.editor,
  currentMemoId: () => autosave?.currentId() ?? props.memoId,
})
const bridge = useNativeBridge(() => editorRef.value?.editor, () => (linkOpen.value = true))
/** 제목을 확정하지 않은 채면 「저장됨」 대신 「고치는 중」 */
const saveState = computed<SaveState>(() => {
  const state = autosave?.state.value ?? { status: 'saved' }
  return state.status === 'saved' && title.value !== savedTitle.value ? { status: 'dirty' } : state
})
const floatingNotice = computed(() => {
  if (sourceOpen.value || sourceOpening.value || blockMoveActive.value) return null
  if (saveState.value.status === 'format') return { kind: 'format', title: formatChangeMessage } as const
  return remoteChanged.value ? { kind: 'remote', title: remoteChangeMessage } as const : null
})
if (autosave) activeMemo.register({ id: autosave.currentId, folder: () => currentFolder.value, flush: flushAll, refresh: refreshCurrentMemo })
/** 할 일 체크 — 사이드바 트리가 원본이다(useTodo). 이 메모가 할 일이 아니면 null */
const todoDone = computed(() => (autosave ? (todo.find(autosave.currentId())?.done ?? null) : null))
const todoPriority = computed(() => (autosave ? (todo.find(autosave.currentId())?.priority ?? 'medium') : 'medium'))
const isPublicMemo = computed(() => (autosave ? share.isPublic(autosave.currentId()) : false))

watch(
  () => ({
    state: saveState.value,
    draftStored: autosave?.draftStored.value ?? true,
  }),
  ({ state, draftStored }) => {
    if (!autosave) {
      header.setActiveSave(null)
      return
    }
    header.setActiveSave(
      {
        status: state.status,
        message: state.status === 'error' ? state.message : undefined,
        draftStored,
      },
      () => void autosave.save(),
    )
  },
  { immediate: true },
)
/**
 * 이 기기에 저장하지 못한 수정이 남아 있으면 (오프라인 보호 — memo-drafts):
 * - 서버가 그 뒤로 바뀌지 않았으면 바로 되살려 저장한다
 * - 바뀌었거나 이미 충돌로 거절됐으면 사람이 고른다 (조용히 덮지 않는다)
 */
const draftOnOpen = autosave?.pendingDraft() ?? null
const restoredSource = !!draftOnOpen?.source && !draftOnOpen.conflict && draftOnOpen.baseVersion === memo.value?.version
const restoredDraft = !!draftOnOpen && !draftOnOpen.source && draftOnOpen.review !== 'format' && !draftOnOpen.conflict && draftOnOpen.baseVersion === memo.value?.version
const staleDraft = ref<MemoDraft | null>(draftOnOpen && !restoredDraft && !restoredSource ? draftOnOpen : null)
if (draftOnOpen && restoredDraft) applyDraft(draftOnOpen)
if (draftOnOpen && restoredSource && memo.value) {
  autosave?.pause()
  sourceMemo.value = memo.value
  sourceContent.value = draftOnOpen.input.content
  sourceDraft.value = draftOnOpen
  sourceOpen.value = true
}
const emojiItems = shallowRef<EditorEmojiMenuItem[]>(getLoadedEmojiItems())
let emojiMenuLoading = false
const emojiSuggestion = {
  allow: ({ editor }: { editor: CoreEditor }) => {
    if (emojiItems.value.length > 0) return true
    if (!emojiMenuLoading) {
      emojiMenuLoading = true
      void loadEmojiData()
        .then((data) => {
          emojiItems.value = data.emojiMenuItems
          if (alive && !editor.isDestroyed) {
            editor.view.dispatch(editor.state.tr.setMeta('memoEmojiLoaded', true))
          }
        })
        .catch(() => {})
        .finally(() => {
          emojiMenuLoading = false
        })
    }
    return false
  },
}
const extensions = memoExtensions(
  {
    toDisplay: (src: string) => toDisplaySrc(folder, src),
    toStored: (src: string) => toStoredSrc(folder, src),
  },
  [ImageUpload.configure({ upload: uploadImage }), AttachmentUpload.configure({ upload: uploadAttachment }), AttachmentDownload, MemoOutlineExtension, MemoEmoji],
  {
    interactive: true,
    title: (id, fallback) => referenceTitles.value ? (referenceTitles.value.get(id) ?? '삭제되었거나 열 수 없는 메모') : fallback,
    onOpen: (id) => { void navigateTo(memoPath(id)) },
  },
  MemoDrawingWithView,
  MemoTasteChartWithView,
)
const editorProps = {
  attributes: { autocorrect: 'on', autocapitalize: 'off' },
  // 이미지 파일이 먼저, 그다음 마크다운 원문 글 (pasteMarkdown)
  handlePaste: (_view: EditorView, event: ClipboardEvent) => insertImageFiles([...(event.clipboardData?.files ?? [])]) || pasteMarkdown(event),
  handleDrop: (view: EditorView, event: DragEvent, _slice: unknown, moved: boolean) =>
    !moved && insertImageFiles([...(event.dataTransfer?.files ?? [])], view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos),
}

useShortcutHandlers({
  'find-in-memo': (event) => {
    const editor = editorRef.value?.editor
    if (blockMoveActive.value || sourceOpen.value || !editor || editor.isDestroyed) return false
    const target = event.target instanceof Element ? event.target : null
    if (target?.closest('[data-testid="sidebar-search-input"]')) return false
    outlineRef.value?.expandAll()
    findReplaceRef.value?.show()
  },
  'toggle-outline': () => {
    if (blockMoveActive.value || sourceOpen.value || outlineCount.value === 0) return false
    outlineRef.value?.toggle()
  },
  'toggle-source': () => {
    if (!memo.value || memo.value.unreadable || blockMoveActive.value) return false
    if (sourceOpen.value) sourceDialogRef.value?.requestClose()
    else void openSource()
  },
})

onMounted(() => {
  if (restoredFallback) return
  // Suspense가 실제로 붙인 문서만 완료한다. 취소되어 버려진 async branch는 mounted되지 않는다.
  if (menuSequence !== null) mobileMenu.memoReady(openingMemoId, menuSequence)
  const previousScroll = reloadScroll.value
  reloadScroll.value = null
  const top = previousScroll?.memoId === openingMemoId && previousScroll.tick === openingReloadTick ? previousScroll.top : 0
  if (top === 0) rootRef.value?.closest('[data-slot="body"]')?.scrollTo({ top })
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('beforeunload', beforeUnload)
  window.addEventListener('resize', resizeTitle)
  desktopMedia.addEventListener('change', onDesktopMediaChange)
  void nextTick(() => {
    resizeTitle()
    observeTitle()
  })
  finishEditorOpening(top)
  if (!error.value && memo.value && !memo.value.unreadable) void navigation.recordOpened(memo.value.id)
  if (error.value || !memo.value || !autosave) startup.memoReady(openingMemoId)
  void calendarSync.refresh()
  if (restoredDraft) {
    autosave?.changed()
    toast.add({ title: '이 기기에 보관해 둔 수정을 되살려 저장합니다' })
  }
})

onBeforeUnmount(() => {
  alive = false
  clearDrawingTarget()
  titleObserver?.disconnect()
  titleObserver = null
  header.setActiveSave(null)
  if (titleTimer) clearTimeout(titleTimer)
  document.removeEventListener('visibilitychange', onVisibility)
  window.removeEventListener('beforeunload', beforeUnload)
  window.removeEventListener('resize', resizeTitle)
  desktopMedia.removeEventListener('change', onDesktopMediaChange)
})

/** 「저장 안 하고 이동」 을 골랐다 — 다시 막지 않는다 */
let discarding = false

/** 다른 화면으로 가기 전에 고친 것을 저장한다. 못 하면 가지 않는다 — 조용히 버리지 않는다 */
onBeforeRouteLeave((to) => saveBeforeLeaving(to))
/*
 * 🔴 메모 → 메모는 같은 경로(/m/:id)라 vue-router 가 «떠나기»가 아니라 «바뀜»으로 보고 위 가드를 부르지 않는다.
 *    그래서 치고 1초 안에 다른 메모를 누르면 저장 타이머가 화면과 함께 사라져 친 글을 잃었다 (2026-10-16 실측).
 *    첫 저장으로 id 가 바뀌어 주소만 고치는 것(onRenamed)은 같은 메모라 건너뛴다.
 */
onBeforeRouteUpdate((to) => (autosave && String(to.params.id) === autosave.currentId() ? true : saveBeforeLeaving(to)))

async function saveBeforeLeaving(to: RouteLocationNormalized) {
  if (sourceRequest && !(await sourceRequest)) return false
  if (sourceDraft.value && sourceOpen.value) {
    toast.add({ color: 'warning', title: '원문 편집을 저장하거나 닫은 뒤 이동해 주세요.' })
    return false
  }
  if (!autosave || discarding || (await flushAll())) return true
  // 서버에 닿지 못했지만 이 기기에 보관했다 — 연결되면 보관함이 저장한다 (plugins/memo-drafts.client.ts)
  if (autosave.state.value.status === 'offline' && autosave.draftStored.value) {
    toast.add({ color: 'warning', title: '연결이 없어 이 기기에 보관했습니다', description: '연결되면 자동으로 저장합니다.' })
    return true
  }
  toast.add({
    color: 'error',
    title: '저장하지 못해서 이동하지 않았습니다',
    actions: [
      { label: '다시 시도', color: 'neutral', variant: 'outline', onClick: () => void autosave.save() },
      { label: '저장 안 하고 이동', color: 'error', variant: 'outline', onClick: () => void leaveWithoutSaving(to.fullPath) },
    ],
  })
  return false
}

/** 에디터 DOM이 붙을 때까지 기다린 뒤 스크롤을 복원하고 네이티브 툴바를 연결한다. */
function finishEditorOpening(top: number, tries = 30) {
  if (!alive) return
  const editor = editorRef.value?.editor
  const root = rootRef.value
  if (editor && root?.contains(editor.view.dom)) {
    if (top !== 0) root.closest('[data-slot="body"]')?.scrollTo({ top })
    bridge.attach(editor)
    startup.memoReady(openingMemoId)
    if (consumeMemoAutofocus(openingMemoId) && !memo.value?.unreadable && !sourceOpen.value) {
      if (title.value.trim() || content.value.trim()) editor.commands.focus('end')
      else titleRef.value?.focus()
    }
  }
  else if (tries > 0) requestAnimationFrame(() => finishEditorOpening(top, tries - 1))
}

async function leaveWithoutSaving(path: string) {
  discarding = true
  await navigateTo(path)
}

function onVisibility() {
  // 앱이 뒤로 가거나 탭을 바꾸면 기다리지 않고 초안을 동기 기록한 뒤 저장한다
  if (document.visibilityState === 'hidden' && !discarding && !sourceOpen.value) {
    if (autosave && saveState.value.status !== 'saved') autosave.preserveDraft({ title: title.value }, { immediate: true })
    void flushAll()
  }
}

function beforeUnload(event: BeforeUnloadEvent) {
  if (sourceDraft.value) {
    if (!sourceStored.value) { event.preventDefault(); event.returnValue = '' }
    return
  }
  if (!autosave || discarding || saveState.value.status === 'saved') return
  if (!autosave.preserveDraft({ title: title.value }, { immediate: true })) {
    event.preventDefault()
    event.returnValue = ''
  }
}

/** 자동 확인은 본문을 교체하지 않는다. 직접 갱신은 저장과 조회 사이에 추가 입력이 없는 경우만 반영한다. */
async function refreshCurrentMemo(manual: boolean) {
  if (!autosave || sourceOpen.value || sourceOpening.value || blockMoveActive.value || remoteChecking.value) return !manual
  if (manual && !(await flushAll())) return false
  if (!manual && saveState.value.status !== 'saved') return true
  const id = autosave.currentId()
  const version = autosave.currentVersion()
  remoteChecking.value = true
  try {
    const result = await checkActiveMemoRefresh({
      id,
      version,
      folder: currentFolder.value,
      getEditRevision: () => editRevision,
      isStillValid: (requestedRevision) =>
        alive
        && activeMemo.isOpen(id)
        && id === autosave.currentId()
        && version === autosave.currentVersion()
        && requestedRevision === editRevision
        && saveState.value.status === 'saved',
    })
    if (result.kind === 'stale') return !manual
    if (result.kind === 'not-modified' || result.kind === 'unchanged') {
      if (remoteChanged.value) remoteChanged.value = false
      return true
    }
    remoteChanged.value = true
    if (manual) {
      const panel = rootRef.value?.closest('[data-slot="body"]')
      if (panel) reloadScroll.value = { memoId: id, tick: activeMemo.tick.value + 1, top: panel.scrollTop }
      activeMemo.reload()
    }
    return true
  } catch (error) {
    if (manual) toast.add({ color: 'error', title: apiMessage(error, '메모를 새로고침하지 못했습니다') })
    return false
  } finally { remoteChecking.value = false }
}

async function openSource() {
  if (!autosave || !memo.value || sourceSaving.value || sourceOpening.value || sourceOpen.value) return
  sourceOpening.value = true
  sourceError.value = ''
  const blockedFormat = autosave.state.value.status === 'format'
  commitTitle()
  if (blockedFormat) autosave.preserveDraft({ title: title.value }, { immediate: true })
  if (!blockedFormat && !(await flushAll())) {
    toast.add({ color: 'warning', title: '저장 상태를 확인한 뒤 원문 편집을 열어 주세요.' })
    sourceOpening.value = false
    return
  }
  const requestedRevision = editRevision
  autosave.pause()
  try {
    const fresh = await memoEtags.fetchFull(autosave.currentId(), defaultMemoRawFetcher(), 15_000)
    if (!alive || !activeMemo.isOpen(autosave.currentId())) return
    if (requestedRevision !== editRevision) {
      autosave.resume(); autosave.changed()
      toast.add({ title: '입력이 바뀌어 원문 열기를 멈췄습니다. 다시 시도하세요.' })
      return
    }
    sourceMemo.value = fresh
    sourceContent.value = fresh.content
    sourceOpen.value = true
    if (blockedFormat) toast.add({ title: '서버 원문을 기준으로 엽니다', description: '시각 편집기에서 저장하지 못한 수정은 기기에 보관했습니다.' })
  } catch (error) { autosave.resume(); toast.add({ color: 'error', title: apiMessage(error, '원문을 불러오지 못했습니다') }) }
  finally { sourceOpening.value = false }
}

function preserveSource(raw: string) {
  const current = sourceMemo.value
  if (!current) return
  if (raw === current.content) {
    if (sourceDraft.value && removeSavedDraft(sourceDraft.value)) notifyDraftRemoved(sourceDraft.value.id)
    sourceDraft.value = null
    return
  }
  const draft: MemoDraft = { id: current.id, baseVersion: current.version, input: { title: current.title, content: raw, date: current.date, dateEnd: current.dateEnd, tags: current.tags }, savedAt: new Date().toISOString(), source: true }
  sourceDraft.value = draft
  sourceStored.value = writeDraft(draft)
  if (sourceStored.value) notifyDraftUpserted(draft)
  else sourceError.value = '기기 저장소에 보관하지 못했습니다. 창을 닫기 전에 서버에 저장해 주세요.'
}

function saveSource(raw: string): Promise<boolean> {
  if (sourceRequest) return sourceRequest
  const result = submitSource(raw).finally(() => { if (sourceRequest === result) sourceRequest = null })
  sourceRequest = result
  return result
}

async function submitSource(raw: string) {
  if (!sourceMemo.value || sourceSaving.value) return false
  preserveSource(raw)
  const draft = sourceDraft.value
  if (!draft) return false
  sourceSaving.value = true
  sourceError.value = ''
  try {
    const saved = await $fetch<Memo>(`/api/memos/${encodeURIComponent(draft.id)}`, { method: 'PUT', body: { ...draft.input, baseVersion: draft.baseVersion }, timeout: 15_000 })
    if (removeSavedDraft(draft)) notifyDraftRemoved(draft.id)
    memoEtags.onSaved(saved.id, draft.id)
    notifyMemoSaved()
    if (!alive || !activeMemo.isOpen(draft.id)) return true
    onSaved(saved, sourceMemo.value)
    sourceDraft.value = null
    sourceOpen.value = false
    void refreshTree()
    activeMemo.reload()
    return true
  } catch (error) {
    sourceError.value = apiStatus(error) === 409 ? '다른 곳에서 메모가 바뀌었습니다. 원문을 복사해 보관한 뒤 새로 불러와 비교하세요.' : apiMessage(error, '원문을 저장하지 못했습니다. 입력은 유지됩니다. 다시 시도하세요.')
    if (apiStatus(error) === 409) {
      sourceDraft.value = { ...draft, conflict: true }
      const conflicted = markDraftConflict(draft)
      if (conflicted) notifyDraftUpserted(conflicted)
      remoteChanged.value = true
    }
    return false
  } finally { sourceSaving.value = false }
}

function discardSource() {
  if (sourceDraft.value && removeSavedDraft(sourceDraft.value)) notifyDraftRemoved(sourceDraft.value.id)
  sourceDraft.value = null
  autosave?.resume()
  if (autosave && saveState.value.status !== 'saved') autosave.preserveDraft({ title: title.value }, { immediate: true })
}

function editBlockProperties() {
  blockProperties.value?.show()
}

function onSaved(saved: Memo, previous: Memo) {
  currentFolder.value = saved.folder
  liveMemoId.value = saved.id
  // 사이드바가 쓰는 것(제목·경로·날짜·태그)이 바뀌었을 때만 트리를 다시 받는다
  if (
    saved.title !== previous.title ||
    saved.path !== previous.path ||
    saved.date !== previous.date ||
    saved.tags.join('\n') !== previous.tags.join('\n')
  ) {
    void refreshTree()
  }
  // 캘린더에 보이는 것(제목·날짜)이 바뀌었으면 서버의 대조가 끝난 뒤 반영 실패 여부를 다시 본다
  if (saved.title !== previous.title || saved.date !== previous.date || saved.dateEnd !== previous.dateEnd) calendarSync.recheckSoon()
  if (saved.id !== previous.id) {
    void navigation.recordOpened(saved.id, previous.id)
    emit('renamed', previous.id, saved.id)
  }
}

let baseline: string | null = null
const shouldSaveContent = createMarkdownComparator()

/**
 * 에디터는 처음 뜰 때도 변경을 한 번 알린다(문서 끝에 빈 줄을 붙이는 등). 그건 사람의 수정이 아니다 —
 * 원본을 에디터로 한 번 정리한 결과와 같으면 저장하지 않는다. 열기만 해도 파일이 바뀌면 안 된다.
 */
function onContentChange(value: string) {
  const editor = editorRef.value?.editor
  const initial = baseline === null
  if (baseline === null && editor?.markdown) {
    baseline = canonicalMarkdown(editor.markdown.serialize(editor.markdown.parse(memo.value?.content ?? '')))
  }
  const changed = shouldSaveContent(value, content.value, initial ? baseline : null)
  content.value = value
  if (changed) {
    editRevision++
    autosave?.changed()
  }
}

function openDrawingDialog(editor: Editor) {
  clearDrawingTarget()
  let position = editor.state.selection.to
  const mapPosition = ({ transaction }: EditorEvents['transaction']) => { position = transaction.mapping.map(position) }
  editor.on('transaction', mapPosition)
  drawingTarget = { editor, position: () => position, release: () => { editor.off('transaction', mapPosition) } }
  drawingError.value = ''
  drawingOpen.value = true
}

function clearDrawingTarget() {
  drawingTarget?.release()
  drawingTarget = null
}

async function insertDrawing(size: DrawingSize) {
  if (!drawingTarget?.editor.isEditable || drawingTarget.editor.isDestroyed) return
  const { editor, position } = drawingTarget
  const drawing = createDrawing(size)
  if (editor.getMarkdown().length + drawingMarkdown(drawing.attrs.drawing).length + 2 > MAX_MEMO_CONTENT_LENGTH) {
    drawingError.value = '메모 용량 한도를 넘어서 그림을 넣을 수 없습니다.'
    return
  }
  if (!editor.commands.insertContentAt(position(), drawing)) {
    drawingError.value = '이 위치에 그림을 넣지 못했습니다.'
    return
  }
  drawingOpen.value = false
  await nextTick()
  if (!editor.isDestroyed) editor.commands.focus()
}

const TITLE_DELAY_MS = 5000
let titleTimer: ReturnType<typeof setTimeout> | null = null

function resizeTitle() {
  const el = titleRef.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${el.scrollHeight}px`
}

function observeTitle() {
  titleObserver?.disconnect()
  titleObserver = null
  const el = titleRef.value
  const panel = rootRef.value?.closest<HTMLElement>('[data-slot="body"]')
  if (!el || !panel || typeof IntersectionObserver === 'undefined') return
  titleObserver = new IntersectionObserver(
    (entries) => {
      const entry = entries[0]
      if (!entry) return
      const rootTop = entry.rootBounds?.top ?? 0
      showHeaderTitle.value = !entry.isIntersecting && entry.boundingClientRect.bottom <= rootTop + 8
    },
    { root: panel, threshold: 0 },
  )
  titleObserver.observe(el)
}

watch(title, () => {
  void nextTick(resizeTitle)
})

function onTitleInput() {
  if (/[\r\n]/.test(title.value)) title.value = title.value.replace(/[\r\n]+/g, ' ')
  resizeTitle()
  editRevision++
  autosave?.preserveDraft({ title: title.value })
  if (titleTimer) clearTimeout(titleTimer)
  titleTimer = setTimeout(commitTitle, TITLE_DELAY_MS)
}

async function pasteWithMode(mode: MemoPasteMode) {
  const editor = editorRef.value?.editor
  if (!editor || !editor.isEditable || memo.value?.unreadable || sourceOpen.value) return
  try {
    let text = ''
    let html = ''
    if (mode === 'formatted' && navigator.clipboard.read) {
      const contents = await navigator.clipboard.read()
      for (const content of contents) {
        if (content.types.includes('text/plain')) text = await (await content.getType('text/plain')).text()
        if (content.types.includes('text/html')) html = await (await content.getType('text/html')).text()
        if (text || html) break
      }
    } else {
      text = await navigator.clipboard.readText()
    }
    if (editor.isDestroyed || !editor.isEditable) return
    editor.commands.focus()
    if (!applyMemoPaste(editor, text, html, mode)) toast.add({ title: '붙여넣을 글이 없습니다' })
  } catch {
    toast.add({ color: 'warning', title: '클립보드를 읽지 못했습니다', description: '본문에서 붙여넣기를 사용하세요.' })
  }
}

/** 입력칸의 제목을 저장에 싣는다. 저장(과 파일 이름 변경)은 자동저장이 이어서 한다 */
function commitTitle() {
  if (titleTimer) clearTimeout(titleTimer)
  titleTimer = null
  if (title.value === savedTitle.value) return
  savedTitle.value = title.value
  autosave?.changed()
}

/** 나가기·숨김·옮기기 전 — 확정 안 된 제목까지 실어서 지금 저장한다 */
function flushAll() {
  commitTitle()
  return autosave ? autosave.flush() : Promise.resolve(true)
}

/** 제목에서 Enter → 본문 첫 줄로. 한글 조합 중의 Enter 는 글자 확정이라 건드리지 않는다 */
function onTitleKeydown(event: KeyboardEvent) {
  if (event.key !== 'Enter' || event.isComposing) return
  event.preventDefault()
  editorRef.value?.editor?.commands.focus('start')
}

/**
 * 입력칸은 중복을 받아들이게 두고(duplicate) 여기서 뺀다. 거절하게 두면 이미 있는 태그를 치고 Enter 를 눌렀을 때
 * 아무 표시 없이 글자가 남고, 이어 친 글자와 붙어 `웹킷사파리` 같은 태그가 생긴다 (2026-10-07 실측).
 * 결과가 같아도 새 배열을 넣는다 — 그래야 입력칸이 방금 받은 중복·`#한글` 칩을 지우고 정리한 값으로 다시 그린다.
 */
function onTagsChange(value: string[]) {
  const next = cleanTags(value)
  const changed = !sameTags(next, tags.value)
  tags.value = next
  if (changed) {
    editRevision++
    autosave?.changed()
  }
}

function onDateChange(start: string | null, end: string | null) {
  if (date.value === start && dateEnd.value === end) return
  date.value = start
  dateEnd.value = end
  editRevision++
  autosave?.changed()
}

/** 보관해 둔 수정을 입력칸에 채운다. 에디터는 content 가 바뀌면 다시 그린다 */
function applyDraft(draft: MemoDraft) {
  editRevision++
  title.value = draft.input.title
  savedTitle.value = draft.input.title
  content.value = draft.input.content
  date.value = draft.input.date
  dateEnd.value = draft.input.dateEnd
  tags.value = draft.input.tags
}

/** 서버가 바뀐 뒤의 보관 수정 — 그래도 내 것으로 덮어쓴다 */
function keepStaleDraft() {
  const draft = staleDraft.value
  if (!draft || !autosave) return
  if (draft.source && memo.value) {
    autosave.pause()
    sourceMemo.value = { ...memo.value, id: autosave.currentId(), version: autosave.currentVersion() }
    sourceContent.value = draft.input.content
    sourceOpen.value = true
    staleDraft.value = null
    return
  }
  applyDraft(draft)
  staleDraft.value = null
  // 지금 서버 버전을 기준으로 보낸다 — 덮어쓰기를 사람이 골랐다
  void autosave.save()
}

function discardStaleDraft() {
  if (staleDraft.value) {
    const id = staleDraft.value.id
    removeDraft(id)
    notifyDraftRemoved(id)
  }
  staleDraft.value = null
}

/** `2026-10-07T02:00:00.000Z` → `10월 7일 오전 11:00` */
function draftTime(iso: string) {
  return new Intl.DateTimeFormat('ko-KR', { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(iso))
}

async function reloadFromServer() {
  if (!autosave) return
  try { await autosave.reload(); activeMemo.reload() }
  catch (error) { toast.add({ color: 'error', title: apiMessage(error, '메모를 다시 불러오지 못했습니다') }) }
}

/**
 * 🔴 열 주소는 이 앱의 원본 주소나 http(s) 만 — `![](javascript:…)` 같은 이미지가 내려받기 링크(href)로 새면 스크립트가 돈다
 *    (2026-10-07 보안 검토 지적).
 */
function showOriginal(src: string) {
  const url = toOriginalSrc(folder, src)
  if (!url.startsWith('/api/originals/') && !/^https?:\/\//i.test(url)) {
    toast.add({ color: 'warning', title: '이 이미지는 원본을 열 수 없습니다' })
    return
  }
  originalFit.value = true
  originalUrl.value = url
}

/**
 * 마크다운 원문을 붙여 넣으면 서식으로 넣는다 (2026-10-15 사용자 요청). 언제 기본 붙여넣기에 맡기는지는 utils/markdown-paste.ts.
 * 코드 블록 안에서는 코드를 글자 그대로 둔다.
 */
function pasteMarkdown(event: ClipboardEvent) {
  const editor = editorRef.value?.editor
  const data = event.clipboardData
  if (!editor || !data || editor.isActive('codeBlock')) return false
  const text = data.getData('text/plain')
  if (!text || isRichHtml(data.getData('text/html')) || !looksLikeMarkdown(text)) return false
  return editor.chain().focus().insertContent(text, { contentType: 'markdown' }).run()
}

async function uploadAttachment(file: File, signal: AbortSignal) {
  const id = autosave?.currentId() ?? openingMemoId
  const { href } = await $fetch(`/api/memos/${encodeURIComponent(id)}/attachments`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream', [ATTACHMENT_NAME_HEADER]: encodeURIComponent(file.name) },
    body: file,
    signal,
  })
  return href
}

function onNodeChange(event: { node: JSONContent | null; pos: number }) {
  selectedNode.value = event
}

function showTextBubble({ editor, view, state }: MenuContext) {
  if (coarsePointer || blockMoveActive.value) return false
  if (editor.isActive('attachmentUpload') || editor.isActive('imageUpload') || editor.isActive('image') || state.selection instanceof CellSelection || state.selection instanceof MemoBlockSelection) return false
  return view.hasFocus() && !state.selection.empty
}

function showImageBubble({ editor, view }: MenuContext) {
  return !blockMoveActive.value && editor.isActive('image') && view.hasFocus()
}

/**
 * 템플릿은 칸을 여러 개 끌어 골랐을 때(CellSelection)만 띄운다. 표 안에 커서만 있어도 띄운다 —
 * 행·열을 더하려고 칸을 끌어 고르는 사람은 없다. 글자를 고르면 글자 말풍선이 대신 뜬다.
 */
function showTableBubble({ editor, view, state }: MenuContext) {
  if (blockMoveActive.value || !view.hasFocus()) return false
  return state.selection instanceof CellSelection || (editor.isActive('table') && state.selection.empty)
}
</script>

<template>
  <div ref="rootRef" class="w-full min-w-0">
    <div v-if="restoredFallback" />
    <div v-else-if="error || !memo || !autosave" class="flex h-full flex-col items-center justify-center gap-3 text-center">
      <UIcon name="i-material-symbols-error-outline" class="size-10 text-error" />
      <p class="text-muted">{{ apiMessage(error, '메모를 열지 못했습니다') }}</p>
      <div class="flex justify-end gap-2">
        <UButton to="/" color="neutral" variant="outline">처음으로</UButton>
        <UButton icon="i-material-symbols-refresh" data-testid="memo-load-retry" @click="activeMemo.reload()">다시 불러오기</UButton>
      </div>
    </div>

    <UEditor
      v-else
      ref="editorRef"
      v-slot="{ editor, handlers }"
      :model-value="content"
      content-type="markdown"
      :starter-kit="{ underline: false, codeBlock: false }"
      :image="false"
      :mention="false"
      :extensions="extensions"
      :handlers="customHandlers"
      :editable="!memo.unreadable && !sourceOpen && !sourceOpening"
      :editor-props="editorProps"
      placeholder="내용을 입력하세요. 「/」 로 블록 넣기"
      :ui="{ base: 'sm:px-0 pt-6 pb-32 min-h-[50dvh]', content: 'mx-auto w-full max-w-4xl px-4 sm:px-14' }"
      @update:model-value="onContentChange"
      @paste="onPaste"
    >
      <Teleport v-if="!isDesktop" to="#app-header-title" defer>
        <span
          class="block truncate text-center text-sm font-semibold transition-opacity duration-150 lg:hidden"
          :class="showHeaderTitle ? 'opacity-100' : 'pointer-events-none opacity-0'"
          :aria-hidden="!showHeaderTitle"
          data-testid="memo-header-title"
        >
          {{ title || '제목 없음' }}
        </span>
      </Teleport>
      <Teleport v-if="!blockMoveActive && isDesktop" to="#app-header-toolbar" defer>
        <div class="flex w-max items-center gap-1">
          <UEditorToolbar :editor="editor" :items="toolbarItems" />
          <MemoPasteMenu :editor="editor" :disabled="memo.unreadable || sourceOpen" />
          <BlockProperties ref="blockProperties" :editor="editor" :disabled="memo.unreadable || sourceOpen" />
        </div>
      </Teleport>
      <Teleport to="#app-header-actions" defer>
        <MemoSaveStatus :state="saveState" :draft-stored="autosave.draftStored.value" @retry="autosave.save()" />
        <MemoFindReplace ref="findReplaceRef" :editor="editor" :is-desktop="isDesktop" :disabled="blockMoveActive || sourceOpen" />
        <MemoOutline ref="outlineRef" :editor="editor" :is-desktop="isDesktop" :disabled="blockMoveActive" @count="outlineCount = $event" />
        <MemoActions
          :hide-menu="blockMoveActive"
          :is-desktop="isDesktop"
          :has-outline="outlineCount > 0"
          :can-block-move="!memo.unreadable && !sourceOpen"
          :can-paste="!memo.unreadable && !sourceOpen"
          :memo-id="autosave.currentId"
          :version="autosave.currentVersion"
          :flush="flushAll"
          :title="() => savedTitle"
          :current-content="() => content"
          :tags="() => tags"
          :date="() => date"
          :created="() => memo?.created ?? null"
          :open-source="memo.unreadable ? undefined : openSource"
          :open-find="() => findReplaceRef?.show()"
          :open-outline="() => outlineRef?.show()"
          :start-block-move="() => blockMoveRef?.enter()"
          :paste-with-mode="pasteWithMode"
          :folder="currentFolder"
        >
          <MobileBlockMove
            ref="blockMoveRef"
            v-model:active="blockMoveActive"
            :editor="editor"
            :disabled="memo.unreadable"
            @add-block="pos => handlers.suggestion?.execute(editor, { pos }).run()"
          />
        </MemoActions>
      </Teleport>

      <!-- 모바일 보조 영역: 일반 모드에서만 표시. 네이티브 앱(bridge.native)에서는 평소 빈 띠 없이 0px, 이미지·코드 선택 시에만 독립 바 노출 -->
      <Teleport v-if="header.mode.value === 'normal' && !blockMoveActive && !isDesktop" to="#app-header-secondary" defer>
        <div v-if="!bridge.native" class="border-b border-default bg-default px-1.5 py-0.5 lg:hidden" data-testid="memo-mobile-toolbar">
          <UEditorToolbar
            :editor="editor"
            :items="mobileToolbarItems"
            size="sm"
            :ui="{ base: 'w-full justify-between gap-0.5', group: 'gap-0.5', separator: 'mx-0.5 h-4' }"
          />
        </div>
        <MemoListToolbar v-if="!bridge.native" :editor="editor" :disabled="memo.unreadable || sourceOpen" />
        <BlockProperties ref="blockProperties" :editor="editor" :disabled="memo.unreadable || sourceOpen" mobile-bar />
      </Teleport>

      <Teleport to="#app-header-secondary" defer>
        <p role="status" class="sr-only">{{ floatingNotice?.title }}</p>
        <div v-if="floatingNotice" class="pointer-events-none absolute inset-x-0 top-full z-20 flex justify-end px-3 pt-3 sm:px-4">
          <UAlert
            v-if="floatingNotice.kind === 'format'"
            color="warning"
            variant="outline"
            icon="i-material-symbols-warning-outline"
            :title="floatingNotice.title"
            description="각주나 일부 HTML은 저장할 때 사라지거나 일반 글자로 바뀔 수 있습니다."
            :ui="{ title: 'text-default', description: 'text-muted', actions: 'justify-end' }"
            class="pointer-events-auto max-w-sm bg-default px-3 py-2.5 shadow-md"
            data-testid="memo-format-alert"
          >
            <template #actions>
              <UButton
                color="neutral"
                variant="outline"
                size="sm"
                class="relative h-8 before:content-[''] before:absolute before:-inset-y-1.5 before:-inset-x-1 lg:before:hidden"
                data-testid="memo-format-source-open"
                @click="openSource"
              >
                원문 편집
              </UButton>
              <UButton
                color="warning"
                size="sm"
                class="relative h-8 before:content-[''] before:absolute before:-inset-y-1.5 before:-inset-x-1 lg:before:hidden"
                data-testid="memo-format-save-accept"
                @click="autosave.acceptFormat()"
              >
                형식 변경 후 저장
              </UButton>
            </template>
          </UAlert>
          <UAlert
            v-else
            color="info"
            variant="outline"
            orientation="horizontal"
            :title="floatingNotice.title"
            :description="saveState.status === 'saved' ? undefined : '저장 상태를 확인해 주세요.'"
            :ui="{ title: 'text-default' }"
            class="pointer-events-auto max-w-sm bg-default px-3 py-2 shadow-md"
            data-testid="memo-remote-changed"
          >
            <template #actions>
              <UButton
                color="neutral"
                variant="outline"
                size="sm"
                class="relative h-8 before:content-[''] before:absolute before:-inset-y-1.5 before:-inset-x-1 lg:before:hidden"
                :loading="remoteChecking"
                data-testid="memo-remote-refresh"
                @click="refreshCurrentMemo(true)"
              >
                새 내용 불러오기
              </UButton>
            </template>
          </UAlert>
        </div>
      </Teleport>

      <div class="mx-auto w-full max-w-4xl px-4 pt-4 sm:px-14 sm:pt-10">
        <UAlert
          v-if="memo.unreadable"
          color="warning"
          variant="subtle"
          icon="i-material-symbols-warning-outline"
          title="frontmatter 를 읽을 수 없어 읽기 전용으로 엽니다"
          description="파일을 직접 고친 뒤 다시 여세요."
          class="mb-6"
        />
        <UAlert
          v-if="autosave.state.value.status === 'conflict'"
          color="warning"
          variant="subtle"
          icon="i-material-symbols-warning-outline"
          title="다른 곳에서 먼저 수정했습니다"
          description="다른 기기나 파일 편집기에서 이 메모를 바꿨습니다. 어느 쪽을 남길지 고르세요."
          class="mb-6"
          data-testid="memo-conflict-alert"
          :actions="[
            { label: '다시 불러오기', color: 'neutral', variant: 'outline', onClick: reloadFromServer },
            { label: '내 내용으로 덮어쓰기', color: 'warning', onClick: () => autosave?.overwrite() },
          ]"
        />
        <UAlert
          v-if="staleDraft"
          color="warning"
          variant="subtle"
          icon="i-material-symbols-cloud-off-outline"
          :title="`이 기기에 저장하지 못한 수정이 있습니다 (${draftTime(staleDraft.savedAt)})`"
          description="그 뒤에 다른 곳에서 이 메모가 바뀌었습니다. 어느 쪽을 남길지 고르세요."
          class="mb-6"
          data-testid="memo-draft-alert"
          :actions="[
            { label: '보관된 수정 버리기', color: 'neutral', variant: 'outline', onClick: discardStaleDraft },
            { label: '보관된 수정으로 덮어쓰기', color: 'warning', onClick: keepStaleDraft },
          ]"
        />
        <div class="flex items-start gap-3">
          <UCheckbox
            v-if="todoDone !== null && autosave"
            :model-value="todoDone"
            :disabled="todo.pending.value.includes(autosave.currentId())"
            :aria-label="todoDone ? '안 끝난 것으로 되돌리기' : '끝냄'"
            size="xl"
            class="mt-1.5"
            data-testid="memo-todo-check"
            @update:model-value="todo.setDone(autosave.currentId(), !todoDone)"
          />
          <textarea
            ref="titleRef"
            v-model="title"
            rows="1"
            placeholder="제목"
            class="min-w-0 flex-1 resize-none overflow-hidden bg-transparent text-3xl leading-tight font-bold break-keep outline-none placeholder:text-dimmed"
            :class="todoDone && 'text-muted line-through'"
            :readonly="memo.unreadable || blockMoveActive"
            enterkeyhint="next"
            aria-label="메모 제목"
            data-testid="memo-title-input"
            @input="onTitleInput"
            @blur="commitTitle"
            @keydown="onTitleKeydown"
          />
        </div>
        <div class="mt-2.5 flex flex-wrap items-center gap-1.5 sm:mt-3 sm:gap-2">
          <MemoDatePicker :date="date" :date-end="dateEnd" :disabled="memo.unreadable" @change="onDateChange" />
          <TodoPriorityMenu
            v-if="todoDone !== null && autosave"
            :priority="todoPriority"
            :disabled="todoDone || todo.pending.value.includes(autosave.currentId())"
            size="sm"
            test-id="memo-todo-priority"
            @pick="todo.setPriority(autosave.currentId(), $event)"
          />
          <MemoCalendarSyncBadge :memo-id="autosave.currentId()" :has-date="isScheduled({ date, done: todoDone })" />
          <UTooltip v-if="isPublicMemo" text="공개 링크 복사">
            <button
              type="button"
              class="relative inline-flex h-7 items-center gap-1 rounded-full bg-elevated px-2.5 text-xs font-medium text-muted transition-colors hover:bg-accented/70 hover:text-default before:content-[''] before:absolute before:-inset-y-2 before:-inset-x-1 sm:before:hidden"
              aria-label="외부 공개 중 — 공개 링크 복사"
              data-testid="memo-public-badge"
              @click="share.copyLink(autosave.currentId())"
            >
              <UIcon name="i-material-symbols-public" class="size-3.5 shrink-0 text-primary" />
              <span>공개 중</span>
            </button>
          </UTooltip>
          <span class="text-xs text-dimmed">{{ currentFolder || '최상위' }}</span>
        </div>
        <!-- 태그 — 공백·쉼표·Enter 로 끊는다. 한글 조합 중의 입력은 TagsInput 이 기다려 준다 -->
        <UInputTags
          :model-value="tags"
          icon="i-material-symbols-sell-outline"
          placeholder="태그 추가"
          variant="ghost"
          size="sm"
          :delimiter="TAG_DELIMITER"
          :max="MAX_TAGS"
          :max-length="MAX_TAG_LENGTH"
          add-on-blur
          add-on-paste
          duplicate
          :disabled="memo.unreadable"
          class="mt-2 -ms-2.5 w-full"
          data-testid="memo-tags-input"
          @update:model-value="onTagsChange"
        >
          <template #item-text="{ item }">
            <span class="text-dimmed">#</span>{{ item }}
          </template>
        </UInputTags>
      </div>

      <UEditorToolbar :editor="editor" :items="bubbleToolbarItems" layout="bubble" :should-show="showTextBubble">
        <template #link>
          <LinkPopover :editor="editor" />
        </template>
      </UEditorToolbar>

      <UEditorToolbar :editor="editor" :items="memoImageToolbarItems" layout="bubble" :should-show="showImageBubble" />

      <UEditorToolbar :editor="editor" :items="memoTableToolbarItems" layout="bubble" :should-show="showTableBubble" />

      <UEditorEmojiMenu :editor="editor" :items="emojiItems" :suggestion="emojiSuggestion" />

      <UEditorSuggestionMenu :editor="editor" :items="suggestionItems" :filter-fields="['label', 'keywords']" />

      <UEditorDragHandle v-if="!blockMoveActive" v-slot="{ ui, onClick }" :editor="editor" :options="blockHandleOptions" :ui="blockHandleUi" @node-change="onNodeChange">
        <UButton
          icon="i-material-symbols-add"
          color="neutral"
          variant="ghost"
          size="sm"
          aria-label="블록 넣기"
          :class="ui.handle()"
          @click="(e: MouseEvent) => {
            e.stopPropagation()
            const node = onClick()
            handlers.suggestion?.execute(editor, { pos: node?.pos }).run()
          }"
        />
        <UDropdownMenu
          v-slot="{ open }"
          :modal="false"
          :items="memoDragHandleItems"
          :content="{ side: 'left' }"
          :ui="{ content: 'w-48', label: 'text-xs' }"
          @update:open="editor.chain().setMeta('lockDragHandle', $event).run()"
        >
          <UButton
            color="neutral"
            variant="ghost"
            active-variant="soft"
            size="sm"
            icon="i-material-symbols-drag-indicator"
            aria-label="블록 메뉴 · 끌어서 옮기기"
            :active="open"
            :class="ui.handle()"
          />
        </UDropdownMenu>
      </UEditorDragHandle>

      <LinkDialog v-if="linkOpen" v-model:open="linkOpen" :editor="editor" />
      <MemoDrawingDialog v-if="drawingOpen" v-model:open="drawingOpen" :error="drawingError" @insert="insertDrawing" />
      <MemoLinkSuggestions :editor="editor" :flush="flushAll" :memo-id="autosave.currentId" :folder="() => currentFolder" :disabled="blockMoveActive || memo.unreadable" />

      <!-- 원본 보기 — 확대가 막혀 있으니 「원래 크기」로 놓고 밀어서 본다 -->
      <UModal
        :open="originalUrl !== null"
        title="원본"
        fullscreen
        :ui="{ body: 'p-0 sm:p-0 overflow-auto' }"
        @update:open="(v: boolean) => !v && (originalUrl = null)"
      >
        <template #body>
          <div class="flex min-h-full items-center justify-center" :class="!originalFit && 'items-start justify-start'">
            <img
              v-if="originalUrl"
              :src="originalUrl"
              alt="원본 이미지"
              :class="originalFit ? 'max-h-[calc(100dvh-8rem)] max-w-full object-contain' : 'max-w-none'"
              data-testid="memo-original-image"
            >
          </div>
        </template>
        <template #footer>
          <div class="flex w-full justify-end gap-2">
            <UButton
              color="neutral"
              variant="outline"
              :icon="originalFit ? 'i-material-symbols-fit-screen-outline' : 'i-material-symbols-fullscreen'"
              data-testid="memo-original-fit"
              @click="originalFit = !originalFit"
            >
              {{ originalFit ? '원래 크기' : '화면에 맞춤' }}
            </UButton>
            <UButton
              v-if="!coarsePointer && originalUrl"
              color="neutral"
              variant="outline"
              icon="i-material-symbols-download"
              :to="originalUrl"
              target="_blank"
              external
              download
            >
              내려받기
            </UButton>
            <UButton data-testid="memo-original-close" @click="originalUrl = null">닫기</UButton>
          </div>
        </template>
      </UModal>
    </UEditor>
    <MemoSourceDialog v-if="sourceOpen" ref="sourceDialogRef" v-model:open="sourceOpen" :content="sourceContent" :baseline="sourceMemo?.content" :saving="sourceSaving" :error="sourceError" @change="preserveSource" @submit="saveSource" @close="discardSource" />
    <MemoBacklinks v-if="memo && !error && !memo.unreadable" :memo-id="liveMemoId" />
  </div>
</template>
