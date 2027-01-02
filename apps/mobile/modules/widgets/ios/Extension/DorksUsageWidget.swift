import Foundation
import SwiftUI
import WidgetKit

struct UsageEntry: TimelineEntry {
  let date: Date
  let snapshot: UsageSnapshot
}

struct UsageProvider: TimelineProvider {
  func placeholder(in context: Context) -> UsageEntry {
    UsageEntry(date: .now, snapshot: .sample)
  }

  func getSnapshot(in context: Context, completion: @escaping (UsageEntry) -> Void) {
    let stored = UsageSnapshot.loadFromSharedStore()
    let snapshot: UsageSnapshot
    if context.isPreview {
      if let stored, stored.signedOut != true, !stored.rings.isEmpty {
        snapshot = stored
      } else {
        snapshot = .sample
      }
    } else {
      snapshot = stored ?? .sample
    }
    completion(UsageEntry(date: .now, snapshot: snapshot))
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<UsageEntry>) -> Void) {
    let snapshot = UsageSnapshot.loadFromSharedStore() ?? .sample
    let entry = UsageEntry(date: .now, snapshot: snapshot)
    completion(Timeline(entries: [entry], policy: .never))
  }
}

struct DorksUsageWidget: Widget {
  let kind = DorksWidgetsConfig.usageWidgetKind

  var body: some WidgetConfiguration {
    StaticConfiguration(kind: kind, provider: UsageProvider()) { entry in
      UsageWidgetView(snapshot: entry.snapshot)
    }
    .configurationDisplayName("Usage")
    .description("Track remaining Claude, Antigravity, and compute limits at a glance.")
    .supportedFamilies([.systemSmall, .systemMedium, .accessoryCircular, .accessoryRectangular])
    .contentMarginsDisabled()
  }
}

// MARK: - Provider Glyphs

/// Crisp radial spark echoing Claude's brand mark at small widget sizes.
private struct ClaudeSparkShape: Shape {
  func path(in rect: CGRect) -> Path {
    let cx = rect.midX
    let cy = rect.midY
    let r = min(rect.width, rect.height) * 0.48
    var p = Path()
    let rays = 8
    for i in 0..<rays {
      let angle = (Double(i) * (360.0 / Double(rays)) - 12.0) * .pi / 180.0
      let outer = i.isMultiple(of: 2) ? r : r * 0.84
      let inner = r * 0.20
      p.move(to: CGPoint(x: cx + CGFloat(cos(angle)) * inner, y: cy + CGFloat(sin(angle)) * inner))
      p.addLine(to: CGPoint(x: cx + CGFloat(cos(angle)) * outer, y: cy + CGFloat(sin(angle)) * outer))
    }
    return p
  }
}

/// 4-point concave star echoing Gemini / Antigravity.
private struct GeminiStarShape: Shape {
  func path(in rect: CGRect) -> Path {
    let cx = rect.midX
    let cy = rect.midY
    let top = CGPoint(x: cx, y: rect.minY)
    let right = CGPoint(x: rect.maxX, y: cy)
    let bottom = CGPoint(x: cx, y: rect.maxY)
    let left = CGPoint(x: rect.minX, y: cy)
    let center = CGPoint(x: cx, y: cy)

    var p = Path()
    p.move(to: top)
    p.addQuadCurve(to: right, control: center)
    p.addQuadCurve(to: bottom, control: center)
    p.addQuadCurve(to: left, control: center)
    p.addQuadCurve(to: top, control: center)
    p.closeSubpath()
    return p
  }
}

private struct UsageProviderIcon: View {
  let provider: WidgetUsageProvider
  let size: CGFloat
  let monochrome: Bool
  let palette: WidgetPalette

  private static let claudeCoral = Color(red: 0.85, green: 0.47, blue: 0.34)
  private static let geminiGradient = LinearGradient(
    colors: [
      Color(red: 0.98, green: 0.26, blue: 0.25),
      Color(red: 0.96, green: 0.75, blue: 0.07),
      Color(red: 0.08, green: 0.73, blue: 0.41),
      Color(red: 0.19, green: 0.53, blue: 1.0),
    ],
    startPoint: .topLeading,
    endPoint: .bottomTrailing
  )

