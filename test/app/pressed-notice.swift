import Foundation
import ObjectiveC
import UserNotifications

/// Usage: pressed-notice <status as JSON>
///
/// macOS has a notification center for real apps only. So this turns every notice of the status into a
/// notification with the app's own code, and then presses it in the place of macOS: an Objective-C message with a
/// block to call at the end. It prints one line of JSON for each notice, with what macOS would get and what the
/// app would do, and a last one for a notification that the app knows nothing about.
@main struct Tool {
    @MainActor static func main() async throws {
        let status = try JSONDecoder().decode(ControlStatus.self, from: Data(CommandLine.arguments[1].utf8))
        let board = NotificationBoard()
        for notice in status.notices {
            let request = NotificationBoard.request(for: notice)
            var line: [String: Any] = ["key": request.identifier, "info": request.content.userInfo, "category": request.content.categoryIdentifier, "hasSound": request.content.sound != nil]
            line["pressed"] = await press(UNNotificationDefaultActionIdentifier, on: request, board)
            line["button"] = await press("done", on: request, board)
            line["shown"] = await shown(request, board)
            board.isInFrontOfThem = { true }
            line["shownBesideTheWindow"] = await shown(request, board)
            board.isInFrontOfThem = { false }
            say(line)
        }
        say(["pressed": await press(UNNotificationDefaultActionIdentifier, on: UNNotificationRequest(identifier: "x", content: UNNotificationContent(), trigger: nil), board)])
    }

    private static func say(_ line: [String: Any]) {
        print(String(decoding: try! JSONSerialization.data(withJSONObject: line, options: .sortedKeys), as: UTF8.self))
    }

    @MainActor private static func press(_ button: String, on request: UNNotificationRequest, _ board: NotificationBoard) async -> [String: Any] {
        var heard: [String: Any] = [:]
        board.onPress = { heard = ["id": $0.id, "kind": $0.kind.rawValue, "agent": $0.agent ?? "", "isDone": $0.isDone] }
        (Paper.request, Paper.button) = (request, button)
        let delegate: any UNUserNotificationCenterDelegate = board
        heard["answeredOnMain"] = await withCheckedContinuation { wait in
            let answer: @Sendable () -> Void = { wait.resume(returning: Thread.isMainThread) }
            delegate.userNotificationCenter?(paper(UNUserNotificationCenter.self), didReceive: paper(PaperResponse.self), withCompletionHandler: answer)
        }
        return heard
    }

    @MainActor private static func shown(_ request: UNNotificationRequest, _ board: NotificationBoard) async -> [String] {
        Paper.request = request
        let delegate: any UNUserNotificationCenterDelegate = board
        let options = await withCheckedContinuation { wait in
            let answer: @Sendable (UNNotificationPresentationOptions) -> Void = { wait.resume(returning: $0) }
            delegate.userNotificationCenter?(paper(UNUserNotificationCenter.self), willPresent: paper(PaperNotification.self), withCompletionHandler: answer)
        }
        return [(UNNotificationPresentationOptions.banner, "banner"), (.list, "list"), (.sound, "sound")].filter { options.contains($0.0) }.map(\.1)
    }
}

/// What the notification below says, and what was pressed on it.
private enum Paper {
    nonisolated(unsafe) static var request: UNNotificationRequest!
    nonisolated(unsafe) static var button = ""
}

private final class PaperNotification: UNNotification {
    override var request: UNNotificationRequest { Paper.request }
}

private final class PaperResponse: UNNotificationResponse {
    override var notification: UNNotification { paper(PaperNotification.self) }
    override var actionIdentifier: String { Paper.button }
}

/// Only macOS makes these, so none of them has an `init` that could be called.
private func paper<Kind: NSObject>(_ kind: Kind.Type) -> Kind { class_createInstance(kind, 0) as! Kind }
