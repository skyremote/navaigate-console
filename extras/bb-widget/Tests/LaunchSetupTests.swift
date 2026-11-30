import Testing
import Foundation

@Suite struct LaunchSetupTests {
  @Test func `an https address and a token are both taken`() {
    let found = LaunchSetup.values(from: ["BB_WIDGET_ADDRESS": " https://bb.example.com/now ", "BB_WIDGET_TOKEN": " abc123\n"])
    #expect(found.address == "https://bb.example.com/now")
    #expect(found.token == "abc123")
  }

  @Test func `an http or junk address is left out, and the token still counts`() {
    #expect(LaunchSetup.values(from: ["BB_WIDGET_ADDRESS": "http://bb.example.com/now", "BB_WIDGET_TOKEN": "t"]).address == nil)
    #expect(LaunchSetup.values(from: ["BB_WIDGET_ADDRESS": "not an address", "BB_WIDGET_TOKEN": "t"]).token == "t")
  }

  @Test func `an empty environment or an empty token gives nothing`() {
    let none = LaunchSetup.values(from: [:])
    #expect(none.address == nil && none.token == nil)
    #expect(LaunchSetup.values(from: ["BB_WIDGET_TOKEN": "   "]).token == nil)
  }
}
