import XCTest

/// Taps the real bb widget on the simulator's home screen and measures what opens.
///
/// It sets the app up with a feed address and token from the test runner's environment, adds the
/// medium widget through the home screen's own Edit > Add Widget flow, then taps several places on
/// the widget, five times each, and records whether the link opened in Safari directly or went
/// through the bb Widget app first. A second test taps again 1, 3 and 8 seconds after a first tap.
///
/// Build first, then run with the two values in the environment (they are passed on, never
/// printed). Building and testing in one `xcodebuild test` would write the token into the build
/// files, so keep the two steps apart:
///
///     xcodebuild build-for-testing -project BBWidget.xcodeproj -scheme BBWidgetUITests -destination '...'
///     TEST_RUNNER_BB_WIDGET_ADDRESS="https://your-address/now" \
///     TEST_RUNNER_BB_WIDGET_TOKEN="$(cat <your token file>)" \
///     xcodebuild test-without-building -project BBWidget.xcodeproj -scheme BBWidgetUITests \
///       -destination '...' -resultBundlePath "$TMPDIR/bb-widget-taps.xcresult"
///
/// Afterwards delete that result bundle and erase the simulator: both hold the token.
///
/// Without them the tests are skipped. The feed must carry a link (a public bb address), else
/// a tap has nowhere to go but the app and the test says so.
@MainActor
final class WidgetTapUITests: XCTestCase {
  private let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
  private let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
  private let app = XCUIApplication()

  /// Taps per position: 5, or BB_WIDGET_TAP_REPEATS from the environment.
  private let repeats = Int(ProcessInfo.processInfo.environment["BB_WIDGET_TAP_REPEATS"] ?? "") ?? 5
  /// How long a tap may take to bring Safari forward.
  private let openTimeout: TimeInterval = 5

  override func setUp() async throws {
    continueAfterFailure = true
  }

  // MARK: - The tests

  /// Every tap, at every position, should open the link in Safari directly, with the bb Widget app
  /// never coming to the front.
  func testEveryTapOpensTheLinkDirectly() throws {
    try prepareWidget()
    var rows: [Row] = []
    for spot in Spot.allCases {
      var row = Row(name: spot.rawValue)
      for attempt in 1...repeats {
        goHomeAndSettle()
        let point = try point(for: spot)
        let result = tapAndWatch(at: point)
        row.results.append(result)
        print("TAP|\(spot.rawValue)|\(attempt)|x=\(Int(point.x)),y=\(Int(point.y))|\(result.summary)")
      }
      rows.append(row)
    }
    let table = Row.table(rows, repeats: repeats)
    print("TAP-TABLE\n" + table)
    add(XCTAttachment(string: table))

    for row in rows {
      XCTAssertEqual(row.direct, repeats, "\(row.name): \(row.direct) of \(repeats) taps opened the link directly")
      XCTAssertEqual(row.viaApp, 0, "\(row.name): the bb Widget app came to the front \(row.viaApp) times")
    }
  }

  /// "The widget stops working": tap, come back at once, and tap again after a short wait.
  func testTapsRightAfterATapStillWork() throws {
    try prepareWidget()
    var lines: [String] = []
    var failures: [String] = []
    for gap in [1.0, 3.0, 8.0] {
      goHomeAndSettle()
      let first = tapAndWatch(at: try point(for: .mainNumber))
      // Back to the home screen at once, then wait the gap and tap again.
      closeOpenedApps()
      XCUIDevice.shared.press(.home)
      Thread.sleep(forTimeInterval: gap)
      let shows = widgetTexts().contains { $0.contains("cooking") || $0.contains("All quiet") }
      let second = tapAndWatch(at: try point(for: .mainNumber))
      let line = "gap \(Int(gap)) s | first: \(first.summary) | widget showed numbers before the second tap: \(shows ? "yes" : "no") | second: \(second.summary)"
      print("TAP-AGAIN|" + line)
      lines.append(line)
      if !first.openedDirectly { failures.append("gap \(Int(gap)) s, first tap") }
      if !second.openedDirectly { failures.append("gap \(Int(gap)) s, second tap") }
    }
    let table = lines.joined(separator: "\n")
    print("TAP-AGAIN-TABLE\n" + table)
    add(XCTAttachment(string: table))
    XCTAssertTrue(failures.isEmpty, "Taps that did not open the link directly: \(failures.joined(separator: ", "))")
  }

