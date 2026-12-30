import Foundation

// swiftc -o /tmp/pushtest Shared/PushCrypto.swift tests/push/main.swift && /tmp/pushtest tests/push/vectors.json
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
struct Vectors: Codable { let secret, auth, `public`: String; let cases: [Case]; let rfc: RFC }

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
let several = note(#"{"type":"direct","message":"[yali] maya: hi"}"#)
check(several?.title == "maya" && several?.body == "hi", "several accounts")
let like = note(#"{"type":"like","message":"leo liked your photo.","href":"https://www.instagram.com/p/ABC/"}"#)
check(like?.isMessage == false && like?.title == "Instagram" && like?.url.path == "/p/ABC", "a like isn't a message")
let elsewhere = note(#"{"type":"direct","message":"a: b","href":"https://example.com/direct/t/1/"}"#)
check(elsewhere?.url.absoluteString == "https://www.instagram.com/direct/inbox/", "only instagram.com is opened")
let fake = note(#"{"type":"direct","message":"a: b","href":"https://notinstagram.com/direct/t/1/"}"#)
check(fake?.url.host == "www.instagram.com", "nor a look-alike")
check(note(#"{"message":"","type":"direct"}"#)?.body == "New message", "no text")
check(note("[]") == nil && note("nope") == nil, "not what's expected")

print("push: \(passed) passed, \(failures) failed")
exit(failures == 0 ? 0 : 1)
