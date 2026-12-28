import SwiftUI

/// Draws a sentence: its words, the tag with the agent's name, and the words to press.
struct SentenceView: View {
    @Environment(\.locale) private var locale
    @Environment(\.layoutDirection) private var direction
    @Environment(\.textScale) private var scale
    let sentence: Sentence
    var size = Look.large
    let perform: (Guide.Act) -> Void

    var body: some View {
        let paragraph = Paragraph(sentence, size: size * scale, width: Look.contentWidth(scale: scale), locale: locale, isRightToLeft: direction == .rightToLeft)
        Lines(size: paragraph.size) {
            ForEach(paragraph.items) { item in
                drawn(item, paragraph.size).layoutValue(key: Lines.Place.self, value: .init(line: item.line, gap: item.gap))
            }
        }
        // Somebody who hears the window hears the whole sentence first, and then the words to press as buttons.
        .background {
            Color.clear
                .accessibilityElement()
                .accessibilityLabel(Text(verbatim: sentence.spoken(in: locale)))
                .accessibilityAddTraits(.isHeader)
                .accessibilitySortPriority(1)
        }
        .accessibilityElement(children: .contain)
    }

    @ViewBuilder
    private func drawn(_ item: Paragraph.Item, _ size: CGFloat) -> some View {
        switch item.kind {
        case .text(let text): Text(text).fixedSize().accessibilityHidden(true)
        case .tag(let name): AgentTag(name: name, size: size, isFilled: sentence.isAtWork).accessibilityHidden(true)
        case .tick: Tick(size: size).accessibilityHidden(true)
        case .press(let number, let label):
            if case .press(let press) = sentence.parts[number] { PressButton(press: press, label: label, size: size, perform: perform) }
        }
    }
}

/// Puts every item on its line, from the side where the language begins.
private struct Lines: Layout {
    struct Place: LayoutValueKey {
        struct Value { var line = 0, gap: CGFloat = 0 }
        static let defaultValue = Value()
    }

    let size: CGFloat

    private struct Line { var items: [(view: LayoutSubview, x: CGFloat)] = [], end: CGFloat = 0, above: CGFloat = 0, below: CGFloat = 0 }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let lines = lines(proposal, subviews)
        return CGSize(width: proposal.width ?? lines.map(\.end).max() ?? 0, height: lines.reduce(0) { $0 + $1.above + $1.below })
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var top = bounds.minY
        for line in lines(proposal, subviews) {
            for (view, x) in line.items {
                let height = view.dimensions(in: room(proposal))[.firstTextBaseline]
                view.place(at: CGPoint(x: bounds.minX + x, y: top + line.above - height), proposal: room(proposal))
            }
            top += line.above + line.below
        }
    }

    private func room(_ proposal: ProposedViewSize) -> ProposedViewSize { ProposedViewSize(width: proposal.width, height: nil) }

    private func lines(_ proposal: ProposedViewSize, _ subviews: Subviews) -> [Line] {
        var lines: [Line] = []
        for view in subviews {
            let place = view[Place.self], box = view.dimensions(in: room(proposal)), baseline = box[.firstTextBaseline]
            // Every line is 1.6 times as high as the letters, and only something that is higher makes it higher.
            while lines.count <= place.line { lines.append(Line(above: 1.178 * size, below: 0.422 * size)) }
            lines[place.line].items.append((view, lines[place.line].end + place.gap))
            lines[place.line].end += place.gap + box.width
            lines[place.line].above = max(lines[place.line].above, baseline)
            lines[place.line].below = max(lines[place.line].below, box.height - baseline)
        }
        return lines
    }
}

// MARK: - What stands between the words

/// The agent's name as the tag it carries on the page, with its pointer.
struct AgentTag: View {
    @Environment(\.layoutDirection) private var direction
    @Environment(\.distance) private var distance
    let name: String
    let size: CGFloat
    let isFilled: Bool

    private nonisolated static let edge: CGFloat = 2, side: CGFloat = 0.4
    /// The pointer is on the left in every language, because that is where it points. In Hebrew the next
    /// word begins there.
    private nonisolated static func room(isRightToLeft: Bool) -> CGFloat { isRightToLeft ? 0.8 : 0.68 }
    nonisolated static func extra(_ size: CGFloat, isRightToLeft: Bool) -> CGFloat { (2 * side + room(isRightToLeft: isRightToLeft)) * size + 2 * edge }

    var body: some View {
        let shape = TagShape(small: 4, round: 0.5 * size), room = Self.room(isRightToLeft: direction == .rightToLeft) * size
        Text(verbatim: name)
            .font(Font(Look.font(size, isStrong: true) as CTFont))
            .tracking(Look.tracking * size)
            .foregroundStyle(isFilled ? Look.onAgent : Look.agent)
            .lineLimit(1)
            .fixedSize()
            .padding(.horizontal, Self.side * size)
            .padding(.top, 0.011 * size)
            .padding(.bottom, 0.091 * size)
            .padding(Self.edge)
            .background {
                if isFilled { shape.fill(Look.agent) } else { shape.strokeBorder(Look.agent, lineWidth: Self.edge) }
            }
            .padding(.leading, room)
            .overlay(alignment: .topLeading) {
                SmallPointer(size: size)
                    .offset(x: room - 0.68 * size, y: -0.12 * size)
                    .offset(x: -0.5 * size * distance, y: 0.6 * size * distance)
                    .animation(distance == 0 ? Look.arrive : nil, value: distance)
            }
            .environment(\.layoutDirection, .leftToRight)
    }
}

