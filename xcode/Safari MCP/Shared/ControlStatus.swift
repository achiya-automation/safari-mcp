import Foundation

/// What the agents are doing right now, in the words of the running Safari MCP.
///
/// It is read leniently on purpose. The app is replaced rarely and Safari MCP often, so a field this
/// version does not know is skipped, and a field that is missing means "none".
struct ControlStatus: Equatable, Sendable {
    /// The one thing worth saying, chosen by the other side: the first of these that is true.
    enum State: String, Sendable, CaseIterable {
        case waiting, trouble, paused, working, left, resting
    }

    struct Pause: Equatable, Sendable {
        enum By: String, Sendable { case user, focus }
        var by: By
        /// Nil means "until somebody resumes".
        var until: Date?
    }

    enum Trouble: String, Sendable, CaseIterable {
        case noExtension = "no_extension", asleep, notPaired = "not_paired", safariClosed = "safari_closed"
        /// A reason added after this version was built.
        case other
    }

    /// Something only the person can do, such as signing in.
    struct Ask: Equatable, Identifiable, Sendable {
        var id: String
        var what: String
        var host: String?
    }

    enum Doing: String, Sendable, CaseIterable {
        case opening, reading, looking, clicking, filling, waiting, running
    }

    /// One page an agent holds.
    struct Job: Equatable, Identifiable, Sendable {
        var id: String
        var agent: String?
        var host: String?
        var task: String?
        var doing: Doing?
        var at: Date?
    }

    struct Finished: Equatable, Sendable {
        var task: String?
        var host: String?
        var at: Date
    }

    /// Something worth telling the person while they look elsewhere. Safari MCP decides what is.
    struct Notice: Equatable, Identifiable, Sendable {
        enum Kind: String, Sendable, CaseIterable { case ask, trouble, done }

        var id: String
        var kind: Kind
        var agent: String?
        var what: String?
        var host: String?
        var since: Date?
        /// How many more jobs ended at the same moment.
        var more = 0

        /// Safari MCP counts its questions from one again after a restart. Together with the time they were
        /// asked, two different questions never look like the same one.
        var key: String { "\(id) \(Int((since?.timeIntervalSince1970 ?? 0) * 1000))" }
    }

    /// Which notices the person wants.
    enum Notify: String, Sendable, CaseIterable { case needs, all, off }

    var rev = 0
    var state = State.resting
    /// The name to show, for example "Claude". Nil when agents of different names are connected.
    var agent: String?
    var paused: Pause?
    var trouble: Trouble?
    var asks: [Ask] = []
    var jobs: [Job] = []
    var leftTabs = 0
    var leftHosts: [String] = []
    /// How many agents were stopped in the middle of something since the pause began.
    var held = 0
    var done: [Finished] = []
    var openTabs = 0
    var idleTabs = 0
    var sessions = 0
    /// Nil when this Safari MCP is from before there were notices.
    var notify: Notify?
    var notices: [Notice] = []
}

extension ControlStatus: Decodable {
    private enum Key: String, CodingKey {
        case rev, state, agent, paused, trouble, asks, jobs, left, held, done, tabs, sessions, notify, notices
        case id, what, host, task, doing, at, by, until, code, hosts, open, idle, kind, since, more
    }

    init(from decoder: Decoder) throws {
        let all = try decoder.container(keyedBy: Key.self)
        rev = all.number(.rev)
        state = all.text(.state).flatMap(State.init) ?? .resting
        agent = all.text(.agent)
        held = all.number(.held)
        sessions = all.number(.sessions)

        if let pause = all.object(.paused) {
            paused = Pause(by: pause.text(.by).flatMap(Pause.By.init) ?? .user, until: pause.date(.until))
        }
        if let problem = all.object(.trouble) {
            trouble = problem.text(.code).flatMap(Trouble.init) ?? .other
        }
        if let pages = all.object(.left) {
            leftTabs = pages.number(.tabs)
            leftHosts = (try? pages.decode([String].self, forKey: .hosts))?.map(\.shown) ?? []
        }
        if let tabs = all.object(.tabs) {
            openTabs = tabs.number(.open)
            idleTabs = tabs.number(.idle)
        }
        asks = all.objects(.asks).compactMap { ask in
            guard let id = ask.text(.id), let what = ask.text(.what) else { return nil }
            return Ask(id: id, what: what, host: ask.text(.host))
        }
        jobs = all.objects(.jobs).compactMap { job in
            guard let id = job.text(.id) else { return nil }
            return Job(id: id, agent: job.text(.agent), host: job.text(.host), task: job.text(.task),
                       doing: job.text(.doing).flatMap(Doing.init), at: job.date(.at))
        }
        done = all.objects(.done).compactMap { entry in
            guard let at = entry.date(.at) else { return nil }
            return Finished(task: entry.text(.task), host: entry.text(.host), at: at)
        }
        notify = all.text(.notify).map { Notify(rawValue: $0) ?? .needs }
        notices = all.objects(.notices).compactMap { notice in
            // A kind added after this version was built has no words here.
            guard let id = notice.text(.id), let kind = notice.text(.kind).flatMap(Notice.Kind.init) else { return nil }
            return Notice(id: id, kind: kind, agent: notice.text(.agent), what: notice.text(.what), host: notice.text(.host),
                          since: notice.date(.since), more: notice.number(.more))
        }
    }
}

private extension KeyedDecodingContainer {
    func text(_ key: Key) -> String? {
        guard let text = (try? decode(String.self, forKey: key))?.shown, !text.isEmpty else { return nil }
        return text
    }

    func number(_ key: Key) -> Int {
        max(0, (try? decode(Int.self, forKey: key)) ?? 0)
    }

    /// Times travel as milliseconds since 1970.
    func date(_ key: Key) -> Date? {
        guard let milliseconds = try? decode(Double.self, forKey: key), milliseconds > 0 else { return nil }
        return Date(timeIntervalSince1970: milliseconds / 1000)
    }

    func object(_ key: Key) -> KeyedDecodingContainer<Key>? {
        try? nestedContainer(keyedBy: Key.self, forKey: key)
    }

    func objects(_ key: Key) -> [KeyedDecodingContainer<Key>] {
        guard var list = try? nestedUnkeyedContainer(forKey: key) else { return [] }
        var found: [KeyedDecodingContainer<Key>] = []
        while !list.isAtEnd {
            // A broken entry is stepped over, so that it cannot hide the ones after it.
            if let entry = try? list.nestedContainer(keyedBy: Key.self) { found.append(entry) } else { _ = try? list.decode(Anything.self) }
        }
        return found
    }
}

private struct Anything: Decodable {
    init(from decoder: Decoder) throws {}
}

private extension String {
    /// Some of these words were written by an agent or come from a web address. Control characters, the
    /// marks that turn text around and the letters that mean something in our own sentences could make our
    /// window say something it does not mean. The two joiners stay, because names and pictures need them.
    var shown: String {
        var text = UnicodeScalarView()
        for scalar in unicodeScalars {
            switch scalar.properties.generalCategory {
            case .control, .lineSeparator, .paragraphSeparator, .spaceSeparator: text.append(" ")
            case .format where scalar != "\u{200C}" && scalar != "\u{200D}", .privateUse: break
            default: text.append(scalar)
            }
        }
        return String(String(text).split(separator: " ").joined(separator: " ").prefix(160))
    }
}
