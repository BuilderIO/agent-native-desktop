// Tests for StoreTools/ReviewChanges.swift. Build: see native/StoreToolsTests/run.sh
import Foundation

var failures = 0
func check(_ ok: Bool, _ name: String) {
  print((ok ? "PASS " : "FAIL ") + name)
  if !ok { failures += 1 }
}
func sh(_ dir: URL, _ args: [String]) {
  let p = Process()
  p.executableURL = URL(fileURLWithPath: "/usr/bin/git")
  p.arguments = ["-C", dir.path] + args
  p.environment = ["PATH": "/usr/bin:/bin", "HOME": NSTemporaryDirectory(), "GIT_CONFIG_GLOBAL": "/dev/null",
    "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@t"]
  p.standardInput = FileHandle.nullDevice
  p.standardOutput = FileHandle.nullDevice
  p.standardError = FileHandle.nullDevice
  try! p.run(); p.waitUntilExit()
}
func write(_ url: URL, _ text: String) { try! text.write(to: url, atomically: true, encoding: .utf8) }

// Pure parsing
let st = "M  a.txt\0 M b.txt\0?? c.txt\0 D d.txt\0UU e.txt\0A  f.txt\0".data(using: .utf8)!
let entries = ReviewParse.status(st)
check(entries.map(\.path) == ["a.txt", "b.txt", "c.txt", "d.txt", "e.txt", "f.txt"], "status parses paths")
check(entries.first { $0.path == "c.txt" }?.kind == .untracked, "status untracked")
check(entries.first { $0.path == "d.txt" }?.kind == .deleted, "status deleted")
check(entries.first { $0.path == "e.txt" }?.kind == .conflicted, "status conflicted")

let diff = "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n a\n-b\n+c\n@@ -10,2 +10,2 @@\n d\n-e\n+f\n"
let h = ReviewParse.hunks(path: "x", diff: diff)
check(h.count == 2, "two hunks")
check(h[0].lines == [" a", "-b", "+c"], "hunk body excludes trailing blank")
let shifted = diff.replacingOccurrences(of: "@@ -10,2 +10,2 @@", with: "@@ -30,2 +30,2 @@")
check(ReviewParse.hunks(path: "x", diff: shifted)[1].key == h[1].key, "line shift keeps key")
check(ReviewParse.hunks(path: "x", diff: diff.replacingOccurrences(of: "+f", with: "+g"))[1].key != h[1].key, "edit changes key")
let dup = "@@ -1 +1 @@\n-a\n+b\n@@ -5 +5 @@\n-a\n+b\n"
let dh = ReviewParse.hunks(path: "x", diff: dup)
check(dh[0].key != dh[1].key, "identical hunks get distinct keys")

check(ReviewParse.filterOverrides(configNames: "filter.evil.clean\0filter.evil.smudge\0core.bare\0user.name\0".data(using: .utf8)!)
  == ["-c", "filter.evil.clean=", "-c", "filter.evil.smudge=", "-c", "filter.evil.process="], "filter overrides")

var marks = ReviewMarks()
marks.toggle("a"); marks.toggle("b")
check(marks.invalidate(keeping: ["a"]) == 1 && marks.contains("a") && !marks.contains("b"), "stale marks dropped")

// Real repo
let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("rc-\(UUID().uuidString)").resolvingSymlinksInPath()
let repo = tmp.appendingPathComponent("repo")
try! FileManager.default.createDirectory(at: repo, withIntermediateDirectories: true)
defer { try? FileManager.default.removeItem(at: tmp) }
sh(repo, ["init", "-q"])
write(repo.appendingPathComponent("a.txt"), (1...20).map { "line \($0)" }.joined(separator: "\n") + "\n")
write(repo.appendingPathComponent("gone.txt"), "x\n")
sh(repo, ["add", "."]); sh(repo, ["commit", "-q", "-m", "init"])

