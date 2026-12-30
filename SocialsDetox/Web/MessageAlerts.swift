import CryptoKit
import Foundation
import WebKit

/// Notifications of Instagram messages (build 741; Yali, Dec 30: who wrote and what, within minutes,
/// nothing popping up). Instagram's website can send notifications to a browser at an address it gives;
/// this gives it the relay's (relay/worker.js) with this phone's token in it. From then on Instagram
/// posts each notification, encrypted for this phone, to the relay, which has Apple deliver it; the
/// SocialsNotify extension opens it (Shared/PushCrypto.swift). Nothing runs here in the meantime.
@MainActor
final class MessageAlerts {
    static let shared = MessageAlerts()

    weak var store: WebViewStore?
    private var working = false
    /// the setting is being turned on: that registers by itself
    private var turningOn = false
    private var lastTry: Date?
    private var status = "nothing yet"
    private var waiting: [CheckedContinuation<Void, Never>] = []

    private static let doneKey = "push.registered"   // [fingerprint, date]

    private init() {
        PushCenter.shared.onToken = { [weak self] in
            guard let self else { return }
            self.waiting.forEach { $0.resume() }
            self.waiting = []
            self.sync("the phone's token")
        }
        PushCenter.shared.messagesShowing = { [weak self] in self?.readingMessages ?? false }
    }

    private struct Rules {
        /// the relay's address; empty until it's online (ci/relay.py puts it in the filters)
        var relay = ""
        var path = "/api/v1/web/push/register/"
        /// Instagram is told again this often (hours): it sometimes stops sending without a word
        var every = 12.0
    }

    private var rules: Rules {
        var out = Rules()
        guard let data = store?.filters.rulesJSON.data(using: .utf8),
              let all = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let push = (all["instagram"] as? [String: Any])?["push"] as? [String: Any] else { return out }
        out.relay = (push["relay"] as? String ?? "").trimmingCharacters(in: CharacterSet(charactersIn: "/ "))
        out.path = push["path"] as? String ?? out.path
        out.every = (push["every"] as? NSNumber)?.doubleValue ?? out.every
        return out
    }

    // MARK: - The setting

