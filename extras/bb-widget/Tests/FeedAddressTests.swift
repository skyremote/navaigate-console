import Foundation
import Testing

// The address the owner types: only https with a server name gets through.

struct FeedAddressTests {
  @Test(arguments: [
    "https://bb.example.com/now",
    "https://bb.example.com/api/v1/plugins/duo-layout/http/now",
    "HTTPS://bb.example.com/now",
    "https://bb.example.com:8443/now",
    "  https://bb.example.com/now\n",
  ])
  func `an https address is accepted`(text: String) throws {
    let url = try FeedAddress.check(text).get()
    #expect(url.scheme?.lowercased() == "https")
    #expect(url.host == "bb.example.com")
  }

  @Test func `spaces around the address are trimmed`() throws {
    #expect(try FeedAddress.check("  https://bb.example.com/now ").get().absoluteString == "https://bb.example.com/now")
  }

  @Test(arguments: ["", "   ", "\n"])
  func `an empty address is refused`(text: String) {
    #expect(FeedAddress.check(text) == .failure(.empty))
  }

  @Test(arguments: ["http://bb.example.com/now", "HTTP://bb.example.com/now"])
  func `a plain http address is refused`(text: String) {
    #expect(FeedAddress.check(text) == .failure(.notHTTPS))
  }

  @Test(arguments: [
    "hello",
    "bb.example.com/now",
    "https://",
    "https:///now",
    "https://bb example.com/now",
    "ftp://bb.example.com/now",
    "javascript:alert(1)",
    "https://user:secret@bb.example.com/now",
    "https://.example.com/now",
  ])
  func `junk is refused`(text: String) {
    #expect(FeedAddress.check(text) == .failure(.notAnAddress))
  }

  @Test func `the messages say what to do`() {
    #expect(FeedAddress.Problem.notHTTPS.message == "The address must start with https://")
    #expect(FeedAddress.placeholder == "https://your-address/now")
  }
}
