import CryptoKit
import Foundation

/// The narrow local channel through which a person stops and continues the agents, seen from this side.
///
/// Safari MCP runs outside the app, listens on this Mac only, and takes one of four ports. Any program
/// can listen on those ports, so nothing is asked of a listener before it has proved that it holds the
/// same secret, and every request is signed instead of carrying a key. The rules are the ones of
/// bridge-challenge.js, with a key of their own: whoever holds the control key can pause the agents,
/// and cannot drive Safari.
///
/// Foundation and CryptoKit only, so that a command-line test can compile this file by itself.
actor ControlClient {
    /// Everything the channel can do. There is no free text in it on purpose.
    enum Call: Equatable, Sendable {
        case status
        /// Answers when something a person could see has changed since `rev`, or after about 25 seconds.
        case watch(rev: Int)
        /// Zero minutes means "until resumed". The other side accepts 0, 30, 60 and 120.
        case pause(minutes: Int)
        case resume
        case focus(on: Bool)
        case closeTabs(all: Bool)
        case showTabs
        /// Brings the page of one job or question to the front.
        case show(id: String)
        /// The person did what the agent was waiting for.
        case answered(id: String)
        case reconnect
        case notify(ControlStatus.Notify)

        var method: String {
            switch self {
            case .status, .watch: return "GET"
            default: return "POST"
            }
        }

        var path: String {
            let base = "/control/v1/"
            switch self {
            case .status: return base + "status"
            case .watch(let rev): return base + "watch/\(rev)"
            case .pause(let minutes): return base + "pause/\(minutes)"
            case .resume: return base + "resume"
            case .focus(let on): return base + "focus/" + (on ? "on" : "off")
            case .closeTabs(let all): return base + "close-tabs/" + (all ? "all" : "idle")
            case .showTabs: return base + "show-tabs"
            case .show(let id): return base + "show/" + id
            case .answered(let id): return base + "ask/" + id + "/done"
            case .reconnect: return base + "reconnect"
            case .notify(let which): return base + "notify/" + which.rawValue
            }
        }

        /// A person waits for the answer, so nearly everything ends within two seconds. A watch is held open,
        /// and Safari may have to wake up before it can show or close a page.
        var limit: Duration {
            switch self {
            case .watch: return .seconds(29)
            case .show, .showTabs: return .seconds(22)
            case .closeTabs: return .seconds(38)
            default: return .seconds(2)
            }
        }
    }

    enum Failure: Error, Equatable, Sendable {
        /// There is no secret to prove anything with: Safari MCP has not run here, or its file is not usable.
        case noKey(TokenFile.Problem)
        /// Nobody on the four ports proved to be Safari MCP.
        case notRunning
        /// Safari MCP runs, but it is from before this channel existed.
        case older
        /// Safari MCP answered with this HTTP status instead of doing it.
        case refused(Int)
    }

    /// The control key, and the secret it comes from when this process may read it.
    struct Keys: Sendable {
        var control: String
        var bridge: String?

        init(bridge: String) {
            self.bridge = bridge
            control = Proof.controlKey(from: bridge)
        }

        init(control: String) { self.control = control }
    }

    static let ports = [9224, 9228, 9232, 9236]

    /// A listener that proved itself, and what it wants to see on every request.
    private struct Line {
        let port: Int
        let nonce: String
        let worker: String
        let since = ContinuousClock.now
        /// The other side forgets a nonce after ten minutes.
        var isFresh: Bool { ContinuousClock.now - since < .seconds(8 * 60) }
    }

    private let ports: [Int]
    /// Who asks. Safari MCP starts the app when there is something to tell the person, and does not when it
    /// sees the app listening already.
    private let name: String?
    private let keys: @Sendable () -> Result<Keys, TokenFile.Problem>
    private let http = LocalHTTP()
    private var line: Line?
    /// Whether this process has reached Safari MCP before.
    private var hasFound = false

    init(ports: [Int] = ControlClient.ports, as name: String? = nil,
         keys: @escaping @Sendable () -> Result<Keys, TokenFile.Problem>) {
        self.ports = ports
        self.name = name
        self.keys = keys
    }

    /// Sends one call and returns what is true afterwards.
    @discardableResult
    func send(_ call: Call) async throws -> ControlStatus {
        let end = ContinuousClock.now + call.limit
        let keys = try keys().mapError(Failure.noKey).get()

        // A line kept from an earlier call may be dead: Safari MCP restarts with every new version. It
        // then refuses the old nonce or nobody answers, and in both cases nothing was done, so looking
        // for it again and repeating the call is safe.
        if let kept = line, kept.isFresh {
            do {
                return try await send(call, on: kept, keys: keys, until: end)
            } catch Failure.refused(401), Failure.notRunning {
                line = nil
            }
        }
        guard hasFound else {
            let found = try await findAtFirst(with: keys)
            (line, hasFound) = (found, true)
            return try await send(call, on: found, keys: keys, until: ContinuousClock.now + call.limit)
        }
        let found = try await find(with: keys, until: end)
        line = found
        return try await send(call, on: found, keys: keys, until: end)
    }

    private func send(_ call: Call, on line: Line, keys: Keys, until end: ContinuousClock.Instant) async throws -> ControlStatus {
        let proof = Proof.request(key: keys.control, nonce: line.nonce, worker: line.worker, port: line.port,
                                  method: call.method, path: call.path)
        var headers = ["X-Safari-MCP-Nonce": line.nonce, "X-Safari-MCP-Worker": line.worker, "X-Safari-MCP-Proof": proof]
        headers["X-Safari-MCP-Control-As"] = name
        let (code, body) = try await http.ask(call.method, port: line.port, path: call.path, headers: headers, until: end)
        guard code == 200 else { throw Failure.refused(code) }
        guard let status = try? JSONDecoder().decode(ControlStatus.self, from: body) else { throw Failure.refused(code) }
        return status
    }

    // MARK: Finding it

    /// Whether something on the four ports speaks like Safari MCP. For the case that its secret cannot be
    /// read here: it proves nothing, and nothing but a random number is sent.
    func looksAlive() async -> Bool {
        struct Answer: Decodable { var nonce, proof: String }
        let end = ContinuousClock.now + .seconds(1), http = http
        return await withTaskGroup(of: Bool.self) { group in
            for port in ports {
                group.addTask {
                    guard let (code, body) = try? await http.ask("GET", port: port, path: "/challenge?c=" + Proof.nonce(), until: end), code == 200 else { return false }
                    return (try? JSONDecoder().decode(Answer.self, from: body)).map { TokenFile.isToken($0.proof) } ?? false
                }
            }
            for await isAlive in group where isAlive { return true }
            return false
        }
    }

    /// The first look of a process. Often it has started a moment ago for one press that nobody repeats, and on a
    /// busy Mac its first request can be late. Where nobody listens, every look is over at once.
    private func findAtFirst(with keys: Keys) async throws -> Line {
        for _ in 1...2 {
            do { return try await find(with: keys) } catch Failure.notRunning { try Task.checkCancellation() }
        }
        return try await find(with: keys)
    }

    private enum Listener: Sendable {
        case current(Line), older, stranger
    }

    /// Asks all four ports at once, so that a stranger that never answers costs time only once.
    private func find(with keys: Keys, until end: ContinuousClock.Instant? = nil) async throws -> Line {
        // The rest of the time belongs to the request itself.
        let enough = ContinuousClock.now + .milliseconds(1200), end = min(end ?? enough, enough)
        let http = http
        let found = await withTaskGroup(of: (Int, Listener).self) { group in
            for (place, port) in ports.enumerated() {
                group.addTask { (place, await Self.listener(on: port, keys: keys, http: http, until: end)) }
            }
            var found: [Int: Listener] = [:]
            for await (place, listener) in group { found[place] = listener }
            return found
        }
        var isOlder = false
        for place in ports.indices {
            switch found[place] {
            case .current(let line): return line
            case .older: isOlder = true
            case .stranger, nil: break
            }
        }
        throw isOlder ? Failure.older : Failure.notRunning
    }

    private static func listener(on port: Int, keys: Keys, http: LocalHTTP, until end: ContinuousClock.Instant) async -> Listener {
        struct Answer: Decodable { var nonce, proof: String }

        func answer(_ path: String, key: String) async -> (code: Int, nonce: String?) {
            let mine = Proof.nonce()
            guard let (code, body) = try? await http.ask("GET", port: port, path: path + "?c=" + mine, until: end) else { return (0, nil) }
            guard code == 200, let answer = try? JSONDecoder().decode(Answer.self, from: body),
                  Proof.isServer(answer.proof, key: key, mine: mine, theirs: answer.nonce, port: port) else { return (code, nil) }
            return (code, answer.nonce)
        }

        let current = await answer("/control/v1/challenge", key: keys.control)
        if let nonce = current.nonce { return .current(Line(port: port, nonce: nonce, worker: "app-" + Proof.nonce().prefix(8))) }
        // Before this channel existed the same program answered 404 here, and proved itself to the
        // extension on another path. Asking there gives nothing away and tells an old one from a stranger.
        if current.code == 404, let bridge = keys.bridge, await answer("/challenge", key: bridge).nonce != nil { return .older }
        return .stranger
    }
}