    /// Turns the setting on or off. Returns what's in the way, if anything is.
    func set(_ on: Bool) async -> String? {
        guard let store else { return nil }
        guard on else {
            store.prefs.messageAlerts = false
            UserDefaults.standard.removeObject(forKey: Self.doneKey)
            PushCenter.shared.stop()
            status = "turned off"
            return nil
        }
        turningOn = true
        defer { turningOn = false }
        if rules.relay.isEmpty { await store.refreshFilters(force: true) }
        guard !rules.relay.isEmpty else { return "The relay isn't set up yet." }
        store.prefs.messageAlerts = true
        guard await PushCenter.shared.ask() else {
            store.prefs.messageAlerts = false
            return "Turn on notifications for Socials in the iPhone's Settings first."
        }
        if PushCenter.shared.token == nil {
            // iOS answers within a second or so; without a connection, not at all
            await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
                waiting.append(done)
                DispatchQueue.main.asyncAfter(deadline: .now() + 10) { [weak self] in
                    self?.waiting.forEach { $0.resume() }
                    self?.waiting = []
                }
            }
        }
        for _ in 0..<40 where working { try? await Task.sleep(nanoseconds: 250_000_000) }
        return await register("turned on", force: true)
    }

    // MARK: - Telling Instagram

    /// Tells Instagram where to send notifications, if it's time to.
    func sync(_ why: String) {
        guard store?.prefs.messageAlerts == true, !working, !turningOn else { return }
        if let lastTry, Date().timeIntervalSince(lastTry) < 60 { return }
        Task { _ = await register(why, force: false) }
    }

    private func register(_ why: String, force: Bool) async -> String? {
        guard let store, !working else { return nil }
        working = true
        defer { working = false }
        let rules = self.rules
        guard !rules.relay.isEmpty else { status = "no relay in the filters"; return "The relay isn't set up yet." }
        guard let token = PushCenter.shared.token else {
            status = "no token from Apple" + (PushCenter.shared.tokenProblem.map { " (" + $0 + ")" } ?? "")
            return "Apple didn't answer. It's tried again the next time you open the app."
        }
        guard let keys = PushKeys.loadOrMake(), let publicKey = keys.publicKey else {
            status = "no keys (keychain)"
            return "The phone's keychain didn't take the keys."
        }
        let view = store.webView(for: .instagram)
        guard let host = view.url?.host?.lowercased(), host == "www.instagram.com", !view.isLoading else {
            status = "waiting for Instagram's page"
            return force ? "Open Instagram once, then it's on." : nil
        }
        let cookies = await view.configuration.websiteDataStore.httpCookieStore.allCookies()
            .filter { $0.domain.hasSuffix("instagram.com") }
        func cookie(_ name: String) -> String { cookies.first { $0.name == name }?.value ?? "" }
        let user = cookie("ds_user_id")
        guard !user.isEmpty, !cookie("csrftoken").isEmpty else {
            status = "not signed in to Instagram"
            return "Sign in to Instagram first."
        }

        let endpoint = "\(rules.relay)/to/\(token)"
        let mark = SHA256.hash(data: Data("\(endpoint)|\(user)|\(PushCrypto.base64url(publicKey))".utf8))
            .prefix(8).map { String(format: "%02x", $0) }.joined()
        let done = UserDefaults.standard.stringArray(forKey: Self.doneKey) ?? []
        if !force, done.count == 2, done[0] == mark, let at = Double(done[1]),
           Date().timeIntervalSince1970 - at < rules.every * 3600 {
            return nil
        }
        lastTry = Date()
        guard let file = Bundle.main.url(forResource: "push-register", withExtension: "js"),
              let script = try? String(contentsOf: file, encoding: .utf8) else { status = "script missing"; return nil }
        let arguments: [String: Any] = ["path": rules.path, "endpoint": endpoint, "p256dh": PushCrypto.base64url(publicKey),
                                        "auth": PushCrypto.base64url(keys.auth), "csrf": cookie("csrftoken"), "mid": cookie("mid")]
        let time = Date().formatted(date: .abbreviated, time: .shortened)
        do {
            let answer = try await view.callAsyncJavaScript(script, arguments: arguments, in: nil, contentWorld: .page) as? String ?? ""
            let result = (try? JSONSerialization.jsonObject(with: Data(answer.utf8))) as? [String: Any] ?? [:]
            let detail = "HTTP \((result["http"] as? NSNumber)?.intValue ?? 0), \(result["had"] as? String ?? "?")"
            if result["ok"] as? Bool == true {
                UserDefaults.standard.set([mark, String(Date().timeIntervalSince1970)], forKey: Self.doneKey)
                status = "Instagram said ok on \(time) (\(why); \(detail))"
                return nil
            }
            status = "Instagram refused on \(time) (\(why); \(detail)): \(result["text"] as? String ?? "")"
        } catch {
            status = "the page didn't run it on \(time) (\(why)): \(error.localizedDescription)"
        }
        return "Instagram didn't accept it. Tell Claude: Settings, Diagnostics, Copy diagnostics."
    }

    // MARK: - While you're in the app

    private var readingMessages: Bool {
        guard let store, store.activeSite == .instagram, UIApplication.shared.applicationState == .active else { return false }
        return store.webView(for: .instagram).url?.path.hasPrefix("/direct") == true
    }

    /// Instagram's page moved, or the app came back: notifications of messages you're reading go.
    func looked() {
        if store?.prefs.messageAlerts == true, readingMessages { PushCenter.shared.clearMessages() }
    }

    // MARK: - Diagnostics

    func report() async -> [String] {
        let on = store?.prefs.messageAlerts == true
        let log = PushLog.load()
        let relay = rules.relay
        let permission = await PushCenter.shared.permission()
        let problem = PushCenter.shared.tokenProblem.map { " (" + $0 + ")" } ?? ""
        let token = PushCenter.shared.token == nil ? "no" + problem : "yes"
        let keys = PushKeys.load() == nil ? "no" : "yes"
        var lines = ["", "==== Message notifications"]
        lines.append("setting \(on ? "on" : "off"), iOS: \(permission), token \(token), keys \(keys)")
        lines.append("relay: \(relay.isEmpty ? "not set up" : relay)")
        lines.append("Instagram: \(status)")
        lines.append("came in: messages \(log.messages), others \(log.others), couldn't be opened \(log.failed); tapped \(PushCenter.shared.tapped)")
        if !relay.isEmpty, let url = URL(string: relay + "/") {
            // may well fail without a VPN where workers.dev is blocked: the notifications don't need this
            let answer = try? await URLSession.shared.data(for: URLRequest(url: url, timeoutInterval: 6))
            lines.append("relay answers: \(answer.map { String(decoding: $0.0.prefix(120), as: UTF8.self) } ?? "no (it can still work)")")
        }
        return lines + log.last
    }
}
