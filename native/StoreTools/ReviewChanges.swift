// Review changes: a menu bar helper window shared by the Lapce and CodeEdit mods.
// The user picks a project folder; the helper reads `git status` and `git diff` (read-only, with the
// repository's own config neutralised), lists each changed hunk, lets the user mark hunks reviewed, drops
// marks whose code has since changed, and opens a file in the exact Store editor that owns the helper.
// Nothing is ever written to the project. Marks live in the helper's own UserDefaults.

import AppKit
import CryptoKit
import Foundation

// MARK: - Pure model

enum ReviewChangeKind: Equatable {
  case modified, added, deleted, untracked, typeChanged, conflicted

  var badge: String {
    switch self {
    case .modified: return "M"
    case .added: return "A"
    case .deleted: return "D"
    case .untracked: return "?"
    case .typeChanged: return "T"
    case .conflicted: return "U"
    }
  }
}

struct ReviewStatusEntry: Equatable {
  let kind: ReviewChangeKind
  let path: String
}

struct ReviewHunk: Equatable {
  /// Stable across line shifts: derived from path and body text, never the `@@` line numbers.
  let key: String
  let header: String
  let lines: [String]
}

struct ReviewFile: Equatable {
  let entry: ReviewStatusEntry
  let hunks: [ReviewHunk]
  var path: String { entry.path }
}

enum ReviewParse {
  /// Parses `git status --porcelain=v1 -z --no-renames`.
  static func status(_ data: Data) -> [ReviewStatusEntry] {
    var entries: [ReviewStatusEntry] = []
    for record in data.split(separator: 0, omittingEmptySubsequences: true) {
      guard record.count > 3, let text = String(data: Data(record), encoding: .utf8) else { continue }
      let code = Array(text.prefix(2))
      let path = String(text.dropFirst(3))
      let kind: ReviewChangeKind
      switch (code[0], code[1]) {
      case ("?", "?"): kind = .untracked
      case ("!", "!"): continue
      case ("U", _), (_, "U"), ("A", "A"), ("D", "D"): kind = .conflicted
      case ("D", _), (_, "D"): kind = .deleted
      case ("A", _): kind = .added
      case ("T", _), (_, "T"): kind = .typeChanged
      default: kind = .modified
      }
      entries.append(ReviewStatusEntry(kind: kind, path: path))
    }
    return entries.sorted { $0.path.localizedStandardCompare($1.path) == .orderedAscending }
  }

  /// Splits a unified diff into hunks. Body lines always start with ` `, `+`, `-` or `\`, so a line
  /// starting with `@@ ` is always a hunk header.
  static func hunks(path: String, diff: String) -> [ReviewHunk] {
    var result: [ReviewHunk] = []
    var header: String?
    var body: [String] = []
    var seen: [String: Int] = [:]

    func flush() {
      guard let current = header else { return }
      let joined = body.joined(separator: "\n")
      let digest = ReviewMarks.digest([path, joined])
      let occurrence = seen[digest, default: 0]
      seen[digest] = occurrence + 1
      result.append(ReviewHunk(key: ReviewMarks.digest([digest, String(occurrence)]), header: current, lines: body))
    }

    for line in diff.split(separator: "\n", omittingEmptySubsequences: false) {
      if line.hasPrefix("@@ ") {
        flush()
        header = String(line)
        body = []
      } else if header != nil {
        body.append(String(line))
      }
    }
    flush()
    // A trailing newline in the diff produces one empty final line that is not part of the change.
    return result.map { hunk in
      var lines = hunk.lines
      if lines.last == "" { lines.removeLast() }
      return ReviewHunk(key: hunk.key, header: hunk.header, lines: lines)
    }
  }

  /// `-c filter.<name>.<clean|smudge|process>=` for every filter driver the repository's own config
  /// declares. An empty command is skipped by git, so a hostile repository cannot run a program while we
  /// read its diff. Input is `git config --local --list -z --name-only`.
  static func filterOverrides(configNames: Data) -> [String] {
    var names = Set<String>()
    for record in configNames.split(separator: 0, omittingEmptySubsequences: true) {
      guard let key = String(data: Data(record), encoding: .utf8),
        key.lowercased().hasPrefix("filter."), let dot = key.lastIndex(of: "."), dot > key.index(key.startIndex, offsetBy: 7)
      else { continue }
      let driver = String(key[key.index(key.startIndex, offsetBy: 7)..<dot])
      names.insert(driver)
    }
    return names.sorted().flatMap { name in
      ["clean", "smudge", "process"].flatMap { ["-c", "filter.\(name).\($0)="] }
    }
  }
}

/// Review marks for one project. A mark is the hash of the exact change that was reviewed, so any edit
/// to that change gives it a new key and the old mark simply stops matching.
struct ReviewMarks: Equatable {
  private(set) var keys: Set<String>

