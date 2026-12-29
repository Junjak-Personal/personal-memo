import {
  Action,
  ActionPanel,
  Clipboard,
  Detail,
  Form,
  Icon,
  type LaunchProps,
  open,
  openExtensionPreferences,
  showHUD,
  showToast,
  Toast,
} from "@raycast/api";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SavedMemoView } from "./components/SavedMemoView";
import { getErrorMessage, PersonalMemoError } from "./lib/api-client";
import { createClient, readPreferences } from "./lib/client-factory";
import { buildCreateMemoPayload, flattenFolderOptions, TODO_FOLDER } from "./lib/format";
import type { FolderOption, Memo } from "./lib/types";

interface QuickMemoArguments {
  text?: string;
}

type ScreenState =
  | { kind: "saving-inline"; text: string }
  | { kind: "saved"; memo: Memo; url: string }
  | { kind: "form" };

export default function QuickMemoCommand(props: LaunchProps<{ arguments: QuickMemoArguments }>) {
  const initialInlineText = useMemo(
    () => (props.arguments?.text ?? props.fallbackText ?? "").trim(),
    [props.arguments?.text, props.fallbackText],
  );
  const defaultFolder = useMemo(
    () => (readPreferences().defaultFolder ?? "").trim().replace(/^\/+|\/+$/g, ""),
    [],
  );

  const [screen, setScreen] = useState<ScreenState>(() =>
    initialInlineText ? { kind: "saving-inline", text: initialInlineText } : { kind: "form" },
  );
  const [folders, setFolders] = useState<FolderOption[]>(() => flattenFolderOptions([], defaultFolder));
  const [isLoadingFolders, setIsLoadingFolders] = useState<boolean>(false);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);

  const [title, setTitle] = useState<string>("");
  const [content, setContent] = useState<string>(initialInlineText);
  const [folder, setFolder] = useState<string>(defaultFolder);
  const [tagsInput, setTagsInput] = useState<string>("");
  const [isTodo, setIsTodo] = useState<boolean>(false);
  const [contentError, setContentError] = useState<string | undefined>(undefined);

  const inlineStartedRef = useRef<boolean>(false);

  const showSaveError = useCallback(async (error: unknown) => {
    const isAuthOrConfig =
      error instanceof PersonalMemoError && (error.code === "unauthorized" || error.code === "config");
    await showToast({
      style: Toast.Style.Failure,
      title: "메모 저장 실패",
      message: getErrorMessage(error),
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

  const showSavedFeedback = useCallback(async (memo: Memo, url: string, notifyHud: boolean) => {
    await showToast({
      style: Toast.Style.Success,
      title: "메모 저장됨",
      message: memo.title,
      primaryAction: {
        title: "브라우저에서 열기",
        onAction: () => {
          void open(url);
        },
      },
      secondaryAction: {
        title: "링크 복사",
        onAction: () => {
          void Clipboard.copy(url);
          void showHUD("링크 복사됨");
        },
      },
    });
    if (notifyHud) {
      await showHUD("메모 저장됨");
    }
  }, []);

  const loadFolders = useCallback(async () => {
    setIsLoadingFolders(true);
    try {
      const client = createClient();
      const tree = await client.getTree();
      setFolders(flattenFolderOptions(tree.folders, defaultFolder));
    } catch (error) {
      await showToast({
        style: Toast.Style.Failure,
        title: "폴더 목록을 불러오지 못했습니다",
        message: getErrorMessage(error),
      });
    } finally {
      setIsLoadingFolders(false);
    }
  }, [defaultFolder]);

  // Handle inline `text` argument immediately when supplied
  useEffect(() => {
    if (!initialInlineText || inlineStartedRef.current) return;
    inlineStartedRef.current = true;

    void (async () => {
      try {
        const client = createClient();
        const payload = buildCreateMemoPayload({
          content: initialInlineText,
          folder: defaultFolder,
        });
        const created = await client.createMemo(payload);
        const url = client.getMemoUrl(created.id);
        await showSavedFeedback(created, url, true);
        setScreen({ kind: "saved", memo: created, url });
      } catch (error) {
        await showSaveError(error);
        // Preserve the user's text in the Form so nothing is lost on failure
        setContent(initialInlineText);
        setScreen({ kind: "form" });
      }
    })();
  }, [defaultFolder, initialInlineText, showSavedFeedback, showSaveError]);

  // Fetch folder list whenever the Form is displayed
  useEffect(() => {
    if (screen.kind !== "form") return;
    void loadFolders();
  }, [screen.kind, loadFolders]);

  async function handleSubmit() {
    if (!title.trim() && !content.trim()) {
      setContentError("제목 또는 본문을 입력하세요");
      return;
    }

    setContentError(undefined);
    setIsSubmitting(true);
    const toast = await showToast({ style: Toast.Style.Animated, title: "메모 저장 중..." });

    try {
      const client = createClient();
      const payload = buildCreateMemoPayload({
        title,
        content,
        folder,
        tagsInput,
        isTodo,
      });
      const created = await client.createMemo(payload);
      const url = client.getMemoUrl(created.id);
      await toast.hide();
      await showSavedFeedback(created, url, false);
      setScreen({ kind: "saved", memo: created, url });
    } catch (error) {
      await toast.hide();
      await showSaveError(error);
    } finally {
      setIsSubmitting(false);
    }
  }

  function handleCreateAnother() {
    setTitle("");
    setContent("");
    setTagsInput("");
    setIsTodo(false);
    setFolder(defaultFolder);
    setContentError(undefined);
    setScreen({ kind: "form" });
  }

  const displayedFolders = useMemo(() => {
    if (!isTodo || folders.some((option) => option.path === TODO_FOLDER)) {
      return folders;
    }
    return [...folders, { path: TODO_FOLDER, label: TODO_FOLDER, depth: 0 }];
  }, [folders, isTodo]);

  if (screen.kind === "saving-inline") {
    return (
      <Detail
        isLoading
        navigationTitle="새 메모 저장 중..."
        markdown={`### 빠른 메모 저장 중...\n\n${screen.text}`}
      />
    );
  }

  if (screen.kind === "saved") {
    return <SavedMemoView memo={screen.memo} memoUrl={screen.url} onCreateAnother={handleCreateAnother} />;
  }

  return (
    <Form
      isLoading={isLoadingFolders || isSubmitting}
      navigationTitle="새 메모 작성"
      actions={
        <ActionPanel>
          <Action.SubmitForm title="메모 저장" icon={Icon.Check} onSubmit={handleSubmit} />
          <Action
            title="폴더 목록 새로고침"
            icon={Icon.ArrowClockwise}
            shortcut={{ modifiers: ["cmd"], key: "r" }}
            onAction={loadFolders}
          />
          <Action title="확장 설정 열기" icon={Icon.Gear} onAction={openExtensionPreferences} />
        </ActionPanel>
      }
    >
      <Form.TextField
        id="title"
        title="제목"
        placeholder="비워두면 본문 첫 줄로 자동 생성됩니다"
        info="선택 입력 — 최대 200자"
        value={title}
        onChange={(value) => {
          setTitle(value);
          if (contentError) setContentError(undefined);
        }}
      />
      <Form.Dropdown id="folder" title="폴더" value={isTodo ? TODO_FOLDER : folder} onChange={setFolder}>
        {displayedFolders.map((option) => (
          <Form.Dropdown.Item key={option.path || "__root__"} value={option.path} title={option.label} />
        ))}
      </Form.Dropdown>
      <Form.TextField
        id="tags"
        title="태그"
        placeholder="예: 업무, 아이디어 (# 없이 쉼표나 공백으로 구분)"
        value={tagsInput}
        onChange={setTagsInput}
      />
      <Form.TextArea
        id="content"
        title="본문"
        placeholder="마크다운으로 메모를 작성하세요..."
        value={content}
        error={contentError}
        onChange={(value) => {
          setContent(value);
          if (contentError) setContentError(undefined);
        }}
      />
      <Form.Checkbox
        id="isTodo"
        title="할 일"
        label={`「${TODO_FOLDER}」 폴더에 미완료 할 일로 저장`}
        value={isTodo}
        onChange={setIsTodo}
      />
    </Form>
  );
}
