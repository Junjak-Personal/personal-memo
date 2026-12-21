import Foundation
import XCTest
@testable import MemoTodoWidgetCore

final class MemoTodoWidgetCoreTests: XCTestCase {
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

  func testWidgetRowLimitsSupportSmallMediumAndLarge() throws {
    XCTAssertEqual(MemoTodoWidgetData.rowLimit(for: .small), 2)
    XCTAssertEqual(MemoTodoWidgetData.rowLimit(for: .medium), 4)
    XCTAssertEqual(MemoTodoWidgetData.rowLimit(for: .large), 10)

    let items = (1...12).map { index in
      """
      {"id":"todo-\(index)","title":"할 일 \(index)","date":"2026-01-\(String(format: "%02d", index))","done":false}
      """
    }.joined(separator: ",")
    let tree = try JSONDecoder().decode(MemoWidgetTree.self, from: Data("{\"memos\":[\(items)]}".utf8))
    let snapshot = tree.snapshot(expiresAt: nil)
    XCTAssertEqual(snapshot.count, 12)
    XCTAssertEqual(snapshot.rows.count, MemoTodoWidgetData.largeRowLimit)
    XCTAssertEqual(snapshot.rows.first?.id, "todo-1")
    XCTAssertEqual(snapshot.rows.last?.id, "todo-10")

    let mediumSnapshot = tree.snapshot(expiresAt: nil, limit: MemoTodoWidgetData.mediumRowLimit)
    XCTAssertEqual(mediumSnapshot.count, 12)
    XCTAssertEqual(mediumSnapshot.rows.count, 4)
  }

  func testWidgetLinksCanOnlyOpenTheTodoListOrAMemo() throws {
    let memo = "01K7X3TPHRS5WTGX7WV7KZ6TNM"
    for scheme in [
      "win.jundevlog.memo",
      "win.jundevlog.memo.desktop",
      "win.jundevlog.memo.desktop.local-test",
    ] {
      func destination(_ link: String) throws -> MemoTodoDestination? {
        MemoTodoDestination(url: try XCTUnwrap(URL(string: link)), scheme: scheme)
      }
      XCTAssertEqual(try destination("\(scheme)://todo"), .list)
      XCTAssertEqual(try destination("\(scheme)://memo/\(memo)")?.path, "/m/\(memo)")
      XCTAssertEqual(
        try destination("\(scheme)://memo/p%3A%ED%95%A0%20%EC%9D%BC%2Ffixture.md")?.path,
        "/m/p%3A%ED%95%A0%20%EC%9D%BC%2Ffixture.md"
      )
      XCTAssertEqual(
        MemoTodoDestination.list.url(scheme: scheme)?.absoluteString,
        "\(scheme)://todo"
      )
      XCTAssertEqual(
        MemoTodoDestination.memo(memo).url(scheme: scheme)?.absoluteString,
        "\(scheme)://memo/\(memo)"
      )
      XCTAssertNil(try destination("\(scheme)://todo?next=/login"))
      XCTAssertNil(try destination("\(scheme)://todo#frag"))
      XCTAssertNil(try destination("\(scheme)://todo/extra"))
      XCTAssertNil(try destination("\(scheme)://memo/../\(memo)"))
      XCTAssertNil(try destination("\(scheme)://memo/p%3A..%2Ffixture.md"))
      XCTAssertNil(try destination("\(scheme)://memo/p%3Afoo%5Cbar.md"))
      XCTAssertNil(try destination("\(scheme)://memo/p%3Afoo%0Abar.md"))
      XCTAssertNil(try destination("https://todo"))
      XCTAssertNil(try destination("win.jundevlog.memo.dev://todo"))
    }
  }

  func testWidgetSendsTheMemoSessionOnlyToItsServer() throws {
    let now = Date(timeIntervalSince1970: 1_750_000_000)
    let cookie = try XCTUnwrap(HTTPCookie(properties: [
      .name: "memo-session",
      .value: "fixture",
      .domain: "memo.example.com",
      .path: "/",
      .secure: "TRUE",
      .expires: now.addingTimeInterval(3600),
    ]))
    let expiredCookie = try XCTUnwrap(HTTPCookie(properties: [
      .name: "memo-session",
      .value: "fixture",
      .domain: "memo.example.com",
      .path: "/",
      .secure: "TRUE",
      .expires: now.addingTimeInterval(-60),
    ]))
    let otherCookie = try XCTUnwrap(HTTPCookie(properties: [
      .name: "other-cookie",
      .value: "fixture",
      .domain: "memo.example.com",
      .path: "/",
      .secure: "TRUE",
    ]))
    let secureMemo = try XCTUnwrap(URL(string: "https://memo.example.com/api/tree"))
    let otherServer = try XCTUnwrap(URL(string: "https://other.example.com/api/tree"))
    let insecureMemo = try XCTUnwrap(URL(string: "http://memo.example.com/api/tree"))

    XCTAssertTrue(MemoTodoFetcher.isMemoSession(cookie, for: secureMemo, now: now))
    XCTAssertFalse(MemoTodoFetcher.isMemoSession(cookie, for: otherServer, now: now))
    XCTAssertFalse(MemoTodoFetcher.isMemoSession(cookie, for: insecureMemo, now: now))
    XCTAssertFalse(MemoTodoFetcher.isMemoSession(expiredCookie, for: secureMemo, now: now))
    XCTAssertFalse(MemoTodoFetcher.isMemoSession(otherCookie, for: secureMemo, now: now))
  }
}
