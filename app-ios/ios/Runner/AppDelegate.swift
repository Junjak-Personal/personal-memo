import Flutter
import UIKit

@main
@objc class AppDelegate: FlutterAppDelegate, FlutterImplicitEngineDelegate {
  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  func didInitializeImplicitFlutterEngine(_ engineBridge: FlutterImplicitEngineBridge) {
    GeneratedPluginRegistrant.register(with: engineBridge.pluginRegistry)
    let messenger = engineBridge.applicationRegistrar.messenger()
    registerInbox(messenger)
    registerExternal(messenger)
    MemoTodoWidgetBridge.shared.register(with: messenger)
  }

  /// 외부 링크(http/https/mailto)를 WKWebView 대신 OS 브라우저로 연다 (P1-3 출처 경계)
  private func registerExternal(_ messenger: FlutterBinaryMessenger) {
    let channel = FlutterMethodChannel(name: "memo/external", binaryMessenger: messenger)
    channel.setMethodCallHandler { call, result in
      guard call.method == "open",
            let raw = call.arguments as? String,
            let components = URLComponents(string: raw),
            let scheme = components.scheme?.lowercased(),
            ["http", "https", "mailto"].contains(scheme),
            components.user == nil,
            components.password == nil,
            let url = components.url
      else {
        result(false)
        return
      }
      DispatchQueue.main.async {
        UIApplication.shared.open(url, options: [:]) { ok in
          result(ok)
        }
      }
    }
  }

  /// 공유 시트 보관함 (설계문서 §10.4) — Dart 가 꺼내 웹에 넘기고, 웹이 저장한 것만 뺀다
  private func registerInbox(_ messenger: FlutterBinaryMessenger) {
    let channel = FlutterMethodChannel(name: "memo/inbox", binaryMessenger: messenger)
    channel.setMethodCallHandler { call, result in
      switch call.method {
      case "peek":
        result(MemoInbox.shared?.json() ?? "[]")
      case "remove":
        MemoInbox.shared?.remove(ids: call.arguments as? [String] ?? [])
        result(nil)
      default:
        result(FlutterMethodNotImplemented)
      }
    }
  }
}