  init(keys: Set<String> = []) { self.keys = keys }

  static func digest(_ parts: [String]) -> String {
    var hasher = SHA256()
    for part in parts {
      hasher.update(data: Data(part.utf8))
      hasher.update(data: Data([0]))
    }
    return hasher.finalize().map { String(format: "%02x", $0) }.joined()
  }

  func contains(_ key: String) -> Bool { keys.contains(key) }

  mutating func toggle(_ key: String) {
    if !keys.insert(key).inserted { keys.remove(key) }
  }

  mutating func set(_ key: String, to marked: Bool) {
    if marked { keys.insert(key) } else { keys.remove(key) }
  }

  /// Drops marks for changes that no longer exist and returns how many were dropped.
  mutating func invalidate(keeping current: Set<String>) -> Int {
    let stale = keys.subtracting(current)
    keys.subtract(stale)
    return stale.count
  }
}

/// Storage for marks, keyed by project root. UserDefaults in the helper, a dictionary in tests.
protocol ReviewMarkStore: AnyObject {
  func load(project: String) -> Set<String>
  func save(_ keys: Set<String>, project: String)
}

final class DefaultsReviewMarkStore: ReviewMarkStore {
  private let defaults: UserDefaults
  init(profile: String) { defaults = UserDefaults(suiteName: "ReviewChanges." + ReviewMarks.digest([profile]))! }
  private func name(_ project: String) -> String { "ReviewChanges.marks." + ReviewMarks.digest([project]) }
  func load(project: String) -> Set<String> { Set(defaults.stringArray(forKey: name(project)) ?? []) }
  func save(_ keys: Set<String>, project: String) { defaults.set(keys.sorted(), forKey: name(project)) }
}

// MARK: - Reading the project (git, read-only)

struct ReviewGitError: Error, LocalizedError {
  let message: String
  var errorDescription: String? { message }
}

/// Runs git against one project without trusting anything configured inside it.
final class ReviewGit: Sendable {
  static let executable = "/usr/bin/git"
  static let outputLimit = 8 * 1024 * 1024
  static let timeout: TimeInterval = 20

  let root: URL

  init(root: URL) { self.root = root }

  /// The environment git sees: no user or system config, no prompts, no optional index writes.
  static var environment: [String: String] {
    [
      "PATH": "/usr/bin:/bin",
      "HOME": NSTemporaryDirectory(),
      "GIT_CONFIG_GLOBAL": "/dev/null",
      "GIT_CONFIG_SYSTEM": "/dev/null",
      "GIT_CONFIG_NOSYSTEM": "1",
      "GIT_ATTR_NOSYSTEM": "1",
      "GIT_TERMINAL_PROMPT": "0",
      "GIT_OPTIONAL_LOCKS": "0",
      "GIT_PAGER": "cat",
      "LC_ALL": "C",
    ]
  }

  /// Options that beat anything the repository's config or attributes can set.
  static let hardening: [String] = [
    "--no-optional-locks", "--literal-pathspecs",
    "-c", "core.fsmonitor=false",
    "-c", "core.untrackedCache=false",
    "-c", "core.hooksPath=/dev/null",
    "-c", "core.pager=cat",
    "-c", "core.quotePath=false",
    "-c", "core.sshCommand=/usr/bin/false",
    "-c", "diff.external=",
    "-c", "diff.renames=false",
    "-c", "color.ui=never",
  ]

  static var isAvailable: Bool {
    FileManager.default.isExecutableFile(atPath: executable)
      && FileManager.default.fileExists(atPath: "/Library/Developer/CommandLineTools/usr/bin/git")
      || FileManager.default.fileExists(atPath: "/Applications/Xcode.app/Contents/Developer/usr/bin/git")
  }

  func run(_ arguments: [String], extra: [String] = [], allowFailure: Bool = false) throws -> Data {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: Self.executable)
    process.arguments = ["-C", root.path] + Self.hardening + extra + arguments
    process.environment = Self.environment
    process.standardInput = FileHandle.nullDevice
    let output = Pipe()
    let errors = Pipe()
    process.standardOutput = output
    process.standardError = errors
    try process.run()

    let timer = DispatchWorkItem { if process.isRunning { process.terminate() } }
    DispatchQueue.global().asyncAfter(deadline: .now() + Self.timeout, execute: timer)
    defer { timer.cancel() }

