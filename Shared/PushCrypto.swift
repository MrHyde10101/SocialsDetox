import CryptoKit
import Foundation
import Security

// Instagram's notifications on their way to the phone (build 741). Instagram encrypts each one for the
// keys made here (web push: RFC 8291 "aes128gcm", or its older draft "aesgcm", which Instagram uses);
// the relay (relay/worker.js) and Apple only carry it. Used by the app and by the SocialsNotify
// extension, which iOS starts for each notification, also when the app is closed.

/// The phone's keys for Instagram's notifications. The secret half never leaves the phone.
struct PushKeys: Codable, Equatable {
    /// P-256 private key, 32 bytes
    var secret: Data
    /// web push's shared "auth" secret, 16 bytes
    var auth: Data

    static func make() -> PushKeys {
        let auth = SymmetricKey(size: .bits128).withUnsafeBytes { Data($0) }
        return PushKeys(secret: P256.KeyAgreement.PrivateKey().rawRepresentation, auth: auth)
    }

    /// The public half, as web push sends it (65 bytes, uncompressed).
    var publicKey: Data? {
        (try? P256.KeyAgreement.PrivateKey(rawRepresentation: secret))?.publicKey.x963Representation
    }

    private static let account = "push-keys"

    static func load() -> PushKeys? {
        PushStore.read(account).flatMap { try? JSONDecoder().decode(PushKeys.self, from: $0) }
    }

    static func loadOrMake() -> PushKeys? {
        if let keys = load() { return keys }
        let keys = make()
        guard let data = try? JSONEncoder().encode(keys), PushStore.write(account, data) else { return nil }
        return keys
    }
}

/// A corner of the keychain the app and the extension share (the only keychain group both have, so
/// it needn't be named). Readable while the phone is locked, once it's been unlocked after a restart.
enum PushStore {
    private static let service = "com.yali.SocialsDetox.push"

    private static func query(_ account: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service,
         kSecAttrAccount as String: account]
    }

    static func read(_ account: String) -> Data? {
        var q = query(account)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess else { return nil }
        return out as? Data
    }

    @discardableResult
    static func write(_ account: String, _ data: Data) -> Bool {
        let status = SecItemUpdate(query(account) as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if status == errSecSuccess { return true }
        guard status == errSecItemNotFound else { return false }
        var q = query(account)
        q[kSecValueData as String] = data
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        return SecItemAdd(q as CFDictionary, nil) == errSecSuccess
    }
}

/// What came in, for Settings → Diagnostics: counts, and what the last ones looked like (never who
/// wrote or what they wrote).
struct PushLog: Codable {
    var messages = 0
    var others = 0
    var failed = 0
    var last: [String] = []

    private static let account = "push-log"

    static func load() -> PushLog {
        PushStore.read(account).flatMap { try? JSONDecoder().decode(PushLog.self, from: $0) } ?? PushLog()
    }

    static func add(_ line: String, _ count: WritableKeyPath<PushLog, Int>) {
        var log = load()
        log[keyPath: count] += 1
        log.last.append(ISO8601DateFormatter().string(from: Date()) + " " + line)
        if log.last.count > 12 { log.last.removeFirst(log.last.count - 12) }
        if let data = try? JSONEncoder().encode(log) { PushStore.write(account, data) }
    }
}

enum PushCrypto {
    enum Problem: Error { case noKeys, empty, tooBig, unknownEncoding(String), badHeaders, badKey, badPadding }

    /// The relay's `w`: the encrypted message as it came from Instagram, and its two headers.
    static func open(_ w: [String: Any], keys: PushKeys?) throws -> Data {
        guard let keys else { throw Problem.noKeys }
        if let missing = w["x"] as? String { throw missing == "empty" ? Problem.empty : Problem.tooBig }
        guard let body = (w["b"] as? String).flatMap({ Data(base64Encoded: $0) }) else { throw Problem.badHeaders }
        let encoding = w["e"] as? String ?? ""
        switch encoding {
        case "aesgcm":
            guard let salt = (w["s"] as? String).flatMap(base64url), let sender = (w["k"] as? String).flatMap(base64url) else {
                throw Problem.badHeaders
            }
            return try openDraft(body, salt: salt, sender: sender, keys: keys)
        case "aes128gcm":
            return try openStandard(body, keys: keys)
        default:
            throw Problem.unknownEncoding(encoding)
        }
    }

