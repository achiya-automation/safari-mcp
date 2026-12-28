import Foundation

/// Usage: control-client <ports, separated by commas> <secret | none> [who asks]
/// Reads one call per line, for example "pause 30", and prints one line of JSON for each: what the app
/// understood, or why there was no answer, and how long it took.
@main struct Tool {
    static func main() async {
        let ports = CommandLine.arguments[1].split(separator: ",").compactMap { Int($0) }
        let secret = CommandLine.arguments[2]
        let client = ControlClient(ports: ports, as: CommandLine.arguments.dropFirst(3).first) {
            if secret == "none" { return .failure(.missing) }
            // "control:<key>" stands for a process that may not read the file and was given only the control key.
            if secret.hasPrefix("control:") { return .success(.init(control: String(secret.dropFirst(8)))) }
            return .success(.init(bridge: secret))
        }
        while let line = readLine() {
            let words = line.split(separator: " ").map(String.init)
            if words == ["alive"] {
                print(#"{"alive":\#(await client.looksAlive())}"#)
                fflush(stdout)
                continue
            }
            guard let call = call(words) else { print(#"{"error":"the test asked for an unknown call"}"#); continue }
            let start = ContinuousClock.now
            var answer: [String: Any]
            do {
                answer = describe(try await client.send(call))
            } catch {
                answer = ["error": String(describing: error)]
            }
            answer["ms"] = Int((ContinuousClock.now - start) / .milliseconds(1))
            print(String(decoding: try! JSONSerialization.data(withJSONObject: answer, options: .sortedKeys), as: UTF8.self))
            fflush(stdout)
        }
    }

    static func call(_ words: [String]) -> ControlClient.Call? {
        switch words.first {
        case "status": return .status
        case "watch": return .watch(rev: Int(words[1])!)
        case "pause": return .pause(minutes: Int(words[1])!)
        case "resume": return .resume
        case "focus": return .focus(on: words[1] == "on")
        case "close": return .closeTabs(all: words[1] == "all")
        case "show-tabs": return .showTabs
        case "show": return .show(id: words[1])
        case "answered": return .answered(id: words[1])
        case "reconnect": return .reconnect
        case "notify": return .notify(.init(rawValue: words[1])!)
        default: return nil
        }
    }

    static func describe(_ status: ControlStatus) -> [String: Any] {
        func orNull(_ value: Any?) -> Any { value ?? NSNull() }
        func milliseconds(_ date: Date?) -> Any { orNull(date.map { Int(($0.timeIntervalSince1970 * 1000).rounded()) }) }
        func object(_ fields: [String: Any]) -> [String: Any] { fields }
        return [
            "rev": status.rev, "state": status.state.rawValue, "agent": orNull(status.agent),
            "paused": orNull(status.paused.map { object(["by": $0.by.rawValue, "until": milliseconds($0.until)]) }),
            "trouble": orNull(status.trouble?.rawValue),
            "asks": status.asks.map { object(["id": $0.id, "what": $0.what, "host": orNull($0.host)]) },
            "jobs": status.jobs.map {
                object(["id": $0.id, "agent": orNull($0.agent), "host": orNull($0.host), "task": orNull($0.task),
                        "doing": orNull($0.doing?.rawValue), "at": milliseconds($0.at)])
            },
            "left": object(["tabs": status.leftTabs, "hosts": status.leftHosts]), "held": status.held,
            "done": status.done.map { object(["task": orNull($0.task), "host": orNull($0.host), "at": milliseconds($0.at)]) },
            "tabs": object(["open": status.openTabs, "idle": status.idleTabs]), "sessions": status.sessions,
            "notify": orNull(status.notify?.rawValue),
            "notices": status.notices.map {
                object(["id": $0.id, "kind": $0.kind.rawValue, "agent": orNull($0.agent), "what": orNull($0.what),
                        "host": orNull($0.host), "since": milliseconds($0.since), "more": $0.more])
            },
        ]
    }
}
