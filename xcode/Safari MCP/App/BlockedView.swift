import SwiftUI

/// The two cases in which none of the steps can work.
struct BlockedView: View {
    let blocker: Guide.Blocker
    let icon: Image
    let perform: (Guide.Act) -> Void

    var body: some View {
        HStack(alignment: .top, spacing: 14) {
            icon.resizable().frame(width: Look.iconSize, height: Look.iconSize).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: Look.line) {
                switch blocker {
                case .safariIsTooOld:
                    Text("This Safari is too old", comment: "The extension needs Safari 18.4 or later.").words(.sentence)
                    Text("Update it in System Settings, then come back here.", comment: "Below “This Safari is too old”.").words(.body)
                    Buttons { ActButton(act: .updateSafari, weight: .main, perform: perform) }
                case .notInApplications:
                    Text("Move Safari MCP to the Applications folder", comment: "The app was opened from where it was downloaded.").words(.sentence)
                    Text("Safari keeps an extension only while its app stays in one place. Open the app again from there.", comment: "Below “Move Safari MCP to the Applications folder”.").words(.body)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
