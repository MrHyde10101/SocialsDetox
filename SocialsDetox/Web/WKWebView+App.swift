import ObjectiveC
import UIKit
import WebKit

private final class NoAccessoryBar: NSObject {
    @objc var inputAccessoryView: AnyObject? { nil }
}

extension WKWebView {
    /// Removes the "‹ › Done" bar WebKit adds above the keyboard, a tell-tale browser element.
    func hideFormAccessoryBar() {
        guard let content = scrollView.subviews.first(where: { String(describing: type(of: $0)).hasPrefix("WKContent") }),
              let contentClass = object_getClass(content) else { return }
        let name = NSStringFromClass(contentClass) + "_SocialsNoAccessoryBar"
        var subclass: AnyClass? = NSClassFromString(name)
        if subclass == nil, let created = objc_allocateClassPair(contentClass, name, 0) {
            if let method = class_getInstanceMethod(NoAccessoryBar.self, #selector(getter: NoAccessoryBar.inputAccessoryView)) {
                class_addMethod(created, #selector(getter: UIResponder.inputAccessoryView),
                                method_getImplementation(method), method_getTypeEncoding(method))
            }
            objc_registerClassPair(created)
            subclass = created
        }
        if let subclass { object_setClass(content, subclass) }
    }
}

extension UIColor {
    /// Parses a computed CSS colour such as "rgb(18, 18, 18)" or "rgba(255, 255, 255, 0.9)".
    convenience init?(css: String) {
        guard !css.isEmpty else { return nil }
        let numbers = css.split(whereSeparator: { !"0123456789.".contains($0) }).compactMap { Double($0) }
        guard numbers.count >= 3 else { return nil }
        let alpha = numbers.count >= 4 ? numbers[3] : 1
        guard alpha > 0.05 else { return nil }
        let scale: Double = css.hasPrefix("color(") ? 1 : 255
        self.init(red: numbers[0] / scale, green: numbers[1] / scale, blue: numbers[2] / scale, alpha: 1)
    }
}
