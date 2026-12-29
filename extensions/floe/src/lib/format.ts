import type { CreateMemoInput, FolderNode, FolderOption, MemoMeta, TodoPriority } from "./types";

export const TODO_FOLDER = "할 일";

const PRIORITY_ORDER: readonly TodoPriority[] = ["high", "medium", "low"];

export const PRIORITY_LABEL: Record<TodoPriority, string> = {
  high: "상",
  medium: "중",
  low: "하",
};

const MAX_TITLE_LENGTH = 200;
const MAX_DERIVED_TITLE_LENGTH = 60;
const MAX_TAGS = 20;
const MAX_TAG_LENGTH = 50;

/**
 * Normalize a user-supplied base URL into an origin + clean base URL without trailing slash.
 */
export function normalizeBaseUrl(raw: string): { baseUrl: string; origin: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("서버 주소(Base URL)가 비어 있습니다. Floe 설정에서 서버 주소를 입력하세요.");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("서버 주소 형식이 올바르지 않습니다. 예: https://memo.jun-devlog.win");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("서버 주소는 http:// 또는 https:// 로 시작해야 합니다.");
  }
  const normalizedPath = parsed.pathname.replace(/\/+$/, "");
  return {
    baseUrl: `${parsed.origin}${normalizedPath}`,
    origin: parsed.origin,
  };
}

/**
 * Build the browser URL for opening a memo in Personal Memo.
 * Uses encodeURIComponent because path-based IDs (`p:업무/회의.md`) can contain slashes.
 */
export function buildMemoWebUrl(baseUrl: string, id: string): string {
  const { baseUrl: cleanBase } = normalizeBaseUrl(baseUrl);
  return `${cleanBase}/m/${encodeURIComponent(id)}`;
}

/**
 * Parse comma- or whitespace-separated tags, stripping leading `#`, deduplicating case-insensitively.
 */
