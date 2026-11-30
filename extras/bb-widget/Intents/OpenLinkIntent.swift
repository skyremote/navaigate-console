import AppIntents
import Foundation

/// What a tap on the home screen widget runs: it opens the link (a chat in bb, or bb itself)
/// without this app coming to the front first.
///
/// Why not `Button(intent: OpenURLIntent(url))` directly: the system looks up every widget
/// button's intent in this app's App Intents metadata, and a system intent used on its own leaves
/// nothing there. Every tap then failed with "There is no metadata for OpenURLIntent" and did
/// nothing at all. An intent of our own is in the metadata, and it hands the link on to the
/// system's OpenURLIntent.
///
/// It is built into both the app and the widget, so the metadata is in both bundles.
@available(iOS 18.0, *)
struct OpenLinkIntent: AppIntent {
  static let title: LocalizedStringResource = "Open in bb"
  static let description = IntentDescription("Opens a chat, or bb itself, from the bb widget.")
  /// Only the widget uses it; it is not offered in Shortcuts or Spotlight.
  static let isDiscoverable = false

  @Parameter(title: "Link")
  var url: URL

  init() {}

  init(url: URL) {
    self.url = url
  }

  func perform() async throws -> some IntentResult & OpensIntent {
    .result(opensIntent: OpenURLIntent(url))
  }
}
