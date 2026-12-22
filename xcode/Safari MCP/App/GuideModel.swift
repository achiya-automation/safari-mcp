import AppKit
import SafariServices
import SwiftUI
import WidgetKit

/// Finds out what is true on this Mac and does what the person asks for. What the window shows follows
/// from the facts alone: see Guide.
@MainActor
final class GuideModel: ObservableObject {
    @Published private(set) var screen = Guide.Screen.moment

    private var facts = Guide.Facts()
    private let control = ControlClient { ControlClient.Keys.find() }
    private var isSending = false
    private var failedAt: Date?
    /// How many times in a row Safari did not know the extension, and Safari MCP did not answer.
    private var missedSafari = 0, missedControl = 0

    private static let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
    private static let extensionID = (Bundle.main.bundleIdentifier ?? "com.achiya-automation.safari-mcp") + ".Extension"
    private static let help = "https://github.com/achiya-automation/safari-mcp"

    /// What the window remembers from one time to the next.
    private enum Memory {
        static let isFinished = "isFinished", wasOn = "wasOn", sites = "sitesAllowedIn", hidesTip = "hidesSwitchTip"
    }

    init() {
        let memory = UserDefaults.standard
        facts.isFinished = memory.bool(forKey: Memory.isFinished)
        facts.wasOn = memory.bool(forKey: Memory.wasOn)
        facts.isOnTheWay = Bundle.main.bundlePath.contains("/AppTranslocation/")
        facts.safariIsTooOld = Self.safariIsTooOld()
        lookAround()
    }

    /// Runs for as long as the window exists.
    func follow() async {
        async let safari: Void = repeating { await self.lookAtSafari() }
        async let service: Void = repeating { await self.lookAtControl() }
        async let rest: Void = repeating { await self.lookAtTheRest() }
        _ = await (safari, service, rest)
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
    private var isIdle: Bool { !NSApp.occlusionState.contains(.visible) && !isWaiting }

    private func lookAtSafari() async -> Duration {
        let isOn = await withCheckedContinuation { (answer: CheckedContinuation<Bool?, Never>) in
            SFSafariExtensionManager.getStateOfSafariExtension(withIdentifier: Self.extensionID) { state, _ in
                answer.resume(returning: state?.isEnabled)
            }
        }
        if let isOn {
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

    private func lookAtControl() async -> Duration {
        do {
            let status: ControlStatus
            if missedControl == 0, case .running(let last) = facts.service {
                status = try await control.send(.watch(rev: last.rev))
            } else {
                status = try await control.send(.status)
            }
            missedControl = 0
            take(status)
            return .milliseconds(400)
        } catch ControlClient.Failure.older {
            missedControl = 0
            update { $0.service = .older }
            return .seconds(5)
        } catch ControlClient.Failure.noKey(let problem) where problem != .missing {
            // Something keeps this app from the secret. The button in Safari's toolbar still does everything.
            let isAlive = await control.looksAlive()
            update { $0.service = isAlive ? .older : .none }
            return .seconds(4)
        } catch {
            // One missed answer can be a restart: Safari MCP is replaced by itself with every new version.
            missedControl += 1
            if missedControl > 1 || facts.service == .unknown { update { $0.service = .none } }
            return isWaiting ? .milliseconds(1500) : .seconds(isIdle ? 8 : 3)
        }
    }

    private func lookAtTheRest() async -> Duration {
        lookAround()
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

    /// Safari takes an extension from outside the App Store since 18.4.
    private static func safariIsTooOld() -> Bool {
        guard let safari = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.apple.Safari"),
              let version = Bundle(url: safari)?.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String else { return false }
        return Guide.isTooOld(safari: version)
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
        case .show(let id): send(.show(id: id)) { $0.visited.insert(id) }
        case .answered(let id): send(.answered(id: id))
        case .fix: send(.reconnect) { $0.fixedAt = Date() }
        case .close: send(.closeTabs(all: false))
        case .openClaude: openApp(ClaudeApp.id)
        case .openSafari: openApp("com.apple.Safari")
        case .hideTip:
            UserDefaults.standard.set(true, forKey: Memory.hidesTip)
            update { $0.canAddSwitch = false }
        }
    }

    private func openSafariSettings() {
        WindowPlace.stepAside()
        update { $0.askedSafariAt = Date() }
        SFSafariApplication.showPreferencesForExtension(withIdentifier: Self.extensionID) { [weak self] error in
            guard error != nil else { return }
            Task { @MainActor in
                WindowPlace.comeBack()
                self?.update { $0.askedSafariAt = nil; $0.extensionSwitch = .notFound }
            }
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

    /// One thing at a time: a second press while the first is on its way does nothing.
    private func send(_ call: ControlClient.Call, then change: @escaping (inout Guide.Facts) -> Void = { _ in }) {
        guard !isSending else { return }
        isSending = true
        Task {
            defer { isSending = false }
            do {
                take(try await control.send(call))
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
