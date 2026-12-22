import Foundation

/// The one secret on this Mac that Safari MCP and its extension share: 64 hex characters in a file
/// that only its owner can read. The Node side writes it; everything here only reads it.
///
/// Foundation only, so that a command-line test can compile this file by itself.
enum TokenFile {
    /// Why there is no token to hand out. The raw values are what the extension gets to see.
    enum Problem: String, Error, Equatable, Sendable {
        /// Safari MCP has never run for this person.
        case missing
        /// The file is there, but it cannot be opened, or what it holds is not a token.
        case unreadable
        /// The file is a link, belongs to somebody else, or other people can read it.
        case notPrivate = "not_private"
    }

    static let name = ".safari-mcp-bridge-token"

    /// Reads the token of `user` from their real home folder.
    static func read(home: String? = realHome(), owner user: uid_t = getuid()) -> Result<String, Problem> {
        guard let home else { return .failure(.unreadable) }

        // Checks and content must come from the same file, so everything below asks the open file and
        // never the path again. A link in this place would let another program choose what we hand out
        // (O_NOFOLLOW), and a pipe in this place would hold us forever (O_NONBLOCK).
        let file = open(home + "/" + name, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
        guard file >= 0 else {
            switch errno {
            case ENOENT: return .failure(.missing)
            case ELOOP: return .failure(.notPrivate)
            default: return .failure(.unreadable)
            }
        }
        defer { close(file) }

        var about = stat()
        guard fstat(file, &about) == 0, about.st_mode & S_IFMT == S_IFREG else { return .failure(.unreadable) }
        guard about.st_uid == user, about.st_mode & 0o7777 == 0o600 else { return .failure(.notPrivate) }

        // Room for the token and a line end. A longer file is something else.
        var bytes = [UInt8](repeating: 0, count: 80)
        let count = Darwin.read(file, &bytes, bytes.count)
        guard count > 0, count < bytes.count else { return .failure(.unreadable) }
        let text = String(decoding: bytes[..<count], as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
        return isToken(text) ? .success(text) : .failure(.unreadable)
    }

    static func isToken(_ text: String) -> Bool {
        text.utf8.count == 64 && text.utf8.allSatisfy { (0x30...0x39).contains($0) || (0x61...0x66).contains($0) }
    }

    /// The person's own home folder. Inside the app sandbox the usual calls answer with the app's
    /// private container, where the Node side never writes.
    static func realHome(of user: uid_t = getuid()) -> String? {
        var entry = passwd()
        var found: UnsafeMutablePointer<passwd>?
        var names = [CChar](repeating: 0, count: 4096)
        guard getpwuid_r(user, &entry, &names, names.count, &found) == 0, found != nil, let folder = entry.pw_dir else { return nil }
        return String(cString: folder)
    }
}
