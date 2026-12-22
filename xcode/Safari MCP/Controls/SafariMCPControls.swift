import SwiftUI
import WidgetKit

/// A small helper of its own that macOS starts for a moment when it needs the switch or one of the actions. The
/// app and its window have no part in it.
@main
struct SafariMCPControls: WidgetBundle {
    var body: some Widget { AgentsControl() }
}

/// One switch for all agents, for Control Center and the menu bar of macOS 26 and later. Nobody gets it without
/// having added it there.
struct AgentsControl: ControlWidget {
    /// The orange that means "agent" everywhere: the light value of Look.agent, which white can be read on.
    private static let agent = Color(red: 0xD0 / 255, green: 0x45 / 255, blue: 0)

    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: AgentsSwitch.kind, provider: Provider()) { agents in
            ControlWidgetToggle(isOn: agents.isOn, action: TurnAgents()) {
                Text("Agents in Safari", comment: "The name of the switch in Control Center.")
            } valueLabel: { isOn in
                Label { Text(agents.words(whenOn: isOn)) } icon: { Image(systemName: isOn ? "cursorarrow.rays" : "cursorarrow.slash") }
            }
            .tint(Self.agent)
        }
        .displayName(LocalizedStringResource("Agents in Safari", comment: "The name of the switch in Control Center."))
        .description(LocalizedStringResource("Stop every agent that works in Safari, or let them go on.", comment: "What the switch does, where it can be added to Control Center."))
    }

    private struct Provider: ControlValueProvider {
        /// In the gallery, for those who have not added the switch.
        let previewValue = AgentsSwitch.on
        func currentValue() async -> AgentsSwitch { await .now() }
    }
}
