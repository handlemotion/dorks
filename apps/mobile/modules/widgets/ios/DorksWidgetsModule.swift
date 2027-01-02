import ActivityKit
import ExpoModulesCore
import Foundation
import WidgetKit

public final class DorksWidgetsModule: Module {
  public func definition() -> ModuleDefinition {
    Name("DorksWidgets")

    Function("updateSessions") { (snapshotJson: String) in
      guard let data = snapshotJson.data(using: .utf8) else { return }
      SessionsSnapshot.saveToSharedStore(data)
      WidgetCenter.shared.reloadTimelines(ofKind: DorksWidgetsConfig.widgetKind)
    }

    Function("updateUsage") { (snapshotJson: String) in
      guard let data = snapshotJson.data(using: .utf8) else { return }
      UsageSnapshot.saveToSharedStore(data)
      WidgetCenter.shared.reloadTimelines(ofKind: DorksWidgetsConfig.usageWidgetKind)
    }

    Function("areLiveActivitiesEnabled") { () -> Bool in
      ActivityAuthorizationInfo().areActivitiesEnabled
    }

    AsyncFunction("syncLiveActivity") { (sessionId: String, deepLink: String, stateJson: String, staleAfterSeconds: Double, canStart: Bool) async throws -> Bool in
      guard let data = stateJson.data(using: .utf8) else { return false }
      let state = try JSONDecoder().decode(DorksSessionAttributes.ContentState.self, from: data)
      let staleDate = Date().addingTimeInterval(max(60, staleAfterSeconds))
      let content = ActivityContent(state: state, staleDate: staleDate)

      let existing = Activity<DorksSessionAttributes>.activities
      if let matching = existing.first(where: { $0.attributes.sessionId == sessionId }) {
        await matching.update(content)
        for extra in existing where extra.id != matching.id {
          await extra.end(nil, dismissalPolicy: .immediate)
        }
        return true
      }

      if let current = existing.first, !canStart {
        // iOS does not allow starting a new Live Activity while backgrounded; keep the active banner fresh instead.
        await current.update(content)
        return true
      }

      for old in existing {
        await old.end(nil, dismissalPolicy: .immediate)
      }

      guard canStart, ActivityAuthorizationInfo().areActivitiesEnabled else {
        return false
      }

      let attributes = DorksSessionAttributes(sessionId: sessionId, deepLink: deepLink)
      _ = try Activity<DorksSessionAttributes>.request(
        attributes: attributes,
        content: content,
        pushType: nil
      )
      return true
    }

    AsyncFunction("endLiveActivity") { (finalStateJson: String?, dismissAfterSeconds: Double?) async in
      let existing = Activity<DorksSessionAttributes>.activities
      guard !existing.isEmpty else { return }

      let finalState: DorksSessionAttributes.ContentState? = finalStateJson
        .flatMap { $0.data(using: .utf8) }
        .flatMap { try? JSONDecoder().decode(DorksSessionAttributes.ContentState.self, from: $0) }

      if let finalState, let seconds = dismissAfterSeconds, seconds > 0 {
        let content = ActivityContent(state: finalState, staleDate: nil)
        let policy: ActivityUIDismissalPolicy = .after(Date().addingTimeInterval(seconds))
        let primary = existing[0]
        await primary.end(content, dismissalPolicy: policy)
        for extra in existing.dropFirst() {
          await extra.end(nil, dismissalPolicy: .immediate)
        }
      } else {
        for activity in existing {
          await activity.end(nil, dismissalPolicy: .immediate)
        }
      }
    }
  }
}
