import SwiftUI
import UIKit
import WidgetKit

@main
struct BBWidgetApp: App {
  /// True while a link from the widget is being passed on: the app shows "Opening bb…", not the form.
  @State private var opening = false
  @Environment(\.scenePhase) private var scenePhase

  init() {
    // Set up from the Mac, if the app was started with an address and a token (see LaunchSetup).
    if LaunchSetup.apply() { WidgetCenter.shared.reloadAllTimelines() }
  }

  /// Opens the link in the bb app when it takes it, else by bb's own scheme, else in the browser.
  private static func passOn(_ url: URL) {
    guard OpenInBB.isForwardable(url) else { return }
    let app = UIApplication.shared
    app.open(url, options: [.universalLinksOnly: true]) { opened in
      if opened { return }
      guard let scheme = OpenInBB.schemeLink(for: url) else { app.open(url); return }
      app.open(scheme) { viaScheme in
        if !viaScheme { app.open(url) }
      }
    }
  }

  var body: some Scene {
    WindowGroup {
      Group {
        if opening { OpeningView() } else { SetupView() }
      }
      // A tap that did not open bb itself (the lock screen, iOS 17) lands here with the chat's
      // link: show "Opening bb…" and pass the link straight on to bb.
      .onOpenURL { url in
        guard OpenInBB.isForwardable(url) else { return }
        opening = true
        Self.passOn(url)
      }
      // Once bb has taken over, coming back to this app shows the form again.
      .onChange(of: scenePhase) { _, phase in
        if phase == .background { opening = false }
      }
      // If nothing took the link, do not stay on "Opening bb…".
      .task(id: opening) {
        guard opening else { return }
        try? await Task.sleep(for: .seconds(4))
        opening = false
      }
    }
  }
}
