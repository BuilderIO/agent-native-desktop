import AppKit
import Foundation

// Read-only process identity check. Does not activate an app or use accessibility APIs.
let args = CommandLine.arguments
guard args.count == 3, let pid = Int32(args[1]), pid > 1, !args[2].isEmpty else {
    fputs("usage: TargetIdentity PID BUNDLE_ID\n", stderr)
    exit(2)
}
let bundle = args[2]
let applications = NSWorkspace.shared.runningApplications.filter {
    !$0.isTerminated && $0.bundleIdentifier?.caseInsensitiveCompare(bundle) == .orderedSame
}
let matches = applications.filter { $0.processIdentifier == pid }
let value: [String: Any] = ["pid": Int(pid), "bundleId": bundle, "unique": applications.count == 1 && matches.count == 1]
let data = try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
FileHandle.standardOutput.write(data)
FileHandle.standardOutput.write(Data([10]))
