import { buildMemoWebUrl, normalizeBaseUrl } from "./format";
import type { CreateMemoInput, Memo, MemoMeta, SearchHit, SessionStore, TreeResponse } from "./types";

const SESSION_COOKIE_NAME = "memo-session";
const STORAGE_KEY_PREFIX = "personal-memo:session:";
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export type PersonalMemoErrorCode =
  | "config"
  | "unauthorized"
  | "rate_limited"
  | "not_found"
  | "bad_request"
  | "csrf_blocked"
  | "network"
  | "server";

export class PersonalMemoError extends Error {
  readonly code: PersonalMemoErrorCode;
  readonly status?: number;

  constructor(code: PersonalMemoErrorCode, message: string, status?: number) {
    super(message);
    this.name = "PersonalMemoError";
    this.code = code;
    this.status = status;
  }
}

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

export interface PersonalMemoClientOptions {
  baseUrl: string;
  password: string;
  storage: SessionStore;
  fetchImpl?: FetchLike;
}

/**
 * Extract `memo-session=<value>` from Set-Cookie header(s) without retaining attributes or leaking values.
 */
export function extractSessionCookie(headers: Headers): string | null {
  const rawList: string[] = [];

  if (typeof headers.getSetCookie === "function") {
    rawList.push(...headers.getSetCookie());
  }

  if (rawList.length === 0) {
    const combined = headers.get("set-cookie");
    if (combined) {
      // Split multiple cookies while preserving commas inside `Expires=Wed, 21 Oct ...`
      rawList.push(...combined.split(/,(?=\s*[A-Za-z0-9!#$%&'*+.^_`|~-]+=)/));
    }
  }

  for (const entry of rawList) {
    const firstSegment = entry.split(";")[0]?.trim() ?? "";
    const eqIndex = firstSegment.indexOf("=");
    if (eqIndex <= 0) continue;
    const name = firstSegment.slice(0, eqIndex).trim();
    const value = firstSegment.slice(eqIndex + 1).trim();
    if (name === SESSION_COOKIE_NAME && value.length > 0) {
      return `${SESSION_COOKIE_NAME}=${value}`;
    }
  }

  return null;
}

interface ServerErrorPayload {
  message?: string;
  statusMessage?: string;
  data?: {
    message?: string;
    code?: string;
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readServerErrorMessage(response: Response): Promise<string | null> {
  try {
    const raw: unknown = await response.json();
    if (!isRecord(raw)) return null;
    const payload = raw as ServerErrorPayload;
    if (typeof payload.data?.message === "string" && payload.data.message.trim()) {
      return payload.data.message.trim();
    }
    if (typeof payload.message === "string" && payload.message.trim()) {
      return payload.message.trim();
    }
  } catch {
    // Response may be empty or plain text; fall through to status-based message.
  }
  return null;
}

function mapStatusToError(status: number, serverMessage: string | null): PersonalMemoError {
  if (status === 400) {
    return new PersonalMemoError("bad_request", serverMessage ?? "요청 형식이 올바르지 않습니다.", status);
  }
  if (status === 401) {
    return new PersonalMemoError(
      "unauthorized",
      serverMessage ?? "인증에 실패했습니다. Floe 설정에서 비밀번호를 확인하세요.",
      status,
    );
  }
  if (status === 403) {
    return new PersonalMemoError("csrf_blocked", serverMessage ?? "요청 출처가 거부되었습니다.", status);
  }
  if (status === 404) {
    return new PersonalMemoError("not_found", serverMessage ?? "대상 메모 또는 폴더를 찾을 수 없습니다.", status);
  }
  if (status === 429) {
    return new PersonalMemoError(
      "rate_limited",
      serverMessage ?? "요청이 너무 많습니다. 잠시 후 다시 시도하세요.",
      status,
    );
  }
  return new PersonalMemoError("server", serverMessage ?? `서버 오류가 발생했습니다 (HTTP ${status}).`, status);
}

export class PersonalMemoClient {
  readonly baseUrl: string;
  readonly origin: string;
  private readonly password: string;
  private readonly storage: SessionStore;
  private readonly fetchImpl: FetchLike;
  private readonly storageKey: string;
  private memoryCookie: string | null = null;
  private inflightLogin: Promise<string> | null = null;

  constructor(options: PersonalMemoClientOptions) {
    let normalized: { baseUrl: string; origin: string };
    try {
      normalized = normalizeBaseUrl(options.baseUrl);
    } catch (error) {
      throw new PersonalMemoError("config", error instanceof Error ? error.message : "서버 주소 설정을 확인하세요.");
    }
    this.baseUrl = normalized.baseUrl;
    this.origin = normalized.origin;
    this.password = options.password;
    this.storage = options.storage;
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
    this.storageKey = `${STORAGE_KEY_PREFIX}${this.origin}`;
  }

  getMemoUrl(id: string): string {
    return buildMemoWebUrl(this.baseUrl, id);
  }

  async clearSession(): Promise<void> {
    this.memoryCookie = null;
    try {
      await this.storage.removeItem(this.storageKey);
    } catch {
      // Locked storage should not break sign-out / refresh flow.
    }
  }

  async getTree(): Promise<TreeResponse> {
    return this.requestJson<TreeResponse>("GET", "/api/tree");
  }

  async searchMemos(query: string): Promise<SearchHit[]> {
    const trimmed = query.trim();
    if (!trimmed) return [];
    return this.requestJson<SearchHit[]>("GET", `/api/search?q=${encodeURIComponent(trimmed)}`);
  }

  async getMemo(id: string): Promise<Memo> {
    return this.requestJson<Memo>("GET", `/api/memos/${encodeURIComponent(id)}`);
  }

  async createMemo(input: CreateMemoInput): Promise<Memo> {
    return this.requestJson<Memo>("POST", "/api/memos", input);
  }

  async setMemoDone(id: string, done: boolean | null): Promise<MemoMeta> {
    return this.requestJson<MemoMeta>("PATCH", `/api/memos/${encodeURIComponent(id)}/done`, { done });
  }

  private async loadCachedCookie(): Promise<string | null> {
    if (this.memoryCookie) return this.memoryCookie;
    try {
      const stored = await this.storage.getItem(this.storageKey);
      if (stored && stored.startsWith(`${SESSION_COOKIE_NAME}=`)) {
        this.memoryCookie = stored;
        return stored;
      }
    } catch {
      // Ignore storage read errors and fall back to fresh login.
    }
    return null;
  }

  private async persistCookie(cookie: string): Promise<void> {
    this.memoryCookie = cookie;
    try {
      await this.storage.setItem(this.storageKey, cookie);
    } catch {
      // Keep cookie in memory even if encrypted storage is temporarily unavailable.
    }
  }

  private async invalidateStaleCookie(staleCookie: string): Promise<void> {
    if (this.memoryCookie === staleCookie) {
      this.memoryCookie = null;
    }
    try {
      const stored = await this.storage.getItem(this.storageKey);
      if (stored === staleCookie) {
        await this.storage.removeItem(this.storageKey);
      }
    } catch {
      // Ignore storage errors during invalidation.
    }
  }

  private async login(): Promise<string> {
    if (this.inflightLogin) {
      return this.inflightLogin;
    }

    const work = this.performLogin().finally(() => {
      if (this.inflightLogin === work) {
        this.inflightLogin = null;
      }
    });
    this.inflightLogin = work;
    return work;
  }

  private async performLogin(): Promise<string> {
    if (!this.password) {
      throw new PersonalMemoError("config", "비밀번호가 설정되지 않았습니다. Floe 설정에서 비밀번호를 입력하세요.");
    }

    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}/api/auth/login`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          Origin: this.origin,
        },
        body: JSON.stringify({ password: this.password }),
      });
    } catch {
      throw new PersonalMemoError("network", "서버에 연결할 수 없습니다. 네트워크와 서버 주소를 확인하세요.");
    }

    if (!response.ok) {
      const serverMessage = await readServerErrorMessage(response);
      if (response.status === 401) {
        throw new PersonalMemoError(
          "unauthorized",
          serverMessage ?? "비밀번호가 맞지 않습니다. Floe 설정에서 비밀번호를 확인하세요.",
          401,
        );
      }
      if (response.status === 429) {
        throw new PersonalMemoError(
          "rate_limited",
          serverMessage ?? "로그인 시도가 너무 많습니다. 잠시 후 다시 시도하세요.",
          429,
        );
      }
      throw mapStatusToError(response.status, serverMessage);
    }

    const cookie = extractSessionCookie(response.headers);
    if (!cookie) {
      throw new PersonalMemoError("server", "로그인 응답에서 세션 쿠키를 찾지 못했습니다.", response.status);
    }

    await this.persistCookie(cookie);
    return cookie;
  }

  private async ensureCookie(): Promise<string> {
    const cached = await this.loadCachedCookie();
    if (cached) return cached;
    return this.login();
  }

  private async sendWithCookie(method: string, path: string, cookie: string, body?: object): Promise<Response> {
    const headers: Record<string, string> = {
      Accept: "application/json",
      Cookie: cookie,
    };

    if (MUTATING_METHODS.has(method)) {
      headers.Origin = this.origin;
    }

    const init: RequestInit = {
      method,
      headers,
    };

    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }

    try {
      return await this.fetchImpl(`${this.baseUrl}${path}`, init);
    } catch {
      throw new PersonalMemoError("network", "서버에 연결할 수 없습니다. 네트워크와 서버 주소를 확인하세요.");
    }
  }

  private async requestJson<T>(method: string, path: string, body?: object): Promise<T> {
    const cookie = await this.ensureCookie();
    let response = await this.sendWithCookie(method, path, cookie, body);

    if (response.status === 401) {
      await this.invalidateStaleCookie(cookie);
      const freshCookie = await this.login();
      response = await this.sendWithCookie(method, path, freshCookie, body);
    }

    if (!response.ok) {
      const serverMessage = await readServerErrorMessage(response);
      throw mapStatusToError(response.status, serverMessage);
    }

    try {
      return (await response.json()) as T;
    } catch {
      throw new PersonalMemoError("server", "서버 응답을 해석하지 못했습니다.", response.status);
    }
  }
}

export function getErrorMessage(error: unknown): string {
  if (error instanceof PersonalMemoError) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return "알 수 없는 오류가 발생했습니다.";
}
