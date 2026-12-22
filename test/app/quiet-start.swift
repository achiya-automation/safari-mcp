import AppKit

/// Usage: quiet-start <port> <secret> [press | look | window]
///
/// The real app from its first line on, with a small server and with a notification center made of paper. It
/// starts the way Safari MCP starts it, through its address, and nobody asked for a window. With "press" it
/// starts because somebody pressed the button of a notification. With "look" it also does what the window does
/// all the time while it is open, without the window. With "window" it makes the window, tells where it would
/// stand, and never shows it.
/// It prints one line of JSON for everything that happens, and ends at the first thing a person could notice.
extension ControlClient {
    static let ofTheApp = ControlClient(ports: [Int(CommandLine.arguments[1])!], as: "app") { .success(.init(bridge: CommandLine.arguments[2])) }
}

extension AgentsSwitch {
    static func redraw() {}
}

/// Stands in for the file of the same name in the app.
@MainActor
final class NotificationBoard: NSObject, NoticeBoard {
    var onPress: (Notices.Press) async -> Void = { _ in }
    var isInFrontOfThem: () -> Bool = { false }
    private var hung: [HangingNotice] = []

    private var model: GuideModel?

    func start() {
        Self.callByAddress()
        if CommandLine.arguments.contains("press") { Task { await onPress(.init(id: "a1", kind: .ask, isDone: true)) } }
        if CommandLine.arguments.contains("look") {
            let model = GuideModel(feed: ControlFeed(control: .ofTheApp), board: self)
            self.model = model
            Task { await model.follow() }
        }
        Timer.scheduledTimer(withTimeInterval: 0.01, repeats: true) { _ in MainActor.assumeIsolated { Self.look() } }
        NotificationCenter.default.addObserver(forName: NSApplication.didFinishLaunchingNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated {
                Self.say(["started": true])
                if CommandLine.arguments.contains("window") { Self.makeWindow() }
            }
        }
        NotificationCenter.default.addObserver(forName: NSApplication.willTerminateNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { Self.say(["left": true]) }
        }
    }

    private static func look() {
        var noticed: String?
        if NSApp.isActive { noticed = "the focus" }
        if NSApp.activationPolicy() == .regular { noticed = "an icon in the Dock" }
        if let window = NSApp.windows.first(where: \.isVisible) { noticed = "a window (\(type(of: window)), \(window.title))" }
        guard let noticed else { return }
        say(["noticed": noticed])
        exit(1)
    }

    private static func makeWindow() {
        let window = (NSApp.delegate as! AppDelegate).makeWindow()
        // A laptop that stays awake while it is shut has no screen.
        guard let screen = (window.screen ?? .main)?.visibleFrame else { return say(["window": [String: CGFloat]()]) }
        say(["window": ["width": window.frame.width, "fromTheMiddle": window.frame.midX - screen.midX]])
    }

    /// What `open -g safari-mcp-app:notices` makes macOS send, before the app has finished starting.
    private static func callByAddress() {
        let event = NSAppleEventDescriptor(eventClass: AEEventClass(kInternetEventClass), eventID: AEEventID(kAEGetURL),
                                           targetDescriptor: NSAppleEventDescriptor(processIdentifier: getpid()),
                                           returnID: AEReturnID(kAutoGenerateReturnID), transactionID: AETransactionID(kAnyTransactionID))
        event.setParam(NSAppleEventDescriptor(string: "safari-mcp-app:notices"), forKeyword: AEKeyword(keyDirectObject))
        _ = try! event.sendEvent(options: .noReply, timeout: 2)
    }

    private static func say(_ event: [String: Any]) {
        print(String(decoding: try! JSONSerialization.data(withJSONObject: event, options: .sortedKeys), as: UTF8.self))
        fflush(stdout)
    }

    func permission() async -> Guide.Facts.Permission { .given }
    func mayPost() async -> Bool { true }
    func hanging() async -> [HangingNotice] { hung }
    func post(_ notice: ControlStatus.Notice) async -> Bool {
        hung.append(HangingNotice(key: notice.key, kind: notice.kind, at: Date()))
        Self.say(["posted": notice.id])
        return true
    }
    func takeBack(_ keys: [String]) {
        hung.removeAll { keys.contains($0.key) }
        Self.say(["tookBack": keys.count])
    }
}
