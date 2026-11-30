<script setup lang="ts">
import { NodeViewWrapper, nodeViewProps } from '@tiptap/vue-3'
import { MAX_MEMO_CONTENT_LENGTH } from '#shared/types/memo'
import { DEFAULT_DRAWING_HEIGHT, DRAWING_TYPE, parseDrawing } from '~/utils/memo-drawing'
import type { MemoDrawingDiagram } from '~/utils/memo-drawing-diagrams'
import type { mountMemoDrawing } from '~/utils/mount-memo-drawing'

const props = defineProps(nodeViewProps)

const host = useTemplateRef<HTMLDivElement>('host')
const toolbar = shallowRef<HTMLDivElement | null>(null)
const editable = ref(props.editor.isEditable)
const status = ref<'loading' | 'empty' | 'ready' | 'error'>('loading')
const warning = ref('')
const marker = computed(() => typeof props.node.attrs.drawing === 'string' ? props.node.attrs.drawing : '')
const height = ref(DEFAULT_DRAWING_HEIGHT)

let mountedMarker: string | undefined
let generation = 0
let canvas: Awaited<ReturnType<typeof mountMemoDrawing>> = null

const diagramItems = [
  { label: '플로차트', icon: 'i-material-symbols-account-tree-outline', onSelect: () => insertDiagram('flowchart'), 'data-testid': 'memo-drawing-diagram-insert-flowchart' },
  { label: '시스템 구성도', icon: 'i-material-symbols-dns-outline', onSelect: () => insertDiagram('architecture'), 'data-testid': 'memo-drawing-diagram-insert-architecture' },
  { label: 'ERD', icon: 'i-material-symbols-table-chart-outline', onSelect: () => insertDiagram('erd'), 'data-testid': 'memo-drawing-diagram-insert-erd' },
]

watch(marker, (value) => {
  if (value !== mountedMarker) void openDrawing()
}, { flush: 'post' })

watch(editable, next => canvas?.setEditable(next))

onMounted(() => {
  props.editor.on('update', syncEditable)
  void openDrawing()
})

onBeforeUnmount(() => {
  generation++
  props.editor.off('update', syncEditable)
  canvas?.unmount()
})

function syncEditable() {
  const next = props.editor.isEditable
  if (editable.value === next) return
  editable.value = next
  if (!canvas && status.value === 'empty' && next) void openDrawing()
}

async function openDrawing() {
  const current = ++generation
  const isCurrent = () => generation === current
  canvas?.unmount()
  canvas = null
  toolbar.value = null
  warning.value = ''
  mountedMarker = marker.value
  const drawing = parseDrawing(mountedMarker)
  height.value = drawing?.height ?? DEFAULT_DRAWING_HEIGHT
  if (!drawing || !host.value) {
    status.value = 'error'
    return
  }
  if (!editable.value && drawing.scene === null) {
    status.value = 'empty'
    return
  }
  status.value = 'loading'
  try {
    const { mountMemoDrawing } = await import('~/utils/mount-memo-drawing')
    if (!isCurrent() || !host.value) return
    const nextCanvas = await mountMemoDrawing({
      host: host.value,
      initialScene: drawing.scene,
      editable: editable.value,
      isCurrent,
      onReady: empty => { status.value = empty ? 'empty' : 'ready' },
      onError: () => { if (isCurrent()) status.value = 'error' },
      onUnsupported: showUnsupported,
      onToolbar: (target) => { if (isCurrent()) toolbar.value = target },
      onScene: (scene, mode) => {
        const { editor } = props
        const pos = props.getPos()
        if (!editor.isEditable || editor.isDestroyed || typeof pos !== 'number') return false
        const node = editor.state.doc.nodeAt(pos)
        if (node?.type.name !== DRAWING_TYPE || node.attrs.drawing !== mountedMarker) return false
        const next = JSON.stringify({ ...drawing, scene })
        if (next === mountedMarker) {
          warning.value = ''
          return true
        }
        const tr = editor.state.tr.setNodeAttribute(pos, 'drawing', next)
        if (!editor.markdown || editor.markdown.serialize(tr.doc.toJSON()).length > MAX_MEMO_CONTENT_LENGTH) {
          warning.value = '메모 용량 한도를 넘은 수정은 저장되지 않았습니다. 그림의 크기를 줄여 주세요.'
          return false
        }
        if (mode === 'validate') return true
        // Excalidraw owns canvas history. Synchronous commits feed the editor's route-leave save.
        tr.setMeta('addToHistory', false)
        mountedMarker = next
        editor.view.dispatch(tr)
        warning.value = ''
        return true
      },
    })
    if (!isCurrent()) {
      nextCanvas?.unmount()
      return
    }
    canvas = nextCanvas
    canvas?.setEditable(editable.value)
  } catch {
    if (isCurrent()) status.value = 'error'
  }
}

