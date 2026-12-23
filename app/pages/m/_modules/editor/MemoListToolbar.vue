<script setup lang="ts">
import type { Editor } from '@tiptap/vue-3'
import type {} from '~/utils/editor-interactions'

const props = defineProps<{ editor: Editor; disabled?: boolean }>()
const revision = ref(0)
function sync() { revision.value++ }
const state = computed(() => {
  revision.value
  const { editor } = props
  const list = editor.isActive('taskItem') || editor.isActive('listItem')
  const visible = list && editor.isEditable && !editor.isActive('table') && !editor.isActive('codeBlock')
  if (!visible) return { visible: false, indent: false, outdent: false, task: false }
  return {
    visible: true,
    indent: editor.can().indentMemoList(),
    outdent: editor.can().outdentMemoList(),
    task: editor.isActive('taskItem'),
  }
})
onMounted(() => props.editor.on('transaction', sync))
onBeforeUnmount(() => props.editor.off('transaction', sync))
</script>

<template>
  <div
    v-if="state.visible"
    class="flex w-full items-center gap-1.5 border-b border-default bg-default px-2.5 py-1 lg:hidden"
    role="toolbar"
    aria-label="목록 편집"
    data-testid="memo-list-toolbar"
  >
    <UButton
      icon="i-material-symbols-format-indent-decrease"
      label="내어쓰기"
      color="neutral"
      variant="outline"
      size="xs"
      class="relative h-8 flex-1 justify-center text-xs before:content-[''] before:absolute before:-inset-y-1.5 before:-inset-x-0.5"
      :disabled="disabled || !state.outdent"
      data-testid="memo-list-outdent"
      @pointerdown.prevent
      @click="editor.chain().focus().outdentMemoList().run()"
    />
    <UButton
      icon="i-material-symbols-format-indent-increase"
      label="들여쓰기"
      color="neutral"
      variant="outline"
      size="xs"
      class="relative h-8 flex-1 justify-center text-xs before:content-[''] before:absolute before:-inset-y-1.5 before:-inset-x-0.5"
      :disabled="disabled || !state.indent"
      data-testid="memo-list-indent"
      @pointerdown.prevent
      @click="editor.chain().focus().indentMemoList().run()"
    />
    <UButton
      v-if="state.task"
      icon="i-material-symbols-check-box-outline"
      label="완료 전환"
      color="neutral"
      variant="outline"
      size="xs"
      class="relative h-8 flex-1 justify-center text-xs before:content-[''] before:absolute before:-inset-y-1.5 before:-inset-x-0.5"
      :disabled="disabled"
      data-testid="memo-list-toggle"
      @pointerdown.prevent
      @click="editor.chain().focus().toggleMemoTask().run()"
    />
  </div>
</template>
