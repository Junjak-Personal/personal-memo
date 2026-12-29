import { describe, expect, test } from "bun:test";
import {
  buildCreateMemoPayload,
  buildMemoWebUrl,
  deriveQuickMemoTitle,
  extractTodos,
  flattenFolderOptions,
  formatMemoDetailMarkdown,
  formatScheduleRange,
  formatShortTimestamp,
  isOverdueTodo,
  normalizeBaseUrl,
  parseTagsInput,
  sortDoneTodos,
  sortOpenTodos,
  sortRecentMemos,
  TODO_FOLDER,
} from "../src/lib/format";
import type { FolderNode, MemoMeta } from "../src/lib/types";

function makeMemo(overrides: Partial<MemoMeta> = {}): MemoMeta {
  return {
    id: "01JTEST",
    path: "테스트.md",
    folder: "",
    title: "테스트",
    created: "2026-12-20T09:00:00+09:00",
    updated: "2026-12-20T09:00:00+09:00",
    date: null,
    dateEnd: null,
    tags: [],
    done: null,
    priority: "medium",
    public: false,
    unreadable: false,
    ...overrides,
  };
}

describe("URL & tag helpers", () => {
  test("normalizes baseUrl and rejects non-http protocols", () => {
    expect(normalizeBaseUrl("https://memo.jun-devlog.win///")).toEqual({
      baseUrl: "https://memo.jun-devlog.win",
      origin: "https://memo.jun-devlog.win",
    });
    expect(buildMemoWebUrl("https://memo.jun-devlog.win/", "p:업무/노트.md")).toBe(
      "https://memo.jun-devlog.win/m/p%3A%EC%97%85%EB%AC%B4%2F%EB%85%B8%ED%8A%B8.md",
    );
    expect(() => normalizeBaseUrl("")).toThrow();
    expect(() => normalizeBaseUrl("javascript:alert(1)")).toThrow();
  });

  test("parses comma and space separated tags cleanly", () => {
    expect(parseTagsInput("#업무, 아이디어  #업무\n회고, #Project, project")).toEqual([
      "업무",
      "아이디어",
      "회고",
      "Project",
    ]);
    expect(parseTagsInput("   ")).toEqual([]);
  });
});

describe("Quick memo payload formatting", () => {
  test("derives title from first meaningful markdown line when explicit title is empty", () => {
    expect(deriveQuickMemoTitle("직접 제목", "본문")).toBe("직접 제목");
    expect(deriveQuickMemoTitle("", "\n\n## 주간 회의 정리\n세부 내용")).toBe("주간 회의 정리");
    expect(deriveQuickMemoTitle("", "- [ ] 우유 사기")).toBe("우유 사기");
    expect(deriveQuickMemoTitle("", "   ")).toBe("빠른 메모");
  });

  test("formats regular memo and todo payloads accurately", () => {
    const regular = buildCreateMemoPayload({
      title: "",
      content: "첫 줄 제목\r\n두 번째 줄",
      folder: "/업무/회의/",
      tagsInput: "#주간, 회의",
    });

    expect(regular).toEqual({
      title: "첫 줄 제목",
      content: "첫 줄 제목\n두 번째 줄",
      folder: "업무/회의",
      date: null,
      dateEnd: null,
      tags: ["주간", "회의"],
    });

    const todo = buildCreateMemoPayload({
      title: "세금 신고",
      content: "홈택스 확인",
      folder: "업무",
      isTodo: true,
      priority: "high",
    });

    expect(todo).toEqual({
      title: "세금 신고",
      content: "홈택스 확인",
      folder: TODO_FOLDER,
      date: null,
      dateEnd: null,
      done: false,
      priority: "high",
    });
  });
});

