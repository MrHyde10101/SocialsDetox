import UserNotifications

/// iOS starts this for each notification that comes through the relay, before showing it, also when the
/// app is closed: it opens Instagram's encrypted message with the phone's key, puts in who wrote and what,
/// and makes it look like a message from that person, with their picture (Shared/MessageLook.swift). If
/// opening it fails, "Socials: New notification" (the relay's own text) is shown. A long message comes in two
/// halves, which are put together first (PushHalf).
final class NotificationService: UNNotificationServiceExtension {
    private let lock = NSLock()
    private var show: ((UNNotificationContent) -> Void)?
    private var content = UNMutableNotificationContent()

    override func didReceive(_ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
        show = contentHandler
        content = (request.content.mutableCopy() as? UNMutableNotificationContent) ?? content
        let sealed = request.content.userInfo["w"] as? [String: Any] ?? [:]
        Task { await read(sealed) }
    }

    private func read(_ came: [String: Any]) async {
        var sealed = came, how = ""
        let half = PushHalf(came)
        if let half {
            if let whole = await half.whole(waiting: 5) {
                sealed = whole
                how = half.front ? ", in two halves" : ", in two halves, its end later"
            } else if half.front {
                how = ", its beginning only"
            } else {
                // the beginning is on its way, and takes this one's place
                content.userInfo = ["half": true]
                finish(content)
                return
            }
        }
        let note: PushNote
        do {
            let alone = how.hasSuffix("only"), keys = PushKeys.load()
            let data = try alone ? PushCrypto.openFront(sealed, keys: keys) : PushCrypto.open(sealed, keys: keys)
            guard let opened = alone ? PushNote(front: data) : PushNote(data) else {
                PushLog.add("opened, but it isn't what was expected (\(data.count) bytes\(how))", \.failed)
                finish(content)
                return
            }
            note = opened
        } catch {
            PushLog.add("couldn't be opened: \(error), encoding \(sealed["e"] as? String ?? "-")\(how)", \.failed)
            finish(content)
            return
        }

        content.title = note.title
        content.body = note.body
        content.threadIdentifier = note.thread
        content.userInfo = ["open": note.url.absoluteString, "message": note.isMessage, "chat": note.hint.packed]
        guard note.isMessage else {
            // likes, follows and the rest: in the list, without a sound or lighting up the screen
            content.sound = nil
            content.interruptionLevel = .passive
            PushLog.add(note.shape + how, \.others)
            finish(content)
            return
        }
        var (sender, words, group) = (note.sender, note.words, note.under)
        let known = Faces.entry(id: note.hint.user, name: sender)
        if let known {
            // "maya_c: hi" under "Maya Cohen": her own chat, not a group
            if !note.hint.group, let other = group, known.names.contains(other) { (sender, group) = (other, nil) }
            // "maya sent you a photo.", with no name of its own
            if sender == "Instagram", let name = known.names.first {
                sender = name
                for name in known.names where words.hasPrefix(name + " ") {
                    words = String(words.dropFirst(name.count + 1))
                    words = words.prefix(1).uppercased() + words.dropFirst()
                }
                content.title = sender
                content.body = words
            }
        }
        // the kept picture if it's still the same one, else the notification's own, else the kept one
        var picture: Data?, from = "none"
        if let known, note.picture.isEmpty || Faces.path(note.picture) == known.path { picture = Faces.picture(known); from = "kept" }
        if picture == nil, !note.picture.isEmpty { picture = await Faces.fetch(note.picture, within: 8); from = "fetched" }
        if picture == nil, let known { picture = Faces.picture(known); from = "kept, older" }
        PushLog.add(note.shape + how + ", picture \(picture == nil ? "none" : from)", \.messages)
        guard sender != "Instagram" else { finish(content); return }
        let id = note.hint.user.isEmpty ? known?.id ?? "" : note.hint.user
        finish(await MessageLook.dress(content, sender: sender, id: id, group: group, body: words, picture: picture))
    }

    /// iOS gives it about half a minute: then what there is.
    override func serviceExtensionTimeWillExpire() { finish(content) }

    private func finish(_ content: UNNotificationContent) {
        lock.lock()
        let show = self.show
        self.show = nil
        lock.unlock()
        show?(content)
    }
}
