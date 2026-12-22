import AppKit
import SwiftUI

/// Draws the window in every state into PNG files, without building the app: scripts/draw-app.sh.
///
/// Usage: draw <folder> <icon.png>
@main
struct Draw {
    @MainActor
    static func main() throws {
        NSApplication.shared.setActivationPolicy(.prohibited)
        let folder = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        guard let picture = NSImage(contentsOfFile: CommandLine.arguments[2]) else { fatalError("no icon") }
        let icon = Image(nsImage: picture)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)

        for language in ["en", "he"] {
            let states = State.all(hebrew: language == "he")
            for scheme in [ColorScheme.light, .dark] {
                let style = "\(language)-\(scheme == .light ? "light" : "dark")"
                for state in states {
                    let window = Window(content: GuideView(screen: Guide.screen(for: state.facts), icon: icon) { _ in }, scale: state.scale)
                    try save(window.padding(24), language, scheme, to: folder.appendingPathComponent("\(state.name)-\(style).png"))
                }
                for (page, part) in stride(from: 0, to: states.count, by: 12).map({ Array(states[$0 ..< min($0 + 12, states.count)]) }).enumerated() {
                    let sheet = Sheet(columns: 4, states: part, icon: icon).padding(24)
                    try save(sheet, language, scheme, scale: 1, to: folder.appendingPathComponent("sheet\(page + 1)-\(style).png"))
                }
            }
        }
    }

    @MainActor
    private static func save(_ view: some View, _ language: String, _ scheme: ColorScheme, scale: CGFloat = 2, to file: URL) throws {
        let renderer = ImageRenderer(content: view
            .background(scheme == .light ? Color(white: 0.86) : Color(white: 0.2))
            .environment(\.locale, Locale(identifier: language))
            .environment(\.layoutDirection, language == "he" ? .rightToLeft : .leftToRight)
            .environment(\.colorScheme, scheme))
        renderer.scale = scale
        guard let image = renderer.cgImage, let data = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]) else {
            fatalError("nothing was drawn for \(file.lastPathComponent)")
        }
        try data.write(to: file)
    }
}

/// A plain drawing of a window around the real contents.
private struct Window<Content: View>: View {
    let content: Content
    var scale: CGFloat = 1

    var body: some View {
        VStack(spacing: 0) {
            ZStack {
                HStack(spacing: 8) {
                    ForEach([Color(red: 1, green: 0.37, blue: 0.34), Color(red: 1, green: 0.74, blue: 0.18), Color(red: 0.16, green: 0.79, blue: 0.25)], id: \.self) {
                        Circle().fill($0).frame(width: 13, height: 13)
                    }
                    Spacer()
                }
                Text(verbatim: "Safari MCP").font(.system(size: 13, weight: .semibold))
            }
            .padding(.horizontal, 12)
            .frame(height: 36)
            content.environment(\.textScale, scale)
        }
        .fixedSize()
        .background {
            RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Color(nsColor: .windowBackgroundColor))
                .shadow(color: .black.opacity(0.25), radius: 12, y: 6)
        }
    }
}

/// Many states on one page, to look them over quickly.
private struct Sheet: View {
    let columns: Int
    let states: [State]
    let icon: Image

    var body: some View {
        HStack(alignment: .top, spacing: 28) {
            ForEach(0 ..< columns, id: \.self) { column in
                VStack(alignment: .leading, spacing: 28) {
                    ForEach(Array(states.enumerated()).filter { $0.offset % columns == column }, id: \.offset) { _, state in
                        VStack(alignment: .leading, spacing: 8) {
                            Text(verbatim: state.name).font(.system(size: 15, design: .monospaced)).foregroundStyle(.secondary)
                            Window(content: GuideView(screen: Guide.screen(for: state.facts), icon: icon) { _ in }, scale: state.scale)
                        }
                    }
                }
            }
        }
    }
}

/// The states, each one from the same plain facts the app collects.
struct State {
    let name: String
    let facts: Guide.Facts
    var scale: CGFloat = 1

    /// Three in the afternoon of a fixed day, so that two runs draw the same picture.
    static let now = Calendar.current.date(from: DateComponents(year: 2026, month: 12, day: 21, hour: 15, minute: 4))!

