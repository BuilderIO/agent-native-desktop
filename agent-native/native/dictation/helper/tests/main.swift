import Foundation

// Pure logic only: no pasteboard, keyboard, or running application is touched.

var failures = 0
func check(_ condition: Bool, _ name: String) {
    if !condition {
        failures += 1
        FileHandle.standardError.write(Data("FAIL \(name)\n".utf8))
    }
}

let target = PasteTarget(pid: 321, launchedAtMs: 1_700_000_000_000, bundleId: "example.editor")
let raw = encodePasteTarget(target)

func world(trusted: Bool = true, secure: Bool = false, front: Int32? = 321,
           process: TargetProcess = .running(launchedAtMs: 1_700_000_000_000)) -> PasteWorld {
    PasteWorld(accessibilityTrusted: trusted, secureInputEnabled: secure, frontmostPid: front,
               process: { _ in process })
}

// Target tokens
check(parsePasteTarget(raw) == target, "token round trip")
check(parsePasteTarget("321|1700000000000|") == PasteTarget(pid: 321, launchedAtMs: 1_700_000_000_000, bundleId: ""), "empty bundle id is allowed")
check(parsePasteTarget("321|1|a|b")?.bundleId == "a|b", "bundle id keeps separators")
check(parsePasteTarget("") == nil, "empty token rejected")
check(parsePasteTarget("0|1|x") == nil, "zero pid rejected")
check(parsePasteTarget("abc|1|x") == nil, "non numeric pid rejected")
check(parsePasteTarget("321|-1|x") == nil, "negative launch time rejected")
check(parsePasteTarget("321") == nil, "token without launch time rejected")

// focus unchanged
check(planPaste(target: raw, world: world()) == .proceed(returnFocus: false), "focus unchanged pastes in place")
// focus moved and restored
check(planPaste(target: raw, world: world(front: 999)) == .proceed(returnFocus: true), "focus moved asks to return focus")
check(planPaste(target: raw, world: world(front: nil)) == .proceed(returnFocus: true), "no frontmost app asks to return focus")
// target quit
check(planPaste(target: raw, world: world(process: .gone)) == .refuse(.targetQuit), "target quit is refused")
check(planPaste(target: raw, world: world(process: .running(launchedAtMs: 1_800_000_000_000))) == .refuse(.targetQuit), "recycled pid is refused")
// accessibility missing
check(planPaste(target: raw, world: world(trusted: false)) == .refuse(.accessibility), "missing accessibility is refused")
check(planPaste(target: raw, world: world(trusted: false, process: .gone)) == .refuse(.accessibility), "accessibility is checked before the target")
check(planPaste(target: nil, world: world(trusted: false)) == .refuse(.accessibility), "missing accessibility is refused without a target")
// blocked
check(planPaste(target: raw, world: world(secure: true)) == .refuse(.blocked), "secure input blocks paste")
check(planPaste(target: nil, world: world(secure: true)) == .refuse(.blocked), "secure input blocks paste without a target")
check(planPaste(target: "nonsense", world: world()) == .refuse(.invalidTarget), "malformed token is refused")
check(planPaste(target: nil, world: world(front: 5)) == .proceed(returnFocus: false), "no target pastes into the front app")

// last check before the keystroke
check(checkBeforeKeystroke(target: raw, world: world()) == nil, "keystroke allowed when target is in front")
check(checkBeforeKeystroke(target: raw, world: world(front: 999)) == .blocked, "keystroke refused when focus moved again")
check(checkBeforeKeystroke(target: raw, world: world(process: .gone)) == .targetQuit, "keystroke refused when target quit meanwhile")
check(checkBeforeKeystroke(target: raw, world: world(trusted: false)) == .accessibility, "keystroke refused when accessibility was revoked")
check(checkBeforeKeystroke(target: nil, world: world(front: 5)) == nil, "keystroke allowed without a target")

// clipboard restore
check(shouldRestoreClipboard(requested: true, writtenChangeCount: 7, currentChangeCount: 7), "clipboard restored when untouched")
check(!shouldRestoreClipboard(requested: false, writtenChangeCount: 7, currentChangeCount: 7), "restore disabled leaves the text on the clipboard")
check(!shouldRestoreClipboard(requested: true, writtenChangeCount: 7, currentChangeCount: 8), "newer clipboard content is not overwritten")

// paste registry: cancel and two dictations in a row
var registry = PasteRegistry()
check(registry.begin("first") == nil, "first paste begins")
check(registry.begin("second") == .busy, "second paste is refused while one runs")
check(!registry.cancel("second"), "cancel for a paste that is not running does nothing")
check(!registry.isCancelled("first"), "first paste is not cancelled by a stranger")
check(registry.cancel("first"), "cancel reaches the running paste")
check(registry.isCancelled("first"), "cancelled paste reports cancelled")
registry.finish("second")
check(registry.activeId == "first", "finishing another id leaves the running paste alone")
registry.finish("first")
check(registry.activeId == nil && !registry.isCancelled("first"), "finish clears the paste and its cancel flag")
check(registry.begin("second") == nil, "next paste begins after the first finished")
check(!registry.cancel("first"), "a late cancel for the first paste cannot abort the second")
check(!registry.isCancelled("second"), "second paste stays live after a late cancel")

var fn = HoldShortcutState()
check(fn.consume(HoldKeyEvent(kind: .flags, key: 63, fn: true)) == true, "Fn press")
check(fn.consume(HoldKeyEvent(kind: .flags, key: 63, fn: true)) == nil, "duplicate Fn ignored")
check(fn.consume(HoldKeyEvent(kind: .flags, key: 63)) == false, "Fn release")
for shortcut in [HoldShortcut.controlSpace, .optionSpace] {
 var state = HoldShortcutState(shortcut: shortcut)
 let ctrl = shortcut == .controlSpace
 check(state.consume(HoldKeyEvent(kind: .down, key: 49)) == nil, "space alone")
 check(state.consume(HoldKeyEvent(kind: .down, key: 49, control: ctrl, option: !ctrl, command: true)) == nil, "extra modifier ignored")
 check(state.consume(HoldKeyEvent(kind: .down, key: 49, control: ctrl, option: !ctrl)) == true, "chord press")
 check(state.consume(HoldKeyEvent(kind: .down, key: 49, control: ctrl, option: !ctrl, repeatKey: true)) == nil, "repeat ignored")
 check(state.consume(HoldKeyEvent(kind: .flags, key: 59)) == false, "modifier released before space")
 check(state.consume(HoldKeyEvent(kind: .up, key: 49)) == nil, "late space release")
 check(state.consume(HoldKeyEvent(kind: .down, key: 49, control: ctrl, option: !ctrl)) == true, "second press")
 check(state.consume(HoldKeyEvent(kind: .up, key: 49, control: ctrl, option: !ctrl)) == false, "space released before modifier")
}
check(HoldShortcut(rawValue: "command+q") == nil, "unsupported chord")

if failures > 0 {
    FileHandle.standardError.write(Data("\(failures) check(s) failed\n".utf8))
    exit(1)
}
print("paste plan checks passed")
