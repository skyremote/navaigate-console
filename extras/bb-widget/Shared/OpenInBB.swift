import Foundation

/// A tap on the widget can only start this app, so this app passes the tap on to bb.
///
/// The link is an https address on the owner's own bb. The bb phone app opens such links itself when
/// it knows that server (a universal link), so that is tried first. If no app takes it, the same path
/// is tried with bb's own `bb://` scheme, and last the link opens in the browser.
nonisolated enum OpenInBB {
  /// Only web links are passed on. Anything else is ignored.
  static func isForwardable(_ url: URL) -> Bool {
    guard let scheme = url.scheme?.lowercased(), url.host != nil else { return false }
    return scheme == "https"
  }

  /// The same place written for the bb phone app's own scheme: "bb://projects/p/threads/t?x=1".
  static func schemeLink(for url: URL) -> URL? {
    guard isForwardable(url), let parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
    let path = parts.percentEncodedPath.hasPrefix("/") ? String(parts.percentEncodedPath.dropFirst()) : parts.percentEncodedPath
    let query = parts.percentEncodedQuery.map { "?\($0)" } ?? ""
    return URL(string: "bb://\(path)\(query)")
  }
}
