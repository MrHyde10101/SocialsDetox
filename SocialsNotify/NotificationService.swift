import UserNotifications

/// iOS starts this for each notification that comes through the relay, before showing it, also when the
/// app is closed: it opens Instagram's encrypted message with the phone's key and puts in who wrote and
/// what. If that fails, "Instagram: New notification" (the relay's own text) is shown.
final class NotificationService: UNNotificationServiceExtension {
    private var show: ((UNNotificationContent) -> Void)?
    private var content = UNMutableNotificationContent()

    override func didReceive(_ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
        show = contentHandler
        content = (request.content.mutableCopy() as? UNMutableNotificationContent) ?? content
        let sealed = request.content.userInfo["w"] as? [String: Any] ?? [:]
        let way = "by " + (sealed["r"] as? String ?? "?") + ", "   // which sign-up works (MessageAlerts)
        do {
            let data = try PushCrypto.open(sealed, keys: PushKeys.load())
            guard let note = PushNote(data) else {
                PushLog.add(way + "opened, but it isn't what was expected (\(data.count) bytes)", \.failed)
                finish()
                return
            }
            content.title = note.title
            content.body = note.body
            content.threadIdentifier = note.thread
            content.userInfo = ["open": note.url.absoluteString, "message": note.isMessage]
            if !note.isMessage {
                // likes, follows and the rest: in the list, without a sound or lighting up the screen
                content.sound = nil
                content.interruptionLevel = .passive
            }
            PushLog.add(way + note.shape, note.isMessage ? \.messages : \.others)
        } catch {
            PushLog.add(way + "couldn't be opened: \(error), encoding \(sealed["e"] as? String ?? "-")", \.failed)
        }
        finish()
    }

    override func serviceExtensionTimeWillExpire() { finish() }

    private func finish() {
        show?(content)
        show = nil
    }
}
