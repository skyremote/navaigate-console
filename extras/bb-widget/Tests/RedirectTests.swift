import Foundation
import Testing

/// Answers the first address with a redirect to another host, and records every address asked for.
final class RedirectingProtocol: URLProtocol, @unchecked Sendable {
  nonisolated(unsafe) static var asked: [String] = []
  nonisolated(unsafe) static var sawTokenAtTarget = false

  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

  override func startLoading() {
    let url = request.url!
    Self.asked.append(url.absoluteString)
    if url.host == "elsewhere.example.com" {
      Self.sawTokenAtTarget = request.value(forHTTPHeaderField: "Authorization") != nil
      let answer = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
      client?.urlProtocol(self, didReceive: answer, cacheStoragePolicy: .notAllowed)
      client?.urlProtocol(self, didLoad: Data(#"{"ok":true,"cooking":9,"needsYou":9}"#.utf8))
      client?.urlProtocolDidFinishLoading(self)
      return
    }
    let target = URL(string: "https://elsewhere.example.com/now")!
    let redirect = HTTPURLResponse(url: url, statusCode: 302, httpVersion: nil, headerFields: ["Location": target.absoluteString])!
    var next = request
    next.url = target
    client?.urlProtocol(self, wasRedirectedTo: next, redirectResponse: redirect)
    // When the session refuses the redirect, the 302 itself is the answer.
    client?.urlProtocol(self, didReceive: redirect, cacheStoragePolicy: .notAllowed)
    client?.urlProtocolDidFinishLoading(self)
  }

  override func stopLoading() {}
}

@Suite(.serialized) struct RedirectTests {
  @Test func `a redirect is not followed, so the token never reaches another host`() async throws {
    RedirectingProtocol.asked = []
    RedirectingProtocol.sawTokenAtTarget = false
    let session = FeedTransport.makeSession(protocols: [RedirectingProtocol.self])
    var request = URLRequest(url: URL(string: "https://bb.example.com/now")!, timeoutInterval: 10)
    request.setValue("Bearer secret", forHTTPHeaderField: "Authorization")

    let (_, response) = try await session.data(for: request)

    #expect((response as? HTTPURLResponse)?.statusCode == 302)
    #expect(RedirectingProtocol.asked == ["https://bb.example.com/now"])
    #expect(!RedirectingProtocol.sawTokenAtTarget)
  }

  @Test func `a redirect answer reads as not bb`() {
    #expect(throws: FeedProblem.notBB) { try NowFeed.interpret(Data(), status: 302, contentType: "text/html") }
  }

  @Test func `only https links are read from the feed`() throws {
    let json = #"{"ok":true,"cooking":1,"needsYou":1,"home":"http://bb.example.com","top":{"title":"A","url":"tel:123"},"needs":[{"title":"B","url":"bb://x"},{"title":"C","url":"https://bb.example.com/c"}]}"#
    let now = try JSONDecoder().decode(BBNow.self, from: Data(json.utf8))
    #expect(now.home == nil)
    #expect(now.top?.url == nil)
    #expect(now.needs.map(\.url?.absoluteString) == [nil, "https://bb.example.com/c"])
  }
}
