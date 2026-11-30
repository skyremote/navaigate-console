import Foundation
import Testing

// The feed (GET <address> with a bearer token): decoding, the answers, and the words the widget and app show.

private func decode(_ json: String) throws -> BBNow {
  try JSONDecoder().decode(BBNow.self, from: Data(json.utf8))
}

/// The feed's own example, byte for byte the shape the Mac sends.
private let fullAnswer = """
{"ok":true,"updatedAt":"2026-11-30T01:03:11.311Z","host":"Studio","cooking":4,"needsYou":12,
 "top":{"title":"Some chat","provider":"Claude","state":"cooking","url":"https://bb.example.com/projects/p/threads/t"},
 "needs":[{"title":"Another chat","url":""}]}
"""

/// 2026-11-30T01:03:11.311Z
private let exampleTime = Date(timeIntervalSince1970: 1_796_000_591.311)

struct NowFeedDecodingTests {
  @Test func `the full example decodes field for field`() throws {
    let now = try decode(fullAnswer)
    #expect(now.ok)
    #expect(now.host == "Studio")
    #expect(now.cooking == 4)
    #expect(now.needsYou == 12)
    let at = try #require(now.updatedAt)
    #expect(abs(at.timeIntervalSince(exampleTime)) < 0.001)
    let top = try #require(now.top)
    #expect(top.title == "Some chat")
    #expect(top.provider == "Claude")
    #expect(top.state == .cooking)
    #expect(top.url?.absoluteString == "https://bb.example.com/projects/p/threads/t")
    #expect(now.needs == [BBNow.Need(title: "Another chat", url: nil)])
    #expect(now == BBNow.sample)
  }

