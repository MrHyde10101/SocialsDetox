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

/// The app is portrait-only, except while a video is fullscreen.
@MainActor
enum OrientationLock {
    static var mask: UIInterfaceOrientationMask = .portrait

    static func set(_ newMask: UIInterfaceOrientationMask, prefer: UIInterfaceOrientationMask? = nil) {
        mask = newMask
        guard let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first else { return }
        for window in scene.windows {
            window.rootViewController?.setNeedsUpdateOfSupportedInterfaceOrientations()
        }
        scene.requestGeometryUpdate(.iOS(interfaceOrientations: prefer ?? newMask)) { _ in }
    }

    /// Device and interface landscape orientations are mirrored.
    static func interfaceMask(for orientation: UIDeviceOrientation) -> UIInterfaceOrientationMask? {
        switch orientation {
        case .landscapeLeft: return .landscapeRight
        case .landscapeRight: return .landscapeLeft
        default: return nil
        }
    }
}

@MainActor
final class AppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        PushCenter.shared.start()
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        PushCenter.shared.got(deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        PushCenter.shared.failed(error)
    }

    func application(_ application: UIApplication,
                     supportedInterfaceOrientationsFor window: UIWindow?) -> UIInterfaceOrientationMask {
        OrientationLock.mask
    }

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
