import AppKit
import Foundation
import MemoTodoWidgetCore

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