    var data = Data()
    var overflow = false
    let errorBox = ErrorBox()
    let errorThread = Thread { errorBox.set(errors.fileHandleForReading.readDataToEndOfFile()) }
    errorThread.start()
    while true {
      let chunk = output.fileHandleForReading.availableData
      if chunk.isEmpty { break }
      if data.count + chunk.count > Self.outputLimit {
        overflow = true
        process.terminate()
        break
      }
      data.append(chunk)
    }
    process.waitUntilExit()
    errorThread.cancel()
    if overflow { throw ReviewGitError(message: "Too many changes to show at once.") }
    if process.terminationStatus != 0 && !allowFailure {
      let text = String(data: errorBox.value.prefix(400), encoding: .utf8) ?? ""
      throw ReviewGitError(message: text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        ? "Could not read this project's changes." : text.trimmingCharacters(in: .whitespacesAndNewlines))
    }
    return data
  }

  /// Resolves the repository top level for a folder the user chose.
  static func topLevel(of folder: URL) throws -> URL {
    let data = try ReviewGit(root: folder).run(["rev-parse", "--show-toplevel"])
    guard let text = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
      !text.isEmpty
    else { throw ReviewGitError(message: "This folder is not a git project.") }
    return URL(fileURLWithPath: text, isDirectory: true).resolvingSymlinksInPath()
  }

  struct Snapshot {
    let files: [ReviewFile]
    let truncated: Bool
  }

  static let fileLimit = 300
  static let previewBytes = 128 * 1024

  func snapshot() throws -> Snapshot {
    let names = try run(["config", "--includes", "--list", "-z", "--name-only"])
    let filters = ReviewParse.filterOverrides(configNames: names)

    let statusData = try run(
      ["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--ignore-submodules=all"],
      extra: filters)
    let entries = ReviewParse.status(statusData)

    let hasHead = (try? run(["rev-parse", "--verify", "-q", "HEAD^{commit}"], allowFailure: false)) != nil
    let base: String
    if hasHead {
      base = "HEAD"
    } else {
      let empty = try run(["hash-object", "-t", "tree", "/dev/null"])
      base = String(data: empty, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    }

    var files: [ReviewFile] = []
    for entry in entries.prefix(Self.fileLimit) {
      if entry.kind == .untracked {
        files.append(ReviewFile(entry: entry, hunks: untrackedHunks(entry)))
        continue
      }
      let diff = try run(
        ["diff", base, "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", "-U3", "--", entry.path],
        extra: filters)
      let text = String(decoding: diff, as: UTF8.self)
      var hunks = ReviewParse.hunks(path: entry.path, diff: text)
      if hunks.isEmpty {
        hunks = [wholeFileHunk(entry, note: entry.kind == .deleted ? "File deleted" : "Binary or empty change")]
      }
      files.append(ReviewFile(entry: entry, hunks: hunks))
    }
    return Snapshot(files: files, truncated: entries.count > Self.fileLimit)
  }

  /// Resolves a project-relative path and refuses anything outside the project (symlinks, `..`).
  func fileURL(for path: String) -> URL? {
    let candidate = root.appendingPathComponent(path).resolvingSymlinksInPath()
    let prefix = root.path.hasSuffix("/") ? root.path : root.path + "/"
    guard candidate.path.hasPrefix(prefix) else { return nil }
    var isDirectory: ObjCBool = false
    guard FileManager.default.fileExists(atPath: candidate.path, isDirectory: &isDirectory), !isDirectory.boolValue
    else { return nil }
    guard (try? candidate.resourceValues(forKeys: [.isRegularFileKey]))?.isRegularFile == true else { return nil }
    return candidate
  }

  private func untrackedHunks(_ entry: ReviewStatusEntry) -> [ReviewHunk] {
    guard let url = fileURL(for: entry.path), let handle = try? FileHandle(forReadingFrom: url) else {
      return [wholeFileHunk(entry, note: "New file")]
    }
    defer { try? handle.close() }
    let sample = (try? handle.read(upToCount: Self.previewBytes)) ?? Data()
    let digest = Self.digest(of: url)
    guard !sample.contains(0), let text = String(data: sample, encoding: .utf8) else {
      return [ReviewHunk(key: ReviewMarks.digest([entry.path, "new", digest]), header: "New file", lines: ["Binary file"])]
    }
    var lines = text.split(separator: "\n", omittingEmptySubsequences: false).map { "+" + $0 }
    if lines.last == "+" { lines.removeLast() }
    return [ReviewHunk(key: ReviewMarks.digest([entry.path, "new", digest]), header: "New file", lines: lines)]
  }

  private func wholeFileHunk(_ entry: ReviewStatusEntry, note: String) -> ReviewHunk {
    let digest = fileURL(for: entry.path).map { Self.digest(of: $0) } ?? "gone"
    return ReviewHunk(key: ReviewMarks.digest([entry.path, entry.kind.badge, digest]), header: note, lines: [])
  }

  /// Streams the file through SHA-256 so large files stay cheap. Symlinks hash their target text.
  static func digest(of url: URL) -> String {
    if let target = try? FileManager.default.destinationOfSymbolicLink(atPath: url.path) {
      return ReviewMarks.digest(["link", target])
    }
    guard let handle = try? FileHandle(forReadingFrom: url) else { return "unreadable" }
    defer { try? handle.close() }
    var hasher = SHA256()
    var total = 0
    while let chunk = try? handle.read(upToCount: 1 << 20), !chunk.isEmpty {
      hasher.update(data: chunk)
      total += chunk.count
      if total > 64 << 20 { return "large-\(total)" }
    }
    return hasher.finalize().map { String(format: "%02x", $0) }.joined()
  }
}

