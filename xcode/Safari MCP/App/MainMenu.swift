import AppKit

/// The menu bar: what every Mac app has, and a text size, because the Mac has none that apps follow.
@MainActor
enum MainMenu {
    private static let home = "https://github.com/achiya-automation/safari-mcp"
    /// A menu item does not keep its target alive.
    private static let actions = MenuActions()

    static func make() -> NSMenu {
        let name = "Safari MCP"
        let app = menu(name, [
            item(String(localized: "About \(name)", comment: "Menu item. The variable is the name of the app."), #selector(NSApplication.orderFrontStandardAboutPanel(_:))),
            .separator(),
            item(String(localized: "Hide \(name)", comment: "Menu item: hides this app. The variable is the name of the app."), #selector(NSApplication.hide(_:)), "h"),
            item(String(localized: "Hide Others", comment: "Menu item: hides all other apps."), #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]),
            item(String(localized: "Show All", comment: "Menu item: shows all hidden apps again."), #selector(NSApplication.unhideAllApplications(_:))),
            .separator(),
            item(String(localized: "Quit \(name)", comment: "Menu item. The variable is the name of the app."), #selector(NSApplication.terminate(_:)), "q"),
        ])
        let view = menu(String(localized: "View", comment: "Title of a menu."), [
            item(String(localized: "Bigger Text", comment: "Menu item in the View menu."), #selector(MenuActions.makeTextBigger), "+", on: actions),
            // The same key without Shift, which is what people press.
            hidden(item("", #selector(MenuActions.makeTextBigger), "=", on: actions)),
            item(String(localized: "Smaller Text", comment: "Menu item in the View menu."), #selector(MenuActions.makeTextSmaller), "-", on: actions),
            item(String(localized: "Normal Text Size", comment: "Menu item in the View menu."), #selector(MenuActions.makeTextNormal), "0", on: actions),
        ])
        let window = menu(String(localized: "Window", comment: "Title of a menu."), [
            item(String(localized: "Close", comment: "Menu item in the Window menu: closes the window."), #selector(NSWindow.performClose(_:)), "w"),
            item(String(localized: "Minimize", comment: "Menu item in the Window menu: moves the window into the Dock."), #selector(NSWindow.performMiniaturize(_:)), "m"),
        ])
        let help = menu(String(localized: "Help", comment: "Title of a menu."), [
            link(String(localized: "Safari MCP Help", comment: "Menu item in the Help menu. “Safari MCP” is the name of the app."), home),
            link(String(localized: "Privacy and Security", comment: "Menu item in the Help menu."), home + "/blob/main/docs/safety.md"),
            link(String(localized: "Report a Problem", comment: "Menu item in the Help menu."), home + "/issues"),
        ])
        // macOS adds what belongs there: the open windows, and the search field.
        NSApp.windowsMenu = window
        NSApp.helpMenu = help

        let bar = NSMenu()
        for menu in [app, view, window, help] {
            let place = NSMenuItem(title: menu.title, action: nil, keyEquivalent: "")
            place.submenu = menu
            bar.addItem(place)
        }
        return bar
    }

    private static func menu(_ title: String, _ items: [NSMenuItem]) -> NSMenu {
        let menu = NSMenu(title: title)
        menu.items = items
        return menu
    }

    private static func item(_ title: String, _ action: Selector, _ key: String = "", _ keys: NSEvent.ModifierFlags = .command, on target: AnyObject? = nil) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
        item.keyEquivalentModifierMask = keys
        item.target = target
        return item
    }

    private static func hidden(_ item: NSMenuItem) -> NSMenuItem {
        item.isHidden = true
        item.allowsKeyEquivalentWhenHidden = true
        return item
    }

    private static func link(_ title: String, _ address: String) -> NSMenuItem {
        let link = item(title, #selector(MenuActions.open(_:)), on: actions)
        link.representedObject = URL(string: address)
        return link
    }
}

@MainActor
final class MenuActions: NSObject, NSMenuItemValidation {
    private static let sizes = [0.85, 1, 1.15, 1.3, 1.5, 1.75, 2]

    private var scale: Double {
        get { UserDefaults.standard.object(forKey: GuideWindow.textScale) as? Double ?? 1 }
        set { UserDefaults.standard.set(newValue, forKey: GuideWindow.textScale) }
    }

    private func step(_ direction: Int) {
        let now = Self.sizes.firstIndex { $0 >= scale } ?? 1
        scale = Self.sizes[min(max(now + direction, 0), Self.sizes.count - 1)]
    }

    @objc func makeTextBigger() { step(1) }
    @objc func makeTextSmaller() { step(-1) }
    @objc func makeTextNormal() { scale = 1 }
    @objc func open(_ item: NSMenuItem) { if let address = item.representedObject as? URL { NSWorkspace.shared.open(address) } }

    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        switch item.action {
        case #selector(makeTextBigger): return scale < Self.sizes.last!
        case #selector(makeTextSmaller): return scale > Self.sizes.first!
        case #selector(makeTextNormal): return scale != 1
        default: return true
        }
    }
}
