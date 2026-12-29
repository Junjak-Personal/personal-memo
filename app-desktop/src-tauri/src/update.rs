use std::time::{Duration, Instant};

pub const MIN_AUTO_CHECK_INTERVAL: Duration = Duration::from_secs(60);
pub const PERIODIC_CHECK_INTERVAL: Duration = Duration::from_secs(5 * 60);
pub const DEFERRED_RELOAD_POLL_INTERVAL: Duration = Duration::from_secs(10);

const MAX_FINGERPRINT_LEN: usize = 256;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BuildFingerprint {
    /// Nuxt `/_nuxt/builds/latest.json` 의 `id` 또는 HTML `window.__NUXT__.config.app.buildId`
    NuxtBuildId(String),
    /// HTML `<script type="importmap">` 의 `#entry` 정적 번들 경로 (예: `/_nuxt/CVrdHIVy.js`)
    EntryAsset(String),
    /// HTTP `ETag` 폴백
    Etag(String),
}

impl BuildFingerprint {
    pub fn same_kind(&self, other: &Self) -> bool {
        std::mem::discriminant(self) == std::mem::discriminant(other)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UpdateDecision {
    /// 최초 기준 지문을 기록함 (새로고침하지 않음)
    BaselineCaptured,
    /// 원격과 현재 로드된 빌드가 동일함
    UpToDate,
    /// 원격에 새 빌드가 배포됨 (`first_seen` 은 이 원격 지문을 처음 본 경우 true)
    UpdateAvailable { first_seen: bool },
}

#[derive(Debug, Default)]
pub struct UpdateTracker {
    loaded: Option<BuildFingerprint>,
    latest: Option<BuildFingerprint>,
    last_check: Option<Instant>,
    deferred_reload: bool,
    in_flight: bool,
}

impl UpdateTracker {
    pub fn new() -> Self {
        Self::default()
    }

    /// 현재 WebView 에 실제로 로드된 페이지의 빌드 지문을 기록한다.
    pub fn record_loaded(&mut self, fp: BuildFingerprint) {
        self.loaded = Some(fp);
        self.latest = None;
        self.deferred_reload = false;
    }

    /// 아직 로드 지문이 기록되지 않은 경우에만 기록한다(기존 보류·비교 상태를 덮어쓰지 않음).
    pub fn record_loaded_if_missing(&mut self, fp: BuildFingerprint) {
        if self.loaded.is_none() {
            self.loaded = Some(fp);
        }
    }

    /// 자동 체크(포커스/깨어남/주기)를 실행할지 스로틀링 기준으로 판정한다.
    pub fn should_auto_check(&self, now: Instant) -> bool {
        if self.in_flight {
            return false;
        }
        self.last_check
            .is_none_or(|prev| now.saturating_duration_since(prev) >= MIN_AUTO_CHECK_INTERVAL)
    }

    /// 수동 또는 자동 체크를 시작한다. 이미 진행 중이면 false.
    pub fn try_begin_check(&mut self, now: Instant, force: bool) -> bool {
        if self.in_flight {
            return false;
        }
        if !force && !self.should_auto_check(now) {
            return false;
        }
        self.in_flight = true;
        self.last_check = Some(now);
        true
    }

    pub fn finish_check(&mut self) {
        self.in_flight = false;
    }

    /// 원격에서 조회한 최신 빌드 지문을 현재 로드된 빌드와 비교한다.
    pub fn evaluate_remote(&mut self, remote: BuildFingerprint) -> UpdateDecision {
        let Some(loaded) = &self.loaded else {
            self.loaded = Some(remote.clone());
            self.latest = Some(remote);
            self.deferred_reload = false;
            return UpdateDecision::BaselineCaptured;
        };

        if !loaded.same_kind(&remote) {
            // 소스가 달라 직접 비교할 수 없는 경우(예: EntryAsset ↔ NuxtBuildId) 오탐 새로고침을 피하고 기준을 갱신한다.
            self.loaded = Some(remote.clone());
            self.latest = Some(remote);
            self.deferred_reload = false;
            return UpdateDecision::BaselineCaptured;
        }

        let first_seen = self.latest.as_ref() != Some(&remote);
        self.latest = Some(remote.clone());
        if loaded == &remote {
            self.deferred_reload = false;
            UpdateDecision::UpToDate
        } else {
            UpdateDecision::UpdateAvailable { first_seen }
        }
    }

    pub fn mark_deferred(&mut self) {
        self.deferred_reload = true;
    }

    pub fn clear_deferred(&mut self) {
        self.deferred_reload = false;
    }

    pub fn is_deferred(&self) -> bool {
        self.deferred_reload
    }

    /// 새로고침 직전 상태를 초기화해 새 페이지가 기준 지문을 다시 기록하게 한다.
    pub fn reset_for_reload(&mut self) {
        self.loaded = None;
        self.latest = None;
        self.deferred_reload = false;
    }
}

/// JS `bootstrap.js` 프로브(`nuxt:<id>` / `entry:<path>`) 결과를 파싱한다.
pub fn parse_loaded_page_fingerprint(raw: &str) -> Option<BuildFingerprint> {
    let trimmed = raw.trim();
    if let Some(id) = trimmed.strip_prefix("nuxt:") {
        return validate_build_id(id).map(BuildFingerprint::NuxtBuildId);
    }
    if let Some(entry) = trimmed.strip_prefix("entry:") {
        return validate_entry_asset(entry).map(BuildFingerprint::EntryAsset);
    }
    None
}

/// 원격 응답(`manifest` = `/_nuxt/builds/latest.json`, `html` = `/`)과 선택적 `ETag`에서 빌드 지문을 추출한다.
pub fn parse_remote_fingerprint(
    kind: &str,
    body: Option<&str>,
    etag: Option<&str>,
) -> Option<BuildFingerprint> {
    match kind {
        "manifest" => {
            if let Some(fp) = body.and_then(parse_nuxt_build_manifest) {
                return Some(fp);
            }
            etag.and_then(parse_etag)
        }
        "html" => {
            if let Some(fp) = body.and_then(parse_html_fingerprint) {
                return Some(fp);
            }
            etag.and_then(parse_etag)
        }
        _ => None,
    }
}

/// Nuxt `/_nuxt/builds/latest.json` (`{"id":"...","timestamp":...}`) 에서 빌드 ID 를 추출한다.
pub fn parse_nuxt_build_manifest(body: &str) -> Option<BuildFingerprint> {
    let id = extract_json_string_field(body, "id")?;
    validate_build_id(&id).map(BuildFingerprint::NuxtBuildId)
}

/// 루트 HTML 에서 `buildId:"..."` 또는 `<script type="importmap">` 의 `#entry` 경로를 추출한다.
pub fn parse_html_fingerprint(html: &str) -> Option<BuildFingerprint> {
    if let Some(id) = extract_build_id_from_html(html) {
        if let Some(valid) = validate_build_id(&id) {
            return Some(BuildFingerprint::NuxtBuildId(valid));
        }
    }
    if let Some(entry) = extract_json_string_field(html, "#entry") {
        if let Some(valid) = validate_entry_asset(&entry) {
            return Some(BuildFingerprint::EntryAsset(valid));
        }
    }
    None
}

/// HTTP `ETag` 헤더 값을 정규화해 폴백 지문으로 만든다.
pub fn parse_etag(raw: &str) -> Option<BuildFingerprint> {
    let trimmed = raw.trim();
    let without_weak = trimmed
        .strip_prefix("W/")
        .or_else(|| trimmed.strip_prefix("w/"))
        .unwrap_or(trimmed)
        .trim();
    let unquoted = without_weak
        .strip_prefix('"')
        .and_then(|s| s.strip_suffix('"'))
        .unwrap_or(without_weak)
        .trim();
    if unquoted.is_empty()
        || unquoted.len() > MAX_FINGERPRINT_LEN
        || unquoted.chars().any(char::is_control)
    {
        return None;
    }
    Some(BuildFingerprint::Etag(unquoted.to_string()))
}

fn validate_build_id(raw: &str) -> Option<String> {
    let id = raw.trim();
    if id.is_empty()
        || id.eq_ignore_ascii_case("dev")
        || id.len() > MAX_FINGERPRINT_LEN
        || id.chars().any(char::is_control)
    {
        return None;
    }
    Some(id.to_string())
}

fn validate_entry_asset(raw: &str) -> Option<String> {
    let entry = raw.trim();
    if !entry.starts_with("/_nuxt/")
        || entry.len() <= "/_nuxt/".len()
        || entry.len() > MAX_FINGERPRINT_LEN
        || entry.contains("@vite")
        || entry
            .chars()
            .any(|ch| ch.is_control() || ch.is_whitespace())
    {
        return None;
    }
    Some(entry.to_string())
}

fn extract_build_id_from_html(html: &str) -> Option<String> {
    if let Some(id) = extract_json_string_field(html, "buildId") {
        return Some(id);
    }
    let mut rest = html;
    while let Some(idx) = rest.find("buildId") {
        let after_key = &rest[idx + "buildId".len()..];
        let trimmed = after_key.trim_start();
        if let Some(after_colon) = trimmed.strip_prefix(':') {
            let after_ws = after_colon.trim_start();
            if let Some(value) = parse_quoted_value(after_ws) {
                return Some(value);
            }
        }
        rest = after_key;
    }
    None
}

fn extract_json_string_field(text: &str, key: &str) -> Option<String> {
    let needle = format!("\"{key}\"");
    let mut rest = text;
    while let Some(idx) = rest.find(&needle) {
        let after_key = &rest[idx + needle.len()..];
        let trimmed = after_key.trim_start();
        if let Some(after_colon) = trimmed.strip_prefix(':') {
            let after_ws = after_colon.trim_start();
            if let Some(value) = parse_quoted_value(after_ws) {
                return Some(value);
            }
        }
        rest = after_key;
    }
    None
}

fn parse_quoted_value(input: &str) -> Option<String> {
    let after_open = input.strip_prefix('"')?;
    let mut out = String::new();
    let mut escaped = false;
    for ch in after_open.chars() {
        if escaped {
            match ch {
                '"' | '\\' | '/' => out.push(ch),
                _ => return None,
            }
            escaped = false;
        } else if ch == '\\' {
            escaped = true;
        } else if ch == '"' {
            return Some(out);
        } else {
            out.push(ch);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_nuxt_build_manifest_json() {
        let body = r#"{"id":"2daab5d3-7339-4031-8187-ba2b71ffc350","timestamp":1798561058517}"#;
        assert_eq!(
            parse_nuxt_build_manifest(body),
            Some(BuildFingerprint::NuxtBuildId(
                "2daab5d3-7339-4031-8187-ba2b71ffc350".into()
            ))
        );

        let reordered = r#"{ "timestamp": 123, "id" : "build-42" }"#;
        assert_eq!(
            parse_nuxt_build_manifest(reordered),
            Some(BuildFingerprint::NuxtBuildId("build-42".into()))
        );

        for invalid in [
            r#"{"id":"dev","timestamp":1}"#,
            r#"{"id":"","timestamp":1}"#,
            r#"{"timestamp":1}"#,
            "not json",
        ] {
            assert_eq!(parse_nuxt_build_manifest(invalid), None, "{invalid}");
        }
    }

    #[test]
    fn parses_html_build_id_or_entry_asset_fallback() {
        let live_html = r##"<script type="importmap">{"imports":{"#entry":"/_nuxt/CVrdHIVy.js"}}</script><script>window.__NUXT__={};window.__NUXT__.config={app:{baseURL:"/",buildId:"2daab5d3-7339-4031-8187-ba2b71ffc350"}}</script>"##;
        assert_eq!(
            parse_html_fingerprint(live_html),
            Some(BuildFingerprint::NuxtBuildId(
                "2daab5d3-7339-4031-8187-ba2b71ffc350".into()
            ))
        );

        let entry_only =
            r##"<script type="importmap">{"imports":{"#entry":"/_nuxt/CVrdHIVy.js"}}</script>"##;
        assert_eq!(
            parse_html_fingerprint(entry_only),
            Some(BuildFingerprint::EntryAsset("/_nuxt/CVrdHIVy.js".into()))
        );

        let dev_html = r##"<script type="importmap">{"imports":{"#entry":"/_nuxt/@vite/client"}}</script><script>window.__NUXT__.config={app:{buildId:"dev"}}</script>"##;
        assert_eq!(parse_html_fingerprint(dev_html), None);
    }

    #[test]
    fn normalizes_strong_and_weak_etags() {
        assert_eq!(
            parse_etag(r#""47-zR2LqJYw3XXTLbQW2xWRgFe3isk""#),
            Some(BuildFingerprint::Etag(
                "47-zR2LqJYw3XXTLbQW2xWRgFe3isk".into()
            ))
        );
        assert_eq!(
            parse_etag(r#"W/"abc123""#),
            Some(BuildFingerprint::Etag("abc123".into()))
        );
        assert_eq!(parse_etag(r#""""#), None);
        assert_eq!(parse_etag("   "), None);
    }

    #[test]
    fn parses_loaded_page_and_remote_fingerprints() {
        assert_eq!(
            parse_loaded_page_fingerprint("nuxt:2daab5d3-7339-4031-8187-ba2b71ffc350"),
            Some(BuildFingerprint::NuxtBuildId(
                "2daab5d3-7339-4031-8187-ba2b71ffc350".into()
            ))
        );
        assert_eq!(
            parse_loaded_page_fingerprint("entry:/_nuxt/CVrdHIVy.js"),
            Some(BuildFingerprint::EntryAsset("/_nuxt/CVrdHIVy.js".into()))
        );
        assert_eq!(parse_loaded_page_fingerprint("nuxt:dev"), None);
        assert_eq!(parse_loaded_page_fingerprint(""), None);

        assert_eq!(
            parse_remote_fingerprint("manifest", Some("invalid"), Some(r#""etag-1""#)),
            Some(BuildFingerprint::Etag("etag-1".into()))
        );
        assert_eq!(
            parse_remote_fingerprint(
                "html",
                Some(r##"{"#entry":"/_nuxt/AbCd1234.js"}"##),
                Some(r#""etag-1""#)
            ),
            Some(BuildFingerprint::EntryAsset("/_nuxt/AbCd1234.js".into()))
        );
    }

    #[test]
    fn tracker_detects_new_deploy_and_avoids_false_positives() {
        let mut tracker = UpdateTracker::new();
        let v1 = BuildFingerprint::NuxtBuildId("build-1".into());
        let v2 = BuildFingerprint::NuxtBuildId("build-2".into());

        // 기준 지문이 없을 때 첫 원격 응답은 기준만 저장하고 새로고침하지 않는다.
        assert_eq!(
            tracker.evaluate_remote(v1.clone()),
            UpdateDecision::BaselineCaptured
        );
        assert_eq!(
            tracker.evaluate_remote(v1.clone()),
            UpdateDecision::UpToDate
        );
        assert_eq!(
            tracker.evaluate_remote(v2.clone()),
            UpdateDecision::UpdateAvailable { first_seen: true }
        );
        assert_eq!(
            tracker.evaluate_remote(v2.clone()),
            UpdateDecision::UpdateAvailable { first_seen: false }
        );
        let v3 = BuildFingerprint::NuxtBuildId("build-3".into());
        assert_eq!(
            tracker.evaluate_remote(v3),
            UpdateDecision::UpdateAvailable { first_seen: true }
        );

        // 보류 상태 기록 및 새 페이지 로드 후 초기화
        tracker.mark_deferred();
        assert!(tracker.is_deferred());
        tracker.record_loaded(v2.clone());
        assert!(!tracker.is_deferred());
        assert_eq!(
            tracker.evaluate_remote(v2.clone()),
            UpdateDecision::UpToDate
        );

        // 다른 종류의 폴백 지문(ETag)으로 바뀌어도 오탐 새로고침하지 않는다.
        let etag = BuildFingerprint::Etag("etag-fallback".into());
        assert_eq!(
            tracker.evaluate_remote(etag),
            UpdateDecision::BaselineCaptured
        );
    }

    #[test]
    fn tracker_throttles_auto_checks_but_allows_manual_force() {
        let mut tracker = UpdateTracker::new();
        let t0 = Instant::now();

        assert!(tracker.should_auto_check(t0));
        assert!(tracker.try_begin_check(t0, false));
        // 진행 중에는 수동이든 자동이든 중복 실행 차단
        assert!(!tracker.try_begin_check(t0, true));
        tracker.finish_check();

        // 60초 이내 자동 체크는 스로틀링
        let t30 = t0 + Duration::from_secs(30);
        assert!(!tracker.should_auto_check(t30));
        assert!(!tracker.try_begin_check(t30, false));

        // 수동 체크는 스로틀링을 무시하고 즉시 허용
        assert!(tracker.try_begin_check(t30, true));
        tracker.finish_check();

        // 마지막 체크(t30)로부터 60초 뒤 자동 체크 재개
        let t90 = t30 + MIN_AUTO_CHECK_INTERVAL;
        assert!(tracker.should_auto_check(t90));
        assert!(tracker.try_begin_check(t90, false));
    }
}
