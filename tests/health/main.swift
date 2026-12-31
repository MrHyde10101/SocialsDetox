// The counting behind Settings' notes about the filters, on the Mac itself (CI, before the build):
// swiftc -o t SocialsDetox/Web/FilterHealth.swift tests/health/main.swift && ./t
import Foundation

var passed = 0, failed = 0
func ok(_ cond: Bool, _ what: String) {
    if cond { passed += 1 } else { failed += 1; print("FAIL \(what)") }
}
let t0 = Date(timeIntervalSince1970: 1_800_000_000)
func at(_ hours: Double) -> Date { t0.addingTimeInterval(hours * 3600) }

var book = HealthBook()
func say(_ state: String, _ hours: Double, id: String = "tab", version: Int = 54) {
    book.report(site: "instagram", id: id, name: "Reels tab", state: state, version: version, now: at(hours))
}
func notes(_ hours: Double, version: Int = 54) -> [HealthBook.Warning] { book.warnings(version: version, now: at(hours)) }

say("ok", 0)
ok(notes(0).isEmpty, "found: no note")
say("miss", 1); say("miss", 3)
ok(notes(3).isEmpty, "two misses: no note")
say("miss", 3.5)
ok(notes(3.5).isEmpty, "a third within the hour counts as the same one")
say("miss", 5)
ok(notes(5).map(\.id) == ["instagram.tab"] && notes(5).first?.leak == false, "a third hours later: a note")
ok(notes(5).first?.site == "instagram" && notes(5).first?.name == "Reels tab", "with the site and the filter's name")
ok(notes(5, version: 55).isEmpty, "newer filters, not tried yet: no note")
say("ok", 6)
ok(notes(6).isEmpty, "found again: the note goes")
say("miss", 7); say("miss", 9); say("miss", 11)
ok(notes(11).count == 1, "and comes back")
ok(notes(11 + 31 * 24).isEmpty, "a month without a word: it goes")
say("miss", 12, version: 55)
ok(notes(12, version: 55).isEmpty, "new filters: counted from the start")
say("miss", 14, version: 55); say("miss", 16, version: 55)
ok(notes(16, version: 55).count == 1, "still nothing with the new ones: a note")

book = HealthBook()
say("miss", 1); say("miss", 3); say("miss", 5); say("miss", 7)
ok(notes(7).isEmpty, "never found on this phone: no note")
ok(book.lines(now: at(7)) == ["  instagram.tab (Reels tab): found never, nothing found since 4x, shown 0x"], "but in the diagnostics: \(book.lines(now: at(7)))")

book = HealthBook()
say("leak", 0)
ok(notes(0).isEmpty, "showing once: no note")
say("leak", 0.5)
ok(notes(0.5).isEmpty, "twice within the hour: the same one")
say("ok", 1); say("leak", 2)
ok(notes(2).first?.leak == true, "twice, hours apart: a note, also with a good page between")
ok(notes(2 + 8 * 24).isEmpty, "a week later: it goes")
say("nonsense", 3, id: "other")
ok(book.entries["instagram.other"] == nil, "an unknown word is left out")

let store = UserDefaults(suiteName: "health-test")!
store.removePersistentDomain(forName: "health-test")
ok(HealthBook.load(store) == HealthBook(), "nothing kept yet")
book.save(store)
ok(HealthBook.load(store) == book, "kept and read back as it was")
store.removePersistentDomain(forName: "health-test")

ok(timeAgo(t0, now: at(0)) == "just now" && timeAgo(t0, now: at(-1)) == "just now", "just now (also with the clock set back)")
ok(timeAgo(t0, now: at(0.5)) == "30 min ago" && timeAgo(t0, now: at(5)) == "5 h ago", "minutes and hours")
ok(timeAgo(t0, now: at(30)) == "yesterday" && timeAgo(t0, now: at(24 * 12)) == "12 days ago", "days")

func info(_ json: String) -> AdListInfo? { try? JSONDecoder().decode(AdListInfo.self, from: Data(json.utf8)) }
ok(info(#"{"date":"2026-12-31T04:30:00Z","rules":125827}"#) == AdListInfo(date: Date(timeIntervalSince1970: 1_798_691_400), rules: 125827), "the ad list's date and size")
ok(info(#"{"date":"","rules":0}"#) == AdListInfo(date: nil, rules: 0), "a build without a list")

print("health: \(passed) passed, \(failed) failed")
exit(failed == 0 ? 0 : 1)
