#!/usr/bin/env bash
# macOS Memo.app + MemoTodoWidget.appex 를 빌드·임베드·Developer ID 서명·검증 후 /Applications/Memo.app 에 설치한다.
set -euo pipefail

APP_DESKTOP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
REPO_ROOT="$(cd "$APP_DESKTOP_DIR/.." && pwd)"

BUNDLE_ID="win.jundevlog.memo.desktop"
WIDGET_BUNDLE_ID="${BUNDLE_ID}.todo-widget"
APP_GROUP_ID="7D92AXK55P.${BUNDLE_ID}"
SIGN_IDENTITY="${SIGN_IDENTITY:-Developer ID Application: Junhyeon Yoon (7D92AXK55P)}"
INSTALL_APP="/Applications/Memo.app"

APP_ENTITLEMENTS="$APP_DESKTOP_DIR/widget-macos/Entitlements/app.entitlements"
WIDGET_ENTITLEMENTS="$APP_DESKTOP_DIR/widget-macos/Entitlements/widget.entitlements"
WIDGET_PROJECT="$APP_DESKTOP_DIR/widget-macos/MemoTodoWidget.xcodeproj"
SWIFT_BRIDGE_DIR="$APP_DESKTOP_DIR/src-tauri/swift-bridge"
SWIFT_BRIDGE_SCRATCH="$APP_DESKTOP_DIR/src-tauri/target/swift-bridge-release"
WIDGET_DERIVED_DATA="$APP_DESKTOP_DIR/widget-macos/build/release-dd"

ensure_rust_toolchain() {
  local version major minor
  version="$(rustc --version 2>/dev/null | awk '{print $2}' || true)"
  major="${version%%.*}"
  minor="${version#*.}"
  minor="${minor%%.*}"
  if [ -n "$major" ] && [ -n "$minor" ] && { [ "$major" -gt 1 ] || { [ "$major" -eq 1 ] && [ "$minor" -ge 90 ]; }; }; then
    return 0
  fi

  local candidate
  for candidate in \
    "$REPO_ROOT/_workspace/desktop-10/rust/rustup" \
    "$REPO_ROOT/_workspace/desktop-startup-2026-11-17/rustup" \
    "/Users/jun/develop/personal/personal-memo/_workspace/desktop-startup-2026-11-17/rustup"; do
    if [ -d "$candidate/toolchains" ]; then
      export RUSTUP_HOME="$candidate"
      if [ -d "$(dirname "$candidate")/cargo" ]; then
        export CARGO_HOME="$(dirname "$candidate")/cargo"
      fi
      echo "▸ Rust   RUSTUP_HOME=$RUSTUP_HOME ($(rustc --version))"
      return 0
    fi
  done

  echo "✗ Rust 1.90 이상이 필요합니다 (현재: ${version:-없음}). RUSTUP_HOME 을 지정하세요." >&2
  exit 1
}

if ! security find-identity -v -p codesigning | grep -Fq "$SIGN_IDENTITY"; then
  echo "✗ 코드 서명 인증서를 찾을 수 없습니다: $SIGN_IDENTITY" >&2
  exit 1
fi

ensure_rust_toolchain

echo "▸ 1/5    공용 Swift 브리지 정적 라이브러리 빌드"
swift build \
  --package-path "$SWIFT_BRIDGE_DIR" \
  -c release \
  --scratch-path "$SWIFT_BRIDGE_SCRATCH"
SWIFT_BRIDGE_BIN_DIR="$(
  swift build \
    --package-path "$SWIFT_BRIDGE_DIR" \
    -c release \
    --scratch-path "$SWIFT_BRIDGE_SCRATCH" \
    --show-bin-path
)"
[ -f "$SWIFT_BRIDGE_BIN_DIR/libMacWidgetBridge.a" ] || {
  echo "✗ libMacWidgetBridge.a 가 없습니다: $SWIFT_BRIDGE_BIN_DIR" >&2
  exit 1
}

