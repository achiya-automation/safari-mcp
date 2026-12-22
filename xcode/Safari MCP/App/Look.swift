import SwiftUI

/// Every colour, shape, size and font of the window. Another look is another version of this file.
///
/// It is made of the system's own parts on purpose: they follow light and dark, the person's accent
/// colour and their contrast setting by themselves.
enum Look {
    // MARK: Sizes

    /// Bigger text gets a wider window, so that a sentence does not become a column of single words.
    static func width(scale: CGFloat) -> CGFloat { 420 * (1 + (max(1, scale) - 1) * 0.6) }
    static let margin: CGFloat = 20
    /// Between the parts of the window.
    static let gap: CGFloat = 18
    /// Between things that belong together.
    static let line: CGFloat = 6
    static let iconSize: CGFloat = 56
    static let markSize: CGFloat = 40

    // MARK: Colours

    /// Softer than the main text and still easy to read: about 6 to 1 on the window, in light and dark.
    static let quiet = Color.primary.opacity(0.72)
    static let card = Color.primary.opacity(0.045)
    static let hairline = Color.primary.opacity(0.1)
    /// The system's green is too pale for a small sign on a light window.
    static let done = Color(nsColor: NSColor(name: nil) { appearance in
        appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
            ? NSColor(srgbRed: 0.19, green: 0.82, blue: 0.35, alpha: 1)
            : NSColor(srgbRed: 0.10, green: 0.52, blue: 0.22, alpha: 1)
    })

    // MARK: Shapes

    static let cardShape = RoundedRectangle(cornerRadius: 14, style: .continuous)
    static let rowShape = RoundedRectangle(cornerRadius: 8, style: .continuous)

    static func symbol(for mark: Guide.Now.Mark) -> String {
        switch mark {
        case .resting: return "cursorarrow"
        case .working: return "cursorarrow.rays"
        case .needsYou: return "hand.raised.fill"
        case .paused: return "pause.fill"
        case .trouble: return "exclamationmark"
        }
    }

    // MARK: Fonts

    enum Words {
        /// The one sentence of the screen.
        case sentence
        case title
        case body
        case quiet

        var size: CGFloat {
            switch self {
            case .sentence: return 20
            case .title: return 14
            case .body, .quiet: return 13
            }
        }

        var weight: Font.Weight {
            switch self {
            case .sentence, .title: return .semibold
            case .body, .quiet: return .regular
            }
        }
    }

    // MARK: Movement

    /// One short fade when something changes. Nothing repeats, and with less motion nothing moves at all.
    static func change(reduceMotion: Bool) -> Animation? { reduceMotion ? nil : .easeOut(duration: 0.2) }
}

extension EnvironmentValues {
    /// The Mac has no text size for apps to follow, so the View menu has Bigger and Smaller.
    @Entry var textScale: CGFloat = 1
}

extension View {
    func words(_ words: Look.Words) -> some View { modifier(WordsStyle(words: words)) }
    func card() -> some View { background(Look.card, in: Look.cardShape) }
}

private struct WordsStyle: ViewModifier {
    @Environment(\.textScale) private var scale
    let words: Look.Words

    func body(content: Content) -> some View {
        content
            .font(.system(size: words.size * scale, weight: words.weight))
            .foregroundStyle(words == .quiet ? Look.quiet : Color.primary)
            // A sentence takes the lines it needs. It is never cut.
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// The thin line between two rows of a card.
struct Hairline: View {
    var body: some View { Rectangle().fill(Look.hairline).frame(height: 1).accessibilityHidden(true) }
}

/// One of the person's choices. The main one is blue and answers Return.
struct ActButton: View {
    enum Weight { case main, other, quiet }

    @Environment(\.textScale) private var scale
    let act: Guide.Act
    var weight = Weight.other
    let perform: (Guide.Act) -> Void

    var body: some View {
        switch weight {
        case .main:
            Button { perform(act) } label: { label }
                .buttonStyle(.borderedProminent)
                .keyboardShortcut(.defaultAction)
                .controlSize(size)
        case .other:
            Button { perform(act) } label: { label }
                .buttonStyle(.bordered)
                .controlSize(size)
        case .quiet:
            Button { perform(act) } label: { Text(act.label).underline().contentShape(Rectangle()) }
                .buttonStyle(.plain)
                .words(.quiet)
        }
    }

    private var label: some View { Text(act.label).font(.system(size: 13 * scale)) }

    private var size: ControlSize {
        guard scale > 1.2, #available(macOS 14.0, *) else { return .large }
        return .extraLarge
    }
}
