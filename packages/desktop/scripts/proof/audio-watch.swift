// Read-only CoreAudio state for scripts/proof-microphone.mjs (opens no device):
//
//   audio-watch <pid> <seconds>
//
// Prints a JSON line at the start and at each change: whether the process
// `pid` runs audio input (kAudioProcessPropertyIsRunningInput, macOS 14+;
// null while the process has no CoreAudio process object), whether the
// default input device runs for any process
// (kAudioDevicePropertyDeviceIsRunningSomewhere), and whether the process is
// alive. Stops `seconds` after the start or 1 s after the process ended.
import CoreAudio
import Foundation

func emit(_ fields: [String: Any]) {
    var record = fields
    record["t"] = Date().timeIntervalSince1970
    if let data = try? JSONSerialization.data(withJSONObject: record), let line = String(data: data, encoding: .utf8) {
        print(line)
        fflush(stdout)
    }
}

func address(_ selector: AudioObjectPropertySelector) -> AudioObjectPropertyAddress {
    AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
}

func uint32(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector) -> UInt32? {
    var where_ = address(selector)
    var value: UInt32 = 0
    var size = UInt32(MemoryLayout<UInt32>.size)
    return AudioObjectGetPropertyData(object, &where_, 0, nil, &size, &value) == noErr ? value : nil
}

func processObject(_ pid: pid_t) -> AudioObjectID? {
    var where_ = address(kAudioHardwarePropertyTranslatePIDToProcessObject)
    var qualifier = pid
    var object = AudioObjectID(kAudioObjectUnknown)
    var size = UInt32(MemoryLayout<AudioObjectID>.size)
    let status = AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &where_,
                                            UInt32(MemoryLayout<pid_t>.size), &qualifier, &size, &object)
    return status == noErr && object != kAudioObjectUnknown ? object : nil
}

func defaultInputDevice() -> AudioObjectID? {
    guard let device = uint32(AudioObjectID(kAudioObjectSystemObject), kAudioHardwarePropertyDefaultInputDevice),
          device != kAudioObjectUnknown else { return nil }
    return AudioObjectID(device)
}

let arguments = CommandLine.arguments
guard arguments.count >= 3, let pid = Int32(arguments[1]), let seconds = Double(arguments[2]) else {
    FileHandle.standardError.write("usage: audio-watch <pid> <seconds>\n".data(using: .utf8)!)
    exit(2)
}
let started = Date()
var last = ""
var endedAt: Date? = nil
while Date().timeIntervalSince(started) < seconds {
    let alive = kill(pid, 0) == 0
    let input: Any = processObject(pid).flatMap { uint32($0, kAudioProcessPropertyIsRunningInput) }.map { $0 != 0 } ?? NSNull()
    let device = defaultInputDevice()
    let running: Any = device.flatMap { uint32($0, kAudioDevicePropertyDeviceIsRunningSomewhere) }.map { $0 != 0 } ?? NSNull()
    let key = "\(alive) \(input) \(running)"
    if key != last {
        emit(["event": "state", "alive": alive, "input": input, "device_running": running])
        last = key
    }
    if !alive {
        if endedAt == nil { endedAt = Date() }
        if Date().timeIntervalSince(endedAt!) > 1.0 { break }
    }
    usleep(20_000)
}
emit(["event": "end"])
