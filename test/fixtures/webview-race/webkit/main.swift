// The smallest host of a WKWebView: `webview-host <url> <width> <height>`.
// It answers on its output with lines of JSON and takes commands on its input: `key <letter>`, `picture <file>`,
// `press <letter>` (a key whose times count), `clock` (compares the clock of the page with this one) and `times`.
import AppKit
import WebKit

func say(_ values: [String: Any]) {
  let data = try! JSONSerialization.data(withJSONObject: values)
  FileHandle.standardOutput.write(data + Data("\n".utf8))
}
func milliseconds() -> Double { Date().timeIntervalSince1970 * 1000 }
/// The clock of the comparison, which stands still while the Mac sleeps.
func uptime() -> Double { Double(clock_gettime_nsec_np(CLOCK_UPTIME_RAW)) / 1e6 }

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
  /// When each key of `press` went in, and when WebKit said that the picture after it was on its way.
  var keys: [[Double]] = []
  /// The colour of the square of 32 pixels in the layers of each of these pictures.
  var colours: [String] = []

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
    afterNextPicture { say(["event": "presented", "time": milliseconds()]) }
  }

  func afterNextPicture(_ act: @escaping @convention(block) () -> Void) {
    let update = Selector(("_doAfterNextPresentationUpdate:"))
    if view.responds(to: update) { view.perform(update, with: act) }
  }

  func colour(_ layer: CALayer) -> String? {
    if layer.bounds.size == CGSize(width: 32, height: 32), let parts = layer.backgroundColor?.components, parts.count == 4 {
      return "#" + parts.prefix(3).map { String(format: "%02x", Int(($0 * 255).rounded())) }.joined()
    }
    return (layer.sublayers ?? []).lazy.compactMap(self.colour).first
  }

  func press(_ text: String) {
    for kind in [NSEvent.EventType.keyDown, .keyUp] {
      let event = NSEvent.keyEvent(with: kind, location: .zero, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil, characters: text, charactersIgnoringModifiers: text, isARepeat: false, keyCode: 0)!
      if kind == .keyDown { view.keyDown(with: event) } else { view.keyUp(with: event) }
    }
  }

  /// Asks the page for its time again and again, and keeps the answer that came fastest.
  func compareClocks(_ left: Int, _ best: [String: Double]) {
    if left == 0 { return say(["event": "clock"].merging(best) { $1 }) }
    let start = uptime()
    view.evaluateJavaScript("performance.now()") { page, _ in
      let end = uptime()
      let error = (end - start) / 2
      self.compareClocks(left - 1, error < best["error"]! ? ["page": page as! Double, "script": (start + end) / 2, "error": error] : best)
    }
  }

  func obey(_ line: String) {
    let parts = line.split(separator: " ", maxSplits: 1, omittingEmptySubsequences: false).map(String.init)
    switch parts[0] {
    case "key": press(parts[1])
    case "press":
      let index = keys.count
      keys.append([uptime()])
      press(parts[1])
      // The page hears of this after the key, so the next picture is the one with the change.
      afterNextPicture {
        self.keys[index].append(uptime())
        self.colours.append(self.colour(self.view.layer!) ?? "")
      }
    case "clock": compareClocks(100, ["error": .infinity])
    case "times": say(["event": "times", "keys": keys, "colours": colours])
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
