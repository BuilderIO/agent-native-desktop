import Foundation

let files = FileManager.default
let root = files.temporaryDirectory.appendingPathComponent(UUID().uuidString)
defer { try? files.removeItem(at: root) }
let home = root.appendingPathComponent("home")
let applications = root.appendingPathComponent("Applications")
let managed = root.appendingPathComponent("managed/Handy.app")
let staged = root.appendingPathComponent("stage/Handy.app")
let personal = root.appendingPathComponent("elsewhere/Dictation.app")

MainActor.assumeIsolated {
    @MainActor func blocked(_ registered: [URL]) -> Bool {
        HandySession.hasOtherCopy(managed, staged: staged, registered: registered,
                                  home: home, applications: applications)
    }

    precondition(!blocked([]))
    for url in [managed, staged, personal] {
        try! files.createDirectory(at: url, withIntermediateDirectories: true)
    }
    precondition(!blocked([managed, staged]))
    precondition(blocked([managed, personal]))
    let trashed = home.appendingPathComponent(".Trash/Handy.app")
    try! files.createDirectory(at: trashed, withIntermediateDirectories: true)
    precondition(!blocked([trashed]))
    for parent in ["managed/.install-ABC123", "managed/.install-other", "other/.install-ABC123"] {
        let prior = root.appendingPathComponent(parent + "/Handy.app")
        try! files.createDirectory(at: prior, withIntermediateDirectories: true)
        precondition(blocked([prior]) == (parent != "managed/.install-ABC123"))
    }
    try! files.removeItem(at: personal)
    precondition(!blocked([personal])) // stale Launch Services entry
    for url in [applications.appendingPathComponent("Handy.app"),
                home.appendingPathComponent("Applications/Handy.app"),
                home.appendingPathComponent("Library/LaunchAgents/Handy.plist")] {
        try! files.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        precondition(files.createFile(atPath: url.path, contents: Data()))
        precondition(blocked([]))
        precondition(files.fileExists(atPath: url.path))
        try! files.removeItem(at: url)
    }
    precondition(!blocked([]))
}