private final class ErrorBox: @unchecked Sendable {
  private let lock = NSLock()
  private var data = Data()
  func set(_ value: Data) { lock.lock(); data = value; lock.unlock() }
  var value: Data { lock.lock(); defer { lock.unlock() }; return data }
}

// MARK: - Editor support

enum ReviewEditor {
  /// An app can be asked to open a file only if it declares document types.
  static func canOpenFiles(bundleURL: URL?) -> Bool {
    guard let bundleURL, let info = Bundle(url: bundleURL)?.infoDictionary else { return false }
    return !((info["CFBundleDocumentTypes"] as? [[String: Any]]) ?? []).isEmpty
  }

  /// Sends "open this file" to one running process by its pid. Unlike asking Launch Services to open the
  /// file with an app, this can never start a second copy of the editor or launch one that has quit.
  static func open(_ url: URL, inProcess pid: pid_t) -> OSStatus {
    let target = NSAppleEventDescriptor(processIdentifier: pid)
    let event = NSAppleEventDescriptor(
      eventClass: AEEventClass(kCoreEventClass), eventID: AEEventID(kAEOpenDocuments),
      targetDescriptor: target, returnID: AEReturnID(kAutoGenerateReturnID),
      transactionID: AETransactionID(kAnyTransactionID))
    let files = NSAppleEventDescriptor.list()
    files.insert(NSAppleEventDescriptor(fileURL: url), at: 1)
    event.setParam(files, forKeyword: AEKeyword(keyDirectObject))
    guard let message = event.aeDesc else { return OSStatus(paramErr) }
    return AESendMessage(message, nil, AESendMode(kAENoReply | kAENeverInteract), 5)
  }

  static func failure(_ status: OSStatus, editor: String) -> String {
    switch Int(status) {
    case errAEEventNotPermitted:
      return "Allow this helper to control \(editor) in System Settings > Privacy & Security > Automation."
    case Int(procNotFound), errAENoSuchObject:
      return "\(editor) is no longer running."
    default:
      return "Could not open the file in \(editor)."
    }
  }
}

// MARK: - Window

@MainActor
final class ReviewChanges: NSObject, NSTableViewDataSource, NSTableViewDelegate, NSWindowDelegate {
  private let editor: NSRunningApplication
  private let store: ReviewMarkStore

  private var git: ReviewGit?
  private var files: [ReviewFile] = []
  private var marks = ReviewMarks()
  private var refreshID = 0
  private var message = "Choose a project folder to review its changes."

  private var window: NSWindow?
  private let fileTable = NSTableView()
  private let hunkTable = NSTableView()
  private let projectLabel = NSTextField(labelWithString: "")
  private let statusLabel = NSTextField(labelWithString: "")
  private let progressLabel = NSTextField(labelWithString: "")
  private let progressBar = NSProgressIndicator()
  private let emptyLabel = NSTextField(wrappingLabelWithString: "")
  private let refreshButton = NSButton(title: "Refresh", target: nil, action: nil)
  private let markButton = NSButton(title: "Mark Reviewed", target: nil, action: nil)
  private let markFileButton = NSButton(title: "Mark File", target: nil, action: nil)
  private let nextButton = NSButton(title: "Next Unreviewed", target: nil, action: nil)
  private let openButton = NSButton(title: "Open in Editor", target: nil, action: nil)

  private static let mono = NSFont.monospacedSystemFont(ofSize: 12, weight: .regular)
  private static let maxLines = 400

  init(editor: NSRunningApplication, store: ReviewMarkStore) {
    self.editor = editor
    self.store = store
    super.init()
  }

  func show() {
    if window == nil { buildWindow() }
    guard let window else { return }
    if #available(macOS 14.0, *) { NSApp.activate() } else { NSApp.activate(ignoringOtherApps: true) }
    window.makeKeyAndOrderFront(nil)
    guard window.attachedSheet == nil else { return }
    if git == nil {
      chooseProject()
    } else {
      refresh()
    }
  }

  // MARK: Actions

  @objc private func chooseProjectAction(_ sender: Any?) { chooseProject() }
  @objc private func refreshAction(_ sender: Any?) { refresh() }

  private func chooseProject() {
    let panel = NSOpenPanel()
    panel.canChooseDirectories = true
    panel.canChooseFiles = false
    panel.allowsMultipleSelection = false
    panel.prompt = "Review"
    panel.message = "Choose the project folder whose changes you want to review."
    let handle: (NSApplication.ModalResponse) -> Void = { [weak self] response in
      guard response == .OK, let folder = panel.url else { return }
      self?.open(folder: folder)
    }
    if let window, window.isVisible {
      panel.beginSheetModal(for: window, completionHandler: handle)
    } else {
      handle(panel.runModal())
    }
  }

