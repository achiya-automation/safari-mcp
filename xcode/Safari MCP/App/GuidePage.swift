import Foundation

/// What each screen says. The panel that opens from Safari's toolbar says the same words for the same state
/// (extension/popup/state.js, extension/_locales), so the two change together.
extension Guide {
    /// Everything on one screen, from top to bottom.
    struct Page: Equatable, Sendable {
        /// What is going on in one word. The window answers when this changes, and not with every page that
        /// comes and goes.
        enum Moment: Equatable, Sendable {
            case unknown, blocked, steps(done: Int), working, waiting, stopped, trouble, left, resting, closed
        }

        enum Block: Equatable, Sendable {
            case picture(Picture)
            /// What to do in another window.
            case advice(LocalizedStringResource)
            case quiet(LocalizedStringResource)
            /// A smaller sentence with something to press in it.
            case sentence(Sentence)
            case rows([Row])
            /// Quiet words to press.
            case help(Act, LocalizedStringResource)
            /// The last button did not do what it says.
            case failed
        }

        var moment: Moment
        /// The steps begin with the icon of the app. Later the person knows whose window this is.
        var hasIcon = false
        var sentence: Sentence?
        var blocks: [Block] = []
        var calls: CallLine?
    }

    /// The one picture of a step: the window the person will see next, and the pointer on what to press there.
    enum Picture: Equatable, Sendable {
        case tickBox, websites, install
        /// The agent with this name and the person in one page.
        case together(LocalizedStringResource)
    }

    /// A page an agent works in, when there are several.
    struct Row: Equatable, Identifiable, Sendable {
        var id: String
        var words: Words
        var place: String?
        /// Only when agents of different names work at the same time.
        var agent: LocalizedStringResource?
    }

    /// The line "Call me when Claude needs me" with its switch.
    struct CallLine: Equatable, Sendable {
        var state: Calls
        var words: LocalizedStringResource
    }

    static func page(for facts: Facts) -> Page {
        switch screen(for: facts) {
        case .moment: return Page(moment: .unknown)
        case .blocked(let blocker): return page(for: blocker)
        case .steps(let steps): return page(for: steps, facts)
        case .now: return now(facts)
        }
    }

    // MARK: - The steps

    private static func page(for steps: Steps, _ facts: Facts) -> Page {
        var page = Page(moment: .steps(done: steps.done), hasIcon: true)
        page.sentence = Sentence(phrases: [.init(words: .ours(LocalizedStringResource("\(Sentence.part(0)), \(Sentence.part(1)), and \(Sentence.part(2)).", comment: "The setup in one sentence. The variables are its three steps: “Turn it on in Safari”, “connect Claude” and “try it”, and once they are done “On in Safari”, “Claude is connected” and “it works”.")), voice: .strong)],
                                 parts: [part(for: steps.safari), part(for: steps.claude, facts), part(for: steps.tryIt)])
        page.blocks = steps.safari != .done ? advice(for: steps.safari) : steps.claude != .done ? advice(for: steps.claude) : advice(for: steps.tryIt, facts)
        if facts.hasFailed { page.blocks.append(.failed) }
        if steps.tryIt == .done { page.calls = callLine(facts) }
        return page
    }

    private static func part(for step: Steps.Safari) -> Sentence.Part {
        if step == .done { return .done(LocalizedStringResource("On in Safari", comment: "The first step of the setup is done. It opens the sentence “On in Safari, connect Claude, and try it.”")) }
        // While Safari's settings are open, the thing to press is there. Pressing here opens them again.
        let isMain = switch step { case .waiting, .sites: false; default: true }
        return .press(.init(act: .turnOn, words: LocalizedStringResource("Turn it on in Safari", comment: "The first step of the setup, to press. It opens the sentence “Turn it on in Safari, connect Claude, and try it.”"), isMain: isMain))
    }

