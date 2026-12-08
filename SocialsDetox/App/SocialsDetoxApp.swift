import AVFoundation
import SwiftUI

@main
struct SocialsDetoxApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @StateObject private var store = WebViewStore()

    init() {
        // Video sound plays even with the silent switch on, like the real apps.
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback)
        // crash details from iOS, for Settings → "Copy last crash report"
        CrashReports.shared.start()
    }

    var body: some Scene {
        WindowGroup {
            ContentView()
                .environmentObject(store)
        }
    }
}
