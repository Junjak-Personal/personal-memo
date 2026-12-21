import SwiftUI
import WidgetKit

private struct TodoEntry: TimelineEntry {
  let date: Date
  let snapshot: MemoTodoSnapshot?
}

private struct TodoProvider: TimelineProvider {
  func placeholder(in context: Context) -> TodoEntry {
    TodoEntry(date: .now, snapshot: .example)
  }

  func getSnapshot(in context: Context, completion: @escaping (TodoEntry) -> Void) {
    completion(context.isPreview ? placeholder(in: context) : currentEntry())
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<TodoEntry>) -> Void) {
    let current = currentEntry()
    var entries = [current]
    if let expiresAt = current.snapshot?.expiresAt {
      entries.append(TodoEntry(date: expiresAt, snapshot: nil))
    }
    completion(Timeline(entries: entries, policy: .never))
  }

  private func currentEntry() -> TodoEntry {
    let now = Date()
    let snapshot = MemoTodoWidgetData.read()
    return TodoEntry(date: now, snapshot: (snapshot?.expiresAt ?? .distantFuture) > now ? snapshot : nil)
  }
}

private extension MemoTodoSnapshot {
  static let example = MemoTodoSnapshot(
    count: 3,
    rows: [
      MemoTodoRow(id: "sample-1", title: "자료 검토", date: "2026-12-03", dateEnd: nil),
      MemoTodoRow(id: "sample-2", title: "회의 준비", date: "2026-12-04", dateEnd: nil),
      MemoTodoRow(id: "sample-3", title: "다음 주 일정 확인", date: nil, dateEnd: nil),
    ],
    expiresAt: nil
  )
}

private struct MemoTodoWidgetView: View {
  @Environment(\.widgetFamily) private var family
  let entry: TodoEntry

  private var compact: Bool { family == .systemSmall }

  var body: some View {
    if #available(iOS 17, *) {
      content
        .containerBackground(for: .widget) { Color(uiColor: .systemBackground) }
    } else {
      content
        .padding(14)
        .background(Color(uiColor: .systemBackground))
    }
  }

  private var content: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 6) {
        Image(systemName: "checklist")
          .accessibilityHidden(true)
        Text("할 일")
          .accessibilityAddTraits(.isHeader)
        Spacer(minLength: 4)
        if let snapshot = entry.snapshot {
          Text(snapshot.count.formatted())
            .font(.caption.monospacedDigit().weight(.semibold))
            .foregroundStyle(.secondary)
            .accessibilityLabel("미완료 \(snapshot.count)개")
            .privacySensitive()
        }
      }
      .font(.headline)
      .lineLimit(1)

      if let snapshot = entry.snapshot {
        if snapshot.rows.isEmpty {
          message("미완료 할 일이 없어요.")
        } else {
          VStack(alignment: .leading, spacing: 5) {
            ForEach(snapshot.rows.prefix(compact ? 2 : MemoTodoWidgetData.rowLimit)) { row in
              if #available(iOS 17, *), !compact, let url = MemoTodoDestination.memo(row.id).url {
                Link(destination: url) { rowContent(row) }
                  .buttonStyle(.plain)
              } else {
                rowContent(row)
              }
            }
          }
          .privacySensitive()
        }
      } else {
        message("Memo 앱을 열어 할 일을 불러오세요.")
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .widgetURL(MemoTodoDestination.list.url)
  }

  private func message(_ message: LocalizedStringKey) -> some View {
    Text(message)
      .font(.footnote)
      .foregroundStyle(.secondary)
      .frame(maxHeight: .infinity, alignment: .center)
  }

  private func rowContent(_ row: MemoTodoRow) -> some View {
    HStack(alignment: compact ? .top : .firstTextBaseline, spacing: 7) {
      Image(systemName: "circle")
        .font(.caption2)
        .foregroundStyle(.secondary)
        .accessibilityHidden(true)
      if compact {
        VStack(alignment: .leading, spacing: 2) {
          title(row)
          dates(row)
        }
      } else {
        title(row)
          .frame(maxWidth: .infinity, alignment: .leading)
        dates(row)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .contentShape(Rectangle())
    .accessibilityElement(children: .combine)
  }

  private func title(_ row: MemoTodoRow) -> some View {
    Text(row.title)
      .font(.subheadline)
      .lineLimit(1)
  }

  @ViewBuilder
  private func dates(_ row: MemoTodoRow) -> some View {
    if let start = row.date {
      let end = row.dateEnd
      Text(end == nil || end == start ? shortDate(start) : "\(shortDate(start))–\(shortDate(end ?? start))")
        .font(.caption2.monospacedDigit())
        .foregroundStyle(.secondary)
        .lineLimit(1)
    }
  }

  private func shortDate(_ text: String) -> String {
    let parts = text.split(separator: "-").compactMap { Int($0) }
    guard parts.count == 3 else { return text }
    return "\(parts[1]).\(parts[2])"
  }
}

@main
struct MemoTodoWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: MemoTodoWidgetData.kind, provider: TodoProvider()) { entry in
      MemoTodoWidgetView(entry: entry)
    }
    .configurationDisplayName("Memo 할 일")
    .description("미완료 할 일과 날짜를 보고 Memo에서 바로 이어서 작업할 수 있어요.")
    .supportedFamilies([.systemSmall, .systemMedium])
  }
}
