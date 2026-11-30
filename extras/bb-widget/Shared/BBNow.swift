import Foundation
import OSLog

// What bb is doing right now, as the feed on the Mac reports it. Shared by the app, the widget and the tests.

/// One answer from the feed. Decoding is lenient: unknown fields are ignored, and a missing
/// or odd field falls back to a sensible value instead of failing the whole answer.
nonisolated struct BBNow: Decodable, Equatable, Sendable {
  enum ChatState: String, Sendable {
    case cooking
    case needsYou = "needs-you"
    case idle
    case unknown
  }

  struct Chat: Decodable, Equatable, Sendable {
    var title: String
    var provider: String?
    var state: ChatState
    /// Where the chat opens in bb. Nil when the feed sends an empty string (no public bb address).
    var url: URL?

    init(title: String, provider: String? = nil, state: ChatState = .unknown, url: URL? = nil) {
      self.title = title
      self.provider = provider
      self.state = state
      self.url = url
    }

    private enum CodingKeys: String, CodingKey { case title, provider, state, url }

    init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: CodingKeys.self)
      title = BBNow.text(c, .title) ?? "Untitled chat"
      provider = BBNow.text(c, .provider)
      state = BBNow.text(c, .state).flatMap(ChatState.init(rawValue:)) ?? .unknown
      url = BBNow.link(c, .url)
    }
  }

  struct Need: Decodable, Equatable, Sendable {
    var title: String
    var url: URL?

    init(title: String, url: URL? = nil) {
      self.title = title
      self.url = url
    }

    private enum CodingKeys: String, CodingKey { case title, url }

    init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: CodingKeys.self)
      title = BBNow.text(c, .title) ?? "Untitled chat"
      url = BBNow.link(c, .url)
    }
  }

  /// The feed sends at most four; any more are dropped so the large widget never overflows.
  static let needsLimit = 4

  var ok: Bool
  var error: String?
  var updatedAt: Date?
  var host: String?
  var cooking: Int
  var needsYou: Int
  var top: Chat?
  var needs: [Need]
  /// bb's own public address, when the owner set one. A tap opens it when there is no chat to open.
  var home: URL?

  init(ok: Bool = true, error: String? = nil, updatedAt: Date? = nil, host: String? = nil,
       cooking: Int, needsYou: Int, top: Chat? = nil, needs: [Need] = [], home: URL? = nil) {
    self.home = home
    self.ok = ok
    self.error = error
    self.updatedAt = updatedAt
    self.host = host
    self.cooking = cooking
    self.needsYou = needsYou
    self.top = top
    self.needs = Array(needs.prefix(Self.needsLimit))
  }

  private enum CodingKeys: String, CodingKey { case ok, error, updatedAt, host, cooking, needsYou, top, needs, home }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    ok = (try? c.decodeIfPresent(Bool.self, forKey: .ok)) ?? true
    error = Self.text(c, .error)
    updatedAt = Self.text(c, .updatedAt).flatMap(Self.date(from:))
    host = Self.text(c, .host)
    cooking = Self.count(c, .cooking)
    needsYou = Self.count(c, .needsYou)
    top = try? c.decodeIfPresent(Chat.self, forKey: .top)
    let items = (try? c.decodeIfPresent([Lenient<Need>].self, forKey: .needs)) ?? []
    needs = Array(items.compactMap(\.value).prefix(Self.needsLimit))
    home = Self.link(c, .home)
  }

  /// Made-up numbers for the widget gallery and the placeholder. They match the feed's own example.
  static let sample = BBNow(
    updatedAt: date(from: "2026-11-30T01:03:11.311Z"),
    host: "Studio",
    cooking: 4,
    needsYou: 12,
    top: Chat(title: "Some chat", provider: "Claude", state: .cooking,
              url: URL(string: "https://bb.example.com/projects/p/threads/t")),
    needs: [
      Need(title: "Another chat"),
    ])

  // MARK: Lenient field readers

  /// A non-empty string, or nil for a missing, empty or non-string value.
  fileprivate static func text<K: CodingKey>(_ c: KeyedDecodingContainer<K>, _ key: K) -> String? {
    guard let value = try? c.decodeIfPresent(String.self, forKey: key) else { return nil }
    let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
    return trimmed.isEmpty ? nil : trimmed
  }

  /// An https address, or nil (also for the empty string the feed sends when there is no link).
  /// Nothing else is ever opened from the feed: no http, and no other scheme.
  fileprivate static func link<K: CodingKey>(_ c: KeyedDecodingContainer<K>, _ key: K) -> URL? {
    guard let text = text(c, key), let url = URL(string: text), url.scheme?.lowercased() == "https",
          url.host != nil else { return nil }
    return url
  }

  /// A whole number of zero or more. Accepts 3 or 3.0; anything else counts as 0.
  fileprivate static func count<K: CodingKey>(_ c: KeyedDecodingContainer<K>, _ key: K) -> Int {
    if let n = try? c.decodeIfPresent(Int.self, forKey: key) { return max(0, n) }
    if let d = try? c.decodeIfPresent(Double.self, forKey: key), d.isFinite { return max(0, Int(d)) }
    return 0
  }

  /// ISO 8601, with or without fractional seconds.
  static func date(from text: String) -> Date? {
    if let d = try? Date(text, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)) { return d }
    return try? Date(text, strategy: Date.ISO8601FormatStyle())
  }
}