export function parseTagsInput(raw: string): string[] {
  if (!raw.trim()) return [];
  const seen = new Set<string>();
  const result: string[] = [];

  for (const token of raw.split(/[,\n\s]+/)) {
    const cleaned = token.trim().replace(/^#+/, "").trim();
    if (!cleaned || cleaned.length > MAX_TAG_LENGTH) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(cleaned);
    if (result.length >= MAX_TAGS) break;
  }

  return result;
}

/**
 * Derive a clean memo title when the user leaves the title blank or submits inline quick text.
 */
export function deriveQuickMemoTitle(explicitTitle: string, content: string): string {
  const trimmedTitle = explicitTitle.trim();
  if (trimmedTitle) {
    return trimmedTitle.slice(0, MAX_TITLE_LENGTH);
  }

  const firstLine = content
    .split(/\r?\n/)
    .map((line) => line.replace(/^#+\s*/, "").replace(/^[-*+]\s+(\[[ xX]\]\s+)?/, "").trim())
    .find((line) => line.length > 0);

  if (!firstLine) {
    return "빠른 메모";
  }

  if (firstLine.length <= MAX_DERIVED_TITLE_LENGTH) {
    return firstLine;
  }

  return `${firstLine.slice(0, MAX_DERIVED_TITLE_LENGTH - 1).trimEnd()}…`;
}

export interface QuickMemoDraft {
  title?: string;
  content: string;
  folder?: string;
  tagsInput?: string;
  isTodo?: boolean;
  priority?: TodoPriority;
}

/**
 * Format a CreateMemoInput payload matching `POST /api/memos` server validation rules.
 */
export function buildCreateMemoPayload(draft: QuickMemoDraft): CreateMemoInput {
  const content = draft.content.replace(/\r\n/g, "\n");
  const title = deriveQuickMemoTitle(draft.title ?? "", content);
  const folder = (draft.folder ?? "").trim().replace(/^\/+|\/+$/g, "");
  const tags = parseTagsInput(draft.tagsInput ?? "");

  const payload: CreateMemoInput = {
    title,
    content,
    folder: draft.isTodo ? TODO_FOLDER : folder,
    date: null,
    dateEnd: null,
  };

  if (tags.length > 0) {
    payload.tags = tags;
  }

  if (draft.isTodo) {
    payload.done = false;
    if (draft.priority) {
      payload.priority = draft.priority;
    }
  }

  return payload;
}

/**
 * Flatten nested folder tree into dropdown options, keeping root (`""`) first.
 */
export function flattenFolderOptions(folders: readonly FolderNode[], extraFolder?: string): FolderOption[] {
  const options: FolderOption[] = [{ path: "", label: "최상위 (루트)", depth: 0 }];
  const seen = new Set<string>([""]);

  function walk(nodes: readonly FolderNode[], depth: number): void {
    const sorted = [...nodes].sort((a, b) => a.name.localeCompare(b.name, "ko"));
    for (const node of sorted) {
      if (!seen.has(node.path)) {
        seen.add(node.path);
        const indent = depth > 0 ? `${"  ".repeat(depth)}└ ` : "";
        options.push({
          path: node.path,
          label: `${indent}${node.path}`,
          depth,
        });
      }
      if (node.children.length > 0) {
        walk(node.children, depth + 1);
      }
    }
  }

  walk(folders, 0);

  const normalizedExtra = extraFolder?.trim().replace(/^\/+|\/+$/g, "") ?? "";
  if (normalizedExtra && !seen.has(normalizedExtra)) {
    options.push({
      path: normalizedExtra,
      label: normalizedExtra,
      depth: 0,
    });
  }

  return options;
}

/**
 * Sort recent memos by updated timestamp descending, falling back to created and title.
 */
export function sortRecentMemos<T extends Pick<MemoMeta, "updated" | "created" | "title">>(memos: readonly T[]): T[] {
  return [...memos].sort((a, b) => {
    const timeA = a.updated ?? a.created ?? "";
    const timeB = b.updated ?? b.created ?? "";
    return timeB.localeCompare(timeA) || a.title.localeCompare(b.title, "ko");
  });
}

/**
 * Match Personal Memo's `compareOpenTodos` ordering:
 * 1. Earliest scheduled date first (unscheduled last)
 * 2. Priority high -> medium -> low
 * 3. Most recently created
 * 4. Title (Korean locale)
 */
export function sortOpenTodos<T extends Pick<MemoMeta, "title" | "date" | "priority" | "created">>(todos: readonly T[]): T[] {
  return [...todos].sort((a, b) => {
    if (a.date !== b.date) {
      if (a.date === null) return 1;
      if (b.date === null) return -1;
      return a.date.localeCompare(b.date);
    }
    return (
      PRIORITY_ORDER.indexOf(a.priority) - PRIORITY_ORDER.indexOf(b.priority) ||
      (b.created ?? "").localeCompare(a.created ?? "") ||
      a.title.localeCompare(b.title, "ko")
    );
  });
}

/**
 * Match Personal Memo's `compareDoneTodos` ordering:
 * Most recent date/created first, then created desc, then title.
 */
export function sortDoneTodos<T extends Pick<MemoMeta, "title" | "date" | "created">>(todos: readonly T[]): T[] {
  return [...todos].sort((a, b) => {
    const keyA = (a.date ?? a.created ?? "").slice(0, 10);
    const keyB = (b.date ?? b.created ?? "").slice(0, 10);
    return keyB.localeCompare(keyA) || (b.created ?? "").localeCompare(a.created ?? "") || a.title.localeCompare(b.title, "ko");
  });
}

/**
 * Filter and partition memos from `TreeResponse` into open and completed todos.
 */
export function extractTodos(memos: readonly MemoMeta[]): { open: MemoMeta[]; done: MemoMeta[] } {
  const open: MemoMeta[] = [];
  const done: MemoMeta[] = [];

  for (const memo of memos) {
    if (memo.done === false) {
      open.push(memo);
    } else if (memo.done === true) {
      done.push(memo);
    }
  }

  return {
    open: sortOpenTodos(open),
    done: sortDoneTodos(done),
  };
}

/**
 * Format an ISO timestamp as a compact local date/time label for list accessories.
 */
export function formatShortTimestamp(iso: string | null, now = new Date()): string {
  if (!iso) return "";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return iso.slice(0, 10);
  }

  const diffMs = now.getTime() - parsed.getTime();
  if (diffMs >= 0 && diffMs < 60_000) return "방금";
  if (diffMs >= 0 && diffMs < 3_600_000) return `${Math.floor(diffMs / 60_000)}분 전`;
  if (diffMs >= 0 && diffMs < 86_400_000) return `${Math.floor(diffMs / 3_600_000)}시간 전`;

  const year = parsed.getFullYear();
  const month = String(parsed.getMonth() + 1).padStart(2, "0");
  const day = String(parsed.getDate()).padStart(2, "0");

  if (year === now.getFullYear()) {
    return `${month}-${day}`;
  }
  return `${year}-${month}-${day}`;
}

/**
 * Format a todo's schedule range (`YYYY-MM-DD` or `YYYY-MM-DD ~ YYYY-MM-DD`).
 */
export function formatScheduleRange(date: string | null, dateEnd: string | null): string | null {
  if (!date) return null;
  if (dateEnd && dateEnd !== date) {
    return `${date} ~ ${dateEnd}`;
  }
  return date;
}

/**
 * Check whether an open todo's end date (or start date) is before today (YYYY-MM-DD in local time).
 */
export function isOverdueTodo(memo: Pick<MemoMeta, "date" | "dateEnd" | "done">, todayYmd?: string): boolean {
  if (memo.done !== false || !memo.date) return false;
  const effectiveEnd = memo.dateEnd ?? memo.date;
  const today = todayYmd ?? formatLocalYmd(new Date());
  return effectiveEnd < today;
}

export function formatLocalYmd(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Render markdown preview for Detail / List.Item.Detail with clean title header.
 */
export function formatMemoDetailMarkdown(title: string, content: string): string {
  const trimmedBody = content.trim();
  const heading = title.trim() || "(제목 없음)";
  if (!trimmedBody) {
    return `# ${heading}\n\n_내용이 비어 있습니다._`;
  }
  // Avoid duplicating the heading if the body already begins with an H1 matching the title.
  if (/^#\s+/.test(trimmedBody)) {
    return trimmedBody;
  }
  return `# ${heading}\n\n${trimmedBody}`;
}
