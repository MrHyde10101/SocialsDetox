import Foundation

// Which chat a notification is about (build 771; Yali, Dec 31: a tap opened the list of chats, "not the
// specific chat"). What Instagram's notification says of its chat isn't always the number its website
// opens the chat by, so the app keeps a list of the latest chats from Instagram's own page
// (inbox-look.js) and looks the notification up in it.

/// What a notification says about its chat.
struct ChatHint: Codable, Equatable {
    /// the chat's numbers, as in its link
    var links: [String] = []
    /// its own number for the chat (`f`), of a kind not known for certain
    var number = ""
    /// the sender's Instagram number
    var user = ""
    /// the chat's or the sender's name
    var names: [String] = []
    var group = false

    /// The numbers its address may have, the likeliest first, for a chat that's not in the list: the short
    /// one is the kind Instagram's website shows in its addresses.
    var numbers: [String] { (number.count >= 14 ? [number] : []) + links.filter { $0 != number } }

    /// for the notification's userInfo, which takes plain values only
    var packed: String { (try? JSONEncoder().encode(self)).map { String(decoding: $0, as: UTF8.self) } ?? "" }
    init(links: [String] = [], number: String = "", user: String = "", names: [String] = [], group: Bool = false) {
        self.links = links; self.number = number; self.user = user; self.names = names; self.group = group
    }
    init?(packed: String) {
        guard let hint = try? JSONDecoder().decode(ChatHint.self, from: Data(packed.utf8)) else { return nil }
        self = hint
    }
}

struct Chat: Codable, Equatable {
    struct Person: Codable, Equatable {
        var id = ""
        var name = ""
        var full = ""
        var picture = ""
    }

    /// the numbers Instagram knows it by, the one its website uses first
    var ids: [String]
    var title: String
    var group: Bool
    var people: [Person]

    static func address(_ id: String) -> URL? {
        guard !id.isEmpty, id.allSatisfy({ $0.isASCII && $0.isNumber }) else { return nil }
        return URL(string: "https://www.instagram.com/direct/t/\(id)/")
    }

    /// The chat a notification is about: by its numbers, then by who wrote, then by name (only if one fits).
    static func match(_ chats: [Chat], _ hint: ChatHint) -> Chat? {
        let numbers = Set(hint.links + [hint.number]).subtracting([""])
        if let found = chats.first(where: { !numbers.isDisjoint(with: $0.ids) }) { return found }
        if !hint.group {
            if !hint.user.isEmpty, let found = chats.first(where: { !$0.group && $0.people.contains { $0.id == hint.user } }) { return found }
            // (some notifications give the other person's number as the chat's)
            if !hint.number.isEmpty, let found = chats.first(where: { !$0.group && $0.people.contains { $0.id == hint.number } }) { return found }
        }
        for name in hint.names where !name.isEmpty {
            let fits = chats.filter { chat in
                same(chat.title, name) || (!chat.group && chat.people.contains { same($0.name, name) || same($0.full, name) })
            }
            let right = fits.count > 1 ? fits.filter { $0.group == hint.group } : fits
            if right.count == 1 { return right[0] }
        }
        return nil
    }

    private static func same(_ a: String, _ b: String) -> Bool {
        let clean = { (s: String) in s.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
        return !clean(a).isEmpty && clean(a) == clean(b)
    }
}

/// One answer of inbox-look.js.
struct InboxLook: Decodable {
    struct Thread: Decodable {
        struct Last: Decodable {
            var user: String
            var mine: Bool
            var text: String
            /// seconds since 1970
            var at: Double
        }
        var ids: [String]
        var title: String
        var group: Bool
        var people: [Chat.Person]
        var last: Last?
        var chat: Chat { Chat(ids: ids, title: title, group: group, people: people) }
    }
    var http: Int
    var problem: String
    var threads: [Thread]
}

/// Pictures of the people you write with, small, kept where the notification extension finds them:
/// a notification can then show who wrote even when its own picture can't be fetched.
enum Faces {
    struct Entry: Codable, Equatable {
        var id: String
        var names: [String]
        /// the picture's address without its changing part
        var path: String
    }
    private static let index = "faces"
    private static let most = 40

    static func list() -> [Entry] {
        PushStore.read(index).flatMap { try? JSONDecoder().decode([Entry].self, from: $0) } ?? []
    }

    static func path(_ address: String) -> String { URL(string: address)?.path ?? "" }

    static func keep(_ person: Chat.Person, _ data: Data) {
        guard !person.id.isEmpty, data.count < 100_000 else { return }
        guard PushStore.write("face-" + person.id, data) else { return }
        var all = list().filter { $0.id != person.id }
        all.insert(Entry(id: person.id, names: [person.name, person.full].filter { !$0.isEmpty }, path: path(person.picture)), at: 0)
        for old in all.dropFirst(most) { PushStore.remove("face-" + old.id) }
        if let index = try? JSONEncoder().encode(Array(all.prefix(most))) { PushStore.write(self.index, index) }
    }

    static func entry(id: String, name: String) -> Entry? {
        let all = list()
        return all.first { !id.isEmpty && $0.id == id } ?? all.first { !name.isEmpty && $0.names.contains(name) }
    }

    static func picture(_ entry: Entry) -> Data? { PushStore.read("face-" + entry.id) }

    /// Only Instagram's own picture servers are asked.
    static func allowed(_ address: String) -> URL? {
        guard let url = URL(string: address), url.scheme == "https", let host = url.host?.lowercased(),
              ["cdninstagram.com", "fbcdn.net", "fbsbx.com"].contains(where: { host == $0 || host.hasSuffix("." + $0) }) else { return nil }
        return url
    }

    static func fetch(_ address: String, within seconds: Double) async -> Data? {
        guard let url = allowed(address),
              let (data, response) = try? await URLSession.shared.data(for: URLRequest(url: url, timeoutInterval: seconds)),
              (response as? HTTPURLResponse)?.statusCode == 200, response.mimeType?.hasPrefix("image/") == true,
              data.count > 100, data.count < 2_000_000 else { return nil }
        return data
    }
}
