use tauri::Url;

pub const PRODUCTION_URL: &str = "https://memo.jun-devlog.win/";

const MAX_NEW_FOLDER_LEN: usize = 500;
const MAX_NEW_TITLE_LEN: usize = 200;
const MAX_NEW_TEXT_LEN: usize = 200_000;

#[derive(Debug, PartialEq, Eq)]
pub enum Destination {
    App,
    Memo,
    External,
    Blocked,
}

pub fn site_url(dev: bool, value: Option<&str>) -> Result<Url, &'static str> {
    if !dev {
        return Url::parse(PRODUCTION_URL).map_err(|_| "invalid production URL");
    }
    let url = Url::parse(value.unwrap_or("http://localhost:4710/"))
        .map_err(|_| "개발 서버 URL 형식이 올바르지 않습니다")?;
    if !matches!(url.scheme(), "http" | "https")
        || !matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("개발 서버는 인증 정보·경로·쿼리 없는 loopback HTTP(S) 주소여야 합니다");
    }
    Ok(url)
}

pub fn is_app(url: &Url) -> bool {
    (url.scheme() == "tauri" && url.host_str() == Some("localhost"))
        || (url.scheme() == "http" && url.host_str() == Some("tauri.localhost"))
}

pub fn destination(site: &Url, url: &Url) -> Destination {
    if !url.username().is_empty() || url.password().is_some() {
        return Destination::Blocked;
    }
    if is_app(url) {
        return Destination::App;
    }
    if matches!(url.scheme(), "https" | "http") && url.origin() == site.origin() {
        return Destination::Memo;
    }
    if matches!(url.scheme(), "https" | "http" | "mailto") {
        return Destination::External;
    }
    Destination::Blocked
}

pub fn allows_attachment_download(site: &Url, url: &Url) -> bool {
    if destination(site, url) != Destination::Memo
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return false;
    }
    let Some(id) = url.path().strip_prefix("/api/attachments/") else {
        return false;
    };
    is_ulid(id)
}

pub fn resolve_deep_link_url(site: &Url, url: &Url, allowed_scheme: &str) -> Option<Url> {
    if allowed_scheme.is_empty()
        || !url.scheme().eq_ignore_ascii_case(allowed_scheme)
        || url.cannot_be_a_base()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || url.fragment().is_some()
    {
        return None;
    }

    let target = match url.host_str() {
        Some("new") if url.path().is_empty() || url.path() == "/" => {
            let mut target = site.join("/new").ok()?;
            if let Some(raw_query) = url.query() {
                let encoded = sanitize_new_memo_query(raw_query)?;
                if !encoded.is_empty() {
                    target.set_query(Some(&encoded));
                }
            }
            target
        }
        Some("todo") if url.path().is_empty() && url.query().is_none() => {
            site.join("/todo").ok()?
        }
        Some("calendar") if url.path().is_empty() && url.query().is_none() => {
            site.join("/calendar").ok()?
        }
        Some("search") if url.path().is_empty() && url.query().is_none() => {
            site.join("/?action=search").ok()?
        }
        Some("memo") if url.query().is_none() => {
            let segment = url.path().strip_prefix('/')?;
            if segment.is_empty() || segment.contains('/') {
                return None;
            }
            let id = percent_decode_utf8(segment, false)?;
            if !is_memo_id(&id) {
                return None;
            }
            let encoded = percent_encode_segment(&id);
            site.join(&format!("/m/{encoded}")).ok()?
        }
        _ => return None,
    };

    (destination(site, &target) == Destination::Memo).then_some(target)
}

