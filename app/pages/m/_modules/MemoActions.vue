<script setup lang="ts">
/**
 * 메모 메뉴 — 데스크톱은 ⋯ 드롭다운, 모바일은 ⋯ 하단 시트(UDrawer).
 * 외부 공개 중 배지는 헤더에서 제거하고 MemoDocument 메타 줄로 통일했다.
 */
import type { DropdownMenuItem } from '@nuxt/ui'
import type { MemoPasteMode } from '~/utils/editor-paste'

const FolderPickDialog = defineAsyncComponent(() => import('~/components/FolderPickDialog.vue'))
const MemoBlogExportDialog = defineAsyncComponent(() => import('./MemoBlogExportDialog.vue'))
const MemoHistoryDialog = defineAsyncComponent(() => import('./MemoHistoryDialog.vue'))
const MemoSaveTemplateDialog = defineAsyncComponent(() => import('./MemoSaveTemplateDialog.vue'))

const props = withDefaults(defineProps<{
  memoId: () => string
  version: () => string
  flush: () => Promise<boolean>
  title: () => string
  folder: string
  hideMenu?: boolean
  isDesktop?: boolean
  hasOutline?: boolean
  canBlockMove?: boolean
  canPaste?: boolean
  currentContent?: () => string
  tags?: () => string[]
  date?: () => string | null
  created?: () => string | null
  openSource?: () => Promise<void>
  openFind?: () => void
  openOutline?: () => void
  startBlockMove?: () => void
  pasteWithMode?: (mode: MemoPasteMode) => Promise<void>
}>(), {
  isDesktop: true,
  hasOutline: false,
  canBlockMove: false,
  canPaste: false,
})

const toast = useToast()
const { moveToTrash, notifyMoved } = useMemoTrashActions()
const activeMemo = useActiveMemo()
const queue = useStructureQueue()
const todo = useTodo()
const share = usePublicMemo()
const navigation = useMemoNavigation()
const sync = useMemoSync()
const header = useAppHeader()
const blogExportDialog = useTemplateRef<{ show: () => void }>('blogExportDialog')
const historyDialog = useTemplateRef<{ show: () => Promise<void> }>('historyDialog')
const saveTemplateDialog = useTemplateRef<{ show: () => void }>('saveTemplateDialog')

const drawerOpen = ref(false)
const moveOpen = ref(false)
const blogExportOpen = ref(false)
const historyOpen = ref(false)
const saveTemplateOpen = ref(false)
const removing = ref(false)

/** 트리에 아직 없으면(방금 만든 메모) null — 일반 메모로 본다 */
const done = computed(() => todo.find(props.memoId())?.done ?? null)
const isPublic = computed(() => share.isPublic(props.memoId()))
const isInheritedPublic = computed(() => share.isInherited(props.memoId()))
const isFavorite = computed(() => navigation.isFavorite(props.memoId()))

const syncStatusText = computed(() => {
  const save = header.activeSave.value
  if (save?.status === 'error') return '저장 실패'
  if (save?.status === 'conflict') return '충돌'
  if (save?.status === 'format') return '저장 보류'
  if (!sync.online.value || save?.status === 'offline') return '오프라인'
  if (sync.pendingDrafts.value > 0) return `보관 ${sync.pendingDrafts.value}개`
  if (save?.status === 'saving' || sync.state.value.status === 'refreshing') return '동기화 중'
  return '온라인 · 저장됨'
})

