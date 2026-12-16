// Real-window proof of the desktop companion demo on macOS.
//
// It starts the demo (editor binary + project, or an exported .app), drives it
// through its command file, and checks the windows from outside: window layer
// and size, transparency (Godot's own viewport capture, never screencapture),
// clicks outside/inside the passthrough outline, drag distance, keyboard input
// with focus hand-back (IME included), tray menu items through Accessibility,
// accessory mode, real hide, activation after a loopback redirect, the global
// hotkey, the cost of the skeleton outline, and a clean quit.
//
// VGD_PROOF_FULLSCREEN_SPACE=1 runs a read-only check instead (no synthetic
// input): with another app in full screen, is the companion shown on that
// Space at start, with the regular policy, after hide/show and with the
// accessory policy?
//
// It moves the mouse and types: it refuses to run while the screen is locked,
// types only while the demo is the frontmost app, and restores the cursor, the
// frontmost app and the input source at the end. Before every synthetic event
// it reads the lock flag and the window list again and stops (exit 4, nothing
// more sent) when the companion is not on screen or another app's window, such
// as a system overlay, is in front of it or under the event's point.
//
// Usage: harness <outdir> <executable> [godot args...]
import AppKit
import ApplicationServices
import Carbon
import CoreGraphics
import Foundation

let argv = CommandLine.arguments
guard argv.count >= 3 else {
  FileHandle.standardError.write("usage: harness <outdir> <executable> [args...]\n".data(using: .utf8)!)
  exit(2)
}
let outDir = argv[1]
let executable = argv[2]
let extraArgs = Array(argv.dropFirst(3))
let env = ProcessInfo.processInfo.environment
let skip = Set((env["VGD_PROOF_SKIP"] ?? "").split(separator: ",").map(String.init))
let statusPath = outDir + "/status.json"
let commandPath = outDir + "/commands.json"
try? FileManager.default.createDirectory(atPath: outDir, withIntermediateDirectories: true)
try? FileManager.default.removeItem(atPath: statusPath)
try? FileManager.default.removeItem(atPath: commandPath)

let session = CGSessionCopyCurrentDictionary() as? [String: Any] ?? [:]
if session["CGSSessionScreenIsLocked"] as? Bool == true {
  print("{\"error\": \"screen is locked\"}")
  exit(3)
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
// The harness shows no window: without this, App Nap throttles it and the demo it launched.
let harnessActivity = ProcessInfo.processInfo.beginActivity(options: [.userInitiated, .latencyCritical], reason: "Real-window proof")

var results: [[String: Any]] = []
func record(_ name: String, _ ok: Bool, _ detail: Any) {
  results.append(["check": name, "ok": ok, "detail": detail])
  print("\(ok ? "PASS" : "FAIL") \(name): \(detail)")
}

func pump(_ seconds: Double) {
  let end = Date().addingTimeInterval(seconds)
  while Date() < end {
    if let event = app.nextEvent(matching: .any, until: Date().addingTimeInterval(0.01), inMode: .default, dequeue: true) {
      app.sendEvent(event)
    }
  }
}

func status() -> [String: Any] {
  guard let data = FileManager.default.contents(atPath: statusPath),
        let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return [:] }
  return json
}

func value(_ path: String, _ from: [String: Any]? = nil) -> Any? {
  var current: Any? = from ?? status()
  for part in path.split(separator: ".") {
    current = (current as? [String: Any])?[String(part)]
  }
  return current
}

func waitFor(_ seconds: Double, _ predicate: () -> Bool) -> Bool {
  let end = Date().addingTimeInterval(seconds)
  while Date() < end {
    if predicate() { return true }
    pump(0.05)
  }
  return predicate()
}

var commandSeq = 0
func command(_ cmd: String, _ args: [Any] = []) {
  commandSeq += 1
  let payload: [String: Any] = ["seq": commandSeq, "cmd": cmd, "args": args]
  let data = try! JSONSerialization.data(withJSONObject: payload)
  FileManager.default.createFile(atPath: commandPath + ".tmp", contents: data)
  _ = try? FileManager.default.replaceItemAt(URL(fileURLWithPath: commandPath), withItemAt: URL(fileURLWithPath: commandPath + ".tmp"))
  if !FileManager.default.fileExists(atPath: commandPath) {
    try? FileManager.default.moveItem(atPath: commandPath + ".tmp", toPath: commandPath)
  }
  pump(0.4)
}

func frontPid() -> pid_t { NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0 }
func frontName() -> String { NSWorkspace.shared.frontmostApplication?.localizedName ?? "?" }

// ---- Remember the user's state ----
let savedCursor = CGEvent(source: nil)?.location ?? .zero
let savedFront = NSWorkspace.shared.frontmostApplication
let savedInputSource = TISCopyCurrentKeyboardInputSource().takeRetainedValue()
var finished = false
// The user's full-screen Space at the start: the run ends there again. An app
// that activates moves the user to the Space of its ordinary windows, and
// activating the user's app again does not move back when it is already in
// front; opening it through Launch Services does, as a click on its Dock icon.
var startedOnFullScreenSpace = false
var startFullScreenApp = ""
var spaceReturn: [String: Any]? = nil
func returnToStartSpace() {
  guard startedOnFullScreenSpace, let app = savedFront, let url = app.bundleURL else { return }
  if fullScreenSpaceState()["visible"] as? Bool == true {
    spaceReturn = ["needed": false]
    return
  }
  let configuration = NSWorkspace.OpenConfiguration()
  configuration.activates = true
  configuration.createsNewApplicationInstance = false
  configuration.addsToRecentItems = false
  NSWorkspace.shared.openApplication(at: url, configuration: configuration) { _, _ in }
  let back = waitFor(4) { fullScreenSpaceState()["visible"] as? Bool == true }
  spaceReturn = ["needed": true, "returned": back, "front": frontName(), "fullscreen_space": fullScreenSpaceState()]
}
func restoreUser() {
  releaseModifiers()
  CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: savedCursor, mouseButton: .left)?.post(tap: .cghidEventTap)
  TISSelectInputSource(savedInputSource)
  savedFront?.activate(options: [])
  returnToStartSpace()
}

// ---- Full-screen Space (read-only mode, VGD_PROOF_FULLSCREEN_SPACE=1) ----
// No public API names the Space of a window (Space ids need private CGS
// calls). The check uses public facts instead: from the window list, another
// app's layer-0 window covers the main screen and the Dock's layer-20 window
// (present on desktop Spaces) is not on screen; from the demo, the pet's
// NSWindow.isOnActiveSpace and the window list's kCGWindowIsOnscreen.
func fullScreenSpaceState() -> [String: Any] {
  let screen = CGDisplayBounds(CGMainDisplayID())
  let me = ProcessInfo.processInfo.processIdentifier
  let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
  let dockWindow = list.contains { w in
    (w[kCGWindowOwnerName as String] as? String) == "Dock" && (w[kCGWindowLayer as String] as? Int) == 20
  }
  // A full-screen app may draw its Space with several full-width windows
  // (Chrome: tab strip, toolbar and content windows stacked from y=33): it
  // covers the screen when the union of their heights does.
  var spans: [pid_t: [(CGFloat, CGFloat)]] = [:]
  var owners: [pid_t: String] = [:]
  for w in list {
    let b = bounds(w)
    guard (w[kCGWindowLayer as String] as? Int) == 0, let pid = w[kCGWindowOwnerPID as String] as? pid_t, pid != me,
      b.width >= screen.width - 1 else { continue }
    spans[pid, default: []].append((b.minY, b.maxY))
    owners[pid] = w[kCGWindowOwnerName as String] as? String ?? "?"
  }
  func coveredHeight(_ ranges: [(CGFloat, CGFloat)]) -> CGFloat {
    var total: CGFloat = 0
    var end: CGFloat = -.greatestFiniteMagnitude
    for (lo, hi) in ranges.sorted(by: { $0.0 < $1.0 }) where hi > end {
      total += hi - max(lo, end)
      end = hi
    }
    return total
  }
  let covering = spans.first { coveredHeight($0.value) >= screen.height - 60 }
  return [
    "visible": covering != nil && !dockWindow,
    "app": covering.map { owners[$0.key] ?? "?" } ?? NSNull(),
    "covering_windows": covering?.value.count ?? 0,
    "dock_window_on_screen": dockWindow,
    "screen": [screen.width, screen.height],
  ]
}
let fullScreenOnly = env["VGD_PROOF_FULLSCREEN_SPACE"] == "1"
startedOnFullScreenSpace = fullScreenSpaceState()["visible"] as? Bool == true
startFullScreenApp = fullScreenSpaceState()["app"] as? String ?? ""
if fullScreenOnly {
  let state = fullScreenSpaceState()
  if state["visible"] as? Bool != true {
    // Nothing launched, nothing sent: the operator puts an app in full screen first.
    print("{\"error\": \"no full-screen Space is visible\", \"state\": \"\(state)\"}")
    exit(5)
  }
  record("fullscreen.precondition (info)", true, state)
}

