import AppKit
import Foundation

// Compiled together with native/StoreTools/CompareFolders.swift. Touches only a temp directory it creates.

var failures = 0
func check(_ condition: Bool, _ name: String) {
    if !condition {
        failures += 1
        FileHandle.standardError.write(Data("FAIL \(name)\n".utf8))
    }
}

let fm = FileManager.default
let base = fm.temporaryDirectory.appendingPathComponent("compare-folders-\(UUID().uuidString)")
func tree(_ name: String, _ files: [String: String], links: [String: String] = [:], dirs: [String] = []) -> URL {
    let root = base.appendingPathComponent(name)
    try! fm.createDirectory(at: root, withIntermediateDirectories: true)
    for dir in dirs { try! fm.createDirectory(at: root.appendingPathComponent(dir), withIntermediateDirectories: true) }
    for (path, text) in files {
        let url = root.appendingPathComponent(path)
        try! fm.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try! text.write(to: url, atomically: true, encoding: .utf8)
    }
    for (path, target) in links {
        try! fm.createSymbolicLink(atPath: root.appendingPathComponent(path).path, withDestinationPath: target)
    }
    return root
}
func compare(_ a: URL, _ b: URL, _ limits: FolderLimits = .standard) -> FolderComparison {
    try! CompareFoldersEngine.compare(left: a, right: b, limits: limits, isCancelled: { false })
}
func summary(_ c: FolderComparison) -> [String] {
    c.rows.map { "\($0.status):\($0.path)" }
}
func snapshot(_ root: URL) -> [String] {
    let walker = fm.enumerator(at: root, includingPropertiesForKeys: [.contentModificationDateKey, .fileSizeKey])!
    return walker.compactMap { ($0 as? URL).map { url in
        let v = try? url.resourceValues(forKeys: [.contentModificationDateKey, .fileSizeKey])
        return "\(url.path)|\(v?.fileSize ?? -1)|\(v?.contentModificationDate?.timeIntervalSince1970 ?? 0)"
    } }.sorted()
}

_ = NSApplication.shared
NSApp.setActivationPolicy(.prohibited)

let same = ["a.txt": "one", "dir/b.txt": "two"]
let left = tree("left", same.merging(["only-left.txt": "x", "changed.txt": "aaaa", "bigger.txt": "short"]) { $1 })
let right = tree("right", same.merging(["only-right.txt": "y", "changed.txt": "bbbb", "bigger.txt": "much longer"]) { $1 })
for folder in [left, right] {
    try fm.setAttributes([.modificationDate: Date(timeIntervalSince1970: 10000)],
                         ofItemAtPath: folder.appendingPathComponent("changed.txt").path)
}
let before = snapshot(left) + snapshot(right)
let result = compare(left, right)
check(summary(result) == ["changed:bigger.txt", "changed:changed.txt", "onlyLeft:only-left.txt", "onlyRight:only-right.txt"],
      "reports missing and changed files, same-size edit with matching timestamp included: \(summary(result))")
check(result.onlyLeft == 1 && result.onlyRight == 1 && result.changed == 2 && result.incomplete == 0, "counts")
check(snapshot(left) + snapshot(right) == before, "comparison leaves both folders untouched")
check(compare(left, left).isIdentical, "a folder matches itself")

let twinA = tree("twin-a", same.merging([".DS_Store": "1"]) { $1 })
let twinB = tree("twin-b", same)
check(compare(twinA, twinB).isIdentical, "identical trees match and .DS_Store is ignored")

let missingA = tree("missing-a", ["gone/deep/one.txt": "1", "gone/two.txt": "2", "keep.txt": "k"])
let missingB = tree("missing-b", ["keep.txt": "k"])
check(summary(compare(missingA, missingB)) == ["onlyLeft:gone"], "a missing folder is one row, not every child")
check(compare(missingA, missingB).rows.first?.isDirectory == true, "missing folder is marked as a folder")

let kindA = tree("kind-a", ["thing/inner.txt": "1"])
let kindB = tree("kind-b", ["thing": "file now"])
check(summary(compare(kindA, kindB)) == ["changed:thing"], "file versus folder is one change")

