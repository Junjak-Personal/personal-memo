import AppKit
import Foundation
import MemoTodoWidgetCore
import WebKit

private final class UpdateFetchNoRedirects: NSObject, URLSessionTaskDelegate, Sendable {
  func urlSession(
    _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }
}

private enum MacUpdateFetcher {
  private static let maxBodyBytes = 256 * 1024
  private static let session: URLSession = {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.httpCookieStorage = nil
    configuration.httpShouldSetCookies = false
    configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
    configuration.timeoutIntervalForRequest = 8
    configuration.timeoutIntervalForResource = 12
    return URLSession(
      configuration: configuration,
      delegate: UpdateFetchNoRedirects(),
      delegateQueue: nil
    )
  }()

  static func fetchRemote(
    site: String,
    completion: @escaping @Sendable (String?, String?, String?) -> Void
  ) {
    guard let base = URL(string: site),
          let scheme = base.scheme,
          scheme == "https" || scheme == "http",
          base.host != nil
    else {
      completion(nil, nil, nil)
      return
    }

    Task.detached {
      if let result = await fetchManifest(base: base) {
        completion("manifest", result.body, result.etag)
        return
      }
      if let result = await fetchRootHtml(base: base) {
        completion("html", result.body, result.etag)
        return
      }
      completion(nil, nil, nil)
    }
  }

  private static func fetchManifest(base: URL) async -> (body: String, etag: String?)? {
    guard var components = URLComponents(url: base, resolvingAgainstBaseURL: false) else {
      return nil
    }
    components.path = "/_nuxt/builds/latest.json"
    let nonce = String(Int64(Date().timeIntervalSince1970 * 1000))
    components.queryItems = [URLQueryItem(name: "_", value: nonce)]
    components.fragment = nil
    guard let url = components.url else { return nil }
    return await performGet(url: url)
  }

  private static func fetchRootHtml(base: URL) async -> (body: String, etag: String?)? {
    guard var components = URLComponents(url: base, resolvingAgainstBaseURL: false) else {
      return nil
    }
    components.path = "/"
    components.query = nil
    components.fragment = nil
    guard let url = components.url else { return nil }
    return await performGet(url: url)
  }

  private static func performGet(url: URL) async -> (body: String, etag: String?)? {
    var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 8)
    request.httpMethod = "GET"
    request.setValue("no-cache", forHTTPHeaderField: "Cache-Control")
    do {
      let (data, response) = try await session.data(for: request)
      guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
        return nil
      }
      let slice = data.prefix(maxBodyBytes)
      guard let body = String(data: slice, encoding: .utf8), !body.isEmpty else {
        return nil
      }
      let etag = http.value(forHTTPHeaderField: "ETag")
      return (body, etag)
    } catch {
      return nil
    }
  }
}

@MainActor
private final class MacWidgetBridge {
  static let shared = MacWidgetBridge()

  private let fetcher = MemoTodoFetcher()
  private var observers: [NSObjectProtocol] = []
  private var refreshTimer: Timer?

  func start(site: String) {
    fetcher.configure(site: site)
    guard fetcher.isConfigured else { return }

    if observers.isEmpty {
      let center = NotificationCenter.default
      observers.append(
        center.addObserver(
          forName: NSApplication.didBecomeActiveNotification,
          object: nil,
          queue: .main
        ) { [weak self] _ in
          MainActor.assumeIsolated {
            self?.fetcher.refresh()
          }
        }
      )
      observers.append(
        center.addObserver(
          forName: NSApplication.didResignActiveNotification,
          object: nil,
          queue: .main
        ) { [weak self] _ in
          MainActor.assumeIsolated {
            self?.fetcher.refresh()
          }
        }
      )
      observers.append(
        center.addObserver(
          forName: NSApplication.willTerminateNotification,
          object: nil,
          queue: .main
        ) { [weak self] _ in
          MainActor.assumeIsolated {
            self?.refreshTimer?.invalidate()
            self?.refreshTimer = nil
            self?.fetcher.refresh()
          }
        }
      )
    }

    if refreshTimer == nil {
      let timer = Timer(timeInterval: 15 * 60, repeats: true) { [weak self] _ in
        MainActor.assumeIsolated {
          self?.fetcher.refresh()
        }
      }
      timer.tolerance = 60
      RunLoop.main.add(timer, forMode: .common)
      refreshTimer = timer
    }
  }
}

