// The smallest host of a WKWebView: `webview-host <url> <width> <height>`.
// It answers on its output with lines of JSON and takes commands on its input: `key <letter>`, `picture <file>`.
import AppKit
import WebKit

func say(_ values: [String: Any]) {
  let data = try! JSONSerialization.data(withJSONObject: values)
  FileHandle.standardOutput.write(data + Data("\n".utf8))
}
func milliseconds() -> Double { Date().timeIntervalSince1970 * 1000 }

/// Takes keys without being in front, so that the test does not disturb whoever uses the Mac.
final class QuietWindow: NSWindow {
  override var isKeyWindow: Bool { true }
  override var isMainWindow: Bool { true }
  override var canBecomeKey: Bool { true }
  override func constrainFrameRect(_ frame: NSRect, to screen: NSScreen?) -> NSRect { frame }
}

final class Host: NSObject, NSApplicationDelegate, WKScriptMessageHandler {
  let view: WKWebView
  let window: NSWindow

  override init() {
    let arguments = CommandLine.arguments
    let size = NSSize(width: Double(arguments[2])!, height: Double(arguments[3])!)
    let settings = WKWebViewConfiguration()
    settings.websiteDataStore = .nonPersistent()
    view = WKWebView(frame: NSRect(origin: .zero, size: size), configuration: settings)
    // One point of the window stays on the screen: macOS stops drawing a window that nobody can see.
    let screen = NSScreen.main!.frame
    window = QuietWindow(contentRect: NSRect(x: screen.maxX - 1, y: screen.minY + 1 - size.height, width: size.width, height: size.height), styleMask: .borderless, backing: .buffered, defer: false)
    super.init()
    settings.userContentController.add(self, name: "race")
    settings.userContentController.addUserScript(WKUserScript(source: "window.raceShown = () => webkit.messageHandlers.race.postMessage('shown')", injectionTime: .atDocumentStart, forMainFrameOnly: true))
    if view.responds(to: Selector(("_setWindowOcclusionDetectionEnabled:"))) { view.setValue(false, forKey: "windowOcclusionDetectionEnabled") }
    window.contentView = view
    window.level = .floating
    window.isReleasedWhenClosed = false
  }

  func applicationDidFinishLaunching(_: Notification) {
    window.orderFrontRegardless()
    window.makeFirstResponder(view)
    view.load(URLRequest(url: URL(string: CommandLine.arguments[1])!))
    Thread.detachNewThread {
      while let line = readLine() { DispatchQueue.main.async { self.obey(line) } }
      DispatchQueue.main.async { NSApp.terminate(nil) }
    }
  }

  /// The page tells that its first content is painted. The answer comes when it is on the way to the screen.
  func userContentController(_: WKUserContentController, didReceive message: WKScriptMessage) {
    let store = view.configuration.websiteDataStore
    let processes = [(view, "_webProcessIdentifier"), (view, "_gpuProcessIdentifier"), (store, "_networkProcessIdentifier")] as [(NSObject, String)]
    let others = processes.compactMap { owner, name in owner.responds(to: Selector((name))) ? owner.value(forKey: name) as? Int : nil }
    say(["event": "pids", "pids": [Int(getpid())] + others])
    let presented: @convention(block) () -> Void = { say(["event": "presented", "time": milliseconds()]) }
    let update = Selector(("_doAfterNextPresentationUpdate:"))
    if view.responds(to: update) { view.perform(update, with: presented) }
  }

  func obey(_ line: String) {
    let parts = line.split(separator: " ", maxSplits: 1, omittingEmptySubsequences: false).map(String.init)
    switch parts[0] {
    case "key":
      for kind in [NSEvent.EventType.keyDown, .keyUp] {
        let event = NSEvent.keyEvent(with: kind, location: .zero, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil, characters: parts[1], charactersIgnoringModifiers: parts[1], isARepeat: false, keyCode: 0)!
        if kind == .keyDown { view.keyDown(with: event) } else { view.keyUp(with: event) }
      }
    case "picture":
      view.takeSnapshot(with: nil) { image, _ in
        let bitmap = NSBitmapImageRep(data: image!.tiffRepresentation!)!
        try! bitmap.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: parts[1]))
        say(["event": "picture"])
      }
    default: break
    }
  }
}

let app = NSApplication.shared
// No icon in the Dock, and it does not come to the front.
app.setActivationPolicy(.accessory)
let host = Host()
app.delegate = host
app.run()
