import Foundation

/// Usage: shared-store <folder | none> <command> [words]
///   read <item>, write <item> <text>, clear <item>
///   keys <token | missing | unreadable | not_private>   which key a helper would use
///   group <name>                                        whether that name gives it a folder at all
///   sites <message as JSON>                             what a message says about the websites
///   remember <true | false> <version>, allows <version> what the extension last reported about them
@main struct Tool {
    static func main() throws {
        let words = Array(CommandLine.arguments.dropFirst())
        let store = SharedStore(folder: words[0] == "none" ? nil : URL(fileURLWithPath: words[0], isDirectory: true))
        switch words[1] {
        case "read": print(store.read(.init(rawValue: words[2])!) ?? "-")
        case "write": store.write(words[3], to: .init(rawValue: words[2])!)
        case "clear": store.write(nil, to: .init(rawValue: words[2])!)
        case "keys":
            let token: Result<String, TokenFile.Problem> = TokenFile.Problem(rawValue: words[2]).map { .failure($0) } ?? .success(words[2])
            switch ControlClient.Keys.find(token: token, store: store) {
            case .success(let keys): print(keys.bridge == nil ? "spare" : "own", keys.control)
            case .failure(let problem): print(problem.rawValue)
            }
        case "group": print(SharedStore(group: words[2]).folder == nil ? "none" : "folder")
        case "sites":
            let message = try JSONSerialization.jsonObject(with: Data(words[2].utf8), options: .fragmentsAllowed)
            print(ExtensionReply.sites(in: message).map(String.init) ?? "-")
        case "remember": store.remember(allowsSites: words[2] == "true", in: words[3])
        case "allows": print(store.allowsSites(in: words[2]).map(String.init) ?? "-")
        default: exit(64)
        }
    }
}
