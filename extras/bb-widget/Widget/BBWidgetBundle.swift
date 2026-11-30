import SwiftUI
import WidgetKit

@main
struct BBWidgetBundle: WidgetBundle {
  var body: some Widget {
    BBNowWidget()
  }
}

/// What bb is doing on the Mac: chats cooking, chats that need you, and the top chat.
struct BBNowWidget: Widget {
  static let kind = "bbwidget.now"

  var body: some WidgetConfiguration {
    StaticConfiguration(kind: Self.kind, provider: NowProvider()) { entry in
      NowWidgetView(entry: entry)
    }
    .configurationDisplayName("bb")
    .description("How many chats are cooking on your Mac and how many need you.")
    .supportedFamilies(Self.families)
  }

  static var families: [WidgetFamily] {
    var list: [WidgetFamily] = [.systemSmall, .systemMedium, .systemLarge,
                                .accessoryRectangular, .accessoryInline, .accessoryCircular]
    // The tall size. The SDK has it from iOS 27; older systems never see it.
    if #available(iOS 27.0, *) { list.append(.systemExtraLargePortrait) }
    return list
  }
}

struct NowEntry: TimelineEntry {
  let date: Date
  let display: NowDisplay

  static let sample = NowEntry(date: Date(), display: .sample)
}

struct NowProvider: TimelineProvider {
  /// About every 15 minutes. The system may stretch this to save battery.
  static let refreshInterval: TimeInterval = 15 * 60

  func placeholder(in context: Context) -> NowEntry { .sample }

  func getSnapshot(in context: Context, completion: @escaping @Sendable (NowEntry) -> Void) {
    // The gallery shows the sample numbers; elsewhere the last good answer, or the set-up line.
    if context.isPreview {
      completion(.sample)
      return
    }
    let address = SharedStore.read(.address)
    if SharedStore.read(.token) != nil, let cached = FeedCache(defaults: .standard).load(address: address) {
      completion(NowEntry(date: Date(), display: NowDisplay(now: cached.now, problem: nil, fetchedAt: cached.fetchedAt)))
    } else {
      completion(NowEntry(date: Date(), display: .notSetUp))
    }
  }

  func getTimeline(in context: Context, completion: @escaping @Sendable (Timeline<NowEntry>) -> Void) {
    Task {
      let entry = await Self.load()
      completion(Timeline(entries: [entry], policy: .after(entry.date.addingTimeInterval(Self.refreshInterval))))
    }
  }

  /// One fetch. A good answer is kept so a later failure can still show numbers, and an answer
  /// under two minutes old is shown again at once with no network call (see `FeedCache.isFresh`).
  static func load() async -> NowEntry {
    let now = Date()
    let cache = FeedCache(defaults: .standard)
    let address = SharedStore.read(.address)
    let token = SharedStore.read(.token)
    if token != nil, let kept = cache.load(address: address), FeedCache.isFresh(fetchedAt: kept.fetchedAt, at: now) {
      return NowEntry(date: now, display: NowDisplay(now: kept.now, problem: nil, fetchedAt: kept.fetchedAt))
    }
    let result: Result<BBNow, FeedProblem>
    do {
      let (answer, data) = try await NowFeed.fetch(address: address, token: token)
      if let address { cache.save(data, address: address, at: now) }
      result = .success(answer)
    } catch {
      result = .failure(error)
    }
    return NowEntry(date: now, display: NowDisplay.resolve(result, cached: cache.load(address: address), at: now))
  }
}