function insertDiagram(kind: MemoDrawingDiagram) {
  if (props.editor.isEditable) canvas?.insertDiagram(kind)
}

function showUnsupported() {
  warning.value = '그림 블록에는 이미지나 외부 콘텐츠를 넣을 수 없습니다.'
}

function suppressHelpShortcut(event: KeyboardEvent) {
  if (event.key !== '?' || event.isComposing) return
  const target = event.target
  if (target instanceof HTMLElement && (target.isContentEditable || target.matches('input, textarea'))) return
  event.stopPropagation()
}

function preventFileDrop(event: DragEvent) {
  if (!event.dataTransfer?.types.includes('Files')) return
  event.preventDefault()
  event.stopPropagation()
  if (editable.value && event.type === 'drop') showUnsupported()
}
</script>

<template>
  <NodeViewWrapper class="not-prose my-4 min-w-0" contenteditable="false" data-testid="memo-drawing-block">
    <div
      class="memo-drawing dark relative isolate w-full overflow-hidden rounded-lg border border-default bg-default"
      :style="{ height: `${height}px` }"
      aria-label="Excalidraw 그림"
      role="group"
      data-memo-drawing-controls
      @keydown.capture="suppressHelpShortcut"
      @dragover.capture="preventFileDrop"
      @drop.capture="preventFileDrop"
    >
      <div ref="host" class="absolute inset-0" data-testid="memo-drawing-canvas" />
      <Teleport v-if="toolbar && editable && (status === 'ready' || status === 'empty')" :to="toolbar">
        <div @keydown.stop>
          <UDropdownMenu
            :items="diagramItems"
            :modal="false"
            :content="{ align: 'end', sideOffset: 4, collisionPadding: 8 }"
            :ui="{ content: 'dark min-w-40', item: 'min-h-9' }"
          >
            <UButton
              label="다이어그램"
              icon="i-material-symbols-account-tree-outline"
              color="neutral"
              variant="soft"
              size="sm"
              class="memo-drawing-diagrams-trigger"
              data-testid="memo-drawing-diagrams-open"
            />
          </UDropdownMenu>
        </div>
      </Teleport>
      <div v-if="status === 'loading'" class="absolute inset-0 grid place-items-center bg-default" role="status">
        <UIcon name="i-material-symbols-progress-activity" class="size-6 animate-spin text-muted" aria-label="그림 불러오는 중" />
      </div>
      <div v-else-if="status === 'error'" class="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-default p-4 text-center">
        <p role="alert" class="text-sm text-muted">그림을 불러오지 못했습니다.</p>
        <UButton color="neutral" variant="outline" size="sm" data-testid="memo-drawing-retry" @click="openDrawing">다시 시도</UButton>
      </div>
      <div v-else-if="status === 'empty'" class="pointer-events-none absolute inset-0 grid place-items-center p-4 text-center text-sm text-muted">
        {{ editable ? '도구를 골라 그림을 그려 보세요.' : '빈 그림' }}
      </div>
    </div>
    <p v-if="warning" role="alert" class="mt-1 text-sm text-warning">{{ warning }}</p>
  </NodeViewWrapper>
</template>

<style scoped>
.memo-drawing {
  container-type: size;
  color-scheme: only dark;
}

.memo-drawing :deep(.excalidraw) {
  --editor-container-padding: 0.375rem;
  --memo-drawing-tool-size: 1.875rem;
  --memo-drawing-toolbar-shadow: 0 1px 5px #0002;
}

.memo-drawing :deep(.excalidraw--mobile) {
  --memo-drawing-tool-size: clamp(1.5rem, calc((100cqi - 2.625rem) / 10), 2rem);
}

@media (pointer: coarse) {
  .memo-drawing :deep(.excalidraw--mobile) {
    --memo-drawing-tool-size: 2rem;
  }
}

.memo-drawing :deep(.App-menu_top) {
  gap: 0.5rem;
}

.memo-drawing :deep(.App-toolbar-container .App-toolbar) {
  width: max-content;
  max-width: 100%;
  padding: 0.1875rem;
  box-shadow: var(--memo-drawing-toolbar-shadow);
}

.memo-drawing :deep(.App-toolbar-container .App-toolbar > .Stack_horizontal) {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 0.125rem;
}

.memo-drawing :deep(.App-toolbar-container :is(.ToolIcon__icon, .App-toolbar__extra-tools-trigger)) {
  width: var(--memo-drawing-tool-size);
  height: var(--memo-drawing-tool-size);
}

.memo-drawing :deep(:is(.App-toolbar-container, .layer-ui__wrapper__top-right) input:focus-visible + :is(.ToolIcon__icon, .sidebar-trigger)) {
  outline: 2px solid var(--focus-highlight-color);
  outline-offset: -2px;
}