    static func all(hebrew: Bool) -> [State] {
        func ago(_ seconds: TimeInterval) -> Double { now.timeIntervalSince1970 * 1000 - seconds * 1000 }
        func status(_ json: String) -> ControlStatus { try! JSONDecoder().decode(ControlStatus.self, from: Data(json.utf8)) }

        var start = Guide.Facts()
        start.now = now
        start.extensionSwitch = .off
        start.service = .none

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

        var tooOld = start
        tooOld.safariIsTooOld = true
        var onTheWay = start
        onTheWay.isOnTheWay = true

        var after = allSet
        after.isFinished = true
        func live(_ json: String, _ change: (inout Guide.Facts) -> Void = { _ in }) -> Guide.Facts {
            var facts = after
            facts.service = .running(status(json))
            change(&facts)
            return facts
        }

        let done = hebrew
            ? #"[{"task":"השוואת מחירי טיסות לרומא","host":"www.google.com","at":\#(ago(600))},{"task":"הורדת החשבוניות של נובמבר","host":"billing.example.com","at":\#(ago(5400))},{"host":"he.wikipedia.org","at":\#(ago(9000))}]"#
            : #"[{"task":"Compare flights to Rome","host":"www.google.com","at":\#(ago(600))},{"task":"Download the November invoices","host":"billing.example.com","at":\#(ago(5400))},{"host":"en.wikipedia.org","at":\#(ago(9000))}]"#
        let one = hebrew ? "השוואת מחירי טיסות לרומא" : "Compare flights to Rome"
        let ask = hebrew ? "צריך להתחבר לחשבון כדי להוריד את החשבונית" : "Sign in so that I can download the invoice"
        let jobs = #"[{"id":"1","agent":"Claude","host":"www.google.com","task":"\#(one)","at":\#(ago(2))},{"id":"2","agent":"Claude","host":"en.wikipedia.org","doing":"reading","at":\#(ago(5))},{"id":"3","agent":"Codex","host":"news.ycombinator.com","doing":"clicking","at":\#(ago(9))},{"id":"4","agent":"Codex","host":"example.com","at":\#(ago(9))},{"id":"5","agent":"Codex","host":"example.org","at":\#(ago(9))}]"#
        let firstJob = #"[{"id":"1","agent":"Claude","host":"www.wikipedia.org","doing":"reading","at":\#(ago(2))}]"#

        return [
            State(name: "a1-start", facts: start),
            State(name: "a2-settings-open", facts: asked),
            State(name: "a3-settings-slow", facts: slow),
            State(name: "a4-websites", facts: sites),
            State(name: "a5-turned-off", facts: turnedOff),
            State(name: "a6-not-found", facts: notFound),
            State(name: "b1-connect", facts: claude),
            State(name: "b2-fetching", facts: fetching),
            State(name: "b3-install", facts: install),
            State(name: "b4-late", facts: late),
            State(name: "b5-late-again", facts: lateAgain),
            State(name: "b6-no-file", facts: failed),
            State(name: "b7-no-claude", facts: noClaude),
            State(name: "c1-all-set", facts: allSet),
            State(name: "c2-asked", facts: tried),
            State(name: "d1-old-safari", facts: tooOld),
            State(name: "d2-not-in-applications", facts: onTheWay),
            State(name: "e1-new", facts: live(rest)),
            State(name: "e2-resting", facts: live(#"{"state":"resting","agent":"Claude","sessions":1,"done":\#(done)}"#) { $0.canAddSwitch = true }),
            State(name: "e3-one-page", facts: live(#"{"state":"working","agent":"Claude","jobs":\#(firstJob)}"#)),
            State(name: "e4-many-pages", facts: live(#"{"state":"working","jobs":\#(jobs),"done":\#(done)}"#)),
            State(name: "e5-needs-you", facts: live(#"{"state":"waiting","agent":"Claude","asks":[{"id":"7","what":"\#(ask)","host":"billing.example.com"}],"jobs":\#(firstJob)}"#)),
            State(name: "e6-been-there", facts: live(#"{"state":"waiting","agent":"Claude","asks":[{"id":"7","what":"\#(ask)","host":"billing.example.com"},{"id":"8","what":"x"},{"id":"9","what":"y"}]}"#) { $0.visited = ["7"] }),
            State(name: "e7-paused", facts: live(#"{"state":"paused","agent":"Claude","paused":{"by":"you","until":\#(ago(-3600)),"since":\#(ago(60))},"held":2,"tabs":{"open":3,"idle":0}}"#)),
            State(name: "e8-paused-by-focus", facts: live(#"{"state":"paused","agent":"Claude","paused":{"by":"focus","since":\#(ago(60))},"tabs":{"open":3,"idle":0}}"#)),
            State(name: "f1-no-answer", facts: live(#"{"state":"trouble","agent":"Claude","trouble":{"code":"no_extension"}}"#)),
            State(name: "f2-asleep", facts: live(#"{"state":"trouble","agent":"Claude","trouble":{"code":"asleep"}}"#)),
            State(name: "f3-not-connected", facts: live(#"{"state":"trouble","agent":"Claude","trouble":{"code":"not_paired"}}"#)),
            State(name: "f4-safari-closed", facts: live(#"{"state":"trouble","agent":"Claude","trouble":{"code":"safari_closed"}}"#)),
            State(name: "f5-fixing", facts: live(#"{"state":"trouble","agent":"Claude","trouble":{"code":"asleep"}}"#) { $0.fixedAt = now.addingTimeInterval(-3) }),
            State(name: "f6-still-no-answer", facts: live(#"{"state":"trouble","agent":"Claude","trouble":{"code":"asleep"}}"#) { $0.fixedAt = now.addingTimeInterval(-30); $0.hasFailed = true }),
            State(name: "g1-one-left", facts: live(#"{"state":"left","agent":"Claude","left":{"tabs":1,"hosts":["example.com"]}}"#)),
            State(name: "g2-four-left", facts: live(#"{"state":"left","agent":"Claude","left":{"tabs":4,"hosts":["example.com"]},"done":\#(done)}"#)),
            State(name: "h1-older", facts: { var facts = after; facts.service = .older; return facts }()),
            State(name: "h2-claude-closed", facts: { var facts = after; facts.service = .none; return facts }()),
            State(name: "h3-claude-opening", facts: { var facts = after; facts.service = .none; facts.claudeOpenedAt = now.addingTimeInterval(-4); return facts }()),
            State(name: "h4-claude-not-connected", facts: { var facts = after; facts.service = .none; facts.claudeOpenedAt = now.addingTimeInterval(-90); return facts }()),
            State(name: "i1-start-big-text", facts: start, scale: 1.5),
            State(name: "i2-many-pages-big-text", facts: live(#"{"state":"working","jobs":\#(jobs)}"#), scale: 1.5),
        ]
    }
}