/// Decodes a list item, or nothing if that one item is malformed, so one bad item does not lose the list.
nonisolated private struct Lenient<Value: Decodable & Sendable>: Decodable, Sendable {
  let value: Value?
  init(from decoder: Decoder) throws { value = try? Value(from: decoder) }
}

// MARK: - Problems

/// Why the feed did not answer, in plain words.
nonisolated enum FeedProblem: Error, Equatable, Sendable {
  /// No address or no token saved yet.
  case notSetUp
  case badAddress
  case tokenRefused
  /// Something other than bb answered: a sign-in page, a web page, a wrong address.
  case notBB
  case server(status: Int, message: String?)
  case network
  /// The request was cancelled (the screen moved on, a second load started, the app left the
  /// foreground). Never a problem to show: the screen keeps what it had and the next load decides.
  case cancelled

  /// One short line for the widget.
  var short: String {
    switch self {
    case .notSetUp: "Open bb Widget and add your address and token"
    case .badAddress: "The address is not valid."
    case .tokenRefused: "The token is wrong."
    case .notBB: "That address did not answer as bb."
    case .server(let status, _): "bb had a problem (\(status))."
    case .network: "Cannot reach bb right now."
    case .cancelled: ""
    }
  }

  /// A fuller line for the app.
  var message: String {
    switch self {
    case .notSetUp: "Add your address and token, then press Save."
    case .badAddress: "The address must start with https:// and name a server."
    case .tokenRefused: "The token is wrong. Copy it again from your Mac."
    case .notBB: "That address did not answer as bb. Check the address."
    case .server(let status, let message):
      "bb had a problem (\(status))" + (message.map { ": \($0)" } ?? ".")
    case .network: "Could not reach the address."
    case .cancelled: ""
    }
  }
}

// MARK: - Fetching

/// Every GET to the Mac goes through here: a cancelled request becomes `.cancelled` (never shown), a
/// real transport failure is tried once more after about a second, and only then becomes `.network`.
/// The URLError code goes to the log; the request and its token never do.
nonisolated enum FeedTransport {
  typealias Fetch = @Sendable (URLRequest) async throws -> (Data, URLResponse)
  /// The session every request uses: no cookies or disk cache, and it never follows a redirect.
  /// The feed address never redirects, and a redirect could carry the token on to another host.
  static let session = makeSession()
  static let live: Fetch = { try await session.data(for: $0) }

  /// `protocols` lets a test answer the requests itself.
  static func makeSession(protocols: [AnyClass] = []) -> URLSession {
    let configuration = URLSessionConfiguration.ephemeral
    if !protocols.isEmpty { configuration.protocolClasses = protocols }
    return URLSession(configuration: configuration, delegate: RefuseRedirects(), delegateQueue: nil)
  }
  private static let log = Logger(subsystem: Bundle.main.bundleIdentifier ?? "bbwidget", category: "feed")

  static func classify(_ error: any Error) -> FeedProblem {
    if error is CancellationError { return .cancelled }
    if let url = error as? URLError, url.code == .cancelled { return .cancelled }
    return .network
  }

  static func load(_ request: URLRequest, retry: Bool = true, pause: Duration = .seconds(1), fetch: Fetch = live) async throws(FeedProblem) -> (Data, URLResponse) {
    do { return try await fetch(request) } catch {
      note(error, attempt: 1)
      let problem = classify(error)
      if problem == .cancelled || Task.isCancelled { throw .cancelled }
      if !retry { throw problem }
      do { try await Task.sleep(for: pause) } catch { throw .cancelled }
      do { return try await fetch(request) } catch {
        note(error, attempt: 2)
        throw classify(error)
      }
    }
  }

  private static func note(_ error: any Error, attempt: Int) {
    let code = (error as? URLError).map { String($0.code.rawValue) } ?? (error is CancellationError ? "CancellationError" : "other")
    log.notice("feed request failed, attempt \(attempt), URLError code \(code, privacy: .public)")
  }
}

