#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod policy;
mod update;

#[cfg(target_os = "macos")]
use policy::resolve_deep_link_url;
use policy::{allows_attachment_download, destination, is_app, site_url, Destination};
#[cfg(target_os = "macos")]
use std::ffi::{c_char, c_void, CStr, CString};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::time::{Duration, Instant};
use tauri::menu::{MenuBuilder, MenuItem, SubmenuBuilder};
use tauri::webview::{DownloadEvent, NewWindowResponse, PageLoadEvent, PermissionResponse};
use tauri::{
    AppHandle, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use update::UpdateTracker;
#[cfg(target_os = "macos")]
use update::{
    parse_loaded_page_fingerprint, parse_remote_fingerprint, BuildFingerprint, UpdateDecision,
    DEFERRED_RELOAD_POLL_INTERVAL, PERIODIC_CHECK_INTERVAL,
};

static RECOVERY_DIALOG_OPEN: AtomicBool = AtomicBool::new(false);
#[cfg(target_os = "macos")]
static UPDATE_DIALOG_OPEN: AtomicBool = AtomicBool::new(false);

struct AppContext {
    site: Url,
    #[cfg(target_os = "macos")]
    local: bool,
    tracker: Arc<Mutex<UpdateTracker>>,
    last_open: Arc<Mutex<Option<Instant>>>,
}

#[cfg(target_os = "macos")]
type JsStringCallback = extern "C" fn(*mut c_void, *const c_char);

#[cfg(target_os = "macos")]
type JsStringBoxedFn = Box<dyn FnOnce(Option<String>) + Send>;

#[cfg(target_os = "macos")]
type RemoteFingerprintCallback =
    extern "C" fn(*mut c_void, *const c_char, *const c_char, *const c_char);

#[cfg(target_os = "macos")]
type RemoteFingerprintBoxedFn = Box<dyn FnOnce(Option<BuildFingerprint>) + Send>;

#[cfg(target_os = "macos")]
extern "C" {
    fn memo_mac_widget_bridge_start(site: *const c_char);
    fn memo_mac_activate_app();
    fn memo_mac_reload_ignoring_cache(web_view: *mut c_void);
    fn memo_mac_eval_js_string(
        web_view: *mut c_void,
        script: *const c_char,
        ctx: *mut c_void,
        callback: JsStringCallback,
    );
    fn memo_mac_fetch_remote_fingerprint(
        site: *const c_char,
        ctx: *mut c_void,
        callback: RemoteFingerprintCallback,
    );
}

#[cfg(target_os = "macos")]
fn start_mac_widget_bridge(site: &Url) {
    if let Ok(c_site) = CString::new(site.as_str()) {
        // SAFETY: `c_site` is a valid NUL-terminated UTF-8 C string for the duration of the call,
        // and the Swift `@_cdecl` entry point copies it immediately before returning.
        unsafe {
            memo_mac_widget_bridge_start(c_site.as_ptr());
        }
    }
}

#[cfg(target_os = "macos")]
fn activate_mac_app() {
    // SAFETY: `memo_mac_activate_app` takes no pointers and dispatches to the main thread.
    unsafe {
        memo_mac_activate_app();
    }
}

#[cfg(target_os = "macos")]
extern "C" fn js_string_trampoline(ctx: *mut c_void, raw: *const c_char) {
    if ctx.is_null() {
        return;
    }
    // SAFETY: `ctx` was created by `Box::into_raw` in `eval_js_string` and Swift invokes this callback exactly once.
    let callback = unsafe { Box::from_raw(ctx as *mut JsStringBoxedFn) };
    let value = if raw.is_null() {
        None
    } else {
        // SAFETY: `raw` is a valid NUL-terminated UTF-8 string for the duration of this callback.
        unsafe { CStr::from_ptr(raw) }
            .to_str()
            .ok()
            .map(ToOwned::to_owned)
    };
    callback(value);
}

#[cfg(target_os = "macos")]
fn eval_js_string(
    window: &WebviewWindow,
    script: &str,
    on_result: impl FnOnce(Option<String>) + Send + 'static,
) {
    let Ok(c_script) = CString::new(script) else {
        on_result(None);
        return;
    };
    let slot: Arc<Mutex<Option<JsStringBoxedFn>>> = Arc::new(Mutex::new(Some(Box::new(on_result))));
    let slot_for_closure = slot.clone();
    let submitted = window.with_webview(move |webview| {
        let Some(callback) = slot_for_closure.lock().ok().and_then(|mut s| s.take()) else {
            return;
        };
        let ctx = Box::into_raw(Box::new(callback)) as *mut c_void;
        // SAFETY: `webview.inner()` is a valid `WKWebView` pointer on the main thread, `c_script` is valid
        // for the synchronous call (copied by Swift), and `ctx` is reclaimed once in `js_string_trampoline`.
        unsafe {
            memo_mac_eval_js_string(
                webview.inner(),
                c_script.as_ptr(),
                ctx,
                js_string_trampoline,
            );
        }
    });
    if submitted.is_err() {
        if let Some(callback) = slot.lock().ok().and_then(|mut s| s.take()) {
            callback(None);
        }
    }
}

#[cfg(target_os = "macos")]
extern "C" fn remote_fingerprint_trampoline(
    ctx: *mut c_void,
    raw_kind: *const c_char,
    raw_body: *const c_char,
    raw_etag: *const c_char,
) {
    if ctx.is_null() {
        return;
    }
    // SAFETY: `ctx` was created by `Box::into_raw` in `fetch_remote_fingerprint` and Swift invokes this callback once.
    let callback = unsafe { Box::from_raw(ctx as *mut RemoteFingerprintBoxedFn) };
    let fingerprint = if raw_kind.is_null() {
        None
    } else {
        // SAFETY: non-null pointers are valid NUL-terminated UTF-8 strings for the duration of this callback.
        let kind = unsafe { CStr::from_ptr(raw_kind) }.to_str().ok();
        let body = (!raw_body.is_null())
            .then(|| unsafe { CStr::from_ptr(raw_body) }.to_str().ok())
            .flatten();
        let etag = (!raw_etag.is_null())
            .then(|| unsafe { CStr::from_ptr(raw_etag) }.to_str().ok())
            .flatten();
        kind.and_then(|k| parse_remote_fingerprint(k, body, etag))
    };
    callback(fingerprint);
}

#[cfg(target_os = "macos")]
fn fetch_remote_fingerprint(
    site: &Url,
    on_result: impl FnOnce(Option<BuildFingerprint>) + Send + 'static,
) {
    let Ok(c_site) = CString::new(site.as_str()) else {
        on_result(None);
        return;
    };
    let boxed: Box<RemoteFingerprintBoxedFn> = Box::new(Box::new(on_result));
    let ctx = Box::into_raw(boxed) as *mut c_void;
    // SAFETY: `c_site` is copied immediately by Swift, and `ctx` is reclaimed once in `remote_fingerprint_trampoline`.
    unsafe {
        memo_mac_fetch_remote_fingerprint(c_site.as_ptr(), ctx, remote_fingerprint_trampoline);
    }
}

// 외부 링크 반복 클릭으로 브라우저 창이 쌓이지 않게 한다. 주소/토큰은 로그에 남기지 않는다.
fn open_external(url: &Url, last_open: &Mutex<Option<Instant>>) {
    let Ok(mut last) = last_open.lock() else {
        return;
    };
    if last.is_some_and(|time| time.elapsed() < Duration::from_millis(800)) {
        return;
    }
    *last = Some(Instant::now());
    if open::that_detached(url.as_str()).is_err() {
        eprintln!("외부 링크를 열지 못했습니다");
    }
}

fn reload_window_normal(window: &WebviewWindow) {
    let _ = window.eval("window.location.reload()");
}

fn reload_window_ignoring_cache(window: &WebviewWindow, tracker: &Arc<Mutex<UpdateTracker>>) {
    if let Ok(mut guard) = tracker.lock() {
        guard.reset_for_reload();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = window.with_webview(|webview| {
            // SAFETY: `webview.inner()` is a valid `WKWebView` pointer on the main thread.
            unsafe {
                memo_mac_reload_ignoring_cache(webview.inner());
            }
        });
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = window.eval("window.location.reload()");
    }
}

#[cfg(target_os = "macos")]
fn capture_loaded_fingerprint(window: &WebviewWindow, tracker: Arc<Mutex<UpdateTracker>>) {
    eval_js_string(
        window,
        "window.__memoDesktop?.getBuildFingerprint?.() ?? ''",
        move |raw| {
            let Some(fp) = raw.as_deref().and_then(parse_loaded_page_fingerprint) else {
                return;
            };
            if let Ok(mut guard) = tracker.lock() {
                guard.record_loaded(fp);
            }
        },
    );
}

#[cfg(target_os = "macos")]
fn show_info_dialog(app: &AppHandle, window: &WebviewWindow, message: &str) {
    if UPDATE_DIALOG_OPEN.swap(true, Ordering::SeqCst) {
        return;
    }
    app.dialog()
        .message(message)
        .parent(window)
        .title("Memo")
        .buttons(MessageDialogButtons::Ok)
        .show(|_| {
            UPDATE_DIALOG_OPEN.store(false, Ordering::SeqCst);
        });
}

#[cfg(target_os = "macos")]
fn trigger_update_check(app: &AppHandle, manual: bool) {
    let state = app.state::<AppContext>();
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let on_memo = window
        .url()
        .is_ok_and(|url| destination(&state.site, &url) == Destination::Memo);
    if !on_memo {
        if manual {
            show_info_dialog(
                app,
                &window,
                "메모 화면에 연결된 뒤에 업데이트를 확인할 수 있습니다.",
            );
        }
        return;
    }

    let can_begin = state
        .tracker
        .lock()
        .is_ok_and(|mut guard| guard.try_begin_check(Instant::now(), manual));
    if !can_begin {
        return;
    }

    let app_handle = app.clone();
    let site = state.site.clone();
    let tracker = state.tracker.clone();

    // 로드 직후 지연 스크립트가 실행된 경우에도 최신 로드 지문을 먼저 확보한 뒤 원격과 비교한다.
    eval_js_string(
        &window,
        "window.__memoDesktop?.getBuildFingerprint?.() ?? ''",
        move |loaded_raw| {
            if let Some(fp) = loaded_raw
                .as_deref()
                .and_then(parse_loaded_page_fingerprint)
            {
                if let Ok(mut guard) = tracker.lock() {
                    guard.record_loaded_if_missing(fp);
                }
            }

            let tracker_for_fetch = tracker.clone();
            fetch_remote_fingerprint(&site, move |remote| {
                let Some(remote_fp) = remote else {
                    if let Ok(mut guard) = tracker_for_fetch.lock() {
                        guard.finish_check();
                    }
                    if manual {
                        if let Some(win) = app_handle.get_webview_window("main") {
                            show_info_dialog(
                                &app_handle,
                                &win,
                                "업데이트를 확인할 수 없습니다. 네트워크 연결을 확인해 주세요.",
                            );
                        }
                    }
                    return;
                };

                let decision = match tracker_for_fetch.lock() {
                    Ok(mut guard) => {
                        guard.finish_check();
                        guard.evaluate_remote(remote_fp)
                    }
                    Err(_) => return,
                };

                let Some(win) = app_handle.get_webview_window("main") else {
                    return;
                };

                match decision {
                    UpdateDecision::BaselineCaptured | UpdateDecision::UpToDate => {
                        if manual {
                            show_info_dialog(&app_handle, &win, "현재 최신 버전을 사용 중입니다.");
                        }
                    }
                    UpdateDecision::UpdateAvailable { first_seen } => {
                        if first_seen {
                            let _ = win.eval("window.__memoDesktop?.resetUpdateNotice?.()");
                        }
                        handle_update_available(&app_handle, &win, tracker_for_fetch, manual);
                    }
                }
            });
        },
    );
}

#[cfg(target_os = "macos")]
fn handle_update_available(
    app: &AppHandle,
    window: &WebviewWindow,
    tracker: Arc<Mutex<UpdateTracker>>,
    manual: bool,
) {
    let app_handle = app.clone();
    let win_clone = window.clone();
    eval_js_string(
        window,
        "window.__memoDesktop?.getReloadReadiness?.() ?? 'dirty'",
        move |readiness| {
            let state = readiness.as_deref().unwrap_or("dirty");
            match state {
                "clean" => {
                    reload_window_ignoring_cache(&win_clone, &tracker);
                }
                "dismissed" if !manual => {
                    if let Ok(mut guard) = tracker.lock() {
                        guard.clear_deferred();
                    }
                }
                _ => {
                    if let Ok(mut guard) = tracker.lock() {
                        guard.mark_deferred();
                    }
                    if manual {
                        if UPDATE_DIALOG_OPEN.swap(true, Ordering::SeqCst) {
                            return;
                        }
                        let dialog_win = win_clone.clone();
                        let dialog_tracker = tracker.clone();
                        app_handle
                            .dialog()
                            .message(
                                "새 버전이 배포되었습니다. 저장되지 않은 변경 사항이 있어 자동 새로고침을 보류했습니다. 지금 새로고침할까요?",
                            )
                            .parent(&win_clone)
                            .title("Memo")
                            .buttons(MessageDialogButtons::OkCancelCustom(
                                "새로고침".into(),
                                "나중에".into(),
                            ))
                            .show(move |confirmed| {
                                UPDATE_DIALOG_OPEN.store(false, Ordering::SeqCst);
                                if confirmed {
                                    reload_window_ignoring_cache(&dialog_win, &dialog_tracker);
                                } else {
                                    let _ = dialog_win.eval(
                                        "window.__memoDesktop?.resetUpdateNotice?.(); window.__memoDesktop?.showUpdateNotice?.()",
                                    );
                                }
                            });
                    } else {
                        let _ = win_clone.eval("window.__memoDesktop?.showUpdateNotice?.()");
                    }
                }
            }
        },
    );
}

#[cfg(target_os = "macos")]
fn poll_deferred_reload(app: &AppHandle) {
    let state = app.state::<AppContext>();
    let deferred = state.tracker.lock().is_ok_and(|guard| guard.is_deferred());
    if !deferred {
        return;
    }

    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let on_memo = window
        .url()
        .is_ok_and(|url| destination(&state.site, &url) == Destination::Memo);
    if !on_memo {
        return;
    }

    let tracker = state.tracker.clone();
    let win_clone = window.clone();
    eval_js_string(
        &window,
        "window.__memoDesktop?.getReloadReadiness?.() ?? 'dirty'",
        move |readiness| match readiness.as_deref() {
            Some("clean") => {
                reload_window_ignoring_cache(&win_clone, &tracker);
            }
            Some("dismissed") => {
                if let Ok(mut guard) = tracker.lock() {
                    guard.clear_deferred();
                }
            }
            _ => {}
        },
    );
}

#[cfg(target_os = "macos")]
fn start_update_scheduler(app: AppHandle) {
    std::thread::spawn(move || {
        // 초기 로드 직후 디스크 캐시로 옛 번들이 열렸더라도 조용히 최신 배포를 확인한다.
        std::thread::sleep(Duration::from_secs(5));
        let initial_handle = app.clone();
        let _ = app.run_on_main_thread(move || trigger_update_check(&initial_handle, false));

        let mut last_periodic = Instant::now();
        loop {
            std::thread::sleep(DEFERRED_RELOAD_POLL_INTERVAL);
            let poll_handle = app.clone();
            let _ = app.run_on_main_thread(move || poll_deferred_reload(&poll_handle));

            if last_periodic.elapsed() >= PERIODIC_CHECK_INTERVAL {
                last_periodic = Instant::now();
                let check_handle = app.clone();
                let _ = app.run_on_main_thread(move || trigger_update_check(&check_handle, false));
            }
        }
    });
}

fn build_main_window(
    app: &AppHandle,
    site: &Url,
    local: bool,
    initial_url: Url,
    tracker: Arc<Mutex<UpdateTracker>>,
    last_open: Arc<Mutex<Option<Instant>>>,
) -> tauri::Result<WebviewWindow> {
    // 원격 화면에는 네이티브 API를 주입하지 않는다. 연결 주소와 HTTP 캐시 정책·읽기 전용 DOM 헬퍼만 설정한다.
    let script = include_str!("../../frontend/bootstrap.js")
        .replace("__MEMO_SITE__", &format!("{:?}", site.as_str()));
    let nav_site = site.clone();
    let popup_site = site.clone();
    let download_site = site.clone();
    let load_site = site.clone();
    let nav_last = last_open.clone();
    let handle = app.clone();
    let load_tracker = tracker.clone();
    let focus_handle = app.clone();

    let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(initial_url))
        .title(if local {
            "Memo — 로컬 테스트"
        } else {
            "Memo"
        })
        .inner_size(1280.0, 860.0)
        .min_inner_size(800.0, 600.0)
        .initialization_script(&script)
        .on_navigation(move |url| match destination(&nav_site, url) {
            Destination::App | Destination::Memo => true,
            Destination::External => {
                open_external(url, &nav_last);
                false
            }
            Destination::Blocked => false,
        })
        .on_new_window(move |url, _| {
            match destination(&popup_site, &url) {
                Destination::Memo => {
                    if let Some(window) = handle.get_webview_window("main") {
                        let _ = window.navigate(url);
                    }
                }
                Destination::External => open_external(&url, &last_open),
                Destination::App | Destination::Blocked => {}
            }
            NewWindowResponse::Deny
        })
        .on_download(move |_, event| {
            matches!(event, DownloadEvent::Requested { url, .. } if allows_attachment_download(&download_site, &url))
        })
        .on_page_load(move |window, payload| {
            if payload.event() == PageLoadEvent::Finished
                && destination(&load_site, payload.url()) == Destination::Memo
            {
                #[cfg(target_os = "macos")]
                capture_loaded_fingerprint(&window, load_tracker.clone());
                #[cfg(not(target_os = "macos"))]
                let _ = (&window, &load_tracker);
            }
        })
        .on_permission_request(|_, _| PermissionResponse::Deny)
        .disable_drag_drop_handler()
        .build()?;

    window.on_window_event(move |event| {
        if let WindowEvent::Focused(true) = event {
            #[cfg(target_os = "macos")]
            trigger_update_check(&focus_handle, false);
            #[cfg(not(target_os = "macos"))]
            let _ = &focus_handle;
        }
    });

    Ok(window)
}

