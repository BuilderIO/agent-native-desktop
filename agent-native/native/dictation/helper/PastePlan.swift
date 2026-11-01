import Foundation

// Pure paste decisions. Nothing here touches AppKit, the pasteboard or the
// keyboard, so the harness in tests/main.swift can exercise every refusal.

struct PasteTarget: Equatable {
    let pid: Int32
    let launchedAtMs: Int64
    let bundleId: String
}

func encodePasteTarget(_ target: PasteTarget) -> String {
    "\(target.pid)|\(target.launchedAtMs)|\(target.bundleId)"
}

func parsePasteTarget(_ raw: String) -> PasteTarget? {
    let parts = raw.split(separator: "|", maxSplits: 2, omittingEmptySubsequences: false)
    guard parts.count == 3, let pid = Int32(parts[0]), pid > 0,
          let launched = Int64(parts[1]), launched >= 0 else { return nil }
    return PasteTarget(pid: pid, launchedAtMs: launched, bundleId: String(parts[2]))
}

enum TargetProcess: Equatable {
    case gone
    case running(launchedAtMs: Int64)
}

// A recycled process id must not count as the app that was captured.
func targetStillRunning(_ target: PasteTarget, _ process: TargetProcess) -> Bool {
    if case .running(let launched) = process { return launched == target.launchedAtMs }
    return false
}

// The raw values are the messages the host shows, so they stay stable.
enum PasteRefusal: String {
    case accessibility = "Accessibility permission is required"
    case invalidTarget = "Invalid paste target"
    case targetQuit = "Paste target has quit"
    case blocked = "Paste was blocked"
    case busy = "A paste is already in progress"
    case cancelled = "Paste cancelled"
}

enum PasteStep: Equatable {
    case proceed(returnFocus: Bool)
    case refuse(PasteRefusal)
}

struct PasteWorld {
    var accessibilityTrusted: Bool
    var secureInputEnabled: Bool
    var frontmostPid: Int32?
    var process: (Int32) -> TargetProcess
}

func planPaste(target raw: String?, world: PasteWorld) -> PasteStep {
    guard world.accessibilityTrusted else { return .refuse(.accessibility) }
    guard let raw = raw else {
        return world.secureInputEnabled ? .refuse(.blocked) : .proceed(returnFocus: false)
    }
    guard let target = parsePasteTarget(raw) else { return .refuse(.invalidTarget) }
    guard targetStillRunning(target, world.process(target.pid)) else { return .refuse(.targetQuit) }
    if world.secureInputEnabled { return .refuse(.blocked) }
    return .proceed(returnFocus: world.frontmostPid != target.pid)
}

// Last look before the keystroke: anything but the target in front means the
// text would land in another app.
func checkBeforeKeystroke(target raw: String?, world: PasteWorld) -> PasteRefusal? {
    switch planPaste(target: raw, world: world) {
    case .refuse(let refusal): return refusal
    case .proceed(let returnFocus): return returnFocus ? .blocked : nil
    }
}

func shouldRestoreClipboard(requested: Bool, writtenChangeCount: Int, currentChangeCount: Int) -> Bool {
    requested && writtenChangeCount == currentChangeCount
}

struct PasteRegistry {
    private(set) var activeId: String?
    private(set) var cancelledId: String?

    mutating func begin(_ id: String) -> PasteRefusal? {
        if activeId != nil { return .busy }
        activeId = id
        cancelledId = nil
        return nil
    }

    // Only the paste that is running can be cancelled, so a late cancel from an
    // earlier dictation never aborts the next one.
    mutating func cancel(_ id: String) -> Bool {
        guard activeId == id else { return false }
        cancelledId = id
        return true
    }

    func isCancelled(_ id: String) -> Bool { cancelledId == id }

    mutating func finish(_ id: String) {
        guard activeId == id else { return }
        activeId = nil
        cancelledId = nil
    }
}
