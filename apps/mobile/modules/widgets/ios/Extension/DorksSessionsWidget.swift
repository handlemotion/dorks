import SwiftUI
import WidgetKit

struct SessionsEntry: TimelineEntry {
  let date: Date
  let snapshot: SessionsSnapshot
}

struct SessionsProvider: TimelineProvider {
  func placeholder(in context: Context) -> SessionsEntry {
    SessionsEntry(date: .now, snapshot: .sample)
  }

  func getSnapshot(in context: Context, completion: @escaping (SessionsEntry) -> Void) {
    let stored = SessionsSnapshot.loadFromSharedStore()
    let snapshot: SessionsSnapshot
    if context.isPreview {
      if let stored, stored.signedOut != true, !stored.sessions.isEmpty {
        snapshot = stored
      } else {
        snapshot = .sample
      }
    } else {
      snapshot = stored ?? .sample
    }
    completion(SessionsEntry(date: .now, snapshot: snapshot))
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<SessionsEntry>) -> Void) {
    let snapshot = SessionsSnapshot.loadFromSharedStore() ?? .sample
    let entry = SessionsEntry(date: .now, snapshot: snapshot)
    completion(Timeline(entries: [entry], policy: .never))
  }
}

struct DorksSessionsWidget: Widget {
  let kind = DorksWidgetsConfig.widgetKind

  var body: some WidgetConfiguration {
    StaticConfiguration(kind: kind, provider: SessionsProvider()) { entry in
      SessionsWidgetView(snapshot: entry.snapshot)
    }
    .configurationDisplayName("Sessions")
    .description("See your most recent Dorks sessions at a glance.")
    .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    .contentMarginsDisabled()
  }
}

struct WidgetPalette {
  let isDark: Bool

  var surface: Color { isDark ? Color(red: 0.07, green: 0.07, blue: 0.08) : Color(red: 0.98, green: 0.98, blue: 0.98) }
  var text: Color { isDark ? Color(red: 0.96, green: 0.96, blue: 0.96) : Color(red: 0.04, green: 0.04, blue: 0.04) }
  var muted: Color { isDark ? Color(red: 0.56, green: 0.56, blue: 0.58) : Color(red: 0.43, green: 0.45, blue: 0.44) }
  var subtle: Color { isDark ? Color(red: 0.40, green: 0.40, blue: 0.42) : Color(red: 0.65, green: 0.65, blue: 0.65) }
  var live: Color { isDark ? Color(red: 0.20, green: 0.83, blue: 0.60) : Color(red: 0.09, green: 0.66, blue: 0.34) }
  var blue: Color { isDark ? Color(red: 0.31, green: 0.53, blue: 0.97) : Color(red: 0.23, green: 0.42, blue: 0.91) }
  var amber: Color { isDark ? Color(red: 0.96, green: 0.62, blue: 0.04) : Color(red: 0.85, green: 0.47, blue: 0.02) }
  var green: Color { isDark ? Color(red: 0.25, green: 0.73, blue: 0.31) : Color(red: 0.10, green: 0.50, blue: 0.22) }
  var purple: Color { isDark ? Color(red: 0.64, green: 0.44, blue: 0.97) : Color(red: 0.51, green: 0.31, blue: 0.87) }
  var red: Color { isDark ? Color(red: 0.97, green: 0.32, blue: 0.29) : Color(red: 0.81, green: 0.13, blue: 0.18) }
  var track: Color { isDark ? Color.white.opacity(0.14) : Color.black.opacity(0.09) }

  func prTint(_ state: WidgetPrState?) -> Color {
    switch state {
    case .open: green
    case .merged: purple
    case .closed: red
    case nil: muted
    }
  }
}

/// Subtle version of the app's mint-and-sky atmospheric chat backdrop (`ChatGradient.tsx`).
struct ChatBackdropGradient: View {
  let isDark: Bool
  var includeBase: Bool = true

