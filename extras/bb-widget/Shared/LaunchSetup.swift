import Foundation

/// Setting the app up from your Mac instead of typing on the phone.
///
/// A developer can start the app from a paired Mac with two environment values, and the app saves them
/// as if they had been typed and pressed Save:
///
///     xcrun devicectl device process launch --device <phone> --terminate-existing \
///       --environment-variables '{"BB_WIDGET_ADDRESS":"https://your-address/now","BB_WIDGET_TOKEN":"<token>"}' \
///       <bundle id>
///
/// Only someone who can already install and start apps on the phone from a trusted Mac can do this.
/// The values are never logged or printed.
nonisolated enum LaunchSetup {
  static let addressKey = "BB_WIDGET_ADDRESS"
  static let tokenKey = "BB_WIDGET_TOKEN"

  /// The address and token in an environment, each only if usable: an https address, a non-empty token.
  static func values(from environment: [String: String]) -> (address: String?, token: String?) {
    var address: String?
    if let raw = environment[addressKey], case .success(let url) = FeedAddress.check(raw) {
      address = url.absoluteString
    }
    let token = environment[tokenKey]?.trimmingCharacters(in: .whitespacesAndNewlines)
    return (address, (token?.isEmpty ?? true) ? nil : token)
  }

  /// Saves what the launch environment carries. True if anything was saved.
  @discardableResult
  static func apply(_ environment: [String: String] = ProcessInfo.processInfo.environment) -> Bool {
    let found = values(from: environment)
    var saved = false
    if let address = found.address, (try? SharedStore.save(address, as: .address)) != nil { saved = true }
    if let token = found.token, (try? SharedStore.save(token, as: .token)) != nil { saved = true }
    return saved
  }
}