  /// The way through the app (lock screen widgets, iOS 17): opened with a link, the app shows
  /// "Opening bb…" instead of the form, passes the link on, and shows the form again on return.
  /// Needs no address or token.
  func testALinkThroughTheAppShowsOpeningThenTheForm() throws {
    closeOpenedApps()
    let link = try XCTUnwrap(URL(string: "https://example.com/projects/p/threads/t"))
    // app.open returns once the app has started with the link; the watch starts from there.
    app.open(link)
    let start = Date()
    let sawOpening = app.staticTexts["Opening bb\u{2026}"].exists
    let result = watch(since: start)
    print("OPENING|saw Opening bb: \(sawOpening)|\(result.summary)")
    XCTAssertTrue(sawOpening, "The app did not show Opening bb while passing the link on")
    XCTAssertNotNil(result.safariSeconds, "The link was not passed on to Safari")
    // The same watch the tap test uses must notice a pass through the app.
    XCTAssertTrue(result.sawApp || result.appRan, "The watch did not notice the bb Widget app")

    app.activate()
    XCTAssertTrue(app.buttons["Check now"].waitForExistence(timeout: 5), "Coming back to the app did not show the form")
    closeOpenedApps()
  }

  // MARK: - Setting up

  private struct Setup {
    let address: String
    let token: String
  }

  private func setupValues() throws -> Setup {
    let env = ProcessInfo.processInfo.environment
    guard let address = env["BB_WIDGET_ADDRESS"], !address.isEmpty,
          let token = env["BB_WIDGET_TOKEN"], !token.isEmpty else {
      throw XCTSkip("Set TEST_RUNNER_BB_WIDGET_ADDRESS and TEST_RUNNER_BB_WIDGET_TOKEN to run the widget tap test.")
    }
    return Setup(address: address, token: token)
  }

  /// Saves the address and token in the app, checks bb answers, and makes sure the medium widget is
  /// on the home screen showing numbers.
  private func prepareWidget() throws {
    let setup = try setupValues()
    app.launchEnvironment["BB_WIDGET_ADDRESS"] = setup.address
    app.launchEnvironment["BB_WIDGET_TOKEN"] = setup.token
    app.launch()
    let check = app.buttons["Check now"]
    XCTAssertTrue(check.waitForExistence(timeout: 10), "The set-up screen did not show")
    check.tap()
    let result = app.staticTexts["result"]
    let answered = NSPredicate(format: "label BEGINSWITH 'bb answered'")
    let ok = XCTNSPredicateExpectation(predicate: answered, object: result)
    guard XCTWaiter().wait(for: [ok], timeout: 30) == .completed else {
      throw XCTSkip("bb did not answer at that address: \(result.label)")
    }
    app.terminate()
    closeOpenedApps()
    XCUIDevice.shared.press(.home)

    if !widgetElement().waitForExistence(timeout: 3) { try addMediumWidget() }
    let widget = widgetElement()
    XCTAssertTrue(widget.waitForExistence(timeout: 10), "The bb widget is not on the home screen")
    try waitForNumbers()
    print("WIDGET-TREE\n" + widget.debugDescription)
  }

  /// The placed widget: an icon called "bb Widget" whose value says it is a widget.
  private func widgetElement() -> XCUIElement {
    springboard.icons.matching(NSPredicate(format: "identifier == 'bb Widget' AND value BEGINSWITH 'Widget'")).firstMatch
  }

