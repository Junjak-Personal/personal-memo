#!/usr/bin/env bash
# 엄격한 헬스체크: 리다이렉트를 따라가지 않고 HTTP 200 과 JSON 본문의 "ok":true 가 모두 확인될 때만 성공한다.
# Cloudflare Access 의 302 리다이렉트 등을 정상(exit 0)으로 오탐하는 curl --fail 한계를 방지한다.
# 사용: scripts/stage-demo/check-health.sh <url> [attempts=1] [sleep_sec=2] [timeout_sec=5]
set -euo pipefail

URL="${1:?사용법: check-health.sh <url> [attempts] [sleep_sec] [timeout_sec]}"
ATTEMPTS="${2:-1}"
SLEEP_SEC="${3:-2}"
TIMEOUT_SEC="${4:-5}"

HDR_FILE="$(mktemp)"
BODY_FILE="$(mktemp)"
ERR_FILE="$(mktemp)"
trap 'rm -f "$HDR_FILE" "$BODY_FILE" "$ERR_FILE"' EXIT

last_code="000"
last_rc=0
for attempt in $(seq 1 "$ATTEMPTS"); do
  : > "$HDR_FILE"
  : > "$BODY_FILE"
  : > "$ERR_FILE"

  curl_rc=0
  http_code="$(curl -sS --max-time "$TIMEOUT_SEC" --max-redirs 0 \
    -D "$HDR_FILE" -o "$BODY_FILE" -w '%{http_code}' "$URL" 2>"$ERR_FILE")" || curl_rc=$?
  last_code="${http_code:-000}"
  last_rc="$curl_rc"

  if [ "$curl_rc" -eq 0 ] && [ "$last_code" = "200" ]; then
    compact_body="$(tr -d '[:space:]' < "$BODY_FILE")"
    if printf '%s' "$compact_body" | grep -Eq '^\{(.*,)?"ok":true(,.*)?\}$'; then
      printf '헬스체크 통과 (%s): HTTP %s %s\n' "$URL" "$last_code" "$(head -c 200 "$BODY_FILE")"
      exit 0
    fi
  fi

  if [ "$attempt" -lt "$ATTEMPTS" ]; then
    sleep "$SLEEP_SEC"
  fi
done

echo "헬스체크 실패 ($URL): 기대 HTTP 200 + {\"ok\":true}, 실제 HTTP $last_code (curl exit=$last_rc, 시도 ${ATTEMPTS}회)" >&2
if [ -s "$ERR_FILE" ]; then
  echo "--- curl 오류 ---" >&2
  head -n 5 "$ERR_FILE" >&2
fi
if [ -s "$HDR_FILE" ]; then
  echo "--- 응답 헤더 (상위 15줄) ---" >&2
  head -n 15 "$HDR_FILE" | tr -d '\r' >&2
fi
if [ -s "$BODY_FILE" ]; then
  echo "--- 응답 본문 (상위 300바이트) ---" >&2
  head -c 300 "$BODY_FILE" >&2
  echo "" >&2
fi
exit 1
