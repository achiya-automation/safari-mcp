import Foundation

/// What the extension may ask its own app, and what it gets back. Two questions, no actions.
///
///     { "v": 1, "type": "bridge-token" }  →  { "ok": true, "token": "<64 hex>" }
///                                            { "ok": false, "why": "missing | unreadable | not_private" }
///     { "v": 1, "type": "status" }        →  { "ok": true, "app": "<version>", "enabled": true }
///
/// A status question may also carry `"sites": true | false`: whether Safari lets the extension work on
/// every website. The app cannot find that out by itself, and its first step waits for it.
///
/// Foundation only, so that a command-line test can compile this file by itself.
enum ExtensionReply {
    enum Question: String {
        case bridgeToken = "bridge-token"
        case status
    }

    static func question(in message: Any?) -> Question? {
        guard let message = message as? [String: Any], message["v"] as? Int == 1, let type = message["type"] as? String else { return nil }
        return Question(rawValue: type)
    }

    static func sites(in message: Any?) -> Bool? {
        guard question(in: message) == .status, let sites = (message as? [String: Any])?["sites"] as? NSNumber,
              CFGetTypeID(sites) == CFBooleanGetTypeID() else { return nil }
        return sites.boolValue
    }

    static func answer(to message: Any?, app version: String, token: () -> Result<String, TokenFile.Problem>) -> [String: Any] {
        switch question(in: message) {
        case .bridgeToken:
            switch token() {
            case .success(let token): return ["ok": true, "token": token]
            case .failure(let problem): return ["ok": false, "why": problem.rawValue]
            }
        case .status:
            // The answer itself is the proof: Safari runs this code only while the extension is on.
            return ["ok": true, "app": version, "enabled": true]
        case nil:
            // Always an answer, because the extension waits for one. A newer extension may ask
            // something this version does not know.
            return ["ok": false, "why": "unknown"]
        }
    }
}