    private static func advice(for step: Steps.Safari) -> [Page.Block] {
        let ticking = LocalizedStringResource("In Safari’s settings, tick **Safari MCP** and click **Turn On**. Then click **Always Allow on Every Website**.", comment: "What to do in Safari’s settings. The words between ** are bold. “Turn On” and “Always Allow on Every Website” are the buttons there, in Safari’s own words.")
        let promise = Page.Block.quiet(LocalizedStringResource("Claude acts only in tabs it opened", comment: "Below what to do in Safari’s settings. It calms the person: the agent does not touch their own tabs."))
        switch step {
        case .done:
            return []
        case .start, .waiting(isSlow: false):
            return [.picture(.tickBox), .advice(ticking), promise]
        case .turnedOff:
            return [.picture(.tickBox), .quiet(LocalizedStringResource("Safari turned the extension off after an update", comment: "Why the first step has to be done again.")), .advice(ticking)]
        case .waiting(isSlow: true):
            return [.picture(.tickBox), .advice(ticking), .quiet(LocalizedStringResource("Can’t tick it? Close screen sharing and try again", comment: "Safari refuses to turn an extension on while another app watches or controls the screen."))]
        case .sites:
            return [.picture(.websites),
                    .advice(LocalizedStringResource("One more click there: **Always Allow on Every Website**.", comment: "What is left to do in Safari’s settings. The words between ** are bold. They are the button there, in Safari’s own words.")),
                    .sentence(Sentence(phrases: [.init(words: .ours(LocalizedStringResource("When it’s done, \(Sentence.part(0))", comment: "The person comes back from Safari’s settings. The variable is “go on”, to press.")), voice: .plain)],
                                       parts: [.press(.init(act: .sitesAllowed, words: LocalizedStringResource("go on", comment: "Words to press: the next step. They end the sentence “When it’s done, go on”."), isMain: true))])),
                    promise]
        case .notFound:
            return [.advice(LocalizedStringResource("Safari hasn’t noticed the extension yet. Quit Safari, open it, and try again.", comment: "Safari’s list of extensions does not have ours yet."))]
        }
    }

    private static func part(for step: Steps.Claude, _ facts: Facts) -> Sentence.Part {
        let words = LocalizedStringResource("connect Claude", comment: "The second step of the setup, to press. It goes on with the sentence “Turn it on in Safari, connect Claude, and try it.”")
        switch step {
        case .later: return .words(words, .waiting)
        case .start, .late, .failed: return .press(.init(act: .connect, words: words, isMain: true))
        case .fetching: return .press(.init(act: .connect, words: words, isMain: true, isBusy: true))
        // The thing to press is in Claude's window. Pressing here asks for that window again.
        case .waiting: return .press(.init(act: .connect, words: words))
        case .notInstalled: return .press(.init(act: .getClaude, words: LocalizedStringResource("get Claude", comment: "The second step of the setup when the Claude app is not on this Mac, to press: opens the page where it can be downloaded. It goes on with the sentence “On in Safari, get Claude, and try it.”"), isMain: true))
        case .done: return .done(LocalizedStringResource("\(connected(facts)) is connected", comment: "The second step of the setup is done. It goes on with the sentence “On in Safari, Claude is connected, and try it.” The variable is the name of an AI agent."))
        }
    }

    /// Whose name stands in the second step. Without the Claude app it is another agent.
    private static func connected(_ facts: Facts) -> LocalizedStringResource {
        guard !facts.hasClaude, case .running(let status) = facts.service else { return name("Claude") }
        return name(status.agent, opens: false)
    }

    private static func advice(for step: Steps.Claude) -> [Page.Block] {
        let otherApp = Page.Block.help(.otherApps, LocalizedStringResource("Using another app?", comment: "Quiet words to press: opens a help page about AI apps other than Claude."))
        switch step {
        case .later, .done:
            return []
        case .start, .fetching, .waiting:
            return [.picture(.install), .advice(LocalizedStringResource("In Claude’s window, click **Install**.", comment: "What to do to connect Claude. The words between ** are bold. “Install” is the button in Claude’s own window, which is in English.")), otherApp]
        case .late(again: false):
            return [.picture(.install), .advice(LocalizedStringResource("Claude hasn’t connected yet. Try once more, and click **Install** in its window.", comment: "A minute passed since the person was asked to press Install. The words between ** are bold. “Install” is the button in Claude’s own window, which is in English.")), otherApp]
        case .late(again: true):
            return [.advice(LocalizedStringResource("Claude still hasn’t connected. Quit Claude, open it, and try again.", comment: "The second try did not work either.")), otherApp]
        case .failed:
            return [.advice(LocalizedStringResource("The file for Claude didn’t arrive. Check the internet connection and try again.", comment: "The small file that connects Claude could not be downloaded."))]
        case .notInstalled:
            return [.advice(LocalizedStringResource("Claude isn’t on this Mac yet.", comment: "The second step cannot start.")), otherApp]
        }
    }