let outside = tree("outside", ["secret.txt": "s"])
let outside2 = tree("outside2", ["other.txt": "o"])
let linkA = tree("link-a", ["f.txt": "1"], links: ["same": outside.path, "moved": outside.path, "loop": ".", "dangling": "/nope/never"])
let linkB = tree("link-b", ["f.txt": "1"], links: ["same": outside.path, "moved": outside2.path, "loop": ".", "dangling": "/nope/never"])
let linked = compare(linkA, linkB)
check(summary(linked) == ["changed:moved"], "links compare by destination and are never followed: \(summary(linked))")
check(linked.incomplete == 0, "loop and dangling links are not errors")
let linkOnly = tree("link-only", ["f.txt": "1"], links: ["escape": outside.path])
check(summary(compare(linkOnly, tree("link-none", ["f.txt": "1"]))) == ["onlyLeft:escape"], "a link outside the folder shows as one item, not its contents")

let locked = tree("locked", ["ok.txt": "1", "private/x.txt": "2"])
try! fm.setAttributes([.posixPermissions: 0], ofItemAtPath: locked.appendingPathComponent("private").path)
let lockedResult = compare(locked, tree("locked-peer", ["ok.txt": "1", "private/x.txt": "2"]))
try! fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: locked.appendingPathComponent("private").path)
check(lockedResult.incomplete >= 1, "unreadable folder is counted as not checked")

var tiny = FolderLimits()
tiny.maxEntries = 3
check(compare(left, right, tiny).incomplete > 0, "entry limit marks the result incomplete")
tiny = FolderLimits()
tiny.maxRows = 1
let capped = compare(left, right, tiny)
check(capped.rows.count == 1 && capped.changed == 2 && capped.onlyLeft == 1, "row cap keeps exact counts")
tiny = FolderLimits()
tiny.maxBytes = 2
check(compare(left, right, tiny).incomplete >= 1, "byte budget marks unchecked files")
tiny = FolderLimits()
tiny.maxDepth = 1
check(compare(twinA, twinB, tiny).incomplete > 0, "depth limit marks the result incomplete")

var cancelled = false
do {
    _ = try CompareFoldersEngine.compare(left: left, right: right, isCancelled: { true })
} catch is CancellationError { cancelled = true } catch {}
check(cancelled, "cancellation stops the comparison")

let bigA = tree("big-a", [:]), bigB = tree("big-b", [:])
let blob = Data(count: 4 << 20)
try! blob.write(to: bigA.appendingPathComponent("blob"))
var changedBlob = blob
changedBlob[changedBlob.count - 1] = 1
try! changedBlob.write(to: bigB.appendingPathComponent("blob"))
check(summary(compare(bigA, bigB)) == ["changed:blob"], "difference in the last byte of a large file is found")

// Controller
@MainActor func controllerChecks() async {
    let c = CompareFolders()
    c.setFolders(left: left, right: right)
    await c.run?.value
    check(c.comparison?.changed == 2 && c.statusText == "1 only in A · 1 only in B · 2 changed", "controller summary: \(c.statusText)")
    check(c.window != nil && c.window?.isVisible == false, "building the window does not show it")

    c.setFolders(left: twinA, right: twinB)
    await c.run?.value
    check(c.statusText == "The folders match.", "controller reports a match")

    c.setFolders(left: left, right: left)
    check(c.statusText == "Pick two different folders." && c.comparison == nil, "same folder twice is refused")

    c.setFolders(left: left, right: right)
    c.setFolders(left: twinA, right: twinB)
    await c.run?.value
    check(c.statusText == "The folders match.", "a newer pick wins over an older run")

    c.setFolders(left: left, right: right)
    c.window?.close()
    await Task.yield()
    check(c.comparison == nil || c.statusText != "", "closing mid-run is safe")
}
await controllerChecks()

try? fm.removeItem(at: base)
if failures > 0 { exit(1) }
print("compare-folders: all checks passed")
