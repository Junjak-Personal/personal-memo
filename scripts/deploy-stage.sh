#!/usr/bin/env bash
# 검증된 운영 이미지를 별도 stage 컨테이너로 복제한다. 운영 컨테이너·데이터는 변경하지 않는다.
# 사용: ./scripts/deploy-stage.sh [junserver|junserver-ext]
set -euo pipefail

SSH_ALIAS="${1:-junserver}"
case "$SSH_ALIAS" in
  junserver|junserver-ext) ;;
  *) echo '중단: 대상은 junserver 또는 junserver-ext여야 합니다.' >&2; exit 1 ;;
esac

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REVISION="$(git -C "$ROOT" rev-parse HEAD)"
STAGE_URL=https://memo-test.jun-devlog.win
RUNTIME_ENV="$(mktemp)"
trap 'rm -f "$RUNTIME_ENV"' EXIT

# 이미지의 revision이 이 checkout과 같은지 확인한 뒤, 이미지 ID로 고정한다.
ssh "$SSH_ALIAS" bash -s -- "$REVISION" <<'REMOTE'
set -euo pipefail
revision="$1"
image="$(docker inspect --format '{{.Image}}' personal-memo)"
actual="$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image")"
[ "$actual" = "$revision" ] || { echo '중단: 현재 운영 이미지와 checkout의 revision이 다릅니다.' >&2; exit 1; }

stage_dir="$HOME/apps/personal-memo-stage"
if [ -d "$stage_dir" ] && [ ! -f "$stage_dir/.memo-stage" ]; then
  echo '중단: stage 표시가 없는 기존 경로입니다.' >&2
  exit 1
fi
if docker container inspect personal-memo-stage >/dev/null 2>&1; then
  environment="$(docker inspect --format '{{index .Config.Labels "win.jundevlog.memo.environment"}}' personal-memo-stage)"
  [ "$environment" = stage ] || { echo '중단: 기존 컨테이너가 stage 소유가 아닙니다.' >&2; exit 1; }
elif [ -n "$(ss -H -ltn 'sport = :4701')" ]; then
  echo '중단: 4701 포트를 다른 프로세스가 사용합니다.' >&2
  exit 1
fi
mkdir -p "$stage_dir/data"
touch "$stage_dir/.memo-stage"
docker image tag "$image" personal-memo:stage
echo "stage 이미지 revision: $actual"
REMOTE

# memo-demo는 README에 공개하는 체험용 비밀번호다. 운영 인증정보를 읽지 않는다.
# 임시 파일에는 새 세션 키와 해시만 넣고, 값을 출력하지 않는다.
(
  cd "$ROOT"
  node --input-type=module - "$RUNTIME_ENV" <<'NODE'
import { randomBytes } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { Hash } from '@adonisjs/hash'
import { Scrypt } from '@adonisjs/hash/drivers/scrypt'

const config = {
  NUXT_SESSION_PASSWORD: randomBytes(48).toString('hex'),
  NUXT_SESSION_NAME: 'memo-stage-session',
  NUXT_ADMIN_PASSWORD_HASH: await new Hash(new Scrypt({})).make('memo-demo'),
  NUXT_SITE_URL: 'https://memo-test.jun-devlog.win',
  NUXT_DATA_DIR: '/app/data',
  NUXT_DEMO_MODE: 'true',
  NUXT_GOOGLE_CALENDAR_ID: '',
  NUXT_GOOGLE_SERVICE_ACCOUNT: '',
  NUXT_GOOGLE_SERVICE_ACCOUNT_FILE: '',
}
await writeFile(process.argv[2], Object.entries(config).map(([key, value]) => `${key}=${value}`).join('\n') + '\n', { mode: 0o600 })
NODE
)
scp -q "$RUNTIME_ENV" "$SSH_ALIAS:apps/personal-memo-stage/.env.runtime"

