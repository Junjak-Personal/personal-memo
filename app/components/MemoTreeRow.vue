<script setup lang="ts">
import type { TreeItem } from '@nuxt/ui'
import { isInteractiveTreeControl } from '~/utils/sidebar-tree'

const props = defineProps<{ item: TreeItem; expanded: boolean; toggleTestId: string; draggable?: boolean }>()
defineEmits<{ toggle: [] }>()

const rowEl = useTemplateRef<HTMLDivElement>('rowEl')
const dragSuppressed = ref(false)
const isDraggable = computed(() => props.draggable === true && !dragSuppressed.value)

let cleanupDragListeners: (() => void) | null = null

function restoreDraggable() {
  cleanupDragListeners?.()
  cleanupDragListeners = null
  dragSuppressed.value = false
  if (rowEl.value) rowEl.value.draggable = props.draggable === true
}

function onPointerDownCapture(event: PointerEvent) {
  if (!props.draggable) return
  if (!isInteractiveTreeControl(event.target)) {
    restoreDraggable()
    return
  }
  // 버튼·체크박스 위 미세 이동(≥3px)이나 WebKit/WKWebView 에서 행 드래그가 클릭을 가로채지 않게 즉시 끈다.
  dragSuppressed.value = true
  if (rowEl.value) rowEl.value.draggable = false
  cleanupDragListeners?.()
  const onRelease = () => restoreDraggable()
  window.addEventListener('pointerup', onRelease, true)
  window.addEventListener('pointercancel', onRelease, true)
  // capture: false 로 두어야 버튼 클릭으로 내부 포커스가 이동할 때 발생하는 요소 blur 에 오작동하지 않는다.
  window.addEventListener('blur', onRelease)
  cleanupDragListeners = () => {
    window.removeEventListener('pointerup', onRelease, true)
    window.removeEventListener('pointercancel', onRelease, true)
    window.removeEventListener('blur', onRelease)
  }
}

function onDragStartCapture(event: DragEvent) {
  if (!dragSuppressed.value && !isInteractiveTreeControl(event.target)) return
  event.preventDefault()
  event.stopPropagation()
}

onBeforeUnmount(() => {
  cleanupDragListeners?.()
  cleanupDragListeners = null
})
</script>

<template>
  <div
    ref="rowEl"
    class="-mx-1 flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1"
    :draggable="isDraggable"
    @pointerdown.capture="onPointerDownCapture"
    @dragstart.capture="onDragStartCapture"
  >
    <slot name="leading"><UIcon :name="String(item.icon)" class="size-5 shrink-0" /></slot>
    <span class="truncate" :class="item.done === true && 'text-muted line-through'">{{ item.label }}</span>
    <slot name="after-label" />
    <span class="ms-auto flex shrink-0 items-center">
      <slot name="actions" />
      <UButton
        v-if="item.kind === 'folder'"
        :icon="expanded ? 'i-material-symbols-keyboard-arrow-up' : 'i-material-symbols-keyboard-arrow-down'"
        color="neutral"
        variant="ghost"
        size="xs"
        :draggable="false"
        class="relative size-8 justify-center [-webkit-user-drag:none] before:content-[''] before:absolute before:-inset-1.5 lg:size-6 lg:before:hidden"
        :aria-label="expanded ? '폴더 접기' : '폴더 펼치기'"
        :aria-expanded="expanded"
        :data-testid="toggleTestId"
        @pointerdown.stop
        @click.stop="$emit('toggle')"
      />
    </span>
  </div>
</template>
