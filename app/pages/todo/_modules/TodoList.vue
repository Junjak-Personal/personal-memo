<script setup lang="ts">
/**
 * 할 일 (설계문서 §3.5) — 안 끝난 할 일을 모아 본다. 할 일은 「할 일」 폴더에만 있고, 여기서 추가한 것도 거기에 생긴다.
 * 목록은 사이드바 트리에서 고른다 — 따로 불러오지 않는다(체크·추가가 트리를 바꾸면 여기도 바로 바뀐다).
 * 이 화면에서 끝낸 것은 떠날 때까지 줄을 그은 채 남긴다 — 잘못 눌렀으면 바로 되돌릴 수 있게.
 * 순서는 정해져 있다 (2026-10-22) — 날짜 빠른 순, 날짜 없는 것은 맨 아래, 같은 날짜 안에서는 중요도 상 → 중 → 하 (compareOpenTodos).
 */
import type { MemoMeta } from '#shared/types/memo'
import { todayKst } from '#shared/utils/memo-date'
import { compareOpenTodos } from '#shared/utils/todo'

const toast = useToast()
const { tree, error } = useMemoTree()
const todo = useTodo()

const titleInput = ref('')
/** 새 할 일의 날짜 — 기본은 오늘. 추가한 뒤에도 그대로 둔다(같은 날 할 일을 이어서 넣기 좋게). 지우면 날짜 없는 할 일 */
const newDate = ref<string | null>(todayKst())
const newDateEnd = ref<string | null>(null)
const adding = ref(false)
/** 이 화면에서 끝낸 할 일 — 떠날 때까지 목록에 남긴다 */
const finishedHere = ref<string[]>([])

const items = computed(() =>
  (tree.value?.memos ?? [])
    .filter((m) => m.done === false || (m.done === true && finishedHere.value.includes(m.id)))
    .sort(compareOpenTodos),
)
const openCount = computed(() => items.value.filter((m) => m.done === false).length)
const canAdd = computed(() => titleInput.value.trim().length > 0)

const today = todayKst()

function overdue(memo: MemoMeta) {
  return memo.done === false && memo.date !== null && (memo.dateEnd ?? memo.date) < today
}

function dateLabel(memo: MemoMeta) {
  if (!memo.date) return null
  return memo.dateEnd ? `${formatDay(memo.date)} ~ ${formatDay(memo.dateEnd)}` : formatDay(memo.date)
}

async function add() {
  const title = titleInput.value.trim()
  if (!title || adding.value) return
  adding.value = true
  try {
    await todo.addTodo(title, newDate.value, newDateEnd.value)
    titleInput.value = ''
  } catch (e) {
    toast.add({ color: 'error', title: apiMessage(e, '할 일을 추가하지 못했습니다') })
  } finally {
    adding.value = false
  }
}

function onNewDate(date: string | null, dateEnd: string | null) {
  newDate.value = date
  newDateEnd.value = dateEnd
}

async function toggle(memo: MemoMeta) {
  const next = memo.done !== true
  if (next && !finishedHere.value.includes(memo.id)) finishedHere.value = [...finishedHere.value, memo.id]
  await todo.setDone(memo.id, next)
}
</script>

