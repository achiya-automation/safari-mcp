import AppKit
import SwiftUI

/// Every colour, size and shape of the window. The button in Safari's toolbar opens a panel with the same
/// ones (extension/popup/popup.css), so the two change together.
///
/// Orange is the agent and black is the person, as on the page where the agent's pointer works. Nothing
/// else has a colour, also not the one the person chose for their Mac.
enum Look {
    // MARK: Sizes

    /// Bigger text gets a wider window, so that a sentence does not become a column of single words.
    static func width(scale: CGFloat) -> CGFloat { 460 * (1 + (max(1, scale) - 1) * 0.6) }
    static func contentWidth(scale: CGFloat) -> CGFloat { width(scale: scale) - 2 * margin }
    static let margin: CGFloat = 28
    /// The icon as people see it, and the picture of it, which has air for its shadow on every side.
    static let iconSize: CGFloat = 52, iconPicture: CGFloat = iconSize / 0.805

    /// The sentence of the steps, and the one that says what is going on.
    static let largest: CGFloat = 28, large: CGFloat = 24
    /// What to do in the other window, and the quiet lines below a sentence.
    static let body: CGFloat = 15, line: CGFloat = 16

    // MARK: Colours

    static let agent = colour(light: 0xD04500, dark: 0xFF8A50, lightInContrast: 0xA83800)
    static let onAgent = colour(light: 0xFFFFFF, dark: 0x1D1D1F)
    static let you = colour(light: 0x1D1D1F, dark: 0xF5F5F7)
    static let onYou = colour(light: 0xFFFFFF, dark: 0x1D1D1F)
    /// Softer than the main text and still about 6 to 1 on the window. With "Increase contrast" it is the main text.
    static let quiet = Color(nsColor: NSColor(name: nil) { appearance in
        let (isDark, isStrong) = kind(of: appearance)
        return isStrong ? .labelColor : NSColor(white: isDark ? 1 : 0, alpha: 0.65)
    })
    /// The switch belongs to the person. Its knob is white, so on a dark window it is grey and not white.
    static let switchedOn = colour(light: 0x1D1D1F, dark: 0x8E8E93)
    static let hover = Color.primary.opacity(0.07)
    static let pressed = Color.primary.opacity(0.12)

    /// The picture of a step: its ground, the window on it, and the lines that stand for text.
    static let ground = colour(light: 0xECECEF, dark: 0x3A3A3D)
    static let paper = colour(light: 0xFFFFFF, dark: 0x1F1F21)
    static let scribble = colour(light: 0xDFDFE3, dark: 0x48484C)

    private static func colour(light: Int, dark: Int, lightInContrast: Int? = nil) -> Color {
        Color(nsColor: NSColor(name: nil) { appearance in
            let (isDark, isStrong) = kind(of: appearance)
            let code = isDark ? dark : isStrong ? lightInContrast ?? light : light
            return NSColor(srgbRed: CGFloat(code >> 16 & 0xFF) / 255, green: CGFloat(code >> 8 & 0xFF) / 255, blue: CGFloat(code & 0xFF) / 255, alpha: 1)
        })
    }

    private static func kind(of appearance: NSAppearance) -> (isDark: Bool, isStrong: Bool) {
        switch appearance.bestMatch(from: [.aqua, .darkAqua, .accessibilityHighContrastAqua, .accessibilityHighContrastDarkAqua]) {
        case .darkAqua?: return (true, false)
        case .accessibilityHighContrastAqua?: return (false, true)
        case .accessibilityHighContrastDarkAqua?: return (true, true)
        default: return (false, false)
        }
    }

    // MARK: Letters

    /// The letters of a sentence stand a little closer than usual, in parts of their size.
    static let tracking: CGFloat = -0.01

    /// The system's own font. The strong one is between its semibold and its bold, which have fixed weights,
    /// so it is asked for by number.
    static func font(_ size: CGFloat, isStrong: Bool) -> NSFont {
        guard isStrong else { return .systemFont(ofSize: size) }
        let semibold = NSFont.systemFont(ofSize: size, weight: .semibold), weight = 0x7767_6874 // "wght"
        let descriptor = semibold.fontDescriptor.addingAttributes([.init(rawValue: kCTFontVariationAttribute as String): [weight: 650]])
        return NSFont(descriptor: descriptor, size: size) ?? semibold
    }

    // MARK: Movement

    /// Things move only as an answer to something that happened. Nothing repeats, and with less motion
    /// nothing moves at all.
    static let fade = Animation.easeOut(duration: 0.18)
    static let arrive = Animation.timingCurve(0.2, 0.8, 0.3, 1, duration: 0.32)
}

extension EnvironmentValues {
    /// The Mac has no text size for apps to follow, so the View menu has Bigger and Smaller.
    @Entry var textScale: CGFloat = 1
}

// MARK: - The two hands

/// Somebody's hand: orange for the agent, black for the person. It points up and to the left in every
/// language, as the pointer of the Mac does.
struct Pointer: Shape {
    func path(in rect: CGRect) -> Path {
        let scale = min(rect.width / 12.4, rect.height / 18.9)
        let corners: [(CGFloat, CGFloat)] = [(0, 0), (0, 16.4), (3.8, 12.8), (6.4, 18.9), (9.4, 17.6), (6.8, 11.7), (12.4, 11.7)]
        return Path { path in
            path.addLines(corners.map { CGPoint(x: rect.minX + $0.0 * scale, y: rect.minY + $0.1 * scale) })
            path.closeSubpath()
        }
    }
}

/// The pointer beside the agent's name in a sentence. Its corners are round because its edge is drawn along.
struct SmallPointer: View {
    let size: CGFloat

    var body: some View {
        let unit = size * 0.9 / 20.9
        ZStack {
            Pointer().fill(Look.agent)
            Pointer().stroke(Look.agent, style: StrokeStyle(lineWidth: 1.6 * unit, lineJoin: .round))
        }
        .frame(width: 12.4 * unit, height: 18.9 * unit)
        .padding(unit)
        .environment(\.layoutDirection, .leftToRight)
    }
}

/// Three round corners and a small one, which is where the pointer is.
struct TagShape: InsettableShape {
    var small: CGFloat, round: CGFloat
    var inset: CGFloat = 0

    func path(in rect: CGRect) -> Path {
        let rect = rect.insetBy(dx: inset, dy: inset)
        let small = max(0, small - inset), round = max(0, min(round - inset, rect.height / 2))
        return Path { path in
            path.move(to: CGPoint(x: rect.minX + small, y: rect.minY))
            path.addArc(tangent1End: CGPoint(x: rect.maxX, y: rect.minY), tangent2End: CGPoint(x: rect.maxX, y: rect.maxY), radius: round)
            path.addArc(tangent1End: CGPoint(x: rect.maxX, y: rect.maxY), tangent2End: CGPoint(x: rect.minX, y: rect.maxY), radius: round)
            path.addArc(tangent1End: CGPoint(x: rect.minX, y: rect.maxY), tangent2End: CGPoint(x: rect.minX, y: rect.minY), radius: round)
            path.addArc(tangent1End: CGPoint(x: rect.minX, y: rect.minY), tangent2End: CGPoint(x: rect.maxX, y: rect.minY), radius: small)
            path.closeSubpath()
        }
    }

    func inset(by amount: CGFloat) -> TagShape {
        var shape = self
        shape.inset += amount
        return shape
    }
}