echo "▸ 2/5    Tauri Memo.app Release 빌드"
MEMO_MAC_WIDGET_BRIDGE_LIB_DIR="$SWIFT_BRIDGE_BIN_DIR" \
  pnpm --dir "$APP_DESKTOP_DIR" build

BUILT_APP="$APP_DESKTOP_DIR/src-tauri/target/release/bundle/macos/Memo.app"
[ -d "$BUILT_APP" ] || {
  echo "✗ Tauri 산출물이 없습니다: $BUILT_APP" >&2
  exit 1
}

echo "▸ 3/5    MemoTodoWidget.appex Release 빌드"
xcodebuild \
  -project "$WIDGET_PROJECT" \
  -scheme MemoTodoWidget \
  -configuration Release \
  -destination "platform=macOS" \
  -derivedDataPath "$WIDGET_DERIVED_DATA" \
  CODE_SIGNING_ALLOWED=NO \
  CODE_SIGNING_REQUIRED=NO \
  CODE_SIGN_IDENTITY="" \
  build

BUILT_WIDGET="$WIDGET_DERIVED_DATA/Build/Products/Release/MemoTodoWidget.appex"
[ -d "$BUILT_WIDGET" ] || {
  echo "✗ 위젯 산출물이 없습니다: $BUILT_WIDGET" >&2
  exit 1
}

STAGE_DIR="$(mktemp -d)"
ENTITLEMENTS_TMP="$(mktemp)"
cleanup() {
  rm -rf "$STAGE_DIR" "$ENTITLEMENTS_TMP"
}
trap cleanup EXIT

STAGED_APP="$STAGE_DIR/Memo.app"
ditto "$BUILT_APP" "$STAGED_APP"
mkdir -p "$STAGED_APP/Contents/PlugIns"
rm -rf "$STAGED_APP/Contents/PlugIns/MemoTodoWidget.appex"
ditto "$BUILT_WIDGET" "$STAGED_APP/Contents/PlugIns/MemoTodoWidget.appex"

STAGED_WIDGET="$STAGED_APP/Contents/PlugIns/MemoTodoWidget.appex"

echo "▸ 4/5    Developer ID 개별 서명 (.appex 먼저 → Memo.app 나중, --deep 미사용)"
codesign --force --options runtime \
  --sign "$SIGN_IDENTITY" \
  --entitlements "$WIDGET_ENTITLEMENTS" \
  "$STAGED_WIDGET"

codesign --force --options runtime \
  --sign "$SIGN_IDENTITY" \
  --entitlements "$APP_ENTITLEMENTS" \
  "$STAGED_APP"