  var body: some View {
    switch provider {
    case .claude:
      ClaudeSparkShape()
        .stroke(
          monochrome ? Color.primary : Self.claudeCoral,
          style: StrokeStyle(lineWidth: max(1.4, size * 0.13), lineCap: .round)
        )
        .frame(width: size, height: size)
    case .gemini, .antigravity:
      if monochrome {
        GeminiStarShape()
          .fill(Color.primary)
          .frame(width: size, height: size)
      } else {
        GeminiStarShape()
          .fill(Self.geminiGradient)
          .frame(width: size, height: size)
      }
    case .boat:
      Image(systemName: "server.rack")
        .font(.system(size: size * 0.82, weight: .medium))
        .foregroundStyle(monochrome ? Color.primary : palette.text.opacity(0.82))
    case .mac:
      Image(systemName: "desktopcomputer")
        .font(.system(size: size * 0.82, weight: .medium))
        .foregroundStyle(monochrome ? Color.primary : palette.text.opacity(0.82))
    case .simulator:
      Image(systemName: "iphone")
        .font(.system(size: size * 0.84, weight: .medium))
        .foregroundStyle(monochrome ? Color.primary : palette.text.opacity(0.82))
    }
  }
}

// MARK: - Circular Ring Gauge

private struct UsageRingGauge: View {
  let ring: WidgetUsageRing
  let diameter: CGFloat
  let lineWidth: CGFloat
  let iconSize: CGFloat
  let palette: WidgetPalette

  private var clampedPercent: Int {
    max(0, min(100, ring.remainingPercent))
  }

  private var progress: CGFloat {
    let raw = CGFloat(clampedPercent) / 100.0
    return clampedPercent > 0 ? max(raw, 0.03) : 0
  }

  private var ringColor: Color {
    switch ring.tone {
    case .healthy: palette.live
    case .warning: palette.amber
    case .deficit: palette.red
    }
  }

  private var paceDotOffset: CGPoint? {
    guard let expected = ring.expectedRemainingPercent, expected >= 5, expected <= 95 else {
      return nil
    }
    let angle = (-90.0 + Double(expected) * 3.6) * .pi / 180.0
    let radius = (diameter - lineWidth) / 2.0
    return CGPoint(x: CGFloat(cos(angle)) * radius, y: CGFloat(sin(angle)) * radius)
  }

  var body: some View {
    ZStack {
      Circle()
        .stroke(palette.track, lineWidth: lineWidth)

      if progress > 0 {
        Circle()
          .trim(from: 0, to: progress)
          .stroke(ringColor, style: StrokeStyle(lineWidth: lineWidth, lineCap: .round))
          .rotationEffect(.degrees(-90))
      }

      if let offset = paceDotOffset {
        Circle()
          .fill(palette.text.opacity(0.72))
          .overlay(
            Circle()
              .stroke(palette.surface, lineWidth: 1.2)
          )
          .frame(width: lineWidth * 0.85, height: lineWidth * 0.85)
          .offset(x: offset.x, y: offset.y)
      }

      UsageProviderIcon(
        provider: ring.provider,
        size: iconSize,
        monochrome: false,
        palette: palette
      )
    }
    .frame(width: diameter, height: diameter)
  }
}

// MARK: - Widget Views

private struct UsageWidgetView: View {
  @Environment(\.widgetFamily) private var family
  @Environment(\.colorScheme) private var colorScheme

  let snapshot: UsageSnapshot

  private var palette: WidgetPalette {
    WidgetPalette(isDark: colorScheme == .dark)
  }

  private var rings: [WidgetUsageRing] {
    Array(snapshot.rings.prefix(4))
  }

  private var tightestRing: WidgetUsageRing? {
    rings.min { lhs, rhs in
      if lhs.tone != rhs.tone {
        return toneSeverity(lhs.tone) > toneSeverity(rhs.tone)
      }
      return lhs.remainingPercent < rhs.remainingPercent
    }
  }

  private func toneSeverity(_ tone: WidgetUsageTone) -> Int {
    switch tone {
    case .deficit: 2
    case .warning: 1
    case .healthy: 0
    }
  }