// Hostile config: every hook must be neutralised
let proof = tmp.appendingPathComponent("PWNED")
let script = tmp.appendingPathComponent("evil.sh")
write(script, "#!/bin/sh\ntouch '\(proof.path)'\n")
chmod(script.path, 0o755)
let cfg = repo.appendingPathComponent(".git/config")
var c = try! String(contentsOf: cfg, encoding: .utf8)
c += "[core]\n\tfsmonitor = \(script.path)\n\thooksPath = \(tmp.path)\n[diff]\n\texternal = \(script.path)\n[diff \"t\"]\n\ttextconv = \(script.path)\n[filter \"evil\"]\n\tclean = \(script.path)\n\tsmudge = \(script.path)\n\tprocess = \(script.path)\n"
try! c.write(to: cfg, atomically: true, encoding: .utf8)
write(repo.appendingPathComponent(".gitattributes"), "*.txt filter=evil diff=t\n")

var lines = (1...20).map { "line \($0)" }
lines[1] = "changed 2"; lines[17] = "changed 18"
write(repo.appendingPathComponent("a.txt"), lines.joined(separator: "\n") + "\n")
try! FileManager.default.removeItem(at: repo.appendingPathComponent("gone.txt"))
write(repo.appendingPathComponent("new.txt"), "hello\nworld\n")

// Control: unhardened git really does run the hostile config, so the check below is meaningful.
sh(repo, ["diff", "HEAD"]); sh(repo, ["status"])
let controlFired = FileManager.default.fileExists(atPath: proof.path)
check(controlFired, "control: unhardened git executes the hostile config")
try? FileManager.default.removeItem(at: proof)

let git = ReviewGit(root: repo)
let snap = try! git.snapshot()
check(!FileManager.default.fileExists(atPath: proof.path), "hostile config never executed")
check(snap.files.map(\.path) == [".gitattributes", "a.txt", "gone.txt", "new.txt"], "snapshot lists changed files")
check(snap.files.first { $0.path == "a.txt" }?.hunks.count == 2, "modified file has two hunks")
check(snap.files.first { $0.path == "gone.txt" }?.entry.kind == .deleted, "deleted file")
check(snap.files.first { $0.path == "new.txt" }?.hunks.first?.lines == ["+hello", "+world"], "untracked preview")

// Stale invalidation through a real edit
let keys = Set(snap.files.flatMap { $0.hunks.map(\.key) })
var m = ReviewMarks(keys: keys)
lines[17] = "changed again"
write(repo.appendingPathComponent("a.txt"), lines.joined(separator: "\n") + "\n")
let snap2 = try! git.snapshot()
let dropped = m.invalidate(keeping: Set(snap2.files.flatMap { $0.hunks.map(\.key) }))
check(dropped == 1, "editing one hunk invalidates exactly its mark (dropped \(dropped))")

// Read-only: nothing in the repo changed beyond our own edits
let before = try! String(contentsOf: repo.appendingPathComponent("a.txt"), encoding: .utf8)
_ = try! git.snapshot()
check(before == (try! String(contentsOf: repo.appendingPathComponent("a.txt"), encoding: .utf8)), "snapshot does not modify files")

// Path escape
let outside = tmp.appendingPathComponent("secret.txt"); write(outside, "s")
try? FileManager.default.createSymbolicLink(at: repo.appendingPathComponent("link.txt"), withDestinationURL: outside)
check(git.fileURL(for: "link.txt") == nil, "symlink escape refused")
check(git.fileURL(for: "../secret.txt") == nil, "dotdot escape refused")
check(git.fileURL(for: "a.txt") != nil, "normal file resolves")

// Not a repo
let plain = tmp.appendingPathComponent("plain")
try! FileManager.default.createDirectory(at: plain, withIntermediateDirectories: true)
check((try? ReviewGit.topLevel(of: plain)) == nil, "non-repo rejected")

print(failures == 0 ? "ALL PASSED" : "\(failures) FAILED")
exit(failures == 0 ? 0 : 1)
