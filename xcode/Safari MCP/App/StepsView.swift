import SwiftUI

/// The three steps. One is open at a time: what is done folds into one line, what comes later waits.
struct StepsView: View {
    let steps: Guide.Steps
    let icon: Image
    let perform: (Guide.Act) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Look.gap) {
            Welcome(icon: icon)
            VStack(alignment: .leading, spacing: 0) {
                SafariStep(state: steps.safari, perform: perform)
                Hairline().padding(.leading, 50)
                ClaudeStep(state: steps.claude, perform: perform)
                Hairline().padding(.leading, 50)
                TryStep(state: steps.tryIt, perform: perform)
            }
            .card()
        }
    }
}

private struct Welcome: View {
    let icon: Image

    var body: some View {
        HStack(spacing: 14) {
            icon.resizable().frame(width: Look.iconSize, height: Look.iconSize).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                Text("Two clicks and Claude is in Safari", comment: "Heading of the setup window.")
                    .words(.sentence)
                    .accessibilityAddTraits(.isHeader)
                Text("Claude acts only in tabs it opened", comment: "Below the heading of the setup window. It calms the person: the agent does not touch their own tabs.")
                    .words(.quiet)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

// MARK: - The steps

private struct SafariStep: View {
    let state: Guide.Steps.Safari
    let perform: (Guide.Act) -> Void

    var body: some View {
        StepRow(number: 1, phase: state == .done ? .done : .open,
                title: state == .done
                    ? LocalizedStringResource("Safari is ready", comment: "The first step is done.")
                    : LocalizedStringResource("Safari", comment: "Title of the first step.")) {
            switch state {
            case .done:
                EmptyView()
            case .start, .turnedOff, .waiting, .sites:
                Text(intro).words(.body)
                CheckLine(isDone: state == .sites, text: LocalizedStringResource("Tick **Safari MCP** and click **Turn On**", comment: "What to do in Safari’s settings. The words between ** are bold. “Turn On” is the button there, in Safari’s own words."))
                CheckLine(isDone: false, text: LocalizedStringResource("Click **Always Allow on Every Website** and confirm", comment: "What to do in Safari’s settings. The words between ** are bold. “Always Allow on Every Website” is the button there, in Safari’s own words."))
                if state == .waiting(isSlow: true) {
                    Text("Can’t tick it? Close screen sharing and try again", comment: "Safari refuses to turn an extension on while another app watches or controls the screen.").words(.quiet)
                }
                switch state {
                case .sites:
                    Buttons { ActButton(act: .sitesAllowed, weight: .main, perform: perform); ActButton(act: .openSettingsAgain, weight: .quiet, perform: perform) }
                case .waiting:
                    Buttons { ActButton(act: .openSettingsAgain, weight: .quiet, perform: perform) }
                default:
                    Buttons { ActButton(act: .turnOn, weight: .main, perform: perform) }
                }
            case .notFound:
                Text("Safari hasn’t noticed the extension yet. Quit Safari, open it, and try again.", comment: "Safari’s list of extensions does not have ours yet.").words(.body)
                Buttons { TryAgainButton(act: .turnOn, perform: perform) }
            }
        }
    }

    private var intro: LocalizedStringResource {
        state == .turnedOff
            ? LocalizedStringResource("Safari turned the extension off after an update", comment: "Why the first step has to be done again.")
            : LocalizedStringResource("A Safari window opens and you approve there", comment: "What happens after the button “Turn On in Safari”.")
    }
}

private struct ClaudeStep: View {
    let state: Guide.Steps.Claude
    let perform: (Guide.Act) -> Void

    var body: some View {
        StepRow(number: 2, phase: state == .done ? .done : state == .later ? .later : .open,
                title: state == .done
                    ? LocalizedStringResource("Claude is connected", comment: "The second step is done.")
                    : LocalizedStringResource("Claude", comment: "The name of the AI agent.")) {
            switch state {
            case .later, .done:
                EmptyView()
            case .start, .fetching:
                Text("A Claude window opens, click **Install** there", comment: "What happens after the button “Connect Claude”. The words between ** are bold. “Install” is the button in Claude’s own window, which is in English.").words(.body)
                Buttons {
                    ActButton(act: .connect, weight: .main, perform: perform).disabled(state == .fetching)
                    ActButton(act: .otherApps, weight: .quiet, perform: perform)
                }
            case .waiting:
                Text("Waiting for **Install** in Claude’s window", comment: "The words between ** are bold. “Install” is the button in Claude’s own window, which is in English.").words(.body)
            case .late(let again):
                Text(again
                     ? LocalizedStringResource("Claude hasn’t connected yet. Quit Claude, open it, and try again.", comment: "The second try did not work either.")
                     : LocalizedStringResource("Claude hasn’t connected yet", comment: "A minute passed since the person was asked to press Install.")).words(.body)
                Buttons { TryAgainButton(act: .connect, perform: perform); ActButton(act: .otherApps, weight: .quiet, perform: perform) }
            case .failed:
                Text("The file for Claude didn’t arrive. Check the internet connection and try again.", comment: "The small file that connects Claude could not be downloaded.").words(.body)
                Buttons { TryAgainButton(act: .connect, perform: perform) }
            case .notInstalled:
                Text("Claude isn’t installed on this Mac", comment: "The second step cannot start.").words(.body)
                Buttons { ActButton(act: .getClaude, weight: .main, perform: perform); ActButton(act: .otherApps, weight: .quiet, perform: perform) }
            }
        }
    }
}

private struct TryStep: View {
    let state: Guide.Steps.Try
    let perform: (Guide.Act) -> Void

    var body: some View {
        StepRow(number: 3, phase: state == .later ? .later : .open,
                title: state == .later
                    ? LocalizedStringResource("Try it", comment: "Title of the third step, before the first two are done.")
                    : LocalizedStringResource("All set", comment: "Title of the third step, once the first two are done.")) {
            switch state {
            case .later:
                EmptyView()
            case .start(let hasClaude):
                Text("Tell Claude what to do and it does it in Safari", comment: "The third step.").words(.body)
                Buttons {
                    if hasClaude {
                        ActButton(act: .tryIt, weight: .main, perform: perform)
                        ActButton(act: .finish, perform: perform)
                    } else {
                        ActButton(act: .finish, weight: .main, perform: perform)
                    }
                }
            case .asked:
                Text("Claude’s window has a first question in it. Press Return there to send it.", comment: "After the button “Try It Now”.").words(.body)
                Buttons { ActButton(act: .finish, perform: perform) }
            }
        }
    }
}

// MARK: - Their parts

private struct StepRow<Content: View>: View {
    enum Phase { case later, open, done }

    @Environment(\.textScale) private var scale
    let number: Int
    let phase: Phase
    let title: LocalizedStringResource
    @ViewBuilder let content: Content

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: phase == .done ? "checkmark.circle.fill" : phase == .open ? "\(number).circle.fill" : "\(number).circle")
                .font(.system(size: 20 * scale))
                .foregroundStyle(phase == .done ? Look.done : phase == .open ? Color.accentColor : Look.quiet)
                // As high as one line of the title, so that the number stands beside it.
                .frame(width: 24 * scale, height: 17 * scale)
                .accessibilityLabel(phase == .done
                    ? Text("Step \(number) of 3, done", comment: "Read aloud before the title of a step.")
                    : Text("Step \(number) of 3", comment: "Read aloud before the title of a step."))
            VStack(alignment: .leading, spacing: 8) {
                Text(title).words(phase == .open ? .title : .quiet).accessibilityAddTraits(.isHeader)
                content
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(14)
        .accessibilityElement(children: .contain)
    }
}

/// A line that ticks itself while the person works in Safari.
private struct CheckLine: View {
    @Environment(\.textScale) private var scale
    let isDone: Bool
    let text: LocalizedStringResource

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: isDone ? "checkmark.circle.fill" : "circle")
                .font(.system(size: 13 * scale))
                .foregroundStyle(isDone ? Look.done : Look.quiet)
                .accessibilityLabel(isDone
                    ? Text("Ticked", comment: "Read aloud before a line of the first step that is done.")
                    : Text("Not ticked yet", comment: "Read aloud before a line of the first step that is still open."))
            Text(text).words(isDone ? .quiet : .body)
        }
        .accessibilityElement(children: .combine)
    }
}

private struct TryAgainButton: View {
    @Environment(\.textScale) private var scale
    let act: Guide.Act
    let perform: (Guide.Act) -> Void

    var body: some View {
        Button { perform(act) } label: { Text("Try Again", comment: "Button: does the same step once more.").font(.system(size: 13 * scale)) }
            .buttonStyle(.borderedProminent)
            .keyboardShortcut(.defaultAction)
            .controlSize(.large)
    }
}

/// Side by side when they fit, otherwise one below the other.
struct Buttons<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 14) { content }
            VStack(alignment: .leading, spacing: 10) { content }
        }
        .padding(.top, 4)
    }
}
