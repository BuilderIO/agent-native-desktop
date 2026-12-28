import AppKit
import CoreAudio
import CoreMIDI

struct AudioFailure: LocalizedError {
  let message: String
  var errorDescription: String? { message }
}

func address(
  _ selector: AudioObjectPropertySelector,
  _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal
) -> AudioObjectPropertyAddress {
  AudioObjectPropertyAddress(
    mSelector: selector, mScope: scope, mElement: kAudioObjectPropertyElementMain)
}
func checked(_ result: OSStatus, _ operation: String) throws {
  if result != noErr { throw AudioFailure(message: "\(operation) failed (Core Audio \(result)).") }
}
func number(_ id: AudioObjectID, _ selector: AudioObjectPropertySelector) throws -> UInt32 {
  var property = address(selector)
  var value: UInt32 = 0
  var size = UInt32(MemoryLayout<UInt32>.size)
  try checked(
    AudioObjectGetPropertyData(id, &property, 0, nil, &size, &value), "Read audio property")
  return value
}
func name(_ id: AudioObjectID) throws -> String {
  var property = address(kAudioObjectPropertyName)
  var value: Unmanaged<CFString>?
  var size = UInt32(MemoryLayout<CFString>.size)
  try checked(AudioObjectGetPropertyData(id, &property, 0, nil, &size, &value), "Read device name")
  guard let value else { throw AudioFailure(message: "Missing device name") }
  return value.takeRetainedValue() as String
}
func inputs() throws -> [AudioObjectID] {
  var property = address(kAudioHardwarePropertyDevices)
  var size: UInt32 = 0
  try checked(
    AudioObjectGetPropertyDataSize(
      AudioObjectID(kAudioObjectSystemObject), &property, 0, nil, &size), "List devices")
  if size == 0 { return [] }
  var devices = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
  try checked(
    devices.withUnsafeMutableBytes { bytes in
      guard let pointer = bytes.baseAddress else { return kAudioHardwareBadObjectError }
      return AudioObjectGetPropertyData(
        AudioObjectID(kAudioObjectSystemObject), &property, 0, nil, &size, pointer)
    }, "Read devices")
  return try devices.filter { id in
    var streams = address(kAudioDevicePropertyStreams, kAudioDevicePropertyScopeInput)
    var bytes: UInt32 = 0
    try checked(AudioObjectGetPropertyDataSize(id, &streams, 0, nil, &bytes), "Read input streams")
    return bytes > 0
  }
}
func builtInInput() throws -> AudioObjectID {
  for id in try inputs() {
    if try number(id, kAudioDevicePropertyTransportType) == kAudioDeviceTransportTypeBuiltIn {
      return id
    }
  }
  throw AudioFailure(message: "Built-in microphone unavailable. Waiting for it to reconnect.")
}
func selectInput(_ id: AudioObjectID) throws {
  guard try inputs().contains(id) else {
    throw AudioFailure(message: "Input device is unavailable.")
  }
  var property = address(kAudioHardwarePropertyDefaultInputDevice)
  var value = id
  try checked(
    AudioObjectSetPropertyData(
      AudioObjectID(kAudioObjectSystemObject), &property, 0, nil,
      UInt32(MemoryLayout<AudioObjectID>.size), &value), "Select microphone")
  guard
    try number(AudioObjectID(kAudioObjectSystemObject), kAudioHardwarePropertyDefaultInputDevice)
      == id
  else {
    throw AudioFailure(message: "macOS did not keep the requested microphone selected.")
  }
}
func audioSnapshot() throws -> [String: Any] {
  let current = try number(
    AudioObjectID(kAudioObjectSystemObject), kAudioHardwarePropertyDefaultInputDevice)
  let devices = try inputs().map { id -> [String: Any] in
    [
      "id": id, "name": try name(id),
      "builtIn": try number(id, kAudioDevicePropertyTransportType)
        == kAudioDeviceTransportTypeBuiltIn,
    ]
  }
  return [
    "inputId": current, "input": current == kAudioObjectUnknown ? "No input" : try name(current),
    "devices": devices,
  ]
}

// Deliver only MIDI 1 channel voice messages. No output port or system messages.
// Bound work on the CoreMIDI callback thread. On overrun, disconnect so the
// guest releases held keys and the sustain pedal instead of losing note-offs.
private let keyboardSlots = DispatchSemaphore(value: 1024)
@available(macOS 12, *)
func receiveKeyboard(_ events: UnsafePointer<MIDIEventList>) {
  MIDIEventListForEachEvent(events, { _, _, message in
    guard message.type.rawValue == 2 else { return }
    let voice = message.channelVoice1
    let kind = UInt8(voice.status.rawValue)
    let status = (kind << 4) | voice.channel
    let bytes: [UInt8]
    switch kind {
    case 0x8, 0x9: bytes = [status, voice.note.number, voice.note.velocity]
    case 0xA: bytes = [status, voice.polyPressure.noteNumber, voice.polyPressure.pressure]
    case 0xB: bytes = [status, voice.controlChange.index, voice.controlChange.data]
    case 0xC: bytes = [status, voice.program]
    case 0xD: bytes = [status, voice.channelPressure]
    case 0xE: bytes = [status, UInt8(voice.pitchBend & 127), UInt8(voice.pitchBend >> 7)]
    default: return
    }
    guard keyboardSlots.wait(timeout: .now()) == .success else { _exit(1) }
    DispatchQueue.main.async {
      defer { keyboardSlots.signal() }
      print(bytes.map(String.init).joined(separator: " "))
      fflush(stdout)
    }
  }, nil)
}