// ---- Launch ----
// VGD_PROOF_LAUNCH_SERVICES=activate|background starts the app bundle through
// Launch Services, as the Dock or Finder (activate) or a login item or
// `open -g` (background) do. Otherwise the harness runs the executable itself;
// Godot treats that as a start from a terminal.
let launchServices = env["VGD_PROOF_LAUNCH_SERVICES"] ?? ""
let godotArgs = extraArgs + ["--audio-driver", "Dummy", "--", "--status=" + statusPath, "--commands=" + commandPath]
let errorLog = outDir + "/godot-stderr.log"
FileManager.default.createFile(atPath: errorLog, contents: nil)
// Front app and Space just before the launch, then every change until ready.
let launchedAt = Date()
func spaceFacts() -> [String: Any] {
  return ["t": Date().timeIntervalSince(launchedAt), "front": frontName(), "fullscreen_space": fullScreenSpaceState()]
}
if fullScreenOnly { record("space.before_launch (info)", true, spaceFacts()) }
let process = Process()
var launchedApp: NSRunningApplication? = nil
if launchServices.isEmpty {
  process.executableURL = URL(fileURLWithPath: executable)
  process.arguments = godotArgs
  process.standardOutput = FileHandle(forWritingAtPath: "/dev/null")
  process.standardError = FileHandle(forWritingAtPath: errorLog)
  try process.run()
} else {
  let bundle = URL(fileURLWithPath: executable).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
  let configuration = NSWorkspace.OpenConfiguration()
  configuration.arguments = ["--log-file", errorLog] + godotArgs
  configuration.activates = launchServices != "background"
  configuration.createsNewApplicationInstance = true
  configuration.addsToRecentItems = false
  let opened = DispatchSemaphore(value: 0)
  var openError: Error? = nil
  NSWorkspace.shared.openApplication(at: bundle, configuration: configuration) { app, error in
    launchedApp = app
    openError = error
    opened.signal()
  }
  if opened.wait(timeout: .now() + 30) == .timedOut || launchedApp == nil {
    print("{\"error\": \"Launch Services did not start \(bundle.path): \(String(describing: openError))\"}")
    exit(1)
  }
}
let pid = launchedApp?.processIdentifier ?? process.processIdentifier
func demoRunning() -> Bool {
  if let app = launchedApp { return !app.isTerminated }
  return process.isRunning
}
func stopDemo() {
  guard demoRunning() else { return }
  if let app = launchedApp {
    app.terminate()
    if !waitFor(3, { app.isTerminated }) { app.forceTerminate() }
  } else {
    process.terminate()
  }
}
defer { stopDemo() }
if fullScreenOnly { record("space.after_launch (info)", true, spaceFacts()) }

var launchTimeline: [[String: Any]] = []
var lastLaunchKey = ""
let ready = waitFor(30) {
  if fullScreenOnly {
    let facts = spaceFacts()
    let space = facts["fullscreen_space"] as? [String: Any] ?? [:]
    let key = "\(facts["front"] ?? "")|\(space["visible"] ?? "")|\(space["dock_window_on_screen"] ?? "")"
    if key != lastLaunchKey {
      launchTimeline.append(facts)
      lastLaunchKey = key
    }
  }
  return ((value("pet.polygon") as? [Any])?.count ?? 0) >= 3
}
record("launch.ready", ready, ["seconds": Date().timeIntervalSince(launchedAt), "launch_services": launchServices.isEmpty ? "no (executable run directly)" : launchServices])
if !ready {
  restoreUser()
  stopDemo()
  exit(1)
}
func runningPolicy() -> String {
  switch NSRunningApplication(processIdentifier: pid)?.activationPolicy {
  case .regular: return "regular"
  case .accessory: return "accessory"
  case .prohibited: return "prohibited"
  default: return "?"
  }
}
pump(1.0)
// With vue_godot_desktop/macos/launch_in_background=true the app must not take the focus.
let expectBackground = env["VGD_PROOF_BACKGROUND"] == "1"
record(expectBackground ? "launch.focus_kept" : "launch.focus (info)", expectBackground ? frontPid() != pid : true,
       ["front": frontName(), "launch": value("native.launch") ?? NSNull(), "policy": value("native.policy") ?? NSNull()])
if frontPid() == pid { savedFront?.activate(options: []); pump(0.5) }

