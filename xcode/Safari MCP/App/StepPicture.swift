import SwiftUI

/// The picture of a step: the window the person will see next, with their pointer on what to press there.
/// It is drawn, because a photograph would be out of date with the next version of Safari, and in one
/// language only.
struct StepPicture: View {
    @Environment(\.locale) private var locale
    let picture: Guide.Picture

    var body: some View {
        ZStack(alignment: .top) {
            Look.ground
            VStack(alignment: .leading, spacing: 0) { inside }
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(Color.primary)
                .padding(18)
                .frame(width: 250, height: 200, alignment: .topLeading)
                .background {
                    RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Look.paper).shadow(color: .black.opacity(0.14), radius: 9, y: 4)
                }
                .padding(.top, 30)
        }
        // The window goes on below the edge of the picture.
        .frame(height: 170, alignment: .top)
        .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
        // What it shows is written below it.
        .accessibilityHidden(true)
    }

    @ViewBuilder
    private var inside: some View {
        switch picture {
        case .tickBox:
            HStack(spacing: 9) { Box(isTicked: false).hand(Look.you).zIndex(1); Text(verbatim: "Safari MCP") }.zIndex(1)
            Scribble(width: 176).padding(.top, 14)
            Scribble(width: 132).padding(.top, 13)
        case .websites:
            HStack(spacing: 9) { Box(isTicked: true); Text(verbatim: "Safari MCP") }
            Scribble(width: 150).padding(.top, 14)
            Text("Always Allow on Every Website", comment: "The button in Safari’s settings, in Safari’s own words. It is part of a small drawing of that window.")
                .font(.system(size: 11.5, weight: .medium))
                .lineLimit(1)
                .minimumScaleFactor(0.7)
                .padding(.horizontal, 10)
                .padding(.vertical, 5)
                .background { RoundedRectangle(cornerRadius: 7, style: .continuous).strokeBorder(Look.you, lineWidth: 1.2) }
                .hand(Look.you, at: .init(x: 0.88, y: 0.76))
                .padding(.top, 14)
        case .install:
            Text("Claude", comment: "The name of the AI agent.")
            Scribble(width: 120).padding(.top, 15)
            Text(verbatim: "Install")
                .font(.system(size: 12.5, weight: .semibold))
                .foregroundStyle(Look.onYou)
                .padding(.horizontal, 14)
                .padding(.vertical, 6)
                .background(Look.you, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                .hand(Look.you, at: .init(x: 0.8, y: 0.74))
                .padding(.top, 15)
                .frame(maxWidth: .infinity, alignment: .leading)
                // It is not in the page yet, so it is only an outline.
                .hand(Look.agent, isHollow: true, at: .init(x: 0.78, y: 0))
        case .together(let name):
            Scribble(width: 150)
            Scribble(width: 206).padding(.top, 13)
            Scribble(width: 176).padding(.top, 13)
            Scribble(width: 96).padding(.top, 13)
                .frame(maxWidth: .infinity, alignment: .leading)
                .hand(Look.agent, name: name.text(in: locale), at: .init(x: 0.36, y: -3.6))
                .hand(Look.you, at: .init(x: 0.82, y: 1.4))
        }
    }
}

/// A line of text that nobody has to read.
private struct Scribble: View {
    let width: CGFloat

    var body: some View { Capsule().fill(Look.scribble).frame(width: width, height: 7) }
}

private struct Box: View {
    let isTicked: Bool

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 6, style: .continuous)
        ZStack {
            if isTicked {
                shape.fill(Look.you)
                Image(systemName: "checkmark").font(.system(size: 11, weight: .bold)).foregroundStyle(Look.onYou)
            } else {
                shape.strokeBorder(Look.quiet, lineWidth: 1.5)
            }
        }
        .frame(width: 20, height: 20)
    }
}

// MARK: - The hands on it

/// A pointer as large as the one on a page, and with a name as the one of the agent there. A line in the
/// colour of the paper keeps it apart from what is below.
private struct Hand: View {
    let colour: Color
    let isHollow: Bool
    let name: String?

    var body: some View {
        let unit: CGFloat = 1.702, pointer = Pointer()
        ZStack(alignment: .topLeading) {
            if let name {
                Text(verbatim: name)
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(Look.onAgent)
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .frame(maxWidth: 96)
                    .fixedSize(horizontal: true, vertical: false)
                    .padding(.init(top: 4, leading: 10, bottom: 5, trailing: 10))
                    .background(colour, in: TagShape(small: 5, round: 12))
                    .padding(1.5)
                    .background(Look.paper, in: TagShape(small: 6, round: 13.5))
                    .padding(.leading, 16)
                    .padding(.top, 24)
            }
            ZStack {
                if isHollow {
                    pointer.stroke(colour, style: StrokeStyle(lineWidth: 1.8 * unit, lineJoin: .round))
                    pointer.fill(Look.paper)
                } else {
                    pointer.stroke(Look.paper, style: StrokeStyle(lineWidth: 2.4 * unit, lineJoin: .round))
                    pointer.fill(colour)
                }
            }
            .frame(width: 12.4 * unit, height: 18.9 * unit)
        }
        .fixedSize()
        .compositingGroup()
        .shadow(color: .black.opacity(0.2), radius: 3, y: 2)
    }
}

private extension View {
    /// Lays a pointer over it. Its tip is at the point, counted from the side where the language begins.
    func hand(_ colour: Color, isHollow: Bool = false, name: String? = nil, at point: UnitPoint = .center) -> some View {
        modifier(UnderHand(hand: Hand(colour: colour, isHollow: isHollow, name: name), point: point))
    }
}

private struct UnderHand: ViewModifier {
    @Environment(\.layoutDirection) private var direction
    let hand: Hand
    let point: UnitPoint

    func body(content: Content) -> some View {
        content.overlay {
            GeometryReader { space in
                hand.offset(x: (direction == .rightToLeft ? 1 - point.x : point.x) * space.size.width, y: point.y * space.size.height)
            }
            // A pointer points to the same side in every language.
            .environment(\.layoutDirection, .leftToRight)
        }
    }
}
