import UIKit
import UserNotifications

/// The phone's side of notifications (build 741): permission, Apple's token for this phone, what to do
/// with a notification while the app is open, and what a tap opens. Who sends them: MessageAlerts.
@MainActor
final class PushCenter: NSObject, ObservableObject {
    static let shared = PushCenter()

    /// The chat of a notification you tapped (ContentView opens it).
    @Published var link: URL?
    /// what that notification says about its chat (set before `link`)
    var hint: ChatHint?
    /// when the last message came in with the app open, and what the app itself has just shown
    /// (MessageAlerts.unread): neither is shown twice
    private(set) var lastMessage: Date?
    private var shown: [(body: String, at: Date)] = []
    /// Apple's address for this phone, given at each launch while the setting is on.
    private(set) var token: String?
    private(set) var tokenProblem: String?
    /// for the diagnostics
    private(set) var tapped = 0
    /// Instagram's messages are on the screen: a banner over them would only be in the way.
    var messagesShowing: () -> Bool = { false }
    var onToken: () -> Void = {}

    private var center: UNUserNotificationCenter { .current() }

    /// At launch, before iOS hands over the notification that opened the app.
    func start() {
        center.delegate = self
        if Prefs.load().messageAlerts { UIApplication.shared.registerForRemoteNotifications() }
    }

    /// Asks once; after that iOS answers with what you chose.
    func ask() async -> Bool {
        let allowed = (try? await center.requestAuthorization(options: [.alert, .sound, .badge])) ?? false
        if allowed { UIApplication.shared.registerForRemoteNotifications() }
        return allowed
    }

    /// Apple forgets the token, the relay tells Instagram the address is gone.
    func stop() {
        UIApplication.shared.unregisterForRemoteNotifications()
        token = nil
    }

    func got(_ data: Data) {
        token = data.map { String(format: "%02x", $0) }.joined()
        tokenProblem = nil
        onToken()
    }

    func failed(_ error: Error) {
        tokenProblem = error.localizedDescription
        onToken()
    }

    /// You're reading your messages: what's left of them in Notification Center goes.
    func clearMessages() {
        center.getDeliveredNotifications { notifications in
            let ids = notifications.filter { $0.request.content.userInfo["message"] as? Bool != false }.map(\.request.identifier)
            if !ids.isEmpty { UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: ids) }
        }
    }

    /// A message the app found itself, with Instagram on the screen (it's not from Instagram's server).
    func show(_ content: UNNotificationContent) {
        shown = shown.filter { Date().timeIntervalSince($0.at) < 60 } + [(content.body, Date())]
        center.add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil))
    }

    /// What iOS does with one that comes while the app is open.
    fileprivate func present(body: String, quiet: Bool, own: Bool) -> UNNotificationPresentationOptions {
        if quiet { return [.list] }
        if !own {
            lastMessage = Date()
            if shown.contains(where: { $0.body == body && Date().timeIntervalSince($0.at) < 60 }) { return [] }
        }
        return messagesShowing() ? [] : [.banner, .list, .sound]
    }

    func permission() async -> String {
        let settings = await center.notificationSettings()
        switch settings.authorizationStatus {
        case .notDetermined: return "not asked"
        case .denied: return "denied"
        case .authorized: return "allowed, banners \(settings.alertSetting == .enabled ? "on" : "off"), sound \(settings.soundSetting == .enabled ? "on" : "off")"
        case .provisional: return "quiet"
        default: return "other (\(settings.authorizationStatus.rawValue))"
        }
    }
}

extension PushCenter: UNUserNotificationCenterDelegate {
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                            withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        let content = notification.request.content
        // half of a long message (PushHalf): the other half, right behind it, shows the whole
        if content.userInfo["half"] as? Bool == true { completionHandler([]); return }
        let quiet = content.userInfo["message"] as? Bool == false, own = content.userInfo["own"] as? Bool == true
        let body = content.body
        Task { @MainActor in completionHandler(PushCenter.shared.present(body: body, quiet: quiet, own: own)) }
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                            withCompletionHandler completionHandler: @escaping () -> Void) {
        let info = response.notification.request.content.userInfo
        let open = info["open"] as? String
        let hint = info["message"] as? Bool == true ? (info["chat"] as? String).flatMap(ChatHint.init(packed:)) : nil
        let dismissed = response.actionIdentifier == UNNotificationDismissActionIdentifier
        Task { @MainActor in
            if !dismissed {
                PushCenter.shared.tapped += 1
                PushCenter.shared.hint = hint
                // one that couldn't be read still opens the messages
                PushCenter.shared.link = open.flatMap { URL(string: $0) } ?? Site.instagram.inboxURL
            }
            completionHandler()
        }
    }
}