    /// "aesgcm" (draft-ietf-webpush-encryption-04): salt and sender's key in headers, padding in front.
    static func openDraft(_ body: Data, salt: Data, sender: Data, keys: PushKeys) throws -> Data {
        let (shared, mine) = try agree(sender, keys)
        let one = Data([1]), length = Data([0, 65])
        let prk = hmac(salt, hmac(hmac(keys.auth, shared), join(label("Content-Encoding: auth"), one)))
        let context = join(label("P-256"), length, mine, length, sender)
        let key = hmac(prk, join(label("Content-Encoding: aesgcm"), context, one)).prefix(16)
        let nonce = hmac(prk, join(label("Content-Encoding: nonce"), context, one)).prefix(12)
        let plain = try decrypt(body, key: key, nonce: nonce)
        guard plain.count >= 2 else { throw Problem.badPadding }
        let padding = Int(plain[0]) << 8 | Int(plain[1])
        guard plain.count >= 2 + padding else { throw Problem.badPadding }
        return Data(plain.dropFirst(2 + padding))
    }

    /// "aes128gcm" (RFC 8188 and 8291): salt and sender's key at the start of the body, padding behind.
    static func openStandard(_ whole: Data, keys: PushKeys) throws -> Data {
        let body = Data(whole)
        guard body.count > 21 else { throw Problem.badHeaders }
        let salt = Data(body[0..<16])
        let length = Int(body[20])
        guard length == 65, body.count > 21 + length else { throw Problem.badHeaders }
        let sender = Data(body[21..<(21 + length)])
        let (shared, mine) = try agree(sender, keys)
        let one = Data([1])
        let secret = hmac(hmac(keys.auth, shared), join(label("WebPush: info"), mine, sender, one))
        let prk = hmac(salt, secret)
        let key = hmac(prk, join(label("Content-Encoding: aes128gcm"), one)).prefix(16)
        let nonce = hmac(prk, join(label("Content-Encoding: nonce"), one)).prefix(12)
        let plain = try decrypt(Data(body[(21 + length)...]), key: key, nonce: nonce)
        guard let end = plain.lastIndex(where: { $0 != 0 }), plain[end] == 2 else { throw Problem.badPadding }
        return Data(plain[0..<end])
    }

    private static func agree(_ sender: Data, _ keys: PushKeys) throws -> (shared: Data, mine: Data) {
        guard let mine = try? P256.KeyAgreement.PrivateKey(rawRepresentation: keys.secret),
              let theirs = try? P256.KeyAgreement.PublicKey(x963Representation: sender) else { throw Problem.badKey }
        let shared = try mine.sharedSecretFromKeyAgreement(with: theirs)
        return (shared.withUnsafeBytes { Data($0) }, mine.publicKey.x963Representation)
    }

    private static func decrypt(_ body: Data, key: Data, nonce: Data) throws -> Data {
        guard body.count >= 16 else { throw Problem.badPadding }
        let box = try AES.GCM.SealedBox(nonce: AES.GCM.Nonce(data: nonce), ciphertext: Data(body.dropLast(16)), tag: Data(body.suffix(16)))
        return Data(try AES.GCM.open(box, using: SymmetricKey(data: key)))
    }

    private static func hmac(_ key: Data, _ message: Data) -> Data {
        Data(HMAC<SHA256>.authenticationCode(for: message, using: SymmetricKey(data: key)))
    }

    /// a label as web push writes them: the text and a zero byte
    private static func label(_ text: String) -> Data { Data(text.utf8 + [0]) }

    private static func join(_ parts: Data...) -> Data {
        var all = Data()
        for part in parts { all.append(part) }
        return all
    }

    static func base64url(_ text: String) -> Data? {
        var t = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        while t.count % 4 != 0 { t += "=" }
        return Data(base64Encoded: t)
    }

    static func base64url(_ data: Data) -> String {
        data.base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }
}

/// An opened notification: what to show, and what a tap opens.
struct PushNote: Equatable {
    var isMessage: Bool
    var title: String
    var body: String
    /// notifications of one chat are grouped
    var thread: String
    var url: URL
    /// what it looked like, without names or text (for the diagnostics)
    var shape: String

    static let site = "https://www.instagram.com"

    init?(_ data: Data) {
        guard let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return nil }
        func text(_ value: Any?) -> String {
            if let s = value as? String { return s }
            if let n = value as? NSNumber { return n.stringValue }
            return ""
        }
        var params: [String: String] = [:]
        for (key, value) in object["params"] as? [String: Any] ?? [:] { params[key] = text(value) }
        let type = text(object["type"]), href = text(object["href"]), chat = text(object["t"]), id = text(object["n"])
        let message = text(object["message"])

