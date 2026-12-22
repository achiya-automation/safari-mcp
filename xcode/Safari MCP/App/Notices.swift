import Foundation

/// Where notices hang: the Mac's own notification center, or a stand-in in a test.
@MainActor
protocol NoticeBoard {
    /// Whether notices may be shown. When nobody asked the person yet, macOS asks them now, and this waits
    /// for their answer.
    func mayPost() async -> Bool
    func post(_ notice: ControlStatus.Notice) async -> Bool
    /// What still hangs there, also from an earlier run of the app.
    func hanging() async -> [HangingNotice]
    func takeBack(_ keys: [String])
}

struct HangingNotice: Equatable, Sendable {
    var key: String
    var kind: ControlStatus.Notice.Kind?
    var at: Date
}

/// What the Mac tells the person while they look elsewhere: that an agent needs them, that it cannot reach
/// Safari, and that it is done.
///
/// Safari MCP decides what is worth telling and starts the app for it, without a window. In here is what to
/// post, what to take back, and when to leave again. There is no Apple framework in it but Foundation, so
/// that a command-line test can run all of it against a small server.
@MainActor
final class Notices {
    /// The notices that were posted, so that one the person put away does not come back.
    struct Memory {
        var read: () -> [String]
        var write: ([String]) -> Void
    }

    /// What the person pressed.
    struct Press: Equatable, Sendable {
        var id: String
        var kind: ControlStatus.Notice.Kind
        var agent: String?
        /// The button below a question, and not the notification itself.
        var isDone = false
    }

    /// What is left for the app to do after a press.
    enum Next: Equatable, Sendable {
        case nothing
        /// The page is in front of all others in Safari. Now Safari has to be in front of the other apps.
        case safari
        /// Where the person asked for the job, and where the answer is.
        case agent
        /// The window says how things stand. With `fixing` it also connects Safari again at once.
        case window(fixing: Bool)
    }

    /// Told after every change, because it may be time to leave.
    var onChange: () -> Void = {}
    /// Whether macOS has put this app in front. It does so when a notification is pressed, a moment before or
    /// after it tells the app about the press.
    var isInFront: () -> Bool = { true }

    private let feed: ControlFeed
    private let board: any NoticeBoard
    private let memory: Memory
    /// What Safari MCP wants to be told. Nil until it said anything.
    private var wanted: [ControlStatus.Notice]?
    private var isGone = false
    private var isRefused = false

    private var work: Task<Void, Never>?
    private var isBehind = false
    /// The person is being asked whether notices may be shown. That can take an hour.
    private var isAsking = false
    private var presses = 0

    init(feed: ControlFeed, board: any NoticeBoard, memory: Memory) {
        self.feed = feed
        self.board = board
        self.memory = memory
        feed.listen { [weak self] in self?.hear($0) }
    }

    /// Whether the app has to stay although no window is open.
    var isNeeded: Bool {
        if presses > 0 || (work != nil && !isAsking) { return true }
        guard let wanted else { return !isGone }
        return !isRefused && wanted.contains { $0.kind != .done }
    }

    // MARK: Posting and taking back

    private func hear(_ news: ControlFeed.News) {
        switch news {
        case .status(let status):
            isGone = false
            want(status.notices)
        case .older:
            isGone = true
            want([])
        case .silence(let times) where times >= 4:
            // Nobody is there any more to hear an answer.
            isGone = true
            want([])
        case .silence: break
        }
    }

    private func want(_ list: [ControlStatus.Notice]) {
        guard list != wanted else { return onChange() }
        wanted = list
        guard work == nil else { isBehind = true; return onChange() }
        work = Task {
            repeat { isBehind = false; await catchUp() } while isBehind
            work = nil
            onChange()
        }
    }

    /// A finished job stays true, so its notice may hang there for a while after Safari MCP stopped telling it.
    private static let doneStays: TimeInterval = 60 * 60

