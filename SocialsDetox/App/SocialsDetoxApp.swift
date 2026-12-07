import AVFoundation
import SwiftUI

@main
struct SocialsDetoxApp: App {
    @StateObject private var store = WebViewStore()

    init() {
        // Video sound plays even with the silent switch on, like the real apps.
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback)
    }

    var body: some Scene {
        WindowGroup {
            ContentView()
                .environmentObject(store)
        }
    }
}
