import ObjectiveC
import UIKit
import WebKit

/// The app's web view. It keeps its page where it was on screen when its safe area changes:
/// moving into the YouTube mini player and back, or switching between full screen and the safe
/// area for app-like pages. UIKit changes the scroll view's top inset then, but not its scroll
/// position, so the page shifted by the status bar's height: the mini player's video was pushed
/// down and cut off, an expanded video page lost its header under the status bar, and Instagram's
/// top bar (profile, search) slid under the status bar.
final class AppWebView: WKWebView {
    private var lastSafeTop: CGFloat?
    private var pendingOffsetY: CGFloat?

    override func safeAreaInsetsDidChange() {
        let top = safeAreaInsets.top
        if let last = lastSafeTop, abs(top - last) > 0.5, scrollView.contentInsetAdjustmentBehavior != .never {
            // the inset changes by (top - last): scroll by the same amount the other way
            pendingOffsetY = (pendingOffsetY ?? scrollView.contentOffset.y) + (last - top)
        }
        lastSafeTop = top
        super.safeAreaInsetsDidChange()
        setNeedsLayout()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard let target = pendingOffsetY, window != nil else { return }
        pendingOffsetY = nil
        let sv = scrollView
        let inset = sv.adjustedContentInset
        let minY = -inset.top
        let maxY = max(minY, sv.contentSize.height - sv.bounds.height + inset.bottom)
        let y = min(max(target, minY), maxY)
        if abs(sv.contentOffset.y - y) > 0.5 {
            sv.setContentOffset(CGPoint(x: sv.contentOffset.x, y: y), animated: false)
        }
    }
}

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

extension UIScrollView {
    /// Pulled past the top or the end, while iOS's rubber band is out.
    var isPastEdges: Bool {
        let top = -adjustedContentInset.top
        let end = max(top, contentSize.height - bounds.height + adjustedContentInset.bottom)
        return contentOffset.y < top - 1 || contentOffset.y > end + 1
    }
}

extension UIColor {
    /// Rough perceived brightness, 0 (black) to 1 (white).
    var luminance: CGFloat {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        guard getRed(&r, green: &g, blue: &b, alpha: &a) else { return 1 }
        return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }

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