fn sanitize_new_memo_query(raw_query: &str) -> Option<String> {
    if raw_query.is_empty() {
        return Some(String::new());
    }

    let mut pairs = Vec::new();
    for part in raw_query.split('&') {
        if part.is_empty() {
            return None;
        }
        let (raw_key, raw_value) = part.split_once('=')?;
        let key = percent_decode_utf8(raw_key, true)?;
        let (max_len, allow_multiline) = match key.as_str() {
            "folder" => (MAX_NEW_FOLDER_LEN, false),
            "title" => (MAX_NEW_TITLE_LEN, false),
            "text" | "content" | "body" => (MAX_NEW_TEXT_LEN, true),
            _ => return None,
        };

        let value = percent_decode_utf8(raw_value, true)?;
        if value.is_empty() {
            continue;
        }
        if value.chars().count() > max_len {
            return None;
        }
        let has_disallowed_control = if allow_multiline {
            value
                .chars()
                .any(|ch| ch.is_control() && !matches!(ch, '\n' | '\r' | '\t'))
        } else {
            value.chars().any(char::is_control)
        };
        if has_disallowed_control {
            return None;
        }

        pairs.push(format!("{key}={}", percent_encode_segment(&value)));
    }

    Some(pairs.join("&"))
}

fn is_ulid(id: &str) -> bool {
    id.len() == 26
        && id
            .bytes()
            .all(|byte| b"0123456789ABCDEFGHJKMNPQRSTVWXYZ".contains(&byte))
}

fn is_memo_id(id: &str) -> bool {
    if is_ulid(id) {
        return true;
    }
    // 가져온 마크다운 파일도 저장 전에는 p:<상대 경로>를 메모 ID로 쓴다.
    let Some(relative) = id.strip_prefix("p:") else {
        return false;
    };
    if !relative.to_ascii_lowercase().ends_with(".md")
        || id.contains('\\')
        || id.chars().any(char::is_control)
    {
        return false;
    }
    relative
        .split('/')
        .all(|segment| !segment.is_empty() && segment != "." && segment != "..")
}

fn percent_decode_utf8(input: &str, plus_as_space: bool) -> Option<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return None;
            }
            let hi = hex_value(bytes[i + 1])?;
            let lo = hex_value(bytes[i + 2])?;
            out.push((hi << 4) | lo);
            i += 3;
        } else if plus_as_space && bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

