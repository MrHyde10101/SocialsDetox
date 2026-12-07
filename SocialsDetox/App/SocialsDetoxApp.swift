import SwiftUI

@main
struct SocialsDetoxApp: App {
    var body: some Scene {
        WindowGroup {
            VStack(spacing: 12) {
                Image(systemName: "checkmark.seal.fill")
                    .font(.system(size: 56))
                    .foregroundStyle(.green)
                Text("Pipeline works")
                    .font(.title2.bold())
                Text("The real app is on its way.")
                    .foregroundStyle(.secondary)
            }
        }
    }
}