  private func open(folder: URL) {
    guard ReviewGit.isAvailable else {
      setMessage("Git is not installed. Install the Xcode command line tools, then try again.")
      return
    }
    refreshID += 1
    let request = refreshID
    // A new project must never inherit the previous project's selected path or actions.
    git = nil
    files = []
    projectLabel.stringValue = ""
    window?.title = "Review changes"
    reload()
    hunkTable.reloadData()
    setMessage("Reading changes…")
    Task { [weak self] in
      do {
        let root = try await Task.detached { try ReviewGit.topLevel(of: folder) }.value
        guard let self, request == self.refreshID else { return }
        self.git = ReviewGit(root: root)
        self.marks = ReviewMarks(keys: self.store.load(project: root.path))
        self.projectLabel.attributedStringValue = Self.renderProject(root)
        self.window?.title = "Review changes · " + root.lastPathComponent
        self.refresh()
      } catch {
        guard let self, request == self.refreshID else { return }
        self.setMessage(error.localizedDescription)
      }
    }
  }

  private func refresh() {
    guard let git else { return }
    refreshID += 1
    let id = refreshID
    let selectedPath = selectedFile?.path
    Task { [weak self] in
      do {
        let snapshot = try await Task.detached { try git.snapshot() }.value
        guard let self, id == self.refreshID else { return }
        self.apply(snapshot, project: git.root.path, keepSelection: selectedPath)
      } catch {
        guard let self, id == self.refreshID else { return }
        self.files = []
        self.reload()
        self.setMessage(error.localizedDescription)
      }
    }
  }

  private func apply(_ snapshot: ReviewGit.Snapshot, project: String, keepSelection: String?) {
    files = snapshot.files
    let current = Set(files.flatMap { $0.hunks.map(\.key) })
    // Without the full list (too many files) we cannot tell stale from unseen, so keep marks.
    let dropped = snapshot.truncated ? 0 : marks.invalidate(keeping: current)
    if dropped > 0 { store.save(marks.keys, project: project) }
    var note = files.isEmpty ? "No changes in this project." : ""
    if dropped > 0 { note = "\(dropped) reviewed \(dropped == 1 ? "change" : "changes") edited since you marked it." }
    if snapshot.truncated { note = "Showing the first \(ReviewGit.fileLimit) changed files." }
    setMessage(note)
    reload()
    let index = files.firstIndex { $0.path == keepSelection } ?? (files.isEmpty ? nil : 0)
    if let index { fileTable.selectRowIndexes([index], byExtendingSelection: false) }
    hunkTable.reloadData()
    updateControls()
  }

  private var selectedFile: ReviewFile? {
    let row = fileTable.selectedRow
    return files.indices.contains(row) ? files[row] : nil
  }

  private func hunks(of file: ReviewFile?) -> [ReviewHunk] { file?.hunks ?? [] }

  @objc private func markSelected(_ sender: Any?) {
    guard let file = selectedFile else { return }
    let rows = hunkTable.selectedRowIndexes.isEmpty ? IndexSet(file.hunks.indices) : hunkTable.selectedRowIndexes
    let selected = rows.compactMap { file.hunks.indices.contains($0) ? file.hunks[$0] : nil }
    let allMarked = selected.allSatisfy { marks.contains($0.key) }
    for hunk in selected { marks.set(hunk.key, to: !allMarked) }
    persist()
  }

  @objc private func markFile(_ sender: Any?) {
    guard let file = selectedFile else { return }
    let allMarked = file.hunks.allSatisfy { marks.contains($0.key) }
    for hunk in file.hunks { marks.set(hunk.key, to: !allMarked) }
    persist()
  }

  @objc private func nextUnreviewed(_ sender: Any?) {
    guard !files.isEmpty else { return }
    let start = max(fileTable.selectedRow, 0)
    for step in 0..<files.count {
      let index = (start + step) % files.count
      guard let hunkIndex = files[index].hunks.firstIndex(where: { !marks.contains($0.key) }) else { continue }
      fileTable.selectRowIndexes([index], byExtendingSelection: false)
      fileTable.scrollRowToVisible(index)
      hunkTable.reloadData()
      hunkTable.selectRowIndexes([hunkIndex], byExtendingSelection: false)
      hunkTable.scrollRowToVisible(hunkIndex)
      updateControls()
      return
    }
    setMessage("Everything is reviewed.")
  }

