import ActivityKit
import Foundation

public enum DorksWidgetsConfig {
  public static let appGroup = "group.build.dorks.ios"
  public static let snapshotKey = "dorks.widget.sessions.v1"
  public static let widgetKind = "DorksSessionsWidget"
  public static let usageSnapshotKey = "dorks.widget.usage.v1"
  public static let usageWidgetKind = "DorksUsageWidget"
}

public enum WidgetSessionStatus: String, Codable, Hashable, Sendable {
  case working
  case attention
  case error
  case unread
  case prOpen = "pr_open"
  case prMerged = "pr_merged"
  case prClosed = "pr_closed"
  case idle
}

public enum WidgetPrState: String, Codable, Hashable, Sendable {
  case open
  case merged
  case closed
}

public struct WidgetSessionItem: Codable, Hashable, Sendable, Identifiable {
  public let id: String
  public let title: String
  public let status: WidgetSessionStatus
  public let prNumber: Int?
  public let prCount: Int?
  public let prState: WidgetPrState?
  public let conflict: Bool?

  public init(
    id: String,
    title: String,
    status: WidgetSessionStatus,
    prNumber: Int? = nil,
    prCount: Int? = nil,
    prState: WidgetPrState? = nil,
    conflict: Bool? = nil
  ) {
    self.id = id
    self.title = title
    self.status = status
    self.prNumber = prNumber
    self.prCount = prCount
    self.prState = prState
    self.conflict = conflict
  }
}

public struct SessionsSnapshot: Codable, Hashable, Sendable {
  public let header: String
  public let sessions: [WidgetSessionItem]
  public let signedOut: Bool?

  public init(header: String, sessions: [WidgetSessionItem], signedOut: Bool? = nil) {
    self.header = header
    self.sessions = sessions
    self.signedOut = signedOut
  }

  public static let sample = SessionsSnapshot(
    header: "Dorks",
    sessions: [
      WidgetSessionItem(id: "sample-1", title: "Fix auth token refresh race", status: .unread, prNumber: 418, prState: .open, conflict: true),
      WidgetSessionItem(id: "sample-2", title: "Add retry logic to upload flow", status: .working),
      WidgetSessionItem(id: "sample-3", title: "Migrate to new payments SDK", status: .prOpen, prNumber: 412, prState: .open),
      WidgetSessionItem(id: "sample-4", title: "Untangle settings navigation", status: .prMerged, prNumber: 405, prState: .merged),
      WidgetSessionItem(id: "sample-5", title: "Tighten mobile thread spacing", status: .prMerged, prNumber: 398, prState: .merged),
      WidgetSessionItem(id: "sample-6", title: "Cache workspace snapshot locally", status: .unread),
      WidgetSessionItem(id: "sample-7", title: "Audit webhook signature checks", status: .attention),
      WidgetSessionItem(id: "sample-8", title: "Clean up stale preview builds", status: .prClosed, prNumber: 391, prState: .closed),
    ]
  )

  public static func loadFromSharedStore() -> SessionsSnapshot? {
    guard let defaults = UserDefaults(suiteName: DorksWidgetsConfig.appGroup),
          let data = defaults.data(forKey: DorksWidgetsConfig.snapshotKey)
    else {
      return nil
    }
    return try? JSONDecoder().decode(SessionsSnapshot.self, from: data)
  }

  public static func saveToSharedStore(_ data: Data) {
    guard let defaults = UserDefaults(suiteName: DorksWidgetsConfig.appGroup) else { return }
    defaults.set(data, forKey: DorksWidgetsConfig.snapshotKey)
  }
}

public enum ActivityStatus: String, Codable, Hashable, Sendable {
  case working
  case attention
  case error
  case done
}

public struct DorksSessionAttributes: ActivityAttributes {
  public struct ContentState: Codable, Hashable, Sendable {
    public let id: String
    public let title: String
    public let subtitle: String
    public let status: ActivityStatus
    public let runningCount: Int
    public let prNumber: Int?
    public let prState: WidgetPrState?
    /// Epoch milliseconds when tracked work started, used by SwiftUI's live-ticking timer.
    public let startedAt: Double?

