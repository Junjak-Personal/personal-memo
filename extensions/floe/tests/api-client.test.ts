import { describe, expect, test } from "bun:test";
import {
  extractSessionCookie,
  type FetchLike,
  getErrorMessage,
  PersonalMemoClient,
  PersonalMemoError,
} from "../src/lib/api-client";
import type { Memo, MemoMeta, SearchHit, SessionStore, TreeResponse } from "../src/lib/types";

function createMemoryStore(initial: Record<string, string> = {}): SessionStore & { data: Map<string, string> } {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    data,
    async getItem(key: string) {
      return data.get(key);
    },
    async setItem(key: string, value: string) {
      data.set(key, value);
    },
    async removeItem(key: string) {
      data.delete(key);
    },
  };
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string | string[]> = {}): Response {
  const h = new Headers({ "Content-Type": "application/json" });
  for (const [key, value] of Object.entries(headers)) {
    if (Array.isArray(value)) {
      for (const item of value) h.append(key, item);
    } else {
      h.set(key, value);
    }
  }
  return new Response(JSON.stringify(body), { status, headers: h });
}

interface RecordedCall {
  url: string;
  method: string;
  headers: Headers;
  body?: string;
}

describe("extractSessionCookie", () => {
  test("extracts memo-session from multiple Set-Cookie headers", () => {
    const headers = new Headers();
    headers.append("set-cookie", "other=abc; Path=/; HttpOnly");
    headers.append(
      "set-cookie",
      "memo-session=sealed_token_123; Max-Age=2592000; Path=/; HttpOnly; Secure; SameSite=Lax",
    );
    expect(extractSessionCookie(headers)).toBe("memo-session=sealed_token_123");
  });

  test("handles combined Set-Cookie header containing Expires with comma", () => {
    const fakeHeaders = {
      get: (name: string) =>
        name.toLowerCase() === "set-cookie"
          ? "theme=dark; Expires=Wed, 21 Oct 2026 07:28:00 GMT; Path=/, memo-session=tok_xyz; Expires=Thu, 22 Oct 2026 07:28:00 GMT; Path=/; HttpOnly"
          : null,
    } as unknown as Headers;
    expect(extractSessionCookie(fakeHeaders)).toBe("memo-session=tok_xyz");
  });

  test("returns null when memo-session cookie is missing or empty", () => {
    const headers = new Headers({ "set-cookie": "memo-session=; Path=/; Max-Age=0" });
    expect(extractSessionCookie(headers)).toBeNull();
  });
});