// Read-only: no synthetic event in this mode. The demo changes its policy and
// shows or hides the pet through its command file; the harness reads the
// window list and the demo's status.
if fullScreenOnly {
  record("space.launch_timeline (info)", true, launchTimeline)
  // The launch must leave the user on the full-screen Space they were on.
  let afterLaunch = spaceFacts()
  record("fullscreen.launch_kept_space", (afterLaunch["fullscreen_space"] as? [String: Any])?["visible"] as? Bool == true,
         ["now": afterLaunch, "launch": value("native.launch") ?? NSNull()])
  func petState() -> [String: Any] {
    return [
      "pet_window_number": value("pet.windowNumber") ?? NSNull(),
      "pet_cg_on_screen": petWindowInfo()?[kCGWindowIsOnscreen as String] as? Bool ?? false,
      "pet_on_active_space": value("native.petOnActiveSpace") ?? NSNull(),
      "pet_not_occluded": value("native.petOnScreen") ?? NSNull(),
      "pet_nonactivating": value("native.petNonactivating") ?? NSNull(),
      "pet_placement": value("native.petPlacement") ?? NSNull(),
      "policy": runningPolicy(),
      "front": frontName(),
      "fullscreen_space": fullScreenSpaceState(),
    ]
  }
  func petShown() -> Bool {
    (petWindowInfo()?[kCGWindowIsOnscreen as String] as? Bool) == true && value("native.petOnActiveSpace") as? Bool == true
  }
  // The pet's Space over time after a step: every change of the native window,
  // its place (window list and NSWindow.isOnActiveSpace), the add-on's
  // placement (retries, accessory switch, new native window), the app's
  // policy as other apps see it, the front app and the full-screen Space.
  // Samples until the pet has been shown for `settle` seconds, at most `limit`.
  func spaceTimeline(_ name: String, settle: Double, limit: Double = 7) {
    let start = Date()
    var samples: [[String: Any]] = []
    var last = ""
    var shownSince: Date? = nil
    while Date().timeIntervalSince(start) < limit {
      let shown = petShown()
      shownSince = shown ? (shownSince ?? Date()) : nil
      let fullScreen = fullScreenSpaceState()
      let placement = value("native.petPlacement") as? [String: Any] ?? [:]
      let sample: [String: Any] = [
        "pet_window_number": value("pet.windowNumber") ?? NSNull(),
        "pet_cg_on_screen": petWindowInfo()?[kCGWindowIsOnscreen as String] as? Bool ?? false,
        "pet_on_active_space": value("native.petOnActiveSpace") ?? NSNull(),
        "placement": placement["status"] ?? NSNull(),
        "attempts": placement["attempts"] ?? NSNull(),
        "accessory_switch": placement["accessorySwitch"] ?? NSNull(),
        "switch_active": placement["switchActive"] ?? NSNull(),
        "policy": runningPolicy(),
        "front": frontName(),
        "fullscreen_space": fullScreen["visible"] ?? false,
      ]
      // Fixed field order: a Dictionary's description has none.
      let key = sample.keys.sorted().map { "\($0)=\(sample[$0]!)" }.joined(separator: ";")
      if key != last {
        var entry = sample
        entry["t"] = (Date().timeIntervalSince(start) * 1000).rounded() / 1000
        samples.append(entry)
        last = key
      }
      if let since = shownSince, Date().timeIntervalSince(since) >= settle { break }
      pump(0.1)
    }
    record("fullscreen.space_timeline.\(name) (info)", true, samples)
  }
  func expectOnFullScreenSpace(_ name: String, settle: Double = 0.5) {
    spaceTimeline(name, settle: settle)
    let shown = petShown()
    let state = petState()
    let stillFullScreen = (state["fullscreen_space"] as? [String: Any])?["visible"] as? Bool == true
    record("fullscreen.\(name)", shown && stillFullScreen, state)
  }
  // Transparency without a screen capture: the native window's flags (no
  // shadow, background alpha 0, not opaque), Godot's borderless flag and the
  // viewport's transparent_bg, and Godot's own viewport image (the background
  // strip around the character). Same limits after every show and policy change.
  func expectTransparent(_ name: String) {
    let path = outDir + "/capture-\(name).png"
    command("capture", [path])
    _ = waitFor(5) { value("capture.path") as? String == path }
    pump(0.3) // one more status after the capture
    let appearance = value("native.petAppearance") as? [String: Any]
    let borderMaxAlpha = value("capture.borderMaxAlpha") as? Double ?? 1
    let ok = appearance?["opaque"] as? Bool == false && (appearance?["backgroundAlpha"] as? Double ?? 1) < 0.01
      && appearance?["hasShadow"] as? Bool == false && value("pet.borderless") as? Bool == true
      && value("pet.transparentBg") as? Bool == true && borderMaxAlpha < 0.01
    record("fullscreen.transparency.\(name)", ok, [
      "window": appearance ?? NSNull(),
      "borderless": value("pet.borderless") ?? NSNull(),
      "viewport_transparent_bg": value("pet.transparentBg") ?? NSNull(),
      "window_transparent_flag": value("pet.transparentFlag") ?? NSNull(),
      "viewport_image": value("capture") ?? NSNull(),
    ])
  }
  expectOnFullScreenSpace("start_in_background")
  expectTransparent("start")
  command("accessory", ["off"])
  _ = waitFor(3) { runningPolicy() == "regular" }
  // Regular policy with a Dock icon: the client's state while its main window is open.
  expectOnFullScreenSpace("regular_policy")
  expectTransparent("regular")
  command("hide-pet")
  _ = waitFor(3) { value("petVisible") as? Bool == false }
  command("show-pet")
  _ = waitFor(3) { value("petVisible") as? Bool == true }
  expectOnFullScreenSpace("shown_again_regular")
  expectTransparent("shown_again_regular")
  command("accessory", ["on"])
  _ = waitFor(3) { runningPolicy() == "accessory" }
  // Over time after the change back to accessory: the pet must get to the
  // full-screen Space and stay there.
  expectOnFullScreenSpace("accessory_policy", settle: 3)
  expectTransparent("accessory")
  if env["VGD_PROOF_FULLSCREEN_ACTIVATE"] == "1" {
    // Opt-in: the app activates itself (macOS shows the Space of its main
    // window), then the harness gives the activation back to the app that was
    // in front, which returns to its full-screen Space. App activation only.
    command("accessory", ["off"])
    _ = waitFor(3) { runningPolicy() == "regular" }
    command("activate")
    _ = waitFor(3) { frontPid() == pid }
    savedFront?.activate(options: [])
    _ = waitFor(3) { frontPid() != pid }
    pump(1.0)
    expectOnFullScreenSpace("after_activation_handed_back")
    expectTransparent("after_activation_handed_back")
  }
  // Opt-in: the operator may switch Spaces by hand meanwhile; the harness only samples.
  let observeSeconds = Double(env["VGD_PROOF_OBSERVE_SECONDS"] ?? "0") ?? 0
  if observeSeconds > 0 {
    var samples: [[String: Any]] = []
    var last = ""
    let end = Date().addingTimeInterval(observeSeconds)
    while Date() < end {
      let fullScreen = fullScreenSpaceState()
      let onScreen = petWindowInfo()?[kCGWindowIsOnscreen as String] as? Bool ?? false
      let key = "\(fullScreen["visible"] ?? false)|\(fullScreen["app"] ?? "")|\(onScreen)"
      if key != last {
        samples.append(["t": Date().timeIntervalSince(launchedAt), "fullscreen_space": fullScreen, "pet_cg_on_screen": onScreen])
        last = key
      }
      pump(0.5)
    }
    let missed = samples.filter { ($0["pet_cg_on_screen"] as? Bool) != true }
    record("fullscreen.space_switches_observed", missed.isEmpty, ["changes": samples])
  }
  let data = try JSONSerialization.data(withJSONObject: ["results": results, "frontBefore": savedFront?.localizedName ?? "?", "mode": "fullscreen-space", "launch_services": launchServices.isEmpty ? "no" : launchServices], options: [.prettyPrinted, .sortedKeys])
  FileManager.default.createFile(atPath: outDir + "/proof.json", contents: data)
  let failed = results.filter { ($0["ok"] as? Bool) != true }.count
  print("SUMMARY \(results.count - failed)/\(results.count) passed (full-screen Space, read-only)")
  stopDemo()
  pump(0.5)
  ProcessInfo.processInfo.endActivity(harnessActivity)
  exit(failed == 0 ? 0 : 1)
}