  /// The home screen's own flow: hold an empty spot, Edit, Add Widget, search, medium, Add Widget, Done.
  private func addMediumWidget() throws {
    XCUIDevice.shared.press(.home)
    Thread.sleep(forTimeInterval: 1)
    // An empty spot below the icons on the first page.
    springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.72)).press(forDuration: 1.6)
    let edit = springboard.buttons["Edit"].firstMatch
    guard edit.waitForExistence(timeout: 5) else {
      print("ADD-WIDGET-TREE\n" + springboard.debugDescription)
      throw failure("Holding the home screen did not show Edit")
    }
    edit.tap()
    let addMenu = springboard.buttons["Add Widget"].firstMatch
    guard addMenu.waitForExistence(timeout: 5) else {
      print("ADD-WIDGET-TREE\n" + springboard.debugDescription)
      throw failure("Edit did not offer Add Widget")
    }
    addMenu.tap()

    let search = springboard.searchFields["Search Widgets"].firstMatch
    guard search.waitForExistence(timeout: 10) else {
      print("ADD-WIDGET-TREE\n" + springboard.debugDescription)
      throw failure("The widget gallery did not open")
    }
    search.tap()
    search.typeText("bb Widget")
    let cell = springboard.cells["bb Widget"].firstMatch
    guard cell.waitForExistence(timeout: 10) else {
      print("ADD-WIDGET-TREE\n" + springboard.debugDescription)
      throw failure("The gallery does not list bb Widget (was the app launched once?)")
    }
    cell.tap()

    // The size picker: a preview button whose value names the size. Swipe until it says Medium.
    let preview = springboard.buttons.matching(NSPredicate(format: "label BEGINSWITH 'bb Widget' AND value BEGINSWITH 'Widget'")).firstMatch
    guard preview.waitForExistence(timeout: 10) else {
      print("ADD-WIDGET-TREE\n" + springboard.debugDescription)
      throw failure("The size picker did not show")
    }
    for _ in 0..<4 {
      let value = preview.value as? String ?? ""
      if value.contains("Medium") { break }
      if value.contains("Small") { preview.swipeLeft() } else { preview.swipeRight() }
      Thread.sleep(forTimeInterval: 1)
    }
    let size = springboard.buttons.matching(NSPredicate(format: "label BEGINSWITH 'bb Widget' AND value CONTAINS 'Medium'")).firstMatch
    guard size.waitForExistence(timeout: 3) else {
      print("ADD-WIDGET-TREE\n" + springboard.debugDescription)
      throw failure("Could not choose the medium size")
    }
    let add = springboard.buttons.matching(NSPredicate(format: "label ENDSWITH 'Add Widget'")).allElementsBoundByIndex
      .filter { $0.frame.minY > size.frame.maxY }.first
    guard let add else {
      print("ADD-WIDGET-TREE\n" + springboard.debugDescription)
      throw failure("The size picker has no Add Widget button")
    }
    add.tap()
    let done = springboard.buttons["Done"].firstMatch
    if done.waitForExistence(timeout: 5) { done.tap() }
    Thread.sleep(forTimeInterval: 1)
  }

  /// Waits until the widget shows numbers (not the set-up line or a placeholder).
  private func waitForNumbers() throws {
    let deadline = Date().addingTimeInterval(60)
    while Date() < deadline {
      let texts = widgetTexts()
      if texts.contains(where: { $0.contains("cooking") || $0.contains("All quiet") }) { return }
      Thread.sleep(forTimeInterval: 1)
    }
    print("WIDGET-TREE\n" + widgetElement().debugDescription)
    throw failure("The widget did not show numbers within a minute")
  }

  private func widgetTexts() -> [String] {
    // One snapshot of the widget's tree, so a redraw half-way through does not break the read.
    guard let snapshot = try? widgetElement().snapshot() else { return [] }
    var texts: [String] = []
    var queue: [any XCUIElementSnapshot] = [snapshot]
    while let next = queue.popLast() {
      texts.append(next.label)
      if let value = next.value as? String { texts.append(value) }
      queue.append(contentsOf: next.children)
    }
    return texts
  }

  // MARK: - Where to tap

  /// The places the test taps. Each is worked out again before every tap, from the widget as it
  /// is drawn at that moment, because the feed can change the top chat between taps.
  private enum Spot: String, CaseIterable {
    case mainNumber = "main number"
    case emptyRight = "empty right (85%, 50%)"
    case corner = "corner (10%, 90%)"
    case edge = "left edge (3%, 50%)"
    case topChatTitle = "top chat title"
  }

  /// The widget's own area, without the name under it.
  private func currentFrame() throws -> CGRect {
    let widget = widgetElement()
    guard widget.waitForExistence(timeout: 5) else { throw failure("The bb widget is not on the home screen") }
    let frame = widget.frame
    // The icon's frame includes its name under the widget; leave that strip out.
    let label = widget.otherElements["label-view"].firstMatch
    if label.exists, label.frame.minY > frame.minY {
      return CGRect(x: frame.minX, y: frame.minY, width: frame.width, height: label.frame.minY - frame.minY - 4)
    }
    return frame
  }

  /// Where to tap for one spot, right now.
  private func point(for spot: Spot) throws -> CGPoint {
    let frame = try currentFrame()
    // Texts inside the widget come in the widget's own coordinates; move them onto the screen.
    let texts = textFrames().map { text in
      (label: text.label, frame: frame.contains(text.frame) ? text.frame : text.frame.offsetBy(dx: frame.minX, dy: frame.minY))
    }
    func at(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
      CGPoint(x: frame.minX + frame.width * x, y: frame.minY + frame.height * y)
    }
    switch spot {
    case .emptyRight: return at(0.85, 0.5)
    case .corner: return at(0.10, 0.90)
    case .edge: return at(0.03, 0.5)
    case .mainNumber:
      let number = texts.first { $0.label.range(of: "^[0-9]+$", options: .regularExpression) != nil }
      guard let number else { throw failure("The widget shows no number to tap") }
      return CGPoint(x: number.frame.midX, y: number.frame.midY)
    case .topChatTitle:
      // The right-hand column, top to bottom: "TOP CHAT", the title, "Claude, cooking", "updated".
      let column = texts.filter { $0.frame.minX > frame.midX }.sorted { $0.frame.minY < $1.frame.minY }
      let title = column.first { $0.label.uppercased() != "TOP CHAT" }
      guard let title else { throw failure("The widget shows no top chat to tap") }
      return CGPoint(x: title.frame.midX, y: title.frame.midY)
    }
  }

  /// The texts the widget shows, with where each is drawn, from one snapshot of its tree.
  private func textFrames() -> [(label: String, frame: CGRect)] {
    guard let snapshot = try? widgetElement().snapshot() else { return [] }
    var found: [(label: String, frame: CGRect)] = []
    var queue: [any XCUIElementSnapshot] = [snapshot]
    while let next = queue.popLast() {
      if next.elementType == .staticText, !next.label.isEmpty { found.append((next.label, next.frame)) }
      queue.append(contentsOf: next.children)
    }
    return found
  }

  // MARK: - Tapping and watching

  private struct TapResult {
    /// Safari came forward and the bb Widget app never ran at all.
    var openedDirectly: Bool { safariSeconds != nil && !sawApp && !appRan }
    var safariSeconds: Double?
    /// The bb Widget app was seen in front at one of the checks.
    var sawApp: Bool
    /// The bb Widget app was running when the watch ended. It is closed before every tap, so this
    /// catches a pass through the app too quick for the checks to see it in front.
    var appRan: Bool
    /// How many times the watch looked.
    var checks: Int

    var summary: String {
      var text = safariSeconds.map { String(format: "Safari by %.2f s", $0) } ?? "Safari did not open"
      if sawApp { text += ", bb Widget app showed" }
      if appRan { text += ", bb Widget app ran" }
      return text + " (\(checks) checks)"
    }
  }

  /// Taps once and watches for 5 seconds.
  private func tapAndWatch(at point: CGPoint) -> TapResult {
    let origin = springboard.coordinate(withNormalizedOffset: .zero)
    let start = Date()
    origin.withOffset(CGVector(dx: point.x, dy: point.y)).tap()
    let result = watch(since: start)
    if !result.openedDirectly {
      // What the screen showed when the tap did not open the link directly.
      let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
      shot.name = "after tap at \(Int(point.x)),\(Int(point.y)): \(result.summary)"
      shot.lifetime = .keepAlways
      add(shot)
    }
    return result
  }

  /// Watches until Safari comes forward (at most 5 seconds), checking every 100 ms whether the bb
  /// Widget app is in front, and at the end whether it ran at all.
  private func watch(since start: Date) -> TapResult {
    var sawApp = false
    var safariAt: Double?
    var checks = 0
    while Date().timeIntervalSince(start) < openTimeout {
      checks += 1
      if app.state == .runningForeground { sawApp = true }
      if safari.state == .runningForeground {
        safariAt = Date().timeIntervalSince(start)
        break
      }
      Thread.sleep(forTimeInterval: 0.1)
    }
    return TapResult(safariSeconds: safariAt, sawApp: sawApp, appRan: app.state != .notRunning, checks: checks)
  }

  /// Closes Safari and the bb Widget app, goes to the home screen and gives the widget time to settle.
  private func goHomeAndSettle() {
    closeOpenedApps()
    XCUIDevice.shared.press(.home)
    Thread.sleep(forTimeInterval: 3)
  }

  private func closeOpenedApps() {
    if safari.state != .notRunning { safari.terminate() }
    if app.state != .notRunning { app.terminate() }
  }

  /// Records a failure and returns an error that ends the test.
  private func failure(_ message: String) -> Error {
    XCTFail(message)
    return SetupFailed(message: message)
  }

  private struct SetupFailed: Error { let message: String }

  // MARK: - The table

  /// One line of the result table: one tap position and its taps.
  private struct Row {
    let name: String
    var results: [TapResult] = []

    var direct: Int { results.filter(\.openedDirectly).count }
    var viaApp: Int { results.filter(\.sawApp).count }
    var median: Double? {
      let times = results.compactMap(\.safariSeconds).sorted()
      guard !times.isEmpty else { return nil }
      let mid = times.count / 2
      return times.count.isMultiple(of: 2) ? (times[mid - 1] + times[mid]) / 2 : times[mid]
    }

    static func table(_ rows: [Row], repeats: Int) -> String {
      var lines = ["position | opened directly | bb Widget app showed | bb Widget app ran | Safari opened | median time to Safari"]
      for row in rows {
        let opened = row.results.filter { $0.safariSeconds != nil }.count
        let ran = row.results.filter(\.appRan).count
        let median = row.median.map { String(format: "%.2f s", $0) } ?? "-"
        lines.append("\(row.name) | \(row.direct)/\(repeats) | \(row.viaApp) | \(ran) | \(opened)/\(repeats) | \(median)")
      }
      return lines.joined(separator: "\n")
    }
  }
}
