import CryptoKit
import Foundation
import UserNotifications
import WebKit

/// Notifications of Instagram messages (build 741; Yali, Dec 30: who wrote and what, within minutes,
/// nothing popping up). Instagram's website can send notifications to a browser at an address it gives;
/// this gives it the relay's (relay/worker.js) with this phone's token in it. From then on Instagram
/// posts each notification, encrypted for this phone, to the relay, which has Apple deliver it; the
/// SocialsNotify extension opens it (Shared/PushCrypto.swift). Nothing runs here in the meantime.
///
/// On Dec 31 Instagram said ok to that and never sent anything to the relay. So since build 761 it's
/// told as from a desktop browser (SignUpPage), and also with an address at Mozilla's push service, the
/// one Firefox uses, where the relay listens. Which of these are done is in the filters
/// (instagram.push.signups), and each notification says which way it came (Diagnostics). It worked
/// through Mozilla; nothing ever came to the relay's own address, so only Mozilla's is left (filters v50).
///
/// Since build 771 also: the latest chats, read from Instagram's page (inbox-look.js), so that a tap
/// opens the right one and the notification has the sender's picture; and messages that come while
/// you're in Instagram itself, away from the messages (`unread`).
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
        /// the ways it's told, one after the other (the last one stays, if Instagram keeps only one)
        var signUps = [SignUp(address: "relay", desktop: true), SignUp(address: "mozilla", desktop: true)]
        /// Instagram's public key, for an address at Mozilla that only Instagram can send to; may be empty
        var key = ""
        /// what the hidden page says it is; empty: Safari on a Mac
        var agent = ""
        /// more headers for the request
        var headers: [String: String] = [:]
        /// where Instagram's website reads its inbox from
        var inbox = "/api/v1/direct_v2/inbox/?persistentBadging=true&folder=&limit=20&thread_message_limit=1"
    }

    private struct SignUp {
        /// "relay" (Instagram sends to the relay itself) or "mozilla" (through Mozilla's push service)
        var address: String
        /// from a hidden page as a desktop browser gets it, or from the page you see
        var desktop: Bool
        var name: String { (desktop ? "desktop" : "phone") + "/" + address }
    }

    private var rules: Rules {
        var out = Rules()
        guard let data = store?.filters.rulesJSON.data(using: .utf8),
              let all = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let push = (all["instagram"] as? [String: Any])?["push"] as? [String: Any] else { return out }
        out.relay = (push["relay"] as? String ?? "").trimmingCharacters(in: CharacterSet(charactersIn: "/ "))
        out.path = push["path"] as? String ?? out.path
        out.every = (push["every"] as? NSNumber)?.doubleValue ?? out.every
        out.key = push["key"] as? String ?? ""
        out.agent = push["agent"] as? String ?? ""
        out.headers = push["headers"] as? [String: String] ?? [:]
        out.inbox = push["inbox"] as? String ?? out.inbox
        if let ways = push["signups"] as? [[String: Any]] {
            let read = ways.compactMap { way -> SignUp? in
                guard let address = way["address"] as? String, ["relay", "mozilla"].contains(address) else { return nil }
                return SignUp(address: address, desktop: way["desktop"] as? Bool ?? true)
            }
            if !read.isEmpty { out.signUps = read }
        }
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
        guard !rules.relay.isEmpty else { return "The relay's address isn't here yet. Try again in a few minutes." }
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
        let problem = await register("turned on", force: true)
        if problem == nil { _ = await look("turned on") }
        return problem
    }

    // MARK: - Telling Instagram

    /// Tells Instagram where to send notifications, if it's time to.
    func sync(_ why: String) {
        guard store?.prefs.messageAlerts == true, !working, !turningOn else { return }
        let due = lastTry.map { Date().timeIntervalSince($0) >= 60 } ?? true
        Task {
            if due { _ = await register(why, force: false) }
            if lastLook.map({ Date().timeIntervalSince($0) >= 600 }) ?? true { _ = await look(why) }
        }
    }

    private func register(_ why: String, force: Bool) async -> String? {
        guard let store, !working else { return nil }
        working = true
        defer { working = false }
        let rules = self.rules
        guard !rules.relay.isEmpty else { status = "no relay in the filters"; return "The relay's address isn't here yet. Try again in a few minutes." }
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

        let plan = rules.signUps.map(\.name).joined(separator: ",") + "|\(rules.key)|\(rules.agent)|\(rules.headers.sorted { $0.key < $1.key })"
        let mark = SHA256.hash(data: Data("\(rules.relay)|\(token)|\(user)|\(PushCrypto.base64url(publicKey))|\(plan)".utf8))
            .prefix(8).map { String(format: "%02x", $0) }.joined()
        let done = UserDefaults.standard.stringArray(forKey: Self.doneKey) ?? []
        if !force, done.count == 2, done[0] == mark, let at = Double(done[1]),
           Date().timeIntervalSince1970 - at < rules.every * 3600 {
            return nil
        }
        lastTry = Date()
        guard let file = Bundle.main.url(forResource: "push-register", withExtension: "js"),
              let script = try? String(contentsOf: file, encoding: .utf8) else { status = "script missing"; return nil }

        let time = Date().formatted(date: .abbreviated, time: .shortened)
        status = "being told since \(time) (\(why))"
        var page: SignUpPage?
        if rules.signUps.contains(where: \.desktop) {
            page = SignUpPage(agent: rules.agent)
            await page?.load()
        }
        defer { page?.close() }
        var said: [String] = [], accepted = 0
        for way in rules.signUps {
            guard let endpoint = await address(way, rules: rules, token: token, said: &said) else { continue }
            let from = way.desktop ? page?.view ?? view : view
            if way.desktop, page?.problem != nil { said.append("\(way.name): the desktop page didn't load (\(page?.problem ?? ""))"); continue }
            // read here: loading the desktop page can renew it
            let now = await from.configuration.websiteDataStore.httpCookieStore.allCookies().filter { $0.domain.hasSuffix("instagram.com") }
            func value(_ name: String) -> String { now.first { $0.name == name }?.value ?? "" }
            let arguments: [String: Any] = ["path": rules.path, "endpoint": endpoint, "p256dh": PushCrypto.base64url(publicKey),
                                            "auth": PushCrypto.base64url(keys.auth), "csrf": value("csrftoken"), "mid": value("mid"),
                                            "more": rules.headers]
            do {
                let answer = try await from.callAsyncJavaScript(script, arguments: arguments, in: nil, contentWorld: .page) as? String ?? ""
                let result = (try? JSONSerialization.jsonObject(with: Data(answer.utf8))) as? [String: Any] ?? [:]
                let ok = result["ok"] as? Bool == true
                if ok { accepted += 1 }
                said.append("\(way.name): \(ok ? "ok" : "refused"), HTTP \((result["http"] as? NSNumber)?.intValue ?? 0), \(result["had"] as? String ?? "?")"
                            + (ok ? "" : ", " + (result["text"] as? String ?? "")))
            } catch {
                said.append("\(way.name): the page didn't run it (\(error.localizedDescription))")
            }
        }
        status = "told on \(time) (\(why)); " + said.joined(separator: "; ")
        guard accepted > 0 else { return "Instagram didn't accept it. Tell Claude: Settings, Diagnostics, Copy diagnostics." }
        // one of them didn't work (no connection to the relay, say): again in an hour
        let at = Date().timeIntervalSince1970 - (accepted == rules.signUps.count ? 0 : max(0, rules.every - 1) * 3600)
        UserDefaults.standard.set([mark, String(at)], forKey: Self.doneKey)
        return nil
    }

    /// The address Instagram gets: the relay's own, or the one the relay has at Mozilla's push service.
    private func address(_ way: SignUp, rules: Rules, token: String, said: inout [String]) async -> String? {
        guard way.address == "mozilla" else { return "\(rules.relay)/to/\(token)?d=\(way.desktop ? "desktop" : "phone")" }
        guard var parts = URLComponents(string: "\(rules.relay)/listen/\(token)") else { return nil }
        if !rules.key.isEmpty { parts.queryItems = [URLQueryItem(name: "key", value: rules.key)] }
        guard let url = parts.url else { return nil }
        var request = URLRequest(url: url, timeoutInterval: 25)
        request.httpMethod = "POST"
        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            let answer = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
            if let endpoint = answer?["endpoint"] as? String, endpoint.hasPrefix("https://") { return endpoint }
            said.append("\(way.name): the relay has no address (HTTP \((response as? HTTPURLResponse)?.statusCode ?? 0) \(String(decoding: data.prefix(120), as: UTF8.self)))")
        } catch {
            said.append("\(way.name): the relay can't be reached (\(error.localizedDescription))")
        }
        return nil
    }

    // MARK: - The chats

    private static let chatsKey = "push.chats"
    /// the latest chats, the newest first (on the phone only)
    private lazy var chats: [Chat] = UserDefaults.standard.data(forKey: MessageAlerts.chatsKey)
        .flatMap { try? JSONDecoder().decode([Chat].self, from: $0) } ?? []
    private var lastLook: Date?
    private var lookNote = "not looked yet"
    private var keepingFaces = false

    /// Reads the latest chats in Instagram's page, if it's there and awake.
    private func look(_ why: String) async -> [InboxLook.Thread]? {
        guard let store, !store.isResting(.instagram) else { return nil }
        let view = store.webView(for: .instagram)
        guard view.url?.host?.lowercased() == "www.instagram.com", !view.isLoading,
              let file = Bundle.main.url(forResource: "inbox-look", withExtension: "js"),
              let script = try? String(contentsOf: file, encoding: .utf8) else { return nil }
        lastLook = Date()
        let cookies = await view.configuration.websiteDataStore.httpCookieStore.allCookies()
        let csrf = cookies.first { $0.name == "csrftoken" && $0.domain.hasSuffix("instagram.com") }?.value ?? ""
        let time = Date().formatted(date: .omitted, time: .shortened)
        let arguments: [String: Any] = ["path": rules.inbox, "csrf": csrf]
        let answer = try? await view.callAsyncJavaScript(script, arguments: arguments, in: nil, contentWorld: .page) as? String
        guard let answer, let found = try? JSONDecoder().decode(InboxLook.self, from: Data(answer.utf8)) else {
            lookNote = "no answer at \(time) (\(why))"
            return nil
        }
        lookNote = "\(found.threads.count) chats at \(time) (\(why); HTTP \(found.http)\(found.problem.isEmpty ? "" : ", " + found.problem))"
        guard !found.threads.isEmpty else { return nil }
        let new = found.threads.map(\.chat).filter { !$0.ids.isEmpty }
        let seen = Set(new.flatMap(\.ids))
        chats = Array((new + chats.filter { seen.isDisjoint(with: $0.ids) }).prefix(80))
        if let data = try? JSONEncoder().encode(chats) { UserDefaults.standard.set(data, forKey: Self.chatsKey) }
        keepFaces(new)
        return found.threads
    }

    /// The pictures of the people in the latest chats, for the notifications.
    private func keepFaces(_ chats: [Chat]) {
        guard !keepingFaces else { return }
        keepingFaces = true
        let people = chats.flatMap { $0.people.prefix(4) }.prefix(30)
        Task {
            var had = Set<String>()
            for person in people where had.insert(person.id).inserted && !person.picture.isEmpty {
                if Faces.entry(id: person.id, name: "")?.path == Faces.path(person.picture) { continue }
                if let data = await Faces.fetch(person.picture, within: 10) { Faces.keep(person, data) }
            }
            keepingFaces = false
        }
    }

    // MARK: - A tapped notification's chat

    private var following = 0
    private var tapNote = ""

    /// Where a tapped notification leads: its chat, if it's one of the latest; otherwise the list of
    /// chats, and from there its chat once Instagram's page can say which one it is.
    func address(for url: URL, _ hint: ChatHint?) -> URL {
        following += 1
        guard let hint else { tapNote = "not about a chat"; return url }
        let known = Chat.match(chats, hint)
        let first = (known?.ids ?? hint.numbers).first
        tapNote = known != nil ? "known chat" : first != nil ? "by the notification's number" : "not known, looking"
        let token = following
        Task { await follow(hint, tried: first.map { [$0] } ?? [], token: token) }
        return first.flatMap(Chat.address) ?? url
    }

    /// Instagram goes to the list of chats when it doesn't know a number: then the next one is tried.
    private func follow(_ hint: ChatHint, tried first: [String], token: Int) async {
        guard let store else { return }
        var tried = first, there = false, calm: Date?
        let start = Date()
        while Date().timeIntervalSince(start) < 25 {
            try? await Task.sleep(nanoseconds: 400_000_000)
            guard token == following else { return }
            guard store.activeSite == .instagram else {
                if Date().timeIntervalSince(start) > 8 { return }
                continue
            }
            let view = store.webView(for: .instagram)
            if view.isLoading { calm = nil; continue }
            let path = view.url?.path ?? ""
            if path.hasPrefix("/direct/t/") {
                there = true
                if let calm, Date().timeIntervalSince(calm) > 2.5 { tapNote += ": opened"; return }
                calm = calm ?? Date()
                continue
            }
            calm = nil
            guard path.hasPrefix("/direct") else {
                if there { return }   // you've gone on to something else
                continue
            }
            there = true
            let threads = await look("a tapped notification") ?? []
            let ids = (Chat.match(threads.map(\.chat), hint)?.ids ?? []) + hint.numbers
            guard token == following, view.url?.path == path else { return }
            guard let next = ids.first(where: { !tried.contains($0) }), let url = Chat.address(next) else {
                tapNote += tried.isEmpty ? ": no such chat among \(threads.count)" : ": Instagram went to the list, tried \(tried.count)"
                return
            }
            tried.append(next)
            tapNote += ", then looked up"
            store.open(url, in: .instagram)
        }
        tapNote += ": gave up"
    }

    // MARK: - While you're in the app

    private var told = Set<String>()
    private var ownShown = 0

    /// The number on Instagram's messages button went up while you're in Instagram, but not in your
    /// messages. Instagram may not send a notification then (you're there, after all): if none has come a
    /// few seconds later, the app shows one itself.
    func unread(from old: Int?, to new: Int) {
        guard let store, store.prefs.messageAlerts, let old, new > old, store.activeSite == .instagram, !readingMessages,
              UIApplication.shared.applicationState == .active else { return }
        Task {
            try? await Task.sleep(nanoseconds: 3_000_000_000)
            if let last = PushCenter.shared.lastMessage, Date().timeIntervalSince(last) < 15 { return }
            guard !readingMessages, let threads = await look("a new message") else { return }
            let now = Date().timeIntervalSince1970
            for thread in threads.prefix(5) {
                guard let last = thread.last, !last.mine, abs(now - last.at) < 90, told.insert("\(thread.ids.first ?? "") \(last.at)").inserted,
                      let person = thread.people.first(where: { $0.id == last.user }) ?? (thread.group ? nil : thread.people.first) else { continue }
                let name = person.name.isEmpty ? person.full : person.name
                let title = thread.group ? thread.title : name
                let content = UNMutableNotificationContent()
                content.title = title
                content.body = thread.group ? "\(name): \(last.text)" : last.text
                content.sound = .default
                content.threadIdentifier = "chat-" + (thread.ids.first ?? title)
                let hint = ChatHint(links: thread.ids, user: person.id, names: [title], group: thread.group)
                content.userInfo = ["open": PushNote.site + "/direct/inbox/", "message": true, "own": true, "chat": hint.packed]
                let picture = Faces.entry(id: person.id, name: name).flatMap(Faces.picture)
                PushCenter.shared.show(await MessageLook.dress(content, sender: name, id: person.id, group: thread.group ? title : nil,
                                                               body: last.text, picture: picture))
                ownShown += 1
            }
        }
    }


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
        lines.append("chats: \(lookNote); kept \(chats.count), pictures \(Faces.list().count), look: \(MessageLook.full ? "a person's" : "plain")")
        lines.append("last tapped: \(tapNote.isEmpty ? "none" : tapNote); shown by the app itself: \(ownShown)")
        lines.append("came in: messages \(log.messages), others \(log.others), couldn't be opened \(log.failed); tapped \(PushCenter.shared.tapped)")
        if !relay.isEmpty, let url = URL(string: relay + "/") {
            // may well fail without a VPN where workers.dev is blocked: the notifications don't need this
            let answer = try? await URLSession.shared.data(for: URLRequest(url: url, timeoutInterval: 6))
            lines.append("relay answers: \(answer.map { String(decoding: $0.0.prefix(120), as: UTF8.self) } ?? "no (it can still work)")")
            if let token = PushCenter.shared.token, let url = URL(string: "\(relay)/listen/\(token)") {
                let answer = try? await URLSession.shared.data(for: URLRequest(url: url, timeoutInterval: 6))
                lines.append("at Mozilla: \(answer.map { String(decoding: $0.0.prefix(160), as: UTF8.self) } ?? "no answer")")
            }
        }
        return lines + log.last
    }
}

