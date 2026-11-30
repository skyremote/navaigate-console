import AppIntents
import SwiftUI
import WidgetKit

/// Colours for the widget. In full colour it is dark and calm with one warm accent for "need you".
/// When the system tints or clears the widget, plain primary and secondary are used, and the
/// accent parts are marked accentable so they keep standing out instead of disappearing.
private struct Palette {
  let primary: Color
  let secondary: Color
  let accent: Color

  init(_ mode: WidgetRenderingMode) {
    if mode == .fullColor {
      primary = .white
      secondary = .white.opacity(0.62)
      accent = Color(red: 1.0, green: 0.68, blue: 0.32)
    } else {
      primary = .primary
      secondary = .secondary
      accent = .primary
    }
  }

  static let background = LinearGradient(
    colors: [Color(red: 0.08, green: 0.09, blue: 0.12), Color(red: 0.12, green: 0.13, blue: 0.17)],
    startPoint: .top, endPoint: .bottom)
}

struct NowWidgetView: View {
  let entry: NowEntry
  @Environment(\.widgetFamily) private var family
  @Environment(\.widgetRenderingMode) private var mode

  private var display: NowDisplay { entry.display }

  var body: some View {
    tappable
      // Taps outside a button, and every tap before iOS 18, come through the bb Widget app, which
      // passes them on. With no link (no public bb address) a tap opens the bb Widget app.
      .widgetURL(display.tapURL)
      .containerBackground(for: .widget) { background }
  }

  /// On the home screen from iOS 18 the whole widget is one button that opens the link itself, so
  /// bb opens without this app showing first. Lock screen widgets keep the plain link.
  @ViewBuilder private var tappable: some View {
    if #available(iOS 18.0, *), let url = display.tapURL, !isAccessory {
      Button(intent: OpenLinkIntent(url: url)) { content }
        .buttonStyle(.plain)
    } else {
      content
    }
  }

  private var isAccessory: Bool {
    switch family {
    case .accessoryRectangular, .accessoryInline, .accessoryCircular: true
    default: false
    }
  }

  @ViewBuilder private var content: some View {
    let palette = Palette(mode)
    switch family {
    case .systemSmall: SmallView(display: display, palette: palette)
    case .systemMedium: MediumView(display: display, palette: palette)
    case .accessoryRectangular: RectangularView(display: display)
    case .accessoryInline: InlineView(display: display)
    case .accessoryCircular: CircularView(display: display)
    default: LargeView(display: display, palette: palette) // systemLarge and the tall Duo size
    }
  }

  @ViewBuilder private var background: some View {
    switch family {
    case .accessoryCircular: AccessoryWidgetBackground()
    case .accessoryRectangular, .accessoryInline: Color.clear
    default: Palette.background
    }
  }
}

// MARK: - Home screen pieces

/// "bb" at the top left, so the widget says what it is.
private struct BrandLabel: View {
  let palette: Palette
  var body: some View {
    Text("bb")
      .font(.system(.subheadline, design: .rounded).weight(.bold))
      .foregroundStyle(palette.secondary)
  }
}

/// The big cooking number with "need you" under it, or "All quiet", or the set-up line.
private struct CountsBlock: View {
  let display: NowDisplay
  let palette: Palette
  var numberSize: CGFloat = 46