    private static func part(for step: Steps.Try) -> Sentence.Part {
        let words = LocalizedStringResource("try it", comment: "The third step of the setup, to press. It ends the sentence “Turn it on in Safari, connect Claude, and try it.” In Hebrew the “and” belongs to it.")
        switch step {
        case .later: return .words(words, .waiting)
        case .start(hasClaude: true): return .press(.init(act: .tryIt, words: words, isMain: true))
        case .start(hasClaude: false): return .words(words, .strong)
        // Claude's window has the question. Pressing here opens it again.
        case .asked: return .press(.init(act: .tryIt, words: words))
        case .done: return .done(LocalizedStringResource("it works", comment: "The third step of the setup is done. It ends the sentence “On in Safari, Claude is connected, and it works.” In Hebrew the “and” belongs to it."))
        }
    }

    private static func advice(for step: Steps.Try, _ facts: Facts) -> [Page.Block] {
        let notNow = Page.Block.help(.finish, LocalizedStringResource("Not now", comment: "Quiet words to press: leaves the setup without trying."))
        switch step {
        case .later:
            return []
        case .start(hasClaude: false):
            return [.picture(.together(connected(facts))), .advice(LocalizedStringResource("Ask \(connected(facts)) for something in Safari.", comment: "The third step of the setup, when the person works with another app than Claude. The variable is the name of an AI agent.")), notNow]
        case .start(hasClaude: true), .asked:
            return [.picture(.together(connected(facts))), .advice(LocalizedStringResource("Claude opens with a first question in it. Press Return there to send it.", comment: "What happens after “try it”, and what to do then.")), notNow]
        case .done:
            return [.advice(LocalizedStringResource("The Safari MCP button in Safari’s toolbar shows what \(connected(facts)) is doing, and stops it.", comment: "Below “On in Safari, Claude is connected, and it works.” The variable is the name of an AI agent."))]
        }
    }

    // MARK: - When no step can work

    private static func page(for blocker: Blocker) -> Page {
        var page = Page(moment: .blocked, hasIcon: true)
        switch blocker {
        case .safariIsTooOld:
            page.sentence = Sentence(phrases: [.init(words: .ours(LocalizedStringResource("This Safari is too old", comment: "The extension needs Safari 18.4 or later.")), voice: .strong),
                                               .init(words: .ours(LocalizedStringResource("\(Sentence.part(0)) in System Settings, then come back here.", comment: "Below “This Safari is too old”. The variable is “Update it”, to press.")), voice: .plain)],
                                     parts: [.press(.init(act: .updateSafari, words: LocalizedStringResource("Update it", comment: "Words to press: opens Software Update in System Settings. They open the sentence “Update it in System Settings, then come back here.”"), isMain: true))])
        case .notInApplications:
            page.sentence = Sentence(phrases: [.init(words: .ours(LocalizedStringResource("Move Safari MCP to the Applications folder", comment: "The app was opened from where it was downloaded.")), voice: .strong),
                                               .init(words: .ours(LocalizedStringResource("Safari keeps an extension only while its app stays in one place. Open the app again from there.", comment: "Below “Move Safari MCP to the Applications folder”.")), voice: .plain)])
        }
        return page
    }

    // MARK: - What is going on

    private static let listed = 3

    private static func now(_ facts: Facts) -> Page {
        var page: Page
        switch facts.service {
        case .running(let status): page = describe(status, facts)
        case .older:
            page = say(.resting, "Claude", LocalizedStringResource("\(Sentence.agent) is connected to Safari", comment: "The state in one sentence. The variable is the name of an AI agent."),
                       .ours(LocalizedStringResource("To stop it or let it go on, use the Safari MCP button in Safari’s toolbar.", comment: "Shown when an older version of the background program runs, which this window cannot stop.")))
        case .none, .unknown: page = withoutClaude(facts)
        }
        if facts.hasFailed { page.blocks.insert(.failed, at: 0) }
        page.calls = callLine(facts)
        return page
    }

