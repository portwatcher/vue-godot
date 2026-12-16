// Two roles for scripts/proof-prompt-return.mjs (no input is sent in either):
//
//   prompt-return observe        prints the front app and every app activation
//                                and active-Space change as JSON lines; reads
//                                commands on stdin: "activate <pid>" (put the
//                                user's front app back), "quit".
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

func observe() {
    let center = NSWorkspace.shared.notificationCenter
    emit(["event": "start", "front": describe(NSWorkspace.shared.frontmostApplication)])
    center.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main) { note in
        let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
        emit(["event": "activate", "app": describe(app)])
    }
    center.addObserver(forName: NSWorkspace.activeSpaceDidChangeNotification, object: nil, queue: .main) { _ in
        emit(["event": "space", "front": describe(NSWorkspace.shared.frontmostApplication)])
    }
    FileHandle.standardInput.readabilityHandler = { handle in
        let text = String(data: handle.availableData, encoding: .utf8) ?? ""
        if text.isEmpty {
            exit(0)
        }
        for line in text.split(separator: "\n") {
            let parts = line.split(separator: " ")
            if parts.first == "activate", parts.count == 2, let pid = Int32(parts[1]) {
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

let arguments = CommandLine.arguments
if arguments.count >= 2 && arguments[1] == "observe" {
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
