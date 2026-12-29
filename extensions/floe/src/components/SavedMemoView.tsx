import { Action, ActionPanel, Clipboard, Color, Detail, Icon, showHUD } from "@raycast/api";
import { formatMemoDetailMarkdown } from "../lib/format";
import type { Memo } from "../lib/types";

interface SavedMemoViewProps {
  memo: Memo;
  memoUrl: string;
  onCreateAnother: () => void;
}

export function SavedMemoView({ memo, memoUrl, onCreateAnother }: SavedMemoViewProps) {
  const markdown = formatMemoDetailMarkdown(memo.title, memo.content);
  const folderLabel = memo.folder || "최상위 (루트)";
  const kindLabel = memo.done === false ? "미완료 할 일" : memo.done === true ? "완료된 할 일" : "일반 메모";

  async function handleCopyMarkdown() {
    await Clipboard.copy(memo.content);
    await showHUD("마크다운 복사됨");
  }

  return (
    <Detail
      navigationTitle="메모 저장됨"
      markdown={markdown}
      metadata={
        <Detail.Metadata>
          <Detail.Metadata.Label title="제목" text={memo.title || "(제목 없음)"} />
          <Detail.Metadata.Label title="폴더" text={folderLabel} icon={Icon.Folder} />
          <Detail.Metadata.Label
            title="유형"
            text={kindLabel}
            icon={memo.done !== null ? { source: Icon.CheckCircle, tintColor: Color.Green } : Icon.Document}
          />
          {memo.tags.length > 0 ? (
            <Detail.Metadata.TagList title="태그">
              {memo.tags.map((tag) => (
                <Detail.Metadata.TagList.Item key={tag} text={`#${tag}`} color={Color.Green} />
              ))}
            </Detail.Metadata.TagList>
          ) : null}
          <Detail.Metadata.Separator />
          <Detail.Metadata.Link title="웹 링크" target={memoUrl} text="Personal Memo에서 열기" />
        </Detail.Metadata>
      }
      actions={
        <ActionPanel>
          <ActionPanel.Section>
            <Action.OpenInBrowser title="브라우저에서 열기" url={memoUrl} />
            <Action.CopyToClipboard
              title="링크 복사"
              content={memoUrl}
              shortcut={{ modifiers: ["cmd", "shift"], key: "c" }}
            />
            <Action
              title="마크다운 본문 복사"
              icon={Icon.Clipboard}
              shortcut={{ modifiers: ["cmd"], key: "c" }}
              onAction={handleCopyMarkdown}
            />
          </ActionPanel.Section>
          <ActionPanel.Section>
            <Action
              title="새 메모 작성"
              icon={Icon.Plus}
              shortcut={{ modifiers: ["cmd"], key: "n" }}
              onAction={onCreateAnother}
            />
          </ActionPanel.Section>
        </ActionPanel>
      }
    />
  );
}
