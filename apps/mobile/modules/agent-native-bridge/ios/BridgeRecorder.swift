import AVFoundation
import Foundation

struct BridgeCaptureOptions: Codable {
  struct Upload: Codable { var endpoint: String; var token: String }
  var sampleRate: Double
  var channels: UInt32
  var chunkSeconds: Int
  var upload: Upload?
}

struct BridgeRecording: Codable {
  var id: String
  var owner: String
  var state: String
  var sampleRate: Double
  var channels: UInt32
  var chunkSeconds: Int
  var createdAt: Double
  var chunks: [String]
}

final class BridgeRecorder {
  static let shared = BridgeRecorder()
  static let root = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    .appendingPathComponent("NativeBridgeAudio", isDirectory: true)
  private let queue = DispatchQueue(label: "com.agentnative.bridge.capture", qos: .userInitiated)
  private let buffers = DispatchSemaphore(value: 64)
  private var records: [String: BridgeRecording] = [:]
  private var storedBytes = 0
  private var activeId: String?
  private var engine: AVAudioEngine?
  private var converter: AVAudioConverter?
  private var file: AVAudioFile?
  private var partialURL: URL?
  private var frames: AVAudioFramePosition = 0
  private var upload: BridgeCaptureOptions.Upload?
  private var observers: [NSObjectProtocol] = []
  var onStatus: ((String, [String: Any]) -> Void)?

