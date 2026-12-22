import AppKit
import SwiftUI

/// A sentence on its lines.
///
/// A Text would break lines by itself, but it cannot hold a button. So every piece is measured, and the
/// lines are chosen for the paragraph as a whole: as few as possible and well filled, better after a full
/// stop than inside “connect Claude”, and no last line with one lonely word. Words that stand beside each
/// other on a line become one Text, so that the system puts two reading directions in order there as it
/// does everywhere.
struct Paragraph {
    struct Item: Identifiable {
        enum Kind {
            case text(AttributedString)
            case tag(String)
            case press(Int, String)
            case tick
        }

        /// The same for the same thing after a change, so that the keyboard stays at a word it is at.
        var id: String
        var kind: Kind
        var line: Int
        /// Between it and what comes before it on its line.
        var gap: CGFloat
    }

    let size: CGFloat
    private(set) var items: [Item] = []

    init(_ sentence: Sentence, size: CGFloat, width: CGFloat, locale: Locale, isRightToLeft: Bool) {
        self.size = size
        let ruler = Ruler(size: size, isRightToLeft: isRightToLeft)
        let pieces = Self.keepLeads(sentence.pieces(in: locale), within: width, ruler)
        let starts = Self.lineStarts(pieces.indices.map { index in
            let piece = pieces[index]
            return Bit(width: ruler.width(of: piece), gap: piece.isAfterSpace ? ruler.space : 0, canBegin: piece.canBegin,
                       isFirst: index > 0 && piece.isAfterSpace && pieces[index - 1].endsSentence,
                       isInside: index > 0 && piece.part != nil && piece.part == pieces[index - 1].part)
        }, within: width)
        for (line, start) in starts.enumerated() {
            place(pieces[start ..< (line + 1 < starts.count ? starts[line + 1] : pieces.count)], on: line, ruler)
        }
    }

    // MARK: Lines

    struct Bit {
        var width: CGFloat
        /// The space before it, unless it is the first one on its line.
        var gap: CGFloat
        /// A line can end before it.
        var canBegin: Bool
        /// A sentence ended before it.
        var isFirst = false
        /// It goes on with something that is better not torn.
        var isInside = false
    }

    /// The first bit of every line.
    static func lineStarts(_ bits: [Bit], within width: CGFloat) -> [Int] {
        guard !bits.isEmpty else { return [] }
        // From the end to the beginning: the best way to set the rest, once a line begins at a bit.
        var best = Array(repeating: (cost: CGFloat.infinity, next: bits.count), count: bits.count + 1)
        best[bits.count].cost = 0
        for first in bits.indices.reversed() where first == 0 || bits[first].canBegin {
            var used: CGFloat = 0
            for end in (first + 1) ... bits.count {
                used += bits[end - 1].width + (end - 1 == first ? 0 : bits[end - 1].gap)
                // What is longer than a line sticks out, and only when nothing else is possible.
                if used > width, best[first].cost < .infinity { break }
                guard end == bits.count || bits[end].canBegin else { continue }
                var cost = cost(of: used / width, isLast: end == bits.count) + best[end].cost
                if end < bits.count {
                    if bits[end].isFirst { cost -= 0.1 }
                    if bits[end].isInside { cost += 0.2 }
                    // One word of the next sentence at the end of a line belongs to the line below.
                    if end - 1 > first, bits[end - 1].isFirst { cost += 0.05 }
                }
                if cost < best[first].cost { best[first] = (cost, end) }
            }
        }
        return Array(sequence(first: 0) { best[$0].next < bits.count ? best[$0].next : nil })
    }

    private static func cost(of part: CGFloat, isLast: Bool) -> CGFloat {
        // One line more is always worse than lines that are not full.
        let line: CGFloat = 100
        if part > 1 { return line + 1000 * part }
        if !isLast { return line + (1 - part) * (1 - part) }
        let lonely = max(0, 0.35 - part) / 0.35
        return line + 1.5 * lonely * lonely
    }