ssh "$SSH_ALIAS" bash -s <<'REMOTE'
set -euo pipefail
stage_dir="$HOME/apps/personal-memo-stage"
chmod 600 "$stage_dir/.env.runtime"
mkdir -p "$stage_dir/data/memos"

# --user 1000:1000 실행 시 docker-entrypoint.sh 의 root chown 분기가 실행되지 않으므로
# root 등 다른 소유자의 잔여 파일이 있으면 미리 1000:1000 으로 보정해 EACCES 를 예방한다.
if [ -n "$(find "$stage_dir/data" \( ! -uid 1000 -o ! -gid 1000 \) -print -quit 2>/dev/null)" ]; then
  echo 'stage data 소유권 불일치 감지 — 1000:1000 으로 보정합니다.'
  docker run --rm --user 0:0 --entrypoint sh \
    -v "$stage_dir/data:/app/data" \
    personal-memo:stage -c 'chown -R 1000:1000 /app/data'
fi
chmod 700 "$stage_dir/data"

docker network inspect memo-stage-net >/dev/null 2>&1 || docker network create memo-stage-net
docker rm -f personal-memo-stage >/dev/null 2>&1 || true
docker run -d \
  --name personal-memo-stage \
  --label win.jundevlog.memo.environment=stage \
  --restart unless-stopped \
  --network memo-stage-net \
  --user 1000:1000 \
  --cap-drop=ALL \
  --security-opt=no-new-privileges:true \
  --memory=512m \
  --cpus=0.5 \
  --pids-limit=100 \
  --env-file "$stage_dir/.env.runtime" \
  -v "$stage_dir/data:/app/data" \
  -p 127.0.0.1:4701:4700 \
  personal-memo:stage >/dev/null

hdr_file="$(mktemp)"
body_file="$(mktemp)"
trap 'rm -f "$hdr_file" "$body_file"' EXIT
last_code="000"
for attempt in $(seq 1 30); do
  : > "$hdr_file"
  : > "$body_file"
  curl_rc=0
  http_code="$(curl -sS --max-time 3 --max-redirs 0 \
    -D "$hdr_file" -o "$body_file" -w '%{http_code}' http://127.0.0.1:4701/api/health 2>/dev/null)" || curl_rc=$?
  last_code="${http_code:-000}"
  if [ "$curl_rc" -eq 0 ] && [ "$last_code" = "200" ]; then
    compact_body="$(tr -d '[:space:]' < "$body_file")"
    if printf '%s' "$compact_body" | grep -Eq '^\{(.*,)?"ok":true(,.*)?\}$'; then
      echo "stage localhost:4701 헬스체크 통과: HTTP $last_code $(head -c 200 "$body_file")"
      exit 0
    fi
  fi
  sleep 2
done
echo "stage 로컬 헬스체크 실패 (실제 HTTP $last_code). 운영 컨테이너는 변경하지 않았습니다." >&2
[ -s "$hdr_file" ] && head -n 15 "$hdr_file" | tr -d '\r' >&2
[ -s "$body_file" ] && { head -c 300 "$body_file" >&2; echo "" >&2; }
docker logs --tail 40 personal-memo-stage >&2 || true
exit 1
REMOTE

bash "$ROOT/scripts/stage-demo/check-health.sh" "$STAGE_URL/api/health" 15 2 10
echo "stage 외부 헬스체크 통과: $STAGE_URL"

mcp_code="$(curl -sS --max-time 10 --max-redirs 0 -o /dev/null -w '%{http_code}' "$STAGE_URL/mcp" || true)"
if [ "$mcp_code" != "403" ]; then
  echo "중단: stage /mcp 데모 모드 차단 검증 실패 (기대 HTTP 403, 실제 HTTP ${mcp_code:-000})" >&2
  exit 1
fi
echo "stage 데모 모드(/mcp 403) 검증 통과"

MEMO_STAGE_PASSWORD=memo-demo node "$ROOT/scripts/stage-demo/seed.mjs" --url "$STAGE_URL"
