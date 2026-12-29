import {
  Action,
  ActionPanel,
  Color,
  Icon,
  List,
  openExtensionPreferences,
  showToast,
  Toast,
} from "@raycast/api";
import { useCallback, useEffect, useMemo, useState } from "react";
import { getErrorMessage, PersonalMemoError } from "./lib/api-client";
import { createClient } from "./lib/client-factory";
import {
  extractTodos,
  formatScheduleRange,
  isOverdueTodo,
  PRIORITY_LABEL,
} from "./lib/format";
import type { MemoMeta, TodoPriority } from "./lib/types";

type TodoFilter = "open" | "all" | "done";

function priorityColor(priority: TodoPriority): Color {
  if (priority === "high") return Color.Red;
  if (priority === "low") return Color.SecondaryText;
  return Color.Blue;
}

export default function TodosCommand() {
  const [memos, setMemos] = useState<MemoMeta[]>([]);
  const [filter, setFilter] = useState<TodoFilter>("open");
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const loadTodos = useCallback(async () => {
    setIsLoading(true);
    setErrorMessage(null);
    try {
      const client = createClient();
      const tree = await client.getTree();
      setMemos(tree.memos);
    } catch (error) {
      const message = getErrorMessage(error);
      setErrorMessage(message);
      const isAuthOrConfig =
        error instanceof PersonalMemoError && (error.code === "unauthorized" || error.code === "config");
      await showToast({
        style: Toast.Style.Failure,
        title: "할 일 목록 불러오기 실패",
        message,
        ...(isAuthOrConfig
          ? {
              primaryAction: {
                title: "확장 설정 열기",
                onAction: () => {
                  void openExtensionPreferences();
                },
              },
            }
          : {}),
      });
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadTodos();
  }, [loadTodos]);

  const { open: openTodos, done: doneTodos } = useMemo(() => extractTodos(memos), [memos]);

  const handleToggleDone = useCallback(async (todo: MemoMeta) => {
    const nextDone = !todo.done;
    setTogglingId(todo.id);

    // Optimistic update for snappy launcher feel
    setMemos((prev) => prev.map((item) => (item.id === todo.id ? { ...item, done: nextDone } : item)));

    try {
      const client = createClient();
      const updated = await client.setMemoDone(todo.id, nextDone);
      setMemos((prev) => prev.map((item) => (item.id === todo.id ? updated : item)));
      await showToast({
        style: Toast.Style.Success,
        title: nextDone ? "할 일 완료됨" : "할 일 다시 열림",
        message: updated.title || "(제목 없음)",
      });
    } catch (error) {
      // Roll back optimistic state on API failure
      setMemos((prev) => prev.map((item) => (item.id === todo.id ? todo : item)));
      await showToast({
        style: Toast.Style.Failure,
        title: "할 일 상태 변경 실패",
        message: getErrorMessage(error),
      });
    } finally {
      setTogglingId((current) => (current === todo.id ? null : current));
    }
  }, []);

  const client = useMemo(() => {
    try {
      return createClient();
    } catch {
      return null;
    }
  }, []);

  function renderTodoItem(todo: MemoMeta) {
    const isDone = todo.done === true;
    const memoUrl = client ? client.getMemoUrl(todo.id) : "";
    const schedule = formatScheduleRange(todo.date, todo.dateEnd);
    const overdue = isOverdueTodo(todo);
    const accessories: List.Item.Accessory[] = [];

    if (!isDone && todo.priority !== "medium") {
      accessories.push({
        tag: {
          value: `우선순위 ${PRIORITY_LABEL[todo.priority]}`,
          color: priorityColor(todo.priority),
        },
      });
    }

    if (schedule) {
      accessories.push({
        tag: {
          value: overdue ? `지남 · ${schedule}` : schedule,
          color: overdue ? Color.Orange : isDone ? Color.SecondaryText : Color.Blue,
        },
      });
    }

    for (const tag of todo.tags.slice(0, 2)) {
      accessories.push({ tag: { value: `#${tag}`, color: Color.Green } });
    }

    const icon = isDone
      ? { source: Icon.CheckCircle, tintColor: Color.Green }
      : { source: Icon.Circle, tintColor: priorityColor(todo.priority) };

    const keywords = [
      ...todo.tags,
      PRIORITY_LABEL[todo.priority],
      todo.priority,
      todo.date ?? "",
      isDone ? "완료" : "미완료",
    ].filter(Boolean);

    return (
      <List.Item
        key={todo.id}
        id={todo.id}
        icon={icon}
        title={todo.title || "(제목 없음)"}
        keywords={keywords}
        accessories={accessories}
        actions={
          <ActionPanel>
            <ActionPanel.Section>
              <Action
                title={isDone ? "미완료로 되돌리기" : "완료로 표시"}
                icon={isDone ? Icon.Circle : Icon.CheckCircle}
                onAction={() => handleToggleDone(todo)}
              />
              {memoUrl ? (
                <Action.OpenInBrowser
                  title="원본 메모 열기"
                  url={memoUrl}
                  shortcut={{ modifiers: ["cmd"], key: "o" }}
                />
              ) : null}
              {memoUrl ? (
                <Action.CopyToClipboard
                  title="링크 복사"
                  content={memoUrl}
                  shortcut={{ modifiers: ["cmd", "shift"], key: "c" }}
                />
              ) : null}
            </ActionPanel.Section>
            <ActionPanel.Section>
              <Action
                title={filter === "open" ? "완료된 할 일 함께 보기" : "미완료만 보기"}
                icon={Icon.Eye}
                shortcut={{ modifiers: ["cmd", "shift"], key: "d" }}
                onAction={() => setFilter((prev) => (prev === "open" ? "all" : "open"))}
              />
              <Action
                title="새로고침"
                icon={Icon.ArrowClockwise}
                shortcut={{ modifiers: ["cmd"], key: "r" }}
                onAction={loadTodos}
              />
            </ActionPanel.Section>
            <ActionPanel.Section>
              <Action title="확장 설정 열기" icon={Icon.Gear} onAction={openExtensionPreferences} />
            </ActionPanel.Section>
          </ActionPanel>
        }
      />
    );
  }

  const showOpenSection = filter === "open" || filter === "all";
  const showDoneSection = filter === "done" || filter === "all";
  const visibleCount = (showOpenSection ? openTodos.length : 0) + (showDoneSection ? doneTodos.length : 0);

  return (
    <List
      isLoading={isLoading || togglingId !== null}
      searchBarPlaceholder="할 일 필터 (제목·태그·날짜)..."
      searchBarAccessory={
        <List.Dropdown
          tooltip="표시 범위"
          value={filter}
          onChange={(value) => {
            if (value === "open" || value === "all" || value === "done") {
              setFilter(value);
            }
          }}
        >
          <List.Dropdown.Item value="open" title={`미완료 (${openTodos.length})`} />
          <List.Dropdown.Item value="all" title={`전체 (${openTodos.length + doneTodos.length})`} />
          <List.Dropdown.Item value="done" title={`완료됨 (${doneTodos.length})`} />
        </List.Dropdown>
      }
    >
      {errorMessage && visibleCount === 0 ? (
        <List.EmptyView
          title="할 일을 불러올 수 없습니다"
          description={errorMessage}
          actions={
            <ActionPanel>
              <Action title="다시 시도" icon={Icon.ArrowClockwise} onAction={loadTodos} />
              <Action title="확장 설정 열기" icon={Icon.Gear} onAction={openExtensionPreferences} />
            </ActionPanel>
          }
        />
      ) : visibleCount === 0 ? (
        <List.EmptyView
          title={filter === "open" ? "미완료 할 일이 없습니다" : "할 일이 없습니다"}
          description={
            filter === "open" && doneTodos.length > 0
              ? `완료된 할 일이 ${doneTodos.length}개 있습니다. ⌘⇧D 또는 드롭다운에서 볼 수 있습니다.`
              : "Personal Memo의 「할 일」 폴더에 할 일을 추가해 보세요."
          }
          actions={
            <ActionPanel>
              {filter === "open" && doneTodos.length > 0 ? (
                <Action
                  title="완료된 할 일 함께 보기"
                  icon={Icon.Eye}
                  onAction={() => setFilter("all")}
                />
              ) : null}
              <Action title="새로고침" icon={Icon.ArrowClockwise} onAction={loadTodos} />
              <Action title="확장 설정 열기" icon={Icon.Gear} onAction={openExtensionPreferences} />
            </ActionPanel>
          }
        />
      ) : (
        <>
          {showOpenSection && openTodos.length > 0 ? (
            <List.Section title={`미완료 (${openTodos.length})`}>
              {openTodos.map(renderTodoItem)}
            </List.Section>
          ) : null}
          {showDoneSection && doneTodos.length > 0 ? (
            <List.Section title={`완료됨 (${doneTodos.length})`}>
              {doneTodos.map(renderTodoItem)}
            </List.Section>
          ) : null}
        </>
      )}
    </List>
  );
}
