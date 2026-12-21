import Flutter
import UIKit
import WebKit
import WidgetKit

@MainActor
final class MemoTodoWidgetBridge: NSObject, WKHTTPCookieStoreObserver {
  static let shared = MemoTodoWidgetBridge()

  private let cookieStore = WKWebsiteDataStore.default().httpCookieStore
  private lazy var http: URLSession = {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.httpCookieStorage = nil
    configuration.httpShouldSetCookies = false
    configuration.timeoutIntervalForRequest = 8
    return URLSession(configuration: configuration, delegate: MemoWidgetNoRedirects(), delegateQueue: nil)
  }()
  private var endpoint: URL?
  private var channel: FlutterMethodChannel?
  private var receivedInitialDestination = false
  private var pendingDestination: MemoTodoDestination?
  private var refreshTask: Task<Void, Never>?
  private var backgroundTask: UIBackgroundTaskIdentifier = .invalid

  func register(with messenger: FlutterBinaryMessenger) {
    let channel = FlutterMethodChannel(name: "memo/todo-widget", binaryMessenger: messenger)
    self.channel = channel
    receivedInitialDestination = false
    channel.setMethodCallHandler { [weak self] call, result in
      guard call.method == "initialize", let self else {
        result(FlutterMethodNotImplemented)
        return
      }
      self.configure(site: call.arguments as? String)
      self.receivedInitialDestination = true
      result(self.pendingDestination?.path)
      self.pendingDestination = nil
    }
  }

  func open(_ urls: Set<UIOpenURLContext>) {
    guard let destination = urls.lazy.compactMap({ MemoTodoDestination(url: $0.url) }).first
    else { return }
    if receivedInitialDestination, let channel {
      channel.invokeMethod("open", arguments: destination.path)
    } else {
      pendingDestination = destination
    }
  }

  private func configure(site: String?) {
    guard MemoTodoWidgetData.canShare, let site,
          var parts = URLComponents(string: site), let scheme = parts.scheme,
          scheme == "https" || scheme == "http", parts.host != nil,
          parts.user == nil, parts.password == nil
    else { return }

    parts.path = "/api/tree"
    parts.query = nil
    parts.fragment = nil
    if endpoint == nil { cookieStore.add(self) }
    endpoint = parts.url
    refresh()
  }

  func cookiesDidChange(in cookieStore: WKHTTPCookieStore) {
    refresh()
  }

  func refresh() {
    guard let endpoint else { return }
    refreshTask?.cancel()
    refreshTask = Task {
      await update(from: endpoint)
      if !Task.isCancelled { endBackgroundTask() }
    }
  }

  func refreshInBackground() {
    guard endpoint != nil else { return }
    if backgroundTask == .invalid {
      backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "MemoTodoWidgetRefresh") { [weak self] in
        self?.refreshTask?.cancel()
        self?.endBackgroundTask()
      }
    }
    refresh()
  }

  private func endBackgroundTask() {
    guard backgroundTask != .invalid else { return }
    UIApplication.shared.endBackgroundTask(backgroundTask)
    backgroundTask = .invalid
  }

  private func update(from endpoint: URL) async {
    let cookies = await cookieStore.allCookies()
    guard !Task.isCancelled else { return }
    guard let cookie = cookies.first(where: { Self.isMemoSession($0, for: endpoint) })
    else {
      publish(nil)
      return
    }

    var request = URLRequest(url: endpoint, cachePolicy: .reloadIgnoringLocalCacheData)
    request.allHTTPHeaderFields = HTTPCookie.requestHeaderFields(with: [cookie])
    do {
      let (data, response) = try await http.data(for: request)
      guard !Task.isCancelled, let response = response as? HTTPURLResponse else { return }
      if response.statusCode == 401 {
        publish(nil)
      } else if response.statusCode == 200 {
        let tree = try JSONDecoder().decode(MemoWidgetTree.self, from: data)
        publish(tree.snapshot(expiresAt: cookie.expiresDate))
      }
    } catch {
      // 연결이 회복될 때까지 마지막에 받은 목록을 표시한다.
    }
  }

  nonisolated static func isMemoSession(_ cookie: HTTPCookie, for endpoint: URL, now: Date = .now) -> Bool {
    guard let host = endpoint.host else { return false }
    return cookie.name == "memo-session"
      && cookie.domain.trimmingCharacters(in: CharacterSet(charactersIn: ".")).lowercased() == host.lowercased()
      && cookie.path == "/"
      && (!cookie.isSecure || endpoint.scheme == "https")
      && (cookie.expiresDate.map { $0 > now } ?? true)
  }

  private func publish(_ snapshot: MemoTodoSnapshot?) {
    guard MemoTodoWidgetData.write(snapshot) else { return }
    WidgetCenter.shared.reloadTimelines(ofKind: MemoTodoWidgetData.kind)
  }
}

private final class MemoWidgetNoRedirects: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }
}

struct MemoWidgetTree: Decodable {
  struct Memo: Decodable {
    let id: String
    let title: String
    let date: String?
    let dateEnd: String?
    let done: Bool?
    let priority: String?
    let created: String?

    var priorityOrder: Int {
      switch priority {
      case "high": return 0
      case "low": return 2
      default: return 1
      }
    }
  }

  let memos: [Memo]

  func snapshot(expiresAt: Date?) -> MemoTodoSnapshot {
    let open = memos.filter { $0.done == false }
    // 할 일 화면의 compareOpenTodos와 같은 순서로 위젯에 넣는다.
    let first = open.sorted { left, right in
      if left.date != right.date { return (left.date ?? "9999-99-99") < (right.date ?? "9999-99-99") }
      if left.priorityOrder != right.priorityOrder { return left.priorityOrder < right.priorityOrder }
      if left.created != right.created { return (left.created ?? "") > (right.created ?? "") }
      return left.title.compare(right.title, locale: Locale(identifier: "ko")) == .orderedAscending
    }.prefix(MemoTodoWidgetData.rowLimit)
    let rows = first.map { MemoTodoRow(id: $0.id, title: $0.title, date: $0.date, dateEnd: $0.dateEnd) }
    return MemoTodoSnapshot(count: open.count, rows: rows, expiresAt: expiresAt)
  }
}
