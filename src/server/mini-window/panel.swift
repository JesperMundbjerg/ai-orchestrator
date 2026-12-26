// The office's small window on the Mac: a panel without a bar that floats over every app and desktop, never takes the
// keyboard, and shows one page of the office's. The office (mini-window.ts) compiles, starts and ends it and decides
// everything; this only does what it is told, in lines of JSON on stdin, and says what the founder did, on stdout.
//   small-window screen|offscreen <page address> <lock file>
// It asks macOS for no permission. "offscreen" is for tests: invisible, far off every screen, and no other app is touched.

import AppKit
import WebKit

let args = CommandLine.arguments
if args.count != 4 || !["screen", "offscreen"].contains(args[1]) || URL(string: args[2]) == nil { exit(2) }
let page = URL(string: args[2])!
let onScreen = args[1] == "screen"
let size = NSSize(width: 300, height: 110)

func say(_ what: String, _ more: [String: Any] = [:]) {
  var line = more
  line["say"] = what
  guard let data = try? JSONSerialization.data(withJSONObject: line) else { return }
  FileHandle.standardOutput.write(data + Data([10]))
}

// Never two: the one before it, whose office just ended, has a moment to go.
let lock = open(args[3], O_CREAT | O_RDWR | O_CLOEXEC, 0o600)
var tries = 0
while flock(lock, LOCK_EX | LOCK_NB) != 0 {
  tries += 1
  if tries > 50 { FileHandle.standardError.write(Data("another small window is still open\n".utf8)); exit(3) }
  usleep(100_000)
}

final class Web: WKWebView {
  // The first press counts, whatever app is in front.
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override func willOpenMenu(_ menu: NSMenu, with event: NSEvent) { menu.removeAllItems() }
}

final class Panel: NSPanel {
  var onDrag: () -> Void = {}
  private var held = false
  override var canBecomeKey: Bool { false }
  override var canBecomeMain: Bool { false }
  /// A press waits until it is a click, which goes to the page, or a drag, which moves the window.
  override func sendEvent(_ press: NSEvent) {
    guard press.type == .leftMouseDown, !held else { return super.sendEvent(press) }
    held = true
    defer { held = false }
    while let next = nextEvent(matching: [.leftMouseDragged, .leftMouseUp], until: Date(timeIntervalSinceNow: 30), inMode: .eventTracking, dequeue: true) {
      if next.type == .leftMouseUp { super.sendEvent(press); super.sendEvent(next); return }
      let (a, b) = (press.locationInWindow, next.locationInWindow)
      if hypot(b.x - a.x, b.y - a.y) > 4 { onDrag(); performDrag(with: press); return }
    }
  }
}

/// The page hears nothing of a pointer over a window without the keyboard, so the window tells it.
final class Hover: NSView {
  var onHover: (Bool) -> Void = { _ in }
  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    trackingAreas.forEach(removeTrackingArea)
    addTrackingArea(NSTrackingArea(rect: bounds, options: [.mouseEnteredAndExited, .activeAlways], owner: self))
  }
  override func mouseEntered(with event: NSEvent) { onHover(true) }
  override func mouseExited(with event: NSEvent) { onHover(false) }
}

final class App: NSObject, NSApplicationDelegate, WKScriptMessageHandler, WKNavigationDelegate, NSWindowDelegate {
  private var panel: Panel!
  private var web: Web!
  private var ready = false
  private var dragged = false
  private var settle: DispatchWorkItem?
  /// The browser the office is in: the app in front while the founder is on the office page.
  private var browser: NSRunningApplication?
  private var input = Data()
  /// Hidden, macOS would slow it down (App Nap) and it would come back late. The Mac may still sleep.
  private let awake = ProcessInfo.processInfo.beginActivity(options: .userInitiatedAllowingIdleSystemSleep, reason: "Shows what waits when the office page is left")

  func applicationDidFinishLaunching(_ note: Notification) {
    panel = Panel(contentRect: NSRect(origin: NSPoint(x: -30000, y: -30000), size: size), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    panel.isFloatingPanel = true
    panel.level = .floating
    panel.hidesOnDeactivate = false
    panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
    panel.isOpaque = false
    panel.backgroundColor = .clear
    panel.hasShadow = onScreen
    panel.isReleasedWhenClosed = false
    panel.delegate = self
    panel.onDrag = { [weak self] in self?.dragged = true }
    if !onScreen { panel.alphaValue = 0 }

    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    // Hidden, it goes on listening to the office, so it is right the moment it shows.
    config.preferences.inactiveSchedulingPolicy = .none
    config.userContentController.add(self, name: "office")
    let hover = Hover(frame: NSRect(origin: .zero, size: size))
    web = Web(frame: hover.bounds, configuration: config)
    web.navigationDelegate = self
    web.underPageBackgroundColor = .clear
    web.setValue(false, forKey: "drawsBackground")
    hover.addSubview(web)
    hover.onHover = { [weak self] over in self?.event(over ? "mini-over" : "mini-out") }
    panel.contentView = hover
    load()

    NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main) { [weak self] _ in self?.screens() }
    screens()
    FileHandle.standardInput.readabilityHandler = { [weak self] handle in
      let data = handle.availableData
      // The office is gone, however it went: so is this.
      if data.isEmpty { exit(0) }
      DispatchQueue.main.async { self?.hear(data) }
    }
  }

