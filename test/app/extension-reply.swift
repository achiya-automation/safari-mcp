import Foundation

/// Usage: extension-reply <home> <uid | me> <message as JSON>
/// Prints what the app would answer the extension, reading the token file under <home>.
/// With "home" as the only argument it prints the home folder the app would use.
@main struct Tool {
    static func main() throws {
        let words = CommandLine.arguments
        if words.count == 2, words[1] == "home" { return print(TokenFile.realHome() ?? "") }
        let owner = uid_t(words[2]) ?? getuid()
        let message = try JSONSerialization.jsonObject(with: Data(words[3].utf8), options: .fragmentsAllowed)
        let answer = ExtensionReply.answer(to: message, app: "9.9.9") { TokenFile.read(home: words[1], owner: owner) }
        print(String(decoding: try JSONSerialization.data(withJSONObject: answer, options: .sortedKeys), as: UTF8.self))
    }
}