/// The messages both sides sign. They must match bridge-challenge.js letter for letter.
enum Proof {
    private static let label = "safari-mcp-bridge-v1"

    static func controlKey(from bridge: String) -> String { sign("safari-mcp-control-v1", key: bridge) }

    static func request(key: String, nonce: String, worker: String, port: Int, method: String, path: String) -> String {
        sign("\(label)|client|\(nonce)|\(worker)|\(port)|\(method)|\(path)", key: key)
    }

    static func isServer(_ proof: String, key: String, mine: String, theirs: String, port: Int) -> Bool {
        guard TokenFile.isToken(proof) else { return false }
        let hex = Array(proof.utf8)
        let code = stride(from: 0, to: hex.count, by: 2).map { UInt8(String(decoding: hex[$0...($0 + 1)], as: UTF8.self), radix: 16)! }
        return HMAC<SHA256>.isValidAuthenticationCode(code, authenticating: Data("\(label)|server|\(mine)|\(theirs)|\(port)".utf8),
                                                      using: SymmetricKey(data: Data(key.utf8)))
    }

    static func nonce() -> String { hex((0..<24).map { _ in UInt8.random(in: .min ... .max) }) }

    /// The key is the text of the hex string, exactly as Node uses it.
    private static func sign(_ message: String, key: String) -> String {
        hex(HMAC<SHA256>.authenticationCode(for: Data(message.utf8), using: SymmetricKey(data: Data(key.utf8))))
    }

