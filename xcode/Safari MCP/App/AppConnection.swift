/// The app's way to the running Safari MCP. It stands in a file of its own so that a test can start the rest
/// of the app against a small server.
extension ControlClient {
    static let ofTheApp = ControlClient(as: "app") { Keys.find() }
}
