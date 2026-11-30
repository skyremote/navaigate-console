import Foundation
import Testing

// The widget's kept answer: when it is fresh enough to show again without asking bb.

private let fetched = Date(timeIntervalSince1970: 1_796_000_000)

struct FeedCacheFreshnessTests {
  @Test(arguments: [0.0, 1.0, 60.0, 119.9])
  func `an answer under two minutes old is fresh`(age: TimeInterval) {
    #expect(FeedCache.isFresh(fetchedAt: fetched, at: fetched.addingTimeInterval(age)))
  }

  @Test(arguments: [120.0, 121.0, 900.0, 86_400.0])
  func `an answer two minutes old or more is not fresh`(age: TimeInterval) {
    #expect(!FeedCache.isFresh(fetchedAt: fetched, at: fetched.addingTimeInterval(age)))
  }

  @Test func `an answer from the future is not fresh`() {
    #expect(!FeedCache.isFresh(fetchedAt: fetched, at: fetched.addingTimeInterval(-1)))
  }

  @Test func `the limit can be changed`() {
    #expect(FeedCache.isFresh(fetchedAt: fetched, at: fetched.addingTimeInterval(20), maxAge: 30))
    #expect(!FeedCache.isFresh(fetchedAt: fetched, at: fetched.addingTimeInterval(40), maxAge: 30))
  }

  @Test func `a kept answer comes back with the time it was fetched`() throws {
    let suite = "FeedCacheTests.\(UUID().uuidString)"
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let cache = FeedCache(defaults: defaults)
    let data = Data(#"{"ok":true,"cooking":3,"needsYou":1}"#.utf8)
    cache.save(data, address: "https://bb.example.com/now", at: fetched)

    let kept = try #require(cache.load(address: "https://bb.example.com/now"))
    #expect(kept.now.cooking == 3)
    #expect(kept.fetchedAt == fetched)
    #expect(FeedCache.isFresh(fetchedAt: kept.fetchedAt, at: fetched.addingTimeInterval(30)))
    // Another address never gets this answer, fresh or not.
    #expect(cache.load(address: "https://other.example.com/now") == nil)
  }
}