describe("PersonalMemoClient auth, CSRF, caching, and 401 retry", () => {
  test("logs in with Origin header, caches session cookie, and reuses it on later calls", async () => {
    const storage = createMemoryStore();
    const calls: RecordedCall[] = [];
    const treePayload: TreeResponse = { folders: [], memos: [], orders: {} };

    const fetchImpl: FetchLike = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const headers = new Headers(init?.headers);
      calls.push({ url, method, headers, body: typeof init?.body === "string" ? init.body : undefined });

      if (url.endsWith("/api/auth/login")) {
        return jsonResponse(
          { ok: true },
          200,
          { "set-cookie": "memo-session=fresh_cookie_1; Path=/; HttpOnly; Secure; SameSite=Lax" },
        );
      }
      if (url.endsWith("/api/tree")) {
        return jsonResponse(treePayload);
      }
      return jsonResponse({ message: "not found" }, 404);
    };

    const client = new PersonalMemoClient({
      baseUrl: "https://memo.jun-devlog.win/",
      password: "super-secret-password",
      storage,
      fetchImpl,
    });

    const first = await client.getTree();
    const second = await client.getTree();

    expect(first).toEqual(treePayload);
    expect(second).toEqual(treePayload);
    expect(calls).toHaveLength(3); // 1 login + 2 tree calls

    // Login call checks
    expect(calls[0]?.url).toBe("https://memo.jun-devlog.win/api/auth/login");
    expect(calls[0]?.method).toBe("POST");
    expect(calls[0]?.headers.get("origin")).toBe("https://memo.jun-devlog.win");
    expect(calls[0]?.body).toBe(JSON.stringify({ password: "super-secret-password" }));

    // Tree calls include cached cookie and omit Origin on GET
    expect(calls[1]?.headers.get("cookie")).toBe("memo-session=fresh_cookie_1");
    expect(calls[1]?.headers.get("origin")).toBeNull();
    expect(calls[2]?.headers.get("cookie")).toBe("memo-session=fresh_cookie_1");

    // Cookie persisted under origin-scoped storage key
    expect(storage.data.get("personal-memo:session:https://memo.jun-devlog.win")).toBe(
      "memo-session=fresh_cookie_1",
    );
  });

  test("re-authenticates transparently once on 401 and retries mutating request with Origin header", async () => {
    const storage = createMemoryStore({
      "personal-memo:session:https://memo.jun-devlog.win": "memo-session=expired_cookie",
    });
    const calls: RecordedCall[] = [];
    const createdMemo: Memo = {
      id: "01JMEMO123",
      path: "업무/새 메모.md",
      folder: "업무",
      title: "새 메모",
      created: "2026-12-30T00:00:00+09:00",
      updated: "2026-12-30T00:00:00+09:00",
      date: null,
      dateEnd: null,
      tags: ["업무"],
      done: null,
      priority: "medium",
      public: false,
      unreadable: false,
      content: "본문",
      version: "v1",
    };

    const fetchImpl: FetchLike = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const headers = new Headers(init?.headers);
      calls.push({ url, method, headers, body: typeof init?.body === "string" ? init.body : undefined });

      if (url.endsWith("/api/auth/login")) {
        return jsonResponse({ ok: true }, 200, { "set-cookie": "memo-session=renewed_cookie; Path=/; HttpOnly" });
      }
      if (url.endsWith("/api/memos")) {
        if (headers.get("cookie") === "memo-session=expired_cookie") {
          return jsonResponse({ message: "Unauthorized" }, 401);
        }
        return jsonResponse(createdMemo, 201);
      }
      return jsonResponse({}, 404);
    };

    const client = new PersonalMemoClient({
      baseUrl: "https://memo.jun-devlog.win",
      password: "pw",
      storage,
      fetchImpl,
    });

    const result = await client.createMemo({
      title: "새 메모",
      content: "본문",
      folder: "업무",
      date: null,
      dateEnd: null,
      tags: ["업무"],
    });

    expect(result).toEqual(createdMemo);
    expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      "POST /api/memos",
      "POST /api/auth/login",
      "POST /api/memos",
    ]);
    // Both mutating POST /api/memos calls include exact Origin header
    expect(calls[0]?.headers.get("origin")).toBe("https://memo.jun-devlog.win");
    expect(calls[2]?.headers.get("origin")).toBe("https://memo.jun-devlog.win");
    expect(calls[2]?.headers.get("cookie")).toBe("memo-session=renewed_cookie");
    expect(storage.data.get("personal-memo:session:https://memo.jun-devlog.win")).toBe(
      "memo-session=renewed_cookie",
    );
  });

  test("deduplicates concurrent login requests so rate limits are not triggered", async () => {
    const storage = createMemoryStore();
    let loginCount = 0;

    const fetchImpl: FetchLike = async (input) => {
      const url = String(input);
      if (url.endsWith("/api/auth/login")) {
        loginCount += 1;
        await new Promise((resolve) => setTimeout(resolve, 15));
        return jsonResponse({ ok: true }, 200, { "set-cookie": "memo-session=single_flight; Path=/" });
      }
      if (url.includes("/api/search")) {
        return jsonResponse([] satisfies SearchHit[]);
      }
      return jsonResponse({ folders: [], memos: [], orders: {} } satisfies TreeResponse);
    };

    const client = new PersonalMemoClient({
      baseUrl: "https://memo.jun-devlog.win",
      password: "pw",
      storage,
      fetchImpl,
    });

    await Promise.all([client.getTree(), client.searchMemos("회의"), client.getTree()]);
    expect(loginCount).toBe(1);
  });

  test("does not retry infinitely on wrong password and never leaks password in errors", async () => {
    const storage = createMemoryStore();
    let loginAttempts = 0;
    const secretPassword = "my-ultra-secret-password-999";

    const fetchImpl: FetchLike = async (input) => {
      const url = String(input);
      if (url.endsWith("/api/auth/login")) {
        loginAttempts += 1;
        return jsonResponse({ data: { message: "비밀번호가 맞지 않습니다" } }, 401);
      }
      return jsonResponse({}, 401);
    };

    const client = new PersonalMemoClient({
      baseUrl: "https://memo.jun-devlog.win",
      password: secretPassword,
      storage,
      fetchImpl,
    });

    let caught: unknown;
    try {
      await client.getTree();
    } catch (error) {
      caught = error;
    }

    expect(loginAttempts).toBe(1);
    expect(caught).toBeInstanceOf(PersonalMemoError);
    expect((caught as PersonalMemoError).code).toBe("unauthorized");
    expect((caught as PersonalMemoError).message).toBe("비밀번호가 맞지 않습니다");
    expect((caught as PersonalMemoError).message).not.toContain(secretPassword);
  });

  test("handles 429 login rate limit and network errors cleanly", async () => {
    const storage = createMemoryStore();
    const rateLimitedClient = new PersonalMemoClient({
      baseUrl: "https://memo.jun-devlog.win",
      password: "pw",
      storage,
      fetchImpl: async () => jsonResponse({ message: "너무 많은 시도" }, 429),
    });

    await expect(rateLimitedClient.getTree()).rejects.toMatchObject({
      code: "rate_limited",
      status: 429,
    });

    const offlineClient = new PersonalMemoClient({
      baseUrl: "https://memo.jun-devlog.win",
      password: "pw",
      storage,
      fetchImpl: async () => {
        throw new TypeError("fetch failed");
      },
    });

    await expect(offlineClient.getTree()).rejects.toMatchObject({
      code: "network",
    });
  });

  test("encodes path-based memo IDs for getMemo, setMemoDone, and getMemoUrl", async () => {
    const storage = createMemoryStore({
      "personal-memo:session:https://memo.jun-devlog.win": "memo-session=valid",
    });
    const urls: string[] = [];
    const origins: (string | null)[] = [];

    const updatedMeta: MemoMeta = {
      id: "p:할 일/장보기.md",
      path: "할 일/장보기.md",
      folder: "할 일",
      title: "장보기",
      created: "2026-12-30T00:00:00+09:00",
      updated: "2026-12-30T00:00:00+09:00",
      date: "2026-12-30",
      dateEnd: null,
      tags: [],
      done: true,
      priority: "high",
      public: false,
      unreadable: false,
    };

    const fetchImpl: FetchLike = async (input, init) => {
      urls.push(String(input));
      origins.push(new Headers(init?.headers).get("origin"));
      return jsonResponse({ ...updatedMeta, content: "우유", version: "abc" });
    };

    const client = new PersonalMemoClient({
      baseUrl: "https://memo.jun-devlog.win",
      password: "pw",
      storage,
      fetchImpl,
    });

    const pathId = "p:할 일/장보기.md";
    await client.getMemo(pathId);
    await client.setMemoDone(pathId, true);

    const encoded = encodeURIComponent(pathId);
    expect(urls[0]).toBe(`https://memo.jun-devlog.win/api/memos/${encoded}`);
    expect(urls[1]).toBe(`https://memo.jun-devlog.win/api/memos/${encoded}/done`);
    expect(origins[0]).toBeNull();
    expect(origins[1]).toBe("https://memo.jun-devlog.win");
    expect(client.getMemoUrl(pathId)).toBe(`https://memo.jun-devlog.win/m/${encoded}`);
  });

  test("rejects invalid base URL in constructor and formats unknown errors", () => {
    const storage = createMemoryStore();
    expect(
      () =>
        new PersonalMemoClient({
          baseUrl: "ftp://memo.jun-devlog.win",
          password: "pw",
          storage,
        }),
    ).toThrow(PersonalMemoError);
    expect(getErrorMessage(new Error("boom"))).toBe("boom");
    expect(getErrorMessage(null)).toBe("알 수 없는 오류가 발생했습니다.");
  });
});
