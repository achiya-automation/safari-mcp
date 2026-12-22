import Foundation

/// What the window shows, worked out from plain facts about this Mac.
///
/// There is no Safari, no network and no clock in here, so that a command-line tool can test and draw
/// every state. GuideModel collects the facts and carries out what the person asks for. In here is which
/// screen follows from them, in GuidePage.swift what it says, and the views only draw the result.
enum Guide {
    /// Everything that is known at one moment.
    struct Facts: Equatable, Sendable {
        /// The extension, as Safari's settings have it.
        enum Switch: Sendable { case unknown, notFound, off, on }

        /// Safari MCP itself, the program that Claude starts.
        enum Service: Equatable, Sendable {
            case unknown, none
            /// It runs, and it is from before the app could stop and continue it.
            case older
            case running(ControlStatus)
        }

        /// The file that connects Claude.
        enum Link: Equatable, Sendable {
            case no, fetching, failed
            /// Claude has it, and its own window asks the person.
            case asked(at: Date, times: Int)
        }

        /// What the person told macOS about notifications of this app.
        enum Permission: Sendable { case notAsked, given, refused }

        var now = Date()
        var safariIsTooOld = false
        /// Opened from where it was downloaded. Safari needs the app to stay in one place.
        var isOnTheWay = false

        var extensionSwitch = Switch.unknown
        /// It was on before, so somebody or something turned it off.
        var wasOn = false
        var askedSafariAt: Date?
        /// Whether Safari lets the extension work on every website. Safari does not tell the app, so this is
        /// what the extension reported or what the person said. Nil means that nobody said anything yet.
        var allowsSites: Bool?

        var service = Service.unknown
        var hasClaude = true
        /// When the Claude app was opened. Nil while it is closed.
        var claudeOpenedAt: Date?
        var link = Link.no
        var triedAt: Date?
        /// The person has been through the steps before.
        var isFinished = false
        /// They ended while this window was open. Until it closes, or something needs the person, it says
        /// that everything works.
        var hasJustFinished = false

        /// Questions whose page the person has already been taken to.
        var visited: Set<String> = []
        var fixedAt: Date?
        /// The last button did not do what it says.
        var hasFailed = false

        /// Nil until macOS has said it.
        var permission: Permission?
        /// The person turned the calls on, and macOS asks them whether that is all right.
        var isTurningCallsOn = false
    }

    /// The line "Call me when Claude needs me".
    enum Calls: Equatable, Sendable {
        case off, on
        /// The person told macOS that this app may not show notifications. Only System Settings can change it.
        case refused
    }

    enum Screen: Equatable, Sendable {
        /// Nothing is known yet. This lasts less than a second.
        case moment
        case blocked(Blocker)
        case steps(Steps)
        /// What is going on, once the steps are done.
        case now
    }

    enum Blocker: Equatable, Sendable { case safariIsTooOld, notInApplications }

    /// The three steps. At most one of them is open.
    struct Steps: Equatable, Sendable {
        enum Safari: Equatable, Sendable {
            case start
            /// Safari turned the extension off, which it does after some updates.
            case turnedOff
            /// Safari's settings are open. After a while a hint says why the box may not react.
            case waiting(isSlow: Bool)
            /// The extension is on, and Safari still has to let it work on every website.
            case sites
            case notFound
            case done
        }

        enum Claude: Equatable, Sendable {
            case later, start, fetching, waiting
            case late(again: Bool)
            case failed, notInstalled, done
        }

        enum Try: Equatable, Sendable { case later, start(hasClaude: Bool), asked, done }

        var safari: Safari
        var claude: Claude
        var tryIt: Try

        var done: Int { (safari == .done ? 1 : 0) + (claude == .done ? 1 : 0) + (tryIt == .done ? 1 : 0) }
    }

    /// Everything a person can press.
    enum Act: Hashable, Sendable {
        case turnOn, sitesAllowed, updateSafari
        case connect, getClaude, otherApps
        case tryIt, finish
        case stop, goOn, show(id: String), answered(id: String), fix, close, openClaude, openSafari
        case callMe(Bool), openNotificationSettings
    }

    /// Nil when there is no such line: nothing runs, or this Safari MCP does not know about notices yet.
    static func calls(_ facts: Facts) -> Calls? {
        guard case .running(let status) = facts.service, let notify = status.notify, let permission = facts.permission else { return nil }
        if facts.isTurningCallsOn { return .on }
        if permission == .refused { return .refused }
        return permission == .given && notify != .off ? .on : .off
    }

    // MARK: Which screen

    static func screen(for facts: Facts) -> Screen {
        if facts.safariIsTooOld { return .blocked(.safariIsTooOld) }
        if facts.isOnTheWay { return .blocked(.notInApplications) }
        guard facts.extensionSwitch != .unknown, facts.service != .unknown else { return .moment }
        // Somebody who connects Claude again later sees that step, and only until it is done.
        let isConnecting = facts.service == .none && facts.link != .no
        if isSafariDone(facts), facts.isFinished || hasWorked(facts), !isConnecting {
            return facts.hasJustFinished && isCalm(facts) ? .steps(Steps(safari: .done, claude: .done, tryIt: .done)) : .now
        }
        return .steps(steps(facts))
    }

    /// Nothing waits for the person.
    private static func isCalm(_ facts: Facts) -> Bool {
        guard case .running(let status) = facts.service else { return false }
        return [.working, .left, .resting].contains(status.state)
    }

    /// A page that was opened is the only real proof that all three steps are done.
    static func hasWorked(_ facts: Facts) -> Bool {
        guard case .running(let status) = facts.service else { return false }
        return !status.jobs.isEmpty || !status.done.isEmpty
    }

    /// A clear "no" from the extension counts more than what worked before: Safari forgets the websites
    /// when the app is replaced.
    private static func isSafariDone(_ facts: Facts) -> Bool {
        facts.extensionSwitch == .on && (facts.allowsSites ?? (facts.isFinished || hasWorked(facts)))
    }

    private static func steps(_ facts: Facts) -> Steps {
        let isSafariDone = isSafariDone(facts)
        let safari: Steps.Safari
        switch facts.extensionSwitch {
        case .on: safari = isSafariDone ? .done : .sites
        case .notFound: safari = .notFound
        case .off, .unknown:
            if let asked = facts.askedSafariAt {
                safari = .waiting(isSlow: facts.now.timeIntervalSince(asked) > 40)
            } else {
                safari = facts.wasOn ? .turnedOff : .start
            }
        }

        var claude = Steps.Claude.later
        switch facts.service {
        case .older, .running: claude = .done
        case .none, .unknown:
            guard isSafariDone else { break }
            switch facts.link {
            case .no: claude = facts.hasClaude ? .start : .notInstalled
            case .fetching: claude = .fetching
            case .failed: claude = .failed
            case .asked(let at, let times): claude = facts.now.timeIntervalSince(at) < 60 ? .waiting : .late(again: times > 1)
            }
        }

        let isLast = isSafariDone && claude == .done
        return Steps(safari: safari, claude: claude,
                     tryIt: !isLast ? .later : facts.triedAt == nil ? .start(hasClaude: facts.hasClaude) : .asked)
    }
}

extension Guide {
    /// Safari loads an extension from outside the App Store since 18.4.
    static func isTooOld(safari version: String) -> Bool {
        let parts = version.split(separator: ".").map { Int($0) ?? 0 }
        guard let major = parts.first, major > 0 else { return false }
        return (major, parts.dropFirst().first ?? 0) < (18, 4)
    }
}