// ---- Window geometry ----
func windows() -> [[String: Any]] {
  let list = CGWindowListCopyWindowInfo([.optionAll], kCGNullWindowID) as? [[String: Any]] ?? []
  return list.filter { ($0[kCGWindowOwnerPID as String] as? pid_t) == pid }
}
func bounds(_ window: [String: Any]) -> CGRect {
  let b = window[kCGWindowBounds as String] as? [String: Double] ?? [:]
  return CGRect(x: b["X"] ?? 0, y: b["Y"] ?? 0, width: b["Width"] ?? 0, height: b["Height"] ?? 0)
}
let screenTopY = NSScreen.screens[0].frame.height
func petRect() -> CGRect? {
  // Pet frame from the demo (points, relative to the usable area) → global CG coordinates.
  guard let px = value("pet.positionPx") as? [Double], let size = value("pet.sizePx") as? [Double],
        let scale = value("pet.contentScale") as? Double, scale > 0 else { return nil }
  return CGRect(x: px[0] / scale, y: px[1] / scale, width: size[0] / scale, height: size[1] / scale)
}
func petWindowInfo() -> [String: Any]? {
  // By the window list's kCGWindowNumber (NSWindow.windowNumber, from the
  // demo). Godot makes a new native window at every show, so the number
  // changes; an old window of the same size is never taken for the pet.
  guard let number = value("pet.windowNumber") as? Int, number > 0 else { return nil }
  return windows().first { ($0[kCGWindowNumber as String] as? Int) == number }
}
// ---- Input guard ----
// Mission Control's full-screen Dock layer, Notification Center or a Control
// Center panel in front of the companion would take the event. The guard reads
// the state before each event; when something blocks, the proof records what
// it saw (the window list, never a screenshot), releases a button it holds,
// restores the input source and the frontmost app, and stops.
var catcher: NSWindow? = nil
let harnessPid = ProcessInfo.processInfo.processIdentifier
var mouseButtonDown = false
var lastMousePoint = CGPoint.zero
// Modifier keys this harness holds down, in press order (released on a stop,
// like the button).
var heldModifiers: [CGKeyCode] = []
let modifierFlags: [CGKeyCode: CGEventFlags] = [55: .maskCommand, 56: .maskShift, 58: .maskAlternate, 59: .maskControl]
func onScreenWindows() -> [[String: Any]] {
  // Front to back.
  CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
}
func describe(_ w: [String: Any]) -> [String: Any] {
  let b = bounds(w)
  return [
    "owner": w[kCGWindowOwnerName as String] ?? "?",
    "pid": w[kCGWindowOwnerPID as String] ?? -1,
    "name": w[kCGWindowName as String] ?? "",
    "layer": w[kCGWindowLayer as String] ?? -1,
    "bounds": [b.minX, b.minY, b.width, b.height],
  ]
}
func visible(_ w: [String: Any]) -> Bool { (w[kCGWindowAlpha as String] as? Double ?? 1) > 0 }
func inputBlocker(_ point: CGPoint?, requireCompanion: Bool) -> String? {
  let session = CGSessionCopyCurrentDictionary() as? [String: Any] ?? [:]
  if session["CGSSessionScreenIsLocked"] as? Bool == true { return "the screen is locked" }
  if session[kCGSessionOnConsoleKey as String] as? Bool == false { return "the session is not on the console" }
  if startedOnFullScreenSpace {
    // The user's full-screen window may be driven by someone else: if it left
    // full screen or the Space changed, send nothing more.
    let state = fullScreenSpaceState()
    if state["visible"] as? Bool != true || (state["app"] as? String ?? "") != startFullScreenApp {
      return "the full-screen Space of \(startFullScreenApp) is no longer the one on screen"
    }
  }
  if !requireCompanion { return nil }
  guard let pet = petWindowInfo(), pet[kCGWindowIsOnscreen as String] as? Bool == true else {
    return "the companion window is not on screen"
  }
  let petNumber = pet[kCGWindowNumber as String] as? Int
  let petBounds = bounds(pet)
  for w in onScreenWindows() {
    if (w[kCGWindowNumber as String] as? Int) == petNumber { break }
    let owner = w[kCGWindowOwnerPID as String] as? pid_t ?? 0
    if owner == pid || owner == harnessPid || !visible(w) { continue }
    if bounds(w).intersects(petBounds) {
      return "a window of \(w[kCGWindowOwnerName as String] ?? "?") (layer \(w[kCGWindowLayer as String] ?? -1)) is in front of the companion"
    }
  }
  if let point = point {
    let hit = onScreenWindows().first { w in
      (w[kCGWindowOwnerPID as String] as? pid_t) != harnessPid && visible(w) && bounds(w).contains(point)
    }
    if (hit?[kCGWindowOwnerPID as String] as? pid_t) != pid {
      return "the window under (\(Int(point.x)), \(Int(point.y))) belongs to \(hit?[kCGWindowOwnerName as String] ?? "no app"), not the demo"
    }
  }
  return nil
}
func guardInput(_ what: String, at point: CGPoint? = nil, requireCompanion: Bool = true) {
  guard let reason = inputBlocker(point, requireCompanion: requireCompanion) else { return }
  var released = false
  if mouseButtonDown {
    // Never leave the button held: release it where it was pressed last.
    CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: lastMousePoint, mouseButton: .left)?.post(tap: .cghidEventTap)
    mouseButtonDown = false
    released = true
  }
  let releasedModifiers = releaseModifiers()
  record("guard.input_blocked", false, [
    "before": what,
    "reason": reason,
    "released_button": released,
    "released_modifiers": releasedModifiers,
    "front": frontName(),
    "cursor_left_at": [lastMousePoint.x, lastMousePoint.y],
    "windows_front_to_back": onScreenWindows().prefix(20).map(describe),
  ])
  catcher?.orderOut(nil)
  // No cursor move here: that would be one more event over whatever blocks.
  TISSelectInputSource(savedInputSource)
  savedFront?.activate(options: [])
  returnToStartSpace()
  let data = try? JSONSerialization.data(withJSONObject: ["results": results, "frontBefore": savedFront?.localizedName ?? "?", "stopped": reason, "space_return": spaceReturn ?? NSNull()], options: [.prettyPrinted, .sortedKeys])
  FileManager.default.createFile(atPath: outDir + "/proof.json", contents: data)
  print("STOPPED before \(what): \(reason)")
  stopDemo()
  pump(0.5)
  ProcessInfo.processInfo.endActivity(harnessActivity)
  exit(4)
}

// ---- Accessory mode: needed to show over a full-screen app on the current Space ----
let regularOnScreen = { () -> Bool in
  guard let pet = petWindowInfo() else { return false }
  return pet[kCGWindowIsOnscreen as String] as? Bool == true
}
let onScreenRegular = regularOnScreen()
command("accessory", ["on"])
_ = waitFor(3) { runningPolicy() == "accessory" }
record("window.on_screen_accessory", waitFor(3) { regularOnScreen() }, ["regular_policy_on_screen": onScreenRegular, "policy": runningPolicy()])

if let pet = petWindowInfo() {
  let b = bounds(pet)
  record("window.layer_on_top", (pet[kCGWindowLayer as String] as? Int ?? 0) > 0, ["layer": pet[kCGWindowLayer as String] ?? -1])
  record("window.size_points", abs(b.width - 300) < 1 && abs(b.height - 420) < 1, ["width": b.width, "height": b.height])
  record("window.on_screen", pet[kCGWindowIsOnscreen as String] as? Bool == true, ["bounds": [b.minX, b.minY], "policy": runningPolicy()])
} else {
  record("window.found", false, ["windows": windows().map { bounds($0).debugDescription }])
}
let mainOnScreen = windows().contains { w in
  (w[kCGWindowLayer as String] as? Int ?? 1) == 0 && (w[kCGWindowIsOnscreen as String] as? Bool ?? false) && bounds(w).width > 400
}
record("window.main_on_screen", mainOnScreen && value("main.visible") as? Bool == true, ["main": value("main.frame") ?? NSNull()])
record("window.all_spaces", value("native.petAllSpaces") as? Bool == true, value("native.petAllSpaces") ?? NSNull())

if env["VGD_PROOF_POLICY_CYCLE"] == "1" {
  var states: [String] = []
  for policy in ["off", "on", "off", "on"] {
    command("accessory", [policy])
    pump(1.0)
    states.append("\(runningPolicy()):\(regularOnScreen())")
  }
  record("policy_cycle (info)", true, states)
}

// ---- Transparency (Godot's own viewport capture) ----
command("capture", [outDir + "/companion-capture.png"])
_ = waitFor(5) { value("capture") is [String: Any] }
let transparent = value("capture.transparent") as? Double ?? 0
let opaque = value("capture.opaque") as? Double ?? 0
record("window.transparent_pixels", transparent > 0.4 && opaque > 0.02, ["transparent": transparent, "opaque": opaque])

