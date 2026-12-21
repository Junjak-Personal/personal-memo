import Foundation
import WebKit
import WidgetKit

@MainActor
public final class MemoTodoFetcher: NSObject, WKHTTPCookieStoreObserver {
  private let cookieStore = WKWebsiteDataStore.default().httpCookieStore
  private lazy var http: URLSession = {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.httpCookieStorage = nil
    configuration.httpShouldSetCookies = false
    configuration.timeoutIntervalForRequest = 8
    return URLSession(configuration: configuration, delegate: MemoWidgetNoRedirects(), delegateQueue: nil)
  }()
  private var endpoint: URL?
  private var refreshTask: Task<Void, Never>?

  public override init() {
    super.init()
  }

  public var isConfigured: Bool {
    endpoint != nil
  }

  public func configure(site: String?) {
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

  public func cookiesDidChange(in cookieStore: WKHTTPCookieStore) {
    refresh()
  }

  public func refresh(onComplete: (@MainActor () -> Void)? = nil) {
    guard let endpoint else { return }
    refreshTask?.cancel()
    refreshTask = Task {
      await update(from: endpoint)
      if !Task.isCancelled {
        onComplete?()
      }
    }
  }

  public func cancel() {
    refreshTask?.cancel()
    refreshTask = nil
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

  public nonisolated static func isMemoSession(_ cookie: HTTPCookie, for endpoint: URL, now: Date = .now) -> Bool {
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

public final class MemoWidgetNoRedirects: NSObject, URLSessionTaskDelegate, Sendable {
  public override init() {
    super.init()
  }

  public func urlSession(
    _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }
}

public struct MemoWidgetTree: Decodable, Sendable {
  public struct Memo: Decodable, Sendable {
    public let id: String
    public let title: String
    public let date: String?
    public let dateEnd: String?
    public let done: Bool?
    public let priority: String?
    public let created: String?

    var priorityOrder: Int {
      switch priority {
      case "high": return 0
      case "low": return 2
      default: return 1
      }
    }
  }

  public let memos: [Memo]

  public func snapshot(expiresAt: Date?, limit: Int = MemoTodoWidgetData.rowLimit) -> MemoTodoSnapshot {
    let open = memos.filter { $0.done == false }
    // 할 일 화면의 compareOpenTodos와 같은 순서로 위젯에 넣는다.
    let first = open.sorted { left, right in
      if left.date != right.date { return (left.date ?? "9999-99-99") < (right.date ?? "9999-99-99") }
      if left.priorityOrder != right.priorityOrder { return left.priorityOrder < right.priorityOrder }
      if left.created != right.created { return (left.created ?? "") > (right.created ?? "") }
      return left.title.compare(right.title, locale: Locale(identifier: "ko")) == .orderedAscending
    }.prefix(limit)
    let rows = first.map { MemoTodoRow(id: $0.id, title: $0.title, date: $0.date, dateEnd: $0.dateEnd) }
    return MemoTodoSnapshot(count: open.count, rows: rows, expiresAt: expiresAt)
  }
}
