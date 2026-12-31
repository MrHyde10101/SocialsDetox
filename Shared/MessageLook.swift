import Intents
import UserNotifications

/// Makes a notification look like a message from someone (build 771; Yali, Dec 31: "with the persons
/// profile pic"): iOS shows the sender's picture and name in place of the app's icon, which goes small in
/// its corner. Used by the SocialsNotify extension and, for messages that come while you're in Instagram,
/// by the app. Needs "Communication Notifications" switched on for the app on Apple's website; a build made
/// without it (SocialsLook false in Info.plist, see ci/asc.py) shows the picture small on the right.
enum MessageLook {
    static var full: Bool { Bundle.main.object(forInfoDictionaryKey: "SocialsLook") as? Bool != false }

    static func dress(_ content: UNMutableNotificationContent, sender: String, id: String, group: String?, body: String,
                      picture: Data?) async -> UNNotificationContent {
        guard !sender.isEmpty else { return content }
        guard full else {
            if let picture, let attachment = attach(picture) { content.attachments = [attachment] }
            return content
        }
        let image = picture.map { INImage(imageData: $0) }
        let person = INPerson(personHandle: INPersonHandle(value: id.isEmpty ? sender : id, type: .unknown), nameComponents: nil,
                              displayName: sender, image: image, contactIdentifier: nil, customIdentifier: id.isEmpty ? nil : id)
        let intent = INSendMessageIntent(recipients: nil, outgoingMessageType: .outgoingMessageText, content: body,
                                         speakableGroupName: group.map { INSpeakableString(spokenPhrase: $0) },
                                         conversationIdentifier: content.threadIdentifier, serviceName: nil, sender: person, attachments: nil)
        if group != nil, let image { intent.setImage(image, forParameterNamed: \.speakableGroupName) }
        let interaction = INInteraction(intent: intent, response: nil)
        interaction.direction = .incoming
        try? await interaction.donate()
        let plain = (content.title, content.body)
        content.body = body
        if let dressed = try? content.updating(from: intent) { return dressed }
        (content.title, content.body) = plain
        return content
    }

    private static func attach(_ picture: Data) -> UNNotificationAttachment? {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".jpg")
        guard (try? picture.write(to: file)) != nil else { return nil }
        return try? UNNotificationAttachment(identifier: "face", url: file, options: nil)   // (iOS moves the file away)
    }
}