  private var baseStops: [Gradient.Stop] {
    if isDark {
      return [
        Gradient.Stop(color: Color(red: 0.06, green: 0.14, blue: 0.12), location: 0.0),
        Gradient.Stop(color: Color(red: 0.07, green: 0.10, blue: 0.10), location: 0.34),
        Gradient.Stop(color: Color(red: 0.07, green: 0.07, blue: 0.08), location: 0.72),
        Gradient.Stop(color: Color(red: 0.07, green: 0.07, blue: 0.08), location: 1.0),
      ]
    }
    return [
      Gradient.Stop(color: Color(red: 0.87, green: 0.96, blue: 0.92), location: 0.0),
      Gradient.Stop(color: Color(red: 0.93, green: 0.97, blue: 0.95), location: 0.34),
      Gradient.Stop(color: Color(red: 0.96, green: 0.97, blue: 0.96), location: 0.70),
      Gradient.Stop(color: Color(red: 0.98, green: 0.98, blue: 0.98), location: 1.0),
    ]
  }

  private var mintCore: Color {
    isDark ? Color(red: 0.13, green: 0.58, blue: 0.36) : Color(red: 0.57, green: 0.91, blue: 0.68)
  }

  private var mintMid: Color {
    isDark ? Color(red: 0.09, green: 0.38, blue: 0.25) : Color(red: 0.70, green: 0.94, blue: 0.78)
  }

  private var skyCore: Color {
    isDark ? Color(red: 0.14, green: 0.48, blue: 0.66) : Color(red: 0.61, green: 0.85, blue: 0.97)
  }

  private var skyMid: Color {
    isDark ? Color(red: 0.09, green: 0.32, blue: 0.46) : Color(red: 0.72, green: 0.90, blue: 0.98)
  }

  var body: some View {
    GeometryReader { proxy in
      let radius = max(proxy.size.width * 0.78, 130)
      ZStack {
        if includeBase {
          LinearGradient(stops: baseStops, startPoint: .top, endPoint: .bottom)
        } else {
          LinearGradient(
            stops: [
              Gradient.Stop(color: mintCore.opacity(isDark ? 0.12 : 0.16), location: 0.0),
              Gradient.Stop(color: .clear, location: 0.65),
            ],
            startPoint: .top,
            endPoint: .bottom
          )
        }

        // Top-left mint light pool
        RadialGradient(
          stops: [
            Gradient.Stop(color: mintCore.opacity(includeBase ? (isDark ? 0.24 : 0.28) : (isDark ? 0.18 : 0.22)), location: 0.0),
            Gradient.Stop(color: mintMid.opacity(includeBase ? (isDark ? 0.09 : 0.11) : 0.06), location: 0.45),
            Gradient.Stop(color: .clear, location: 1.0),
          ],
          center: UnitPoint(x: 0.10, y: -0.06),
          startRadius: 0,
          endRadius: radius
        )

        // Top-right sky light pool
        RadialGradient(
          stops: [
            Gradient.Stop(color: skyCore.opacity(includeBase ? (isDark ? 0.22 : 0.26) : (isDark ? 0.16 : 0.20)), location: 0.0),
            Gradient.Stop(color: skyMid.opacity(includeBase ? (isDark ? 0.08 : 0.10) : 0.05), location: 0.45),
            Gradient.Stop(color: .clear, location: 1.0),
          ],
          center: UnitPoint(x: 0.92, y: -0.02),
          startRadius: 0,
          endRadius: radius
        )
      }
    }
  }
}

/// Active running indicator for WidgetKit/ActivityKit surfaces where continuous spinner rotation isn't supported.
struct ActiveBeaconGlyph: View {
  let color: Color
  var size: CGFloat = 14

  var body: some View {
    ZStack {
      Circle()
        .fill(color.opacity(0.22))
        .frame(width: size, height: size)
      Circle()
        .fill(color)
        .frame(width: size * 0.46, height: size * 0.46)
    }
    .frame(width: size, height: size)
  }
}

