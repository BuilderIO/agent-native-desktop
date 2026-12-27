import Foundation
import Darwin

enum MeetingReview: String {
    case details = "check-summary-details"
    case memo = "find-missed-notes"

    var title: String { self == .details ? "Check summary details" : "Find missed notes" }
    var symbol: String { self == .details ? "text.magnifyingglass" : "note.text.badge.plus" }
    var instructions: String {
        self == .details
            ? "Export Summary and Transcript together as Markdown to Anarlog’s Downloads folder."
            : "Export Memo and Summary together as Markdown to Anarlog’s Downloads folder."
    }

    struct Row {
        let line: String
        let evidence: [String]
        let reason: String
        let check: Bool
    }

    enum Failure: String, Error {
        case file = "Choose a Markdown export in Anarlog’s Downloads folder."
        case tooLarge = "Choose a shorter meeting export (up to 2 MB and 500 review lines)."
        case sections = "Export one meeting with the required sections. Check for repeated headings."
    }

    // Foundation can rewrite /private/tmp to /tmp. Compare the kernel path to
    // the path supplied by Desktop without accepting a redirected directory.
    static func isCanonical(_ url: URL) -> Bool {
        guard let path = Darwin.realpath(url.path, nil) else { return false }
        defer { free(path) }
        return String(cString: path) == url.path
    }

    // The only input is an explicitly selected, ordinary file directly inside the managed home.
    func read(_ url: URL, profile: URL) throws -> [Row] {
        let folder = profile.appendingPathComponent("Downloads", isDirectory: true)
        guard url.isFileURL, url.pathExtension.lowercased() == "md",
              url.deletingLastPathComponent().standardizedFileURL.path == folder.standardizedFileURL.path,
              Self.isCanonical(folder) else { throw Failure.file }
        let dir = open(folder.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard dir >= 0 else { throw Failure.file }
        defer { close(dir) }
        let fd = openat(dir, url.lastPathComponent, O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK)
        guard fd >= 0 else { throw Failure.file }
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        defer { try? handle.close() }
        var metadata = stat()
        guard fstat(fd, &metadata) == 0, metadata.st_mode & S_IFMT == S_IFREG,
              metadata.st_nlink == 1, metadata.st_uid == getuid() else { throw Failure.file }
        guard metadata.st_size <= 2_000_000 else { throw Failure.tooLarge }
        guard let bytes = try handle.read(upToCount: 2_000_001), bytes.count == metadata.st_size,
              let text = String(data: bytes, encoding: .utf8), !text.contains("\0") else { throw Failure.file }
        return try review(text)
    }

    private static let stop = Set("an and the by on to at is of we for in will that from it as this you they be have with or was not".split(separator: " ").map(String.init))
    private static func tokens(_ line: String) -> [String] {
        line.lowercased().replacingOccurrences(of: #"(?<=\d)(st|nd|rd|th)\b"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: #"(?<=\d),(?=\d{3}\b)"#, with: "", options: .regularExpression)
            .split { !$0.isLetter && !$0.isNumber }.map(String.init)
    }

    private static let detail = try! NSRegularExpression(pattern:
        #"\b(?i:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+\d{1,2}(?:st|nd|rd|th)?\b|\b\d{4}-\d\d-\d\d\b|[$€£]\d(?:,?\d)*(?:\.\d+)?[kKmMbB]?\b|\b\p{Lu}[\p{L}'’-]+\b(?=\s+(?:to|will|owns|agreed|should|must|is responsible)\b)"#)

    func review(_ text: String) throws -> [Row] {
        var sections = [String: [String]](), active = ""
        for part in text.split(whereSeparator: \.isNewline) {
            let raw = part.trimmingCharacters(in: .whitespaces)
            if ["## Memo", "## Summary", "## Transcript"].contains(raw) {
                guard sections[raw] == nil else { throw Failure.sections }
                active = raw
                sections[raw] = []
            } else if !active.isEmpty && !raw.hasPrefix("#") {
                let line = raw
                    .replacingOccurrences(of: "**", with: "")
                    .replacingOccurrences(of: #"\$"#, with: "$")
                    .trimmingCharacters(in: CharacterSet(charactersIn: " -*•\t"))
                if !line.isEmpty { sections[active, default: []].append(line) }
            }
        }
        guard let lines = sections[self == .details ? "## Summary" : "## Memo"], !lines.isEmpty,
              let source = sections[self == .details ? "## Transcript" : "## Summary"], !source.isEmpty
        else { throw Failure.sections }
        guard lines.count <= 500, source.count <= 10000, lines.allSatisfy({ $0.utf8.count <= 8192 }) else { throw Failure.tooLarge }
        let words = source.map { Set(Self.tokens($0)).subtracting(Self.stop) }
        var postings = [String: [Int]]()
        for (index, tokens) in words.enumerated() {
            for word in tokens { postings[word, default: []].append(index) }
        }
        var rows = [Row]()
        for line in lines {
            let terms = Set(Self.tokens(line)).subtracting(Self.stop)
            let details = Self.detail.matches(in: line, range: NSRange(line.startIndex..., in: line))
                .compactMap { Range($0.range, in: line).map { String(line[$0]) } }
            let anchors = self == .memo ? terms : terms.subtracting(details.flatMap(Self.tokens))
            var scores = [Int: Double]()
            for term in anchors.isEmpty ? terms : anchors {
                let hits = postings[term, default: []]
                for i in hits { scores[i, default: 0] += 1.0 / Double(hits.count) }
            }
            let closest = scores.keys.sorted {
                scores[$0] == scores[$1] ? $0 > $1 : scores[$0]! > scores[$1]!
            }.prefix(3)
            let quotes = closest.sorted().map { source[$0] }
            if self == .memo {
                let best = closest.map { terms.intersection(words[$0]).count }.max() ?? 0
                let weak = best == 0 || best * 2 < terms.count
                rows.append(Row(line: line, evidence: quotes, reason: weak ? "Little wording in common" : "Possible match", check: weak))
            } else {
                let missing = details.filter { item in
                    if let symbol = item.first, "$€£".contains(symbol) {
                        let amount = item.lowercased().replacingOccurrences(of: ",", with: "")
                        return !quotes.contains { quote in
                            Self.detail.matches(in: quote, range: NSRange(quote.startIndex..., in: quote)).contains { match in
                                guard let range = Range(match.range, in: quote) else { return false }
                                return quote[range].lowercased().replacingOccurrences(of: ",", with: "") == amount
                            }
                        }
                    }
                    let needle = " " + Self.tokens(item).joined(separator: " ") + " "
                    return !quotes.contains { (" " + Self.tokens($0).joined(separator: " ") + " ").contains(needle) }
                }
                let reason = quotes.isEmpty ? "No matching passage" :
                    missing.isEmpty ? "Compare wording" : "Check " + missing.joined(separator: ", ")
                rows.append(Row(line: line, evidence: quotes, reason: reason, check: quotes.isEmpty || !missing.isEmpty))
            }
        }
        return rows.filter(\.check) + rows.filter { !$0.check }
    }
}
