// swift-tools-version: 5.9
import PackageDescription

let package = Package(
  name: "MemoTodoWidgetCore",
  platforms: [
    .iOS(.v15),
    .macOS(.v14),
  ],
  products: [
    .library(
      name: "MemoTodoWidgetCore",
      targets: ["MemoTodoWidgetCore"]
    ),
  ],
  targets: [
    .target(
      name: "MemoTodoWidgetCore"
    ),
    .testTarget(
      name: "MemoTodoWidgetCoreTests",
      dependencies: ["MemoTodoWidgetCore"]
    ),
  ]
)
