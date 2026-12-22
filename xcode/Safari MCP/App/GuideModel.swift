import AppKit
import SwiftUI
import WidgetKit

/// Finds out what is true on this Mac and does what the person asks for. What the window shows follows
/// from the facts alone: see Guide.
@MainActor
final class GuideModel: ObservableObject {
    @Published private(set) var screen = Guide.Screen.moment

    private var facts = Guide.Facts()
    private let feed: ControlFeed
    private let board: NotificationBoard
    /// The calls that are on their way.
    private var sending: Set<String> = []
    private var failedAt: Date?
    /// How many times in a row Safari did not know the extension.
    private var missedSafari = 0

    private static let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
    private static let extensionID = (Bundle.main.bundleIdentifier ?? "com.achiya-automation.safari-mcp") + ".Extension"
    private static let help = "https://github.com/achiya-automation/safari-mcp"

    /// What the window remembers from one time to the next.
    private enum Memory {
        static let isFinished = "isFinished", wasOn = "wasOn", sites = "sitesAllowedIn", hidesTip = "hidesSwitchTip"
    }

    init(feed: ControlFeed, board: NotificationBoard) {
        self.feed = feed
        self.board = board
        let memory = UserDefaults.standard
        facts.isFinished = memory.bool(forKey: Memory.isFinished)
        facts.wasOn = memory.bool(forKey: Memory.wasOn)
        facts.isOnTheWay = Bundle.main.bundlePath.contains("/AppTranslocation/")
        facts.safariIsTooOld = SafariApp.isTooOld
        lookAround()
        feed.listen { [weak self] in self?.hear($0) }
    }

    /// Runs for as long as the window is open.
    func follow() async {
        async let safari: Void = repeating { await self.lookAtSafari() }
        async let rest: Void = repeating { await self.lookAtTheRest() }
        _ = await (safari, rest)
    }

    private func repeating(_ look: @MainActor () async -> Duration) async {
        while !Task.isCancelled {
            let pause = await look()
            try? await Task.sleep(for: pause)
        }
    }

    // MARK: Looking

    /// A step is open that the person finishes in another app.
    private var isWaiting: Bool {
        guard case .steps(let steps) = screen else { return false }
        if case .waiting = steps.safari { return true }
        return steps.safari == .sites || steps.claude == .waiting || steps.tryIt == .asked
    }

    /// Nobody looks at the window, and nothing in it is waited for.
    private var isIdle: Bool { !feed.isWatched && !isWaiting }

    private func lookAtSafari() async -> Duration {
        if let isOn = await SafariApp.isExtensionOn(Self.extensionID) {
            missedSafari = 0
            if isOn != facts.wasOn, isOn { UserDefaults.standard.set(true, forKey: Memory.wasOn) }
            update { $0.extensionSwitch = isOn ? .on : .off; if isOn { $0.wasOn = true } }
        } else {
            // A Mac needs a few seconds to notice a new app.
            missedSafari += 1
            if missedSafari >= 5 { update { $0.extensionSwitch = .notFound } } else if facts.extensionSwitch == .unknown { update { $0.extensionSwitch = .off } }
        }
        return isIdle ? .seconds(5) : facts.extensionSwitch == .on && facts.allowsSites != nil ? .seconds(3) : .seconds(1)
    }

    private func hear(_ news: ControlFeed.News) {
        switch news {
        case .status(let status): take(status)
        case .older: update { $0.service = .older }
        // One missed answer can be a restart: Safari MCP is replaced by itself with every new version.
        case .silence(let times): if times > 1 || facts.service == .unknown { update { $0.service = .none } }
        }
    }

