import Flutter
import MemoTodoWidgetCore
import UIKit

@MainActor
final class MemoTodoWidgetBridge {
  static let shared = MemoTodoWidgetBridge()

  private let fetcher = MemoTodoFetcher()
  private var channel: FlutterMethodChannel?
  private var receivedInitialDestination = false
  private var pendingDestination: MemoTodoDestination?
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
      self.fetcher.configure(site: call.arguments as? String)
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

  func refresh() {
    fetcher.refresh { [weak self] in
      self?.endBackgroundTask()
    }
  }

  func refreshInBackground() {
    guard fetcher.isConfigured else { return }
    if backgroundTask == .invalid {
      backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "MemoTodoWidgetRefresh") { [weak self] in
        self?.fetcher.cancel()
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

  nonisolated static func isMemoSession(_ cookie: HTTPCookie, for endpoint: URL, now: Date = .now) -> Bool {
    MemoTodoFetcher.isMemoSession(cookie, for: endpoint, now: now)
  }
}
