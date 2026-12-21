import MemoTodoWidgetCore
import SwiftUI
import WidgetKit

@main
struct MemoTodoWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: MemoTodoWidgetData.kind, provider: MemoTodoTimelineProvider()) { entry in
      MemoTodoWidgetView(entry: entry)
    }
    .configurationDisplayName("Memo 할 일")
    .description("미완료 할 일과 날짜를 보고 Memo에서 바로 이어서 작업할 수 있어요.")
    .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
  }
}