    private func lookAtTheRest() async -> Duration {
        lookAround()
        let permission = await board.permission()
        update { $0.permission = permission }
        if #available(macOS 26.0, *), case .now(let now) = screen, now.mark == .resting {
            let isAdded = (try? await ControlCenter.shared.currentControls())?.contains { $0.kind == AgentsControlKind.name }
            let hidesTip = UserDefaults.standard.bool(forKey: Memory.hidesTip)
            update { $0.canAddSwitch = isAdded == false && !hidesTip }
        }
        return .seconds(isIdle ? 5 : 1)
    }

    private func lookAround() {
        let said = SharedStore.shared.allowsSites(in: Self.version)
        let hasContinued = UserDefaults.standard.string(forKey: Memory.sites) == Self.version
        let hasClaude = ClaudeApp.location != nil, openedAt = ClaudeApp.openedAt
        let hasFailed = failedAt.map { Date().timeIntervalSince($0) < 8 } ?? false
        update {
            $0.allowsSites = said ?? (hasContinued ? true : nil)
            $0.hasClaude = hasClaude
            $0.claudeOpenedAt = openedAt
            $0.hasFailed = hasFailed
        }
    }

    // MARK: Showing

    private func take(_ status: ControlStatus) {
        update {
            $0.service = .running(status)
            $0.link = .no
            if status.state != .trouble { $0.fixedAt = nil }
            $0.visited.formIntersection(status.asks.map(\.id))
        }
        if Guide.hasWorked(facts), !facts.isFinished, facts.extensionSwitch == .on { finish() }
    }

    private func update(_ change: (inout Guide.Facts) -> Void) {
        change(&facts)
        facts.now = Date()
        let next = Guide.screen(for: facts)
        guard next != screen else { return }
        let was = screen
        screen = next
        feed.isAwaited = isWaiting
        if let news = next.news(after: was) { tell(news, isStepDone: next.stepsDone > was.stepsDone) }
    }

    /// Says what changed to somebody who does not see the window.
    private func tell(_ news: LocalizedStringResource, isStepDone: Bool) {
        if let window = NSApp.mainWindow ?? NSApp.windows.first(where: \.isVisible) {
            NSAccessibility.post(element: window, notification: .announcementRequested, userInfo: [
                .announcement: String(localized: news), .priority: NSAccessibilityPriorityLevel.medium.rawValue,
            ])
        }
        guard isStepDone else { return }
        WindowPlace.comeBack()
        if !NSApp.isActive { NSApp.requestUserAttention(.informationalRequest) }
    }

    // MARK: Doing

    func perform(_ act: Guide.Act) {
        switch act {
        case .turnOn, .openSettingsAgain: openSafariSettings()
        case .sitesAllowed:
            UserDefaults.standard.set(Self.version, forKey: Memory.sites)
            // What the extension reported before this moment no longer counts.
            SharedStore.shared.write(nil, to: .allowedSites)
            lookAround()
        case .updateSafari: open("x-apple.systempreferences:com.apple.Software-Update-Settings.extension")
        case .connect: connectClaude()
        case .getClaude: open("https://claude.com/download")
        case .otherApps: open(Self.help + "#quick-start")
        case .tryIt:
            let question = String(localized: "Open Wikipedia in Safari and tell me in one sentence what today’s featured article is", comment: "The first question for Claude. It is written into Claude’s window, and the person sends it.")
            WindowPlace.stepAside()
            if let address = ClaudeApp.ask(question), NSWorkspace.shared.open(address) { update { $0.triedAt = Date() } } else { fail() }
        case .finish: finish()
        case .stop, .stopAll: send(.pause(minutes: 0))
        case .goOn: send(.resume)
        case .show(let id):
            SafariApp.isNext()
            send(.show(id: id)) { $0.visited.insert(id); SafariApp.comeForward() }
        case .answered(let id): send(.answered(id: id))
        case .fix: send(.reconnect) { $0.fixedAt = Date() }
        case .close: send(.closeTabs(all: false))
        case .openClaude: openApp(ClaudeApp.id)
        case .openSafari: openApp(SafariApp.id)
        case .hideTip:
            UserDefaults.standard.set(true, forKey: Memory.hidesTip)
            update { $0.canAddSwitch = false }
        case .callMe(let isOn): if isOn { turnCallsOn() } else { send(.notify(.off)) }
        case .openNotificationSettings:
            open("x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=" + (Bundle.main.bundleIdentifier ?? ""))
        }
    }

    /// The person pressed the notification that says that the agent cannot reach Safari.
    func connectAgain() {
        if case .running(let status) = facts.service, status.trouble == .safariClosed { perform(.openSafari) } else { perform(.fix) }
    }

    /// The first time, macOS asks the person at this point, where they know why.
    private func turnCallsOn() {
        update { $0.isTurningCallsOn = true }
        Task {
            _ = await board.mayPost()
            let permission = await board.permission()
            update { $0.permission = permission; $0.isTurningCallsOn = false }
            // Also after a "no": when they change it in System Settings later, that is all they have to do.
            if case .running(let status) = facts.service, status.notify == .off { send(.notify(.needs)) }
        }
    }

    private func openSafariSettings() {
        WindowPlace.stepAside()
        update { $0.askedSafariAt = Date() }
        Task {
            guard await !SafariApp.showSettings(of: Self.extensionID) else { return }
            WindowPlace.comeBack()
            update { $0.askedSafariAt = nil; $0.extensionSwitch = .notFound }
        }
    }

    private func connectClaude() {
        guard let claude = ClaudeApp.location else { return update { $0.hasClaude = false; $0.link = .no } }
        var times = 1
        if case .asked(_, let before) = facts.link { times = before + 1 }
        update { $0.link = .fetching }
        Task {
            do {
                let file = try await ClaudeApp.connector()
                WindowPlace.stepAside()
                _ = try await NSWorkspace.shared.open([file], withApplicationAt: claude, configuration: .init())
                update { $0.link = .asked(at: Date(), times: times) }
            } catch {
                update { $0.link = .failed }
            }
        }
    }

    private func finish() {
        UserDefaults.standard.set(true, forKey: Memory.isFinished)
        WindowPlace.comeBack()
        update { $0.isFinished = true }
    }

    /// A second press on the same button while the first is on its way does nothing. Another button always
    /// works: a page that takes long to appear must not be in the way of "stop".
    private func send(_ call: ControlClient.Call, then change: @escaping (inout Guide.Facts) -> Void = { _ in }) {
        guard sending.insert(call.path).inserted else { return }
        Task {
            defer { sending.remove(call.path) }
            do {
                feed.tell(.status(try await feed.control.send(call)))
                failedAt = nil
                update { change(&$0); $0.hasFailed = false }
                if #available(macOS 26.0, *) { ControlCenter.shared.reloadControls(ofKind: AgentsControlKind.name) }
            } catch {
                fail()
            }
        }
    }

    private func fail() {
        failedAt = Date()
        update { $0.hasFailed = true }
    }

    private func open(_ address: String) {
        if let url = URL(string: address), !NSWorkspace.shared.open(url) { fail() }
    }

    private func openApp(_ id: String) {
        guard let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: id) else { return fail() }
        NSWorkspace.shared.openApplication(at: app, configuration: .init())
    }
}