        let lower = (type + " " + href).lowercased()
        isMessage = lower.contains("direct") || lower.contains("msg") || id.hasPrefix("mid.")
            || params["mid"]?.hasPrefix("mid.") == true || (params["ts"] != nil && params["cc"] != nil)

        (title, body) = isMessage ? Self.split(message, chat: chat) : ("Instagram", message)
        if body.isEmpty { body = isMessage ? "New message" : "New notification" }
        thread = isMessage ? "chat-" + (params["f"] ?? (chat.isEmpty ? title : chat)) : "instagram"
        url = Self.link(href, isMessage: isMessage)

        let found = params.keys.sorted().map { "\($0)=\(Self.mask(params[$0] ?? ""))" }.joined(separator: " ")
        shape = "\(isMessage ? "message" : "other"): type \(type.isEmpty ? "-" : String(type.prefix(40))), href \(href.isEmpty ? "-" : Self.maskPath(href)), "
            + "t \(chat.count) chars\(!chat.isEmpty && message.hasPrefix(chat) ? " (starts the text)" : ""), n \(Self.mask(id)), "
            + "text \(message.count) chars\(message.contains(": ") ? " with a colon" : ""), keys \(object.keys.sorted().joined(separator: ",")), params \(found.isEmpty ? "-" : found)"
    }

    /// "maya: hi" in her own chat is shown as "maya" and "hi"; in a group, under the group's name with
    /// hers left in the text. "[account] " in front (several accounts on one phone) goes.
    static func split(_ message: String, chat: String) -> (String, String) {
        var text = message.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.hasPrefix("["), let end = text.range(of: "] "), text.distance(from: text.startIndex, to: end.lowerBound) <= 40 {
            text = String(text[end.upperBound...])
        }
        let name = chat.trimmingCharacters(in: .whitespacesAndNewlines)
        if !name.isEmpty {
            return (name, text.hasPrefix(name + ": ") ? String(text.dropFirst(name.count + 2)) : text)
        }
        if let colon = text.range(of: ": ") {
            let who = text[..<colon.lowerBound]
            if !who.isEmpty, who.count <= 60, !who.contains("\n") { return (String(who), String(text[colon.upperBound...])) }
        }
        return ("Instagram", text)
    }

    /// The chat (or whatever it's about) on instagram.com; the inbox when a message doesn't say which.
    static func link(_ href: String, isMessage: Bool) -> URL {
        let inbox = URL(string: site + "/direct/inbox/")!, home = URL(string: site + "/")!
        let fallback = isMessage ? inbox : home
        // the app's own kind of address: instagram://direct_v2?id=123…
        if let match = href.range(of: #"direct_v2\?(?:[^#]*&)?(?:id|thread_id)=([0-9]+)"#, options: .regularExpression) {
            let id = href[match].split(separator: "=").last.map(String.init) ?? ""
            if !id.isEmpty { return URL(string: "\(site)/direct/t/\(id)/") ?? fallback }
        }
        guard !href.isEmpty, let url = URL(string: href, relativeTo: home)?.absoluteURL,
              url.scheme == "https" || url.scheme == "http", let host = url.host?.lowercased(),
              host == "instagram.com" || host.hasSuffix(".instagram.com") else { return fallback }
        if isMessage, !url.path.hasPrefix("/direct") { return inbox }
        return url
    }

    private static func mask(_ value: String) -> String {
        if value.isEmpty { return "-" }
        if value.hasPrefix("mid.") { return "mid" }
        return value.allSatisfy(\.isNumber) ? "#\(value.count)" : "a\(value.count)"
    }

    /// An address with its numbers and names out: "https://www.instagram.com/direct/t/#17/".
    private static func maskPath(_ href: String) -> String {
        let known: Set<String> = ["https:", "http:", "instagram:", "www.instagram.com", "instagram.com", "direct", "direct_v2", "t", "inbox", "p", "reel", "stories", "accounts", "activity", ""]
        let path = href.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false)
        let shown = path[0].split(separator: "/", omittingEmptySubsequences: false).map { known.contains(String($0)) ? String($0) : mask(String($0)) }.joined(separator: "/")
        guard path.count > 1 else { return shown }
        let names = path[1].split(separator: "&").map { $0.split(separator: "=", omittingEmptySubsequences: false) }
            .map { "\($0.first ?? "")=\(mask($0.count > 1 ? String($0[1]) : ""))" }
        return shown + "?" + names.joined(separator: "&")
    }
}