  @Test func `top can be null and needs can be empty`() throws {
    let now = try decode(#"{ "ok": true, "cooking": 0, "needsYou": 2, "top": null, "needs": [] }"#)
    #expect(now.top == nil)
    #expect(now.needs.isEmpty)
    #expect(now.needsYou == 2)
    #expect(NowDisplay(now: now).tapURL == nil)
  }

  @Test func `missing optional fields do not fail the decode`() throws {
    let now = try decode(#"{ "cooking": 3 }"#)
    #expect(now.ok)
    #expect(now.cooking == 3)
    #expect(now.needsYou == 0)
    #expect(now.updatedAt == nil)
    #expect(now.host == nil)
    #expect(now.top == nil)
    #expect(now.needs.isEmpty)

    let bare = try decode(#"{ "top": { "url": "https://bb.example.com/x" }, "needs": [ { } ] }"#)
    #expect(bare.top?.title == "Untitled chat")
    #expect(bare.top?.provider == nil)
    #expect(bare.top?.state == .unknown)
    #expect(bare.needs.map(\.title) == ["Untitled chat"])
    #expect(bare.needs.first?.url == nil)
  }

  @Test func `an empty url means no link, and the widget sets no tap address`() throws {
    let now = try decode("""
    { "cooking": 1, "needsYou": 1,
      "top": { "title": "A chat", "state": "needs-you", "url": "" },
      "needs": [ { "title": "A chat", "url": "" }, { "title": "Spaces", "url": "   " } ] }
    """)
    #expect(now.top?.title == "A chat")
    #expect(now.top?.url == nil)
    #expect(now.needs.map(\.url) == [nil, nil])
    #expect(NowDisplay(now: now).tapURL == nil)
    #expect(NowDisplay(now: .sample).tapURL?.absoluteString == "https://bb.example.com/projects/p/threads/t")
  }

  @Test func `unknown fields and odd values are ignored`() throws {
    let now = try decode("""
    {
      "ok": true, "version": 7, "extra": { "nested": [1, 2] },
      "updatedAt": "2026-11-29T01:10:00Z",
      "cooking": 2.0, "needsYou": -4,
      "top": { "title": "  A chat  ", "state": "thinking-hard", "url": "not a link", "colour": "red" },
      "needs": [ { "title": "One" }, 42, { "title": "Two", "url": "javascript:alert(1)" },
                 { "title": "Three" }, { "title": "Four" }, { "title": "Five" } ]
    }
    """)
    #expect(now.cooking == 2)
    #expect(now.needsYou == 0)
    #expect(now.updatedAt == Date(timeIntervalSince1970: 1_795_914_600))
    #expect(now.top?.title == "A chat")
    #expect(now.top?.state == .unknown)
    #expect(now.top?.url == nil)
    #expect(now.needs.map(\.title) == ["One", "Two", "Three", "Four"])
    #expect(now.needs[1].url == nil)
  }

  @Test(arguments: [("needs-you", BBNow.ChatState.needsYou), ("idle", .idle), ("cooking", .cooking)])
  func `every state the feed sends is understood`(raw: String, state: BBNow.ChatState) throws {
    let now = try decode(#"{ "top": { "title": "x", "state": "\#(raw)" } }"#)
    #expect(now.top?.state == state)
  }
}

struct NowFeedAnswerTests {
  private let json = "application/json; charset=utf-8"

  @Test func `a good answer comes through`() throws {
    let now = try NowFeed.interpret(Data(fullAnswer.utf8), status: 200, contentType: json)
    #expect(now.cooking == 4)
  }

  @Test func `401 means the token is wrong`() {
    #expect(throws: FeedProblem.tokenRefused) {
      try NowFeed.interpret(Data(#"{"ok":false,"error":"unauthorised"}"#.utf8), status: 401, contentType: json)
    }
    #expect(throws: FeedProblem.tokenRefused) {
      try NowFeed.interpret(Data("Unauthorised".utf8), status: 401, contentType: "text/plain")
    }
  }

  @Test(arguments: [(200, "text/html"), (302, "text/html"), (404, "text/plain"), (200, nil as String?)])
  func `an answer that is not JSON means something other than bb answered`(status: Int, type: String?) {
    #expect(throws: FeedProblem.notBB) {
      try NowFeed.interpret(Data("<html>Sign in</html>".utf8), status: status, contentType: type)
    }
  }

  @Test func `JSON that is not shaped like the feed is not bb either`() {
    #expect(throws: FeedProblem.notBB) {
      try NowFeed.interpret(Data("[1,2,3]".utf8), status: 200, contentType: json)
    }
    #expect(throws: FeedProblem.notBB) {
      try NowFeed.interpret(Data(#"{"error":"no route"}"#.utf8), status: 404, contentType: json)
    }
  }

  @Test func `a server error keeps its reason`() {
    #expect(throws: FeedProblem.server(status: 500, message: "bb is restarting")) {
      try NowFeed.interpret(Data(#"{"ok":false,"error":"bb is restarting"}"#.utf8), status: 500, contentType: json)
    }
    #expect(throws: FeedProblem.server(status: 200, message: "not ready")) {
      try NowFeed.interpret(Data(#"{"ok":false,"error":"not ready"}"#.utf8), status: 200, contentType: json)
    }
  }

  @Test func `nothing set up stops before any request`() async {
    await #expect(throws: FeedProblem.notSetUp) { try await NowFeed.fetch(address: nil, token: "abc") }
    await #expect(throws: FeedProblem.notSetUp) { try await NowFeed.fetch(address: "https://bb.example.com/now", token: nil) }
    await #expect(throws: FeedProblem.notSetUp) { try await NowFeed.fetch(address: "", token: "") }
  }

  @Test func `a plain http address is refused before any request`() async {
    await #expect(throws: FeedProblem.badAddress) {
      try await NowFeed.fetch(address: "http://bb.example.com/now", token: "abc") { _ in
        Issue.record("no request should be made")
        throw URLError(.badURL)
      }
    }
  }

  @Test func `the request carries the token as a bearer header and asks for JSON`() async throws {
    let seen = Seen()
    let (now, _) = try await NowFeed.fetch(address: " https://bb.example.com/now ", token: "abc") { request in
      await seen.keep(request)
      let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil,
                                     headerFields: ["Content-Type": "application/json"])!
      return (Data(fullAnswer.utf8), response)
    }
    #expect(now.cooking == 4)
    let request = try #require(await seen.request)
    #expect(request.url?.absoluteString == "https://bb.example.com/now")
    #expect(request.httpMethod == "GET")
    #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer abc")
    #expect(request.value(forHTTPHeaderField: "Accept") == "application/json")
  }
}

private actor Seen {
  var request: URLRequest?
  func keep(_ r: URLRequest) { request = r }
}

struct NowTextTests {
  @Test func `the app line says what bb answered`() {
    #expect(NowText.answered(BBNow(cooking: 4, needsYou: 12)) == "bb answered: 4 cooking, 12 need you")
    #expect(NowText.answered(BBNow(cooking: 0, needsYou: 0)) == "bb answered: all quiet")
  }

  @Test func `zero cooking and zero needs says All quiet`() {
    #expect(NowText.summary(BBNow(cooking: 0, needsYou: 0)) == "All quiet")
    #expect(NowText.summary(BBNow(cooking: 0, needsYou: 3)) == "0 cooking, 3 need you")
    #expect(NowText.summary(BBNow(cooking: 2, needsYou: 0)) == "2 cooking, 0 need you")
    #expect(NowDisplay(now: BBNow(cooking: 0, needsYou: 0)).isQuiet)
    #expect(!NowDisplay(now: BBNow(cooking: 1, needsYou: 0)).isQuiet)
  }

  @Test func `one chat needs you, two chats need you`() {
    #expect(NowText.needYou(1) == "1 needs you")
    #expect(NowText.needYou(0) == "0 need you")
    #expect(NowText.needYou(10) == "10 need you")
  }

  @Test func `updated time is HH mm in the phone's zone`() {
    let at = Date(timeIntervalSince1970: 1_795_914_600) // 01:10 UTC
    #expect(NowText.updated(at, timeZone: TimeZone(identifier: "UTC")!) == "updated 01:10")
    #expect(NowText.updated(at, timeZone: TimeZone(identifier: "Europe/Berlin")!) == "updated 02:10")
  }

  @Test func `the top chat detail names the provider and state`() {
    #expect(NowText.detail(BBNow.Chat(title: "x", provider: "Claude", state: .cooking)) == "Claude, cooking")
    #expect(NowText.detail(BBNow.Chat(title: "x", provider: nil, state: .needsYou)) == "needs you")
    #expect(NowText.detail(BBNow.Chat(title: "x")) == nil)
  }

  @Test func `the problem lines are plain words`() {
    #expect(FeedProblem.notSetUp.short == "Open bb Widget and add your address and token")
    #expect(FeedProblem.tokenRefused.message == "The token is wrong. Copy it again from your Mac.")
    #expect(FeedProblem.notBB.message == "That address did not answer as bb. Check the address.")
    #expect(FeedProblem.network.message == "Could not reach the address.")
    #expect(FeedProblem.server(status: 500, message: nil).message == "bb had a problem (500).")
    #expect(FeedProblem.server(status: 503, message: "busy").message == "bb had a problem (503): busy")
  }
}

struct NowDisplayTests {
  private let cached = (now: BBNow(cooking: 2, needsYou: 5), fetchedAt: Date(timeIntervalSince1970: 1_000))
  private let at = Date(timeIntervalSince1970: 2_000)

  @Test func `a fresh answer wins`() {
    let display = NowDisplay.resolve(.success(BBNow(cooking: 1, needsYou: 0)), cached: cached, at: at)
    #expect(display.now?.cooking == 1)
    #expect(display.problem == nil)
    #expect(display.fetchedAt == at)
  }

  @Test(arguments: [FeedProblem.network, .notBB, .tokenRefused, .server(status: 502, message: nil)])
  func `on a problem the last good numbers stay`(problem: FeedProblem) {
    let display = NowDisplay.resolve(.failure(problem), cached: cached, at: at)
    #expect(display.now == cached.now)
    #expect(display.problem == problem)
    #expect(display.updatedAt == cached.fetchedAt)
  }

  @Test func `on a problem with nothing cached there are no numbers`() {
    let display = NowDisplay.resolve(.failure(.network), cached: nil, at: at)
    #expect(display.now == nil)
    #expect(display.problem == .network)
  }

  @Test func `nothing set up drops old numbers`() {
    let display = NowDisplay.resolve(.failure(.notSetUp), cached: cached, at: at)
    #expect(display.now == nil)
    #expect(display.problem == .notSetUp)
  }

  @Test func `a cancelled fetch shows the kept answer with no problem`() {
    let display = NowDisplay.resolve(.failure(.cancelled), cached: cached, at: at)
    #expect(display.problem == nil)
    #expect(display.now == cached.now)
  }
}

struct FeedCacheTests {
  private func freshDefaults() -> UserDefaults {
    let name = "bbwidget.tests.\(UUID().uuidString)"
    let defaults = UserDefaults(suiteName: name)!
    defaults.removePersistentDomain(forName: name)
    return defaults
  }

  @Test func `the last good answer comes back for the same address only`() throws {
    let cache = FeedCache(defaults: freshDefaults())
    let at = Date(timeIntervalSince1970: 5_000)
    cache.save(Data(fullAnswer.utf8), address: "https://bb.example.com/now", at: at)
    let kept = try #require(cache.load(address: "https://bb.example.com/now"))
    #expect(kept.now.cooking == 4)
    #expect(kept.fetchedAt == at)
    #expect(cache.load(address: "https://other.example.com/now") == nil)
    #expect(cache.load(address: nil) == nil)
  }
}