    /// "or" is never the last word of a line when the next one begins with the button it leads to.
    private static func keepLeads(_ pieces: [Sentence.Piece], within width: CGFloat, _ ruler: Ruler) -> [Sentence.Piece] {
        var pieces = pieces
        for end in pieces.indices {
            guard case .press = pieces[end].kind, let start = pieces.indices.first(where: { pieces[$0].lead == pieces[end].lead && pieces[$0].canBegin }) else { continue }
            // All the words before the button if they fit on a line with it, otherwise only the last one.
            for first in [start, end - 1] where first >= start && first < end {
                let whole = pieces[first ... end]
                guard whole.reduce(0, { $0 + ruler.width(of: $1) + ruler.space }) - ruler.space <= width else { continue }
                for index in whole.indices.dropFirst() { pieces[index].canBegin = false }
                break
            }
        }
        return pieces
    }

    private mutating func place(_ pieces: ArraySlice<Sentence.Piece>, on line: Int, _ ruler: Ruler) {
        var words = pieces[..<pieces.startIndex]
        func add(_ kind: Item.Kind, _ id: String, _ index: Int) {
            let hasSpace = pieces[index].isAfterSpace && index != pieces.startIndex
            items.append(Item(id: id, kind: kind, line: line, gap: hasSpace ? ruler.space : 0))
        }
        func addWords() {
            if let first = words.indices.first { add(.text(ruler.text(of: words)), "text \(items.count)", first) }
            words = []
        }
        for (index, piece) in zip(pieces.indices, pieces) {
            if case .word = piece.kind { words = pieces[(words.indices.first ?? index) ... index]; continue }
            addWords()
            switch piece.kind {
            case .word: break
            case .tag(let name): add(.tag(name), "tag", index)
            case .press(let number, let label): add(.press(number, label), "press \(number)", index)
            case .tick: add(.tick, "tick \(items.count)", index)
            }
        }
        addWords()
    }
}

private extension Sentence.Piece {
    var endsSentence: Bool {
        guard case .word(let word) = kind, let last = word.last else { return false }
        return ".!?…؟".contains(last)
    }
}

/// Measures and dresses the words of one size.
private struct Ruler {
    let size: CGFloat
    let isRightToLeft: Bool
    let space: CGFloat
    private let strong: NSFont, plain: NSFont

    init(size: CGFloat, isRightToLeft: Bool) {
        self.size = size
        self.isRightToLeft = isRightToLeft
        strong = Look.font(size, isStrong: true)
        plain = Look.font(size, isStrong: false)
        // A space at the end of a text has no width of its own.
        space = Self.width(of: "n n", plain, size) - Self.width(of: "nn", plain, size)
    }

    func width(of piece: Sentence.Piece) -> CGFloat {
        switch piece.kind {
        case .word(let word): return Self.width(of: word, font(piece.voice), size)
        case .tag(let name): return Self.width(of: name, strong, size) + AgentTag.extra(size, isRightToLeft: isRightToLeft)
        case .press(_, let label): return Self.width(of: label, strong, size) + 2 * PressStyle.side * size
        case .tick: return Tick.width * size
        }
    }

    /// Words beside each other, as one text.
    func text(of words: ArraySlice<Sentence.Piece>) -> AttributedString {
        // An invisible letter says which way the line runs, also when it begins with a foreign name or a dot.
        var text = AttributedString(isRightToLeft ? "\u{200F}" : "\u{200E}")
        var origin: Sentence.Origin?
        for (index, piece) in zip(words.indices, words) {
            guard case .word(let word) = piece.kind else { continue }
            var run = word
            if piece.origin != origin, let now = piece.origin { run = (now.isRightToLeft ? "\u{2067}" : "\u{2066}") + run }
            if piece.isAfterSpace, index != words.startIndex { run = " " + run }
            if piece.origin != origin, origin != nil { run = "\u{2069}" + run }
            origin = piece.origin
            var dressed = AttributedString(run)
            dressed.font = Font(font(piece.voice) as CTFont)
            dressed.foregroundColor = piece.voice.isQuiet ? Look.quiet : .primary
            text += dressed
        }
        if origin != nil { text += AttributedString("\u{2069}") }
        text.tracking = Look.tracking * size
        return text
    }

    private func font(_ voice: Sentence.Voice) -> NSFont { voice.isStrong ? strong : plain }

    private static func width(of text: String, _ font: NSFont, _ size: CGFloat) -> CGFloat {
        NSAttributedString(string: text, attributes: [.font: font, .tracking: Look.tracking * size]).size().width
    }
}
