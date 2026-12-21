import Foundation
import MemoTodoWidgetCore
import XCTest
@testable import Runner

class RunnerTests: XCTestCase {
  func testWidgetUsesOpenTodosInListOrder() throws {
    let tree = try JSONDecoder().decode(MemoWidgetTree.self, from: Data("""
      {"memos":[
        {"id":"normal","title":"기록","date":"2026-01-01","done":null},
        {"id":"done","title":"완료","date":"2026-01-01","done":true},
        {"id":"later","title":"운동","date":"2026-01-02","done":false,"priority":"medium"},
        {"id":"undated","title":"책 읽기","done":false,"priority":"high"},
        {"id":"low","title":"바로 확인","date":"2026-01-01","done":false,"priority":"low"},
        {"id":"high","title":"준비물 확인","date":"2026-01-01","dateEnd":"2026-01-02","done":false,"priority":"high"},
        {"id":"medium","title":"연락하기","date":"2026-01-01","done":false}
      ]}
      """.utf8))
    let expiry = Date(timeIntervalSince1970: 1_800_000_000)
    let snapshot = tree.snapshot(expiresAt: expiry)
    XCTAssertEqual(snapshot.count, 5)
    XCTAssertEqual(snapshot.rows.map(\.id), ["high", "medium", "low", "later", "undated"])
    XCTAssertEqual(snapshot.rows.first?.dateEnd, "2026-01-02")
    XCTAssertEqual(snapshot.expiresAt, expiry)
  }

  func testWidgetLinksCanOnlyOpenTheTodoListOrAMemo() throws {
    let scheme = "win.jundevlog.memo"
    let memo = "01K7X3TPHRS5WTGX7WV7KZ6TNM"
    func destination(_ link: String) throws -> MemoTodoDestination? {
      MemoTodoDestination(url: try XCTUnwrap(URL(string: link)), scheme: scheme)
    }
    XCTAssertEqual(try destination("\(scheme)://todo"), .list)
    XCTAssertEqual(try destination("\(scheme)://memo/\(memo)")?.path, "/m/\(memo)")
    XCTAssertEqual(
      try destination("\(scheme)://memo/p%3A%ED%95%A0%20%EC%9D%BC%2Ffixture.md")?.path,
      "/m/p%3A%ED%95%A0%20%EC%9D%BC%2Ffixture.md"
    )
    XCTAssertNil(try destination("\(scheme)://todo?next=/login"))
    XCTAssertNil(try destination("\(scheme)://memo/../\(memo)"))
    XCTAssertNil(try destination("\(scheme)://memo/p%3A..%2Ffixture.md"))
    XCTAssertNil(try destination("https://todo"))
    XCTAssertNil(try destination("win.jundevlog.memo.dev://todo"))
  }

  func testWidgetSendsTheMemoSessionOnlyToItsServer() throws {
    let cookie = try XCTUnwrap(HTTPCookie(properties: [
      .name: "memo-session", .value: "fixture", .domain: "memo.example.com", .path: "/", .secure: "TRUE",
    ]))
    let secureMemo = try XCTUnwrap(URL(string: "https://memo.example.com/api/tree"))
    let otherServer = try XCTUnwrap(URL(string: "https://other.example.com/api/tree"))
    let insecureMemo = try XCTUnwrap(URL(string: "http://memo.example.com/api/tree"))
    XCTAssertTrue(MemoTodoWidgetBridge.isMemoSession(cookie, for: secureMemo))
    XCTAssertFalse(MemoTodoWidgetBridge.isMemoSession(cookie, for: otherServer))
    XCTAssertFalse(MemoTodoWidgetBridge.isMemoSession(cookie, for: insecureMemo))
  }
}