struct GitPullRequestGlyph: Shape {
  func path(in rect: CGRect) -> Path {
    let sx = rect.width / 24
    let sy = rect.height / 24
    func pt(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
      CGPoint(x: rect.minX + x * sx, y: rect.minY + y * sy)
    }

    var p = Path()
    // Top-left & bottom-left commit circles + vertical stem
    p.addEllipse(in: CGRect(x: pt(3, 3).x, y: pt(3, 3).y, width: 6 * sx, height: 6 * sy))
    p.addEllipse(in: CGRect(x: pt(3, 15).x, y: pt(3, 15).y, width: 6 * sx, height: 6 * sy))
    p.move(to: pt(6, 9))
    p.addLine(to: pt(6, 15))

    // Right commit circle + incoming pull arrow
    p.addEllipse(in: CGRect(x: pt(15, 15).x, y: pt(15, 15).y, width: 6 * sx, height: 6 * sy))
    p.move(to: pt(13, 6))
    p.addLine(to: pt(16, 6))
    p.addQuadCurve(to: pt(18, 8), control: pt(18, 6))
    p.addLine(to: pt(18, 15))

    p.move(to: pt(15.5, 3.5))
    p.addLine(to: pt(13, 6))
    p.addLine(to: pt(15.5, 8.5))
    return p
  }
}

struct GitMergeGlyph: Shape {
  func path(in rect: CGRect) -> Path {
    let sx = rect.width / 24
    let sy = rect.height / 24
    func pt(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
      CGPoint(x: rect.minX + x * sx, y: rect.minY + y * sy)
    }

    var p = Path()
    p.addEllipse(in: CGRect(x: pt(3, 3).x, y: pt(3, 3).y, width: 6 * sx, height: 6 * sy))
    p.addEllipse(in: CGRect(x: pt(3, 15).x, y: pt(3, 15).y, width: 6 * sx, height: 6 * sy))
    p.move(to: pt(6, 9))
    p.addLine(to: pt(6, 15))

    p.addEllipse(in: CGRect(x: pt(15, 15).x, y: pt(15, 15).y, width: 6 * sx, height: 6 * sy))
    p.move(to: pt(6, 9))
    p.addCurve(to: pt(15, 18), control1: pt(6, 14), control2: pt(10, 18))
    return p
  }
}

private struct StatusMark: View {
  let status: WidgetSessionStatus
  let palette: WidgetPalette

  var body: some View {
    ZStack {
      switch status {
      case .unread:
        Circle()
          .fill(palette.blue)
          .frame(width: 7.5, height: 7.5)
      case .working:
        ActiveBeaconGlyph(color: palette.live, size: 13.5)
      case .attention:
        Circle()
          .fill(palette.amber)
          .frame(width: 7.5, height: 7.5)
      case .error:
        Image(systemName: "exclamationmark.circle")
          .font(.system(size: 13, weight: .medium))
          .foregroundStyle(palette.red)
      case .prOpen:
        GitPullRequestGlyph()
          .stroke(palette.green, style: StrokeStyle(lineWidth: 1.45, lineCap: .round, lineJoin: .round))
          .frame(width: 14, height: 14)
      case .prMerged:
        GitMergeGlyph()
          .stroke(palette.purple, style: StrokeStyle(lineWidth: 1.45, lineCap: .round, lineJoin: .round))
          .frame(width: 14, height: 14)
      case .prClosed:
        Image(systemName: "xmark.circle")
          .font(.system(size: 13, weight: .medium))
          .foregroundStyle(palette.red)
      case .idle:
        Circle()
          .fill(palette.subtle.opacity(0.6))
          .frame(width: 5.5, height: 5.5)
      }
    }
    .frame(width: 18, height: 17, alignment: .center)
  }
}

private struct SessionRowView: View {
  let item: WidgetSessionItem
  let compact: Bool
  let palette: WidgetPalette

