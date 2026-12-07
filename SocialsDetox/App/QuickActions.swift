import SwiftUI
import UIKit

/// Home-screen quick actions (long-press the app icon → Instagram / YouTube).
@MainActor
final class QuickActions: ObservableObject {
    static let shared = QuickActions()

    @Published var requested: Site?
    private var lastAction: Date?

    /// True right after a quick action, so returning to the app doesn't show the chooser on top of it.
    var actedRecently: Bool {
        guard let lastAction else { return false }
        return Date().timeIntervalSince(lastAction) < 3
    }

    @discardableResult
    func handle(_ item: UIApplicationShortcutItem) -> Bool {
        guard let site = Site(rawValue: item.type) else { return false }
        lastAction = Date()
        requested = site
        return true
    }
}

@MainActor
final class AppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication,
                     configurationForConnecting connectingSceneSession: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        if let item = options.shortcutItem {
            QuickActions.shared.handle(item)
        }
        let config = UISceneConfiguration(name: nil, sessionRole: connectingSceneSession.role)
        config.delegateClass = SceneDelegate.self
        return config
    }
}

@MainActor
final class SceneDelegate: NSObject, UIWindowSceneDelegate {
    func windowScene(_ windowScene: UIWindowScene,
                     performActionFor shortcutItem: UIApplicationShortcutItem) async -> Bool {
        QuickActions.shared.handle(shortcutItem)
    }
}