/// Behind something that is done.
struct Tick: View {
    nonisolated static let width: CGFloat = 0.62
    let size: CGFloat

    var body: some View {
        Path { path in
            path.addLines([CGPoint(x: 0.05, y: 0.3), CGPoint(x: 0.22, y: 0.48), CGPoint(x: 0.57, y: 0.06)].map { CGPoint(x: $0.x * size, y: $0.y * size) })
        }
        .stroke(Color.primary, style: StrokeStyle(lineWidth: 0.1 * size, lineCap: .round, lineJoin: .round))
        .frame(width: Self.width * size, height: 0.56 * size)
        .environment(\.layoutDirection, .leftToRight)
        .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 0.03 * size }
    }
}

/// Words to press.
struct PressButton: View {
    let press: Sentence.Press
    let label: String
    let size: CGFloat
    let perform: (Guide.Act) -> Void

    var body: some View {
        if press.isMain { button.keyboardShortcut(.defaultAction) } else { button }
    }

    private var button: some View {
        Button { perform(press.act) } label: { Text(verbatim: label) }
            .buttonStyle(PressStyle(size: size, isMain: press.isMain))
            .disabled(press.isBusy)
            .accessibilityLabel(Text(verbatim: label.prefix(1).localizedUppercase + label.dropFirst()))
            .modifier(OwnFocusRing())
    }
}

/// The look of words to press: the words of the sentence inside an edge, and filled for the main ones.
struct PressStyle: ButtonStyle {
    nonisolated static let side: CGFloat = 0.48
    let size: CGFloat
    let isMain: Bool

    func makeBody(configuration: Configuration) -> some View { Face(configuration: configuration, size: size, isMain: isMain) }

    private struct Face: View {
        @Environment(\.colorSchemeContrast) private var contrast
        @Environment(\.isFocused) private var isFocused
        @Environment(\.isEnabled) private var isEnabled
        @State private var isHovered = false
        let configuration: Configuration
        let size: CGFloat
        let isMain: Bool

        var body: some View {
            let shape = RoundedRectangle(cornerRadius: 0.42 * size, style: .continuous)
            configuration.label
                .font(Font(Look.font(size, isStrong: true) as CTFont))
                .tracking(Look.tracking * size)
                .foregroundStyle(isMain ? Look.onYou : Look.you)
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, PressStyle.side * size)
                .padding(.top, 0.076 * size)
                .padding(.bottom, 0.156 * size)
                .background { shape.fill(isMain ? Look.you : configuration.isPressed ? Look.pressed : isHovered ? Look.hover : .clear) }
                // The edge is inside, so that two of them on two lines never touch.
                .overlay { if !isMain { shape.strokeBorder(Look.you, lineWidth: contrast == .increased ? 2.5 : 1.5) } }
                .opacity(!isEnabled ? 0.5 : isMain && (isHovered || configuration.isPressed) ? 0.86 : 1)
                .scaleEffect(configuration.isPressed ? 0.97 : 1)
                .animation(.easeOut(duration: 0.1), value: configuration.isPressed)
                .overlay { if isFocused, OwnFocusRing.isPossible { shape.inset(by: -3.25).stroke(Look.you, lineWidth: 2.5) } }
                .contentShape(shape)
                .contentShape(.focusEffect, shape)
                .onHover { isHovered = $0 }
        }
    }
}

/// The system's ring has the colour of the Mac. Since macOS 14 it can be left out, and then the words draw
/// their own in the colour of the person.
struct OwnFocusRing: ViewModifier {
    static var isPossible: Bool { if #available(macOS 14.0, *) { return true } else { return false } }

    func body(content: Content) -> some View {
        if #available(macOS 14.0, *) { content.focusEffectDisabled() } else { content }
    }
}

// MARK: - The answer to a change

extension EnvironmentValues {
    /// How far the small pointer still is from its tag: 1 when it sets out, 0 when it is there.
    @Entry fileprivate(set) var distance: CGFloat = 0
}

/// When something else is going on, the words fade in and the small pointer comes to its tag. Once.
struct Turn<State: Equatable>: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let state: State
    @SwiftUI.State private var isNew = false

    func body(content: Content) -> some View {
        content
            .environment(\.distance, isNew ? 1 : 0)
            .opacity(isNew ? 0 : 1)
            .animation(isNew ? nil : Look.fade, value: isNew)
            .onChange(of: state) { _ in
                guard !reduceMotion else { return }
                isNew = true
                Task { isNew = false }
            }
    }
}
