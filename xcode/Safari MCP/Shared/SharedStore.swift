import Foundation

/// The few things the app and its small helpers leave for each other, in the folder that macOS keeps for
/// one developer's apps. Every process here lives in its own sandbox, so this is the only place they share.
///
/// The bridge secret is never written here. What is, is the control key made from it: enough to pause
/// the agents, useless for driving Safari. It is a spare for a helper that macOS does not let read the
/// secret's own file.
///
/// Everything is best effort. A folder that cannot be used means "nothing was left", never an error.
struct SharedStore: Sendable {
    enum Item: String, CaseIterable {
        case controlKey = "control-key"
        /// What the extension last said about the websites: see allowsSites.
        case allowedSites = "allowed-sites"
    }

    let folder: URL?

    static let shared = SharedStore(group: Bundle.main.object(forInfoDictionaryKey: "SafariMCPAppGroup") as? String)

    init(folder: URL?) { self.folder = folder }

    /// The name starts with the developer's team. A build without a team has nothing to share, and asking
    /// for the folder anyway could make macOS ask the person about "data from other apps".
    init(group: String?) {
        guard let group, let team = group.split(separator: ".").first, team.count == 10, group.hasPrefix(team + ".") else {
            self.init(folder: nil)
            return
        }
        self.init(folder: FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group))
    }

    func read(_ item: Item) -> String? {
        guard let file = folder?.appendingPathComponent(item.rawValue), let text = try? String(contentsOf: file, encoding: .utf8) else { return nil }
        return item == .controlKey && !TokenFile.isToken(text) ? nil : text
    }

    /// Whether Safari lets the extension work on every website, as the extension last reported it. A "yes"
    /// counts for one version of the app only, because Safari forgets it when the app is replaced.
    func allowsSites(in version: String) -> Bool? {
        guard let said = read(.allowedSites) else { return nil }
        return said == "no" ? false : said == version ? true : nil
    }

    func remember(allowsSites: Bool, in version: String) { write(allowsSites ? version : "no", to: .allowedSites) }

    /// Writes only a change, so that a message from the extension does not touch the disk each time.
    func write(_ text: String?, to item: Item) {
        guard let file = folder?.appendingPathComponent(item.rawValue), read(item) != text else { return }
        guard let text else { return (try? FileManager.default.removeItem(at: file)) ?? () }
        // Private from its first moment: created with its mode, then moved into place.
        let draft = file.appendingPathExtension(UUID().uuidString)
        guard FileManager.default.createFile(atPath: draft.path, contents: Data(text.utf8), attributes: [.posixPermissions: 0o600]) else { return }
        if rename(draft.path, file.path) != 0 { try? FileManager.default.removeItem(at: draft) }
    }
}

extension ControlClient.Keys {
    /// The secret's own file first. When macOS does not let this process open it, the spare key.
    static func find(token: Result<String, TokenFile.Problem> = TokenFile.read(), store: SharedStore = .shared) -> Result<Self, TokenFile.Problem> {
        switch token {
        case .success(let bridge):
            return .success(Self(bridge: bridge))
        case .failure(let problem):
            // A missing file means that Safari MCP is not set up here, whatever was left from before.
            guard problem == .unreadable, let spare = store.read(.controlKey) else { return .failure(problem) }
            return .success(Self(control: spare))
        }
    }
}