#[cfg(target_os = "macos")]
fn handle_deep_links(app_handle: &AppHandle, urls: &[Url]) {
    let state = app_handle.state::<AppContext>();
    let allowed_scheme = app_handle.config().identifier.as_str();
    let Some(target) = urls
        .iter()
        .find_map(|url| resolve_deep_link_url(&state.site, url, allowed_scheme))
    else {
        return;
    };

    activate_mac_app();

    if let Some(window) = app_handle.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        let _ = window.navigate(target);
    } else if let Ok(window) = build_main_window(
        app_handle,
        &state.site,
        state.local,
        target,
        state.tracker.clone(),
        state.last_open.clone(),
    ) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn main() {
    let local = cfg!(debug_assertions) || cfg!(feature = "local-test");
    let site = site_url(local, option_env!("MEMO_DESKTOP_DEV_URL"))
        .expect("Memo 개발 서버 설정을 확인하세요");
    let setup_site = site.clone();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(move |app| {
            let tracker = Arc::new(Mutex::new(UpdateTracker::new()));
            let last_open = Arc::new(Mutex::new(None));
            app.manage(AppContext {
                site: setup_site.clone(),
                #[cfg(target_os = "macos")]
                local,
                tracker: tracker.clone(),
                last_open: last_open.clone(),
            });

            let check_updates =
                MenuItem::with_id(app, "check-updates", "업데이트 확인…", true, None::<&str>)?;
            let reload = MenuItem::with_id(app, "reload", "새로고침", true, Some("CmdOrCtrl+R"))?;
            let hard_reload = MenuItem::with_id(
                app,
                "hard-reload",
                "캐시 비우고 새로고침",
                true,
                Some("CmdOrCtrl+Shift+R"),
            )?;
            let connect = MenuItem::with_id(
                app,
                "connect",
                "연결 화면…",
                true,
                Some("CmdOrCtrl+Shift+L"),
            )?;
            let back = MenuItem::with_id(app, "back", "뒤로", true, Some("CmdOrCtrl+["))?;

            let app_menu = SubmenuBuilder::new(app, "Memo")
                .about(None)
                .separator()
                .item(&check_updates)
                .separator()
                .hide()
                .hide_others()
                .show_all()
                .separator()
                .quit()
                .build()?;
            let edit = SubmenuBuilder::new(app, "편집")
                .undo()
                .redo()
                .separator()
                .cut()
                .copy()
                .paste()
                .select_all()
                .build()?;
            let view = SubmenuBuilder::new(app, "보기")
                .item(&reload)
                .item(&hard_reload)
                .build()?;
            let go = SubmenuBuilder::new(app, "이동")
                .item(&back)
                .item(&connect)
                .build()?;
            let window_menu = SubmenuBuilder::new(app, "창")
                .minimize()
                .close_window()
                .build()?;
            app.set_menu(
                MenuBuilder::new(app)
                    .items(&[&app_menu, &edit, &view, &go, &window_menu])
                    .build()?,
            )?;

            build_main_window(
                app.handle(),
                &setup_site,
                local,
                setup_site.clone(),
                tracker,
                last_open,
            )?;

            #[cfg(target_os = "macos")]
            {
                start_mac_widget_bridge(&setup_site);
                start_update_scheduler(app.handle().clone());
            }

            Ok(())
        })
        .on_menu_event(|app, event| {
            let Some(window) = app.get_webview_window("main") else {
                return;
            };
            match event.id().as_ref() {
                "check-updates" => {
                    #[cfg(target_os = "macos")]
                    trigger_update_check(app, true);
                    #[cfg(not(target_os = "macos"))]
                    reload_window_normal(&window);
                }
                "reload" => {
                    reload_window_normal(&window);
                }
                "hard-reload" => {
                    let state = app.state::<AppContext>();
                    reload_window_ignoring_cache(&window, &state.tracker);
                }
                "back" => {
                    let _ = window.eval("history.back()");
                }
                "connect" => {
                    #[cfg(target_os = "windows")]
                    let local_url = "http://tauri.localhost/index.html";
                    #[cfg(not(target_os = "windows"))]
                    let local_url = "tauri://localhost/index.html";
                    if window.url().is_ok_and(|url| is_app(&url)) {
                        let _ = window.navigate(local_url.parse().expect("local URL"));
                    } else {
                        // WKWebView의 JS confirm 구현에 기대지 않고 Rust에서만 확인창을 연다.
                        if RECOVERY_DIALOG_OPEN.swap(true, Ordering::SeqCst) {
                            return;
                        }
                        app.dialog()
                            .message("연결 화면으로 이동할까요? 저장 상태를 확인해 주세요.")
                            .parent(&window)
                            .title("Memo")
                            .buttons(MessageDialogButtons::OkCancelCustom(
                                "이동".into(),
                                "취소".into(),
                            ))
                            .show(move |confirmed| {
                                RECOVERY_DIALOG_OPEN.store(false, Ordering::SeqCst);
                                if confirmed {
                                    let _ = window.navigate(local_url.parse().expect("local URL"));
                                }
                            });
                    }
                }
                _ => {}
            }
        })
        .build(tauri::generate_context!())
        .expect("Memo를 초기화하지 못했습니다");

    app.run(move |app_handle, event| {
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Opened { urls } = event {
            handle_deep_links(app_handle, &urls);
        }
        #[cfg(not(target_os = "macos"))]
        let _ = (app_handle, event);
    });
}
