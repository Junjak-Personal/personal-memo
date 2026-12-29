<script setup lang="ts">
import { BLOG_CATEGORIES, buildAgentPublishPrompt, formatAstroMarkdown, inferBlogCategory, type BlogCategory } from '~/utils/blog-export'

const toast = useToast()

const props = defineProps<{
  memoId: () => string
  title: () => string
  folder: string
  tags: () => string[]
  date: () => string | null
  created: () => string | null
  currentContent: () => string
  autoOpen?: boolean
}>()

const emit = defineEmits<{ closed: [] }>()

const open = ref(false)
const revision = ref(0)
const category = ref<BlogCategory>('Web')

const memoUrl = computed(() => {
  void revision.value
  return new URL(memoPath(props.memoId()), window.location.origin).href
})
const agentPrompt = computed(() => {
  void revision.value
  return buildAgentPublishPrompt({ memoUrl: memoUrl.value, title: props.title(), category: category.value })
})
const exportResult = computed(() => {
  void revision.value
  return formatAstroMarkdown({
    title: props.title(),
    content: props.currentContent(),
    folder: props.folder,
    tags: props.tags(),
    date: props.date(),
    created: props.created(),
    category: category.value,
  })
})
const warningSummary = computed(() => exportResult.value.warnings.map(item => item.label).join(' · '))

watch(open, (value, previous) => {
  if (previous && !value) emit('closed')
})

onMounted(() => {
  if (props.autoOpen) show()
})

function show() {
  revision.value++
  category.value = inferBlogCategory({
    folder: props.folder,
    title: props.title(),
    tags: props.tags(),
    content: props.currentContent(),
  })
  open.value = true
}

function close() {
  open.value = false
}

function onOpen(value: boolean) {
  if (!value) close()
}

async function copyText(text: string, successTitle: string) {
  try {
    await navigator.clipboard.writeText(text)
    toast.add({ title: successTitle })
    close()
  } catch {
    toast.add({ color: 'error', title: '클립보드에 복사하지 못했습니다' })
  }
}

function copyAgentPrompt() {
  void copyText(agentPrompt.value, '에이전트 발행 요청을 복사했습니다')
}

function copyAstroMarkdown() {
  void copyText(exportResult.value.markdown, 'Astro Markdown을 복사했습니다')
}

defineExpose({ show })
</script>

<template>
  <UModal :open="open" title="블로그 초안 내보내기" @update:open="onOpen">
    <template #body>
      <div class="space-y-3" data-testid="memo-blog-export-dialog">
        <div class="flex items-center justify-between gap-3">
          <label for="memo-blog-export-category" class="text-sm text-muted">카테고리</label>
          <select
            id="memo-blog-export-category"
            v-model="category"
            class="h-9 rounded-md border border-default bg-default px-2.5 text-sm text-highlighted focus-visible:outline-2 focus-visible:outline-primary"
            data-testid="memo-blog-export-category"
          >
            <option v-for="item in BLOG_CATEGORIES" :key="item" :value="item">{{ item }}</option>
          </select>
        </div>

        <p class="truncate rounded-md bg-muted/50 px-2.5 py-2 font-mono text-xs text-muted" data-testid="memo-blog-export-prompt-preview">
          {{ agentPrompt }}
        </p>

        <p v-if="warningSummary" class="text-xs text-muted" data-testid="memo-blog-export-warnings">
          변환 참고 · {{ warningSummary }}
        </p>
      </div>
    </template>
    <template #footer>
      <div class="flex w-full flex-wrap justify-end gap-2">
        <UButton
          icon="i-material-symbols-markdown-outline"
          color="neutral"
          variant="outline"
          data-testid="memo-blog-export-copy-md"
          @click="copyAstroMarkdown"
        >
          Astro Markdown 복사
        </UButton>
        <UButton
          icon="i-material-symbols-smart-toy-outline"
          data-testid="memo-blog-export-copy-prompt"
          @click="copyAgentPrompt"
        >
          에이전트 발행 요청 복사
        </UButton>
      </div>
    </template>
  </UModal>
</template>