.memo-drawing :deep(.App-toolbar-container .App-toolbar__divider) {
  height: 1rem;
  margin: 0;
}

.memo-drawing :deep(.App-toolbar__extra-tools-dropdown) {
  min-width: min(100%, 11.875rem);
}

.memo-drawing :deep(.App-toolbar__extra-tools-dropdown .dropdown-menu-container) {
  max-height: calc(100cqb - 4rem);
}

.memo-drawing :deep(.App-top-bar > section) {
  max-width: 100%;
  pointer-events: none;
}

.memo-drawing :deep(.App-top-bar > section > .Stack_vertical) {
  grid-template-columns: minmax(0, 1fr);
}

.memo-drawing :deep(.App-top-bar .App-toolbar-container) {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  align-items: flex-start;
  max-width: 100%;
}

.memo-drawing :deep(.App-top-bar :is(.App-toolbar, .mobile-misc-tools-container, .memo-drawing-toolbar-slot)) {
  pointer-events: var(--ui-pointerEvents);
}

.memo-drawing :deep(.memo-drawing-toolbar-slot) {
  align-self: center;
}

.memo-drawing-diagrams-trigger {
  min-block-size: calc(var(--memo-drawing-tool-size) + 0.375rem);
  border-radius: var(--border-radius-lg);
  background-color: var(--island-bg-color);
  color: var(--color-on-surface);
  box-shadow: var(--memo-drawing-toolbar-shadow);
}

@media (hover: hover) {
  .memo-drawing-diagrams-trigger:hover {
    background-color: var(--button-hover-bg);
  }
}

.memo-drawing-diagrams-trigger[aria-expanded='true'] {
  background-color: var(--color-surface-primary-container);
  color: var(--color-on-primary-container);
}

.memo-drawing-diagrams-trigger:focus-visible {
  outline: 2px solid var(--focus-highlight-color);
  outline-offset: -2px;
  box-shadow: var(--memo-drawing-toolbar-shadow);
}

.memo-drawing :deep(.mobile-misc-tools-container) {
  position: static;
  flex-direction: row;
  align-items: center;
  gap: 0.125rem;
  padding: 0.1875rem;
  border: 0;
  border-radius: var(--border-radius-lg);
  box-shadow: var(--memo-drawing-toolbar-shadow);
  overflow: visible;
}

.memo-drawing :deep(.mobile-misc-tools-container .ToolIcon__icon) {
  width: var(--memo-drawing-tool-size);
  height: var(--memo-drawing-tool-size);
  padding: 0;
  border-radius: var(--border-radius-lg);
}

.memo-drawing :deep(.App-top-bar .HintViewer) {
  margin-top: 0.125rem;
  padding-inline: 0;
}

.memo-drawing :deep(.App-bottom-bar > .Island) {
  position: static;
  width: max-content;
  min-width: 0;
  background: none;
  box-shadow: none;
  pointer-events: none;
}

.memo-drawing :deep(.App-bottom-bar > .Island:has(> .App-mobile-menu)) {
  width: 100%;
}

.memo-drawing :deep(.App-bottom-bar :is(footer.App-toolbar, .App-mobile-menu)) {
  background: var(--island-bg-color);
  border-radius: var(--border-radius-lg);
  box-shadow: var(--memo-drawing-toolbar-shadow);
  pointer-events: var(--ui-pointerEvents);
}

.memo-drawing :deep(.App-bottom-bar footer.App-toolbar) {
  width: max-content;
  max-width: 100%;
}

.memo-drawing :deep(.App-toolbar-content) {
  justify-content: flex-start;
  gap: 0.125rem;
  padding: 0.1875rem;
}

.memo-drawing :deep(.App-toolbar-content > div:last-child:not(.dropdown-menu)) {
  display: flex;
  gap: 0.125rem;
}

.memo-drawing :deep(.App-bottom-bar .scroll-back-to-content) {
  bottom: calc(2.625rem + var(--sab, 0px));
  width: max-content;
  max-width: 100%;
  padding: 0.375rem 0.75rem;
  z-index: auto;
}

.memo-drawing :deep(.main-menu-trigger),
.memo-drawing :deep(.help-icon),
.memo-drawing :deep(.default-sidebar-trigger),
.memo-drawing :deep(.default-sidebar [aria-controls$='-content-library']),
.memo-drawing :deep(.context-menu [data-testid='addToLibrary']),
.memo-drawing :deep(.context-menu [data-testid='addToLibrary'] + hr),
.memo-drawing :deep(.excalidraw--view-mode .App-bottom-bar .App-toolbar-content),
.memo-drawing :deep([data-testid='toolbar-embeddable']) {
  display: none;
}
</style>