describe("Folder flattening & memo/todo sorting", () => {
  test("flattens nested folders with root first and appends missing defaultFolder", () => {
    const tree: FolderNode[] = [
      {
        path: "업무",
        name: "업무",
        children: [{ path: "업무/회의", name: "회의", children: [] }],
      },
      { path: "개인", name: "개인", children: [] },
    ];

    const options = flattenFolderOptions(tree, "인박스");
    expect(options.map((o) => o.path)).toEqual(["", "개인", "업무", "업무/회의", "인박스"]);
  });

  test("sorts recent memos by updated descending", () => {
    const sorted = sortRecentMemos([
      makeMemo({ id: "1", title: "old", updated: "2026-12-01T00:00:00+09:00" }),
      makeMemo({ id: "2", title: "new", updated: "2026-12-30T00:00:00+09:00" }),
      makeMemo({ id: "3", title: "mid", updated: "2026-12-15T00:00:00+09:00" }),
    ]);
    expect(sorted.map((m) => m.id)).toEqual(["2", "3", "1"]);
  });

  test("extracts and sorts open and completed todos matching Personal Memo rules", () => {
    const memos: MemoMeta[] = [
      makeMemo({ id: "regular", title: "일반 메모", done: null }),
      makeMemo({ id: "open-nodate-low", title: "나중에", done: false, date: null, priority: "low" }),
      makeMemo({ id: "open-nodate-high", title: "긴급", done: false, date: null, priority: "high" }),
      makeMemo({ id: "open-early", title: "먼저", done: false, date: "2026-12-28", priority: "medium" }),
      makeMemo({ id: "open-late", title: "다음", done: false, date: "2026-12-31", priority: "high" }),
      makeMemo({ id: "done-old", title: "예전 완료", done: true, date: "2026-12-10" }),
      makeMemo({ id: "done-new", title: "최근 완료", done: true, date: "2026-12-29" }),
    ];

    const { open, done } = extractTodos(memos);
    expect(open.map((m) => m.id)).toEqual([
      "open-early",
      "open-late",
      "open-nodate-high",
      "open-nodate-low",
    ]);
    expect(done.map((m) => m.id)).toEqual(["done-new", "done-old"]);
    expect(sortOpenTodos(open).map((m) => m.id)).toEqual(open.map((m) => m.id));
    expect(sortDoneTodos(done).map((m) => m.id)).toEqual(done.map((m) => m.id));
  });
});

describe("Display formatting", () => {
  test("formats short timestamps, schedule ranges, overdue status, and detail markdown", () => {
    const now = new Date("2026-12-30T12:00:00+09:00");
    expect(formatShortTimestamp("2026-12-30T11:59:30+09:00", now)).toBe("방금");
    expect(formatShortTimestamp("2026-12-30T11:45:00+09:00", now)).toBe("15분 전");
    expect(formatShortTimestamp("2026-12-30T09:00:00+09:00", now)).toBe("3시간 전");
    expect(formatShortTimestamp("2026-12-05T09:00:00+09:00", now)).toBe("12-05");
    expect(formatShortTimestamp("2025-11-01T09:00:00+09:00", now)).toBe("2025-11-01");

    expect(formatScheduleRange("2026-12-30", null)).toBe("2026-12-30");
    expect(formatScheduleRange("2026-12-30", "2026-12-30")).toBe("2026-12-30");
    expect(formatScheduleRange("2026-12-30", "2026-12-31")).toBe("2026-12-30 ~ 2026-12-31");

    expect(isOverdueTodo({ done: false, date: "2026-12-28", dateEnd: null }, "2026-12-30")).toBe(true);
    expect(isOverdueTodo({ done: false, date: "2026-12-28", dateEnd: "2026-12-31" }, "2026-12-30")).toBe(false);
    expect(isOverdueTodo({ done: true, date: "2026-12-28", dateEnd: null }, "2026-12-30")).toBe(false);

    expect(formatMemoDetailMarkdown("제목", "본문")).toBe("# 제목\n\n본문");
    expect(formatMemoDetailMarkdown("제목", "# 이미 H1\n본문")).toBe("# 이미 H1\n본문");
    expect(formatMemoDetailMarkdown("빈 메모", "")).toBe("# 빈 메모\n\n_내용이 비어 있습니다._");
  });
});