    /// The beginning of every sentence about an agent: what it does, and what explains it.
    private static func say(_ moment: Page.Moment, _ agent: String?, _ sentence: LocalizedStringResource, _ detail: Words? = nil) -> Page {
        var phrases = [Sentence.Phrase(words: .ours(sentence), voice: .strong)]
        if let detail { phrases.append(.init(words: detail, voice: .plain)) }
        return Page(moment: moment, sentence: Sentence(phrases: phrases, name: name(agent), isAtWork: moment == .working || moment == .waiting))
    }

    /// Nothing answers. Claude starts Safari MCP together with itself, so the reason is nearly always Claude.
    private static func withoutClaude(_ facts: Facts) -> Page {
        guard let opened = facts.claudeOpenedAt else {
            var page = say(.closed, "Claude", LocalizedStringResource("\(Sentence.agent) isn’t open", comment: "The state in one sentence. The variable is the name of an AI agent, which is also an app."))
            if facts.hasClaude {
                page.offer(LocalizedStringResource("\(Sentence.part(0)) and it connects by itself.", comment: "After “Claude isn’t open”. The variable is “Open it”, to press."),
                           .init(act: .openClaude, words: LocalizedStringResource("Open it", comment: "Words to press: opens the Claude app. They open the sentence “Open it and it connects by itself.”"), isMain: true))
            } else {
                page.sentence?.phrases.append(.init(words: .ours(LocalizedStringResource("Open it and it connects by itself.", comment: "After “The agent isn’t open”.")), voice: .plain))
            }
            return page
        }
        if facts.now.timeIntervalSince(opened) < 20 {
            return say(.closed, "Claude", LocalizedStringResource("\(Sentence.agent) is opening", comment: "The state in one sentence. The variable is the name of an AI agent, which is also an app."),
                       .ours(LocalizedStringResource("It connects by itself in a moment.", comment: "After “Claude is opening”.")))
        }
        var page = say(.closed, "Claude", LocalizedStringResource("\(Sentence.agent) isn’t connected to Safari", comment: "The state in one sentence. The variable is the name of an AI agent."))
        page.offer(nil, .init(act: .connect, words: LocalizedStringResource("Connect it", comment: "Words to press, after “Claude isn’t connected to Safari”: begins to connect it."), isMain: true))
        return page
    }

    private static func describe(_ status: ControlStatus, _ facts: Facts) -> Page {
        let agent = status.agent ?? onlyName(status.jobs)
        switch status.state {
        case .waiting: return waiting(status, agent, facts)
        case .trouble: return trouble(status, agent, facts)
        case .paused: return stopped(status, agent)
        case .working: return working(status, agent, facts)
        case .left:
            var page = say(.left, agent, LocalizedStringResource("\(status.leftTabs) pages were left open, and nobody is using them", comment: "The state in one sentence: agents ended without closing their pages."))
            if status.sessions > 0 {
                page.offer(LocalizedStringResource("You can \(Sentence.part(0)) or \(Sentence.part(1))", comment: "The variables are two things to press: “stop it” and “go there”."),
                           closing(status.leftTabs), stopAll)
            } else {
                page.offer(LocalizedStringResource("You can \(Sentence.part(0))", comment: "The variable is something to press, such as “stop it” or “close them”."), closing(status.leftTabs))
            }
            page.blocks += last(status, facts)
            return page
        case .resting:
            let done = last(status, facts), isNew = done.isEmpty && status.sessions > 0 && status.openTabs == 0
            var page = say(.resting, agent, LocalizedStringResource("\(Sentence.agent) isn’t using Safari now", comment: "The state in one sentence. The variable is the name of an AI agent."),
                           isNew ? .ours(LocalizedStringResource("It’s ready. Just ask it for something.", comment: "After “Claude isn’t using Safari now”, before anything was ever done.")) : nil)
            // An agent that thinks between two steps looks like one that is done.
            if status.sessions > 0, !isNew {
                page.offer(LocalizedStringResource("To be sure, \(Sentence.part(0))", comment: "No agent uses Safari right now, but one could start at any moment. The variable is “stop everything”, to press."), stopAll)
            }
            page.blocks += done
            return page
        }
    }