// ---- Passthrough clicks ----
final class CatcherView: NSView {
  var hits = 0
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override func mouseDown(with event: NSEvent) { hits += 1 }
  override func draw(_ dirtyRect: NSRect) { NSColor(red: 1, green: 0, blue: 1, alpha: 1).setFill(); dirtyRect.fill() }
}
func post(_ type: CGEventType, _ point: CGPoint, flags: CGEventFlags = []) {
  // A release always goes out: it ends a press this harness started.
  if type != .leftMouseUp { guardInput("mouse event \(type.rawValue)", at: point) }
  let event = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: .left)
  event?.flags = flags
  event?.post(tap: .cghidEventTap)
  lastMousePoint = point
  if type == .leftMouseDown { mouseButtonDown = true }
  if type == .leftMouseUp { mouseButtonDown = false }
}
func click(_ point: CGPoint) {
  post(.mouseMoved, point); pump(0.3)
  post(.leftMouseDown, point); pump(0.06); post(.leftMouseUp, point); pump(0.4)
}
// Distance from a point to the nearest polygon edge (window pixels).
func distanceToEdges(_ p: CGPoint, _ poly: [[Double]]) -> Double {
  var best = Double.infinity
  var j = poly.count - 1
  for i in 0..<poly.count {
    let ax = poly[j][0], ay = poly[j][1], bx = poly[i][0], by = poly[i][1]
    let vx = bx - ax, vy = by - ay
    let length = vx * vx + vy * vy
    let t = length > 0 ? max(0, min(1, ((Double(p.x) - ax) * vx + (Double(p.y) - ay) * vy) / length)) : 0
    let dx = Double(p.x) - (ax + t * vx), dy = Double(p.y) - (ay + t * vy)
    best = min(best, (dx * dx + dy * dy).squareRoot())
    j = i
  }
  return best
}
// A gap of the outline (between an arm and the body, say): outside the
// polygon, with the polygon to its left and right on the same row; the point
// with the most room to the edges.
func gapPoint(_ poly: [[Double]]) -> (point: CGPoint, clearance: Double)? {
  let xs = poly.map { $0[0] }, ys = poly.map { $0[1] }
  guard let minX = xs.min(), let maxX = xs.max(), let minY = ys.min(), let maxY = ys.max() else { return nil }
  var best: (point: CGPoint, clearance: Double)? = nil
  for y in stride(from: minY + 4, to: maxY - 4, by: 3) {
    for x in stride(from: minX + 4, to: maxX - 4, by: 3) {
      let p = CGPoint(x: x, y: y)
      if pointInPolygon(p, poly) { continue }
      let left = stride(from: x - 3, through: minX, by: -3).contains { pointInPolygon(CGPoint(x: $0, y: y), poly) }
      let right = stride(from: x + 3, through: maxX, by: 3).contains { pointInPolygon(CGPoint(x: $0, y: y), poly) }
      guard left && right else { continue }
      let clearance = distanceToEdges(p, poly)
      if clearance > (best?.clearance ?? 0) { best = (p, clearance) }
    }
  }
  return best
}
func pointInPolygon(_ p: CGPoint, _ poly: [[Double]]) -> Bool {
  var inside = false
  var j = poly.count - 1
  for i in 0..<poly.count {
    let a = poly[i], b = poly[j]
    if (a[1] > Double(p.y)) != (b[1] > Double(p.y)) && Double(p.x) < (b[0] - a[0]) * (Double(p.y) - a[1]) / (b[1] - a[1]) + a[0] { inside.toggle() }
    j = i
  }
  return inside
}
if !skip.contains("clicks"), let rect = petRect(), let polygon = value("pet.polygon") as? [[Double]], let scale = value("pet.contentScale") as? Double {
  // Inside: the chest, found by scanning the outline. Outside: the top-left corner.
  var inside: CGPoint? = nil
  for dy in stride(from: 0.45, to: 0.75, by: 0.02) where inside == nil {
    let local = CGPoint(x: rect.width * 0.5 * scale, y: rect.height * dy * scale)
    if pointInPolygon(local, polygon) { inside = CGPoint(x: rect.minX + local.x / scale, y: rect.minY + local.y / scale) }
  }
  let outside = CGPoint(x: rect.minX + 6, y: rect.minY + 6)
  let outsideLocal = CGPoint(x: 6 * scale, y: 6 * scale)
  let window = NSWindow(contentRect: NSRect(x: rect.minX, y: screenTopY - rect.maxY, width: rect.width, height: rect.height), styleMask: .borderless, backing: .buffered, defer: false)
  let view = CatcherView()
  window.contentView = view
  // Above every app's normal windows (a full-screen-sized window of the app in
  // front would otherwise cover it and take the click that passes through the
  // companion), below the companion's floating level.
  window.level = NSWindow.Level(rawValue: NSWindow.Level.floating.rawValue - 1)
  // On another app's full-screen Space too (the harness is an accessory app).
  window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
  window.orderFrontRegardless()
  catcher = window
  pump(0.5)
  // The window under the outside point once the companion lets the click through.
  let catcherNumber = window.windowNumber
  func windowBelowCompanion(_ point: CGPoint) -> [String: Any] {
    let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
    let petNumber = petWindowInfo()?[kCGWindowNumber as String] as? Int
    let hit = list.first { w in
      let number = w[kCGWindowNumber as String] as? Int
      return number != petNumber && bounds(w).contains(point) && (w[kCGWindowAlpha as String] as? Double ?? 1) > 0
    }
    return [
      "owner": hit?[kCGWindowOwnerName as String] ?? NSNull(),
      "layer": hit?[kCGWindowLayer as String] ?? NSNull(),
      "is_catcher": (hit?[kCGWindowNumber as String] as? Int) == catcherNumber,
    ]
  }
  // A click that passes through the companion must land on the catcher, never
  // on the user's window below (their full-screen page, say): no click otherwise.
  func catcherUnder(_ point: CGPoint) -> Bool { windowBelowCompanion(point)["is_catcher"] as? Bool == true }
  let below = windowBelowCompanion(outside)
  let bubbleBefore = value("bubble") as? String ?? ""
  if catcherUnder(outside) {
    let hitsBeforeOutside = view.hits
    click(outside)
    let outsideHits = view.hits - hitsBeforeOutside
    record("passthrough.outside_goes_below", !pointInPolygon(outsideLocal, polygon) && outsideHits == 1 && (value("bubble") as? String ?? "") == bubbleBefore, ["catcher_hits": outsideHits, "window_below": below])
  } else {
    record("passthrough.outside_goes_below", false, ["not_sent": "the catcher is not under the point", "window_below": below])
  }
  // A click in a gap of the outline the library reports goes below too. The
  // polygon is read from the status just before the click (its age: the
  // status is at most 200 ms old; stats.updates counts the pushes to the OS).
  if let gapPolygon = value("pet.polygon") as? [[Double]], let gap = gapPoint(gapPolygon), gap.clearance >= 6, let gapRect = petRect(),
     catcherUnder(CGPoint(x: gapRect.minX + gap.point.x / scale, y: gapRect.minY + gap.point.y / scale)) {
    let statsBefore = value("pet.stats") as? [String: Any] ?? [:]
    let global = CGPoint(x: gapRect.minX + gap.point.x / scale, y: gapRect.minY + gap.point.y / scale)
    // Both clicks start with the pointer on the body (the window takes clicks
    // there) and move to the gap: once with 0.3 s to the click (several frames:
    // Godot updates the click-through once per frame), once at once.
    let body = inside ?? CGPoint(x: gapRect.midX, y: gapRect.midY)
    func gapClick(waitAfterMove: Double) -> [String: Any] {
      post(.mouseMoved, body); pump(0.4)
      let hits = view.hits
      let bubble = value("bubble") as? String ?? ""
      let moved = Date()
      post(.mouseMoved, global)
      if waitAfterMove > 0 { pump(waitAfterMove) }
      let down = Date()
      post(.leftMouseDown, global); pump(0.06); post(.leftMouseUp, global); pump(0.4)
      _ = waitFor(0.5) { false }
      let gapHits = view.hits - hits
      return [
        "catcher_hits": gapHits, "pet_took_it": (value("bubble") as? String ?? "") != bubble,
        "move_to_press_ms": (down.timeIntervalSince(moved) * 1000).rounded(), "fps": value("fps") ?? NSNull(),
      ]
    }
    let waited = gapClick(waitAfterMove: 0.3)
    let immediate = gapClick(waitAfterMove: 0)
    let statsAfter = value("pet.stats") as? [String: Any] ?? [:]
    record("passthrough.gap_goes_below", waited["catcher_hits"] as? Int == 1 && waited["pet_took_it"] as? Bool == false, [
      "waited_0_3_s": waited, "local_px": [gap.point.x, gap.point.y], "clearance_px": gap.clearance,
      "global_pt": [global.x, global.y], "pet_rect_pt": [gapRect.minX, gapRect.minY, gapRect.width, gapRect.height],
      "scale": scale, "vertices": gapPolygon.count,
      "updates_before": statsBefore["updates"] ?? NSNull(), "updates_after": statsAfter["updates"] ?? NSNull(),
      "window_below": windowBelowCompanion(global),
    ])
    // Info: the same click straight after the move (from the body).
    record("passthrough.gap_click_right_after_move (info)", true, immediate)
  } else if let gapPolygon = value("pet.polygon") as? [[Double]], gapPoint(gapPolygon)?.clearance ?? 0 >= 6 {
    record("passthrough.gap_goes_below", false, ["not_sent": "the catcher is not under the gap point"])
  } else {
    record("passthrough.gap_goes_below", true, "untested: the outline has no gap 6 px wide")
  }
  if let inside = inside {
    // The catcher belongs to the harness, so the outside click made the harness active: give the
    // focus back to the user's app, then check that clicking the companion leaves it there.
    savedFront?.activate(options: []); pump(0.6)
    let frontBefore = frontPid()
    let hitsBeforeInside = view.hits
    let bubbleBeforeInside = value("bubble") as? String ?? ""
    click(inside)
    // The status file is written every 200 ms: wait for the toggled bubble.
    let toggled = waitFor(2) { (value("bubble") as? String ?? "") != bubbleBeforeInside }
    let bubbleAfter = value("bubble") as? String ?? ""
    record("passthrough.inside_goes_to_godot", view.hits == hitsBeforeInside && toggled, ["catcher_hits": view.hits - hitsBeforeInside, "bubble": bubbleAfter])
    record("focus.click_does_not_activate", frontPid() == frontBefore && value("pet.keyboardActive") as? Bool == false, ["front": frontName()])
    // Drag by (-60, -40) points from inside the outline.
    let before = petRect()!
    post(.mouseMoved, inside); pump(0.3)
    post(.leftMouseDown, inside); pump(0.15)
    for step in 1...12 {
      let t = Double(step) / 12
      post(.leftMouseDragged, CGPoint(x: inside.x - 60 * t, y: inside.y - 40 * t)); pump(0.03)
    }
    post(.leftMouseUp, CGPoint(x: inside.x - 60, y: inside.y - 40)); pump(0.8)
    let after = petRect() ?? before
    // The drag starts once the cursor passed the 3 pt threshold; the distance until then is applied too.
    let dx = after.minX - before.minX, dy = after.minY - before.minY
    record("drag.moves_window", abs(dx + 60) <= 2 && abs(dy + 40) <= 2, ["dx": dx, "dy": dy, "requested": [-60, -40]])
    // The same distance back in one jump (down, one drag event, up), as a
    // harness that sends few events does.
    let jumpStart = CGPoint(x: inside.x + dx, y: inside.y + dy)
    let beforeJump = petRect() ?? after
    post(.mouseMoved, jumpStart); pump(0.3)
    post(.leftMouseDown, jumpStart); pump(0.15)
    post(.leftMouseDragged, CGPoint(x: jumpStart.x + 60, y: jumpStart.y + 40)); pump(0.2)
    post(.leftMouseUp, CGPoint(x: jumpStart.x + 60, y: jumpStart.y + 40)); pump(0.8)
    let afterJump = petRect() ?? beforeJump
    let jumpDx = afterJump.minX - beforeJump.minX, jumpDy = afterJump.minY - beforeJump.minY
    record("drag.single_jump", abs(jumpDx - 60) <= 2 && abs(jumpDy - 40) <= 2, ["dx": jumpDx, "dy": jumpDy, "requested": [60, 40]])
    record("focus.drag_does_not_activate", frontPid() == frontBefore, ["front": frontName()])
  } else {
    record("passthrough.inside_point", false, "no point inside the outline")
  }
  // The catcher stays until the typing ends: a click on the text field that
  // passed through would land on it, not on the user's window.
}

