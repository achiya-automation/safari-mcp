import AppIntents
import WidgetKit

/// Stopping and going on, for Spotlight and for people's own shortcuts.
struct StopAgents: AppIntent {
    static let title = LocalizedStringResource("Stop Agents in Safari", comment: "The name of an action in Spotlight and in the Shortcuts app.")
    static let description = IntentDescription(
        LocalizedStringResource("Every agent waits until you let it go on. The pages stay as they are.", comment: "What the action “Stop Agents in Safari” does."),
        searchKeywords: [LocalizedStringResource("pause", comment: "A word people may look for when they want to stop the agents."), LocalizedStringResource("Claude", comment: "The name of an agent.")])

    func perform() async throws -> some IntentResult & ProvidesDialog {
        try await turnAgents(on: false)
        return .result(dialog: IntentDialog(LocalizedStringResource("The agents are stopped. The pages stay as they are.", comment: "The answer of the action “Stop Agents in Safari”.")))
    }
}

struct ResumeAgents: AppIntent {
    static let title = LocalizedStringResource("Resume Agents in Safari", comment: "The name of an action in Spotlight and in the Shortcuts app.")
    static let description = IntentDescription(
        LocalizedStringResource("Agents that you stopped go on with their work.", comment: "What the action “Resume Agents in Safari” does."),
        searchKeywords: [LocalizedStringResource("Claude", comment: "The name of an agent.")])

    func perform() async throws -> some IntentResult & ProvidesDialog {
        try await turnAgents(on: true)
        return .result(dialog: IntentDialog(LocalizedStringResource("The agents can go on.", comment: "The answer of the action “Resume Agents in Safari”.")))
    }
}

/// A press on the switch. It is not offered as an action, because the two above say in words what they do.
struct TurnAgents: SetValueIntent {
    static let title = LocalizedStringResource("Agents in Safari", comment: "The name of the switch in Control Center.")
    static let isDiscoverable = false

    @Parameter(title: LocalizedStringResource("On", comment: "Under the name of the switch “Agents in Safari”: agents may work in Safari."))
    var value: Bool

    func perform() async throws -> some IntentResult {
        try await turnAgents(on: value)
        return .result()
    }
}

/// The switch is drawn anew in any case, so that it never shows something that did not happen.
private func turnAgents(on isOn: Bool) async throws {
    defer { ControlCenter.shared.reloadControls(ofKind: AgentsSwitch.kind) }
    do {
        try await AgentsSwitch.turn(on: isOn)
    } catch SwitchFailure.nobody {
        // The switch says why for a moment, and has to be drawn once more to stop saying it.
        Task {
            try? await Task.sleep(for: AgentsSwitch.saysWhyFor)
            ControlCenter.shared.reloadControls(ofKind: AgentsSwitch.kind)
        }
        throw SwitchFailure.nobody
    }
}
