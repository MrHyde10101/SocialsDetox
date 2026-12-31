import Foundation

// swiftc -o /tmp/pushtest Shared/PushCrypto.swift Shared/Chats.swift tests/push/main.swift && /tmp/pushtest tests/push/vectors.json
// (runs in CI before each build: there's no Swift where the app is written)

struct Case: Codable { let name: String?; let w: [String: Value]; let text: String }
enum Value: Codable {
    case number(Int), text(String)
    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if let n = try? c.decode(Int.self) { self = .number(n) } else { self = .text(try c.decode(String.self)) }
    }
    func encode(to encoder: Encoder) throws {}
    var any: Any { switch self { case .number(let n): return n; case .text(let s): return s } }
}
struct RFC: Codable { let secret, auth, `public`, text: String; let w: [String: Value] }
struct Long: Codable { let name, text: String; let halves: [[String: Value]] }
struct Vectors: Codable { let secret, auth, `public`: String; let cases: [Case]; let long: [Long]; let rfc: RFC }

var passed = 0, failures = 0
func check(_ ok: Bool, _ name: String) {
    if ok { passed += 1 } else { failures += 1; print("FAILED:", name) }
}
func keys(_ secret: String, _ auth: String) -> PushKeys {
    PushKeys(secret: PushCrypto.base64url(secret)!, auth: PushCrypto.base64url(auth)!)
}

let vectors = try JSONDecoder().decode(Vectors.self, from: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])))
let phone = keys(vectors.secret, vectors.auth)
check(phone.publicKey.map { PushCrypto.base64url($0) } == vectors.public, "the public key")
for c in vectors.cases {
    let w = c.w.mapValues(\.any)
    let opened = (try? PushCrypto.open(w, keys: phone)).map { String(decoding: $0, as: UTF8.self) }
    check(opened == c.text, c.name ?? "?")
    check((try? PushCrypto.open(w, keys: PushKeys.make())) == nil, "\(c.name ?? "?"): not with other keys")
    check((try? PushCrypto.open(w, keys: nil)) == nil, "\(c.name ?? "?"): not without keys")
}
let rfc = try PushCrypto.open(vectors.rfc.w.mapValues(\.any), keys: keys(vectors.rfc.secret, vectors.rfc.auth))
check(String(decoding: rfc, as: UTF8.self) == vectors.rfc.text, "RFC 8291's example")
check((try? PushCrypto.open(["v": 1, "x": "empty"], keys: phone)) == nil, "empty")
check((try? PushCrypto.open(["v": 1, "e": "aesgcm", "b": "AAAA"], keys: phone)) == nil, "headers missing")
check((try? PushCrypto.open(["v": 1, "e": "aes128gcm", "b": "AAAA"], keys: phone)) == nil, "too short")
let fresh = PushKeys.make()
check(fresh.secret.count == 32 && fresh.auth.count == 16 && fresh.publicKey?.count == 65, "new keys")

func note(_ json: String) -> PushNote? { PushNote(Data(json.utf8)) }
let first = PushNote(Data(vectors.cases[0].text.utf8))
check(first?.isMessage == true && first?.title == "maya" && first?.body == "שלום! are we on? 🙂", "sender and text")
check(first?.url.absoluteString == "https://www.instagram.com/direct/t/17842000000000001/", "opens the chat")
check(first.map { !$0.shape.contains("maya") && !$0.shape.contains("שלום") && !$0.shape.contains("17842000000000001") } == true, "the diagnostics don't say who or what: \(first?.shape ?? "")")

