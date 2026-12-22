import SwiftUI

/// Safari MCP on the Mac: one window that turns the extension on, connects Claude, and afterwards says
/// what the agents are doing and lets the person stop them.
@main
struct SafariMCPApp: App {
    @NSApplicationDelegateAdaptor private var delegate: AppDelegate
    @StateObject private var model = GuideModel()
    @AppStorage("textScale") private var textScale = 1.0

    var body: some Scene {
        Window(Text(verbatim: "Safari MCP"), id: "guide") {
            GuideWindow(model: model, textScale: textScale)
        }
        .windowResizability(.contentSize)
        .commands {
            CommandGroup(before: .toolbar) { TextSizeCommands(scale: $textScale) }
            CommandGroup(replacing: .help) { HelpCommands() }
        }
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    /// The app does nothing without its window. Safari uses the extension on its own.
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
}

private struct GuideWindow: View {
    @ObservedObject var model: GuideModel
    let textScale: Double

    var body: some View {
        // Bigger text can need more height than the screen has. Only then does the window scroll.
        ViewThatFits(in: .vertical) {
            GuideView(screen: model.screen, icon: icon, perform: model.perform)
            ScrollView { GuideView(screen: model.screen, icon: icon, perform: model.perform) }
        }
        .environment(\.textScale, textScale)
        .task { await model.follow() }
    }

    private var icon: Image { Image(nsImage: NSApplication.shared.applicationIconImage) }
}

/// The Mac has no text size that apps follow, so this one has its own, with the keys people know.
private struct TextSizeCommands: View {
    @Binding var scale: Double
    private static let sizes = [0.85, 1, 1.15, 1.3, 1.5, 1.75, 2]

    var body: some View {
        Button { step(1) } label: { Text("Bigger Text", comment: "Menu item in the View menu.") }
            .keyboardShortcut("+")
            .disabled(scale >= Self.sizes.last!)
        Button { step(-1) } label: { Text("Smaller Text", comment: "Menu item in the View menu.") }
            .keyboardShortcut("-")
            .disabled(scale <= Self.sizes.first!)
        Button { scale = 1 } label: { Text("Normal Text Size", comment: "Menu item in the View menu.") }
            .keyboardShortcut("0")
            .disabled(scale == 1)
        Divider()
    }

    private func step(_ direction: Int) {
        let now = Self.sizes.firstIndex { $0 >= scale } ?? 1
        scale = Self.sizes[min(max(now + direction, 0), Self.sizes.count - 1)]
    }
}

private struct HelpCommands: View {
    private static let home = URL(string: "https://github.com/achiya-automation/safari-mcp")!

    var body: some View {
        Link(destination: Self.home) { Text("Safari MCP Help", comment: "Menu item in the Help menu. “Safari MCP” is the name of the app.") }
        Link(destination: Self.home.appendingPathComponent("blob/main/SECURITY.md")) { Text("Privacy and Security", comment: "Menu item in the Help menu.") }
        Link(destination: Self.home.appendingPathComponent("issues")) { Text("Report a Problem", comment: "Menu item in the Help menu.") }
    }
}