  @objc private func openInEditor(_ sender: Any?) {
    guard let git, let file = selectedFile, !editor.isTerminated,
      let url = git.fileURL(for: file.path)
    else { return }
    let status = ReviewEditor.open(url, inProcess: editor.processIdentifier)
    if status == noErr {
      if #available(macOS 14.0, *) { editor.activate() } else { editor.activate(options: .activateIgnoringOtherApps) }
    } else {
      setMessage(ReviewEditor.failure(status, editor: editor.localizedName ?? "the editor"))
    }
  }

  private func persist() {
    guard let git else { return }
    store.save(marks.keys, project: git.root.path)
    reload()
    hunkTable.reloadData()
    updateControls()
  }

  private func reload() {
    let row = fileTable.selectedRow
    fileTable.reloadData()
    if row >= 0 && row < files.count { fileTable.selectRowIndexes([row], byExtendingSelection: false) }
  }

  private func setMessage(_ text: String) {
    message = text
    updateControls()
  }

  private func progress(of file: ReviewFile) -> (done: Int, total: Int) {
    (file.hunks.filter { marks.contains($0.key) }.count, file.hunks.count)
  }

  private func updateControls() {
    let total = files.reduce(0) { $0 + $1.hunks.count }
    let done = files.reduce(0) { $0 + progress(of: $1).done }
    progressLabel.stringValue = total == 0 ? "" : "\(done) of \(total) reviewed"
    progressBar.isHidden = total == 0
    progressBar.maxValue = Double(max(total, 1))
    progressBar.doubleValue = Double(done)
    emptyLabel.isHidden = !files.isEmpty
    emptyLabel.stringValue = message
    statusLabel.stringValue = files.isEmpty ? "" : message
    refreshButton.isEnabled = git != nil
    let hasFile = selectedFile != nil
    markButton.isEnabled = hasFile
    markFileButton.isEnabled = hasFile
    nextButton.isEnabled = done < total
    let canOpen = hasFile && !editor.isTerminated && selectedFile?.entry.kind != .deleted
      && ReviewEditor.canOpenFiles(bundleURL: editor.bundleURL)
    openButton.isEnabled = canOpen
    openButton.title = editor.localizedName.map { "Open in \($0)" } ?? "Open in Editor"
  }

  // MARK: Table

  func numberOfRows(in tableView: NSTableView) -> Int {
    tableView === fileTable ? files.count : hunks(of: selectedFile).count
  }

  func tableView(_ tableView: NSTableView, objectValueFor column: NSTableColumn?, row: Int) -> Any? {
    if tableView === fileTable {
      guard files.indices.contains(row) else { return nil }
      let file = files[row]
      if column?.identifier.rawValue == "progress" {
        let p = progress(of: file)
        let finished = p.done == p.total
        let right = NSMutableParagraphStyle()
        right.alignment = .right
        return NSAttributedString(
          string: finished ? "✓" : "\(p.done)/\(p.total)",
          attributes: [
            .font: NSFont.monospacedDigitSystemFont(ofSize: 11, weight: .regular),
            .foregroundColor: finished ? NSColor.systemGreen : NSColor.secondaryLabelColor,
            .paragraphStyle: right,
          ])
      }
      return Self.render(file)
    }
    let list = hunks(of: selectedFile)
    guard list.indices.contains(row) else { return nil }
    if column?.identifier.rawValue == "done" { return marks.contains(list[row].key) ? 1 : 0 }
    return Self.render(list[row], reviewed: marks.contains(list[row].key))
  }

  func tableView(_ tableView: NSTableView, setObjectValue object: Any?, for column: NSTableColumn?, row: Int) {
    guard tableView === hunkTable, column?.identifier.rawValue == "done" else { return }
    let list = hunks(of: selectedFile)
    guard list.indices.contains(row) else { return }
    marks.set(list[row].key, to: (object as? Int ?? 0) != 0)
    persist()
  }

  func tableView(_ tableView: NSTableView, heightOfRow row: Int) -> CGFloat {
    guard tableView === hunkTable else { return 24 }
    let list = hunks(of: selectedFile)
    guard list.indices.contains(row) else { return 20 }
    return CGFloat(min(list[row].lines.count, Self.maxLines + 1) + 2) * 15 + 6
  }

  func tableViewSelectionDidChange(_ notification: Notification) {
    guard (notification.object as? NSTableView) === fileTable else { return }
    hunkTable.reloadData()
    updateControls()
  }

  private static func renderProject(_ root: URL) -> NSAttributedString {
    let paragraph = NSMutableParagraphStyle()
    paragraph.lineBreakMode = .byTruncatingMiddle
    let result = NSMutableAttributedString(
      string: root.lastPathComponent,
      attributes: [.font: NSFont.systemFont(ofSize: 13, weight: .semibold), .foregroundColor: NSColor.labelColor, .paragraphStyle: paragraph])
    let parent = (root.deletingLastPathComponent().path as NSString).abbreviatingWithTildeInPath
    result.append(NSAttributedString(string: "   " + parent, attributes: [.font: NSFont.systemFont(ofSize: 11), .foregroundColor: NSColor.secondaryLabelColor, .paragraphStyle: paragraph]))
    return result
  }

