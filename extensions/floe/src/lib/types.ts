/**
 * Domain models matching Personal Memo's HTTP API (`shared/types/memo.ts`).
 */

export type TodoPriority = "high" | "medium" | "low";

export interface MemoMeta {
  id: string;
  path: string;
  folder: string;
  title: string;
  created: string | null;
  updated: string | null;
  date: string | null;
  dateEnd: string | null;
  tags: string[];
  done: boolean | null;
  priority: TodoPriority;
  public: boolean;
  unreadable: boolean;
}

export interface Memo extends MemoMeta {
  content: string;
  version: string;
}

export interface SearchHit extends MemoMeta {
  snippet: string;
}

export interface FolderNode {
  path: string;
  name: string;
  children: FolderNode[];
}

export interface FolderOrder {
  folders: string[];
  memos: string[];
}

export interface TreeResponse {
  folders: FolderNode[];
  memos: MemoMeta[];
  orders: Record<string, FolderOrder>;
}

export interface CreateMemoInput {
  title: string;
  content: string;
  folder: string;
  date: string | null;
  dateEnd: string | null;
  tags?: string[];
  done?: boolean;
  priority?: TodoPriority;
}

export interface ExtensionPreferences {
  baseUrl: string;
  password: string;
  defaultFolder?: string;
}

export interface SessionStore {
  getItem(key: string): Promise<string | undefined>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

export interface FolderOption {
  path: string;
  label: string;
  depth: number;
}
