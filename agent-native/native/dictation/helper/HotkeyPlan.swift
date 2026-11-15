import Foundation

enum HoldShortcut: String {
    case fn
    case controlSpace = "control+space"
    case optionSpace = "option+space"
}
struct HoldKeyEvent {
    enum Kind { case flags, down, up }
    let kind: Kind
    let key: Int64
    var fn = false
    var control = false
    var option = false
    var command = false
    var repeatKey = false
}
struct HoldShortcutState {
    var shortcut: HoldShortcut = .fn
    private(set) var held = false
    mutating func consume(_ event: HoldKeyEvent) -> Bool? {
        let before = held
        switch shortcut {
        case .fn:
            if event.kind == .flags && event.key == 63 { held = event.fn }
        case .controlSpace, .optionSpace:
            let modifiers = !event.command && !event.fn &&
                (shortcut == .controlSpace ? event.control && !event.option : event.option && !event.control)
            if event.kind == .flags && !modifiers { held = false }
            if event.key == 49 {
                if event.kind == .down && !event.repeatKey && modifiers { held = true }
                if event.kind == .up { held = false }
            }
        }
        return held == before ? nil : held
    }
}
