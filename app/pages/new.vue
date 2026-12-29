<script setup lang="ts">
import { newMemoActionGuard, parseUrlAction } from '~/utils/url-actions'

const route = useRoute()
const queue = useStructureQueue()
const { createMemo } = useCreateMemo()

const creating = ref(true)
const errorMessage = ref<string | null>(null)
const action = computed(() => {
  const parsed = parseUrlAction('/new', route.query)
  return parsed?.kind === 'new' ? parsed : { kind: 'new' as const, folder: '', title: '', content: '' }
})

function executionToken() {
  const position = typeof window !== 'undefined' && typeof window.history.state?.position === 'number'
    ? String(window.history.state.position)
    : 'init'
  return `${position}:${route.fullPath}`
}

async function runCreate(
  folder = action.value.folder,
  title = action.value.title,
  content = action.value.content,
  token = executionToken(),
) {
  creating.value = true
  errorMessage.value = null
  try {
    const result = await newMemoActionGuard.run(token, async () => {
      if (!(await queue.apply())) {
        throw new Error('대기 중인 폴더 변경을 먼저 반영하지 못했습니다')
      }
      await createMemo(folder, { title, content, replace: true, autofocus: true, rethrow: true })
    })
    if (result.status === 'duplicate') {
      await navigateTo('/', { replace: true })
    }
  } catch (error) {
    errorMessage.value = apiMessage(error, '메모를 만들지 못했습니다')
  } finally {
    creating.value = false
  }
}

onMounted(() => {
  void runCreate()
})
</script>

<template>
  <div class="flex min-w-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center" data-testid="new-memo-action-page">
    <!--
      화면 전환 애니메이션은 페이지 최상위 요소가 하나여야 걸린다.
      🔴 이 주석을 div 밖(위)에 두면 안 된다.
    -->
    <template v-if="creating">
      <UIcon name="i-material-symbols-progress-activity" class="size-6 animate-spin text-muted" aria-hidden="true" />
      <p class="text-sm text-muted">새 메모를 만드는 중…</p>
    </template>
    <template v-else-if="errorMessage">
      <UIcon name="i-material-symbols-error-outline" class="size-8 text-error" aria-hidden="true" />
      <p class="text-sm text-muted" role="alert" data-testid="new-memo-action-error">{{ errorMessage }}</p>
      <div class="flex flex-wrap justify-center gap-2">
        <UButton to="/" color="neutral" variant="outline" size="sm">처음으로</UButton>
        <UButton v-if="action.folder" color="neutral" variant="outline" size="sm" data-testid="new-memo-action-root" @click="runCreate('', action.title, action.content, `root:${Date.now()}`)">최상위에 만들기</UButton>
        <UButton size="sm" data-testid="new-memo-action-retry" @click="runCreate(action.folder, action.title, action.content, `retry:${Date.now()}`)">다시 시도</UButton>
      </div>
    </template>
  </div>
</template>