    private static func waiting(_ status: ControlStatus, _ agent: String?, _ facts: Facts) -> Page {
        guard let ask = status.asks.first else { return working(status, agent, facts) }
        var page = say(.waiting, agent, site(ask.host).map {
            LocalizedStringResource("\(Sentence.agent) needs you on \(Sentence.apart($0))", comment: "The state in one sentence: an AI agent waits for something only the person can do. The first variable is its name, the second is the name of a website.")
        } ?? LocalizedStringResource("\(Sentence.agent) needs you", comment: "The state in one sentence: an AI agent waits for something only the person can do. The variable is its name."), .theirs(cut(ask.what, 140)))
        let there = Sentence.Press(act: .show(id: ask.id), words: LocalizedStringResource("Take me there", comment: "Words to press: brings the page an agent asks about to the front. They open a sentence."), isMain: true)
        if facts.visited.contains(ask.id) {
            page.offer(LocalizedStringResource("\(Sentence.part(0)) or, if it’s done, \(Sentence.part(1))", comment: "The person has been to the page the agent asks about. The variables are “Take me there” and “let Claude go on”, both to press."),
                       there, .init(act: .answered(id: ask.id), words: goOn(agent)))
        } else {
            page.offer(LocalizedStringResource("\(Sentence.part(0)) or \(Sentence.part(1))", comment: "Two things to press, for example “Take me there” or “stop everything”."),
                       there, stopAll)
        }
        let others = status.asks.count - 1
        if others > 0 {
            page.blocks.append(.quiet(LocalizedStringResource("\(others) more things are waiting for you", comment: "How many other questions wait for the person.")))
        } else if active(status.jobs, facts).contains(where: { site($0.host) != site(ask.host) }) {
            page.blocks.append(.quiet(LocalizedStringResource("The others keep going", comment: "The other agents go on working while one of them waits for the person.")))
        }
        return page
    }

    private static func trouble(_ status: ControlStatus, _ agent: String?, _ facts: Facts) -> Page {
        let isTrying = facts.fixedAt.map { facts.now.timeIntervalSince($0) < 12 } ?? false, hasTried = facts.fixedAt != nil && !isTrying
        let why: LocalizedStringResource
        switch status.trouble {
        case _ where hasTried: why = LocalizedStringResource("Still no answer. Quit Safari and open it again.", comment: "Connecting again did not help.")
        case .asleep: why = LocalizedStringResource("The connection fell asleep.", comment: "Why the agent cannot reach Safari.")
        case .notPaired: why = LocalizedStringResource("They aren’t connected any more.", comment: "Why the agent cannot reach Safari. “They” are Safari and the agent.")
        case .safariClosed: why = LocalizedStringResource("Safari is closed. It opens by itself when it’s needed.", comment: "Why the agent cannot reach Safari.")
        case .noExtension, .other, nil: why = LocalizedStringResource("There’s no answer.", comment: "Why the agent cannot reach Safari: it does not answer.")
        }
        var page = say(.trouble, agent, LocalizedStringResource("\(Sentence.agent) can’t reach Safari", comment: "The state in one sentence. The variable is the name of an AI agent."), .ours(why))
        let press: Sentence.Press
        if status.trouble == .safariClosed, !hasTried {
            press = .init(act: .openSafari, words: LocalizedStringResource("Open Safari", comment: "Words to press: opens Safari."), isMain: true)
        } else {
            press = .init(act: .fix, words: isTrying
                ? LocalizedStringResource("Connecting…", comment: "Safari and the agent are being connected again. The words stand where “Connect them again” was pressed.")
                : hasTried ? LocalizedStringResource("Try again", comment: "Words to press: does the same once more.")
                : LocalizedStringResource("Connect them again", comment: "Words to press: connects the agent and Safari again."), isMain: true, isBusy: isTrying)
        }
        page.offer(nil, press)
        return page
    }

