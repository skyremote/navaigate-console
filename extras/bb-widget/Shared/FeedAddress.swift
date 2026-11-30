import Foundation

/// The feed address the owner types in. Only https is accepted: the token travels with every request.
nonisolated enum FeedAddress {
  enum Problem: Error, Equatable, Sendable {
    case empty
    case notHTTPS
    case notAnAddress

    var message: String {
      switch self {
      case .empty: "Add the address of your bb feed."
      case .notHTTPS: "The address must start with https://"
      case .notAnAddress: "That is not a web address. It should look like https://your-address/now"
      }
    }
  }

  static let placeholder = "https://your-address/now"

  /// Trims spaces, then accepts only an https address with a server name and nothing odd in it.
  static func check(_ text: String) -> Result<URL, Problem> {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { return .failure(.empty) }
    if trimmed.contains(where: \.isWhitespace) { return .failure(.notAnAddress) }
    guard let components = URLComponents(string: trimmed), let scheme = components.scheme?.lowercased() else {
      return .failure(.notAnAddress)
    }
    guard scheme == "https" else {
      return scheme == "http" ? .failure(.notHTTPS) : .failure(.notAnAddress)
    }
    guard let host = components.host, !host.isEmpty, !host.hasPrefix("."), !host.hasSuffix("."),
          components.user == nil, components.password == nil,
          let url = components.url else { return .failure(.notAnAddress) }
    return .success(url)
  }
}
