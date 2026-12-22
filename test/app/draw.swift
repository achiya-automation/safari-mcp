import AppKit
import SwiftUI

/// Draws the window in every state into PNG files, without building the app: scripts/draw-app.sh.
///
/// Usage: draw <folder> <icon.png> [a part of the names of the states to draw]
@main
struct Draw {
    @MainActor
    static func main() throws {
        NSApplication.shared.setActivationPolicy(.prohibited)
        let folder = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        guard let picture = NSImage(contentsOfFile: CommandLine.arguments[2]) else { fatalError("no icon") }
        let icon = Image(nsImage: asTheSystemHasIt(picture)), only = CommandLine.arguments.dropFirst(3).first
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)

        for language in ["en", "he"] {
            let states = Sample.all(hebrew: language == "he").filter { state in only.map(state.name.contains) ?? true }
            for scheme in [ColorScheme.light, .dark] {
                let style = "\(language)-\(scheme == .light ? "light" : "dark")"
                for state in states {
                    try save(Window(state: state, icon: icon).padding(24), language, scheme, to: folder.appendingPathComponent("\(state.name)-\(style).png"))
                }
                guard only == nil else { continue }
                for (page, first) in stride(from: 0, to: states.count, by: 12).enumerated() {
                    let sheet = Sheet(columns: 4, states: Array(states[first ..< min(first + 12, states.count)]), icon: icon).padding(24)
                    try save(sheet, language, scheme, scale: 1, to: folder.appendingPathComponent("sheet\(page + 1)-\(style).png"))
                }
            }
        }
    }

    /// An app gets the picture of its icon with some air around it and a shadow.
    private static func asTheSystemHasIt(_ picture: NSImage) -> NSImage {
        NSImage(size: NSSize(width: 256, height: 256), flipped: false) { place in
            let shadow = NSShadow()
            shadow.shadowColor = .black.withAlphaComponent(0.3)
            // Both are in the pixels of the picture that comes out, which is half as large.
            shadow.shadowOffset = NSSize(width: 0, height: -1.5)
            shadow.shadowBlurRadius = 4
            shadow.set()
            picture.draw(in: place.insetBy(dx: 25, dy: 25))
            return true
        }
    }

    /// The views are laid out in a window that never comes on the screen, so that the controls of the Mac
    /// are drawn, too.
    @MainActor
    private static func save(_ view: some View, _ language: String, _ scheme: ColorScheme, scale: CGFloat = 2, to file: URL) throws {
        let host = NSHostingView(rootView: view
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(scheme == .light ? Color(white: 0.86) : Color(white: 0.2))
            .environment(\.locale, Locale(identifier: language))
            .environment(\.layoutDirection, language == "he" ? .rightToLeft : .leftToRight)
            .environment(\.controlActiveState, .key))
        let size = CGSize(width: host.fittingSize.width.rounded(.up), height: host.fittingSize.height.rounded(.up))
        let window = Front(contentRect: CGRect(origin: .zero, size: size), styleMask: [.borderless], backing: .buffered, defer: true)
        window.isReleasedWhenClosed = false
        window.appearance = NSAppearance(named: scheme == .light ? .aqua : .darkAqua)
        window.contentView = host
        host.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.02))
        guard let image = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size.width * scale), pixelsHigh: Int(size.height * scale), bitsPerSample: 8,
                                           samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) else { fatalError("no picture") }
        image.size = size
        host.cacheDisplay(in: host.bounds, to: image)
        guard let data = image.representation(using: .png, properties: [:]) else { fatalError("nothing was drawn for \(file.lastPathComponent)") }
        try data.write(to: file)
        window.close()
    }
}

/// Controls are grey in a window that is not the front one, and this one never is.
private final class Front: NSWindow {
    @objc(hasKeyAppearance) func looksActive() -> Bool { true }
}

/// A plain drawing of a window around the real contents.
private struct Window: View {
    let state: Sample
    let icon: Image

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                ForEach([Color(red: 1, green: 0.37, blue: 0.34), Color(red: 1, green: 0.74, blue: 0.18), Color(red: 0.16, green: 0.79, blue: 0.25)], id: \.self) {
                    Circle().fill($0).frame(width: 13, height: 13)
                }
            }
            .padding(.horizontal, 12)
            .frame(height: 32)
            GuideView(page: Guide.page(for: state.facts), icon: icon) { _ in }.environment(\.textScale, state.scale)
        }
        .fixedSize()
        .background {
            RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Color(nsColor: .windowBackgroundColor))
                .shadow(color: .black.opacity(0.25), radius: 12, y: 6)
        }
    }
}

/// Many states on one page, to look them over quickly.
private struct Sheet: View {
    let columns: Int
    let states: [Sample]
    let icon: Image

    var body: some View {
        HStack(alignment: .top, spacing: 28) {
            ForEach(0 ..< columns, id: \.self) { column in
                VStack(alignment: .leading, spacing: 28) {
                    ForEach(Array(states.enumerated()).filter { $0.offset % columns == column }, id: \.offset) { _, state in
                        VStack(alignment: .leading, spacing: 8) {
                            Text(verbatim: state.name).font(.system(size: 15, design: .monospaced)).foregroundStyle(.secondary)
                            Window(state: state, icon: icon)
                        }
                    }
                }
            }
        }
    }
}
