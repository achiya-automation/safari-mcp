import AppKit

/// The Claude app on this Mac: whether it is here, whether it is open, and how it gets connected.
enum ClaudeApp {
    static let id = "com.anthropic.claudefordesktop"

    @MainActor static var location: URL? { NSWorkspace.shared.urlForApplication(withBundleIdentifier: id) }

    /// When it was opened. Nil while it is closed.
    @MainActor static var openedAt: Date? {
        NSRunningApplication.runningApplications(withBundleIdentifier: id).first.map { $0.launchDate ?? .distantPast }
    }

    /// Brings it to the front when it is the agent of this name, and open. The same agent can also run in a
    /// terminal, which nobody can find from here.
    @MainActor static func comeForward(as agent: String?) -> Bool {
        guard agent?.lowercased() == "claude", let claude = NSRunningApplication.runningApplications(withBundleIdentifier: id).first else { return false }
        if #available(macOS 14.0, *) { return claude.activate(from: .current) } else { return claude.activate() }
    }

    /// A new conversation with a first question written in it. Claude waits for the person to send it.
    static func ask(_ question: String) -> URL? {
        var address = URLComponents()
        address.scheme = "claude"
        address.host = "claude.ai"
        address.path = "/new"
        address.queryItems = [URLQueryItem(name: "q", value: question)]
        return address.url
    }

    /// Fetches the small file that connects Claude to Safari. Claude opens it, shows what it is and asks
    /// before it installs anything.
    ///
    /// It always comes from the latest release: a copy inside the app would be as old as the app itself.
    static func connector() async throws -> URL {
        struct NotTheFile: Error {}
        let address = URL(string: "https://github.com/achiya-automation/safari-mcp/releases/latest/download/safari-mcp.mcpb")!
        let settings = URLSessionConfiguration.ephemeral
        settings.timeoutIntervalForRequest = 15
        settings.timeoutIntervalForResource = 90
        let session = URLSession(configuration: settings)
        defer { session.finishTasksAndInvalidate() }

        let (download, response) = try await session.download(from: address)
        guard (response as? HTTPURLResponse)?.statusCode == 200, isArchive(download) else { throw NotTheFile() }
        // Claude knows the file by its name, and an older copy must not be in the way.
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let file = folder.appendingPathComponent(address.lastPathComponent)
        try FileManager.default.moveItem(at: download, to: file)
        return file
    }

    /// A page that says "sign in to this network" also arrives with a 200.
    static func isArchive(_ file: URL) -> Bool {
        guard let handle = try? FileHandle(forReadingFrom: file) else { return false }
        defer { try? handle.close() }
        return (try? handle.read(upToCount: 4)) == Data([0x50, 0x4B, 0x03, 0x04])
    }
}
