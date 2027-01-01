import ActivityKit
import SwiftUI
import WidgetKit

struct DorksSessionLiveActivity: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: DorksSessionAttributes.self) { context in
      LockScreenBannerView(state: context.state)
        .widgetURL(URL(string: context.attributes.deepLink))
        .activitySystemActionForegroundColor(.primary)
    } dynamicIsland: { context in
      DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          HStack(spacing: 6) {
            ActivityStatusGlyph(status: context.state.status, size: 13, onDark: true)
            Text("Dorks")
              .font(.system(size: 12, weight: .medium))
              .foregroundStyle(Color(white: 0.72))
              .lineLimit(1)
          }
          .padding(.leading, 4)
        }

        DynamicIslandExpandedRegion(.trailing) {
          ActivityTrailingBadge(state: context.state, onDark: true, maxTimerWidth: 52)
            .padding(.trailing, 4)
        }

        DynamicIslandExpandedRegion(.bottom) {
          HStack(alignment: .center, spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
              Text(context.state.title)
                .font(.system(size: 14.5, weight: .medium))
                .foregroundStyle(.white)
                .lineLimit(1)
                .truncationMode(.tail)

              Text(context.state.subtitle)
                .font(.system(size: 12.5, weight: .regular))
                .foregroundStyle(Color(white: 0.68))
                .lineLimit(1)
                .truncationMode(.tail)
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            if context.state.runningCount > 1 {
              Text("+\(context.state.runningCount - 1) more")
                .font(.system(size: 12, weight: .regular))
                .monospacedDigit()
                .foregroundStyle(Color(white: 0.62))
                .lineLimit(1)
                .fixedSize()
            }
          }
          .padding(.horizontal, 4)
          .padding(.top, 2)
        }
      } compactLeading: {
        ActivityStatusGlyph(status: context.state.status, size: 13, onDark: true)
          .padding(.leading, 2)
      } compactTrailing: {
        ActivityTrailingBadge(state: context.state, onDark: true, maxTimerWidth: 44)
          .padding(.trailing, 2)
      } minimal: {
        ActivityStatusGlyph(status: context.state.status, size: 13, onDark: true)
      }
      .widgetURL(URL(string: context.attributes.deepLink))
    }
  }
}

private struct LockScreenBannerView: View {
  @Environment(\.colorScheme) private var colorScheme
  let state: DorksSessionAttributes.ContentState

  private var palette: WidgetPalette {
    WidgetPalette(isDark: colorScheme == .dark)
  }

  var body: some View {
    HStack(alignment: .center, spacing: 12) {
      ActivityStatusGlyph(status: state.status, size: 16, onDark: colorScheme == .dark)
        .frame(width: 20, height: 20)

      VStack(alignment: .leading, spacing: 2) {
        Text(state.title)
          .font(.system(size: 14.5, weight: .medium))
          .foregroundStyle(palette.text)
          .lineLimit(1)
          .truncationMode(.tail)

        Text(state.subtitle)
          .font(.system(size: 12.5, weight: .regular))
          .foregroundStyle(palette.muted)
          .lineLimit(1)
          .truncationMode(.tail)
      }
      .frame(maxWidth: .infinity, alignment: .leading)

      VStack(alignment: .trailing, spacing: 2) {
        ActivityTrailingBadge(state: state, onDark: colorScheme == .dark, maxTimerWidth: 56)

        if state.runningCount > 1 {
          Text("+\(state.runningCount - 1)")
            .font(.system(size: 11, weight: .regular))
            .monospacedDigit()
            .foregroundStyle(palette.muted)
            .lineLimit(1)
        }
      }
    }
    .padding(.horizontal, 18)
    .padding(.vertical, 18)
    .background(ChatBackdropGradient(isDark: colorScheme == .dark, includeBase: false))
  }
}

private struct ActivityStatusGlyph: View {
  let status: ActivityStatus
  let size: CGFloat
  let onDark: Bool

  private var palette: WidgetPalette {
    WidgetPalette(isDark: onDark)
  }

  var body: some View {
    switch status {
    case .working:
      ActiveBeaconGlyph(color: palette.live, size: size)
    case .attention:
      Circle()
        .fill(palette.amber)
        .frame(width: size * 0.56, height: size * 0.56)
    case .error:
      Image(systemName: "exclamationmark.circle")
        .font(.system(size: size, weight: .medium))
        .foregroundStyle(palette.red)
    case .done:
      Image(systemName: "checkmark.circle")
        .font(.system(size: size, weight: .medium))
        .foregroundStyle(palette.green)
    }
  }
}

private struct ActivityTrailingBadge: View {
  let state: DorksSessionAttributes.ContentState
  let onDark: Bool
  let maxTimerWidth: CGFloat

  private var palette: WidgetPalette {
    WidgetPalette(isDark: onDark)
  }

  var body: some View {
    if state.status == .working, let startedAt = state.startedAtDate {
      Text(startedAt, style: .timer)
        .font(.system(size: 12.5, weight: .regular))
        .monospacedDigit()
        .foregroundStyle(onDark ? Color(white: 0.85) : palette.muted)
        .multilineTextAlignment(.trailing)
        .lineLimit(1)
        .frame(maxWidth: maxTimerWidth, alignment: .trailing)
    } else if let prNumber = state.prNumber {
      Text("#\(prNumber)")
        .font(.system(size: 12.5, weight: .medium))
        .monospacedDigit()
        .foregroundStyle(palette.prTint(state.prState))
        .lineLimit(1)
        .fixedSize()
    } else {
      let label: String = switch state.status {
      case .done: "Done"
      case .attention: "Needs you"
      case .error: "Failed"
      case .working: "Working"
      }
      let tint: Color = switch state.status {
      case .done: palette.green
      case .attention: palette.amber
      case .error: palette.red
      case .working: onDark ? Color(white: 0.85) : palette.muted
      }
      Text(label)
        .font(.system(size: 12, weight: .medium))
        .foregroundStyle(tint)
        .lineLimit(1)
        .fixedSize()
    }
  }
}
