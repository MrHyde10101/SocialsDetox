import UIKit
import UniformTypeIdentifiers

/// "Socials" in the Share sheet: takes the shared Instagram / YouTube / Facebook link and opens it
/// in Socials right away (no sheet of its own, no Shortcuts, no Safari in between).
@objc(ShareViewController)
final class ShareViewController: UIViewController {
    private var started = false

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .clear
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard !started else { return }
        started = true
        Task { @MainActor in
            if let link = await sharedLink(),
               let encoded = link.absoluteString.addingPercentEncoding(withAllowedCharacters: .alphanumerics),
               let target = URL(string: "socials://open?url=\(encoded)") {
                openContainingApp(target)
            }
            // give the system a moment to switch apps before the share sheet goes away
            try? await Task.sleep(nanoseconds: 300_000_000)
            extensionContext?.completeRequest(returningItems: nil)
        }
    }

    /// The first web link in what was shared (a URL, or text containing one).
    private func sharedLink() async -> URL? {
        let items = extensionContext?.inputItems as? [NSExtensionItem] ?? []
        for item in items {
            for provider in item.attachments ?? [] {
                if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier),
                   let value = try? await provider.loadItem(forTypeIdentifier: UTType.url.identifier),
                   let url = (value as? URL) ?? (value as? String).flatMap(URL.init(string:)),
                   ["http", "https"].contains(url.scheme?.lowercased() ?? "") {
                    return url
                }
                if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier),
                   let value = try? await provider.loadItem(forTypeIdentifier: UTType.plainText.identifier),
                   let text = value as? String, let url = firstLink(in: text) {
                    return url
                }
            }
            if let text = item.attributedContentText?.string, let url = firstLink(in: text) {
                return url
            }
        }
        return nil
    }

    private func firstLink(in text: String) -> URL? {
        guard let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue) else { return nil }
        let matches = detector.matches(in: text, range: NSRange(text.startIndex..., in: text))
        return matches.compactMap(\.url).first { ["http", "https"].contains($0.scheme?.lowercased() ?? "") }
    }

    /// Extensions have no official way to open their app; walking up to the hosting UIApplication
    /// and asking it to open the link works (reported on iOS 26 and 27). The call goes through the
    /// Objective-C runtime because the method is marked unavailable to extensions at compile time.
    private func openContainingApp(_ url: URL) {
        var responder: UIResponder? = self
        let selector = NSSelectorFromString("openURL:options:completionHandler:")
        while let current = responder {
            if current is UIApplication, current.responds(to: selector) {
                typealias OpenFunction = @convention(c) (AnyObject, Selector, NSURL, NSDictionary, (@convention(block) (Bool) -> Void)?) -> Void
                let open = unsafeBitCast(current.method(for: selector), to: OpenFunction.self)
                open(current, selector, url as NSURL, NSDictionary(), nil)
                return
            }
            responder = current.next
        }
        extensionContext?.open(url, completionHandler: nil)
    }
}