@_cdecl("memo_mac_widget_bridge_start")
public func memo_mac_widget_bridge_start(_ rawSite: UnsafePointer<CChar>?) {
  guard let rawSite else { return }
  let site = String(cString: rawSite)
  if Thread.isMainThread {
    MainActor.assumeIsolated {
      MacWidgetBridge.shared.start(site: site)
    }
  } else {
    DispatchQueue.main.async {
      MacWidgetBridge.shared.start(site: site)
    }
  }
}

@_cdecl("memo_mac_activate_app")
public func memo_mac_activate_app() {
  let run: @MainActor () -> Void = {
    NSApplication.shared.unhide(nil)
    NSApplication.shared.activate(ignoringOtherApps: true)
  }
  if Thread.isMainThread {
    MainActor.assumeIsolated { run() }
  } else {
    DispatchQueue.main.async { run() }
  }
}

/// 로그인 쿠키·localStorage(오프라인 초안)는 보존하고 HTTP 디스크·메모리·Fetch 캐시만 비운 뒤 원본에서 다시 불러온다.
@_cdecl("memo_mac_reload_ignoring_cache")
public func memo_mac_reload_ignoring_cache(_ rawWebView: UnsafeMutableRawPointer?) {
  guard let rawWebView else { return }
  let run: @MainActor () -> Void = {
    let webView = Unmanaged<WKWebView>.fromOpaque(rawWebView).takeUnretainedValue()
    let cacheTypes: Set<String> = [
      WKWebsiteDataTypeDiskCache,
      WKWebsiteDataTypeMemoryCache,
      WKWebsiteDataTypeFetchCache,
      WKWebsiteDataTypeOfflineWebApplicationCache,
    ]
    WKWebsiteDataStore.default().removeData(ofTypes: cacheTypes, modifiedSince: .distantPast) {
      webView.reloadFromOrigin()
    }
  }
  if Thread.isMainThread {
    MainActor.assumeIsolated { run() }
  } else {
    DispatchQueue.main.async { run() }
  }
}

public typealias MemoJsStringCallback = @convention(c) (UnsafeMutableRawPointer?, UnsafePointer<CChar>?) -> Void

@_cdecl("memo_mac_eval_js_string")
public func memo_mac_eval_js_string(
  _ rawWebView: UnsafeMutableRawPointer?,
  _ rawScript: UnsafePointer<CChar>?,
  _ ctx: UnsafeMutableRawPointer?,
  _ callback: MemoJsStringCallback?
) {
  guard let callback else { return }
  guard let rawWebView, let rawScript else {
    callback(ctx, nil)
    return
  }
  let script = String(cString: rawScript)
  let run: @MainActor () -> Void = {
    let webView = Unmanaged<WKWebView>.fromOpaque(rawWebView).takeUnretainedValue()
    webView.evaluateJavaScript(script) { result, error in
      guard error == nil, let text = result as? String else {
        callback(ctx, nil)
        return
      }
      text.withCString { cStr in
        callback(ctx, cStr)
      }
    }
  }
  if Thread.isMainThread {
    MainActor.assumeIsolated { run() }
  } else {
    DispatchQueue.main.async { run() }
  }
}

public typealias MemoRemoteFingerprintCallback = @convention(c) (
  UnsafeMutableRawPointer?,
  UnsafePointer<CChar>?,
  UnsafePointer<CChar>?,
  UnsafePointer<CChar>?
) -> Void

@_cdecl("memo_mac_fetch_remote_fingerprint")
public func memo_mac_fetch_remote_fingerprint(
  _ rawSite: UnsafePointer<CChar>?,
  _ ctx: UnsafeMutableRawPointer?,
  _ callback: MemoRemoteFingerprintCallback?
) {
  guard let callback else { return }
  guard let rawSite else {
    callback(ctx, nil, nil, nil)
    return
  }
  let site = String(cString: rawSite)
  MacUpdateFetcher.fetchRemote(site: site) { kind, body, etag in
    func invoke(_ k: UnsafePointer<CChar>?, _ b: UnsafePointer<CChar>?, _ e: UnsafePointer<CChar>?) {
      callback(ctx, k, b, e)
    }
    guard let kind, let body else {
      invoke(nil, nil, nil)
      return
    }
    kind.withCString { kPtr in
      body.withCString { bPtr in
        if let etag {
          etag.withCString { ePtr in
            invoke(kPtr, bPtr, ePtr)
          }
        } else {
          invoke(kPtr, bPtr, nil)
        }
      }
    }
  }
}