let group = note(#"{"type":"direct_v2_message","message":"maya: hi","t":"Trip","n":"mid.$abc","params":{"f":"99","ts":"1","cc":"2"}}"#)
check(group?.title == "Trip" && group?.body == "maya: hi" && group?.thread == "chat-99", "a group")
check(group?.url.absoluteString == "https://www.instagram.com/direct/inbox/", "no address: the inbox")
let own = note(#"{"message":"maya: hi: there","t":"maya","href":"/direct/t/5/"}"#)
check(own?.title == "maya" && own?.body == "hi: there" && own?.url.absoluteString == "https://www.instagram.com/direct/t/5/", "her own chat")
let photo = note(#"{"type":"direct_v2_message","message":"maya sent you a photo.","href":"instagram://direct_v2?id=340282366841710300949128&x=1"}"#)
check(photo?.title == "Instagram" && photo?.body == "maya sent you a photo." && photo?.url.absoluteString == "https://www.instagram.com/direct/t/340282366841710300949128/", "a photo, the app's own kind of address")
let several = note(#"{"type":"direct","message":"[me_too] maya: hi"}"#)
check(several?.title == "maya" && several?.body == "hi", "several accounts")
let like = note(#"{"type":"like","message":"leo liked your photo.","href":"https://www.instagram.com/p/ABC/"}"#)
check(like?.isMessage == false && like?.title == "Instagram" && like?.url.path == "/p/ABC", "a like isn't a message")
let elsewhere = note(#"{"type":"direct","message":"a: b","href":"https://example.com/direct/t/1/"}"#)
check(elsewhere?.url.absoluteString == "https://www.instagram.com/direct/inbox/", "only instagram.com is opened")
let fake = note(#"{"type":"direct","message":"a: b","href":"https://notinstagram.com/direct/t/1/"}"#)
check(fake?.url.host == "www.instagram.com", "nor a look-alike")
check(note(#"{"message":"","type":"direct"}"#)?.body == "New message", "no text")
check(note("[]") == nil && note("nope") == nil, "not what's expected")

// who wrote and in which chat (build 771)
check(first?.sender == "maya" && first?.words == "שלום! are we on? 🙂" && first?.under == nil, "her own chat: the sender")
check(first?.hint.links == ["17842000000000001"], "the chat's number from the link")
check(group?.sender == "maya" && group?.words == "hi" && group?.under == "Trip" && group?.hint.number == "99", "a group: who and where")
check(own?.sender == "maya" && own?.words == "hi: there" && own?.under == nil, "a colon in her text isn't a name")
let full = note(#"{"type":"direct_v2_message","message":"maya_c: note: hi","t":"Maya Cohen","ppu":"https://scontent.cdninstagram.com/a/b.jpg?x=1","params":{"f":"99","u":"77","ts":"1","cc":"2"}}"#)
check(full?.sender == "maya_c" && full?.words == "note: hi" && full?.under == "Maya Cohen" && full?.hint.user == "77" && full?.hint.names == ["Maya Cohen", "maya_c"], "two names of one person")
check(full?.picture == "https://scontent.cdninstagram.com/a/b.jpg?x=1" && full?.shape.contains("picture yes") == true && full?.shape.contains("cdninstagram") == false, "the picture's address")
let called = note(#"{"type":"direct_v2_message","message":"Maya C: hi","t":"Trip","params":{"aud_gn":"Trip","f":"99","ts":"1","cc":"2"}}"#)
check(called?.sender == "Maya C" && called?.words == "hi" && called?.under == "Trip" && called?.hint.group == true && called?.hint.names == ["Trip"], "a group that says so")
check(photo?.sender == "Instagram" && photo?.hint.names == [] && photo?.hint.links == ["340282366841710300949128"], "no name")
check(PushNote.numbers("https://www.instagram.com/direct/inbox/?thread_id=123456&x=9999999") == ["123456"], "only the chat's number")
check(ChatHint(packed: full!.hint.packed) == full?.hint && ChatHint(packed: "") == nil, "through the notification and back")

// shaped like the real ones of Dec 31, 2026 (names, numbers and text made up)
let real = note(#"{"type":"direct_v2_text","message":"are we still on for tonight","t":"maya_c","n":"0a1b2c","time":1798687360,"params":{"PushNotifID":"abc","a":"https://scontent-x.cdninstagram.com/v/t51/m.jpg?stp=x&oh=1","aud_sn":"me_x","badge":"1","bc":"{\"di\":1}","c":"direct_v2_text","cc":"7000000000000000001","collapse_key":"direct_v2_message","f":"104500000000001","ig":"direct_v2?id=340282366841710300949128123456789012345&x=30000000000000000000000000000000000","im":"are we still on for tonight","it":"maya_c","mid":"mid.$cAAA","s":"10000000077","t_id":"340282366841710300949128123456789012345","ts":"1798687360000","u":"100000001"}}"#)
check(real?.isMessage == true && real?.sender == "maya_c" && real?.words == "are we still on for tonight" && real?.under == nil, "a real one: who and what")
check(real?.hint.links == ["340282366841710300949128123456789012345"] && real?.hint.user == "10000000077", "its chat and its sender, not you")
check(real?.hint.numbers == ["104500000000001", "340282366841710300949128123456789012345"], "the numbers to try")
check(real?.picture.hasPrefix("https://scontent-x.cdninstagram.com/") == true && real?.shape.contains("picture yes, chat numbers 1") == true, "her picture: \(real?.shape ?? "")")

// too long for one notification: the relay's two halves, the end first
for c in vectors.long {
    let halves = c.halves.map { $0.mapValues(\.any) }, parts = halves.compactMap { PushHalf($0) }
    check(parts.count == 2 && !parts[0].front && parts[1].front && parts[0].id == parts[1].id, "\(c.name): two halves of one message")
    guard parts.count == 2 else { continue }
    let (end, front) = (parts[0], parts[1])
    for (which, whole) in [("the beginning last", front.joined(with: end.w["b"] as! String)), ("the end last", end.joined(with: front.w["b"] as! String))] {
        check((try? PushCrypto.open(whole, keys: phone)).map { String(decoding: $0, as: UTF8.self) } == c.text, "\(c.name): put together, \(which)")
    }
    check((try? PushCrypto.open(front.w, keys: phone)) == nil && (try? PushCrypto.open(end.w, keys: phone)) == nil, "\(c.name): neither is taken for the whole")
    let alone = try PushCrypto.openFront(front.w, keys: phone)
    check(alone.count > 2500 && Data(c.text.utf8).starts(with: alone), "\(c.name): the beginning alone, \(alone.count) bytes")
    let some = PushNote(front: alone), all = PushNote(Data(c.text.utf8))
    check(some?.isMessage == true && some?.sender == "maya_c" && some?.words == "Sent an attachment." && some?.picture.hasPrefix("https://scontent-x.cdninstagram.com/") == true, "\(c.name): who and what from the beginning")
    check(all?.sender == "maya_c" && all?.words == "Sent an attachment." && all?.title == "maya_c" && all?.body == "Sent an attachment." && all?.under == nil && all?.hint.user == "10000000077", "\(c.name): who and what from the whole")
}
check(vectors.cases.allSatisfy { PushHalf($0.w.mapValues(\.any)) == nil }, "a whole one isn't a half")
check(PushHalf(["id": "../../x", "n": 1, "b": ""]) == nil && PushHalf(["id": "0123456789abcdef", "n": 3, "b": ""]) == nil, "nor is anything else")
func mended(_ cut: String) -> String { String(decoding: PushCrypto.mend(Data(cut.utf8)), as: UTF8.self) }
let sample = #"{"a":"x, \"y\" }","b":[1,{"c":"\\"}],"d":{"e":"f","g":2}}"#
check(mended(sample) == sample, "whole JSON stays as it is")
check(mended(#"{"a":"x, \"y"#) == "{}" && mended(#"{"a":"x","b":[1,{"c":"d"#) == #"{"a":"x","b":[1,{}]}"# && mended(#"{"a":"x","b":{"c":"d","e"#) == #"{"a":"x","b":{"c":"d"}}"#, "broken off JSON is closed")
check((1...sample.utf8.count).allSatisfy { (try? JSONSerialization.jsonObject(with: PushCrypto.mend(Data(sample.utf8.prefix($0))))) != nil }, "wherever it breaks off")
check(PushNote(front: Data(#"{"type":"direct_v2_text","message":"hi the"#.utf8)) == nil, "no text yet: nothing to show")

// something without a text of its own
let sentIn = note(#"{"type":"direct_v2_xma","message":"maya_c sent an attachment.","t":"Trip","params":{"aud_gn":"Trip","f":"99"}}"#)
check(sentIn?.sender == "maya_c" && sentIn?.words == "Sent an attachment." && sentIn?.under == "Trip" && sentIn?.body == "maya_c sent an attachment.", "an attachment in a group")
let spaced = note(#"{"type":"direct_v2_media","message":"Maya Cohen sent 3 photos.","t":"Maya Cohen","params":{"f":"99"}}"#)
check(spaced?.sender == "Maya Cohen" && spaced?.words == "Sent 3 photos." && spaced?.under == nil, "photos from a full name")
let story = note(#"{"type":"direct_v2_text","message":"my mom sent an attachment to the bank","t":"maya_c","params":{"f":"99"}}"#)
check(story?.sender == "maya_c" && story?.words == "my mom sent an attachment to the bank", "a sentence of her own stays")

let maya = Chat.Person(id: "77", name: "maya_c", full: "Maya Cohen"), leo = Chat.Person(id: "78", name: "leo", full: "Leo")
let chats = [Chat(ids: ["900001", "340282366841710300949128"], title: "Trip", group: true, people: [maya, leo]),
             Chat(ids: ["900002", "340282366841710300949129"], title: "Maya Cohen", group: false, people: [maya]),
             Chat(ids: ["900003", "340282366841710300949130"], title: "leo", group: false, people: [leo])]
func found(_ hint: ChatHint) -> String? { Chat.match(chats, hint)?.ids.first }
check(found(photo!.hint) == "900001", "by the long number")
check(found(full!.hint) == "900002", "by who wrote")
check(found(ChatHint(number: "78")) == "900003", "by the other person's number")
check(found(ChatHint(user: "77", names: ["Trip"], group: true)) == "900001", "a group by its name, not its sender's own chat")
check(found(ChatHint(names: ["Maya_C "])) == "900002", "by name")
check(found(ChatHint(user: "1", names: ["noa"])) == nil && found(ChatHint()) == nil, "someone else")
let twins = chats + [Chat(ids: ["900004"], title: "Maya Cohen", group: false, people: [Chat.Person(id: "79", name: "maya2", full: "Maya Cohen")])]
check(Chat.match(twins, ChatHint(names: ["Maya Cohen"])) == nil, "two of the same name: neither")
check(Chat.address("900002")?.absoluteString == "https://www.instagram.com/direct/t/900002/" && Chat.address("../x") == nil && Chat.address("") == nil, "its address")
check(Faces.allowed("https://scontent-x.cdninstagram.com/a.jpg") != nil && Faces.allowed("https://cdninstagram.com.evil.com/a.jpg") == nil && Faces.allowed("http://a.fbcdn.net/a") == nil, "pictures only from Instagram")
let look = try? JSONDecoder().decode(InboxLook.self, from: Data(#"{"http":200,"problem":"","threads":[{"ids":["1"],"title":"a","group":false,"people":[{"id":"2","name":"a","full":"","picture":""}],"last":{"user":"2","mine":false,"text":"hi","at":1.5}},{"ids":["3"],"title":"b","group":true,"people":[],"last":null}]}"#.utf8))
check(look?.threads.count == 2 && look?.threads[0].last?.text == "hi" && look?.threads[1].last == nil && look?.threads[1].chat.group == true, "inbox-look.js's answer")

print("push: \(passed) passed, \(failures) failed")
exit(failures == 0 ? 0 : 1)
