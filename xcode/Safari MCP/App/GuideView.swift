import SwiftUI

/// Everything inside the window. Values go in, the person's choice comes out.
struct GuideView: View {
    @Environment(\.textScale) private var scale
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let screen: Guide.Screen
    let icon: Image
    let perform: (Guide.Act) -> Void

    var body: some View {
        ZStack(alignment: .topLeading) {
            switch screen {
            case .moment: Color.clear.frame(height: 120)
            case .blocked(let blocker): BlockedView(blocker: blocker, icon: icon, perform: perform)
            case .steps(let steps): StepsView(steps: steps, icon: icon, perform: perform)
            case .now(let now): NowView(now: now, perform: perform)
            }
        }
        .padding(Look.margin)
        .frame(width: Look.width(scale: scale), alignment: .topLeading)
        .animation(Look.change(reduceMotion: reduceMotion), value: screen)
    }
}