/// Answers every redirect with "do not follow". The 3xx answer itself comes back to the caller.
nonisolated final class RefuseRedirects: NSObject, URLSessionTaskDelegate, Sendable {
  func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                  newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
    completionHandler(nil)
  }
}

nonisolated enum NowFeed {
  /// Fetches the feed once. Returns the answer and its raw bytes (for the cache).
  /// The token goes in the request header and nowhere else: never into a log or a message.
  static func fetch(address: String?, token: String?, fetch: FeedTransport.Fetch = FeedTransport.live) async throws(FeedProblem) -> (BBNow, Data) {
    guard let address, !address.isEmpty, let token, !token.isEmpty else { throw .notSetUp }
    guard case .success(let url) = FeedAddress.check(address) else { throw .badAddress }

    var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")

    let (data, response) = try await FeedTransport.load(request, fetch: fetch)
    guard let http = response as? HTTPURLResponse else { throw .network }
    let now = try interpret(data, status: http.statusCode, contentType: http.value(forHTTPHeaderField: "Content-Type"))
    return (now, data)
  }

  /// Turns one HTTP answer into a feed answer or a problem. Kept apart from the network so it can be tested.
  static func interpret(_ data: Data, status: Int, contentType: String?) throws(FeedProblem) -> BBNow {
    if status == 401 { throw .tokenRefused }
    let isJSON = (contentType ?? "").lowercased().contains("json")
    // A sign-in page, a web page or anything else that is not JSON: not bb.
    if !isJSON { throw .notBB }
    let decoded = try? JSONDecoder().decode(BBNow.self, from: data)
    if status == 404 { throw .notBB }
    guard (200..<300).contains(status) else { throw .server(status: status, message: decoded?.error) }
    // JSON, but not shaped like the feed (a list, a number, someone else's API).
    guard let decoded else { throw .notBB }
    guard decoded.ok else { throw .server(status: status, message: decoded.error) }
    return decoded
  }
}

// MARK: - Last good answer

/// Keeps the last good answer, so the widget can still show numbers when bb cannot be reached.
/// It is kept per address: after the address changes, old numbers from another bb are not shown.
nonisolated struct FeedCache {
  let defaults: UserDefaults
  private static let dataKey = "nowFeed.lastGood"
  private static let atKey = "nowFeed.lastGoodAt"
  private static let addressKey = "nowFeed.lastGoodAddress"

  /// How long a kept answer is good enough to show again without asking bb. Every tap on a widget
  /// button makes the system redraw the widget, so without this each tap would cost a fetch.
  static let freshFor: TimeInterval = 2 * 60

  /// True when an answer fetched at `fetchedAt` may be shown at `date` without a network call.
  /// A fetch time in the future (the phone's clock moved back) never counts as fresh.
  static func isFresh(fetchedAt: Date, at date: Date, maxAge: TimeInterval = freshFor) -> Bool {
    let age = date.timeIntervalSince(fetchedAt)
    return age >= 0 && age < maxAge
  }

  func save(_ data: Data, address: String, at date: Date = Date()) {
    defaults.set(data, forKey: Self.dataKey)
    defaults.set(date, forKey: Self.atKey)
    defaults.set(address, forKey: Self.addressKey)
  }

  func load(address: String?) -> (now: BBNow, fetchedAt: Date)? {
    guard let address, defaults.string(forKey: Self.addressKey) == address,
          let data = defaults.data(forKey: Self.dataKey),
          let now = try? JSONDecoder().decode(BBNow.self, from: data) else { return nil }
    return (now, defaults.object(forKey: Self.atKey) as? Date ?? Date.distantPast)
  }
}