    private static func stopped(_ status: ControlStatus, _ agent: String?) -> Page {
        let sentence: LocalizedStringResource
        if status.paused?.by == .focus {
            sentence = LocalizedStringResource("Focus stopped it. Safari is yours", comment: "The state in one sentence: a macOS Focus stopped the agents.")
        } else if let until = status.paused?.until {
            sentence = LocalizedStringResource("You stopped it until \(until, format: .dateTime.hour().minute()). Safari is yours", comment: "The state in one sentence: the person stopped the agents for a while. The variable is a time of day.")
        } else {
            sentence = LocalizedStringResource("You stopped it. Safari is yours", comment: "The state in one sentence: the person stopped the agents.")
        }
        var page = say(.stopped, agent, sentence)
        page.offer(LocalizedStringResource("Whenever you like, \(Sentence.part(0))", comment: "The person stopped the agents and can let them go on. The variable is “let Claude go on”, to press."), .init(act: .goOn, words: goOn(agent), isMain: true))
        if status.held > 0 {
            page.blocks.append(.quiet(LocalizedStringResource("\(status.held) jobs are waiting", comment: "How many agents were stopped in the middle of something.")))
        } else if status.openTabs > 0 {
            page.blocks.append(.quiet(LocalizedStringResource("The pages stayed as they were", comment: "Nothing was closed when the agents were stopped.")))
        }
        return page
    }

    private static func working(_ status: ControlStatus, _ agent: String?, _ facts: Facts) -> Page {
        let jobs = active(status.jobs, facts), stop = Sentence.Press(act: .stop, words: LocalizedStringResource("stop it", comment: "Words to press: stops the agents in Safari until the person lets them go on."))
        let youCan = LocalizedStringResource("You can \(Sentence.part(0))", comment: "The variable is something to press, such as “stop it” or “close them”.")
        var page: Page
        if jobs.count == 1, let job = jobs.first {
            page = say(.working, agent, doing(job), job.task.map { .theirs(cut($0, 80)) })
            page.offer(LocalizedStringResource("You can \(Sentence.part(0)) or \(Sentence.part(1))", comment: "The variables are two things to press: “stop it” and “go there”."),
                       stop, .init(act: .show(id: job.id), words: LocalizedStringResource("go there", comment: "Words to press: brings the page an agent works in to the front.")))
        } else if jobs.isEmpty {
            page = say(.working, agent, LocalizedStringResource("\(Sentence.agent) is working in Safari", comment: "The state in one sentence. The variable is the name of an AI agent."))
            page.offer(youCan, stop)
        } else {
            page = say(.working, agent, LocalizedStringResource("\(Sentence.agent) is working in \(jobs.count) pages", comment: "The state in one sentence. The first variable is the name of an AI agent, the second is how many pages it works in."))
            page.offer(youCan, stop)
            let names = Set(jobs.map(\.agent)).count
            page.blocks.append(.rows(jobs.prefix(listed).map { row($0, names: names) }))
            if jobs.count > listed {
                page.blocks.append(.quiet(LocalizedStringResource("and \(jobs.count - listed) more pages", comment: "Below a list of three pages: how many more there are.")))
            }
        }
        if status.leftTabs > 0 {
            page.blocks.append(.sentence(Sentence(phrases: [.init(words: .ours(LocalizedStringResource("\(status.leftTabs) pages were left open", comment: "Below what an agent does right now: other agents ended without closing their pages.")), voice: .quiet),
                                                            .init(words: .ours(youCan), voice: .quiet)],
                                                  parts: [.press(closing(status.leftTabs))])))
        }
        return page
    }

    // MARK: Parts of it

    /// An agent keeps its pages for a while after the last thing it did there. "Working" means the last minute.
    private static func active(_ jobs: [ControlStatus.Job], _ facts: Facts) -> [ControlStatus.Job] {
        jobs.filter { job in job.at.map { facts.now.timeIntervalSince($0) <= 60 } ?? true }
    }