const copyLabel = '메모 링크 복사'
const items = computed<DropdownMenuItem[][]>(() => [
  [
    { label: isFavorite.value ? '즐겨찾기 해제' : '즐겨찾기에 추가', icon: isFavorite.value ? 'i-material-symbols-star' : 'i-material-symbols-star-outline', disabled: navigation.pending.value, onSelect: toggleFavorite },
    { label: copyLabel, icon: 'i-material-symbols-link', slot: 'copy-link', onSelect: () => void share.copyMemoAddress(props.memoId()) },
    { label: '수정 이력', icon: 'i-material-symbols-history', onSelect: openHistory },
    ...(props.openSource ? [{ label: 'Markdown 원문 편집', icon: 'i-material-symbols-code', onSelect: () => void props.openSource?.() }] : []),
    ...(props.currentContent ? [{ label: '블로그 초안 내보내기', icon: 'i-material-symbols-open-in-new', onSelect: openBlogExport }] : []),
    { label: '템플릿으로 저장', icon: 'i-material-symbols-note-stack-add-outline', onSelect: openSaveTemplate },
  ],
  done.value === null
    ? [{ label: '할 일로 두기', icon: 'i-material-symbols-add-task', onSelect: () => void todo.setDone(props.memoId(), false) }]
    : [{ label: '할 일 해제', icon: 'i-material-symbols-remove-done', onSelect: () => void todo.setDone(props.memoId(), null) }],
  isPublic.value
    ? [
        { label: '공개 링크 복사', icon: 'i-material-symbols-link', onSelect: () => void share.copyLink(props.memoId()) },
        { label: isInheritedPublic.value ? '폴더에서 공개 중' : '외부 공개 끄기', icon: 'i-material-symbols-public-off', disabled: isInheritedPublic.value, onSelect: () => void share.setPublic(props.memoId(), false) },
      ]
    : [{ label: '외부 공개', icon: 'i-material-symbols-public', onSelect: () => void share.setPublic(props.memoId(), true) }],
  [{ label: '폴더 이동', icon: 'i-material-symbols-drive-file-move-outline', onSelect: () => (moveOpen.value = true) }],
  [{ label: '휴지통으로', icon: 'i-material-symbols-delete-outline', color: 'error', onSelect: remove }],
])

function runFromDrawer(action: () => void | Promise<void>) {
  drawerOpen.value = false
  void nextTick(() => void action())
}

function openBlogExport() {
  if (blogExportDialog.value) blogExportDialog.value.show()
  else blogExportOpen.value = true
}

function openHistory() {
  if (historyDialog.value) void historyDialog.value.show()
  else historyOpen.value = true
}

function openSaveTemplate() {
  if (saveTemplateDialog.value) saveTemplateDialog.value.show()
  else saveTemplateOpen.value = true
}

async function toggleFavorite() {
  if (!(await navigation.toggleFavorite(props.memoId()))) {
    toast.add({ color: 'error', title: navigation.error.value ?? '즐겨찾기를 저장하지 못했습니다' })
  }
}

function move(folder: string) {
  queue.push({ kind: 'moveMemo', id: props.memoId(), title: props.title(), folder })
  moveOpen.value = false
}

async function remove() {
  if (removing.value) return
  // 대기 중인 옮기기를 먼저 반영한다 — 이 메모를 옮기는 변경이 남은 채 지우면 그 변경이 실패한다
  if (!(await queue.apply())) return
  if (!(await activeMemo.flush())) {
    toast.add({ color: 'error', title: '저장하지 못해서 지우지 않았습니다', description: '저장 상태를 먼저 확인하세요.' })
    return
  }
  removing.value = true
  try {
    const trashPath = await moveToTrash(props.memoId())
    notifyMoved(trashPath)
    await navigateTo('/')
  } catch (e) {
    toast.add({ color: 'error', title: apiMessage(e, '지우지 못했습니다') })
  } finally {
    removing.value = false
  }
}
</script>

