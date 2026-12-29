import Foundation

let sample = """
# Spring launch
- Duration: 4m
## Memo
- Ask Priya for the old logo
- Confirm revised budget
## Summary
## Decisions
- Sam will send the revised budget by January 5th
- **Total cost** \\$5,000
- Launch April 15th
## Transcript
Maya: Maya will send the revised budget by January 15.
Jon: The total cost stays below $4,200.
You: Launch on April 15.
"""
let detail = try MeetingReview.details.review(sample)
precondition(detail.count == 3 && detail[0].reason == "Check Sam, January 5th")
precondition(detail[0].evidence.first?.contains("Maya will send") == true)
precondition(detail[1].reason == "Check $5,000" && detail[1].evidence.first?.contains("$4,200") == true)
precondition(!detail[2].check && detail[2].line.contains("April"))
precondition(detail[1].line == "Total cost $5,000")
for (summary, transcript, mismatch) in [
    ("$50", "€50", true), ("£50", "$50", true), ("$1.2M", "$1.2M", false),
    ("$1.2M", "$1.2B", true), ("$50", "$500", true), ("$1,500", "$1500.", false)
] {
    let rows = try MeetingReview.details.review("## Summary\nBudget \(summary)\n## Transcript\nBudget \(transcript)")
    precondition(rows.count == 1 && rows[0].check == mismatch)
}
let memo = try MeetingReview.memo.review(sample)
precondition(memo.count == 2 && memo[0].check && memo[0].evidence.isEmpty)
precondition(!memo[1].check && memo[1].evidence.first?.contains("revised budget") == true)
let crlf = try MeetingReview.details.review(sample.replacingOccurrences(of: "\n", with: "\r\n"))
precondition(crlf.map(\.reason) == detail.map(\.reason))
let root = URL(fileURLWithPath: "/private/tmp").appendingPathComponent(UUID().uuidString)
let dir = root.appendingPathComponent("Downloads")
let file = dir.appendingPathComponent("meeting.md")
try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
defer { try? FileManager.default.removeItem(at: root) }
try sample.write(to: file, atomically: true, encoding: .utf8)
let read = try MeetingReview.details.read(file, profile: root)
precondition(read.map(\.line) == detail.map(\.line))
func reject(_ body: () throws -> [MeetingReview.Row]) {
    do { _ = try body(); fatalError("Unexpected acceptance") }
    catch { precondition(error is MeetingReview.Failure) }
}
reject { try MeetingReview.details.review("## Summary\nNo transcript") }
reject { try MeetingReview.memo.review(sample + "\n## Memo\nConfusing") }
reject { try MeetingReview.memo.review("## Memo\n" + String(repeating: "x\n", count: 501) + "## Summary\nOne") }
precondition(MeetingReview.isCanonical(dir))
let redirected = root.appendingPathComponent("alternate")
try FileManager.default.createSymbolicLink(at: redirected, withDestinationURL: root)
precondition(!MeetingReview.isCanonical(redirected.appendingPathComponent("Downloads")))
reject { try MeetingReview.details.read(redirected.appendingPathComponent("Downloads/meeting.md"), profile: redirected) }
let outside = root.appendingPathComponent("other.md")
try sample.write(to: outside, atomically: true, encoding: .utf8)
reject { try MeetingReview.details.read(outside, profile: root) }
let link = dir.appendingPathComponent("alias.md")
try FileManager.default.createSymbolicLink(at: link, withDestinationURL: outside)
reject { try MeetingReview.details.read(link, profile: root) }
let hard = dir.appendingPathComponent("shared.md")
try FileManager.default.linkItem(at: outside, to: hard)
reject { try MeetingReview.details.read(hard, profile: root) }
let after = try String(contentsOf: file, encoding: .utf8)
precondition(after == sample)
print("PASS matching, changed owner/date/amount, memo coverage, CRLF, file boundaries, unchanged input")
