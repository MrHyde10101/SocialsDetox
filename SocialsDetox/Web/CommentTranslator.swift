import Foundation
import NaturalLanguage
import Translation

/// "Translate to English" under YouTube comments in another language (YouTube's app has it, its
/// mobile site doesn't; Yali, Dec 9). The page sends the comments' text; which ones get the button
/// is decided here, on the phone, by Apple's language recognizer: anything that isn't English or
/// Hebrew. A tap translates with Apple's on-device translation when that language is already
/// downloaded on the phone (iOS 26 and later: nothing leaves the phone, works offline), otherwise
/// with Google Translate (the same service YouTube's own button uses, over 100 languages, no
/// download to wait for).
@MainActor
final class CommentTranslator {
    static let target = "en"
    /// Languages read as they are.
    private static let readable: Set<String> = ["en", "he", "iw"]
    private let recognizer = NLLanguageRecognizer()
    /// Apple's on-device check per language, kept for a few minutes.
    private var installed: [String: (yes: Bool, at: Date)] = [:]

    /// For each comment id, the language to translate from, or "" when it needs no button.
    func languages(of items: [[String: Any]]) -> [String: String] {
        var out: [String: String] = [:]
        for item in items {
            guard let id = item["id"] as? String else { continue }
            out[id] = language(of: item["text"] as? String ?? "") ?? ""
        }
        return out
    }

    private func language(of text: String) -> String? {
        // links, @names, #tags and times say nothing about the language
        let sample = text.replacingOccurrences(of: #"https?://\S+|[@#]\S+|\d+(:\d+)+"#, with: " ", options: .regularExpression)
        let letters = sample.unicodeScalars.filter { CharacterSet.letters.contains($0) }
        guard letters.count >= 4 else { return nil }
        recognizer.reset()
        recognizer.processString(sample)
        guard let best = recognizer.languageHypotheses(withMaximum: 3).max(by: { $0.value < $1.value }) else { return nil }
        let code = best.key.rawValue
        let base = String(code.split(separator: "-").first ?? Substring(code))
        if best.key == .undetermined || Self.readable.contains(base) { return nil }
        // Short text in Latin letters is often misread (names, "lol", "omg"): only when the
        // recognizer is sure. Other scripts (Chinese, Japanese, Arabic, Cyrillic...) are clear.
        let otherScript = letters.contains { $0.value > 0x2AF && !(0x0590...0x05FF).contains($0.value) }
        if best.value < (otherScript ? 0.35 : 0.6) { return nil }
        return code
    }

    /// The comment in English, or nil when it couldn't be translated.
    func translate(_ text: String, from language: String) async -> String? {
        let text = String(text.prefix(5000))
        guard !text.isEmpty else { return nil }
        if #available(iOS 26.0, *), !language.isEmpty, let local = await translateOnPhone(text, from: language) {
            return local
        }
        return await translateWithGoogle(text)
    }

    @available(iOS 26.0, *)
    private func translateOnPhone(_ text: String, from language: String) async -> String? {
        let source = Locale.Language(identifier: language)
        let target = Locale.Language(identifier: Self.target)
        if let known = installed[language], Date().timeIntervalSince(known.at) < 300, !known.yes { return nil }
        let status = await LanguageAvailability().status(from: source, to: target)
        var ready = false
        if case .installed = status { ready = true }
        installed[language] = (yes: ready, at: Date())
        guard ready else { return nil }
        let session = TranslationSession(installedSource: source, target: target)
        do {
            let response = try await session.translate(text)
            let out = response.targetText.trimmingCharacters(in: .whitespacesAndNewlines)
            return out.isEmpty ? nil : out
        } catch {
            installed[language] = (yes: false, at: Date())
            return nil
        }
    }

    /// Google Translate's public endpoint (the one its browser extension uses). A long comment
    /// goes in pieces, at line breaks, so each address stays short.
    private func translateWithGoogle(_ text: String) async -> String? {
        var parts: [String] = []
        for chunk in Self.chunks(of: text, limit: 900) {
            guard let q = chunk.addingPercentEncoding(withAllowedCharacters: Self.unreserved),
                  let url = URL(string: "https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=\(Self.target)&dt=t&ie=UTF-8&oe=UTF-8&q=\(q)")
            else { return nil }
            let request = URLRequest(url: url, cachePolicy: .returnCacheDataElseLoad, timeoutInterval: 12)
            guard let result = try? await URLSession.shared.data(for: request) else { return nil }
            let (data, response) = result
            guard (response as? HTTPURLResponse)?.statusCode == 200,
                  let json = (try? JSONSerialization.jsonObject(with: data)) as? [Any],
                  let segments = json.first as? [Any] else { return nil }
            var out = ""
            for case let segment as [Any] in segments {
                if let piece = segment.first as? String { out += piece }
            }
            guard !out.isEmpty else { return nil }
            parts.append(out)
        }
        let joined = parts.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
        return joined.isEmpty ? nil : joined
    }

    private static let unreserved = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~")

    static func chunks(of text: String, limit: Int) -> [String] {
        guard text.count > limit else { return [text] }
        var out: [String] = []
        var current = ""
        for line in text.split(separator: "\n", omittingEmptySubsequences: false) {
            var rest = String(line)
            while rest.count > limit {   // one very long line: cut it
                if !current.isEmpty { out.append(current); current = "" }
                out.append(String(rest.prefix(limit)))
                rest = String(rest.dropFirst(limit))
            }
            if current.count + rest.count + 1 > limit, !current.isEmpty {
                out.append(current)
                current = rest
            } else {
                current = current.isEmpty ? rest : current + "\n" + rest
            }
        }
        if !current.isEmpty { out.append(current) }
        return out
    }
}
