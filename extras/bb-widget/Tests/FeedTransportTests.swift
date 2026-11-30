import Foundation
import Testing

// A cancelled request is never a problem to show; a real failure is tried once more before it counts.

private actor Calls {
  var count = 0
  func next() -> Int { count += 1; return count }
}

private let ok: (Data, URLResponse) = (Data("{}".utf8), HTTPURLResponse(url: URL(string: "https://bb.example.com")!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
private let request = URLRequest(url: URL(string: "https://bb.example.com/now")!)

struct FeedTransportTests {
  @Test func `a cancelled request is cancelled, never a network problem, and is not tried again`() async {
    let calls = Calls()
    for error in [URLError(.cancelled) as any Error, CancellationError()] {
      await #expect(throws: FeedProblem.cancelled) {
        try await FeedTransport.load(request, pause: .milliseconds(1)) { _ in _ = await calls.next(); throw error }
      }
    }
    #expect(await calls.count == 2)
  }

  @Test func `a real transport failure is tried once more, and a second success answers`() async throws {
    let calls = Calls()
    let (data, _) = try await FeedTransport.load(request, pause: .milliseconds(1)) { _ in
      if await calls.next() == 1 { throw URLError(.networkConnectionLost) }
      return ok
    }
    #expect(data == ok.0)
    #expect(await calls.count == 2)
  }

  @Test func `two real failures become the network problem`() async {
    let calls = Calls()
    await #expect(throws: FeedProblem.network) {
      try await FeedTransport.load(request, pause: .milliseconds(1)) { _ in _ = await calls.next(); throw URLError(.timedOut) }
    }
    #expect(await calls.count == 2)
  }
}
