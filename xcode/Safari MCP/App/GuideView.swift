import SwiftUI

/// Everything inside the window: one large sentence, and below it only what belongs to it. Values go in,
/// the person's choice comes out.
struct GuideView: View {
    @Environment(\.textScale) private var scale
    let page: Guide.Page
    let icon: Image
    let perform: (Guide.Act) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if page.hasIcon {
                icon.resizable().frame(width: Look.iconPicture, height: Look.iconPicture)
                    .frame(width: Look.iconSize, height: Look.iconSize)
                    .padding(.bottom, 14)
                    .accessibilityHidden(true)
            }
            if let sentence = page.sentence {
                SentenceView(sentence: sentence, size: page.sentenceSize, perform: perform).modifier(Turn(state: page.moment))
            } else {
                Color.clear.frame(height: 120)
            }
            ForEach(Array(page.blocks.enumerated()), id: \.offset) { index, block in
                BlockView(block: block, perform: perform).padding(.top, block.gap(after: index == 0 ? nil : page.blocks[index - 1]))
            }
            if let calls = page.calls { CallSwitch(line: calls, perform: perform).padding(.top, 26) }
        }
        .padding(.horizontal, Look.margin)
        .padding(.top, 10)
        .padding(.bottom, Look.margin)
        .frame(width: Look.width(scale: scale), alignment: .topLeading)
    }
}

extension Guide.Page {
    /// The steps have the largest words. A long text gets smaller ones, so that it stays one thing to read.
    var sentenceSize: CGFloat {
        if hasIcon, moment != .blocked { return Look.largest }
        let length = sentence.map { $0.pieces(in: .current).reduce(0) { $0 + ($1.text?.count ?? 0) + ($1.isAfterSpace ? 1 : 0) } } ?? 0
        return length > 110 ? Look.large * 19 / 22 : Look.large
    }
}

private extension Sentence.Piece {
    /// Its words, unless they are something to press.
    var text: String? {
        switch kind {
        case .word(let text), .tag(let text): return text
        case .press, .tick: return nil
        }
    }
}

private extension Guide.Page.Block {
    /// How far below the last thing it stands.
    func gap(after last: Self?) -> CGFloat {
        switch (self, last) {
        case (.picture, _), (_, .picture?): return 18
        case (.rows, _): return 10
        case (.quiet, .rows?): return 4
        case (.help, _): return 14
        case (_, nil): return 12
        default: return 10
        }
    }
}

private struct BlockView: View {
    @Environment(\.locale) private var locale
    let block: Guide.Page.Block
    let perform: (Guide.Act) -> Void

    var body: some View {
        switch block {
        case .picture(let picture): StepPicture(picture: picture)
        case .advice(let words): Text(words).line(Look.body)
        case .quiet(let words): Text(verbatim: words.text(in: locale)).line(Look.body, isQuiet: true)
        case .failed: Text("That didn’t work. Try again in a moment.", comment: "A button did not do what it says.").line(Look.body)
        case .sentence(let sentence): SentenceView(sentence: sentence, size: Look.line, perform: perform)
        case .rows(let rows): Pages(rows: rows, perform: perform)
        case .help(let act, let words):
            Button { perform(act) } label: { Text(words).underline().line(Look.body, isQuiet: true).contentShape(Rectangle()) }
                .buttonStyle(.plain)
        }
    }
}

extension View {
    /// A line below the sentence. It takes the height it needs and is never cut.
    func line(_ size: CGFloat, isQuiet: Bool = false) -> some View { modifier(LineStyle(size: size, isQuiet: isQuiet)) }
}

private struct LineStyle: ViewModifier {
    @Environment(\.textScale) private var scale
    let size: CGFloat
    let isQuiet: Bool

    func body(content: Content) -> some View {
        content
            .font(.system(size: size * scale))
            .lineSpacing(0.22 * size * scale)
            .foregroundStyle(isQuiet ? Look.quiet : Color.primary)
            .fixedSize(horizontal: false, vertical: true)
    }
}

// MARK: - Pages

/// Up to three pages. Pressing one brings it to the front.
private struct Pages: View {
    let rows: [Guide.Row]
    let perform: (Guide.Act) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(rows) { row in
                Button { perform(.show(id: row.id)) } label: { PageRow(row: row) }
                    .buttonStyle(RowStyle())
                    .modifier(OwnFocusRing())
                    .accessibilityHint(Text("Brings this page to the front", comment: "Read aloud for a row in the list of pages."))
            }
        }
        // The words of a row begin where all others do, and what shows that it can be pressed goes further out.
        .padding(.horizontal, -RowStyle.side)
    }
}

private struct PageRow: View {
    @Environment(\.locale) private var locale
    @Environment(\.textScale) private var scale
    let row: Guide.Row

    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: row.words.text(in: locale)).line(Look.line)
                if let place { Text(verbatim: place).line(Look.body, isQuiet: true) }
            }
            Spacer(minLength: 0)
            Image(systemName: "chevron.forward").font(.system(size: 12 * scale, weight: .medium)).foregroundStyle(Look.quiet).accessibilityHidden(true)
        }
    }

    private var place: String? {
        let parts = [row.place.map(Sentence.apart), row.agent?.text(in: locale)].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }
}

private struct RowStyle: ButtonStyle {
    static let side: CGFloat = 10

    func makeBody(configuration: Configuration) -> some View { Face(configuration: configuration) }

    private struct Face: View {
        @Environment(\.isFocused) private var isFocused
        @State private var isHovered = false
        let configuration: Configuration

        var body: some View {
            let shape = RoundedRectangle(cornerRadius: 9, style: .continuous)
            configuration.label
                .padding(.horizontal, RowStyle.side)
                .padding(.vertical, 7)
                .background(configuration.isPressed ? Look.pressed : isHovered ? Look.hover : .clear, in: shape)
                .overlay { if isFocused, OwnFocusRing.isPossible { shape.stroke(Look.you, lineWidth: 2.5) } }
                .contentShape(shape)
                .contentShape(.focusEffect, shape)
                .onHover { isHovered = $0 }
        }
    }
}

// MARK: - Notifications

/// "Call me when Claude needs me", with Apple's own switch.
private struct CallSwitch: View {
    @Environment(\.locale) private var locale
    let line: Guide.CallLine
    let perform: (Guide.Act) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Toggle(isOn: Binding { line.state == .on } set: { perform(.callMe($0)) }) {
                Text(verbatim: line.words.text(in: locale)).line(Look.body).frame(maxWidth: .infinity, alignment: .leading)
            }
            .toggleStyle(.switch)
            .tint(Look.switchedOn)
            .disabled(line.state == .refused)
            if line.state == .refused {
                Button { perform(.openNotificationSettings) } label: {
                    Text("Turn on in System Settings", comment: "Quiet words to press: opens the page where macOS lets this app show notifications.").underline().line(Look.body, isQuiet: true).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
    }
}