  private var prLabel: String? {
    guard let num = item.prNumber else { return nil }
    if let count = item.prCount, count > 1 {
      return "#\(num) +\(count - 1)"
    }
    return "#\(num)"
  }

  var body: some View {
    HStack(alignment: .center, spacing: compact ? 6 : 8) {
      Text(item.title)
        .font(.system(size: compact ? 12.5 : 13.5, weight: .regular))
        .foregroundStyle(palette.text)
        .lineLimit(1)
        .truncationMode(.tail)
        .frame(maxWidth: .infinity, alignment: .leading)

      if !compact {
        if let prLabel {
          Text(prLabel)
            .font(.system(size: 12, weight: .medium))
            .monospacedDigit()
            .foregroundStyle(palette.prTint(item.prState))
            .lineLimit(1)
            .fixedSize()
        }

        if item.conflict == true {
          Image(systemName: "exclamationmark.triangle")
            .font(.system(size: 11, weight: .medium))
            .foregroundStyle(palette.muted)
        }
      }

      StatusMark(status: item.status, palette: palette)
    }
  }
}

private struct SessionsWidgetView: View {
  @Environment(\.widgetFamily) private var family
  @Environment(\.colorScheme) private var colorScheme

  let snapshot: SessionsSnapshot

  private var isSmall: Bool { family == .systemSmall }

  private var maxRows: Int {
    switch family {
    case .systemSmall: 3
    case .systemLarge: 8
    default: 4
    }
  }

  private var palette: WidgetPalette {
    WidgetPalette(isDark: colorScheme == .dark)
  }

  private var visibleSessions: [WidgetSessionItem] {
    Array(snapshot.sessions.prefix(maxRows))
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Text(snapshot.header.isEmpty ? "Dorks" : snapshot.header)
        .font(.system(size: isSmall ? 14 : 15, weight: .medium))
        .foregroundStyle(palette.text)
        .lineLimit(1)
        .padding(.bottom, isSmall ? 9 : 11)

      if snapshot.signedOut == true {
        Spacer(minLength: 4)
        Text("Sign in to Dorks to see your sessions.")
          .font(.system(size: 12.5, weight: .regular))
          .foregroundStyle(palette.muted)
          .lineLimit(3)
        Spacer(minLength: 4)
      } else if visibleSessions.isEmpty {
        Spacer(minLength: 4)
        Text("No recent sessions.")
          .font(.system(size: 12.5, weight: .regular))
          .foregroundStyle(palette.muted)
          .lineLimit(2)
        Spacer(minLength: 4)
      } else {
        VStack(alignment: .leading, spacing: isSmall ? 8 : (family == .systemLarge ? 12 : 7)) {
          ForEach(visibleSessions) { item in
            if isSmall {
              SessionRowView(item: item, compact: true, palette: palette)
            } else if let url = sessionURL(for: item.id) {
              Link(destination: url) {
                SessionRowView(item: item, compact: false, palette: palette)
              }
            } else {
              SessionRowView(item: item, compact: false, palette: palette)
            }
          }
        }
        Spacer(minLength: 0)
      }
    }
    .padding(.horizontal, isSmall ? 15 : 18)
    .padding(.vertical, isSmall ? 16 : 18)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .widgetURL(isSmall ? URL(string: "dorks://") : nil)
    .widgetCardBackground {
      ChatBackdropGradient(isDark: colorScheme == .dark, includeBase: true)
    }
  }

  private func sessionURL(for id: String) -> URL? {
    let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
    return URL(string: "dorks://chat/\(encoded)")
  }
}

extension View {
  @ViewBuilder
  func widgetCardBackground<V: View>(@ViewBuilder _ background: () -> V) -> some View {
    if #available(iOS 17.0, *) {
      self.containerBackground(for: .widget, content: background)
    } else {
      self.background(background())
    }
  }
}
