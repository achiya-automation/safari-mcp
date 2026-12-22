import Foundation

/// One paragraph in large type: what is going on, and what can be done about it, with the words to press
/// inside it.
///
/// Every phrase is translated as a whole. What is more than text has a sign in it, so that each language
/// puts it where it belongs:
///
///     \(Sentence.agent) is reading \(Sentence.apart(site))    the agent's name, drawn as the tag it carries on the page
///     You can \(Sentence.part(0)) or \(Sentence.part(1))      the parts, such as words to press
struct Sentence: Equatable, Sendable {
    enum Voice: Equatable, Sendable {
        /// What is going on.
        case strong
        /// What explains it.
        case plain
        /// The same letters as the strong ones, for something that comes later.
        case waiting
        case quiet

        var isStrong: Bool { self == .strong || self == .waiting }
        var isQuiet: Bool { self == .waiting || self == .quiet }
    }

    struct Phrase: Equatable, Sendable {
        var words: Words
        var voice: Voice
    }

    enum Part: Equatable, Sendable {
        case press(Press)
        /// Something that is done, with a tick.
        case done(LocalizedStringResource)
        case words(LocalizedStringResource, Voice)
    }

    /// Words to press. They go on with the sentence, so they begin with a small letter unless they open it.
    struct Press: Equatable, Sendable {
        var act: Guide.Act
        var words: LocalizedStringResource
        /// The one thing to do now. It is filled, and Return presses it. At most one in the window.
        var isMain = false
        var isBusy = false
    }

    var phrases: [Phrase]
    var parts: [Part] = []
    /// Whose tag the sign `agent` is.
    var name: LocalizedStringResource?
    /// The tag is filled while the agent works or waits for the person.
    var isAtWork = false

    // MARK: Signs

    /// Letters that no language uses. `ControlStatus` takes them out of everything that comes from outside.
    private enum Sign {
        static let agent: Unicode.Scalar = "\u{E000}"
        static let parts: ClosedRange<Unicode.Scalar> = "\u{E010}" ... "\u{E01F}"
    }

    static let agent = String(Sign.agent)
    static func part(_ number: Int) -> String { String(Unicode.Scalar(Sign.parts.lowerBound.value + UInt32(number))!) }
    /// A name from outside keeps its own reading direction inside a sentence of the other one.
    static func apart(_ name: String) -> String { "\u{2068}\(name)\u{2069}" }
}

/// Words of ours, or words an agent wrote. The second kind is shown as it is and never translated.
enum Words: Equatable, Sendable {
    case ours(LocalizedStringResource)
    case theirs(String)

    func text(in locale: Locale) -> String {
        switch self {
        case .ours(let resource): return resource.text(in: locale)
        case .theirs(let text): return text
        }
    }
}

extension LocalizedStringResource {
    /// The words in one language, on one line.
    func text(in locale: Locale) -> String {
        var resource = self
        resource.locale = locale
        // Hebrew writes a short word in one with the name after it, and puts a hyphen between them when the
        // name is in other letters. Every translation has the hyphen, and here it goes where it is not needed.
        return String(localized: resource)
            .replacing(#/([א-ת])\u{2011}(?=[\u{2066}-\u{2069}]*[א-ת])/#) { String($0.output.1) }
    }
}

// MARK: - In one language

extension Sentence {
    /// Something that stays in one piece on a line.
    struct Piece: Equatable, Sendable {
        enum Kind: Equatable, Sendable {
            case word(String)
            case tag(String)
            /// Which of the parts it is, and its words.
            case press(Int, String)
            case tick
        }

        var kind: Kind
        var voice: Voice
        /// A space comes before it.
        var isAfterSpace = false
        /// A line can end before it.
        var canBegin = false
        /// It belongs to a name from outside, and they are counted.
        var origin: Origin?
        /// The words that lead to something to press stay with it.
        var lead: Int?
        /// Which of the parts its word is from. A part is better not torn.
        var part: Int?
    }

    struct Origin: Equatable, Sendable {
        var number: Int
        var isRightToLeft: Bool
    }

    /// Everything the paragraph says, for somebody who hears it.
    func spoken(in locale: Locale) -> String {
        pieces(in: locale).reduce(into: "") { text, piece in
            switch piece.kind {
            case .word(let word), .tag(let word), .press(_, let word): text += (piece.isAfterSpace && !text.isEmpty ? " " : "") + word
            // What is done says so in its words, and the tick is for the eyes.
            case .tick: break
            }
        }
    }

    func pieces(in locale: Locale) -> [Piece] {
        var cutter = Cutter(sentence: self, locale: locale)
        for phrase in phrases {
            let text = phrase.words.text(in: locale)
            cutter.begin(phrase)
            cutter.cut(text, voice: phrase.voice)
            // Our own sentences can stand alone, for example in a notification. Here the text goes on.
            if !hasEnd(text) { cutter.stick(".", voice: phrase.voice) }
        }
        return cutter.pieces
    }

