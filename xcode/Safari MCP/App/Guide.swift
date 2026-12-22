import Foundation

/// What the window shows, worked out from plain facts about this Mac.
///
/// There is no Safari, no network and no clock in here, so that a command-line tool can test and draw
/// every state. GuideModel collects the facts and carries out what the person asks for; the views only
/// draw the result.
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

        /// Questions whose page the person has already been taken to.
        var visited: Set<String> = []
        var fixedAt: Date?
        /// The last button did not do what it says.
        var hasFailed = false
        /// This Mac has a place for the switch, it is not there yet, and the person did not put the tip away.
        var canAddSwitch = false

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
        case now(Now)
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

        enum Try: Equatable, Sendable { case later, start(hasClaude: Bool), asked }

        var safari: Safari
        var claude: Claude
        var tryIt: Try
    }

    /// Everything a person can press.
    enum Act: Hashable, Sendable {
        case turnOn, openSettingsAgain, sitesAllowed, updateSafari
        case connect, getClaude, otherApps
        case tryIt, finish
        case stop, stopAll, goOn, show(id: String), answered(id: String), fix, close(pages: Int), openClaude, openSafari
        case hideTip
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
        if isSafariDone(facts), facts.isFinished || hasWorked(facts), !isConnecting { return .now(now(facts)) }
        return .steps(steps(facts))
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

extension Guide.Screen {
    var stepsDone: Int {
        guard case .steps(let steps) = self else { return 0 }
        return (steps.safari == .done ? 1 : 0) + (steps.claude == .done ? 1 : 0)
    }

    /// What to read aloud when this screen takes the place of another one.
    func news(after old: Self) -> LocalizedStringResource? {
        switch self {
        case .now(let now):
            if case .now(let before) = old, before.sentence == now.sentence { return nil }
            return old == .moment ? nil : now.sentence
        case .steps(let steps) where stepsDone > old.stepsDone && old != .moment:
            if steps.safari == .done, steps.claude == .done { return LocalizedStringResource("All set", comment: "Title of the third step, once the first two are done.") }
            return steps.safari == .done
                ? LocalizedStringResource("Safari is ready", comment: "The first step is done.")
                : LocalizedStringResource("Claude is connected", comment: "The second step is done.")
        case .steps, .blocked, .moment: return nil
        }
    }
}

// MARK: - What is happening now

extension Guide {
    /// Words of ours, or words an agent wrote. The second kind is shown as it is and never translated.
    enum Line: Equatable, Sendable {
        case ours(LocalizedStringResource)
        case theirs(String)
    }

    /// One sentence, at most two buttons, at most three pages, and what was done today.
    struct Now: Equatable, Sendable {
        enum Mark: Equatable, Sendable, CaseIterable { case resting, working, needsYou, paused, trouble }

        struct Row: Equatable, Identifiable, Sendable {
            var id: String
            var text: Line
            var place: String?
            /// Only when agents of different names work at the same time.
            var agent: LocalizedStringResource?
        }

        struct Past: Equatable, Identifiable, Sendable {
            var id: Int
            var text: String
            var place: String?
            var at: Date
        }

        var mark: Mark
        var sentence: LocalizedStringResource
        var details: [Line] = []
        /// The one blue button. There is none when nothing has to be done.
        var main: Act?
        var other: Act?
        var rows: [Row] = []
        var more: LocalizedStringResource?
        var past: [Past] = []
        var hasFailed = false
        /// How to stop and continue without this window. Only while nothing else needs attention.
        var showsSwitchTip = false
    }

    private static let listed = 3
    private static let remembered = 5

    private static func now(_ facts: Facts) -> Now {
        var now: Now
        switch facts.service {
        case .running(let status):
            now = describe(status, facts)
            let today = status.done.filter { Calendar.current.isDate($0.at, inSameDayAs: facts.now) }
            now.past = today.prefix(remembered).enumerated().compactMap { place, entry in
                guard let text = entry.task ?? site(entry.host) else { return nil }
                return Now.Past(id: place, text: text, place: entry.task == nil ? nil : site(entry.host), at: entry.at)
            }
        case .older:
            now = Now(mark: .resting, sentence: LocalizedStringResource("\(name("Claude")) is connected to Safari", comment: "The state in one sentence. The variable is the name of an AI agent."),
                      details: [.ours(LocalizedStringResource("To stop it or let it continue, use the Safari MCP button in Safari’s toolbar.", comment: "Shown when an older version of the background program runs, which this window cannot stop."))])
        case .none, .unknown:
            now = withoutClaude(facts)
        }
        now.hasFailed = facts.hasFailed
        if case .running = facts.service, now.mark == .resting, now.main == nil { now.showsSwitchTip = facts.canAddSwitch }
        return now
    }

    /// Nothing answers. Claude starts Safari MCP together with itself, so the reason is nearly always Claude.
    private static func withoutClaude(_ facts: Facts) -> Now {
        let claude = name("Claude")
        guard let opened = facts.claudeOpenedAt else {
            return Now(mark: .resting, sentence: LocalizedStringResource("\(claude) isn’t open", comment: "The state in one sentence. The variable is the name of an AI agent, which is also an app."),
                       details: [.ours(LocalizedStringResource("Open it and it connects by itself.", comment: "Below “Claude isn’t open”."))],
                       main: facts.hasClaude ? .openClaude : nil)
        }
        if facts.now.timeIntervalSince(opened) < 20 {
            return Now(mark: .resting, sentence: LocalizedStringResource("\(claude) is opening", comment: "The state in one sentence. The variable is the name of an AI agent, which is also an app."),
                       details: [.ours(LocalizedStringResource("It connects by itself in a moment.", comment: "Below “Claude is opening”."))])
        }
        return Now(mark: .resting, sentence: LocalizedStringResource("\(claude) isn’t connected to Safari", comment: "The state in one sentence. The variable is the name of an AI agent."), main: .connect)
    }

    private static func describe(_ status: ControlStatus, _ facts: Facts) -> Now {
        let agent = name(status.agent ?? onlyName(status.jobs))
        switch status.state {
        case .waiting: return waiting(status, agent, facts)
        case .trouble: return trouble(status, agent, facts)
        case .paused: return paused(status, agent)
        case .working: return working(active(status.jobs, facts), agent)
        case .left:
            return Now(mark: .resting, sentence: leftBehind(status.leftTabs), main: .close(pages: status.leftTabs))
        case .resting:
            let isNew = status.done.isEmpty && status.sessions > 0
            return Now(mark: .resting, sentence: LocalizedStringResource("\(agent) isn’t using Safari now", comment: "The state in one sentence. The variable is the name of an AI agent."),
                       details: isNew ? [.ours(LocalizedStringResource("It’s connected. Just ask it for something in Safari.", comment: "Below “Claude isn’t using Safari now”, before anything was ever done."))] : [])
        }
    }

    private static func waiting(_ status: ControlStatus, _ agent: LocalizedStringResource, _ facts: Facts) -> Now {
        let jobs = active(status.jobs, facts)
        guard let ask = status.asks.first else { return working(jobs, agent) }
        var now = Now(mark: .needsYou, sentence: LocalizedStringResource("\(agent) needs you", comment: "The state in one sentence: an AI agent waits for something only the person can do. The variable is its name."),
                      details: [.theirs(ask.what)] + (site(ask.host).map { [.theirs($0)] } ?? []))
        // First the way there. Once the person has been there, the next thing to press is that it is done.
        let hasBeenThere = facts.visited.contains(ask.id)
        now.main = hasBeenThere ? .answered(id: ask.id) : .show(id: ask.id)
        now.other = .stopAll
        let others = status.asks.count - 1
        if others > 0 {
            now.more = LocalizedStringResource("\(others) more things are waiting for you", comment: "How many other questions wait for the person.")
        } else if jobs.contains(where: { site($0.host) != site(ask.host) }) {
            now.more = LocalizedStringResource("The others keep going", comment: "The other agents go on working while one of them waits for the person.")
        }
        return now
    }

    private static func trouble(_ status: ControlStatus, _ agent: LocalizedStringResource, _ facts: Facts) -> Now {
        let why: LocalizedStringResource
        if let fixed = facts.fixedAt {
            why = facts.now.timeIntervalSince(fixed) < 12
                ? LocalizedStringResource("Connecting them again…", comment: "Safari and the agent are being connected again.")
                : LocalizedStringResource("Still no answer. Quit Safari and open it again.", comment: "Connecting again did not help.")
        } else {
            switch status.trouble {
            case .asleep: why = LocalizedStringResource("The connection fell asleep. The button wakes it up.", comment: "Why the agent cannot reach Safari. The button is called Fix It.")
            case .notPaired: why = LocalizedStringResource("They have to be connected again.", comment: "Why the agent cannot reach Safari. “They” are Safari and the agent.")
            case .safariClosed: why = LocalizedStringResource("Safari is closed. It opens by itself when it’s needed.", comment: "Why the agent cannot reach Safari.")
            case .noExtension, .other, nil: why = LocalizedStringResource("Safari isn’t answering. The button connects them again.", comment: "Why the agent cannot reach Safari. The button is called Fix It.")
            }
        }
        return Now(mark: .trouble, sentence: LocalizedStringResource("\(agent) can’t reach Safari", comment: "The state in one sentence. The variable is the name of an AI agent."),
                   details: [.ours(why)], main: status.trouble == .safariClosed ? .openSafari : .fix)
    }

    private static func paused(_ status: ControlStatus, _ agent: LocalizedStringResource) -> Now {
        var details: [Line] = []
        if status.held > 0 {
            details.append(.ours(LocalizedStringResource("\(status.held) jobs are waiting.", comment: "How many agents were stopped in the middle of something.")))
        }
        if let until = status.paused?.until {
            details.append(.ours(LocalizedStringResource("\(agent) goes on by itself at \(until, format: .dateTime.hour().minute()).", comment: "The first variable is the name of an AI agent, the second is a time of day.")))
        } else if status.openTabs > 0 {
            details.append(.ours(LocalizedStringResource("The pages stayed as they were.", comment: "Nothing was closed when the agents were stopped.")))
        }
        let isFocus = status.paused?.by == .focus
        return Now(mark: .paused,
                   sentence: isFocus
                       ? LocalizedStringResource("Focus stopped it. Safari is yours", comment: "The state in one sentence: a macOS Focus stopped the agents.")
                       : LocalizedStringResource("You stopped it. Safari is yours", comment: "The state in one sentence: the person stopped the agents."),
                   details: details, main: .goOn)
    }

    /// An agent keeps its pages for a while after the last thing it did there. "Working" means the last minute.
    private static func active(_ jobs: [ControlStatus.Job], _ facts: Facts) -> [ControlStatus.Job] {
        jobs.filter { job in job.at.map { facts.now.timeIntervalSince($0) <= 60 } ?? true }
    }

    private static func working(_ jobs: [ControlStatus.Job], _ agent: LocalizedStringResource) -> Now {
        var now = Now(mark: .working, sentence: LocalizedStringResource("\(agent) is working in Safari", comment: "The state in one sentence. The variable is the name of an AI agent."), other: .stop)
        if jobs.count == 1, let job = jobs.first {
            now.sentence = LocalizedStringResource("\(agent) is working in \(1) pages", comment: "The state in one sentence. The first variable is the name of an AI agent, the second is how many pages it works in.")
            now.rows = [row(job, names: 1)]
        } else if jobs.count > 1 {
            now.sentence = LocalizedStringResource("\(agent) is working in \(jobs.count) pages", comment: "The state in one sentence. The first variable is the name of an AI agent, the second is how many pages it works in.")
            let names = Set(jobs.map(\.agent)).count
            now.rows = jobs.prefix(listed).map { row($0, names: names) }
            if jobs.count > listed {
                now.more = LocalizedStringResource("and \(jobs.count - listed) more pages", comment: "Below a list of three pages: how many more there are.")
            }
        }
        return now
    }

    private static func row(_ job: ControlStatus.Job, names: Int) -> Now.Row {
        let host = site(job.host)
        let agent = names > 1 ? job.agent.map { name($0) } : nil
        if let task = job.task { return Now.Row(id: job.id, text: .theirs(task), place: host, agent: agent) }
        guard let host else {
            return Now.Row(id: job.id, text: .ours(LocalizedStringResource("Working in a page", comment: "What an agent does right now, when nothing more is known.")), agent: agent)
        }
        let doing: LocalizedStringResource
        switch job.doing {
        case .opening: doing = LocalizedStringResource("Opening \(host)", comment: "What an agent does right now. The variable is the name of a website.")
        case .reading: doing = LocalizedStringResource("Reading \(host)", comment: "What an agent does right now. The variable is the name of a website.")
        case .looking: doing = LocalizedStringResource("Looking at \(host)", comment: "What an agent does right now. The variable is the name of a website.")
        case .clicking: doing = LocalizedStringResource("Clicking on \(host)", comment: "What an agent does right now. The variable is the name of a website.")
        case .filling: doing = LocalizedStringResource("Filling in a form on \(host)", comment: "What an agent does right now. The variable is the name of a website.")
        case .waiting: doing = LocalizedStringResource("Waiting for \(host) to load", comment: "What an agent does right now. The variable is the name of a website.")
        case .running, nil: doing = LocalizedStringResource("Working on \(host)", comment: "What an agent does right now. The variable is the name of a website.")
        }
        return Now.Row(id: job.id, text: .ours(doing), agent: agent)
    }

    private static func leftBehind(_ pages: Int) -> LocalizedStringResource {
        LocalizedStringResource("\(pages) pages were left open, and nobody is using them", comment: "The state in one sentence: agents ended without closing their pages.")
    }

    // MARK: Names

    /// People see "Claude" or "the agent". Another agent keeps its own name.
    static func name(_ agent: String?) -> LocalizedStringResource {
        guard let agent else { return LocalizedStringResource("The agent", comment: "Stands for the name of an AI agent when it is not known, at the beginning of a sentence.") }
        return agent.lowercased() == "claude" ? LocalizedStringResource("Claude", comment: "The name of the AI agent.") : LocalizedStringResource("\(String(agent.prefix(24)))", comment: "Do not translate.")
    }

    /// Several agents are connected, and only one of them holds pages.
    private static func onlyName(_ jobs: [ControlStatus.Job]) -> String? {
        let names = Set(jobs.map(\.agent))
        return names.count == 1 ? names.first ?? nil : nil
    }

    static func site(_ host: String?) -> String? {
        guard let host else { return nil }
        return (host.lowercased().hasPrefix("www.") ? String(host.dropFirst(4)) : host).nilWhenEmpty
    }
}

private extension String {
    var nilWhenEmpty: String? { isEmpty ? nil : self }
}

extension Guide.Act {
    /// The words on a button of the state after the setup.
    var label: LocalizedStringResource {
        switch self {
        case .stop: return LocalizedStringResource("Stop", comment: "Button: stops the agents in Safari until the person lets them continue.")
        case .stopAll: return LocalizedStringResource("Stop Everything", comment: "Button: stops all agents in Safari, not only the one that waits for the person.")
        case .goOn: return LocalizedStringResource("Continue", comment: "Button: lets the agents work in Safari again.")
        case .show: return LocalizedStringResource("Take Me There", comment: "Button: brings the page an agent asks about to the front.")
        case .answered: return LocalizedStringResource("I’m Done", comment: "Button: the person did what the agent was waiting for.")
        case .fix: return LocalizedStringResource("Fix It", comment: "Button: connects the agent and Safari again.")
        case .close(let pages): return pages == 1
            ? LocalizedStringResource("Close It", comment: "Button: closes the one page that was left open.")
            : LocalizedStringResource("Close Them", comment: "Button: closes the pages that were left open.")
        case .openClaude: return LocalizedStringResource("Open Claude", comment: "Button: opens the Claude app.")
        case .openSafari: return LocalizedStringResource("Open Safari", comment: "Button: opens Safari.")
        case .turnOn: return LocalizedStringResource("Turn On in Safari", comment: "Button: opens the list of extensions in Safari’s settings.")
        case .openSettingsAgain: return LocalizedStringResource("No window? Open it again", comment: "Quiet button, when Safari’s settings did not open or were closed.")
        case .sitesAllowed: return LocalizedStringResource("Continue", comment: "Button: lets the agents work in Safari again.")
        case .updateSafari: return LocalizedStringResource("Update", comment: "Button: opens Software Update in System Settings.")
        case .connect: return LocalizedStringResource("Connect Claude", comment: "Button and step: connects the Claude app to Safari.")
        case .getClaude: return LocalizedStringResource("Get Claude", comment: "Button: opens the page where the Claude app can be downloaded.")
        case .otherApps: return LocalizedStringResource("Using another app?", comment: "Quiet button: opens a help page about AI apps other than Claude.")
        case .tryIt: return LocalizedStringResource("Try It Now", comment: "Button: opens Claude with a first question written in it.")
        case .finish: return LocalizedStringResource("Done", comment: "Button: the person did what the agent was waiting for, or is through with the setup.")
        case .hideTip: return LocalizedStringResource("Hide This Tip", comment: "Quiet button below a tip.")
        case .callMe: return LocalizedStringResource("Call me when Claude needs me", comment: "A switch: macOS shows a notification when the agent waits for the person.")
        case .openNotificationSettings: return LocalizedStringResource("Turn on in System Settings", comment: "Quiet button: opens the page where macOS lets this app show notifications.")
        }
    }
}