  private init() {
    try? FileManager.default.createDirectory(at: Self.root, withIntermediateDirectories: true,
      attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
    var root = Self.root
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try? root.setResourceValues(values)
    recover()
    storedBytes = diskBytes()
    for name in [AVAudioSession.interruptionNotification, AVAudioSession.routeChangeNotification,
      .AVAudioEngineConfigurationChange, AVAudioSession.mediaServicesWereResetNotification] {
      observers.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: nil) { [weak self] notification in
        if notification.name == AVAudioSession.routeChangeNotification,
          let reason = notification.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
          reason == AVAudioSession.RouteChangeReason.categoryChange.rawValue { return }
        if notification.name == AVAudioSession.interruptionNotification,
          notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt != AVAudioSession.InterruptionType.began.rawValue { return }
        self?.queue.async { [weak self] in self?.interrupt() }
      })
    }
  }

  static func validEndpoint(_ endpoint: String, owner: String) -> Bool {
    guard let url = URL(string: endpoint), let base = URL(string: owner),
      url.scheme == "https", base.scheme == "https", url.host == "labs.agent-native.com",
      base.host == url.host, url.port == nil, base.port == nil, url.user == nil, url.password == nil,
      !url.absoluteString.lowercased().contains("%2f"), !url.absoluteString.lowercased().contains("%5c") else { return false }
    let mount = base.path.hasSuffix("/") ? String(base.path.dropLast()) : base.path
    return !mount.isEmpty && (url.path == mount || url.path.hasPrefix(mount + "/"))
  }

  func start(owner: String, json: String) throws -> [String: Any] {
    try queue.sync {
      guard activeId == nil else { throw BridgeFailure("BUSY") }
      guard Self.validEndpoint(owner, owner: owner) else { throw BridgeFailure("FORBIDDEN_ORIGIN") }
      let options = try JSONDecoder().decode(BridgeCaptureOptions.self, from: Data(json.utf8))
      guard [16000, 24000, 44100, 48000].contains(options.sampleRate), (1...2).contains(options.channels),
        (1...60).contains(options.chunkSeconds) else { throw BridgeFailure("INVALID_REQUEST") }
      if let upload = options.upload {
        guard Self.validEndpoint(upload.endpoint, owner: owner), !upload.token.isEmpty,
          upload.token.count <= 4096, !upload.token.contains("\n"), !upload.token.contains("\r") else { throw BridgeFailure("INVALID_REQUEST") }
      }
      let id = UUID().uuidString
      let record = BridgeRecording(id: id, owner: owner, state: "recording", sampleRate: options.sampleRate,
        channels: options.channels, chunkSeconds: options.chunkSeconds, createdAt: Date().timeIntervalSince1970, chunks: [])
      try FileManager.default.createDirectory(at: directory(id), withIntermediateDirectories: true,
        attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
      records[id] = record
      activeId = id
      upload = options.upload
      do {
        try persist(id)
        try beginEngine(record)
      } catch {
        stopEngine()
        try? finalize()
        records[id]?.state = "error"
        try? persist(id)
        activeId = nil
        upload = nil
        throw error
      }
      emit(id)
      return snapshot(id)
    }
  }

  func status(owner: String) throws -> [String: Any] {
    queue.sync {
      let id = records.values.filter { $0.owner == owner }.max { $0.createdAt < $1.createdAt }?.id
      return id.map(snapshot) ?? ["id": NSNull(), "state": "idle", "sampleRate": 0, "channels": 0, "chunks": []]
    }
  }

  func command(owner: String, command: String, id: String) throws -> [String: Any] {
    try queue.sync {
      guard let record = records[id], record.owner == owner else { throw BridgeFailure("NOT_FOUND") }
      if command == "delete" {
        guard activeId != id else { throw BridgeFailure("INVALID_STATE") }
        BridgeUploader.shared.cancel(recordingId: id)
        let bytes = diskBytes(in: directory(id))
        try FileManager.default.removeItem(at: directory(id))
        storedBytes = max(0, storedBytes - bytes)
        records.removeValue(forKey: id)
        return ["ok": true]
      }
      if command == "resume" {
        guard activeId == id, ["paused", "interrupted"].contains(record.state) else { throw BridgeFailure("INVALID_STATE") }
        do { try beginEngine(record) } catch {
          stopEngine()
          try? finalize()
          records[id]?.state = "interrupted"
          try? persist(id)
          throw error
        }
        records[id]?.state = "recording"
      } else if command == "pause" || command == "stop" {
        guard activeId == id || (command == "stop" && record.state == "recovered") else { throw BridgeFailure("INVALID_STATE") }
        stopEngine()
        do { try finalize() } catch {
          records[id]?.state = "error"
          if command == "stop" { activeId = nil; upload = nil }
          try? persist(id)
          emit(id)
          throw error
        }
        records[id]?.state = command == "pause" ? "paused" : "stopped"
        if command == "stop" { activeId = nil; upload = nil }
      } else { throw BridgeFailure("INVALID_REQUEST") }
      try persist(id)
      emit(id)
      return snapshot(id)
    }
  }

  private func beginEngine(_ record: BridgeRecording) throws {
    let session = AVAudioSession.sharedInstance()
    try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker])
    try session.setPreferredSampleRate(record.sampleRate)
    try session.setActive(true)
    let engine = AVAudioEngine()
    self.engine = engine
    let input = engine.inputNode
    let format = input.outputFormat(forBus: 0)
    guard format.sampleRate > 0, format.channelCount > 0,
      let target = AVAudioFormat(standardFormatWithSampleRate: record.sampleRate, channels: record.channels),
      let converter = AVAudioConverter(from: format, to: target) else { throw BridgeFailure("IO_ERROR") }
    self.converter = converter
    let generation = UUID()
    captureGeneration = generation
    input.installTap(onBus: 0, bufferSize: 4096, format: format) { [weak self] buffer, _ in
      guard let self else { return }
      guard self.buffers.wait(timeout: .now()) == .success else {
        NSLog("NativeBridgeAudio stopped: capture buffer capacity exceeded")
        self.queue.async { [weak self] in self?.interrupt(error: true) }
        return
      }
      guard let copy = AVAudioPCMBuffer(pcmFormat: buffer.format, frameCapacity: buffer.frameLength) else {
        self.buffers.signal()
        return
      }
      copy.frameLength = buffer.frameLength
      let source = UnsafeMutableAudioBufferListPointer(buffer.mutableAudioBufferList)
      let destination = UnsafeMutableAudioBufferListPointer(copy.mutableAudioBufferList)
      for index in 0..<source.count {
        if let src = source[index].mData, let dst = destination[index].mData {
          memcpy(dst, src, Int(source[index].mDataByteSize))
        }
      }
      self.queue.async { [weak self] in
        defer { self?.buffers.signal() }
        guard let self, self.captureGeneration == generation else { return }
        do { try self.write(copy, record: record, converter: converter) }
        catch {
          NSLog("NativeBridgeAudio stopped: audio I/O error %ld", (error as NSError).code)
          self.interrupt(error: true)
        }
      }
    }
    engine.prepare()
    try engine.start()
  }

  private var captureGeneration: UUID?

  private func write(_ buffer: AVAudioPCMBuffer, record: BridgeRecording, converter: AVAudioConverter) throws {
    let capacity = AVAudioFrameCount(ceil(Double(buffer.frameLength) * record.sampleRate / buffer.format.sampleRate) + 32)
    guard let output = AVAudioPCMBuffer(pcmFormat: converter.outputFormat, frameCapacity: capacity) else { throw BridgeFailure("IO_ERROR") }
    var supplied = false
    var error: NSError?
    converter.convert(to: output, error: &error) { _, status in
      if supplied { status.pointee = .noDataNow; return nil }
      supplied = true
      status.pointee = .haveData
      return buffer
    }
    if let error { throw error }
    if file == nil {
      guard (records[record.id]?.chunks.count ?? 0) < 1024, storedBytes < 512 * 1024 * 1024 else { throw BridgeFailure("IO_ERROR") }
      let url = directory(record.id).appendingPathComponent(UUID().uuidString + ".partial.caf")
      partialURL = url
      file = try AVAudioFile(forWriting: url, settings: converter.outputFormat.settings)
      try FileManager.default.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: url.path)
      frames = 0
    }
    try file?.write(from: output)
    frames += AVAudioFramePosition(output.frameLength)
    if frames >= AVAudioFramePosition(record.sampleRate * Double(record.chunkSeconds)) { try finalize(); emit(record.id) }
  }

  private func finalize() throws {
    file = nil
    guard let partial = partialURL, let id = activeId else { return }
    let chunk = partial.deletingPathExtension().deletingPathExtension().lastPathComponent
    let completed = directory(id).appendingPathComponent(chunk + ".caf")
    try FileManager.default.moveItem(at: partial, to: completed)
    storedBytes += (try? completed.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
    partialURL = nil
    records[id]?.chunks.append(chunk)
    try persist(id)
    if let upload {
      BridgeUploader.shared.enqueue(file: completed, recordingId: id, chunkId: chunk,
        index: (records[id]?.chunks.count ?? 1) - 1, endpoint: upload.endpoint, token: upload.token)
    }
  }

  private func stopEngine() {
    captureGeneration = nil
    engine?.stop()
    if engine != nil { engine?.inputNode.removeTap(onBus: 0) }
    engine = nil
    converter = nil
    try? AVAudioSession.sharedInstance().setActive(false, options: [.notifyOthersOnDeactivation])
  }

  private func interrupt(error: Bool = false) {
    guard let id = activeId, records[id]?.state == "recording" else { return }
    stopEngine()
    do { try finalize(); records[id]?.state = error ? "error" : "interrupted" }
    catch { records[id]?.state = "error" }
    try? persist(id)
    emit(id)
  }

  private func directory(_ id: String) -> URL { Self.root.appendingPathComponent(id, isDirectory: true) }

  private func persist(_ id: String) throws {
    guard let record = records[id] else { return }
    try JSONEncoder().encode(record).write(to: directory(id).appendingPathComponent("manifest.json"), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
  }

  private func snapshot(_ id: String) -> [String: Any] {
    guard let record = records[id] else { return [:] }
    return ["id": id, "state": record.state, "sampleRate": record.sampleRate, "channels": record.channels,
      "chunks": record.chunks.map { chunk -> [String: Any] in
        let url = directory(id).appendingPathComponent(chunk + ".caf")
        let bytes = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
        return ["id": chunk, "bytes": bytes, "uploaded": FileManager.default.fileExists(atPath: url.appendingPathExtension("uploaded").path)]
      }]
  }

  private func emit(_ id: String) {
    guard let owner = records[id]?.owner else { return }
    onStatus?(owner, snapshot(id))
  }

  private func diskBytes(in root: URL = BridgeRecorder.root) -> Int {
    let files = FileManager.default.enumerator(at: root, includingPropertiesForKeys: [.fileSizeKey])
    var total = 0
    while let url = files?.nextObject() as? URL {
      if url.pathExtension == "caf" { total += (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0 }
    }
    return total
  }

  private func recover() {
    for directory in (try? FileManager.default.contentsOfDirectory(at: Self.root, includingPropertiesForKeys: nil)) ?? [] {
      guard let data = try? Data(contentsOf: directory.appendingPathComponent("manifest.json")),
        var record = try? JSONDecoder().decode(BridgeRecording.self, from: data) else { continue }
      let files = (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? []
      for partial in files where partial.lastPathComponent.hasSuffix(".partial.caf") {
        if let audio = try? AVAudioFile(forReading: partial), audio.length > 0 {
          let chunk = partial.deletingPathExtension().deletingPathExtension().lastPathComponent
          try? FileManager.default.moveItem(at: partial, to: directory.appendingPathComponent(chunk + ".caf"))
        }
      }
      let completed = ((try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: [.creationDateKey])) ?? [])
        .filter { $0.pathExtension == "caf" && !$0.lastPathComponent.hasSuffix(".partial.caf") }
        .sorted { ((try? $0.resourceValues(forKeys: [.creationDateKey]).creationDate) ?? .distantPast) <
          ((try? $1.resourceValues(forKeys: [.creationDateKey]).creationDate) ?? .distantPast) }
        .map { $0.deletingPathExtension().lastPathComponent }
      record.chunks = record.chunks.filter { completed.contains($0) } + completed.filter { !record.chunks.contains($0) }
      if ["recording", "paused", "interrupted", "error"].contains(record.state) { record.state = "recovered" }
      records[record.id] = record
      try? persist(record.id)
    }
  }
}
