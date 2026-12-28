import AppKit
import SafariServices

/// Safari itself, as an app on this Mac.
@MainActor
enum SafariApp {
    static let id = "com.apple.Safari"

    static var location: URL? { NSWorkspace.shared.urlForApplication(withBundleIdentifier: id) }

    static var isTooOld: Bool {
        guard let location, let version = Bundle(url: location)?.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String else { return false }
        return Guide.isTooOld(safari: version)
    }

    // Safari answers these two on a thread of its own, although its header promises the main one for the
    // first. A closure written in the place of the argument would take over that promise, and Swift stops an
    // app when such a promise is broken. So the closures get a type that promises nothing.

    /// Whether the extension is on in Safari's settings. Nil when Safari does not know it.
    nonisolated static func isExtensionOn(_ id: String) async -> Bool? {
        await withCheckedContinuation { wait in
            let answer: @Sendable (SFSafariExtensionState?, (any Error)?) -> Void = { state, _ in wait.resume(returning: state?.isEnabled) }
            SFSafariExtensionManager.getStateOfSafariExtension(withIdentifier: id, completionHandler: answer)
        }
    }

    /// Opens the list of extensions in Safari's settings, with this one selected.
    nonisolated static func showSettings(of extensionID: String) async -> Bool {
        await withCheckedContinuation { wait in
            let answer: @Sendable ((any Error)?) -> Void = { wait.resume(returning: $0 == nil) }
            SFSafariApplication.showPreferencesForExtension(withIdentifier: extensionID, completionHandler: answer)
        }
    }

    /// The person pressed something that ends in Safari. macOS lets another app come to the front only when
    /// the one they are in steps back for it, and by the time the page is ready that would be too late.
    static func isNext() {
        if #available(macOS 14.0, *) { NSApp.yieldActivation(toApplicationWithBundleIdentifier: id) }
    }

    /// Its windows stay in their order, so the page that was just brought forward is the one in front.
    static func comeForward() {
        _ = NSRunningApplication.runningApplications(withBundleIdentifier: id).first?.comeForward()
    }
}

extension NSRunningApplication {
    /// Gives this other app the place in front. macOS asks the one that is there to step back for it first.
    @MainActor func comeForward() -> Bool {
        guard #available(macOS 14.0, *) else { return activate() }
        NSApp.yieldActivation(to: self)
        return activate(from: .current)
    }
}