    private func catchUp() async {
        let open = Set((wanted ?? []).map(\.key)), hanging = await board.hanging()
        let over = hanging.filter { !open.contains($0.key) && !($0.kind == .done && Date().timeIntervalSince($0.at) < Self.doneStays) }
        if !over.isEmpty { board.takeBack(over.map(\.key)) }

        var known = Set(memory.read()).intersection(open).union(hanging.map(\.key).filter(open.contains))
        defer { if Set(memory.read()) != known { memory.write(known.sorted()) } }
        guard (wanted ?? []).contains(where: { !known.contains($0.key) }) else { return }

        isAsking = true
        onChange()
        let mayPost = await board.mayPost()
        isAsking = false
        isRefused = !mayPost
        guard mayPost else { return }

        // Asked again, because a question can be answered while the person reads another one.
        for notice in wanted ?? [] where !known.contains(notice.key) {
            guard wanted?.contains(where: { $0.key == notice.key }) == true else { continue }
            if await board.post(notice) { known.insert(notice.key) }
        }
    }

    // MARK: Pressing

    /// Carries out what the person pressed. It also works when the press is what started the app.
    func carryOut(_ press: Press) async -> Next {
        presses += 1
        defer { presses -= 1; onChange() }
        switch press.kind {
        case .ask where press.isDone:
            // A refusal means that the question is not open any more, and then nothing is left to do.
            _ = await send(.answered(id: press.id))
            return .nothing
        case .ask:
            guard await send(.show(id: press.id)) else { return .window(fixing: false) }
            await comeInFront()
            return .safari
        case .trouble: return .window(fixing: true)
        case .done:
            await comeInFront()
            return .agent
        }
    }

    /// Only the app in front can give its place to another one, and one that came forward earlier would be
    /// behind this app a moment later. Should macOS leave this app where it is, a second is enough to wait.
    private func comeInFront() async {
        let deadline = Date() + 1
        while !isInFront(), Date() < deadline { try? await Task.sleep(for: .milliseconds(20)) }
    }

    private func send(_ call: ControlClient.Call) async -> Bool {
        guard let status = try? await feed.control.send(call) else { return false }
        feed.tell(.status(status))
        return true
    }
}

// MARK: - Leaving

/// Lets the app go when nothing keeps it: no window and no open question.
@MainActor
final class Departure {
    private let pause: Duration
    private let isKept: () -> Bool
    private let leave: () -> Void
    private var wait: Task<Void, Never>?

    init(after pause: Duration, unless isKept: @escaping () -> Bool, leave: @escaping () -> Void) {
        self.pause = pause
        self.isKept = isKept
        self.leave = leave
    }

    /// Something changed. The app does not leave at once: the job often ends soon after its question was
    /// answered, and that is the next thing to tell.
    func consider() {
        if isKept() {
            wait?.cancel()
            wait = nil
        } else if wait == nil {
            wait = Task {
                guard (try? await Task.sleep(for: pause)) != nil else { return }
                wait = nil
                if !isKept() { leave() }
            }
        }
    }
}

// MARK: - Words

extension ControlStatus.Notice {
    /// The bold line of the notification and the one below it.
    var words: (title: String, text: String) {
        let agent = Guide.name(agent)
        switch kind {
        case .ask:
            return (String(localized: "\(agent) needs you", comment: "The state in one sentence: an AI agent waits for something only the person can do. The variable is its name."), question)
        case .trouble:
            return (String(localized: "\(agent) can’t reach Safari", comment: "The state in one sentence. The variable is the name of an AI agent."),
                    String(localized: "Click here to connect them again.", comment: "A notification, below “Claude can’t reach Safari”. “Them” are the agent and Safari."))
        case .done:
            return (String(localized: "\(agent) is done", comment: "Title of a notification: the agent finished a job. The variable is its name."), job)
        }
    }

    /// The words of an agent can be in another language than the rest of the line, so they keep a direction
    /// of their own.
    private static func apart(_ text: String) -> String { "\u{2068}\(text)\u{2069}" }

    private var question: String {
        var what = what ?? ""
        while what.last == "." { what.removeLast() }
        guard let site = Guide.site(host) else { return what }
        if what.isEmpty { return site }
        // "Sign in to LinkedIn, on linkedin.com" says it twice.
        let isNamed = site.split(separator: ".").contains { $0.count > 3 && what.localizedCaseInsensitiveContains($0) }
        return isNamed ? what : String(localized: "\(Self.apart(what)), on \(Self.apart(site))", comment: "A notification: what the agent needs from the person, and the website it is about. For example “The code from your phone, on clinic.example”.")
    }

    private var job: String {
        let what = what ?? Guide.site(host) ?? ""
        return more == 0 ? what : String(localized: "\(Self.apart(what)), and \(more) more", comment: "A notification: a job the agent finished, and how many others ended at the same time.")
    }
}