// ---- Keyboard input with focus hand-back ----
func key(_ code: CGKeyCode, flags: CGEventFlags = []) {
  guardInput("key \(code)")
  for down in [true, false] {
    let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down)
    event?.flags = flags
    event?.post(tap: .cghidEventTap)
    pump(0.04)
  }
}
// A chord as a keyboard makes it: each modifier key goes down on its own (a
// flagsChanged event), then the key, then the modifiers go up. A key event that
// only carries modifier flags leaves them set in the session's modifier state
// for the rest of the login session; later synthetic clicks then carry
// Control, and Godot on macOS turns a Control-click into a right click.
func heldFlags() -> CGEventFlags {
  heldModifiers.reduce(into: CGEventFlags()) { flags, code in flags.insert(modifierFlags[code] ?? []) }
}
func postModifier(_ code: CGKeyCode, down: Bool) {
  if down { heldModifiers.append(code) } else { heldModifiers.removeAll { $0 == code } }
  let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down)
  event?.type = .flagsChanged
  event?.flags = heldFlags()
  event?.post(tap: .cghidEventTap)
}
/// Releases the modifiers this harness holds, last pressed first. Returns the released key codes.
@discardableResult
func releaseModifiers() -> [Int] {
  let released = heldModifiers.reversed().map { Int($0) }
  for code in heldModifiers.reversed() {
    postModifier(code, down: false)
    pump(0.02)
  }
  return released
}
func chord(_ modifiers: [CGKeyCode], _ code: CGKeyCode, keyDown: Bool) {
  if keyDown {
    for modifier in modifiers {
      postModifier(modifier, down: true)
      pump(0.02)
    }
  }
  let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: keyDown)
  event?.flags = heldFlags()
  event?.post(tap: .cghidEventTap)
  if !keyDown { releaseModifiers() }
}
/// Command, Shift, Option or Control set in the session's modifier state
/// (synthetic or physical).
func sessionModifiers() -> [String] {
  let flags = CGEventSource.flagsState(.combinedSessionState)
  let names: [(CGEventFlags, String)] = [(.maskCommand, "command"), (.maskShift, "shift"), (.maskAlternate, "option"), (.maskControl, "control")]
  return names.filter { flags.contains($0.0) }.map { $0.1 }
}
func typeIfDemoFront(_ codes: [CGKeyCode]) -> Bool {
  for code in codes {
    guard frontPid() == pid else { return false }
    key(code)
  }
  return true
}
func fieldPoint() -> CGPoint? {
  guard let rect = petRect() else { return nil }
  return CGPoint(x: rect.minX + 150, y: rect.minY + 389)
}
func catcherUnderPoint(_ point: CGPoint) -> Bool {
  guard let window = catcher, window.isVisible else { return skip.contains("clicks") }
  let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
  let petNumber = petWindowInfo()?[kCGWindowNumber as String] as? Int
  let hit = list.first { w in
    (w[kCGWindowNumber as String] as? Int) != petNumber && bounds(w).contains(point) && (w[kCGWindowAlpha as String] as? Double ?? 1) > 0
  }
  return (hit?[kCGWindowNumber as String] as? Int) == window.windowNumber
}
if !skip.contains("keyboard"), let field = fieldPoint(), !catcherUnderPoint(field) {
  record("keyboard.field_takes_focus", false, ["not_sent": "the catcher is not under the text field point"])
} else if !skip.contains("keyboard"), let field = fieldPoint() {
  let previous = frontPid()
  let previousName = frontName()
  let fieldRect = petRect()
  let fieldScale = value("pet.contentScale") as? Double ?? 1
  let fieldPolygon = value("pet.polygon") as? [[Double]] ?? []
  let fieldLocal = CGPoint(x: (field.x - (fieldRect?.minX ?? 0)) * fieldScale, y: (field.y - (fieldRect?.minY ?? 0)) * fieldScale)
  click(field)
  let active = waitFor(3) { value("pet.keyboardActive") as? Bool == true && frontPid() == pid }
  record("keyboard.field_takes_focus", active, [
    "front": frontName(), "keyboardActive": value("pet.keyboardActive") ?? NSNull(),
    "field_local_px": [fieldLocal.x, fieldLocal.y], "field_inside_polygon": pointInPolygon(fieldLocal, fieldPolygon),
  ])
  if active {
    // macOS may keep another input source for the demo (per-app sources). Selecting the source that the
    // harness already sees as current changes nothing, so switch away and back to force it for the demo.
    // macOS restores the app's own source shortly after the activation: wait for that first.
    pump(1.2)
    let others = TISCreateInputSourceList([kTISPropertyInputSourceID as String: "com.apple.inputmethod.SCIM.ITABC"] as CFDictionary, false)?.takeRetainedValue() as? [TISInputSource] ?? []
    if let other = others.first { TISSelectInputSource(other); pump(0.4) }
    TISSelectInputSource(savedInputSource)
    pump(0.6)
    let typed = typeIfDemoFront([0, 11, 8]) // a b c
    pump(0.3)
    let composing = ((value("chat.ime") as? String) ?? "").isEmpty == false
    record("keyboard.state_before_return (info)", true, value("chat") ?? NSNull())
    if composing {
      // An input method kept for this app composed the letters: Return commits them first.
      _ = typeIfDemoFront([36])
      record("keyboard.composition_committed", waitFor(2) { value("chat.text") as? String == "abc" && (value("chat.ime") as? String ?? "") == "" }, value("chat") ?? NSNull())
    }
    _ = typeIfDemoFront([36]) // Return submits
    let submitted = waitFor(3) { value("lastSubmitted") as? String == "abc" }
    // Both together: the user's app is in front again and the field gave the keyboard back.
    let restoreStart = Date()
    let restored = waitFor(5) { frontPid() == previous && value("pet.keyboardActive") as? Bool == false }
    let restoreSeconds = Date().timeIntervalSince(restoreStart)
    record("keyboard.typed_and_submitted", typed && submitted, ["lastSubmitted": value("lastSubmitted") ?? NSNull()])
    record("keyboard.focus_returns_after_return", restored, ["front": frontName(), "expected": previousName, "keyboardActive": value("pet.keyboardActive") ?? NSNull(), "seconds": restoreSeconds])
  }
  // IME: Pinyin, "nihao" + space commits 你好.
  let sources = TISCreateInputSourceList([kTISPropertyInputSourceID as String: "com.apple.inputmethod.SCIM.ITABC"] as CFDictionary, false)?.takeRetainedValue() as? [TISInputSource] ?? []
  if let pinyin = sources.first {
    click(field)
    if waitFor(3, { value("pet.keyboardActive") as? Bool == true && frontPid() == pid }) {
      TISSelectInputSource(pinyin); pump(0.6)
      _ = typeIfDemoFront([45, 34, 4, 0, 31]) // n i h a o
      pump(0.4)
      _ = typeIfDemoFront([49]) // space: first candidate
      pump(0.4)
      TISSelectInputSource(savedInputSource); pump(0.3)
      _ = typeIfDemoFront([36])
      let ime = waitFor(3) { (value("lastSubmitted") as? String ?? "").contains("你好") }
      record("keyboard.ime_composition", ime, ["lastSubmitted": value("lastSubmitted") ?? NSNull()])
      record("keyboard.focus_returns_after_ime", waitFor(3) { frontPid() == previous }, ["front": frontName()])
    } else {
      record("keyboard.ime_composition", false, "field did not take the keyboard")
    }
    TISSelectInputSource(savedInputSource)
  } else {
    record("keyboard.ime_composition", true, "untested: no Pinyin input source enabled")
  }
  // Escape dismisses without submitting.
  click(field)
  if waitFor(3, { value("pet.keyboardActive") as? Bool == true && frontPid() == pid }) {
    key(53)
    record("keyboard.escape_dismisses", waitFor(3) { value("pet.keyboardActive") as? Bool == false && frontPid() == previous }, ["front": frontName()])
  }
}

