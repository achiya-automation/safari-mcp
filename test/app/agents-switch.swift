import Foundation

/// Usage: agents-switch <port> <secret> [-AppleLanguages (he)]
///
/// What the switch in Control Center says and does, without Control Center. It answers every line with one line of
/// JSON: "look" is macOS asking for the state, "off" and "on" are presses. After "follow" it listens the way the
/// app does and says each time that the switch has to be drawn anew.
@main
struct Driver {
    @MainActor static func main() async {
        let words = CommandLine.arguments, port = Int(words[1])!, secret = words[2]
        let keys: @Sendable () -> Result<ControlClient.Keys, TokenFile.Problem> = {
            secret == "none" ? .failure(.missing) : secret == "closed" ? .failure(.unreadable) : .success(.init(bridge: secret))
        }
        let control = ControlClient(ports: [port], as: "switch", keys: keys)
        let feed = ControlFeed(control: ControlClient(ports: [port], as: "app", keys: keys))
        // The person looks at the app's window, so it hears everything at once.
        feed.isWatched = true

        // Reading waits, and nothing else may wait with it.
        let (lines, next) = AsyncStream.makeStream(of: String.self)
        Thread.detachNewThread { while let line = readLine() { next.yield(line) }; next.finish() }
        for await line in lines {
            switch line {
            case "look":
                let now = await AgentsSwitch.now(control)
                say(["on": now.isOn, "shows": text(now.words(whenOn: now.isOn)), "pressed": text(now.words(whenOn: !now.isOn))])
            case "follow":
                feed.keepInStep { say(["redraw": true]) }
                Task { await feed.follow() }
            default:
                do {
                    try await AgentsSwitch.turn(on: line == "on", control)
                    say(["done": true])
                } catch {
                    say(["failed": text((error as! SwitchFailure).localizedStringResource)])
                }
            }
        }
    }

    private static func text(_ words: LocalizedStringResource) -> String { String(localized: words) }

    private static func say(_ event: [String: Any]) {
        print(String(decoding: try! JSONSerialization.data(withJSONObject: event, options: .sortedKeys), as: UTF8.self))
        fflush(stdout)
    }
}
