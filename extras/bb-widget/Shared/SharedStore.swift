import Foundation
import Security

/// Keeps the feed address and the token in a Keychain group that the app and its widget share.
///
/// The group is "<team id>.<bundle id prefix>.bbwidget.shared". The build writes it into each
/// Info.plist as BBKeychainGroup and into each entitlements file, from Config/Signing.xcconfig.
/// Both values are readable after the phone's first unlock, so the widget can refresh while it is locked.
/// Nothing here logs or prints a value.
nonisolated enum SharedStore {
  enum Item: String, Sendable {
    case address = "feed-address"
    case token = "feed-token"
  }

  enum SaveProblem: Error, Equatable, Sendable {
    /// The build has no shared Keychain group, so the widget could never read the value.
    case noSharedGroup
    case keychain(OSStatus)

    var message: String {
      switch self {
      case .noSharedGroup: "This build has no shared Keychain group, so the widget cannot read what you save. Check Config/Signing.xcconfig and build again."
      case .keychain(let status): "The phone did not save it (Keychain error \(status))."
      }
    }
  }

  private static let service = "bb-widget"

  /// The shared group from Info.plist, or nil if the build did not fill it in
  /// (for example a simulator build without a team, where the prefix is empty).
  static let sharedGroup: String? = {
    guard let group = Bundle.main.object(forInfoDictionaryKey: "BBKeychainGroup") as? String,
          !group.isEmpty, !group.contains("$("), !group.hasPrefix(".") else { return nil }
    return group
  }()

  private static func query(_ item: Item) -> [String: Any] {
    var q: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                            kSecAttrService as String: service,
                            kSecAttrAccount as String: item.rawValue]
    if let sharedGroup { q[kSecAttrAccessGroup as String] = sharedGroup }
    return q
  }

  static func read(_ item: Item) -> String? {
    var q = query(item)
    q[kSecReturnData as String] = true
    q[kSecMatchLimit as String] = kSecMatchLimitOne
    var result: CFTypeRef?
    guard SecItemCopyMatching(q as CFDictionary, &result) == errSecSuccess, let data = result as? Data else { return nil }
    let value = String(decoding: data, as: UTF8.self)
    return value.isEmpty ? nil : value
  }

  /// Saves one value, replacing any earlier one. Without a shared group it still saves (so the app
  /// works in the simulator) but reports `.noSharedGroup`, because the widget would not see it.
  static func save(_ value: String, as item: Item) throws(SaveProblem) {
    SecItemDelete(query(item) as CFDictionary)
    var q = query(item)
    q[kSecValueData as String] = Data(value.utf8)
    q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    let status = SecItemAdd(q as CFDictionary, nil)
    guard status == errSecSuccess else { throw .keychain(status) }
    if sharedGroup == nil { throw .noSharedGroup }
  }

  static func remove(_ item: Item) {
    SecItemDelete(query(item) as CFDictionary)
  }
}
