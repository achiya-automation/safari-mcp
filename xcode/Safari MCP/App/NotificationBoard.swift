import UserNotifications

/// The Mac's notification center, in the few words Notices needs. Everything that is decided is decided
/// there. macOS has a notification center for real, signed apps only, so of what is in here a test can check
/// what a notice becomes and what a press says, and no more.
@MainActor
final class NotificationBoard: NSObject, NoticeBoard {
    /// Carries out a press.
    var onPress: (Notices.Press) async -> Void = { _ in }
    /// The person looks at the window right now, which says the same thing.
    var isInFrontOfThem: () -> Bool = { false }

    private lazy var center = UNUserNotificationCenter.current()
    /// Never change these: macOS remembers them for notices that hang there already.
    private enum Name { static let question = "question", done = "done", id = "id", kind = "kind", agent = "agent", thread = "agents" }

    /// Before the app has finished launching, so that a press that starts the app is not lost.
    func start() {
        center.delegate = self
        let done = UNNotificationAction(identifier: Name.done, title: String(localized: "Done", comment: "Button: the person did what the agent was waiting for, or is through with the setup."))
        center.setNotificationCategories([UNNotificationCategory(identifier: Name.question, actions: [done], intentIdentifiers: [])])
    }

    func permission() async -> Guide.Facts.Permission {
        switch await center.notificationSettings().authorizationStatus {
        case .notDetermined: return .notAsked
        case .denied: return .refused
        default: return .given
        }
    }

    func mayPost() async -> Bool {
        switch await permission() {
        case .given: return true
        case .refused: return false
        case .notAsked: return (try? await center.requestAuthorization(options: [.alert, .sound])) ?? false
        }
    }

    func post(_ notice: ControlStatus.Notice) async -> Bool { (try? await center.add(Self.request(for: notice))) != nil }

    static func request(for notice: ControlStatus.Notice) -> UNNotificationRequest {
        let words = notice.words
        let content = UNMutableNotificationContent()
        content.title = words.title
        content.body = words.text
        content.threadIdentifier = Name.thread
        content.userInfo = [Name.id: notice.id, Name.kind: notice.kind.rawValue, Name.agent: notice.agent ?? ""]
        if notice.kind == .ask {
            content.categoryIdentifier = Name.question
            content.sound = .default
        }
        return UNNotificationRequest(identifier: notice.key, content: content, trigger: nil)
    }

    func hanging() async -> [HangingNotice] {
        await center.deliveredNotifications().map {
            HangingNotice(key: $0.request.identifier, kind: Self.kind(of: $0.request.content), at: $0.date)
        }
    }

    func takeBack(_ keys: [String]) { center.removeDeliveredNotifications(withIdentifiers: keys) }

    private static func kind(of content: UNNotificationContent) -> ControlStatus.Notice.Kind? {
        (content.userInfo[Name.kind] as? String).flatMap(ControlStatus.Notice.Kind.init)
    }
}

/// All of it happens on the main thread, the answer to macOS too. macOS takes that answer from any thread, as iOS
/// did before version 27. Since then an iPhone app that answers from another thread crashes, and people replace
/// this app too rarely to wait for the same here.
extension NotificationBoard: @MainActor UNUserNotificationCenterDelegate {
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        isInFrontOfThem() ? [.list] : [.banner, .list, .sound]
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        let content = response.notification.request.content
        guard let id = content.userInfo[Name.id] as? String, let kind = Self.kind(of: content) else { return }
        let agent = (content.userInfo[Name.agent] as? String).flatMap { $0.isEmpty ? nil : $0 }
        await onPress(Notices.Press(id: id, kind: kind, agent: agent, isDone: response.actionIdentifier == Name.done))
    }
}
