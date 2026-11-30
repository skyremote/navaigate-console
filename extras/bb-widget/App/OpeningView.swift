import SwiftUI

/// Shown for the moment the app passes a tap from the widget on to bb, instead of the set-up form.
/// Dark and calm, like the widget.
struct OpeningView: View {
  var body: some View {
    ZStack {
      LinearGradient(
        colors: [Color(red: 0.08, green: 0.09, blue: 0.12), Color(red: 0.12, green: 0.13, blue: 0.17)],
        startPoint: .top, endPoint: .bottom)
        .ignoresSafeArea()
      VStack(spacing: 14) {
        ProgressView()
          .tint(.white.opacity(0.7))
        Text("Opening bb\u{2026}")
          .font(.system(.title3, design: .rounded).weight(.semibold))
          .foregroundStyle(.white.opacity(0.85))
      }
    }
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("opening")
  }
}

#Preview {
  OpeningView()
}
