import AppKit

/// Safari MCP on the Mac. It turns the extension on, connects Claude, says what the agents are doing, and
/// tells the person when one of them needs them. Safari uses the extension without the app.
///
/// It starts as a plain AppKit app and draws with SwiftUI. An app made of SwiftUI scenes may open the window
/// of a scene by itself when it is started through its address, and not every macOS does the same there. This
/// app is started that way whenever there is something to tell, and nothing of it may show then.
@main
enum SafariMCPApp {
    @MainActor static func main() {
        let app = NSApplication.shared, delegate = AppDelegate()
        app.delegate = delegate
        app.mainMenu = MainMenu.make()
        // The app does not keep its delegate alive by itself.
        withExtendedLifetime(delegate) { app.run() }
    }
}
