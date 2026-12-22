import SafariServices
import WidgetKit

/// Safari starts this small helper when a page of our own extension asks its app something. Websites
/// cannot reach it.
///
/// Nothing in here writes to a log: an answer can hold the secret, and other programs can read logs.
final class SafariWebExtensionHandler: NSObject, NSExtensionRequestHandling {
    func beginRequest(with context: NSExtensionContext) {
        let message = (context.inputItems.first as? NSExtensionItem)?.userInfo?[SFExtensionMessageKey]
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
        var token: String?
        let answer = ExtensionReply.answer(to: message, app: version) {
            let found = TokenFile.read()
            token = try? found.get()
            return found
        }

        let reply = NSExtensionItem()
        reply.userInfo = [SFExtensionMessageKey: answer]
        context.completeRequest(returningItems: [reply])

        // The extension waits two seconds at most, so everything else comes after the answer.
        if let token { SharedStore.shared.write(ControlClient.Keys(bridge: token).control, to: .controlKey) }
        guard ExtensionReply.question(in: message) == .status else { return }
        if let sites = ExtensionReply.sites(in: message) { SharedStore.shared.write(sites ? version : nil, to: .allowedSites) }
        // The extension asks for the status when something changed. That is the moment for the switch in
        // Control Center to look again.
        if #available(macOS 26.0, *) { ControlCenter.shared.reloadControls(ofKind: AgentsControlKind.name) }
    }
}