/// Instagram's website as a desktop browser gets it, out of sight and only for as long as signing up
/// takes: the page alone, without its scripts, pictures and videos (the sign-up reads what it needs from
/// the page's text). It's signed in like the page you see, whose cookies it shares.
@MainActor
private final class SignUpPage: NSObject, WKNavigationDelegate {
    let view: WKWebView
    private(set) var problem: String?
    private var done: CheckedContinuation<Void, Never>?

    init(agent: String) {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.defaultWebpagePreferences.preferredContentMode = .desktop
        config.mediaTypesRequiringUserActionForPlayback = .all
        config.applicationNameForUserAgent = "Version/\(ProcessInfo.processInfo.operatingSystemVersion.majorVersion).0 Safari/605.1.15"
        let made = WKWebView(frame: CGRect(x: 0, y: 0, width: 1280, height: 800), configuration: config)
        if !agent.isEmpty { made.customUserAgent = agent }
        view = made
        super.init()
        view.navigationDelegate = self
    }

    func load() async {
        let rule = #"[{"trigger":{"url-filter":".*","resource-type":["image","style-sheet","script","font","media","svg-document","popup"]},"action":{"type":"block"}}]"#
        let list: WKContentRuleList? = await withCheckedContinuation { compiled in
            guard let store = WKContentRuleListStore.default() else { compiled.resume(returning: nil); return }
            store.compileContentRuleList(forIdentifier: "sign-up", encodedContentRuleList: rule) { list, _ in
                compiled.resume(returning: list)
            }
        }
        if let list { view.configuration.userContentController.add(list) }
        guard let url = URL(string: PushNote.site + "/") else { return }
        await withCheckedContinuation { (waiting: CheckedContinuation<Void, Never>) in
            done = waiting
            view.load(URLRequest(url: url))
            DispatchQueue.main.asyncAfter(deadline: .now() + 30) { [weak self] in self?.finish("30 seconds") }
        }
        if problem == nil, view.url?.host?.lowercased() != "www.instagram.com" || view.url?.path.hasPrefix("/accounts/login") == true {
            problem = "it went to \(view.url?.host ?? "nowhere")"
        }
    }

    private func finish(_ problem: String?) {
        guard let done else { return }
        self.done = nil
        self.problem = problem
        done.resume()
    }

    func close() {
        view.navigationDelegate = nil
        view.stopLoading()
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { finish(nil) }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { finish(error.localizedDescription) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { finish(error.localizedDescription) }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { finish("the page was closed by iOS") }

    /// Only Instagram's site: nothing may open the Instagram app or the App Store from here.
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction) async -> WKNavigationActionPolicy {
        let url = navigationAction.request.url
        let host = url?.host?.lowercased() ?? ""
        let fine = url?.scheme == "https" && (host == "instagram.com" || host.hasSuffix(".instagram.com"))
        return fine || navigationAction.targetFrame?.isMainFrame == false ? .allow : .cancel
    }
}