fn percent_encode_segment(input: &str) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~') {
            out.push(byte as char);
        } else {
            out.push('%');
            out.push(HEX[(byte >> 4) as usize] as char);
            out.push(HEX[(byte & 0x0F) as usize] as char);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn release_ignores_server_override() {
        assert_eq!(
            site_url(false, Some("http://evil.test")).unwrap().as_str(),
            PRODUCTION_URL
        );
    }

    #[test]
    fn dev_only_accepts_loopback_origin() {
        for good in [
            "http://localhost:4710",
            "http://127.0.0.1:4710/",
            "https://[::1]:4710/",
        ] {
            assert!(site_url(true, Some(good)).is_ok(), "{good}");
        }
        for bad in [
            "https://memo.jun-devlog.win",
            "http://localhost.evil.test",
            "http://127.0.0.2",
            "file:///etc/passwd",
            "http://user@localhost/",
            "http://localhost/path",
            "http://localhost/?x=1",
            "http://localhost/#x",
        ] {
            assert!(site_url(true, Some(bad)).is_err(), "{bad}");
        }
    }

    #[test]
    fn navigations_have_exact_origin_and_scheme_boundaries() {
        let site = site_url(false, None).unwrap();
        for (value, expected) in [
            (
                "https://memo.jun-devlog.win/m/abc?x=1#heading",
                Destination::Memo,
            ),
            ("https://memo.jun-devlog.win:444/", Destination::External),
            ("http://memo.jun-devlog.win/", Destination::External),
            (
                "https://memo.jun-devlog.win.evil.test/",
                Destination::External,
            ),
            (
                "https://memo.jun-devlog.win@evil.test/",
                Destination::Blocked,
            ),
            ("https://example.com", Destination::External),
            ("mailto:hello@example.com", Destination::External),
            ("tauri://localhost/index.html", Destination::App),
            ("http://tauri.localhost/index.html", Destination::App),
            ("https://tauri.localhost/", Destination::External),
            ("tauri://evil.test/", Destination::Blocked),
            ("javascript:alert(1)", Destination::Blocked),
            ("file:///etc/passwd", Destination::Blocked),
            ("data:text/html,test", Destination::Blocked),
            ("blob:https://memo.jun-devlog.win/abc", Destination::Blocked),
            ("about:blank", Destination::Blocked),
            ("memo://open", Destination::Blocked),
            ("win.jundevlog.memo.desktop://todo", Destination::Blocked),
        ] {
            assert_eq!(
                destination(&site, &Url::parse(value).unwrap()),
                expected,
                "{value}"
            );
        }
    }

    #[test]
    fn downloads_require_a_same_origin_attachment_address() {
        let site = site_url(true, Some("http://127.0.0.1:4747")).unwrap();
        let id = "01JME2GHXJ5MDJFK0RQ1S0Y8K7";
        assert!(allows_attachment_download(
            &site,
            &site.join(&format!("/api/attachments/{id}")).unwrap()
        ));
        for url in [
            format!("http://127.0.0.1:4748/api/attachments/{id}"),
            format!("http://someone@127.0.0.1:4747/api/attachments/{id}"),
            format!("https://example.com/api/attachments/{id}"),
            format!("http://127.0.0.1:4747/api/attachments/{id}/file"),
            format!("http://127.0.0.1:4747/api/attachments/{id}?name=file"),
            format!("http://127.0.0.1:4747/api/attachments/{id}#file"),
            format!("http://127.0.0.1:4747/api/originals/assets/{id}.jpg"),
            "http://127.0.0.1:4747/api/attachments/invalid".into(),
        ] {
            assert!(!allows_attachment_download(
                &site,
                &Url::parse(&url).unwrap()
            ));
        }
    }

    #[test]
    fn deep_link_urls_route_widget_and_launcher_actions_safely() {
        let site = site_url(false, None).unwrap();
        let scheme = "win.jundevlog.memo.desktop";
        let memo = "01K7X3TPHRS5WTGX7WV7KZ6TNM";

        for (input, expected) in [
            (
                format!("{scheme}://new"),
                "https://memo.jun-devlog.win/new".to_string(),
            ),
            (
                format!("{scheme}://new/"),
                "https://memo.jun-devlog.win/new".to_string(),
            ),
            (
                format!("{scheme}://new?"),
                "https://memo.jun-devlog.win/new".to_string(),
            ),
            (
                format!("{scheme}://new?folder=%ED%95%A0%20%EC%9D%BC"),
                "https://memo.jun-devlog.win/new?folder=%ED%95%A0%20%EC%9D%BC".to_string(),
            ),
            (
                format!("{scheme}://new?folder=%ED%95%A0+%EC%9D%BC"),
                "https://memo.jun-devlog.win/new?folder=%ED%95%A0%20%EC%9D%BC".to_string(),
            ),
            (
                format!("{scheme}://new?folder=할 일"),
                "https://memo.jun-devlog.win/new?folder=%ED%95%A0%20%EC%9D%BC".to_string(),
            ),
            (
                format!(
                    "{scheme}://new?folder=%EC%97%85%EB%AC%B4%2F%ED%9A%8C%EC%9D%98&title=%EC%98%A4%EB%8A%98&text=%EC%B2%AB%20%EC%A4%84%0A%EB%91%98%EC%A7%B8%20%EC%A4%84"
                ),
                "https://memo.jun-devlog.win/new?folder=%EC%97%85%EB%AC%B4%2F%ED%9A%8C%EC%9D%98&title=%EC%98%A4%EB%8A%98&text=%EC%B2%AB%20%EC%A4%84%0A%EB%91%98%EC%A7%B8%20%EC%A4%84".to_string(),
            ),
            (
                format!("{scheme}://new?text=C%2B%2B%20memo&folder="),
                "https://memo.jun-devlog.win/new?text=C%2B%2B%20memo".to_string(),
            ),
            (
                format!("{scheme}://new?content=hello&body=world"),
                "https://memo.jun-devlog.win/new?content=hello&body=world".to_string(),
            ),
            (
                format!("{scheme}://todo"),
                "https://memo.jun-devlog.win/todo".to_string(),
            ),
            (
                format!("{scheme}://calendar"),
                "https://memo.jun-devlog.win/calendar".to_string(),
            ),
            (
                format!("{scheme}://search"),
                "https://memo.jun-devlog.win/?action=search".to_string(),
            ),
            (
                format!("{scheme}://memo/{memo}"),
                format!("https://memo.jun-devlog.win/m/{memo}"),
            ),
            (
                format!("{scheme}://memo/p%3A%ED%95%A0%20%EC%9D%BC%2Ffixture.md"),
                "https://memo.jun-devlog.win/m/p%3A%ED%95%A0%20%EC%9D%BC%2Ffixture.md".to_string(),
            ),
        ] {
            assert_eq!(
                resolve_deep_link_url(&site, &Url::parse(&input).unwrap(), scheme)
                    .map(|u| u.to_string()),
                Some(expected),
                "{input}"
            );
        }

        let local_site = site_url(true, Some("http://localhost:4710/")).unwrap();
        let local_scheme = "win.jundevlog.memo.desktop.local-test";
        assert_eq!(
            resolve_deep_link_url(
                &local_site,
                &Url::parse(&format!("{local_scheme}://todo")).unwrap(),
                local_scheme
            )
            .map(|u| u.to_string()),
            Some("http://localhost:4710/todo".into())
        );
        assert_eq!(
            resolve_deep_link_url(
                &local_site,
                &Url::parse(&format!(
                    "{local_scheme}://new?folder=%ED%95%A0%20%EC%9D%BC"
                ))
                .unwrap(),
                local_scheme
            )
            .map(|u| u.to_string()),
            Some("http://localhost:4710/new?folder=%ED%95%A0%20%EC%9D%BC".into())
        );

        for blocked in [
            format!("{scheme}://new/extra"),
            format!("{scheme}://new/https://evil.test"),
            format!("{scheme}://new?next=https://evil.test"),
            format!("{scheme}://new?redirect=/login"),
            format!("{scheme}://new?folder=%ZZ"),
            format!("{scheme}://new?folder=foo%0Abar"),
            format!("{scheme}://new?title=foo%00bar"),
            format!("{scheme}://new?text=foo%00bar"),
            format!("{scheme}://new?&&"),
            format!("{scheme}://new?folder"),
            format!("{scheme}://new#hash"),
            format!("{scheme}://user@new"),
            format!("{scheme}://new:443"),
            format!("{scheme}://todo/"),
            format!("{scheme}://todo?next=/login"),
            format!("{scheme}://todo#hash"),
            format!("{scheme}://user@todo"),
            format!("{scheme}://todo:443"),
            format!("{scheme}://calendar/"),
            format!("{scheme}://calendar?date=2026-01-01"),
            format!("{scheme}://calendar#hash"),
            format!("{scheme}://search/"),
            format!("{scheme}://search?q=secret"),
            format!("{scheme}://search#hash"),
            format!("{scheme}://memo/"),
            format!("{scheme}://memo/not-a-ulid"),
            format!("{scheme}://memo/{memo}/extra"),
            format!("{scheme}://memo/.."),
            format!("{scheme}://memo/foo/{memo}"),
            format!("{scheme}://memo/p%3A..%2Ffixture.md"),
            format!("{scheme}://memo/p%3A%2E%2E%2Ffixture.md"),
            format!("{scheme}://memo/p%3Afoo%2F..%2Ffixture.md"),
            format!("{scheme}://memo/p%3A.%2Ffixture.md"),
            format!("{scheme}://memo/p%3A%2Ffixture.md"),
            format!("{scheme}://memo/p%3Afoo%5Cbar.md"),
            format!("{scheme}://memo/p%3Afoo%0Abar.md"),
            format!("{scheme}://memo/p%3Afixture.txt"),
            format!("{scheme}://memo/%ZZ"),
            format!("{scheme}://evil.test/new"),
            format!("{scheme}://other/{memo}"),
            "https://todo".into(),
            "https://memo.jun-devlog.win/new".into(),
            "win.jundevlog.memo.desktop.local-test://todo".into(),
            "win.jundevlog.memo://todo".into(),
            format!("{scheme}:todo"),
            format!("{scheme}:new"),
        ] {
            assert_eq!(
                resolve_deep_link_url(&site, &Url::parse(&blocked).unwrap(), scheme),
                None,
                "{blocked}"
            );
        }
    }
}