    /// Whether a phrase needs no full stop: it has one, or it ends with something to press.
    private func hasEnd(_ text: String) -> Bool {
        guard let last = text.unicodeScalars.last(where: { !"\u{2069})\"'”״".unicodeScalars.contains($0) }) else { return true }
        return ".!?:;…؟".unicodeScalars.contains(last) || Sign.parts.contains(last)
    }
}

/// Cuts the text of a sentence into its pieces.
private struct Cutter {
    let sentence: Sentence
    let locale: Locale
    private(set) var pieces: [Sentence.Piece] = []

    private var word = "", isAfterSpace = false, canBegin = false
    private var origin: Sentence.Origin?, names = 0, depth = 0
    private var lead = 0, part: Int?

    init(sentence: Sentence, locale: Locale) {
        self.sentence = sentence
        self.locale = locale
    }

    mutating func begin(_ phrase: Sentence.Phrase) {
        isAfterSpace = !pieces.isEmpty
        canBegin = true
        lead += 1
        guard case .theirs(let text) = phrase.words else { return }
        // A whole phrase of theirs is a name from outside, too.
        origin = nextName(from: Substring(text).unicodeScalars)
    }

    /// Adds a sign that is never alone on a line.
    mutating func stick(_ sign: String, voice: Sentence.Voice) {
        guard !pieces.isEmpty else { return }
        pieces.append(.init(kind: .word(sign), voice: voice))
    }

    mutating func cut(_ text: String, voice: Sentence.Voice) {
        var rest = text.unicodeScalars[...]
        while let scalar = rest.popFirst() {
            switch scalar {
            case " ":
                close(voice)
                isAfterSpace = true
                canBegin = true
            case "\u{2066}", "\u{2067}", "\u{2068}":
                // The system puts these around names as well, so there can be two of them.
                if depth == 0, origin == nil {
                    close(voice)
                    origin = nextName(from: rest.prefix { $0 != "\u{2069}" })
                }
                depth += 1
            case "\u{2069}":
                depth = max(0, depth - 1)
                if depth == 0 { close(voice); origin = nil }
            case Sentence.agent.unicodeScalars.first!:
                close(voice)
                origin = nil
                add(.tag(sentence.name?.text(in: locale) ?? ""), voice)
            case let sign where sentence.parts.indices.contains(Self.number(of: sign)):
                close(voice)
                insert(Self.number(of: sign))
            default:
                word.unicodeScalars.append(scalar)
            }
        }
        close(voice)
        origin = nil
        depth = 0
    }

    private mutating func insert(_ number: Int) {
        // The system may have put the sign between the marks of a name, and the words of a part are our own.
        origin = nil
        part = number
        defer { part = nil }
        switch sentence.parts[number] {
        case .press(let press):
            add(.press(number, press.words.text(in: locale)), .strong)
        case .done(let words):
            cut(words.text(in: locale), voice: .strong)
            pieces.append(.init(kind: .tick, voice: .strong, isAfterSpace: true))
        case .words(let words, let voice):
            cut(words.text(in: locale), voice: voice)
        }
        lead += 1
    }

    /// The word that is being read is over.
    private mutating func close(_ voice: Sentence.Voice) {
        guard !word.isEmpty else { return }
        defer { word = "" }
        // The name of a website stays in one piece where a line can hold it. A long one may end after a dot.
        guard origin != nil, word.count > 22, word.contains(".") else { return add(.word(word), voice) }
        for (index, part) in word.split(separator: ".", omittingEmptySubsequences: false).enumerated() {
            if index > 0 { pieces[pieces.count - 1].kind.append("."); canBegin = true }
            if !part.isEmpty { add(.word(String(part)), voice) }
        }
    }

    private mutating func add(_ kind: Sentence.Piece.Kind, _ voice: Sentence.Voice) {
        // A number stays with what it counts.
        if case .word(let last)? = pieces.last?.kind, last.last?.isNumber == true, pieces.last?.origin == nil, origin == nil { canBegin = false }
        pieces.append(.init(kind: kind, voice: voice, isAfterSpace: isAfterSpace, canBegin: canBegin, origin: origin, lead: lead, part: part))
        isAfterSpace = false
        canBegin = false
    }

    private static func number(of sign: Unicode.Scalar) -> Int { Int(sign.value) - Int(Sentence.part(0).unicodeScalars.first!.value) }

    private mutating func nextName(from scalars: some Sequence<Unicode.Scalar>) -> Sentence.Origin {
        names += 1
        // The first letter decides, as it does everywhere on the Mac.
        let first = scalars.first { $0.properties.isAlphabetic }
        return .init(number: names, isRightToLeft: first?.isRightToLeft ?? false)
    }
}

private extension Sentence.Piece.Kind {
    mutating func append(_ sign: String) {
        if case .word(let word) = self { self = .word(word + sign) }
    }
}

private extension Unicode.Scalar {
    var isRightToLeft: Bool {
        switch value {
        case 0x0590 ... 0x08FF, 0xFB1D ... 0xFDFF, 0xFE70 ... 0xFEFF, 0x10800 ... 0x10FFF, 0x1E800 ... 0x1EFFF: return true
        default: return false
        }
    }
}