<template>
  <div class="flex min-h-0 w-full min-w-0 flex-1 flex-col">
    <Teleport to="#app-header-title" defer>할 일</Teleport>
    <Teleport to="#app-header-actions" defer>
      <span class="hidden text-sm text-muted sm:inline" data-testid="todo-open-count">{{ openCount }}개 남음</span>
      <UButton
        to="/todo/done"
        color="neutral"
        variant="ghost"
        size="sm"
        icon="i-material-symbols-task-alt"
        class="relative h-8 shrink-0 px-2 before:content-[''] before:absolute before:-inset-y-1.5 before:-inset-x-1 lg:before:hidden"
        data-testid="todo-done-link"
      >
        완료 목록
      </UButton>
    </Teleport>

    <div class="min-h-0 flex-1 overflow-y-auto px-3.5 pt-2 pb-4 sm:px-6 sm:pt-4 sm:pb-6" data-testid="todo-scroll-area">
      <div class="mx-auto flex w-full max-w-2xl flex-col">
        <p v-if="error" class="py-20 text-center text-error">{{ error }}</p>
        <div v-else-if="tree && !items.length" class="flex flex-col items-center gap-3 py-20 text-center text-muted" data-testid="todo-empty">
          <UIcon name="i-material-symbols-task-alt" class="size-10 text-dimmed" />
          남은 할 일이 없습니다
        </div>
        <div v-else class="flex flex-col gap-0.5">
          <p class="pb-1 text-xs text-muted sm:hidden">남은 할 일 {{ openCount }}개</p>
          <ul class="flex flex-col divide-y divide-default" data-testid="todo-list">
            <li v-for="memo in items" :key="memo.id" class="flex items-center gap-2 py-2 sm:gap-3 sm:py-2.5" :data-testid="`todo-item-${memo.id}`">
              <span
                class="-ms-1.5 flex size-9 shrink-0 items-center justify-center sm:ms-0 sm:size-auto"
                @click.self="!todo.pending.value.includes(memo.id) && toggle(memo)"
              >
                <UCheckbox
                  :model-value="memo.done === true"
                  :disabled="todo.pending.value.includes(memo.id)"
                  :aria-label="memo.done ? '안 끝난 것으로 되돌리기' : '끝냄'"
                  size="lg"
                  data-testid="todo-check"
                  @update:model-value="toggle(memo)"
                />
              </span>
              <NuxtLink :to="memoPath(memo.id)" class="flex min-w-0 flex-1 flex-col justify-center py-0.5">
                <p class="truncate" :class="memo.done ? 'text-muted line-through' : 'font-medium'">{{ memo.title || '제목 없음' }}</p>
                <p v-if="memo.date" class="truncate text-xs text-muted">
                  <span :class="overdue(memo) && 'text-error'">{{ dateLabel(memo) }}</span>
                </p>
              </NuxtLink>
              <TodoPriorityMenu
                :priority="memo.priority"
                :disabled="memo.done === true || todo.pending.value.includes(memo.id)"
                test-id="todo-priority"
                @pick="todo.setPriority(memo.id, $event)"
              />
            </li>
          </ul>
        </div>
      </div>
    </div>

    <div
      class="shrink-0 border-t border-default/60 bg-default/95 px-3.5 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur-sm sm:px-6 sm:pt-3"
      data-testid="todo-composer-dock"
    >
      <form
        class="mx-auto flex w-full max-w-2xl flex-col gap-1.5 rounded-xl border border-default bg-elevated/40 px-2.5 pt-1.5 pb-2 transition-colors focus-within:border-primary/60 focus-within:bg-default sm:px-3"
        @submit.prevent="add"
      >
        <UInput
          v-model="titleInput"
          icon="i-material-symbols-add-task"
          variant="none"
          placeholder="할 일 추가..."
          enterkeyhint="done"
          :maxlength="200"
          :ui="{ base: 'h-8 ps-7 pe-1 py-1 text-sm placeholder:text-dimmed', leading: 'ps-1', leadingIcon: 'size-4 text-dimmed' }"
          class="w-full"
          data-testid="todo-add-input"
        />
        <div class="flex items-center justify-between gap-2">
          <div class="min-w-0">
            <MemoDatePicker :date="newDate" :date-end="newDateEnd" size="sm" popover-side="top" test-id="todo-date" @change="onNewDate" />
          </div>
          <UButton
            type="submit"
            icon="i-lucide-arrow-up"
            size="xs"
            :color="canAdd ? 'primary' : 'neutral'"
            :variant="canAdd ? 'solid' : 'soft'"
            :loading="adding"
            :disabled="!canAdd"
            aria-label="추가"
            class="relative size-7 shrink-0 justify-center rounded-full before:content-[''] before:absolute before:-inset-2 lg:before:hidden"
            data-testid="todo-add-button"
          />
        </div>
      </form>
    </div>
  </div>
</template>
