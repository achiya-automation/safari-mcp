import AppKit
import SwiftUI

/// Says what is written in the window, one line of JSON for every page: app-pages.test.mjs.
///
///     pages samples              every state of samples.swift, in English and in Hebrew
///     pages status <language>    one page for every status of Safari MCP on the input
///     pages lines                where the lines begin: {"width": 10, "bits": [{"width": 3, "gap": 1, "canBegin": true}]}
@main
struct WhatItSays {
    @MainActor
    static func main() throws {
        NSApplication.shared.setActivationPolicy(.prohibited)
        let arguments = CommandLine.arguments
        switch arguments[1] {
        case "samples":
            for language in ["en", "he"] {
                for sample in Sample.all(hebrew: language == "he") { try say(page(sample, in: language)) }
            }
        case "status":
            while let line = readLine() {
                let status = try JSONDecoder().decode(ControlStatus.self, from: Data(line.utf8))
                try say(page(Sample(name: "status", facts: Sample.afterwards(status)), in: arguments[2]))
            }
        default:
            while let line = readLine() {
                let given = try JSONDecoder().decode(Lines.self, from: Data(line.utf8))
                try say(Paragraph.lineStarts(given.bits.map(\.bit), within: given.width))
            }
        }
    }

    private static func say(_ answer: some Encodable) throws {
        print(String(decoding: try JSONEncoder().encode(answer), as: UTF8.self))
    }

    private struct Lines: Decodable {
        struct Bit: Decodable {
            var width: CGFloat, gap: CGFloat?, canBegin: Bool?, isFirst: Bool?, isInside: Bool?
            var bit: Paragraph.Bit { .init(width: width, gap: gap ?? 1, canBegin: canBegin ?? true, isFirst: isFirst ?? false, isInside: isInside ?? false) }
        }

        var width: CGFloat, bits: [Bit]
    }

    // MARK: A page

    private struct Answer: Encodable {
        struct Press: Encodable { var act: String, words: String, isMain: Bool, isBusy: Bool }

        var name: String, language: String, moment: String
        /// What VoiceOver says, and what stands on each line: "{Claude} is reading", "[stop it]".
        var spoken: String, lines: [String]
        var presses: [Press], blocks: [String], calls: String?
        /// The widest line as SwiftUI draws it, and the room there is for it.
        var width: CGFloat, room: CGFloat
        /// How high a line is, in parts of its letters.
        var lineHeight: CGFloat
    }

    @MainActor
    private static func page(_ sample: Sample, in language: String) -> Answer {
        let page = Guide.page(for: sample.facts), locale = Locale(identifier: language), isRightToLeft = language == "he"
        guard let sentence = page.sentence else { fatalError("\(sample.name) says nothing") }
        let size = page.sentenceSize * sample.scale, room = Look.contentWidth(scale: sample.scale)
        let paragraph = Paragraph(sentence, size: size, width: room, locale: locale, isRightToLeft: isRightToLeft)
        let lines = Dictionary(grouping: paragraph.items, by: \.line).sorted { $0.key < $1.key }.map { $0.value.map(written).joined() }
        let drawn = NSHostingView(rootView: SentenceView(sentence: sentence, size: page.sentenceSize) { _ in }
            .fixedSize()
            .environment(\.locale, locale)
            .environment(\.layoutDirection, isRightToLeft ? .rightToLeft : .leftToRight)
            .environment(\.textScale, sample.scale)).fittingSize
        var presses = presses(in: sentence, locale)
        for case .sentence(let sentence) in page.blocks { presses += Self.presses(in: sentence, locale) }
        return Answer(name: sample.name, language: language, moment: "\(page.moment)", spoken: sentence.spoken(in: locale), lines: lines,
                      presses: presses, blocks: page.blocks.map { written($0, locale) },
                      calls: page.calls.map { "\($0.state): \($0.words.text(in: locale))" },
                      width: drawn.width, room: room, lineHeight: drawn.height / CGFloat(lines.count) / size)
    }

    private static func presses(in sentence: Sentence, _ locale: Locale) -> [Answer.Press] {
        sentence.parts.compactMap { part in
            guard case .press(let press) = part else { return nil }
            return .init(act: String("\(press.act)".prefix { $0 != "(" }), words: press.words.text(in: locale), isMain: press.isMain, isBusy: press.isBusy)
        }
    }

    private static func written(_ item: Paragraph.Item) -> String {
        let space = item.gap > 0 ? " " : ""
        switch item.kind {
        case .text(let text): return space + String(String.UnicodeScalarView(String(text.characters).unicodeScalars.filter { !("\u{2066}" ... "\u{2069}" ~= $0 || $0 == "\u{200E}" || $0 == "\u{200F}") }))
        case .tag(let name): return space + "{\(name)}"
        case .press(_, let label): return space + "[\(label)]"
        case .tick: return space + "✓"
        }
    }

    private static func written(_ block: Guide.Page.Block, _ locale: Locale) -> String {
        switch block {
        case .picture(let picture): return "picture " + "\(picture)".prefix { $0 != "(" }
        case .advice(let words): return "advice " + words.text(in: locale)
        case .quiet(let words): return "quiet " + words.text(in: locale)
        case .sentence(let sentence): return "sentence " + sentence.spoken(in: locale)
        case .rows(let rows): return "rows " + rows.map { [$0.words.text(in: locale), $0.place, $0.agent?.text(in: locale)].compactMap { $0 }.joined(separator: " · ") }.joined(separator: " / ")
        case .help(let act, let words): return "help \(act) " + words.text(in: locale)
        case .failed: return "failed"
        }
    }
}