    public init(
      id: String,
      title: String,
      subtitle: String,
      status: ActivityStatus,
      runningCount: Int,
      prNumber: Int? = nil,
      prState: WidgetPrState? = nil,
      startedAt: Double? = nil
    ) {
      self.id = id
      self.title = title
      self.subtitle = subtitle
      self.status = status
      self.runningCount = runningCount
      self.prNumber = prNumber
      self.prState = prState
      self.startedAt = startedAt
    }

    public var startedAtDate: Date? {
      startedAt.map { Date(timeIntervalSince1970: $0 / 1000) }
    }
  }

  public let sessionId: String
  public let deepLink: String

  public init(sessionId: String, deepLink: String) {
    self.sessionId = sessionId
    self.deepLink = deepLink
  }
}

public enum WidgetUsageProvider: String, Codable, Hashable, Sendable {
  case claude
  case gemini
  case antigravity
  case boat
  case mac
  case simulator

  public init(from decoder: Decoder) throws {
    let container = try decoder.singleValueContainer()
    let raw = (try? container.decode(String.self)) ?? ""
    self = WidgetUsageProvider(rawValue: raw) ?? .boat
  }
}

public enum WidgetUsageTone: String, Codable, Hashable, Sendable {
  case healthy
  case warning
  case deficit

  public init(from decoder: Decoder) throws {
    let container = try decoder.singleValueContainer()
    let raw = (try? container.decode(String.self)) ?? ""
    self = WidgetUsageTone(rawValue: raw) ?? .healthy
  }
}

public struct WidgetUsageRing: Codable, Hashable, Sendable, Identifiable {
  public let id: String
  public let provider: WidgetUsageProvider
  public let label: String
  public let window: String
  public let remainingPercent: Int
  public let expectedRemainingPercent: Int?
  public let tone: WidgetUsageTone
  public let outlook: String?

  public init(
    id: String,
    provider: WidgetUsageProvider,
    label: String,
    window: String,
    remainingPercent: Int,
    expectedRemainingPercent: Int? = nil,
    tone: WidgetUsageTone = .healthy,
    outlook: String? = nil
  ) {
    self.id = id
    self.provider = provider
    self.label = label
    self.window = window
    self.remainingPercent = remainingPercent
    self.expectedRemainingPercent = expectedRemainingPercent
    self.tone = tone
    self.outlook = outlook
  }
}

public struct UsageSnapshot: Codable, Hashable, Sendable {
  public let rings: [WidgetUsageRing]
  public let updatedAt: Double?
  public let signedOut: Bool?

  public init(rings: [WidgetUsageRing], updatedAt: Double? = nil, signedOut: Bool? = nil) {
    self.rings = rings
    self.updatedAt = updatedAt
    self.signedOut = signedOut
  }

  public static let sample = UsageSnapshot(
    rings: [
      WidgetUsageRing(
        id: "claude-session",
        provider: .claude,
        label: "Claude",
        window: "5h",
        remainingPercent: 86,
        expectedRemainingPercent: 72,
        tone: .healthy,
        outlook: "Lasts"
      ),
      WidgetUsageRing(
        id: "claude-weekly",
        provider: .claude,
        label: "Claude",
        window: "7d",
        remainingPercent: 64,
        expectedRemainingPercent: 58,
        tone: .healthy,
        outlook: "Lasts"
      ),
      WidgetUsageRing(
        id: "google-gemini",
        provider: .gemini,
        label: "Gemini",
        window: "7d",
        remainingPercent: 92,
        expectedRemainingPercent: 66,
        tone: .healthy,
        outlook: "Lasts"
      ),
      WidgetUsageRing(
        id: "google-claude-gpt",
        provider: .antigravity,
        label: "Claude & GPT",
        window: "7d",
        remainingPercent: 24,
        expectedRemainingPercent: 54,
        tone: .deficit,
        outlook: "1d 4h"
      ),
    ]
  )

  public static func loadFromSharedStore() -> UsageSnapshot? {
    guard let defaults = UserDefaults(suiteName: DorksWidgetsConfig.appGroup),
          let data = defaults.data(forKey: DorksWidgetsConfig.usageSnapshotKey)
    else {
      return nil
    }
    return try? JSONDecoder().decode(UsageSnapshot.self, from: data)
  }

  public static func saveToSharedStore(_ data: Data) {
    guard let defaults = UserDefaults(suiteName: DorksWidgetsConfig.appGroup) else { return }
    defaults.set(data, forKey: DorksWidgetsConfig.usageSnapshotKey)
  }
}
