// Two roles for scripts/proof-prompt-return.mjs (no input is sent in either):
//
//   prompt-return observe        prints the front app and every app activation
//                                and active-Space change as JSON lines; reads
//                                commands on stdin: "watch <pid>" (also print
//                                that app's activation policy changes),
//                                "activate <pid>" (put the user's front app
//                                back), "quit".
//   prompt-return stand-in <s>   inside an LSUIElement bundle: a small window
//                                that takes the front like a system prompt
//                                (SecurityAgent is an LSUIElement app too) and
//                                quits after <s> seconds.
import AppKit
import Foundation

func emit(_ fields: [String: Any]) {
    var record = fields
    record["t"] = Date().timeIntervalSince1970
    if let data = try? JSONSerialization.data(withJSONObject: record), let line = String(data: data, encoding: .utf8) {
        print(line)
        fflush(stdout)
    }
}

func describe(_ app: NSRunningApplication?) -> [String: Any] {
    guard let app = app else { return ["pid": 0] }
    let policy: String
    switch app.activationPolicy {
    case .regular: policy = "regular"
    case .accessory: policy = "accessory"
    default: policy = "prohibited"
    }
    return ["pid": Int(app.processIdentifier), "bundle": app.bundleIdentifier ?? "", "policy": policy]
}

var policyWatches: [NSKeyValueObservation] = []
var watchedApps: [NSRunningApplication] = []

func observe() {
    let center = NSWorkspace.shared.notificationCenter
    emit(["event": "start", "front": describe(NSWorkspace.shared.frontmostApplication)])
    center.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main) { note in
        let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
        emit(["event": "activate", "app": describe(app)])
    }
    center.addObserver(forName: NSWorkspace.activeSpaceDidChangeNotification, object: nil, queue: .main) { _ in
        emit(["event": "space", "front": describe(NSWorkspace.shared.frontmostApplication), "fullscreen": fullScreenState()])
    }
    FileHandle.standardInput.readabilityHandler = { handle in
        let text = String(data: handle.availableData, encoding: .utf8) ?? ""
        if text.isEmpty {
            exit(0)
        }
        for line in text.split(separator: "\n") {
            let parts = line.split(separator: " ")
            if parts.first == "watch", parts.count == 2, let pid = Int32(parts[1]) {
                // The app's activation policy as the system sees it (regular:
                // a Dock icon), now and at each change.
                DispatchQueue.main.async {
                    guard let app = NSRunningApplication(processIdentifier: pid) else { return }
                    emit(["event": "policy", "app": describe(app)])
                    watchedApps.append(app) // the observation does not keep it
                    policyWatches.append(app.observe(\.activationPolicy, options: [.new]) { app, _ in
                        emit(["event": "policy", "app": describe(app)])
                    })
                }
            } else if parts.first == "activate", parts.count == 2, let pid = Int32(parts[1]) {
                DispatchQueue.main.async {
                    let app = NSRunningApplication(processIdentifier: pid)
                    let ok = app?.activate(options: []) ?? false
                    emit(["event": "restored", "pid": Int(pid), "ok": ok])
                }
            } else if parts.first == "quit" {
                exit(0)
            }
        }
    }
    RunLoop.main.run()
}

final class StandIn: NSObject, NSApplicationDelegate {
    let seconds: Double
    var window: NSWindow?

    init(seconds: Double) {
        self.seconds = seconds
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 320, height: 120),
            styleMask: [.titled],
            backing: .buffered,
            defer: false
        )
        window.title = "Prompt stand-in (vue-godot proof)"
        window.center()
        window.level = .modalPanel
        window.makeKeyAndOrderFront(nil)
        self.window = window
        NSApp.activate(ignoringOtherApps: true)
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds) {
            window.orderOut(nil)
            NSApp.terminate(nil)
        }
    }
}

// The visible Space is another app's full screen: that app's layer-0 windows
// span the main display's width and cover its height, and the Dock's layer-20
// window (present on desktop Spaces) is not on screen (same test as the
// desktop-companion-demo proof; no Space ids, no window titles).
func fullScreenState() -> [String: Any] {
    let screen = CGDisplayBounds(CGMainDisplayID())
    let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
    let dock = list.contains { ($0[kCGWindowOwnerName as String] as? String) == "Dock" && ($0[kCGWindowLayer as String] as? Int) == 20 }
    var spans: [pid_t: [(CGFloat, CGFloat)]] = [:]
    for w in list {
        guard (w[kCGWindowLayer as String] as? Int) == 0, let pid = w[kCGWindowOwnerPID as String] as? pid_t,
              let dict = w[kCGWindowBounds as String] as? NSDictionary, let b = CGRect(dictionaryRepresentation: dict),
              b.width >= screen.width - 1 else { continue }
        spans[pid, default: []].append((b.minY, b.maxY))
    }
    func covered(_ ranges: [(CGFloat, CGFloat)]) -> CGFloat {
        var total: CGFloat = 0
        var end = -CGFloat.greatestFiniteMagnitude
        for (lo, hi) in ranges.sorted(by: { $0.0 < $1.0 }) where hi > end {
            total += hi - max(lo, end)
            end = hi
        }
        return total
    }
    let covering = spans.first { covered($0.value) >= screen.height - 60 }
    let app = covering.flatMap { NSRunningApplication(processIdentifier: $0.key) }
    return ["visible": covering != nil && !dock, "dock_window_on_screen": dock, "app": describe(app)]
}

