// swift-tools-version: 5.9
import PackageDescription

let package = Package(
  name: "MacWidgetBridge",
  platforms: [
    .macOS(.v14),
  ],
  products: [
    .library(
      name: "MacWidgetBridge",
      type: .static,
      targets: ["MacWidgetBridge"]
    ),
  ],
  dependencies: [
    .package(path: "../../../shared-apple/MemoTodoWidgetCore"),
  ],
  targets: [
    .target(
      name: "MacWidgetBridge",
      dependencies: [
        .product(name: "MemoTodoWidgetCore", package: "MemoTodoWidgetCore"),
      ],
      path: ".",
      exclude: ["Package.swift"],
      sources: ["MacWidgetBridge.swift"]
    ),
  ]
)