  // MARK: What the office says

  private func hear(_ data: Data) {
    input.append(data)
    while let end = input.firstIndex(of: 10) {
      let line = input[input.startIndex..<end]
      input = Data(input[input.index(after: end)...])
      if let said = (try? JSONSerialization.jsonObject(with: Data(line))) as? [String: Any] { act(said) }
    }
  }

  private func act(_ said: [String: Any]) {
    switch said["do"] as? String {
    case "show":
      panel.orderFrontRegardless()
      panel.invalidateShadow()
      if !onScreen { say("log", ["text": "shown"]) }
    case "hide":
      panel.orderOut(nil)
      event("mini-looked")
      here()
      if !onScreen { say("log", ["text": "hidden"]) }
    case "here": here()
    case "place":
      guard onScreen, let x = said["x"] as? Double, let y = said["y"] as? Double else { return }
      dragged = false
      panel.setFrameOrigin(NSPoint(x: x, y: y))
    case "front":
      guard onScreen else { return say("log", ["text": "would bring the browser forward"]) }
      if let app = running() { app.activate(options: []) }
    case "tab":
      guard let text = said["url"] as? String, let url = URL(string: text), url.host == page.host, url.port == page.port, url.scheme == page.scheme else { return }
      guard onScreen else { return say("log", ["text": "would open \(text)"]) }
      let options = NSWorkspace.OpenConfiguration()
      options.activates = true
      if let at = running()?.bundleURL { NSWorkspace.shared.open([url], withApplicationAt: at, configuration: options) } else { NSWorkspace.shared.open(url, configuration: options) }
    default: break
    }
  }

  private func isBrowser(_ app: NSRunningApplication) -> Bool {
    app.activationPolicy == .regular && app.bundleURL.map { NSWorkspace.shared.urlsForApplications(toOpen: page).map(\.standardizedFileURL).contains($0.standardizedFileURL) } == true
  }

  private func here() {
    if let app = NSWorkspace.shared.frontmostApplication, app.processIdentifier != browser?.processIdentifier, isBrowser(app) { browser = app }
  }

  /// The browser the founder had the office in, else the one that opens links here, when it runs.
  private func running() -> NSRunningApplication? {
    if let browser, !browser.isTerminated { return browser }
    guard let id = NSWorkspace.shared.urlForApplication(toOpen: page).flatMap({ Bundle(url: $0)?.bundleIdentifier }) else { return nil }
    return NSRunningApplication.runningApplications(withBundleIdentifier: id).first { $0.activationPolicy == .regular }
  }

  // MARK: What the founder does

  func windowDidMove(_ note: Notification) {
    guard dragged else { return }
    settle?.cancel()
    let done = DispatchWorkItem { [weak self] in
      guard let self else { return }
      // Still held: a pause in the drag is not the end of it.
      if NSEvent.pressedMouseButtons & 1 == 1 { return self.windowDidMove(note) }
      self.dragged = false
      say("moved", ["x": self.panel.frame.minX, "y": self.panel.frame.minY])
    }
    settle = done
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.3, execute: done)
  }

  private func screens() {
    say("screens", ["screens": NSScreen.screens.enumerated().map { index, screen -> [String: Any] in
      let area = screen.visibleFrame
      let number = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? CGDirectDisplayID ?? 0
      let id = CGDisplayCreateUUIDFromDisplayID(number).map { CFUUIDCreateString(nil, $0.takeRetainedValue()) as String } ?? "screen-\(number)"
      return ["id": id, "main": index == 0, "x": area.minX, "y": area.minY, "w": area.width, "h": area.height]
    }])
  }

  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    guard message.frameInfo.isMainFrame, let said = message.body as? [String: Any] else { return }
    switch said["say"] as? String {
    case "ready": if !ready { ready = true; say("ready") }
    case "open": say("open", ["kind": said["kind"] ?? "", "id": said["id"] ?? ""])
    case "off": say("off")
    default: break
    }
  }

  // MARK: The page: the office's own, and nothing else

  private func load() { web.load(URLRequest(url: page, cachePolicy: .reloadIgnoringLocalCacheData)) }
  private func event(_ name: String) { web.evaluateJavaScript("dispatchEvent(new Event('\(name)'))") }
  private func again() { DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in self?.load() } }

  func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
    decisionHandler(action.targetFrame?.isMainFrame == true && action.request.url == page ? .allow : .cancel)
  }
  func webView(_ view: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping @MainActor (WKNavigationResponsePolicy) -> Void) {
    let ok = (response.response as? HTTPURLResponse)?.statusCode == 200
    decisionHandler(ok ? .allow : .cancel)
  }
  func webView(_ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { again() }
  func webViewWebContentProcessDidTerminate(_ view: WKWebView) { load() }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let delegate = App()
app.delegate = delegate
app.run()