    /// What the only agent at work does. When it said what its job is, that comes after, and here is just where.
    private static func doing(_ job: ControlStatus.Job) -> LocalizedStringResource {
        guard let place = site(job.host).map(Sentence.apart) else {
            return LocalizedStringResource("\(Sentence.agent) is working in \(1) pages", comment: "The state in one sentence. The first variable is the name of an AI agent, the second is how many pages it works in.")
        }
        switch job.task == nil ? job.doing : .running {
        case .opening: return LocalizedStringResource("\(Sentence.agent) is opening \(place)", comment: "What an AI agent does right now. The first variable is its name, the second is the name of a website.")
        case .reading: return LocalizedStringResource("\(Sentence.agent) is reading \(place)", comment: "What an AI agent does right now. The first variable is its name, the second is the name of a website.")
        case .looking: return LocalizedStringResource("\(Sentence.agent) is looking at \(place)", comment: "What an AI agent does right now. The first variable is its name, the second is the name of a website.")
        case .clicking: return LocalizedStringResource("\(Sentence.agent) is clicking on \(place)", comment: "What an AI agent does right now. The first variable is its name, the second is the name of a website.")
        case .filling: return LocalizedStringResource("\(Sentence.agent) is filling in a form on \(place)", comment: "What an AI agent does right now. The first variable is its name, the second is the name of a website.")
        case .waiting: return LocalizedStringResource("\(Sentence.agent) is waiting for \(place) to load", comment: "What an AI agent does right now. The first variable is its name, the second is the name of a website.")
        case .running, nil: return LocalizedStringResource("\(Sentence.agent) is working on \(place)", comment: "What an AI agent does right now. The first variable is its name, the second is the name of a website.")
        }
    }

    private static func row(_ job: ControlStatus.Job, names: Int) -> Row {
        let agent = names > 1 ? name(job.agent) : nil
        if let task = job.task { return Row(id: job.id, words: .theirs(cut(task, 80)), place: site(job.host), agent: agent) }
        guard let place = site(job.host).map(Sentence.apart) else {
            return Row(id: job.id, words: .ours(LocalizedStringResource("Working in a page", comment: "What an agent does right now, when nothing more is known.")), agent: agent)
        }
        let doing: LocalizedStringResource
        switch job.doing {
        case .opening: doing = LocalizedStringResource("Opening \(place)", comment: "What an agent does right now. The variable is the name of a website.")
        case .reading: doing = LocalizedStringResource("Reading \(place)", comment: "What an agent does right now. The variable is the name of a website.")
        case .looking: doing = LocalizedStringResource("Looking at \(place)", comment: "What an agent does right now. The variable is the name of a website.")
        case .clicking: doing = LocalizedStringResource("Clicking on \(place)", comment: "What an agent does right now. The variable is the name of a website.")
        case .filling: doing = LocalizedStringResource("Filling in a form on \(place)", comment: "What an agent does right now. The variable is the name of a website.")
        case .waiting: doing = LocalizedStringResource("Waiting for \(place) to load", comment: "What an agent does right now. The variable is the name of a website.")
        case .running, nil: doing = LocalizedStringResource("Working on \(place)", comment: "What an agent does right now. The variable is the name of a website.")
        }
        return Row(id: job.id, words: .ours(doing), agent: agent)
    }

    private static var stopAll: Sentence.Press {
        .init(act: .stop, words: LocalizedStringResource("stop everything", comment: "Words to press: stops all agents in Safari, not only the one that waits for the person."))
    }

    /// Closing is never the main thing to press: a page an agent left can hold something the person still wants to see.
    private static func closing(_ pages: Int) -> Sentence.Press {
        .init(act: .close, words: pages == 1
            ? LocalizedStringResource("close it", comment: "Words to press: closes the one page that was left open.")
            : LocalizedStringResource("close them", comment: "Words to press: closes the pages that were left open."))
    }

    private static func goOn(_ agent: String?) -> LocalizedStringResource {
        LocalizedStringResource("let \(name(agent, opens: false)) go on", comment: "Words to press: lets the agents work in Safari again, or says that the thing they waited for is done. The variable is the name of an AI agent. In Hebrew a hyphen stands before it, and it disappears by itself before a Hebrew name.")
    }

