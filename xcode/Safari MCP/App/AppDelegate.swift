import AppKit
import SwiftUI

/// How the app lives.
///
/// A person who opens it gets a window, a menu bar and an icon in the Dock. Safari MCP starts it when there
/// is something to tell, and then nobody sees more of it than the notification. It leaves by itself as soon
/// as its window is closed and no question is open.
///
/// Info.plist calls it an app without a Dock icon, and the icon comes when the window does. The other way
/// round, an icon would jump into the Dock and out again with every notification.
@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    private let feed = ControlFeed(control: .ofTheApp)
    private let board = NotificationBoard()
    private lazy var notices = Notices(feed: feed, board: board, memory: Self.posted)
    private(set) lazy var model = GuideModel(feed: feed, board: board)
    private lazy var departure = Departure(after: .seconds(4), unless: { [unowned self] in isOpen || notices.isNeeded }) { NSApp.terminate(nil) }

    private var window: NSWindow?
    /// Also while the window is small in the Dock or the app is hidden.
    private var isOpen = false
    private var following: Task<Void, Never>?
    private var hasStarted = false
    /// Safari MCP or a notification started the app. Neither asks for the window.
    private var wasCalled = false
    private var pressedAt = Date.distantPast
    private var activeAt = Date.distantPast

    private static let posted = Notices.Memory(
        read: { UserDefaults.standard.stringArray(forKey: "postedNotices") ?? [] },
        write: { UserDefaults.standard.set($0, forKey: "postedNotices") })

    // MARK: Starting

    func applicationWillFinishLaunching(_ notification: Notification) {
        board.onPress = { [weak self] in await self?.carryOut($0) }
        board.isInFrontOfThem = { [weak self] in NSApp.isActive && self?.feed.isWatched == true }
        board.start()
        notices.onChange = { [weak self] in self?.departure.consider() }
        notices.isInFront = { [unowned self] in NSApp.isActive || activeAt > pressedAt }
        feed.keepInStep(AgentsSwitch.redraw)
    }

    /// Any web page can open an address of this app. So nobody reads what it says: being called means
    /// "look whether there is something to tell", and the app looks anyway for as long as it runs. A window
    /// that is open stays as it is, and none opens.
    func application(_ application: NSApplication, open urls: [URL]) {
        if !hasStarted { wasCalled = true }
        feed.hurry()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        hasStarted = true
        Task { await feed.follow() }
        let reasons = notification.userInfo ?? [:]
        if wasCalled || reasons[NSApplication.launchUserNotificationUserInfoKey] != nil { return departure.consider() }
        // Not the usual start also means that macOS opens again what was open when the Mac was switched off.
        if reasons[NSApplication.launchIsDefaultUserInfoKey] as? Bool ?? true { show() } else { showUnlessPressed() }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
        if !isOpen { showUnlessPressed() } else if !wasPressed { show() }
        return false
    }

    /// macOS opens an app again when one of its notifications is pressed, and says so a moment before or
    /// after the press itself. Only when there was no press was it the person who wants the window.
    private func showUnlessPressed() {
        Task {
            try? await Task.sleep(for: .milliseconds(300))
            if !wasPressed { show() }
        }
    }

    private var wasPressed: Bool { Date().timeIntervalSince(pressedAt) < 1.5 }

    func applicationDidBecomeActive(_ notification: Notification) { activeAt = Date() }

    // MARK: The window

    private func show() {
        isOpen = true
        NSApp.setActivationPolicy(.regular)
        // From here on somebody waits for what the window says.
        feed.isWatched = true
        if following == nil { following = Task { await model.follow() } }
        // Not in the same turn as the icon, because the menu bar comes only when the app has that already.
        Task {
            // Without its first page a new window would come up small and empty, and then jump.
            if window == nil { await model.knowsWhatToSay() }
            let window = window ?? makeWindow()
            self.window = window
            if window.isMiniaturized { window.deminiaturize(nil) }
            // In front in any case, also when macOS takes a moment to make the app the active one.
            window.orderFrontRegardless()
            window.makeKey()
            if #available(macOS 14.0, *) { NSApp.activate() } else { NSApp.activate(ignoringOtherApps: true) }
        }
    }

    func makeWindow() -> NSWindow {
        let content = NSHostingController(rootView: GuideWindow(model: model, room: { [weak self] in Self.room(for: self?.window) }))
        // The window is as tall as what it says, and grows and shrinks at its lower edge.
        content.sizingOptions = [.preferredContentSize]
        let window = NSWindow(contentViewController: content)
        window.title = "Safari MCP"
        // The sentence is what the window says. Its name is for the Window menu and for those who hear it.
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.styleMask = Self.style
        window.collectionBehavior = [.moveToActiveSpace]
        window.isReleasedWhenClosed = false
        window.isRestorable = false
        window.delegate = self
        // By itself it takes its size only with the next layout. Until then it is one point wide, and would stand
        // with its edge in the middle of the screen.
        window.setContentSize(content.view.fittingSize)
        window.center()
        return window
    }

    private static let style: NSWindow.StyleMask = [.titled, .closable, .miniaturizable]

    /// The height that the screen has for what the window says.
    private static func room(for window: NSWindow?) -> CGFloat {
        guard let screen = window?.screen ?? .main else { return .infinity }
        return NSWindow.contentRect(forFrameRect: screen.visibleFrame, styleMask: style).height
    }

    // MARK: Pressing a notification

    private func carryOut(_ press: Notices.Press) async {
        pressedAt = Date()
        if press.kind == .ask, !press.isDone { SafariApp.isNext() }
        switch await notices.carryOut(press) {
        case .nothing: break
        case .safari: SafariApp.comeForward()
        case .agent: if !ClaudeApp.comeForward(as: press.agent) { show() }
        case .window(let isFixing):
            show()
            if isFixing { model.connectAgain() }
        }
    }

    // MARK: Leaving

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }
    func applicationSupportsSecureRestorableState(_ app: NSApplication) -> Bool { true }
}

extension AppDelegate: NSWindowDelegate {
    /// A page with more to say makes the window grow at its lower edge. Where the screen ends, it moves up.
    func windowDidResize(_ notification: Notification) {
        guard let window = notification.object as? NSWindow, let screen = window.screen ?? .main else { return }
        let end = screen.visibleFrame.minY
        if window.frame.minY < end { window.setFrameOrigin(NSPoint(x: window.frame.minX, y: end)) }
    }

    func windowDidChangeOcclusionState(_ notification: Notification) {
        feed.isWatched = isOpen && window?.occlusionState.contains(.visible) == true
    }

    func windowWillClose(_ notification: Notification) {
        isOpen = false
        feed.isWatched = false
        following?.cancel()
        following = nil
        NSApp.setActivationPolicy(.accessory)
        departure.consider()
    }
}

/// What is inside the window.
struct GuideWindow: View {
    static let textScale = "textScale"

    @ObservedObject var model: GuideModel
    let room: () -> CGFloat
    @AppStorage(textScale) private var scale = 1.0

    var body: some View {
        // Bigger text can need more height than the screen has. Only then does the window scroll.
        ViewThatFits(in: .vertical) {
            GuideView(page: model.page, icon: icon, perform: model.perform)
            ScrollView { GuideView(page: model.page, icon: icon, perform: model.perform) }
        }
        .frame(maxHeight: room())
        .environment(\.textScale, scale)
    }

    private var icon: Image { Image(nsImage: NSApplication.shared.applicationIconImage) }
}