  private static func render(_ file: ReviewFile) -> NSAttributedString {
    let color: NSColor
    switch file.entry.kind {
    case .added, .untracked: color = .systemGreen
    case .deleted: color = .systemRed
    case .conflicted: color = .systemPurple
    default: color = .systemOrange
    }
    let name = (file.path as NSString).lastPathComponent
    let folder = (file.path as NSString).deletingLastPathComponent
    let result = NSMutableAttributedString(
      string: file.entry.kind.badge + "  ",
      attributes: [.font: NSFont.monospacedSystemFont(ofSize: 11, weight: .semibold), .foregroundColor: color])
    result.append(NSAttributedString(string: name, attributes: [.font: NSFont.systemFont(ofSize: 12, weight: .medium), .foregroundColor: NSColor.labelColor]))
    if !folder.isEmpty {
      result.append(NSAttributedString(string: "  " + folder, attributes: [.font: NSFont.systemFont(ofSize: 11), .foregroundColor: NSColor.secondaryLabelColor]))
    }
    return result
  }

  private static func render(_ hunk: ReviewHunk, reviewed: Bool) -> NSAttributedString {
    let result = NSMutableAttributedString()
    func add(_ text: String, color: NSColor, background: NSColor? = nil) {
      var attributes: [NSAttributedString.Key: Any] = [.font: mono, .foregroundColor: color]
      if let background { attributes[.backgroundColor] = background }
      result.append(NSAttributedString(string: text + "\n", attributes: attributes))
    }
    let tint = NSColor.labelColor.withAlphaComponent(0.06)
    if reviewed {
      add("✓ Reviewed  " + hunk.header, color: .systemGreen, background: tint)
    } else {
      add(hunk.header, color: .secondaryLabelColor, background: tint)
    }
    // Reviewed hunks fade back so what is left to read stands out.
    let fade: CGFloat = reviewed ? 0.5 : 1
    for line in hunk.lines.prefix(maxLines) {
      switch line.first {
      case "+": add(line, color: NSColor.labelColor.withAlphaComponent(fade), background: NSColor.systemGreen.withAlphaComponent(0.18 * fade))
      case "-": add(line, color: NSColor.labelColor.withAlphaComponent(fade), background: NSColor.systemRed.withAlphaComponent(0.18 * fade))
      default: add(line, color: NSColor.secondaryLabelColor.withAlphaComponent(fade))
      }
    }
    if hunk.lines.count > maxLines {
      add("… \(hunk.lines.count - maxLines) more lines. Open the file to see them.", color: .secondaryLabelColor)
    }
    return result
  }

  // MARK: Window

  func windowWillClose(_ notification: Notification) { refreshID += 1 }

  func windowDidBecomeKey(_ notification: Notification) {
    if git != nil, !files.isEmpty || message.isEmpty { refresh() }
  }

