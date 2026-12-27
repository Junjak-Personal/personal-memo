#!/usr/bin/env bash
#
# 오프사이트 백업 — N100 의 메모 백업(.md 타르볼 + assets/·첨부 포함 전체 미러)을 이 맥으로 당긴다.
# launchd 로 매일 실행된다 (ops/win.jun-devlog.memo.offsite-pull.plist).
#
# ⚠ 이 스크립트는 박스가 아니라 **맥에서** 돈다. 박스 쪽은 memo-backup.sh 다.
#
# - PULL 방향: 맥의 자격증명이 박스에 없으므로 박스가 침해돼도 로컬 사본이 남는다.
# - 접속 우선순위: LAN(`junserver`, 5초 타임아웃)을 먼저 시도하고, 집 밖이면 `junserver-ext` 로 폴백한다.
# - 타르볼(60일 보관, 삭제 미동기화) + 전체 `memos/` 증분 rsync 미러(80MB+ assets/ 이미지 및 .attachments 포함).
# - 실패 시 macOS 알림과 선택적 Discord 웹훅(`ALERT_WEBHOOK_URL`)으로 알린다.
set -euo pipefail

SRC="${MEMO_BACKUP_REMOTE_DIR:-backups/memo}"
REMOTE_MEMOS_DIR="${MEMO_REMOTE_MEMOS_DIR:-/home/junja/apps/personal-memo/data/memos}"
DEST="${MEMO_OFFSITE_DIR:-$HOME/memo-backups}"
MIRROR_DIR="${MEMO_OFFSITE_MIRROR_DIR:-$DEST/mirror}"
KEEP_DAYS="${MEMO_OFFSITE_KEEP_DAYS:-60}"
ALERT_ENV="${MEMO_ALERT_ENV:-$HOME/.config/memo-backup/alert.env}"

if [ -r "$ALERT_ENV" ]; then
  set -a
  # shellcheck disable=SC1090
  source "$ALERT_ENV"
  set +a
fi

mkdir -p "$DEST" "$MIRROR_DIR"
chmod 700 "$DEST" "$MIRROR_DIR"   # 개인 메모 전부다.

notify_failure() {
  local reason="$1"
  echo "✗ $(date '+%F %T') 오프사이트 백업 실패: $reason" >&2
  if command -v osascript >/dev/null 2>&1; then
    osascript -e 'on run argv' \
      -e 'display notification (item 1 of argv) with title "Memo 오프사이트 백업 실패"' \
      -e 'end run' "$reason" >/dev/null 2>&1 || true
  fi
  if [ -n "${ALERT_WEBHOOK_URL:-}" ] && command -v curl >/dev/null 2>&1; then
    local payload
    payload=$(python3 - "$reason" <<'PY'
import json, sys, datetime
reason = sys.argv[1][:1500]
print(json.dumps({
    "embeds": [{
        "title": "[ERROR] Memo Mac Offsite Backup Failed",
        "description": f"```\n{reason}\n```",
        "color": 15158332,
        "timestamp": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }]
}, ensure_ascii=False))
PY
    ) || true
    if [ -n "${payload:-}" ]; then
      curl -fsS --max-time 10 -H "Content-Type: application/json" -d "$payload" "$ALERT_WEBHOOK_URL" >/dev/null 2>&1 || true
    fi
  fi
}

fail() {
  notify_failure "$1"
  exit 1
}

# BatchMode: launchd 에는 물어볼 사람이 없다. 프롬프트가 뜨면 무한정 매달리는 대신 실패한다.
SSH_OPTS=(-o BatchMode=yes -o ConnectTimeout=15)

pick_host() {
  if [ -n "${MEMO_BACKUP_HOST:-}" ]; then
    printf '%s' "$MEMO_BACKUP_HOST"
    return 0
  fi
  for candidate in junserver junserver-ext; do
    if ssh -o BatchMode=yes -o ConnectTimeout=5 "$candidate" true >/dev/null 2>&1; then
      printf '%s' "$candidate"
      return 0
    fi
  done
  return 1
}

HOST="$(pick_host)" || fail "junserver(LAN) 및 junserver-ext 모두 SSH 접속 불가"

remote_list=$(ssh "${SSH_OPTS[@]}" "$HOST" "ls -1 $SRC/memo-*.tar.gz 2>/dev/null" || true)
if [ -z "$remote_list" ]; then
  fail "원격에 백업이 없다 ($HOST:$SRC) — 박스 타이머가 죽었는지 확인할 것"
fi

pulled=0
skipped=0
while IFS= read -r rf; do
  [ -n "$rf" ] || continue
  base=$(basename "$rf")
  if [ -f "$DEST/$base" ]; then
    skipped=$((skipped + 1))
    continue
  fi
  tmp="$DEST/$base.partial"
  scp -q "${SSH_OPTS[@]}" "$HOST:$rf" "$tmp" || fail "$base 전송 실패 ($HOST)"
  # 받은 것이 온전한지 여기서 본다. 깨진 사본을 완성된 백업처럼 두는 것이 백업이 없는 것보다 나쁘다.
  if ! gzip -t "$tmp" 2>/dev/null; then
    rm -f "$tmp"
    fail "$base — 전송본이 깨졌다, 버린다"
  fi
  mv "$tmp" "$DEST/$base"
  chmod 600 "$DEST/$base"
  echo "  ↓ $base"
  pulled=$((pulled + 1))
done <<< "$remote_list"

# assets/ 이미지(80MB+)·.attachments 포함 전체 memos/ 증분 미러
rsync -az --delete \
  -e "ssh -o BatchMode=yes -o ConnectTimeout=15" \
  "$HOST:$REMOTE_MEMOS_DIR/" "$MIRROR_DIR/" \
  || fail "assets 포함 전체 미러 rsync 실패 ($HOST:$REMOTE_MEMOS_DIR)"
chmod 700 "$MIRROR_DIR"

mirror_size=$(du -sh "$MIRROR_DIR" | cut -f1)
mirror_assets=$(find "$MIRROR_DIR" -path '*/assets/*' -type f 2>/dev/null | wc -l | tr -d ' ')
echo "✔ $(date '+%F %T') 오프사이트 동기화($HOST) — 신규 $pulled, 기존 $skipped, 보관 $(ls -1 "$DEST"/memo-*.tar.gz 2>/dev/null | wc -l | tr -d ' ')건, 미러 $mirror_size (이미지 ${mirror_assets}개)"

# 로테이션은 마지막에, 성공한 뒤에만.
find "$DEST" -name 'memo-*.tar.gz' -type f -mtime "+$KEEP_DAYS" -print -delete
find "$DEST" -name 'memo-*.tar.gz.partial' -type f -mtime +1 -delete
