import Foundation

/// What the switch in Control Center shows.
///
/// macOS draws the switch after a press, and when the app or the extension say that something has changed. It does
/// not ask again when somebody opens Control Center. So the switch tells only what those two report, which is
/// whether the agents were stopped. That an agent is busy this minute would often be wrong.
enum AgentsSwitch: Equatable, Sendable {
    /// The name by which macOS knows the switch on the Macs where somebody added it. Never change it.
    static let kind = "com.achiya-automation.safari-mcp.agents"

    case on
    /// With the moment at which the agents go on by themselves, if there is one.
    case stopped(until: Date?)
    /// No agent is there that could be stopped.
    case nobody

    init(_ status: ControlStatus) {
        self = status.paused == nil && status.state != .paused ? .on : .stopped(until: status.paused?.until)
    }

    /// Off means one thing only: the agents were stopped. With no agent there the switch stays on, like the one
    /// for Wi-Fi without a network, because an agent that comes may work.
    var isOn: Bool {
        if case .stopped = self { false } else { true }
    }
}