  var body: some View {
    if let now = display.now {
      if display.isQuiet {
        VStack(alignment: .leading, spacing: 2) {
          Text(NowText.allQuiet)
            .font(.system(.title2, design: .rounded).weight(.semibold))
            .foregroundStyle(palette.primary)
          Text("Nothing needs you")
            .font(.caption)
            .foregroundStyle(palette.secondary)
        }
      } else {
        VStack(alignment: .leading, spacing: 0) {
          HStack(alignment: .firstTextBaseline, spacing: 5) {
            Text("\(now.cooking)")
              .font(.system(size: numberSize, weight: .semibold, design: .rounded))
              .monospacedDigit()
              .foregroundStyle(palette.primary)
              .minimumScaleFactor(0.6)
            Text("cooking")
              .font(.subheadline.weight(.medium))
              .foregroundStyle(palette.secondary)
          }
          Text(NowText.needYou(now.needsYou))
            .font(.headline)
            .foregroundStyle(palette.accent)
            .widgetAccentable()
        }
        .lineLimit(1)
      }
    } else {
      Text((display.problem ?? .notSetUp).short)
        .font(.subheadline.weight(.medium))
        .foregroundStyle(palette.primary)
        .fixedSize(horizontal: false, vertical: true)
    }
  }
}

/// The line at the foot: the problem if there is one, else "updated HH:mm".
private struct FootLine: View {
  let display: NowDisplay
  let palette: Palette

  var body: some View {
    if display.now != nil, let problem = display.problem {
      Text(problem.short)
        .font(.caption2)
        .foregroundStyle(palette.secondary)
        .lineLimit(2)
    } else if display.now != nil, let at = display.updatedAt {
      Text(NowText.updated(at))
        .font(.caption2)
        .foregroundStyle(palette.secondary)
    }
  }
}

private struct SmallView: View {
  let display: NowDisplay
  let palette: Palette

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      BrandLabel(palette: palette)
      Spacer(minLength: 0)
      CountsBlock(display: display, palette: palette)
      if display.now != nil, let problem = display.problem {
        Text(problem.short)
          .font(.caption2)
          .foregroundStyle(palette.secondary)
          .lineLimit(2)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
  }
}

/// The top chat: title and "Claude, cooking".
private struct TopChat: View {
  let chat: BBNow.Chat?
  let palette: Palette

  var body: some View {
    VStack(alignment: .leading, spacing: 3) {
      Text("Top chat")
        .font(.caption2.weight(.semibold))
        .textCase(.uppercase)
        .foregroundStyle(palette.secondary)
      if let chat {
        Text(chat.title)
          .font(.subheadline.weight(.semibold))
          .foregroundStyle(palette.primary)
          .lineLimit(3)
        if let detail = NowText.detail(chat) {
          Text(detail)
            .font(.caption)
            .foregroundStyle(palette.secondary)
            .lineLimit(1)
        }
      } else {
        Text("No chat running")
          .font(.subheadline)
          .foregroundStyle(palette.secondary)
      }
    }
  }
}

private struct MediumView: View {
  let display: NowDisplay
  let palette: Palette

  var body: some View {
    HStack(alignment: .top, spacing: 14) {
      VStack(alignment: .leading, spacing: 4) {
        BrandLabel(palette: palette)
        Spacer(minLength: 0)
        CountsBlock(display: display, palette: palette)
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)

      if display.now != nil {
        VStack(alignment: .leading, spacing: 4) {
          TopChat(chat: display.now?.top, palette: palette)
          Spacer(minLength: 0)
          FootLine(display: display, palette: palette)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
      }
    }
  }
}

private struct LargeView: View {
  let display: NowDisplay
  let palette: Palette

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack(alignment: .top, spacing: 14) {
        VStack(alignment: .leading, spacing: 6) {
          BrandLabel(palette: palette)
          CountsBlock(display: display, palette: palette, numberSize: 52)
        }
        .frame(maxWidth: .infinity, alignment: .topLeading)
        if display.now != nil {
          TopChat(chat: display.now?.top, palette: palette)
            .frame(maxWidth: .infinity, alignment: .topLeading)
        }
      }

