import Foundation
import Testing

@Suite struct OpenInBBTests {
  @Test func `only https links are passed on`() {
    #expect(OpenInBB.isForwardable(URL(string: "https://bb.example.com/projects/p/threads/t")!))
    #expect(!OpenInBB.isForwardable(URL(string: "http://bb.example.com/x")!))
    #expect(!OpenInBB.isForwardable(URL(string: "bb://projects/p")!))
    #expect(!OpenInBB.isForwardable(URL(string: "file:///etc/hosts")!))
  }

  @Test func `the scheme link keeps the path and the query`() {
    #expect(OpenInBB.schemeLink(for: URL(string: "https://bb.example.com/projects/p/threads/t?x=1")!)?.absoluteString
            == "bb://projects/p/threads/t?x=1")
    #expect(OpenInBB.schemeLink(for: URL(string: "https://bb.example.com")!)?.absoluteString == "bb://")
    #expect(OpenInBB.schemeLink(for: URL(string: "http://bb.example.com/x")!) == nil)
  }

  @Test func `a feed with only a home address still gives a tap link`() throws {
    let json = #"{"ok":true,"cooking":0,"needsYou":0,"top":null,"needs":[],"home":"https://bb.example.com"}"#
    let now = try JSONDecoder().decode(BBNow.self, from: Data(json.utf8))
    #expect(now.home?.absoluteString == "https://bb.example.com")
    #expect(NowDisplay(now: now, problem: nil, fetchedAt: nil).tapURL?.absoluteString == "https://bb.example.com")
  }

  @Test func `an empty home gives no tap link`() throws {
    let json = #"{"ok":true,"cooking":0,"needsYou":0,"top":null,"needs":[],"home":""}"#
    let now = try JSONDecoder().decode(BBNow.self, from: Data(json.utf8))
    #expect(now.home == nil)
    #expect(NowDisplay(now: now, problem: nil, fetchedAt: nil).tapURL == nil)
  }
}
