extension ControlFeed {
    /// Has the switch in Control Center drawn anew whenever it would show something else than the last time.
    /// macOS does not look by itself, and the person may have stopped the agents here or in Safari.
    func keepInStep(_ redraw: @escaping () -> Void) {
        var shown: AgentsSwitch?
        listen { news in
            let now: AgentsSwitch = switch news {
            case .status(let status): .init(status)
            case .older, .silence: .on
            }
            guard now != shown else { return }
            shown = now
            redraw()
        }
    }
}