  var body: some View {
    switch family {
    case .accessoryCircular:
      accessoryCircularView
        .widgetURL(URL(string: "dorks://usage"))
        .widgetClearBackground()
    case .accessoryRectangular:
      accessoryRectangularView
        .widgetURL(URL(string: "dorks://usage"))
        .widgetClearBackground()
    case .systemMedium:
      mediumView
        .widgetURL(URL(string: "dorks://usage"))
        .widgetCardBackground {
          ChatBackdropGradient(isDark: colorScheme == .dark, includeBase: true)
        }
    default:
      smallView
        .widgetURL(URL(string: "dorks://usage"))
        .widgetCardBackground {
          ChatBackdropGradient(isDark: colorScheme == .dark, includeBase: true)
        }
    }
  }

  // MARK: Small (Battery-style 2x2 circles)

  @ViewBuilder
  private var smallView: some View {
    if snapshot.signedOut == true {
      emptyState("Sign in to Dorks to see your usage.")
    } else if rings.isEmpty {
      emptyState("Usage updates as your workers run.")
    } else if rings.count == 1, let only = rings.first {
      VStack(spacing: 7) {
        UsageRingGauge(ring: only, diameter: 74, lineWidth: 6.5, iconSize: 26, palette: palette)
        VStack(spacing: 1) {
          Text("\(only.remainingPercent)%")
            .font(.system(size: 16, weight: .medium))
            .monospacedDigit()
            .foregroundStyle(palette.text)
          Text(shortCaption(for: only))
            .font(.system(size: 11, weight: .regular))
            .foregroundStyle(palette.muted)
            .lineLimit(1)
        }
      }
      .padding(14)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
    } else if rings.count == 2 {
      HStack(spacing: 12) {
        ForEach(rings) { ring in
          VStack(spacing: 6) {
            UsageRingGauge(ring: ring, diameter: 54, lineWidth: 5, iconSize: 19, palette: palette)
            VStack(spacing: 1) {
              Text("\(ring.remainingPercent)%")
                .font(.system(size: 13.5, weight: .medium))
                .monospacedDigit()
                .foregroundStyle(palette.text)
              Text(shortCaption(for: ring))
                .font(.system(size: 10.5, weight: .regular))
                .foregroundStyle(palette.muted)
                .lineLimit(1)
            }
          }
          .frame(maxWidth: .infinity)
        }
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 14)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
    } else {
      let columns = [
        GridItem(.flexible(), spacing: 8),
        GridItem(.flexible(), spacing: 8),
      ]
      LazyVGrid(columns: columns, spacing: 7) {
        ForEach(rings) { ring in
          VStack(spacing: 2.5) {
            UsageRingGauge(ring: ring, diameter: 44, lineWidth: 4.5, iconSize: 15, palette: palette)
            Text(smallBadgeText(for: ring))
              .font(.system(size: 10.5, weight: .medium))
              .monospacedDigit()
              .foregroundStyle(badgeColor(for: ring))
              .lineLimit(1)
              .minimumScaleFactor(0.85)
          }
        }
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 11)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
  }

  // MARK: Medium (4 Battery-style circles in a row)

  @ViewBuilder
  private var mediumView: some View {
    if snapshot.signedOut == true {
      emptyState("Sign in to Dorks to see your subscription usage.")
    } else if rings.isEmpty {
      emptyState("Usage updates automatically as your workers run.")
    } else {
      VStack(alignment: .leading, spacing: 0) {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
          Text("Usage")
            .font(.system(size: 14, weight: .medium))
            .foregroundStyle(palette.text)
          Spacer(minLength: 4)
          if let status = mediumHeaderStatus {
            Text(status.text)
              .font(.system(size: 11.5, weight: .regular))
              .monospacedDigit()
              .foregroundStyle(status.color)
              .lineLimit(1)
          }
        }
        .padding(.bottom, 10)

        HStack(spacing: 10) {
          ForEach(rings) { ring in
            VStack(spacing: 5) {
              UsageRingGauge(
                ring: ring,
                diameter: rings.count <= 2 ? 58 : 52,
                lineWidth: 5,
                iconSize: rings.count <= 2 ? 20 : 18,
                palette: palette
              )
              VStack(spacing: 1) {
                Text("\(ring.remainingPercent)%")
                  .font(.system(size: 13.5, weight: .medium))
                  .monospacedDigit()
                  .foregroundStyle(palette.text)
                  .lineLimit(1)
                Text(shortCaption(for: ring))
                  .font(.system(size: 10.5, weight: .regular))
                  .foregroundStyle(palette.muted)
                  .lineLimit(1)
              }
            }
            .frame(maxWidth: .infinity)
          }
        }
        Spacer(minLength: 0)
      }
      .padding(.horizontal, 16)
      .padding(.vertical, 14)
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
  }

  // MARK: Lock Screen Accessories

  @ViewBuilder
  private var accessoryCircularView: some View {
    if let ring = tightestRing {
      let progress = Double(max(0, min(100, ring.remainingPercent))) / 100.0
      Gauge(value: progress) {
        UsageProviderIcon(provider: ring.provider, size: 11, monochrome: true, palette: palette)
      } currentValueLabel: {
        Text("\(ring.remainingPercent)")
          .font(.system(size: 14, weight: .medium))
          .monospacedDigit()
      }
      .gaugeStyle(.accessoryCircular)
    } else {
      ZStack {
        AccessoryWidgetBackground()
        Image(systemName: "gauge.with.dots.needle.33percent")
          .font(.system(size: 18, weight: .medium))
      }
    }
  }

  @ViewBuilder
  private var accessoryRectangularView: some View {
    if rings.isEmpty || snapshot.signedOut == true {
      VStack(alignment: .leading, spacing: 2) {
        Text("Dorks Usage")
          .font(.system(size: 12, weight: .semibold))
        Text(snapshot.signedOut == true ? "Sign in to view" : "No limits yet")
          .font(.system(size: 11))
          .foregroundStyle(.secondary)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    } else {
      VStack(alignment: .leading, spacing: 4) {
        ForEach(Array(rings.prefix(3))) { ring in
          HStack(spacing: 5) {
            UsageProviderIcon(provider: ring.provider, size: 10, monochrome: true, palette: palette)
              .frame(width: 12)
            Text(shortCaption(for: ring))
              .font(.system(size: 11, weight: .medium))
              .lineLimit(1)
              .frame(maxWidth: .infinity, alignment: .leading)
            Text("\(ring.remainingPercent)%")
              .font(.system(size: 11, weight: .medium))
              .monospacedDigit()
          }
        }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }
  }

  // MARK: Helpers

  private var mediumHeaderStatus: (text: String, color: Color)? {
    guard let tightest = tightestRing else { return nil }
    if tightest.tone == .deficit {
      let detail = tightest.outlook ?? "\(tightest.remainingPercent)% left"
      return ("\(shortCaption(for: tightest)) · \(detail)", palette.red)
    }
    if tightest.tone == .warning {
      let detail = tightest.outlook ?? "\(tightest.remainingPercent)% left"
      return ("\(shortCaption(for: tightest)) · \(detail)", palette.amber)
    }
    return ("On pace", palette.muted)
  }

  private func shortCaption(for ring: WidgetUsageRing) -> String {
    let hasDuplicateLabel = rings.filter { $0.label == ring.label }.count > 1
    if hasDuplicateLabel, !ring.window.isEmpty {
      return "\(ring.label) \(ring.window)"
    }
    return ring.label
  }

  private func smallBadgeText(for ring: WidgetUsageRing) -> String {
    if !ring.window.isEmpty {
      return "\(ring.remainingPercent)% · \(ring.window)"
    }
    return "\(ring.remainingPercent)%"
  }

  private func badgeColor(for ring: WidgetUsageRing) -> Color {
    switch ring.tone {
    case .healthy: palette.text
    case .warning: palette.amber
    case .deficit: palette.red
    }
  }

  private func emptyState(_ message: String) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      Text("Usage")
        .font(.system(size: 14, weight: .medium))
        .foregroundStyle(palette.text)
      Spacer(minLength: 4)
      Text(message)
        .font(.system(size: 12.5, weight: .regular))
        .foregroundStyle(palette.muted)
        .lineLimit(3)
      Spacer(minLength: 4)
    }
    .padding(16)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
  }
}

private extension View {
  @ViewBuilder
  func widgetClearBackground() -> some View {
    if #available(iOS 17.0, *) {
      self.containerBackground(.clear, for: .widget)
    } else {
      self
    }
  }
}