if CommandLine.arguments.contains("--midi-input") {
  guard #available(macOS 12, *) else { exit(1) }
  var client = MIDIClientRef()
  var port = MIDIPortRef()
  var sources = Set<MIDIEndpointRef>()
  func connectInputs() {
    let live = Set((0..<MIDIGetNumberOfSources()).map { MIDIGetSource($0) })
    sources.formIntersection(live)
    for input in live.subtracting(sources) where MIDIPortConnectSource(port, input, nil) == noErr {
      sources.insert(input)
    }
  }
  guard MIDIClientCreateWithBlock("openDAW" as CFString, &client, { _ in
    DispatchQueue.main.async { connectInputs() }
  }) == noErr,
    MIDIInputPortCreateWithProtocol(client, "Keyboard" as CFString, ._1_0, &port, { events, _ in
      receiveKeyboard(events)
    }) == noErr
  else { exit(1) }
  connectInputs()
  print("ready")
  fflush(stdout)
  DispatchQueue.global().async {
    _ = readLine()
    exit(0)
  }
  RunLoop.main.run()
  exit(0)
}

if CommandLine.arguments.contains("--inspect") {
  do {
    print(
      String(
        decoding: try JSONSerialization.data(
          withJSONObject: audioSnapshot(), options: [.sortedKeys]), as: UTF8.self))
  } catch {
    fputs("\(error.localizedDescription)\n", stderr)
    exit(1)
  }
  exit(0)
}
if let index = CommandLine.arguments.firstIndex(of: "--select-input") {
  do {
    guard CommandLine.arguments.count > index + 1, let id = UInt32(CommandLine.arguments[index + 1])
    else { throw AudioFailure(message: "Expected input device id.") }
    try selectInput(id)
  } catch {
    fputs("\(error.localizedDescription)\n", stderr)
    exit(1)
  }
  exit(0)
}

final class InputPolicy {
  var enabled = false
  var issue: String?
  var previous: Data?
  var listeners: [(AudioObjectPropertyAddress, AudioObjectPropertyListenerBlock)] = []
  var wake: NSObjectProtocol?
  func start() throws {
    for selector in [kAudioHardwarePropertyDefaultInputDevice, kAudioHardwarePropertyDevices] {
      var property = address(selector)
      let block: AudioObjectPropertyListenerBlock = { [weak self] _, _ in self?.changed() }
      try checked(
        AudioObjectAddPropertyListenerBlock(
          AudioObjectID(kAudioObjectSystemObject), &property, .main, block), "Watch audio devices")
      listeners.append((property, block))
    }
    wake = NSWorkspace.shared.notificationCenter.addObserver(
      forName: NSWorkspace.didWakeNotification, object: nil, queue: .main
    ) { [weak self] _ in self?.changed() }
  }
  func changed() {
    enforce()
    // Bluetooth routing and wake can settle after the device notification.
    for delay in [0.25, 1.0, 2.0] {
      DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in self?.enforce() }
    }
  }
  func enforce() {
    issue = nil
    if enabled {
      do {
        let target = try builtInInput()
        if try number(
          AudioObjectID(kAudioObjectSystemObject), kAudioHardwarePropertyDefaultInputDevice)
          != target
        {
          try selectInput(target)
        }
      } catch { issue = error.localizedDescription }
    }
    do {
      let current = try JSONSerialization.data(withJSONObject: snapshot(), options: [.sortedKeys])
      if current != previous {
        previous = current
        emit(["event": "state", "value": try snapshot()])
      }
    } catch { emit(["event": "error", "error": error.localizedDescription]) }
  }
  func snapshot() throws -> [String: Any] {
    var value = try audioSnapshot()
    value["enabled"] = enabled
    let builtIn = try inputs().first {
      try number($0, kAudioDevicePropertyTransportType) == kAudioDeviceTransportTypeBuiltIn
    }
    value["locked"] =
      enabled && builtIn != nil && (value["inputId"] as? UInt32) == builtIn && issue == nil
    value["error"] = issue ?? NSNull()
    return value
  }
  func close() {
    for (var property, block) in listeners {
      AudioObjectRemovePropertyListenerBlock(
        AudioObjectID(kAudioObjectSystemObject), &property, .main, block)
    }
    if let wake { NSWorkspace.shared.notificationCenter.removeObserver(wake) }
  }
}
func emit(_ value: [String: Any]) {
  do {
    var data = try JSONSerialization.data(withJSONObject: value)
    data.append(10)
    try FileHandle.standardOutput.write(contentsOf: data)
  } catch {
    fputs("Native audio protocol failed: \(error.localizedDescription)\n", stderr)
    exit(1)
  }
}
struct Request: Decodable {
  let id: String
  let action: String
  let enabled: Bool?
}
let policy = InputPolicy()
do { try policy.start() } catch {
  fputs("\(error.localizedDescription)\n", stderr)
  exit(1)
}
DispatchQueue.global().async {
  while let line = readLine() {
    guard line.utf8.count <= 4096 else { exit(1) }
    DispatchQueue.main.async {
      var id: String?
      do {
        let request = try JSONDecoder().decode(Request.self, from: Data(line.utf8))
        id = request.id
        switch request.action {
        case "status": break
        case "set-enabled":
          guard let enabled = request.enabled else {
            throw AudioFailure(message: "Missing enabled boolean")
          }
          policy.enabled = enabled
          policy.enforce()
        default: throw AudioFailure(message: "Unknown audio action")
        }
        emit(["id": request.id, "ok": true, "value": try policy.snapshot()])
      } catch { emit(["id": id ?? "", "ok": false, "error": error.localizedDescription]) }
    }
  }
  DispatchQueue.main.async {
    policy.close()
    exit(0)
  }
}
RunLoop.main.run()
