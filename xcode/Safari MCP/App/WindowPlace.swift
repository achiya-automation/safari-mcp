import AppKit

/// Where the window stands while the person works in another app.
///
/// Safari's settings open in the middle of the screen. The window goes to the side and stays on top
/// there, so that its lines can be read and followed at the same time.
@MainActor
enum WindowPlace {
    /// Room in the middle that Safari's settings and Claude's window need. On a smaller screen the window
    /// must be allowed to go behind them.
    private static let middle: CGFloat = 860
    private static let margin: CGFloat = 16

    private static var window: NSWindow? { NSApp.windows.first { $0.isVisible && $0.canBecomeMain } }

    static func stepAside() {
        guard let window, let area = window.screen?.visibleFrame else { return }
        let place = place(of: window.frame.size, in: area, isRightToLeft: NSApp.userInterfaceLayoutDirection == .rightToLeft)
        window.level = place.staysOnTop ? .floating : .normal
        window.setFrame(NSRect(origin: place.origin, size: window.frame.size), display: true,
                        animate: !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion)
    }

    /// Nothing has to be done elsewhere any more.
    static func comeBack() { window?.level = .normal }

    static func place(of size: NSSize, in area: NSRect, isRightToLeft: Bool) -> (origin: NSPoint, staysOnTop: Bool) {
        let x = isRightToLeft ? area.minX + margin : area.maxX - size.width - margin
        // A little above the middle, where a new window opens too.
        let y = min(area.maxY - size.height - margin, area.midY - size.height / 2 + area.height * 0.08)
        let isFree = area.width / 2 - middle / 2 >= size.width + margin
        return (NSPoint(x: max(area.minX, x).rounded(), y: max(area.minY, y).rounded()), isFree)
    }
}
