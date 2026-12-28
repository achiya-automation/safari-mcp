import Foundation

/// The window in every state, each one from the same plain facts the app collects. draw.swift draws them, and
/// pages.swift says what is written in them.
struct Sample {
    let name: String
    let facts: Guide.Facts
    var scale: CGFloat = 1

    /// Three in the afternoon of a fixed day, so that two runs draw the same picture.
    static let now = Calendar.current.date(from: DateComponents(year: 2026, month: 12, day: 21, hour: 15, minute: 4))!

    /// Somebody who has been through the steps, and what Safari MCP says now.
    static func afterwards(_ status: ControlStatus) -> Guide.Facts {
        var facts = Guide.Facts()
        facts.now = now
        facts.extensionSwitch = .on
        facts.allowsSites = true
        facts.isFinished = true
        facts.permission = .given
        facts.service = .running(status)
        return facts
    }

    static func all(hebrew: Bool) -> [Sample] {
        func ago(_ seconds: TimeInterval) -> Double { now.timeIntervalSince1970 * 1000 - seconds * 1000 }
        func status(_ json: String) -> ControlStatus {
            var status = try! JSONDecoder().decode(ControlStatus.self, from: Data(json.utf8))
            status.notify = .needs
            return status
        }

        var start = Guide.Facts()
        start.now = now
        start.extensionSwitch = .off
        start.service = .none
        start.permission = .notAsked

        var asked = start
        asked.askedSafariAt = now.addingTimeInterval(-5)
        var slow = start
        slow.askedSafariAt = now.addingTimeInterval(-60)
        var sites = asked
        sites.extensionSwitch = .on
        var turnedOff = start
        turnedOff.wasOn = true
        var notFound = start
        notFound.extensionSwitch = .notFound

        var claude = sites
        claude.allowsSites = true
        var fetching = claude
        fetching.link = .fetching
        var install = claude
        install.link = .asked(at: now.addingTimeInterval(-5), times: 1)
        var late = claude
        late.link = .asked(at: now.addingTimeInterval(-70), times: 1)
        var lateAgain = claude
        lateAgain.link = .asked(at: now.addingTimeInterval(-70), times: 2)
        var failed = claude
        failed.link = .failed
        var noClaude = claude
        noClaude.hasClaude = false

        let rest = #"{"state":"resting","agent":"Claude","sessions":1}"#
        var allSet = claude
        allSet.service = .running(status(rest))
        var tried = allSet
        tried.triedAt = now
        var otherApp = allSet
        otherApp.hasClaude = false
        otherApp.service = .running(status(#"{"state":"resting","agent":"Codex","sessions":1}"#))
        let first = #"[{"id":"1","agent":"Claude","host":"www.wikipedia.org","doing":"reading","at":\#(ago(2))}]"#
        var works = tried
        works.isFinished = true
        works.hasJustFinished = true
        works.service = .running(status(#"{"state":"working","agent":"Claude","jobs":\#(first)}"#))
        var worksWithCalls = works
        worksWithCalls.permission = .given

        var tooOld = start
        tooOld.safariIsTooOld = true
        var onTheWay = start
        onTheWay.isOnTheWay = true

        func live(_ json: String, _ change: (inout Guide.Facts) -> Void = { _ in }) -> Guide.Facts {
            var facts = afterwards(status(json))
            change(&facts)
            return facts
        }
        func quiet(_ change: (inout Guide.Facts) -> Void) -> Guide.Facts { live(rest) { $0.service = .none; change(&$0) } }

        let done = hebrew
            ? #"[{"task":"השוואת מחירי טיסות לרומא","host":"www.google.com","at":\#(ago(1200))}]"#
            : #"[{"task":"Compare flights to Rome","host":"www.google.com","at":\#(ago(1200))}]"#
        let one = hebrew ? "השוואת מחירי טיסות לרומא" : "Compare flights to Rome"
        let ask = hebrew ? "צריך להתחבר לחשבון כדי להוריד את החשבונית" : "Sign in so that I can download the invoice"
        let longAsk = hebrew
            ? "נשלח קוד אימות בן שש ספרות לטלפון שמסתיים ב־42, וצריך להקליד אותו בדף הכניסה לפני שהוא יפוג, בערך בעוד עשר דקות"
            : "They sent a code of six digits to the phone that ends in 42. Please type it into the sign-in page before it expires, in about ten minutes"
        let task = #"[{"id":"1","agent":"Claude","host":"www.google.com","task":"\#(one)","at":\#(ago(2))}]"#
        let jobs = #"[{"id":"1","agent":"Claude","host":"www.google.com","task":"\#(one)","at":\#(ago(2))},{"id":"2","agent":"Claude","host":"en.wikipedia.org","doing":"reading","at":\#(ago(5))},{"id":"3","agent":"Codex","host":"news.ycombinator.com","doing":"clicking","at":\#(ago(9))},{"id":"4","agent":"Codex","host":"example.com","at":\#(ago(9))},{"id":"5","agent":"Codex","host":"example.org","at":\#(ago(9))}]"#
        let three = #"[{"id":"1","agent":"Claude","host":"www.google.com","doing":"filling","at":\#(ago(2))},{"id":"2","agent":"Claude","host":"en.wikipedia.org","doing":"reading","at":\#(ago(5))},{"id":"3","agent":"Claude","host":"accounts.a-long-name-for-a-company.example.com","doing":"waiting","at":\#(ago(9))}]"#
        func reading(_ agent: String?, _ host: String = "en.wikipedia.org", _ doing: String = "reading") -> String {
            let name = agent.map { #""agent":"\#($0)","# } ?? ""
            return #"{"state":"working",\#(name)"jobs":[{"id":"1",\#(name)"host":"\#(host)","doing":"\#(doing)","at":\#(ago(2))}]}"#
        }
        func trouble(_ code: String) -> String { #"{"state":"trouble","agent":"Claude","trouble":{"code":"\#(code)"}}"# }

        return [
            Sample(name: "a1-start", facts: start),
            Sample(name: "a2-settings-open", facts: asked),
            Sample(name: "a3-settings-slow", facts: slow),
            Sample(name: "a4-websites", facts: sites),
            Sample(name: "a5-turned-off", facts: turnedOff),
            Sample(name: "a6-not-found", facts: notFound),
            Sample(name: "b1-connect", facts: claude),
            Sample(name: "b2-fetching", facts: fetching),
            Sample(name: "b3-install", facts: install),
            Sample(name: "b4-late", facts: late),
            Sample(name: "b5-late-again", facts: lateAgain),
            Sample(name: "b6-no-file", facts: failed),
            Sample(name: "b7-no-claude", facts: noClaude),
            Sample(name: "c1-all-set", facts: allSet),
            Sample(name: "c2-asked", facts: tried),
            Sample(name: "c3-other-app", facts: otherApp),
            Sample(name: "c4-it-works", facts: works),
            Sample(name: "c5-it-works-with-calls", facts: worksWithCalls),
            Sample(name: "d1-old-safari", facts: tooOld),
            Sample(name: "d2-not-in-applications", facts: onTheWay),
            Sample(name: "e1-new", facts: live(rest)),
            Sample(name: "e2-resting", facts: live(#"{"state":"resting","agent":"Claude","sessions":1,"done":\#(done)}"#)),
            Sample(name: "e3-one-page", facts: live(reading("Claude"))),
            Sample(name: "e4-one-task", facts: live(#"{"state":"working","agent":"Claude","jobs":\#(task)}"#)),
            Sample(name: "e5-three-pages", facts: live(#"{"state":"working","agent":"Claude","jobs":\#(three)}"#)),
            Sample(name: "e6-many-pages", facts: live(#"{"state":"working","jobs":\#(jobs),"left":{"tabs":2,"hosts":["example.com"]}}"#)),
            Sample(name: "e7-one-page-and-left", facts: live(#"{"state":"working","agent":"Claude","jobs":\#(first),"left":{"tabs":1,"hosts":["example.com"]}}"#)),
            Sample(name: "e8-long-names", facts: live(reading("Research Assistant Pro", "accounts.a-long-name-for-a-company.example.com", "filling"))),
            Sample(name: "e9-unknown-agent", facts: live(reading(nil, "github.com", "opening"))),
            Sample(name: "e10-between-two-steps", facts: live(#"{"state":"resting","agent":"Claude","sessions":1,"tabs":{"open":1,"idle":0}}"#)),
            Sample(name: "f1-needs-you", facts: live(#"{"state":"waiting","agent":"Claude","asks":[{"id":"7","what":"\#(ask)","host":"billing.example.com"}],"jobs":\#(first)}"#)),
            Sample(name: "f2-been-there", facts: live(#"{"state":"waiting","agent":"Claude","asks":[{"id":"7","what":"\#(ask)","host":"billing.example.com"},{"id":"8","what":"x"},{"id":"9","what":"y"}]}"#) { $0.visited = ["7"] }),
            Sample(name: "f3-long-question", facts: live(#"{"state":"waiting","agent":"Claude","asks":[{"id":"7","what":"\#(longAsk)","host":"accounts.google.com"}]}"#)),
            Sample(name: "g1-stopped", facts: live(#"{"state":"paused","agent":"Claude","paused":{"by":"user"},"tabs":{"open":3,"idle":0}}"#)),
            Sample(name: "g2-stopped-until", facts: live(#"{"state":"paused","agent":"Claude","paused":{"by":"user","until":\#(ago(-3600))},"held":2,"tabs":{"open":3,"idle":0}}"#)),
            Sample(name: "g3-stopped-by-focus", facts: live(#"{"state":"paused","agent":"Claude","paused":{"by":"focus"},"tabs":{"open":3,"idle":0}}"#)),
            Sample(name: "h1-no-answer", facts: live(trouble("no_extension"))),
            Sample(name: "h2-asleep", facts: live(trouble("asleep"))),
            Sample(name: "h3-not-connected", facts: live(trouble("not_paired"))),
            Sample(name: "h4-safari-closed", facts: live(trouble("safari_closed"))),
            Sample(name: "h5-fixing", facts: live(trouble("asleep")) { $0.fixedAt = now.addingTimeInterval(-3) }),
            Sample(name: "h6-still-no-answer", facts: live(trouble("asleep")) { $0.fixedAt = now.addingTimeInterval(-30); $0.hasFailed = true }),
            Sample(name: "i1-one-left", facts: live(#"{"state":"left","agent":"Claude","left":{"tabs":1,"hosts":["example.com"]}}"#)),
            Sample(name: "i2-four-left", facts: live(#"{"state":"left","agent":"Claude","left":{"tabs":4,"hosts":["example.com"]},"done":\#(done)}"#)),
            Sample(name: "i3-four-left-and-connected", facts: live(#"{"state":"left","agent":"Claude","sessions":2,"left":{"tabs":4,"hosts":["example.com"]}}"#)),
            Sample(name: "k1-older", facts: live(rest) { $0.service = .older }),
            Sample(name: "k2-claude-closed", facts: quiet { _ in }),
            Sample(name: "k3-claude-opening", facts: quiet { $0.claudeOpenedAt = now.addingTimeInterval(-4) }),
            Sample(name: "k4-claude-not-connected", facts: quiet { $0.claudeOpenedAt = now.addingTimeInterval(-90) }),
            Sample(name: "k5-calls-off", facts: live(rest) { $0.permission = .notAsked }),
            Sample(name: "k6-calls-refused", facts: live(rest) { $0.permission = .refused }),
            Sample(name: "l1-start-big-text", facts: start, scale: 1.5),
            Sample(name: "l2-many-pages-big-text", facts: live(#"{"state":"working","jobs":\#(jobs)}"#), scale: 1.5),
        ]
    }
}