// ---- Wheel input for scripts/proof-wheel.mjs (the only input this helper sends) ----
func windowsOf(_ pid: pid_t) -> [[String: Any]] {
    let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
    return list.filter { ($0[kCGWindowOwnerPID as String] as? pid_t) == pid }
}
func boundsOf(_ w: [String: Any]) -> CGRect {
    guard let dict = w[kCGWindowBounds as String] as? NSDictionary, let b = CGRect(dictionaryRepresentation: dict) else { return .zero }
    return b
}
// The front-most on-screen window that contains the point (menu bar and Dock levels included).
func topOwner(at p: CGPoint) -> pid_t {
    let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
    for w in list where boundsOf(w).contains(p) && (w[kCGWindowAlpha as String] as? Double ?? 1) > 0 {
        return w[kCGWindowOwnerPID as String] as? pid_t ?? 0
    }
    return 0
}
func heldModifiers() -> Bool {
    let flags = CGEventSource.flagsState(.combinedSessionState)
    return !flags.intersection([.maskCommand, .maskShift, .maskAlternate, .maskControl]).isEmpty
}
func blocker(_ pid: pid_t, _ point: CGPoint) -> String? {
    let session = CGSessionCopyCurrentDictionary() as? [String: Any] ?? [:]
    if (session["CGSSessionScreenIsLocked"] as? Bool) ?? false { return "screen locked" }
    if heldModifiers() { return "a modifier key is held" }
    if NSWorkspace.shared.frontmostApplication?.processIdentifier == pid { return "the test app is active" }
    let owner = topOwner(at: point)
    if owner != pid { return "the window under (\(Int(point.x)), \(Int(point.y))) is not the test app's (pid \(owner))" }
    return nil
}
func move(_ p: CGPoint) {
    CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap)
}
func scroll(lines: Int32? = nil, pixels: Int32? = nil, phase: Int64 = 0) {
    let units: CGScrollEventUnit = lines != nil ? .line : .pixel
    guard let event = CGEvent(scrollWheelEvent2Source: nil, units: units, wheelCount: 1, wheel1: lines ?? pixels ?? 0, wheel2: 0, wheel3: 0) else { return }
    if phase != 0 { event.setIntegerValueField(.scrollWheelEventScrollPhase, value: phase) }
    event.post(tap: .cghidEventTap)
}
func pause(_ seconds: Double) { usleep(useconds_t(seconds * 1_000_000)) }

// wheel <pid> <inX> <inY> <outX> <outY>: lines, pixels and one phased gesture
// inside the hit region, then lines outside it; the pointer goes back.
func wheel(_ args: [String]) {
    guard args.count >= 6, let pid = Int32(args[1]) else { exit(2) }
    let inside = CGPoint(x: Double(args[2]) ?? 0, y: Double(args[3]) ?? 0)
    let outside = CGPoint(x: Double(args[4]) ?? 0, y: Double(args[5]) ?? 0)
    let saved = CGEvent(source: nil)?.location ?? .zero
    func group(_ name: String, _ point: CGPoint, _ body: () -> Void) -> Bool {
        if let reason = blocker(pid, point) {
            emit(["event": "stopped", "before": name, "reason": reason])
            return false
        }
        move(point)
        pause(0.3)
        if let reason = blocker(pid, point) {
            emit(["event": "stopped", "before": name, "reason": reason])
            return false
        }
        emit(["event": "group", "name": name, "x": point.x, "y": point.y])
        body()
        pause(0.5)
        return true
    }
    var ok = group("inside-lines", inside) {
        for _ in 0..<3 { scroll(lines: 1); pause(0.12) }
    }
    ok = ok && group("inside-pixels-phased", inside) {
        scroll(pixels: 0, phase: 1) // began
        for _ in 0..<4 { scroll(pixels: 16, phase: 2); pause(0.03) } // changed
        scroll(pixels: 0, phase: 4) // ended
    }
    ok = ok && group("outside-lines", outside) {
        for _ in 0..<3 { scroll(lines: -1); pause(0.12) }
    }
    move(saved)
    emit(["event": "done", "ok": ok, "restored_pointer": [saved.x, saved.y]])
    exit(ok ? 0 : 4)
}

func windowsReport(_ pid: pid_t) {
    emit(["event": "windows", "windows": windowsOf(pid).map { w -> [String: Any] in
        let b = boundsOf(w)
        return ["x": b.minX, "y": b.minY, "w": b.width, "h": b.height, "layer": w[kCGWindowLayer as String] ?? 0]
    }])
}

let arguments = CommandLine.arguments
if arguments.count >= 2 && arguments[1] == "wheel" {
    wheel(Array(arguments.dropFirst()))
} else if arguments.count >= 3 && arguments[1] == "windows" {
    windowsReport(Int32(arguments[2]) ?? 0)
    exit(0)
} else if arguments.count >= 2 && arguments[1] == "fullscreen" {
    let session = CGSessionCopyCurrentDictionary() as? [String: Any] ?? [:]
    let locked = (session["CGSSessionScreenIsLocked"] as? Bool) ?? false
    emit(["event": "fullscreen", "state": fullScreenState(), "front": describe(NSWorkspace.shared.frontmostApplication), "locked": locked])
    exit(0)
} else if arguments.count >= 2 && arguments[1] == "observe" {
    observe()
} else if arguments.count >= 2 && arguments[1] == "stand-in" {
    let seconds = arguments.count >= 3 ? Double(arguments[2]) ?? 1.5 : 1.5
    let app = NSApplication.shared
    let delegate = StandIn(seconds: seconds)
    app.delegate = delegate
    app.setActivationPolicy(.accessory)
    app.run()
} else {
    FileHandle.standardError.write("usage: prompt-return observe | stand-in <seconds>\n".data(using: .utf8)!)
    exit(2)
}
