# Personal Memo — Floe Extension

[Floe](https://www.getthaw.app/floe) (macOS Raycast-compatible launcher)에서 [Personal Memo](https://memo.jun-devlog.win)의 메모 작성·검색·할 일 관리를 바로 실행하는 확장입니다.

## 기능

1. **새 메모 작성 (`quick-memo`)**
   - 인라인 `text` 인자를 넘기면 기본 폴더(또는 루트)에 즉시 저장하고 브라우저 열기·링크 복사 액션을 제공합니다.
   - 인자를 비워두면 **제목 · 폴더(서버에서 실시간 조회) · 태그 · 마크다운 본문 · 할 일 여부**를 입력하는 폼이 열립니다.
2. **메모 검색 (`search-memos`)**
   - 빈 검색어에서는 최근 수정된 메모를, 검색어 입력 시 제목·본문·`#태그` 전체 검색(`/api/search`)을 실시간으로 수행합니다.
   - 폴더 필터 드롭다운, 토글 가능한 마크다운 미리보기(`⌘P`), 브라우저 열기(`Enter`), 마크다운 본문 복사(`⌘C`), 링크 복사(`⌘⇧C`), 새로고침(`⌘R`)을 지원합니다.
3. **할 일 (`todos`)**
   - 미완료/전체/완료됨 필터와 우선순위·일정(지연 강조)·태그 배지를 표시합니다.
   - `Enter`로 즉시 완료/미완료 전환(`PATCH /api/memos/:id/done`), `⌘O`로 원본 메모 열기를 지원합니다.

## 로컬 빌드 및 Floe 설치

```bash
cd extensions/floe
bun install --ignore-scripts
bun run typecheck
bun test
bun run build
bun run install:floe
```

> `bun run install:floe`는 확장 파일을 `~/Library/Application Support/Floe/Extensions/personal-memo`에 설치합니다. 로컬 개발 중 바로 반영하려면 `bun run install:floe -- --symlink`를 사용할 수 있습니다.

## Floe 설정 방법

1. Floe 패널을 열고 `⌘,` 또는 검색창에서 **Floe Settings**를 엽니다.
2. **Extensions** → **Personal Memo**를 선택합니다.
3. **서버 주소 (Base URL)**가 `https://memo.jun-devlog.win`인지 확인하고, **비밀번호**에 Personal Memo 로그인 비밀번호를 입력합니다.
   - 비밀번호는 macOS 키체인에 저장되며, 로그인 시 발급되는 `memo-session` 쿠키는 Floe의 암호화된 `LocalStorage`에만 캐시됩니다.
   - 세션이 만료(`401`)되면 자동으로 재인증 후 요청을 재시도합니다.
4. (선택) **기본 폴더**에 빠른 메모 기본 저장 경로(예: `업무`)를 지정할 수 있습니다.

> **참고 (Quicklink vs 확장)**: 브라우저에서 바로 새 메모를 여는 Floe Quicklink(`https://memo.jun-devlog.win/new?text={text}`) 대신, 이 확장의 **새 메모 작성** 커맨드를 사용하면 브라우저를 열지 않고도 API로 즉시 메모를 저장할 수 있습니다.
