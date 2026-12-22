import Foundation

/// Usage: background-app <port> <secret> <folder> <yes | no | slow>
///
/// Stands for the app while it runs without a window. The folder holds its memory and its notification center,
/// so a second run finds what the first one left there. The last word is what the person tells macOS about
/// notifications. It prints one line of JSON for everything that happens, and ends when the app would.
/// Lines it understands:
///   press <id> <kind> [done]   the person pressed a notification, or the button below it
///   front <yes | no>           whether macOS has put the app in front, as it does after a press
///   window <open | closed>     the app's own window
///   allow | refuse             the answer to macOS, after "slow"
@main struct Tool {
    @MainActor static func main() async {
        let words = CommandLine.arguments, folder = URL(fileURLWithPath: words[3], isDirectory: true)
        let secret = words[2]
        let feed = ControlFeed(control: ControlClient(ports: [Int(words[1])!], as: "app") { .success(.init(bridge: secret)) })
        let board = PaperBoard(file: folder.appendingPathComponent("board.json"), permission: words[4])
        let memory = folder.appendingPathComponent("memory.json")
        let notices = Notices(feed: feed, board: board, memory: .init(
            read: { (try? JSONDecoder().decode([String].self, from: Data(contentsOf: memory))) ?? [] },
            write: { try! JSONEncoder().encode($0).write(to: memory) }))

        var hasWindow = false, isInFront = true
        notices.isInFront = { isInFront }
        let departure = Departure(after: .milliseconds(500), unless: { hasWindow || notices.isNeeded }) { say(["left": true]); exit(0) }
        notices.onChange = departure.consider
        let following = Task { await feed.follow() }

        do {
            for try await line in FileHandle.standardInput.bytes.lines {
                let words = line.split(separator: " ").map(String.init)
                switch words[0] {
                case "press":
                    let press = Notices.Press(id: words[1], kind: .init(rawValue: words[2])!, isDone: words.last == "done" && words.count > 3)
                    Task { say(["next": String(describing: await notices.carryOut(press))]) }
                case "front": isInFront = words[1] == "yes"
                case "window":
                    hasWindow = words[1] == "open"
                    departure.consider()
                default: board.answer(words[0] == "allow")
                }
            }
        } catch {}
        await following.value
    }
}

@MainActor func say(_ event: [String: Any]) {
    print(String(decoding: try! JSONSerialization.data(withJSONObject: event, options: .sortedKeys), as: UTF8.self))
    fflush(stdout)
}

/// A notification center on paper.
@MainActor final class PaperBoard: NoticeBoard {
    private struct Slip: Codable { var key, kind: String; var at: Double }

    private let file: URL
    private var permission: String
    private var waiting: CheckedContinuation<Bool, Never>?

    init(file: URL, permission: String) {
        self.file = file
        self.permission = permission
    }

    private var slips: [Slip] {
        get { (try? JSONDecoder().decode([Slip].self, from: Data(contentsOf: file))) ?? [] }
        set { try! JSONEncoder().encode(newValue).write(to: file) }
    }

    func mayPost() async -> Bool {
        say(["asked": true])
        if permission == "slow" { return await withCheckedContinuation { waiting = $0 } }
        return permission == "yes"
    }

    func answer(_ isAllowed: Bool) {
        permission = isAllowed ? "yes" : "no"
        waiting?.resume(returning: isAllowed)
        waiting = nil
    }

    func post(_ notice: ControlStatus.Notice) async -> Bool {
        slips.append(Slip(key: notice.key, kind: notice.kind.rawValue, at: Date().timeIntervalSince1970))
        say(["posted": ["key": notice.key, "kind": notice.kind.rawValue, "title": notice.words.title, "text": notice.words.text]])
        return true
    }

    func hanging() async -> [HangingNotice] {
        slips.map { HangingNotice(key: $0.key, kind: .init(rawValue: $0.kind), at: Date(timeIntervalSince1970: $0.at)) }
    }

    func takeBack(_ keys: [String]) {
        slips.removeAll { keys.contains($0.key) }
        say(["tookBack": keys])
    }
}