  private func buildWindow() {
    let window = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 980, height: 640),
      styleMask: [.titled, .closable, .miniaturizable, .resizable],
      backing: .buffered, defer: false)
    window.title = "Review changes"
    window.isReleasedWhenClosed = false
    window.delegate = self
    window.center()
    window.setFrameAutosaveName("ReviewChanges")

    func configure(_ button: NSButton, _ action: Selector, key: String = "", mask: NSEvent.ModifierFlags = []) {
      button.target = self
      button.action = action
      button.bezelStyle = .rounded
      button.keyEquivalent = key
      button.keyEquivalentModifierMask = mask
    }
    let choose = NSButton(title: "Choose Folder…", target: nil, action: nil)
    configure(choose, #selector(chooseProjectAction(_:)))
    configure(refreshButton, #selector(refreshAction(_:)), key: "r", mask: .command)
    configure(markButton, #selector(markSelected(_:)), key: "\r", mask: .command)
    configure(markFileButton, #selector(markFile(_:)))
    configure(nextButton, #selector(nextUnreviewed(_:)), key: "]", mask: .command)
    configure(openButton, #selector(openInEditor(_:)), key: "o", mask: .command)

    projectLabel.lineBreakMode = .byTruncatingMiddle
    projectLabel.maximumNumberOfLines = 1
    projectLabel.textColor = .secondaryLabelColor
    projectLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    projectLabel.setContentHuggingPriority(.defaultLow, for: .horizontal)
    statusLabel.textColor = .secondaryLabelColor
    statusLabel.lineBreakMode = .byTruncatingTail
    statusLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    statusLabel.stringValue = message
    progressLabel.textColor = .secondaryLabelColor
    progressLabel.font = .monospacedDigitSystemFont(ofSize: 12, weight: .regular)
    progressBar.style = .bar
    progressBar.isIndeterminate = false
    progressBar.minValue = 0
    progressBar.controlSize = .small
    progressBar.widthAnchor.constraint(equalToConstant: 90).isActive = true
    markButton.hasDestructiveAction = false
    markButton.bezelColor = .controlAccentColor
    emptyLabel.alignment = .center
    emptyLabel.textColor = .secondaryLabelColor
    emptyLabel.font = .systemFont(ofSize: 13)
    emptyLabel.translatesAutoresizingMaskIntoConstraints = false

    let top = NSStackView(views: [choose, projectLabel, progressBar, progressLabel, refreshButton])
    top.orientation = .horizontal
    top.spacing = 8

    let bottom = NSStackView(views: [statusLabel, NSView(), markFileButton, markButton, nextButton, openButton])
    bottom.orientation = .horizontal
    bottom.spacing = 8

    for (table, identifiers) in [(fileTable, ["path", "progress"]), (hunkTable, ["done", "hunk"])] {
      for identifier in identifiers {
        let column = NSTableColumn(identifier: NSUserInterfaceItemIdentifier(identifier))
        switch identifier {
        case "path": column.resizingMask = .autoresizingMask; column.width = 120; column.minWidth = 80
        case "progress": column.width = 56; column.minWidth = 56; column.maxWidth = 64
        case "done":
          column.width = 28; column.minWidth = 28; column.maxWidth = 28
          let cell = NSButtonCell()
          cell.setButtonType(.switch)
          cell.title = ""
          column.dataCell = cell
        default: column.width = 640; column.resizingMask = .autoresizingMask
        }
        if identifier == "path" || identifier == "progress" || identifier == "hunk" {
          (column.dataCell as? NSTextFieldCell)?.font = identifier == "hunk" ? Self.mono : .systemFont(ofSize: 12)
          (column.dataCell as? NSTextFieldCell)?.lineBreakMode = identifier == "hunk" ? .byClipping : .byTruncatingMiddle
        }
        table.addTableColumn(column)
      }
      table.headerView = nil
      table.dataSource = self
      table.delegate = self
      table.usesAlternatingRowBackgroundColors = false
    }
    hunkTable.allowsMultipleSelection = true
    fileTable.intercellSpacing = NSSize(width: 4, height: 2)
    fileTable.columnAutoresizingStyle = .firstColumnOnlyAutoresizingStyle
    hunkTable.gridStyleMask = .solidHorizontalGridLineMask
    fileTable.setAccessibilityLabel("Changed files")
    hunkTable.setAccessibilityLabel("Changes in the selected file")

    func scroll(_ view: NSView) -> NSScrollView {
      let scrollView = NSScrollView()
      scrollView.documentView = view
      scrollView.hasVerticalScroller = true
      scrollView.hasHorizontalScroller = view === hunkTable
      scrollView.borderType = .noBorder
      scrollView.drawsBackground = view === hunkTable
      return scrollView
    }
    let left = scroll(fileTable)
    left.widthAnchor.constraint(greaterThanOrEqualToConstant: 220).isActive = true
    let split = NSSplitView()
    split.isVertical = true
    split.dividerStyle = .thin
    split.addArrangedSubview(left)
    split.addArrangedSubview(scroll(hunkTable))
    split.setHoldingPriority(.defaultHigh, forSubviewAt: 0)

    let splitHost = NSView()
    split.translatesAutoresizingMaskIntoConstraints = false
    splitHost.addSubview(split)
    splitHost.addSubview(emptyLabel)
    NSLayoutConstraint.activate([
      split.leadingAnchor.constraint(equalTo: splitHost.leadingAnchor),
      split.trailingAnchor.constraint(equalTo: splitHost.trailingAnchor),
      split.topAnchor.constraint(equalTo: splitHost.topAnchor),
      split.bottomAnchor.constraint(equalTo: splitHost.bottomAnchor),
      emptyLabel.centerXAnchor.constraint(equalTo: splitHost.centerXAnchor),
      emptyLabel.centerYAnchor.constraint(equalTo: splitHost.centerYAnchor),
      emptyLabel.widthAnchor.constraint(lessThanOrEqualTo: splitHost.widthAnchor, constant: -48),
    ])
    let content = NSStackView(views: [top, splitHost, bottom])
    content.orientation = .vertical
    content.alignment = .leading
    content.spacing = 10
    content.edgeInsets = NSEdgeInsets(top: 12, left: 12, bottom: 12, right: 12)
    for view in [top, splitHost, bottom] { view.translatesAutoresizingMaskIntoConstraints = false }
    window.contentView = content
    for view in [top, splitHost, bottom] {
      view.leadingAnchor.constraint(equalTo: content.leadingAnchor, constant: 12).isActive = true
      view.trailingAnchor.constraint(equalTo: content.trailingAnchor, constant: -12).isActive = true
    }
    self.window = window
    updateControls()
  }
}