verify_bundle() {
  local app_path="$1"
  local widget_path="$app_path/Contents/PlugIns/MemoTodoWidget.appex"

  codesign --verify --deep --strict "$app_path"

  local app_id app_scheme app_group app_url_scheme
  app_id="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app_path/Contents/Info.plist")"
  app_scheme="$(/usr/libexec/PlistBuddy -c 'Print :MemoURLScheme' "$app_path/Contents/Info.plist")"
  app_group="$(/usr/libexec/PlistBuddy -c 'Print :AppGroupId' "$app_path/Contents/Info.plist")"
  app_url_scheme="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleURLTypes:0:CFBundleURLSchemes:0' "$app_path/Contents/Info.plist")"

  local widget_id widget_scheme widget_group
  widget_id="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$widget_path/Contents/Info.plist")"
  widget_scheme="$(/usr/libexec/PlistBuddy -c 'Print :MemoURLScheme' "$widget_path/Contents/Info.plist")"
  widget_group="$(/usr/libexec/PlistBuddy -c 'Print :AppGroupId' "$widget_path/Contents/Info.plist")"

  if [ "$app_id" != "$BUNDLE_ID" ] || [ "$app_scheme" != "$BUNDLE_ID" ] \
    || [ "$app_group" != "$APP_GROUP_ID" ] || [ "$app_url_scheme" != "$BUNDLE_ID" ] \
    || [ "$widget_id" != "$WIDGET_BUNDLE_ID" ] || [ "$widget_scheme" != "$BUNDLE_ID" ] \
    || [ "$widget_group" != "$APP_GROUP_ID" ]; then
    echo "✗ Info.plist 검증 실패: app=($app_id, $app_scheme, $app_group, $app_url_scheme) widget=($widget_id, $widget_scheme, $widget_group)" >&2
    exit 1
  fi

  local signed_bundle signed_group sandbox_val
  for signed_bundle in "$app_path" "$widget_path"; do
    codesign -d --entitlements :- "$signed_bundle" >"$ENTITLEMENTS_TMP" 2>/dev/null
    signed_group="$(/usr/libexec/PlistBuddy -c 'Print :com.apple.security.application-groups:0' "$ENTITLEMENTS_TMP")"
    if [ "$signed_group" != "$APP_GROUP_ID" ]; then
      echo "✗ 서명된 App Group 불일치: $signed_bundle ($signed_group != $APP_GROUP_ID)" >&2
      exit 1
    fi
  done

  codesign -d --entitlements :- "$widget_path" >"$ENTITLEMENTS_TMP" 2>/dev/null
  sandbox_val="$(/usr/libexec/PlistBuddy -c 'Print :com.apple.security.app-sandbox' "$ENTITLEMENTS_TMP")"
  if [ "$sandbox_val" != "true" ]; then
    echo "✗ 위젯 샌드박스 entitlement 가 활성화되지 않았습니다: $sandbox_val" >&2
    exit 1
  fi

  codesign -d --entitlements :- "$app_path" >"$ENTITLEMENTS_TMP" 2>/dev/null
  if /usr/libexec/PlistBuddy -c 'Print :com.apple.security.app-sandbox' "$ENTITLEMENTS_TMP" >/dev/null 2>&1; then
    echo "✗ 호스트 Memo.app 은 비샌드박스를 유지해야 합니다" >&2
    exit 1
  fi
}

verify_bundle "$STAGED_APP"
echo "▸ 확인   서명·Info.plist·App Group($APP_GROUP_ID)·샌드박스 경계 일치"

echo "▸ 5/5    /Applications/Memo.app 교체 설치 및 WidgetKit 확장 등록"
if pgrep -x memo-desktop >/dev/null 2>&1; then
  osascript -e "tell application id \"$BUNDLE_ID\" to quit" >/dev/null 2>&1 || true
  for _ in $(seq 1 20); do
    pgrep -x memo-desktop >/dev/null 2>&1 || break
    sleep 0.25
  done
  if pgrep -x memo-desktop >/dev/null 2>&1; then
    pkill -TERM -x memo-desktop || true
    sleep 1
  fi
fi

INSTALL_NEXT="/Applications/.Memo.app.installing.$$"
rm -rf "$INSTALL_NEXT"
ditto "$STAGED_APP" "$INSTALL_NEXT"
rm -rf "$INSTALL_APP"
mv "$INSTALL_NEXT" "$INSTALL_APP"

verify_bundle "$INSTALL_APP"

LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
if [ -x "$LSREGISTER" ]; then
  "$LSREGISTER" -f "$INSTALL_APP" >/dev/null 2>&1 || true
fi

pluginkit -a "$INSTALL_APP/Contents/PlugIns/MemoTodoWidget.appex"
PLUGIN_INFO="$(pluginkit -m -v -i "$WIDGET_BUNDLE_ID")"
echo "$PLUGIN_INFO"
if ! printf '%s\n' "$PLUGIN_INFO" | grep -Fq "$WIDGET_BUNDLE_ID"; then
  echo "✗ pluginkit 에서 $WIDGET_BUNDLE_ID 등록을 확인하지 못했습니다" >&2
  exit 1
fi

echo "✓ 설치 완료: $INSTALL_APP (위젯: $WIDGET_BUNDLE_ID, App Group: $APP_GROUP_ID)"
