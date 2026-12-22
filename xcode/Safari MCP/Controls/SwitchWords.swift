import Foundation
import os

/// What the switch and the two actions say, and how they reach Safari MCP. Without WidgetKit and AppIntents, so
/// that a command-line test can run it against a stand-in.
extension AgentsSwitch {
    /// For how long the switch says why a press did nothing.
    static let saysWhyFor = Duration.seconds(5)
    /// When somebody last pressed the switch and no agent was there.
    private static let pressedInVain = OSAllocatedUnfairLock<ContinuousClock.Instant?>(initialState: nil)

    /// Asks Safari MCP how things are.
    ///
    /// That no agent is there is said only to somebody who has just pressed the switch and sees it jump back. An
    /// agent can come at any time without anybody telling the switch, and then these words would be wrong.
    static func now(_ control: ControlClient = .ofTheSwitch) async -> Self {
        if let status = try? await control.send(.status) { return Self(status) }
        guard let last = pressedInVain.withLock({ $0 }), ContinuousClock.now - last < saysWhyFor else { return .on }
        return .nobody
    }

    /// Stops all agents until somebody lets them go on, or lets them go on.
    static func turn(on isOn: Bool, _ control: ControlClient = .ofTheSwitch) async throws {
        do {
            try await control.send(isOn ? .resume : .pause(minutes: 0))
        } catch ControlClient.Failure.notRunning, ControlClient.Failure.noKey(.missing) {
            pressedInVain.withLock { $0 = .now }
            throw SwitchFailure.nobody
        } catch {
            throw SwitchFailure.other
        }
    }

    /// The words under the name of the switch. A press draws the other side at once, before Safari MCP has answered.
    func words(whenOn isOn: Bool) -> LocalizedStringResource {
        switch self {
        case .nobody where isOn:
            LocalizedStringResource("Not Connected", comment: "Under the name of the switch “Agents in Safari”: no agent is there.")
        case .stopped(let until?) where !isOn:
            LocalizedStringResource("Back at \(until, format: .dateTime.hour().minute())", comment: "Under the name of the switch “Agents in Safari” when it is off: the agents go on by themselves at this time, for example 4:04 PM.")
        case _ where isOn:
            LocalizedStringResource("On", comment: "Under the name of the switch “Agents in Safari”: agents may work in Safari.")
        default:
            LocalizedStringResource("Stopped", comment: "Under the name of the switch “Agents in Safari” when it is off: the agents were stopped.")
        }
    }
}

extension ControlClient {
    static let ofTheSwitch = ControlClient(as: "switch") { Keys.find() }
}

/// Why nothing happened, for the person.
enum SwitchFailure: Error, Equatable, CustomLocalizedStringResourceConvertible {
    case nobody, other

    var localizedStringResource: LocalizedStringResource {
        switch self {
        case .nobody:
            LocalizedStringResource("No agent is connected to Safari right now.", comment: "Shown when somebody wants to stop the agents and none is there.")
        case .other:
            LocalizedStringResource("That didn’t work. Use the Safari MCP button in Safari’s toolbar.", comment: "Shown when the agents could not be stopped from Control Center, Spotlight or Shortcuts.")
        }
    }
}
