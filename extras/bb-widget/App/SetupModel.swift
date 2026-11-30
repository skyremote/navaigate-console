import Foundation
import Observation
import WidgetKit

/// The one screen's state: the address and token being typed, and the result of the last save or check.
/// Both values are saved to the Keychain group the widget reads; the token is never shown, logged or printed.
@Observable
final class SetupModel {
  enum Tone { case neutral, good, bad }

  var address: String
  /// What is typed in the token field. Cleared after a save; the saved token is never read back into it.
  var tokenField = ""
  private(set) var hasToken: Bool
  private(set) var isChecking = false
  private(set) var resultLine: String
  private(set) var tone: Tone = .neutral

  init() {
    let saved = SharedStore.read(.address) ?? ""
    let tokenSaved = SharedStore.read(.token) != nil
    address = saved
    hasToken = tokenSaved
    resultLine = (tokenSaved && !saved.isEmpty)
      ? "Saved. Press Check now to see if bb answers."
      : FeedProblem.notSetUp.message
  }

  /// Checks the address, saves both values and asks the widget to redraw. False if nothing was saved.
  @discardableResult
  func save() -> Bool {
    let url: URL
    switch FeedAddress.check(address) {
    case .success(let checked): url = checked
    case .failure(let problem):
      show(problem.message, .bad)
      return false
    }
    let token = tokenField.trimmingCharacters(in: .whitespacesAndNewlines)
    if token.isEmpty && !hasToken {
      show("Paste the token from your Mac.", .bad)
      return false
    }
    do {
      try SharedStore.save(url.absoluteString, as: .address)
      if !token.isEmpty { try SharedStore.save(token, as: .token) }
    } catch {
      show(error.message, .bad)
      hasToken = SharedStore.read(.token) != nil
      return false
    }
    address = url.absoluteString
    tokenField = ""
    hasToken = true
    show("Saved. The widget will use it.", .good)
    WidgetCenter.shared.reloadAllTimelines()
    return true
  }

  /// Saves what is typed, asks bb once, and says what came back. Then the widget redraws.
  func check() async {
    if isChecking { return }
    guard save() else { return }
    isChecking = true
    defer { isChecking = false }
    show("Checking…", .neutral)
    do {
      let (now, _) = try await NowFeed.fetch(address: SharedStore.read(.address), token: SharedStore.read(.token))
      show(NowText.answered(now), .good)
    } catch .cancelled {
      show("The check was stopped. Press Check now again.", .neutral)
    } catch {
      show(error.message, .bad)
    }
    WidgetCenter.shared.reloadAllTimelines()
  }

  private func show(_ line: String, _ tone: Tone) {
    resultLine = line
    self.tone = tone
  }
}
