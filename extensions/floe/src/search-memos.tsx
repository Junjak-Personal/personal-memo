import {
  Action,
  ActionPanel,
  Clipboard,
  Color,
  Icon,
  List,
  openExtensionPreferences,
  showHUD,
  showToast,
  Toast,
} from "@raycast/api";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getErrorMessage, PersonalMemoError } from "./lib/api-client";
import { createClient } from "./lib/client-factory";
import {
  flattenFolderOptions,
  formatMemoDetailMarkdown,
  formatScheduleRange,
  formatShortTimestamp,
  sortRecentMemos,
} from "./lib/format";
import type { FolderOption, Memo, MemoMeta, SearchHit } from "./lib/types";

const ALL_FOLDERS_VALUE = "__all__";
const SEARCH_DEBOUNCE_MS = 200;

type MemoListEntry = MemoMeta & { snippet?: string };

export default function SearchMemosCommand() {
  const [query, setQuery] = useState<string>("");
  const [debouncedQuery, setDebouncedQuery] = useState<string>("");
  const [folderFilter, setFolderFilter] = useState<string>(ALL_FOLDERS_VALUE);
  const [showDetail, setShowDetail] = useState<boolean>(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const [recentMemos, setRecentMemos] = useState<MemoMeta[]>([]);
  const [searchHits, setSearchHits] = useState<SearchHit[]>([]);
  const [folders, setFolders] = useState<FolderOption[]>([]);
  const [isLoadingTree, setIsLoadingTree] = useState<boolean>(true);
  const [isSearching, setIsSearching] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [detailCache, setDetailCache] = useState<Record<string, Memo>>({});
  const [loadingDetailId, setLoadingDetailId] = useState<string | null>(null);
  const detailCacheRef = useRef<Record<string, Memo>>({});

  // Debounce search text cleanly without relying on List's throttle prop
  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setDebouncedQuery("");
      return;
    }
    const timer = setTimeout(() => {
      setDebouncedQuery(trimmed);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query]);

  const showLoadError = useCallback(async (title: string, error: unknown) => {
    const message = getErrorMessage(error);
    setErrorMessage(message);
    const isAuthOrConfig =
      error instanceof PersonalMemoError && (error.code === "unauthorized" || error.code === "config");
    await showToast({
      style: Toast.Style.Failure,
      title,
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
  }, []);

  const loadTree = useCallback(async () => {
    setIsLoadingTree(true);
    setErrorMessage(null);
    try {
      const client = createClient();
      const tree = await client.getTree();
      setRecentMemos(sortRecentMemos(tree.memos));
      setFolders(flattenFolderOptions(tree.folders));
    } catch (error) {
      await showLoadError("메모 목록 불러오기 실패", error);
    } finally {
      setIsLoadingTree(false);
    }
  }, [showLoadError]);

  useEffect(() => {
    void loadTree();
  }, [loadTree]);

  // Execute server-side search when debounced query is non-empty
  useEffect(() => {
    if (!debouncedQuery) {
      setSearchHits([]);
      setIsSearching(false);
      return;
    }

    let cancelled = false;
    setIsSearching(true);
    setErrorMessage(null);

    void (async () => {
      try {
        const client = createClient();
        const hits = await client.searchMemos(debouncedQuery);
        if (!cancelled) {
          setSearchHits(hits);
        }
      } catch (error) {
        if (!cancelled) {
          await showLoadError("메모 검색 실패", error);
        }
      } finally {
        if (!cancelled) {
          setIsSearching(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [debouncedQuery, showLoadError]);

  const fetchMemoDetail = useCallback(async (id: string): Promise<Memo | null> => {
    const cached = detailCacheRef.current[id];
    if (cached) return cached;

    setLoadingDetailId(id);
    try {
      const client = createClient();
      const memo = await client.getMemo(id);
      detailCacheRef.current = { ...detailCacheRef.current, [id]: memo };
      setDetailCache(detailCacheRef.current);
      return memo;
    } catch (error) {
      await showToast({
        style: Toast.Style.Failure,
        title: "메모 본문을 불러오지 못했습니다",
        message: getErrorMessage(error),
      });
      return null;
    } finally {
      setLoadingDetailId((current) => (current === id ? null : current));
    }
  }, []);

  // Lazily fetch selected memo's full markdown when Detail preview is enabled
  useEffect(() => {
    if (!showDetail || !selectedId) return;
    if (detailCacheRef.current[selectedId]) return;
    void fetchMemoDetail(selectedId);
  }, [showDetail, selectedId, fetchMemoDetail]);

  const visibleItems = useMemo<MemoListEntry[]>(() => {
    const source: MemoListEntry[] = debouncedQuery ? searchHits : recentMemos;
    if (folderFilter === ALL_FOLDERS_VALUE) return source;
    return source.filter((item) => item.folder === folderFilter);
  }, [debouncedQuery, searchHits, recentMemos, folderFilter]);

  const handleCopyMarkdown = useCallback(
    async (memoMeta: MemoMeta) => {
      const fullMemo = await fetchMemoDetail(memoMeta.id);
      if (!fullMemo) return;
      await Clipboard.copy(fullMemo.content);
      await showHUD("마크다운 복사됨");
    },
    [fetchMemoDetail],
  );

  const handleRefresh = useCallback(async () => {
    detailCacheRef.current = {};
    setDetailCache({});
    await loadTree();
    if (debouncedQuery) {
      setIsSearching(true);
      try {
        const client = createClient();
        setSearchHits(await client.searchMemos(debouncedQuery));
      } catch (error) {
        await showLoadError("메모 검색 실패", error);
      } finally {
        setIsSearching(false);
      }
    }
  }, [debouncedQuery, loadTree, showLoadError]);

  const client = useMemo(() => {
    try {
      return createClient();
    } catch {
      return null;
    }
  }, []);

  const isLoading = isLoadingTree || isSearching;
  const sectionTitle = debouncedQuery
    ? `검색 결과 (${visibleItems.length})`
    : `최근 메모 (${visibleItems.length})`;

  return (
    <List
      isLoading={isLoading}
      filtering={false}
      isShowingDetail={showDetail}
      onSearchTextChange={setQuery}
      onSelectionChange={setSelectedId}
      searchBarPlaceholder="메모 검색 (제목·본문·#태그)..."
      searchBarAccessory={
        <List.Dropdown tooltip="폴더 필터" value={folderFilter} onChange={setFolderFilter}>
          <List.Dropdown.Item value={ALL_FOLDERS_VALUE} title="전체 폴더" />
          {folders.map((option) => (
            <List.Dropdown.Item key={option.path || "__root__"} value={option.path} title={option.label} />
          ))}
        </List.Dropdown>
      }
    >
      {errorMessage && visibleItems.length === 0 ? (
        <List.EmptyView
          title="메모를 불러올 수 없습니다"
          description={errorMessage}
          actions={
            <ActionPanel>
              <Action title="다시 시도" icon={Icon.ArrowClockwise} onAction={handleRefresh} />
              <Action title="확장 설정 열기" icon={Icon.Gear} onAction={openExtensionPreferences} />
            </ActionPanel>
          }
        />
      ) : visibleItems.length === 0 ? (
        <List.EmptyView
          title={debouncedQuery ? "검색 결과가 없습니다" : "표시할 메모가 없습니다"}
          description={
            debouncedQuery
              ? `"${debouncedQuery}"에 일치하는 제목·본문·태그를 찾지 못했습니다.`
              : "새 메모를 작성하거나 다른 폴더를 선택해 보세요."
          }
          actions={
            <ActionPanel>
              <Action title="새로고침" icon={Icon.ArrowClockwise} onAction={handleRefresh} />
              <Action title="확장 설정 열기" icon={Icon.Gear} onAction={openExtensionPreferences} />
            </ActionPanel>
          }
        />
      ) : (
        <List.Section title={sectionTitle}>
          {visibleItems.map((memo) => {
            const memoUrl = client ? client.getMemoUrl(memo.id) : "";
            const fullMemo = detailCache[memo.id];
            const isLoadingThisDetail = showDetail && loadingDetailId === memo.id && !fullMemo;
            const updatedLabel = formatShortTimestamp(memo.updated ?? memo.created);
            const scheduleLabel = formatScheduleRange(memo.date, memo.dateEnd);

            const accessories: List.Item.Accessory[] = [];
            if (!showDetail) {
              if (memo.folder) {
                accessories.push({ tag: { value: memo.folder, color: Color.SecondaryText } });
              }
              for (const tag of memo.tags.slice(0, 2)) {
                accessories.push({ tag: { value: `#${tag}`, color: Color.Green } });
              }
              if (memo.tags.length > 2) {
                accessories.push({ text: `+${memo.tags.length - 2}` });
              }
              if (updatedLabel) {
                accessories.push({ text: updatedLabel });
              }
            }

            const itemIcon =
              memo.done === true
                ? { source: Icon.CheckCircle, tintColor: Color.Green }
                : memo.done === false
                  ? { source: Icon.Circle, tintColor: Color.Blue }
                  : { source: Icon.Document, tintColor: Color.SecondaryText };

            const detailMarkdown = fullMemo
              ? formatMemoDetailMarkdown(fullMemo.title, fullMemo.content)
              : memo.snippet
                ? formatMemoDetailMarkdown(memo.title, memo.snippet)
                : formatMemoDetailMarkdown(memo.title, "불러오는 중...");

            return (
              <List.Item
                key={memo.id}
                id={memo.id}
                icon={itemIcon}
                title={memo.title || "(제목 없음)"}
                subtitle={!showDetail && memo.snippet ? memo.snippet : undefined}
                accessories={accessories}
                detail={
                  <List.Item.Detail
                    isLoading={isLoadingThisDetail}
                    markdown={detailMarkdown}
                    metadata={
                      <List.Item.Detail.Metadata>
                        <List.Item.Detail.Metadata.Label
                          title="폴더"
                          text={memo.folder || "최상위 (루트)"}
                          icon={Icon.Folder}
                        />
                        {memo.tags.length > 0 ? (
                          <List.Item.Detail.Metadata.TagList title="태그">
                            {memo.tags.map((tag) => (
                              <List.Item.Detail.Metadata.TagList.Item
                                key={tag}
                                text={`#${tag}`}
                                color={Color.Green}
                              />
                            ))}
                          </List.Item.Detail.Metadata.TagList>
                        ) : null}
                        {scheduleLabel ? (
                          <List.Item.Detail.Metadata.Label title="일정" text={scheduleLabel} icon={Icon.Calendar} />
                        ) : null}
                        {updatedLabel ? (
                          <List.Item.Detail.Metadata.Label title="수정" text={updatedLabel} />
                        ) : null}
                        {memo.done !== null ? (
                          <List.Item.Detail.Metadata.Label
                            title="할 일"
                            text={memo.done ? "완료" : "미완료"}
                            icon={
                              memo.done
                                ? { source: Icon.CheckCircle, tintColor: Color.Green }
                                : { source: Icon.Circle, tintColor: Color.Blue }
                            }
                          />
                        ) : null}
                      </List.Item.Detail.Metadata>
                    }
                  />
                }
                actions={
                  <ActionPanel>
                    <ActionPanel.Section>
                      {memoUrl ? <Action.OpenInBrowser title="브라우저에서 열기" url={memoUrl} /> : null}
                      <Action
                        title="마크다운 본문 복사"
                        icon={Icon.Clipboard}
                        shortcut={{ modifiers: ["cmd"], key: "c" }}
                        onAction={() => handleCopyMarkdown(memo)}
                      />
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
                        title={showDetail ? "미리보기 숨기기" : "마크다운 미리보기"}
                        icon={Icon.Sidebar}
                        shortcut={{ modifiers: ["cmd"], key: "p" }}
                        onAction={() => setShowDetail((prev) => !prev)}
                      />
                      <Action
                        title="새로고침"
                        icon={Icon.ArrowClockwise}
                        shortcut={{ modifiers: ["cmd"], key: "r" }}
                        onAction={handleRefresh}
                      />
                    </ActionPanel.Section>
                    <ActionPanel.Section>
                      <Action title="확장 설정 열기" icon={Icon.Gear} onAction={openExtensionPreferences} />
                    </ActionPanel.Section>
                  </ActionPanel>
                }
              />
            );
          })}
        </List.Section>
      )}
    </List>
  );
}