catcher?.orderOut(nil)

// ---- Tray menu through Accessibility ----
let axApp = AXUIElementCreateApplication(pid)
func attribute(_ element: AXUIElement, _ name: String) -> AnyObject? {
  var result: AnyObject?
  return AXUIElementCopyAttributeValue(element, name as CFString, &result) == .success ? result : nil
}
func findMenuItem(_ element: AXUIElement, _ title: String, _ depth: Int = 0) -> AXUIElement? {
  if depth > 6 { return nil }
  if (attribute(element, kAXTitleAttribute) as? String) == title { return element }
  for child in (attribute(element, kAXChildrenAttribute) as? [AXUIElement] ?? []) {
    if let found = findMenuItem(child, title, depth + 1) { return found }
  }
  return nil
}
func pressTray(_ title: String) -> Bool {
  // Accessibility presses on the demo's own menu: the companion may be hidden here.
  guardInput("tray item \(title)", requireCompanion: false)
  guard let extras = attribute(axApp, "AXExtrasMenuBar"),
        let item = (attribute(extras as! AXUIElement, kAXChildrenAttribute) as? [AXUIElement])?.first else { return false }
  AXUIElementPerformAction(item, kAXPressAction as CFString)
  pump(0.5)
  guard let menuItem = findMenuItem(item, title) else {
    CGEvent(keyboardEventSource: nil, virtualKey: 53, keyDown: true)?.postToPid(pid)
    CGEvent(keyboardEventSource: nil, virtualKey: 53, keyDown: false)?.postToPid(pid)
    pump(0.3)
    return false
  }
  let ok = AXUIElementPerformAction(menuItem, kAXPressAction as CFString) == .success
  pump(0.6)
  return ok
}
if !skip.contains("tray") {
  let hidden = pressTray("Hide companion") && waitFor(3) { value("petVisible") as? Bool == false }
  let offScreen = waitFor(2) { (petWindowInfo()?[kCGWindowIsOnscreen as String] as? Bool) != true }
  record("tray.hide_companion", hidden && offScreen, ["petVisible": value("petVisible") ?? NSNull(), "renderLoop": value("renderLoop") ?? NSNull(), "maxFps": value("maxFps") ?? NSNull()])
  let shown = pressTray("Show companion") && waitFor(3) { value("petVisible") as? Bool == true }
  record("tray.show_companion", shown && waitFor(2) { petWindowInfo()?[kCGWindowIsOnscreen as String] as? Bool == true }, ["petVisible": value("petVisible") ?? NSNull()])
  // Accessory mode is on (set above): the tray switch turns it off and on again.
  let accessoryOff = pressTray("Hide Dock icon") && waitFor(3) { runningPolicy() == "regular" }
  let accessoryOn = pressTray("Hide Dock icon") && waitFor(3) { runningPolicy() == "accessory" }
  record("tray.accessory_toggle", accessoryOff && accessoryOn, ["policy": runningPolicy()])
  let spacesOff = pressTray("On all Spaces") && waitFor(3) { value("native.petAllSpaces") as? Bool == false }
  let spacesOn = pressTray("On all Spaces") && waitFor(3) { value("native.petAllSpaces") as? Bool == true }
  record("tray.all_spaces_toggle", spacesOff && spacesOn, ["petAllSpaces": value("native.petAllSpaces") ?? NSNull()])
  record("focus.tray_does_not_activate", frontPid() != pid, ["front": frontName()])
}

// ---- Sign-in redirect brings the app to the front (accessory on, then off) ----
func signInFromBackground(_ label: String) {
  savedFront?.activate(options: []); pump(0.6)
  let before = frontName()
  let previousUrl = value("signIn.authorizeUrl") as? String ?? ""
  command("sign-in")
  guard waitFor(5, {
    let url = value("signIn.authorizeUrl") as? String ?? ""
    return !url.isEmpty && url != previousUrl && value("signIn.state") as? String == "waiting"
  }),
        let url = URL(string: value("signIn.authorizeUrl") as! String) else {
    record("sign_in.\(label)", false, "no authorize URL")
    return
  }
  // The harness plays the browser: it is not the demo, and the demo is in the background.
  var body = ""
  let done = DispatchSemaphore(value: 0)
  URLSession.shared.dataTask(with: url) { data, _, _ in
    body = String(data: data ?? Data(), encoding: .utf8) ?? ""
    done.signal()
  }.resume()
  _ = waitFor(5) { done.wait(timeout: .now()) == .success }
  let signedIn = waitFor(5) { value("signIn.state") as? String == "signed-in" }
  let front = waitFor(5) { frontPid() == pid }
  record("sign_in.\(label)", signedIn && front && body.contains("Signed in"), ["front_before": before, "front_after": frontName(), "state": value("signIn.state") ?? NSNull()])
}
if !skip.contains("sign-in") {
  signInFromBackground("activates_app_accessory_\(runningPolicy())")
  command("accessory", ["off"])
  _ = waitFor(3) { runningPolicy() == "regular" }
  signInFromBackground("activates_app_accessory_\(runningPolicy())")
}

