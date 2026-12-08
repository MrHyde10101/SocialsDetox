import Foundation
import MetricKit

/// Crash details from iOS (MetricKit), kept on the phone so they can be copied from Settings
/// and pasted to Claude. iOS hands them over the next time the app opens after a crash. Nothing
/// leaves the phone unless it's copied.
final class CrashReports: NSObject, MXMetricManagerSubscriber {
    static let shared = CrashReports()

    private static var file: URL {
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.appendingPathComponent("last-crash.txt")
    }

    func start() {
        MXMetricManager.shared.add(self)
        save(MXMetricManager.shared.pastDiagnosticPayloads)
    }

    func didReceive(_ payloads: [MXDiagnosticPayload]) {
        save(payloads)
    }

    /// The newest crash report, if iOS has delivered one.
    var lastReport: String? {
        try? String(contentsOf: Self.file, encoding: .utf8)
    }

    private func save(_ payloads: [MXDiagnosticPayload]) {
        var parts: [String] = []
        for payload in payloads.sorted(by: { $0.timeStampEnd > $1.timeStampEnd }) {
            for crash in payload.crashDiagnostics ?? [] {
                parts.append(Self.describe(crash, in: payload))
            }
        }
        guard !parts.isEmpty else { return }
        try? parts.prefix(3).joined(separator: "\n\n").write(to: Self.file, atomically: true, encoding: .utf8)
    }

    private static func describe(_ crash: MXCrashDiagnostic, in payload: MXDiagnosticPayload) -> String {
        let meta = crash.metaData
        var lines = [
            "Socials crash between \(payload.timeStampBegin) and \(payload.timeStampEnd)",
            "app \(crash.applicationVersion) build \(meta.applicationBuildVersion), iOS \(meta.osVersion), \(meta.deviceType)"
        ]
        if let value = crash.exceptionType { lines.append("exception type \(value)") }
        if let value = crash.exceptionCode { lines.append("exception code \(value)") }
        if let value = crash.signal { lines.append("signal \(value)") }
        if let value = crash.terminationReason { lines.append("termination: \(value)") }
        if let value = crash.virtualMemoryRegionInfo { lines.append("memory: \(value)") }
        if let reason = crash.exceptionReason {
            lines.append("reason: \(reason.exceptionName) \(reason.composedMessage)")
        }
        if let json = String(data: crash.callStackTree.jsonRepresentation(), encoding: .utf8) {
            lines.append("stack: " + String(json.prefix(24_000)))
        }
        return lines.joined(separator: "\n")
    }
}
