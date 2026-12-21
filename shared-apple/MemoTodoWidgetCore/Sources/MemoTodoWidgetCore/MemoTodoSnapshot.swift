import Foundation

public struct MemoTodoRow: Codable, Equatable, Identifiable, Sendable {
  public let id: String
  public let title: String
  public let date: String?
  public let dateEnd: String?

  public init(id: String, title: String, date: String?, dateEnd: String?) {
    self.id = id
    self.title = title
    self.date = date
    self.dateEnd = dateEnd
  }
}

public struct MemoTodoSnapshot: Codable, Equatable, Sendable {
  public let count: Int
  public let rows: [MemoTodoRow]
  public let expiresAt: Date?

  public init(count: Int, rows: [MemoTodoRow], expiresAt: Date?) {
    self.count = count
    self.rows = rows
    self.expiresAt = expiresAt
  }

  public static let example = MemoTodoSnapshot(
    count: 3,
    rows: [
      MemoTodoRow(id: "sample-1", title: "자료 검토", date: "2026-12-03", dateEnd: nil),
      MemoTodoRow(id: "sample-2", title: "회의 준비", date: "2026-12-04", dateEnd: nil),
      MemoTodoRow(id: "sample-3", title: "다음 주 일정 확인", date: nil, dateEnd: nil),
    ],
    expiresAt: nil
  )
}

public enum MemoTodoWidgetFamilySize: Equatable, Sendable {
  case small
  case medium
  case large
}

public enum MemoTodoWidgetData {
  public static let kind = "MemoTodo"
  public static let smallRowLimit = 2
  public static let mediumRowLimit = 4
  public static let largeRowLimit = 10
  public static let rowLimit = largeRowLimit

  public static func rowLimit(for family: MemoTodoWidgetFamilySize) -> Int {
    switch family {
    case .small: return smallRowLimit
    case .medium: return mediumRowLimit
    case .large: return largeRowLimit
    }
  }

  private static let key = "memoTodoSnapshot"
  private static let defaults: UserDefaults? = {
    guard let group = Bundle.main.object(forInfoDictionaryKey: "AppGroupId") as? String,
          !group.isEmpty,
          FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) != nil
    else { return nil }
    return UserDefaults(suiteName: group)
  }()

  public static var canShare: Bool { defaults != nil }

  public static func read() -> MemoTodoSnapshot? {
    guard let data = defaults?.data(forKey: key) else { return nil }
    return try? JSONDecoder().decode(MemoTodoSnapshot.self, from: data)
  }

  @discardableResult
  public static func write(_ snapshot: MemoTodoSnapshot?) -> Bool {
    guard let defaults, read() != snapshot else { return false }
    if let snapshot {
      guard let data = try? JSONEncoder().encode(snapshot) else { return false }
      defaults.set(data, forKey: key)
    } else {
      defaults.removeObject(forKey: key)
    }
    return true
  }
}

public enum MemoTodoDestination: Equatable, Sendable {
  case list
  case memo(String)

  private static let segmentCharacters = CharacterSet(
    charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~"
  )

  private static var scheme: String? {
    Bundle.main.object(forInfoDictionaryKey: "MemoURLScheme") as? String
  }

  public init?(url: URL, scheme: String? = nil) {
    guard let effectiveScheme = scheme ?? Self.scheme,
          !effectiveScheme.isEmpty,
          let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
          parts.scheme?.lowercased() == effectiveScheme.lowercased(),
          parts.user == nil, parts.password == nil, parts.port == nil,
          parts.query == nil, parts.fragment == nil
    else { return nil }

    if parts.host == "todo", parts.path.isEmpty {
      self = .list
    } else if parts.host == "memo", parts.percentEncodedPath.hasPrefix("/") {
      let segment = parts.percentEncodedPath.dropFirst()
      guard !segment.contains("/"), let id = segment.removingPercentEncoding,
            Self.isMemoID(id)
      else { return nil }
      self = .memo(id)
    } else {
      return nil
    }
  }

  public var path: String {
    switch self {
    case .list: return "/todo"
    case .memo(let id):
      return id.addingPercentEncoding(withAllowedCharacters: Self.segmentCharacters)
        .map { "/m/\($0)" } ?? "/todo"
    }
  }

  public var url: URL? {
    url(scheme: Self.scheme)
  }

  public func url(scheme: String?) -> URL? {
    guard let scheme, !scheme.isEmpty else { return nil }
    var parts = URLComponents()
    parts.scheme = scheme
    switch self {
    case .list:
      parts.host = "todo"
    case .memo(let id):
      guard Self.isMemoID(id),
            let segment = id.addingPercentEncoding(withAllowedCharacters: Self.segmentCharacters)
      else { return nil }
      parts.host = "memo"
      parts.percentEncodedPath = "/\(segment)"
    }
    return parts.url
  }

  public static func isMemoID(_ id: String) -> Bool {
    if id.count == 26 && id.allSatisfy("0123456789ABCDEFGHJKMNPQRSTVWXYZ".contains) {
      return true
    }
    // 가져온 마크다운 파일도 저장 전에는 p:<상대 경로>를 메모 ID로 쓴다.
    guard id.hasPrefix("p:"), id.lowercased().hasSuffix(".md"), !id.contains("\\"),
          id.unicodeScalars.allSatisfy({ !CharacterSet.controlCharacters.contains($0) })
    else { return false }
    return id.dropFirst(2).split(separator: "/", omittingEmptySubsequences: false).allSatisfy {
      !$0.isEmpty && $0 != "." && $0 != ".."
    }
  }
}