      if let now = display.now {
        Rectangle().fill(palette.secondary.opacity(0.35)).frame(height: 0.5)
        VStack(alignment: .leading, spacing: 8) {
          Text("Need you")
            .font(.caption2.weight(.semibold))
            .textCase(.uppercase)
            .foregroundStyle(palette.accent)
            .widgetAccentable()
          if now.needs.isEmpty {
            Text("Nothing is waiting for you.")
              .font(.subheadline)
              .foregroundStyle(palette.secondary)
          }
          ForEach(Array(now.needs.enumerated()), id: \.offset) { _, need in
            NeedRow(need: need, palette: palette)
          }
        }
      }
      Spacer(minLength: 0)
      FootLine(display: display, palette: palette)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
  }
}

/// One "needs you" chat. Tapping it opens that chat in bb.
private struct NeedRow: View {
  let need: BBNow.Need
  let palette: Palette

  var body: some View {
    let row = HStack(spacing: 8) {
      Circle().fill(palette.accent).frame(width: 6, height: 6).widgetAccentable()
      Text(need.title)
        .font(.subheadline)
        .foregroundStyle(palette.primary)
        .lineLimit(1)
      Spacer(minLength: 0)
      if need.url != nil {
        Image(systemName: "chevron.right")
          .font(.caption2.weight(.semibold))
          .foregroundStyle(palette.secondary)
      }
    }
    if let url = need.url {
      if #available(iOS 18.0, *) {
        Button(intent: OpenLinkIntent(url: url)) { row }.buttonStyle(.plain)
      } else {
        Link(destination: url) { row }
      }
    } else {
      row
    }
  }
}

// MARK: - Lock screen pieces

private struct RectangularView: View {
  let display: NowDisplay

  var body: some View {
    VStack(alignment: .leading, spacing: 1) {
      if let now = display.now {
        Text(display.isQuiet ? "bb: all quiet" : "bb: \(NowText.cooking(now.cooking))")
          .font(.headline)
          .widgetAccentable()
        if !display.isQuiet {
          Text(NowText.needYou(now.needsYou))
            .font(.subheadline.weight(.medium))
        }
        if let problem = display.problem {
          Text(problem.short).font(.caption2).foregroundStyle(.secondary)
        } else if let top = now.top {
          Text(top.title).font(.caption).foregroundStyle(.secondary)
        }
      } else {
        Text("bb").font(.headline).widgetAccentable()
        Text((display.problem ?? .notSetUp).short).font(.caption)
      }
    }
    .lineLimit(1)
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

private struct InlineView: View {
  let display: NowDisplay

  var body: some View {
    if let now = display.now {
      Text("bb: " + (display.isQuiet ? "all quiet" : NowText.summary(now)))
    } else if display.problem == .notSetUp || display.problem == nil {
      Text("bb: open bb Widget to set up")
    } else if display.problem == .tokenRefused {
      Text("bb: the token is wrong")
    } else {
      Text("bb: cannot reach bb")
    }
  }
}

private struct CircularView: View {
  let display: NowDisplay

  var body: some View {
    VStack(spacing: 0) {
      if let now = display.now {
        Text("\(now.cooking)")
          .font(.system(.title2, design: .rounded).weight(.semibold))
          .monospacedDigit()
          .minimumScaleFactor(0.5)
        Text("\(now.needsYou) need")
          .font(.system(size: 10, weight: .semibold))
          .widgetAccentable()
          .minimumScaleFactor(0.6)
      } else {
        Text("bb").font(.system(.title3, design: .rounded).weight(.bold))
        Image(systemName: "key").font(.caption2)
      }
    }
    .lineLimit(1)
    .padding(4)
  }
}

#Preview("Small", as: .systemSmall) {
  BBNowWidget()
} timeline: {
  NowEntry.sample
  NowEntry(date: .now, display: NowDisplay(now: BBNow(cooking: 0, needsYou: 0), problem: nil, fetchedAt: .now))
  NowEntry(date: .now, display: .notSetUp)
}

#Preview("Large", as: .systemLarge) {
  BBNowWidget()
} timeline: {
  NowEntry.sample
  NowEntry(date: .now, display: NowDisplay(now: .sample, problem: .notBB, fetchedAt: .now))
}
