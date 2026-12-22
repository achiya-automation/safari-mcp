import SwiftUI

/// What is happening now, in one sentence, with a way to stop and to continue.
struct NowView: View {
    let now: Guide.Now
    let perform: (Guide.Act) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Look.gap) {
            Sentence(mark: now.mark, sentence: now.sentence, details: now.details)
            if now.main != nil || now.other != nil {
                Buttons {
                    if let main = now.main { ActButton(act: main, weight: .main, perform: perform) }
                    if let other = now.other { ActButton(act: other, perform: perform) }
                }
                .padding(.leading, Look.markSize + 14)
            }
            if now.hasFailed {
                Text("That didn’t work. Try again in a moment.", comment: "A button did not do what it says.").words(.quiet).padding(.leading, Look.markSize + 14)
            }
            if !now.rows.isEmpty { Pages(rows: now.rows, more: now.more, perform: perform) } else if let more = now.more {
                Text(more).words(.quiet).padding(.leading, Look.markSize + 14)
            }
            if !now.past.isEmpty { DoneToday(past: now.past) }
            if now.showsSwitchTip { SwitchTip(perform: perform) }
        }
    }
}

private struct Sentence: View {
    @Environment(\.textScale) private var scale
    let mark: Guide.Now.Mark
    let sentence: LocalizedStringResource
    let details: [Guide.Line]

    var body: some View {
        HStack(alignment: .top, spacing: 14) {
            Image(systemName: Look.symbol(for: mark))
                .font(.system(size: 18, weight: .semibold))
                .foregroundStyle(mark == .working ? Color.white : Color.primary)
                .frame(width: Look.markSize, height: Look.markSize)
                .background(mark == .working ? AnyShapeStyle(Color.accentColor) : AnyShapeStyle(Look.hairline), in: Circle())
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: Look.line) {
                Text(sentence).words(.sentence).accessibilityAddTraits(.isHeader)
                ForEach(Array(details.enumerated()), id: \.offset) { _, line in Text(line).words(.body) }
            }
            // One line of text sits in the middle of the mark. More lines start at its top.
            .padding(.top, max(0, (Look.markSize - 25 * scale) / 2))
        }
        .accessibilityElement(children: .combine)
    }
}

/// Up to three pages. Pressing one brings it to the front.
private struct Pages: View {
    let rows: [Guide.Now.Row]
    let more: LocalizedStringResource?
    let perform: (Guide.Act) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            VStack(spacing: 0) {
                ForEach(rows) { row in
                    if row.id != rows.first?.id { Hairline().padding(.leading, 14) }
                    PageRow(row: row, perform: perform)
                }
            }
            .card()
            if let more { Text(more).words(.quiet).padding(.leading, 14) }
        }
    }
}

private struct PageRow: View {
    @Environment(\.textScale) private var scale
    let row: Guide.Now.Row
    let perform: (Guide.Act) -> Void

    var body: some View {
        Button { perform(.show(id: row.id)) } label: {
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(row.text).words(.body)
                    if row.place != nil || row.agent != nil {
                        HStack(spacing: 5) {
                            if let place = row.place { Place(place) }
                            if row.place != nil, row.agent != nil { Text(verbatim: "·").words(.quiet) }
                            if let agent = row.agent { Text(agent).words(.quiet) }
                        }
                    }
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.forward").font(.system(size: 11 * scale, weight: .semibold)).foregroundStyle(Look.quiet)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint(Text("Brings this page to the front", comment: "Read aloud for a row in the list of pages."))
    }
}

private struct DoneToday: View {
    @Environment(\.textScale) private var scale
    let past: [Guide.Now.Past]

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Done today", comment: "Heading of a short list of what the agents finished today.").words(.title).accessibilityAddTraits(.isHeader)
            ForEach(past) { entry in
                HStack(alignment: .firstTextBaseline, spacing: 12) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: entry.text).words(.body)
                        if let place = entry.place { Place(place) }
                    }
                    Spacer(minLength: 0)
                    Text(entry.at, format: .dateTime.hour().minute()).words(.quiet).monospacedDigit()
                }
                .accessibilityElement(children: .combine)
            }
        }
        .padding(.horizontal, 14)
    }
}

/// The switch lives in Control Center, and only the person can put it there.
private struct SwitchTip: View {
    let perform: (Guide.Act) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Stop and continue from the menu bar", comment: "Title of a tip about the switch for Control Center and the menu bar.").words(.title).accessibilityAddTraits(.isHeader)
            Text("Open **Control Center**, click **Edit Controls** and add **Agents in Safari**. Then Control-click it to add it to the menu bar.", comment: "The tip. The words between ** are bold. “Edit Controls” and the name of the switch are written as macOS and this app show them.").words(.body)
            ActButton(act: .hideTip, weight: .quiet, perform: perform)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .card()
    }
}

/// The name of a website. Its end says whose site it is, so a long one loses its beginning.
private struct Place: View {
    @Environment(\.textScale) private var scale
    let name: String
    init(_ name: String) { self.name = name }

    var body: some View {
        Text(verbatim: name)
            .font(.system(size: 13 * scale))
            .foregroundStyle(Look.quiet)
            .lineLimit(1)
            .truncationMode(.head)
    }
}

extension Text {
    init(_ line: Guide.Line) {
        switch line {
        case .ours(let words): self.init(words)
        case .theirs(let words): self.init(verbatim: words)
        }
    }
}