    private static func hex(_ bytes: some Sequence<UInt8>) -> String {
        let digits = Array("0123456789abcdef")
        return String(bytes.flatMap { [digits[Int($0 >> 4)], digits[Int($0 & 15)]] })
    }
}

/// Plain requests to this Mac, with nothing remembered and nothing followed.
struct LocalHTTP: Sendable {
    /// The largest answer we expect is a full status, a few kilobytes. A listener that has not proved
    /// itself could otherwise fill our memory.
    private static let longest = 256 * 1024

    /// One for the whole process: a session keeps its delegate alive until it is told to stop.
    private static let session: URLSession = {
        let settings = URLSessionConfiguration.ephemeral
        settings.urlCache = nil
        settings.httpCookieStorage = nil
        settings.waitsForConnectivity = false
        settings.timeoutIntervalForResource = 40
        // A company's web proxy must neither see these requests nor swallow them.
        settings.connectionProxyDictionary = [:]
        return URLSession(configuration: settings, delegate: NoRedirects(), delegateQueue: nil)
    }()

    /// Throws `ControlClient.Failure.notRunning` when nobody answered in time.
    func ask(_ method: String, port: Int, path: String, headers: [String: String] = [:], until end: ContinuousClock.Instant) async throws -> (Int, Data) {
        let left = end - ContinuousClock.now
        guard left > .zero, let url = URL(string: "http://127.0.0.1:\(port)\(path)") else { throw ControlClient.Failure.notRunning }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 40)
        request.httpMethod = method
        headers.forEach { request.setValue($1, forHTTPHeaderField: $0) }
        let ready = request

        return try await withThrowingTaskGroup(of: (Int, Data).self) { race in
            race.addTask {
                let (bytes, response) = try await Self.session.bytes(for: ready)
                var body = Data()
                for try await byte in bytes {
                    body.append(byte)
                    guard body.count <= Self.longest else { throw ControlClient.Failure.notRunning }
                }
                return ((response as? HTTPURLResponse)?.statusCode ?? 0, body)
            }
            race.addTask {
                try await Task.sleep(for: left)
                throw ControlClient.Failure.notRunning
            }
            defer { race.cancelAll() }
            do {
                return try await race.next()!
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                try Task.checkCancellation()
                throw ControlClient.Failure.notRunning
            }
        }
    }

    private final class NoRedirects: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }
}