// ---- Real hide of the main window ----
if !skip.contains("hide") {
  command("hide-main")
  record("hide.main_window", waitFor(3) { value("main.visible") as? Bool == false }, ["main": value("main.visible") ?? NSNull()])
  command("show-main")
  record("show.main_window", waitFor(3) { value("main.visible") as? Bool == true }, ["main": value("main.visible") ?? NSNull()])
}

// ---- Global hotkey while another app is in front ----
if !skip.contains("hotkey") {
  command("hotkey", ["on"])
  savedFront?.activate(options: []); pump(0.6)
  let presses = value("hotkeyPresses") as? Int ?? 0
  // Control+Option+P: Control (59) and Option (58) go down and up on their own.
  let modifiers: [CGKeyCode] = [59, 58]
  // The key goes to the app in front unless the hotkey takes it: only while it is registered.
  if waitFor(2, { (value("hotkeysRegistered") as? Int ?? 0) >= 1 }) {
    let before = sessionModifiers()
    guardInput("global hotkey")
    chord(modifiers, 35, keyDown: true)
    let down = waitFor(2) { value("hotkeyDown") as? Bool == true }
    chord(modifiers, 35, keyDown: false)
    let up = waitFor(2) { value("hotkeyDown") as? Bool == false }
    record("hotkey.press_and_release", down && up && (value("hotkeyPresses") as? Int ?? 0) == presses + 1, ["front": frontName(), "registered": value("hotkeysRegistered") ?? NSNull()])
    // Nothing the chord set may stay set: a held Control turns later clicks into right clicks.
    let after = sessionModifiers()
    record("hotkey.modifiers_released", heldModifiers.isEmpty && after.allSatisfy(before.contains), ["before": before, "after": after])
  } else {
    record("hotkey.press_and_release", false, ["not_sent": "the hotkey is not registered", "registered": value("hotkeysRegistered") ?? NSNull()])
  }
  command("hotkey", ["off"])
  record("hotkey.unregistered", waitFor(2) { value("hotkeysRegistered") as? Int == 0 }, value("hotkeysRegistered") ?? NSNull())
}

// ---- Cost of the outline: none vs skeleton (14 bones) vs a 50-bone chain at 15 Hz, 30 fps ----
func cpuSample(_ seconds: Double) -> Double {
  var samples: [Double] = []
  let end = Date().addingTimeInterval(seconds)
  pump(1.0)
  while Date() < end {
    let ps = Process()
    ps.executableURL = URL(fileURLWithPath: "/bin/ps")
    ps.arguments = ["-o", "%cpu=", "-p", String(pid)]
    let pipe = Pipe()
    ps.standardOutput = pipe
    try? ps.run()
    ps.waitUntilExit()
    let text = String(data: pipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
    if let value = Double(text.trimmingCharacters(in: .whitespacesAndNewlines)) { samples.append(value) }
    pump(1.0)
  }
  return samples.isEmpty ? -1 : samples.reduce(0, +) / Double(samples.count)
}
if !skip.contains("measure") {
  command("fps", [30])
  var measures: [String: Any] = [:]
  for outline in ["none", "skeleton", "chain"] {
    command("measure", [outline, 10])
    let cpu = cpuSample(10)
    _ = waitFor(3) { value("measure.running") as? Bool == false }
    var entry = value("measure") as? [String: Any] ?? [:]
    entry["cpuPercent"] = cpu
    measures[outline] = entry
  }
  let chain = measures["chain"] as? [String: Any] ?? [:]
  record("measure.skeleton_cost", (chain["averageUs"] as? Double ?? 1e9) < 5000, measures)
  command("outline", ["skeleton"])
}

// ---- Idle cost with the frame cap: both windows visible (30 fps), then both hidden (2 fps, no rendering) ----
func rssMegabytes() -> Double {
  let ps = Process()
  ps.executableURL = URL(fileURLWithPath: "/bin/ps")
  ps.arguments = ["-o", "rss=", "-p", String(pid)]
  let pipe = Pipe()
  ps.standardOutput = pipe
  try? ps.run()
  ps.waitUntilExit()
  let text = String(data: pipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
  return (Double(text.trimmingCharacters(in: .whitespacesAndNewlines)) ?? 0) / 1024
}
if !skip.contains("power") {
  command("outline", ["skeleton"])
  let visibleCpu = cpuSample(10)
  let visibleRss = rssMegabytes()
  let visibleFps = value("maxFps") ?? NSNull()
  command("hide-pet")
  command("hide-main")
  _ = waitFor(3) { value("renderLoop") as? Bool == false }
  let hiddenCpu = cpuSample(10)
  let hiddenState = ["maxFps": value("maxFps") ?? NSNull(), "renderLoop": value("renderLoop") ?? NSNull()]
  command("show-pet")
  command("show-main")
  let back = waitFor(3) { value("renderLoop") as? Bool == true && value("petVisible") as? Bool == true }
  record("power.frame_cap_and_idle", hiddenCpu < visibleCpu && back,
         ["visible": ["cpuPercent": visibleCpu, "rssMB": visibleRss, "maxFps": visibleFps], "hidden": ["cpuPercent": hiddenCpu, "state": hiddenState]])
}

// ---- Launch at login: one register/unregister pair (exported app only, opt-in) ----
if env["VGD_PROOF_LOGIN_ITEM"] == "1" {
  let before = value("launchAtLogin") as? String ?? "?"
  command("launch-at-login", ["on"])
  let on = waitFor(5) { value("launchAtLogin") as? String == "enabled" || value("launchAtLogin") as? String == "requires-approval" }
  let during = value("launchAtLogin") as? String ?? "?"
  command("launch-at-login", ["off"])
  let off = waitFor(5) { let v = value("launchAtLogin") as? String; return v == "not-registered" || v == "not-found" }
  record("login_item.register_and_unregister", on && off, ["before": before, "registered": during, "after": value("launchAtLogin") ?? NSNull(), "log": value("log") ?? NSNull()])
}

// ---- Quit through the tray; nothing left behind ----
let quitOk = pressTray("Quit")
let exited = waitFor(5) { !demoRunning() }
record("quit.from_tray", quitOk && exited, ["exitCode": demoRunning() || launchedApp != nil ? -1 : Int(process.terminationStatus)])
let keychainCheck = Process()
keychainCheck.executableURL = URL(fileURLWithPath: "/usr/bin/security")
keychainCheck.arguments = ["find-generic-password", "-s", "org.vuegodot.desktop-companion-demo.test", "-a", "demo-token"]
keychainCheck.standardOutput = FileHandle(forWritingAtPath: "/dev/null")
keychainCheck.standardError = FileHandle(forWritingAtPath: "/dev/null")
try? keychainCheck.run()
keychainCheck.waitUntilExit()
record("quit.no_keychain_entry", keychainCheck.terminationStatus == 44, ["security_exit": keychainCheck.terminationStatus])

catcher?.orderOut(nil)
restoreUser()
if let back = spaceReturn { record("space.back_on_the_start_full_screen_space", back["needed"] as? Bool == false || back["returned"] as? Bool == true, back) }
let data = try JSONSerialization.data(withJSONObject: ["results": results, "frontBefore": savedFront?.localizedName ?? "?"], options: [.prettyPrinted, .sortedKeys])
FileManager.default.createFile(atPath: outDir + "/proof.json", contents: data)
let failed = results.filter { ($0["ok"] as? Bool) != true }.count
print("SUMMARY \(results.count - failed)/\(results.count) passed")
// exit() skips `defer`: stop the demo here if the tray quit did not.
stopDemo()
pump(0.5)
ProcessInfo.processInfo.endActivity(harnessActivity)
exit(failed == 0 ? 0 : 1)
