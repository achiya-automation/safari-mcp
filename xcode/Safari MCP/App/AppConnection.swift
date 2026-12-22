import WidgetKit

/// The app's way to the running Safari MCP and to the switch in Control Center. They stand in a file of their own
/// so that a test can start the rest of the app with a small server and without touching this Mac's switch.
extension ControlClient {
    static let ofTheApp = ControlClient(as: "app") { Keys.find() }
}

extension AgentsSwitch {
    static func redraw() {
        if #available(macOS 26.0, *) { ControlCenter.shared.reloadControls(ofKind: kind) }
    }
}
