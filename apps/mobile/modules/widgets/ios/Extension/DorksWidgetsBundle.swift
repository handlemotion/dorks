import SwiftUI
import WidgetKit

@main
struct DorksWidgetsBundle: WidgetBundle {
  var body: some Widget {
    DorksSessionsWidget()
    DorksUsageWidget()
    DorksSessionLiveActivity()
  }
}
