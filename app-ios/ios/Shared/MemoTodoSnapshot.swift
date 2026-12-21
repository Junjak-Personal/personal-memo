import Foundation

struct MemoTodoRow: Codable, Equatable, Identifiable {
  let id: String
  let title: String
  let date: String?
  let dateEnd: String?
}

struct MemoTodoSnapshot: Codable, Equatable {
  let count: Int
  let rows: [MemoTodoRow]
  let expiresAt: Date?
}

enum MemoTodoWidgetData {
  static let kind = "MemoTodo"
  static let rowLimit = 4

  private static let key = "memoTodoSnapshot"
  private static let defaults: UserDefaults? = {
    guard let group = Bundle.main.object(forInfoDictionaryKey: "AppGroupId") as? String,
          !group.isEmpty,
          FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) != nil
    else { return nil }
    return UserDefaults(suiteName: group)
  }()

  static var canShare: Bool { defaults != nil }

  static func read() -> MemoTodoSnapshot? {
    guard let data = defaults?.data(forKey: key) else { return nil }
    return try? JSONDecoder().decode(MemoTodoSnapshot.self, from: data)
  }

  @discardableResult
  static func write(_ snapshot: MemoTodoSnapshot?) -> Bool {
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

enum MemoTodoDestination: Equatable {
  case list
  case memo(String)

  private static let segmentCharacters = CharacterSet(
    charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~"
  )

  private static var scheme: String? {
    Bundle.main.object(forInfoDictionaryKey: "MemoURLScheme") as? String
  }

  init?(url: URL, scheme: String? = Self.scheme) {
    guard let scheme,
          let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
          parts.scheme?.lowercased() == scheme.lowercased(),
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

  var path: String {
    switch self {
    case .list: return "/todo"
    case .memo(let id):
      return id.addingPercentEncoding(withAllowedCharacters: Self.segmentCharacters)
        .map { "/m/\($0)" } ?? "/todo"
    }
  }

  var url: URL? {
    var parts = URLComponents()
    parts.scheme = Self.scheme
    switch self {
    case .list:
      parts.host = "todo"
    case .memo(let id):
      guard Self.isMemoID(id), let segment = id.addingPercentEncoding(withAllowedCharacters: Self.segmentCharacters)
      else { return nil }
      parts.host = "memo"
      parts.percentEncodedPath = "/\(segment)"
    }
    return parts.scheme == nil ? nil : parts.url
  }

  private static func isMemoID(_ id: String) -> Bool {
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