<template>
  <slot />

  <!-- 데스크톱: 드롭다운 메뉴 -->
  <UDropdownMenu v-if="!hideMenu && isDesktop" :items="items" :content="{ align: 'end' }">
    <template #copy-link-label>
      <span data-testid="memo-actions-copy-link">{{ copyLabel }}</span>
    </template>
    <UTooltip text="메모 메뉴">
      <UButton icon="i-material-symbols-more-horiz" color="neutral" variant="ghost" class="size-8 shrink-0 justify-center" aria-label="메모 메뉴" data-testid="memo-actions-button" />
    </UTooltip>
  </UDropdownMenu>

  <!-- 모바일: ⋯ 버튼 + 하단 시트(UDrawer) -->
  <template v-else-if="!hideMenu">
    <UButton
      icon="i-material-symbols-more-horiz"
      color="neutral"
      variant="ghost"
      class="relative size-9 shrink-0 justify-center before:content-[''] before:absolute before:-inset-1"
      aria-label="메모 메뉴"
      data-testid="memo-actions-button"
      @click="drawerOpen = true"
    />

    <UDrawer
      v-model:open="drawerOpen"
      title="메모 메뉴"
      description="문서 도구와 메모 설정을 선택합니다."
      :ui="{ body: 'pb-[calc(1rem+env(safe-area-inset-bottom))]' }"
    >
      <template #body>
        <div class="space-y-3" data-testid="memo-actions-drawer">
          <!-- 상단 1줄 빠른 도구 4칸 -->
          <div class="grid grid-cols-4 gap-2">
            <button
              type="button"
              class="flex min-h-13 flex-col items-center justify-center gap-1 rounded-xl bg-elevated px-1 py-2 text-xs font-medium text-default transition-colors active:bg-accented disabled:opacity-40"
              data-testid="memo-sheet-find"
              @click="runFromDrawer(() => props.openFind?.())"
            >
              <UIcon name="i-material-symbols-find-replace" class="size-5 shrink-0" />
              <span>찾기</span>
            </button>
            <button
              type="button"
              :disabled="!canBlockMove"
              class="flex min-h-13 flex-col items-center justify-center gap-1 rounded-xl bg-elevated px-1 py-2 text-xs font-medium text-default transition-colors active:bg-accented disabled:opacity-40"
              data-testid="memo-sheet-block-move"
              @click="runFromDrawer(() => props.startBlockMove?.())"
            >
              <UIcon name="i-material-symbols-drag-indicator" class="size-5 shrink-0" />
              <span>블록 이동</span>
            </button>
            <button
              type="button"
              :disabled="!hasOutline"
              class="flex min-h-13 flex-col items-center justify-center gap-1 rounded-xl bg-elevated px-1 py-2 text-xs font-medium text-default transition-colors active:bg-accented disabled:opacity-40"
              data-testid="memo-sheet-outline"
              @click="runFromDrawer(() => props.openOutline?.())"
            >
              <UIcon name="i-material-symbols-format-list-bulleted" class="size-5 shrink-0" />
              <span>목차</span>
            </button>
            <button
              type="button"
              class="flex min-h-13 flex-col items-center justify-center gap-1 rounded-xl bg-elevated px-1 py-2 text-xs font-medium text-default transition-colors active:bg-accented"
              data-testid="memo-actions-copy-link"
              @click="runFromDrawer(() => share.copyMemoAddress(props.memoId()))"
            >
              <UIcon name="i-material-symbols-link" class="size-5 shrink-0" />
              <span>링크 복사</span>
            </button>
          </div>

          <!-- 하단 목록 -->
          <div class="flex flex-col divide-y divide-default rounded-xl border border-default">
            <div class="flex flex-col p-1">
              <UButton
                :icon="isFavorite ? 'i-material-symbols-star' : 'i-material-symbols-star-outline'"
                color="neutral"
                variant="ghost"
                class="min-h-10 w-full justify-start gap-2.5 px-3"
                :disabled="navigation.pending.value"
                data-testid="memo-sheet-favorite"
                @click="runFromDrawer(toggleFavorite)"
              >
                {{ isFavorite ? '즐겨찾기 해제' : '즐겨찾기에 추가' }}
              </UButton>
              <UButton
                :icon="done === null ? 'i-material-symbols-add-task' : 'i-material-symbols-remove-done'"
                color="neutral"
                variant="ghost"
                class="min-h-10 w-full justify-start gap-2.5 px-3"
                data-testid="memo-sheet-todo"
                @click="runFromDrawer(() => { void todo.setDone(props.memoId(), done === null ? false : null) })"
              >
                {{ done === null ? '할 일로 두기' : '할 일 해제' }}
              </UButton>
              <template v-if="isPublic">
                <UButton
                  icon="i-material-symbols-link"
                  color="neutral"
                  variant="ghost"
                  class="min-h-10 w-full justify-start gap-2.5 px-3"
                  data-testid="memo-sheet-public-copy"
                  @click="runFromDrawer(() => share.copyLink(props.memoId()))"
                >
                  공개 링크 복사
                </UButton>
                <UButton
                  icon="i-material-symbols-public-off"
                  color="neutral"
                  variant="ghost"
                  class="min-h-10 w-full justify-start gap-2.5 px-3"
                  :disabled="isInheritedPublic"
                  data-testid="memo-sheet-public-toggle"
                  @click="runFromDrawer(() => share.setPublic(props.memoId(), false))"
                >
                  {{ isInheritedPublic ? '폴더에서 공개 중' : '외부 공개 끄기' }}
                </UButton>
              </template>
              <UButton
                v-else
                icon="i-material-symbols-public"
                color="neutral"
                variant="ghost"
                class="min-h-10 w-full justify-start gap-2.5 px-3"
                data-testid="memo-sheet-public-toggle"
                @click="runFromDrawer(() => share.setPublic(props.memoId(), true))"
              >
                외부 공개
              </UButton>
              <UButton
                icon="i-material-symbols-drive-file-move-outline"
                color="neutral"
                variant="ghost"
                class="min-h-10 w-full justify-start gap-2.5 px-3"
                data-testid="memo-sheet-move"
                @click="runFromDrawer(() => { moveOpen = true })"
              >
                폴더 이동
              </UButton>
            </div>

            <div v-if="canPaste && pasteWithMode" class="flex flex-col p-1">
              <UButton
                icon="i-material-symbols-content-paste-go"
                color="neutral"
                variant="ghost"
                class="min-h-10 w-full justify-start gap-2.5 px-3"
                data-testid="memo-paste-plain"
                @click="runFromDrawer(() => pasteWithMode?.('plain'))"
              >
                서식 없이 붙여넣기
              </UButton>
              <UButton
                icon="i-material-symbols-markdown-outline"
                color="neutral"
                variant="ghost"
                class="min-h-10 w-full justify-start gap-2.5 px-3"
                data-testid="memo-paste-markdown"
                @click="runFromDrawer(() => pasteWithMode?.('markdown'))"
              >
                Markdown으로 붙여넣기
              </UButton>
            </div>

            <div class="flex flex-col p-1">
              <UButton
                icon="i-material-symbols-history"
                color="neutral"
                variant="ghost"
                class="min-h-10 w-full justify-start gap-2.5 px-3"
                data-testid="memo-sheet-history"
                @click="runFromDrawer(openHistory)"
              >
                수정 이력
              </UButton>
              <UButton
                v-if="openSource"
                icon="i-material-symbols-code"
                color="neutral"
                variant="ghost"
                class="min-h-10 w-full justify-start gap-2.5 px-3"
                data-testid="memo-sheet-source"
                @click="runFromDrawer(() => openSource?.())"
              >
                Markdown 원문 편집
              </UButton>
              <UButton
                v-if="currentContent"
                icon="i-material-symbols-open-in-new"
                color="neutral"
                variant="ghost"
                class="min-h-10 w-full justify-start gap-2.5 px-3"
                data-testid="memo-sheet-blog-export"
                @click="runFromDrawer(openBlogExport)"
              >
                블로그 초안 내보내기
              </UButton>
              <UButton
                icon="i-material-symbols-note-stack-add-outline"
                color="neutral"
                variant="ghost"
                class="min-h-10 w-full justify-start gap-2.5 px-3"
                data-testid="memo-sheet-template"
                @click="runFromDrawer(openSaveTemplate)"
              >
                템플릿으로 저장
              </UButton>
              <UButton
                icon="i-material-symbols-sync"
                color="neutral"
                variant="ghost"
                class="min-h-10 w-full justify-between gap-2.5 px-3"
                data-testid="memo-sheet-sync"
                @click="runFromDrawer(() => header.openSyncSheet())"
              >
                <span>동기화·새로고침</span>
                <span class="ms-auto text-xs text-muted">{{ syncStatusText }}</span>
              </UButton>
            </div>

            <div class="flex flex-col p-1">
              <UButton
                icon="i-material-symbols-delete-outline"
                color="error"
                variant="ghost"
                class="min-h-10 w-full justify-start gap-2.5 px-3"
                :loading="removing"
                data-testid="memo-sheet-trash"
                @click="runFromDrawer(remove)"
              >
                휴지통으로
              </UButton>
            </div>
          </div>
        </div>
      </template>
    </UDrawer>
  </template>

  <FolderPickDialog v-if="moveOpen" v-model:open="moveOpen" title="폴더 이동" :current="folder" @pick="move" />
  <MemoBlogExportDialog
    v-if="blogExportOpen && props.currentContent"
    ref="blogExportDialog"
    auto-open
    :memo-id="props.memoId"
    :title="props.title"
    :folder="folder"
    :tags="props.tags ?? (() => [])"
    :date="props.date ?? (() => null)"
    :created="props.created ?? (() => null)"
    :current-content="props.currentContent"
    @closed="blogExportOpen = false"
  />
  <MemoHistoryDialog v-if="historyOpen" ref="historyDialog" auto-open :memo-id="props.memoId" :version="props.version" :flush="props.flush" :current-content="props.currentContent" :current-title="props.title" @closed="historyOpen = false" />
  <MemoSaveTemplateDialog v-if="saveTemplateOpen" ref="saveTemplateDialog" auto-open :memo-id="props.memoId" :version="props.version" :flush="props.flush" :title="props.title" @closed="saveTemplateOpen = false" />
</template>