    /// The last thing that was done, for somebody who comes back to look.
    private static func last(_ status: ControlStatus, _ facts: Facts) -> [Page.Block] {
        guard let done = status.done.first, let what = done.task.map({ cut($0, 80) }) ?? site(done.host) else { return [] }
        let minutes = max(0, Int(facts.now.timeIntervalSince(done.at) / 60))
        return [.quiet(LocalizedStringResource("Last: \(Sentence.apart(what)), \(minutes, format: .ago)", comment: "The last thing an agent did. The first variable is what it was, the second is when, for example “20 minutes ago”."))]
    }

    private static func callLine(_ facts: Facts) -> CallLine? {
        guard let state = calls(facts), case .running(let status) = facts.service else { return nil }
        let agent = status.agent ?? onlyName(status.jobs)
        return CallLine(state: state, words: LocalizedStringResource("Call me when \(name(agent, opens: false)) needs me", comment: "A switch: macOS shows a notification when the agent waits for the person. The variable is the name of an AI agent. In Hebrew a hyphen stands before it, and it disappears by itself before a Hebrew name."))
    }

    // MARK: Names

    /// People see "Claude" or "the agent". Another agent keeps its own name.
    static func name(_ agent: String?, opens: Bool = true) -> LocalizedStringResource {
        guard let agent else {
            return opens
                ? LocalizedStringResource("The agent", comment: "Stands for the name of an AI agent when it is not known, at the beginning of a sentence.")
                : LocalizedStringResource("the agent", comment: "Stands for the name of an AI agent when it is not known, inside a sentence.")
        }
        return agent.lowercased() == "claude" ? LocalizedStringResource("Claude", comment: "The name of the AI agent.") : LocalizedStringResource("\(cut(agent, 20))", comment: "Do not translate.")
    }

    /// Several agents are connected, and only one of them holds pages.
    private static func onlyName(_ jobs: [ControlStatus.Job]) -> String? {
        let names = Set(jobs.map(\.agent))
        return names.count == 1 ? names.first ?? nil : nil
    }

    /// The name of a website as people know it. Its end says whose site it is, so a long one loses its
    /// beginning, at a dot when one is near.
    static func site(_ host: String?) -> String? {
        guard var name = host?.lowercased() else { return nil }
        if name.hasPrefix("www.") { name.removeFirst(4) }
        if name.hasSuffix(".") { name.removeLast() }
        guard !name.isEmpty, !name.contains(where: { $0.isWhitespace || "/@?#".contains($0) }) else { return nil }
        guard name.count > 34 else { return name }
        var end = name.suffix(34)
        if let dot = end.prefix(13).firstIndex(of: ".") { end = end[end.index(after: dot)...] }
        return "…\u{2060}" + end.suffix(33)
    }

    private static func cut(_ text: String, _ length: Int) -> String {
        guard text.count > length else { return text }
        return text.prefix(length - 1).trimmingCharacters(in: .whitespaces) + "…"
    }
}

private extension Guide.Page {
    /// What the person can do about it, at the end of the sentence.
    mutating func offer(_ words: LocalizedStringResource?, _ presses: Sentence.Press...) {
        sentence?.phrases.append(.init(words: .ours(words ?? LocalizedStringResource("\(Sentence.part(0))", comment: "Do not translate.")), voice: .plain))
        sentence?.parts = presses.map(Sentence.Part.press)
    }
}

// MARK: - How long ago

/// "just now", "20 minutes ago", "yesterday".
struct Ago: FormatStyle {
    var locale = Locale.current

    func locale(_ locale: Locale) -> Ago { Ago(locale: locale) }

    func format(_ minutes: Int) -> String {
        guard minutes > 0 else { return LocalizedStringResource("just now", comment: "When something was done: less than a minute ago.").text(in: locale) }
        let formatter = RelativeDateTimeFormatter()
        formatter.locale = locale
        formatter.dateTimeStyle = .named
        let time = minutes < 60 ? DateComponents(minute: -minutes) : minutes < 24 * 60 ? DateComponents(hour: -(minutes / 60)) : DateComponents(day: -(minutes / (24 * 60)))
        // It stays in one piece at the end of a line.
        return formatter.localizedString(from: time).replacingOccurrences(of: " ", with: "\u{A0}")
    }
}

extension FormatStyle where Self == Ago {
    static var ago: Ago { Ago() }
}