// MARK: - What the widget shows

/// The numbers to show (fresh or last good) and the problem, if any, in one value the views read.
nonisolated struct NowDisplay: Equatable, Sendable {
  var now: BBNow?
  var problem: FeedProblem?
  /// When the numbers were fetched by the phone.
  var fetchedAt: Date?

  /// A fresh answer wins. On a problem, keep the last good numbers, except when nothing is set up:
  /// then old numbers would only mislead.
  static func resolve(_ result: Result<BBNow, FeedProblem>, cached: (now: BBNow, fetchedAt: Date)?, at date: Date) -> NowDisplay {
    switch result {
    case .success(let now): return NowDisplay(now: now, problem: nil, fetchedAt: date)
    case .failure(.notSetUp): return NowDisplay(now: nil, problem: .notSetUp, fetchedAt: nil)
    // Cancelled: show what was kept, with no problem line; the next load decides.
    case .failure(.cancelled): return NowDisplay(now: cached?.now, problem: nil, fetchedAt: cached?.fetchedAt)
    case .failure(let problem): return NowDisplay(now: cached?.now, problem: problem, fetchedAt: cached?.fetchedAt)
    }
  }

  static let sample = NowDisplay(now: .sample, problem: nil, fetchedAt: BBNow.sample.updatedAt)
  static let notSetUp = NowDisplay(now: nil, problem: .notSetUp, fetchedAt: nil)

  var isQuiet: Bool { now.map { $0.cooking == 0 && $0.needsYou == 0 } ?? false }

  /// The time printed as "updated HH:mm": bb's own time if it sent one, else when the phone fetched it.
  var updatedAt: Date? { now?.updatedAt ?? fetchedAt }

  /// Where a tap on the whole widget goes: the top chat in bb, or nowhere (the app opens) when there is no link.
  /// Where a tap on the widget goes: the top chat, else bb itself. Nil when the feed carries no address.
  var tapURL: URL? { now?.top?.url ?? now?.home }
}

/// Plain words for the numbers. The widget and the app use the same phrases.
nonisolated enum NowText {
  static let allQuiet = "All quiet"

  static func cooking(_ n: Int) -> String { "\(n) cooking" }

  static func needYou(_ n: Int) -> String { n == 1 ? "1 needs you" : "\(n) need you" }

  /// "4 cooking, 12 need you", or "All quiet".
  static func summary(_ now: BBNow) -> String {
    now.cooking == 0 && now.needsYou == 0 ? allQuiet : "\(cooking(now.cooking)), \(needYou(now.needsYou))"
  }

  /// The line in the app: "bb answered: 4 cooking, 12 need you".
  static func answered(_ now: BBNow) -> String {
    now.cooking == 0 && now.needsYou == 0 ? "bb answered: all quiet" : "bb answered: \(summary(now))"
  }

  /// "updated 01:03", in the phone's time zone unless told otherwise.
  static func updated(_ date: Date, timeZone: TimeZone = .current) -> String {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = timeZone
    let c = calendar.dateComponents([.hour, .minute], from: date)
    return String(format: "updated %02d:%02d", c.hour ?? 0, c.minute ?? 0)
  }

  /// "Claude, cooking" under the top chat's title.
  static func detail(_ chat: BBNow.Chat) -> String? {
    let state: String? = switch chat.state {
    case .cooking: "cooking"
    case .needsYou: "needs you"
    case .idle: "idle"
    case .unknown: nil
    }
    let parts = [chat.provider, state].compactMap { $0 }
    return parts.isEmpty ? nil : parts.joined(separator: ", ")
  }
}
