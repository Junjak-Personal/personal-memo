import SwiftUI
import WidgetKit

public struct MemoTodoEntry: TimelineEntry, Sendable {
  public let date: Date
  public let snapshot: MemoTodoSnapshot?

  public init(date: Date, snapshot: MemoTodoSnapshot?) {
    self.date = date
    self.snapshot = snapshot
  }
}

public struct MemoTodoTimelineProvider: TimelineProvider {
  public init() {}

  public func placeholder(in context: Context) -> MemoTodoEntry {
    MemoTodoEntry(date: .now, snapshot: .example)
  }

  public func getSnapshot(in context: Context, completion: @escaping (MemoTodoEntry) -> Void) {
    completion(context.isPreview ? placeholder(in: context) : currentEntry())
  }

  public func getTimeline(in context: Context, completion: @escaping (Timeline<MemoTodoEntry>) -> Void) {
    let current = currentEntry()
    var entries = [current]
    if let expiresAt = current.snapshot?.expiresAt {
      entries.append(MemoTodoEntry(date: expiresAt, snapshot: nil))
    }
    completion(Timeline(entries: entries, policy: .never))
  }

  private func currentEntry() -> MemoTodoEntry {
    let now = Date()
    let snapshot = MemoTodoWidgetData.read()
    return MemoTodoEntry(date: now, snapshot: (snapshot?.expiresAt ?? .distantFuture) > now ? snapshot : nil)
  }
}

public struct MemoTodoWidgetView: View {
  @Environment(\.widgetFamily) private var family
  public let entry: MemoTodoEntry

  public init(entry: MemoTodoEntry) {
    self.entry = entry
  }

  private var familySize: MemoTodoWidgetFamilySize {
    switch family {
    case .systemSmall: return .small
    case .systemLarge: return .large
    default: return .medium
    }
  }

  private var compact: Bool { familySize == .small }

  private var visibleRowLimit: Int {
    MemoTodoWidgetData.rowLimit(for: familySize)
  }

  private var widgetBackground: Color {
    #if os(macOS)
    Color(nsColor: .windowBackgroundColor)
    #else
    Color(uiColor: .systemBackground)
    #endif
  }

  public var body: some View {
    if #available(iOS 17, macOS 14, *) {
      content
        .containerBackground(for: .widget) { widgetBackground }
    } else {
      content
        .padding(14)
        .background(widgetBackground)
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
          VStack(alignment: .leading, spacing: familySize == .large ? 6 : 5) {
            ForEach(snapshot.rows.prefix(visibleRowLimit)) { row in
              if #available(iOS 17, macOS 14, *), !compact, let url = MemoTodoDestination.memo(row.id).url {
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
