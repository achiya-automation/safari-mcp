import Foundation

/// Follows the running Safari MCP for as long as the app lives. The window and the notices both live off
/// what it hears, so there is one conversation and never two.
///
/// It asks once and is answered when something changes. Nobody asks again and again on a clock.
@MainActor
final class ControlFeed {
    enum News: Equatable, Sendable {
        case status(ControlStatus)
        /// It runs, and it is from before it could be followed.
        case older
        /// Nobody has answered so many times in a row.
        case silence(times: Int)
    }

    let control: ControlClient
    private(set) var last: News?
    private var listeners: [(News) -> Void] = []
    private var nap: Task<Void, Never>?

    /// Somebody looks at a window that shows what is heard here. Otherwise a second or two make no difference.
    var isWatched = false { didSet { if isWatched, !oldValue { hurry() } } }
    /// Safari MCP is about to be started, and the person waits for that.
    var isAwaited = false

    init(control: ControlClient) { self.control = control }

    /// Whoever starts listening late hears first what the others heard last.
    func listen(_ listener: @escaping (News) -> Void) {
        listeners.append(listener)
        if let last { listener(last) }
    }

    /// Also for a status that came as the answer to a button, so that everybody knows it at once.
    func tell(_ news: News) {
        last = news
        listeners.forEach { $0(news) }
    }

    func follow() async {
        while !Task.isCancelled {
            let nap = Task { [pause = await hear()] in _ = try? await Task.sleep(for: pause) }
            self.nap = nap
            await withTaskCancellationHandler { await nap.value } onCancel: { nap.cancel() }
        }
    }

    /// Looks again now instead of after the pause.
    func hurry() { nap?.cancel() }

    /// One question and its answer. Returns how long to wait before the next one.
    private func hear() async -> Duration {
        do {
            var call = ControlClient.Call.status
            if case .status(let known) = last { call = .watch(rev: known.rev) }
            tell(.status(try await control.send(call)))
            // Two changes that follow each other quickly are heard as one.
            return isWatched ? .milliseconds(400) : .seconds(2)
        } catch ControlClient.Failure.older {
            tell(.older)
            return .seconds(5)
        } catch ControlClient.Failure.noKey(let problem) where problem != .missing {
            // Something keeps this app from the secret. The button in Safari's toolbar still does everything.
            if await control.looksAlive() { tell(.older) } else { tell(.silence(times: silence + 1)) }
            return .seconds(5)
        } catch is CancellationError {
            return .zero
        } catch {
            tell(.silence(times: silence + 1))
            if isAwaited { return .milliseconds(1500) }
            // It restarts by itself with every new version, which takes a few seconds. Later than that it is
            // looked for less and less often.
            return isWatched ? .seconds(3) : .seconds(min(1 << min(silence, 5), 30))
        }
    }

    private var silence: Int {
        if case .silence(let times) = last { return times }
        return 0
    }
}
