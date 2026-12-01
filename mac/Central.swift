// Central for macOS: a native window around the local Central server.
//
// The app starts the server through `bin/central start` (detached, so closing
// the window or quitting the app leaves terminals and agents running), then
// shows it in a WKWebView. Build with mac/build.sh.
import AppKit
import UserNotifications
import WebKit

let defaults = Bundle.main.infoDictionary ?? [:]
let centralRoot = (defaults["CentralRoot"] as? String) ?? (NSHomeDirectory() + "/src/central-cmd")
let nodePath = (defaults["CentralNode"] as? String) ?? "/usr/bin/env node"

final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, NSWindowDelegate, UNUserNotificationCenterDelegate {
  var window: NSWindow!
  var webView: WKWebView!
  var spinner: NSProgressIndicator!
  var status: NSTextField!

  func applicationDidFinishLaunching(_ note: Notification) {
    buildMenu()
    buildWindow()
    startServer()
    UNUserNotificationCenter.current().delegate = self
    // Ask up front, so macOS's permission prompt comes at launch, not with the first alert.
    UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in }
  }

  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
    if !flag { window.makeKeyAndOrderFront(nil) }
    return true
  }

  // Closing the window hides it; the server keeps running.
  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

  func windowShouldClose(_ sender: NSWindow) -> Bool {
    sender.orderOut(nil)
    return false
  }

  // MARK: window

  func buildWindow() {
    let config = WKWebViewConfiguration()
    config.applicationNameForUserAgent = "CentralApp/1.0"
    config.userContentController.add(self, name: "central")
    config.preferences.setValue(true, forKey: "developerExtrasEnabled")
    webView = WKWebView(frame: .zero, configuration: config)
    webView.navigationDelegate = self
    webView.uiDelegate = self
    webView.setValue(false, forKey: "drawsBackground")
    webView.allowsMagnification = true

    let frame = NSRect(x: 0, y: 0, width: 1360, height: 860)
    window = NSWindow(contentRect: frame, styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    window.title = "Central"
    window.titleVisibility = .hidden
    window.titlebarAppearsTransparent = true
    window.minSize = NSSize(width: 760, height: 520)
    window.backgroundColor = NSColor(name: nil) { appearance in
      appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
        ? NSColor(srgbRed: 0x12 / 255, green: 0x1A / 255, blue: 0x23 / 255, alpha: 1)
        : NSColor(srgbRed: 0xE8 / 255, green: 0xED / 255, blue: 0xEF / 255, alpha: 1)
    }
    window.delegate = self
    window.setFrameAutosaveName("CentralMain")
    if window.frame.origin == .zero { window.center() }

    let container = NSView()
    webView.translatesAutoresizingMaskIntoConstraints = false
    container.addSubview(webView)

    spinner = NSProgressIndicator()
    spinner.style = .spinning
    spinner.controlSize = .small
    spinner.translatesAutoresizingMaskIntoConstraints = false
    container.addSubview(spinner)
    status = NSTextField(labelWithString: "Starting Central…")
    status.textColor = .secondaryLabelColor
    status.font = .systemFont(ofSize: 13)
    status.alignment = .center
    status.lineBreakMode = .byWordWrapping
    status.maximumNumberOfLines = 4
    status.translatesAutoresizingMaskIntoConstraints = false
    container.addSubview(status)

    NSLayoutConstraint.activate([
      webView.leadingAnchor.constraint(equalTo: container.leadingAnchor),
      webView.trailingAnchor.constraint(equalTo: container.trailingAnchor),
      webView.topAnchor.constraint(equalTo: container.topAnchor),
      webView.bottomAnchor.constraint(equalTo: container.bottomAnchor),
      spinner.centerXAnchor.constraint(equalTo: container.centerXAnchor),
      spinner.centerYAnchor.constraint(equalTo: container.centerYAnchor, constant: -16),
      status.centerXAnchor.constraint(equalTo: container.centerXAnchor),
      status.topAnchor.constraint(equalTo: spinner.bottomAnchor, constant: 12),
      status.widthAnchor.constraint(lessThanOrEqualToConstant: 460),
    ])
    window.contentView = container
    spinner.startAnimation(nil)
    window.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
  }

  // MARK: server

  func startServer() {
    DispatchQueue.global(qos: .userInitiated).async {
      let launcher = centralRoot + "/bin/central"
      let p = Process()
      if nodePath.hasPrefix("/usr/bin/env") {
        // No recorded node: go through a login shell so the user's PATH applies.
        p.executableURL = URL(fileURLWithPath: "/bin/zsh")
        p.arguments = ["-lc", "exec node \"$0\" start --quiet --print-url", launcher]
      } else {
        p.executableURL = URL(fileURLWithPath: nodePath)
        p.arguments = [launcher, "start", "--quiet", "--print-url"]
      }
      var env = ProcessInfo.processInfo.environment
      let extra = ["/opt/homebrew/bin", "/usr/local/bin", NSHomeDirectory() + "/.local/bin", NSHomeDirectory() + "/go/bin"]
      env["PATH"] = (extra + [(env["PATH"] ?? "/usr/bin:/bin:/usr/sbin:/sbin")]).joined(separator: ":")
      p.environment = env
      let out = Pipe()
      let err = Pipe()
      p.standardOutput = out
      p.standardError = err
      do {
        try p.run()
      } catch {
        self.fail("Couldn't run the Central launcher at \(launcher): \(error.localizedDescription)")
        return
      }
      p.waitUntilExit()
      let text = String(data: out.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
      let errText = String(data: err.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
      guard p.terminationStatus == 0, let line = text.split(separator: "\n").last(where: { $0.hasPrefix("http") }), let url = URL(string: String(line)) else {
        self.fail("Central's server didn't start.\n\(errText.trimmingCharacters(in: .whitespacesAndNewlines))")
        return
      }
      DispatchQueue.main.async {
        self.webView.load(URLRequest(url: url))
      }
    }
  }

  func fail(_ message: String) {
    DispatchQueue.main.async {
      self.spinner.stopAnimation(nil)
      self.spinner.isHidden = true
      self.status.stringValue = message
    }
  }

  // MARK: web view

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    spinner.stopAnimation(nil)
    spinner.isHidden = true
    status.isHidden = true
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    fail("Couldn't load Central: \(error.localizedDescription)")
  }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    // The server may have been stopped; try to start it again.
    status.isHidden = false
    spinner.isHidden = false
    spinner.startAnimation(nil)
    status.stringValue = "Reconnecting to Central…"
    DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { self.startServer() }
  }

  // Keep Central in the window; send everything else to the default browser.
  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    if let url = action.request.url, let host = url.host, host != "127.0.0.1" && host != "localhost" {
      if ["http", "https"].contains(url.scheme?.lowercased() ?? "") { NSWorkspace.shared.open(url) }
      decisionHandler(.cancel)
      return
    }
    decisionHandler(.allow)
  }

  func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
    if let url = action.request.url, ["http", "https"].contains(url.scheme?.lowercased() ?? "") { NSWorkspace.shared.open(url) }
    return nil
  }

  func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
    let a = NSAlert()
    a.messageText = message
    a.beginSheetModal(for: window) { _ in completionHandler() }
  }

  func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
    let a = NSAlert()
    a.messageText = message
    a.addButton(withTitle: "OK")
    a.addButton(withTitle: "Cancel")
    a.beginSheetModal(for: window) { r in completionHandler(r == .alertFirstButtonReturn) }
  }

  func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
    let a = NSAlert()
    a.messageText = prompt
    let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 280, height: 24))
    field.stringValue = defaultText ?? ""
    a.accessoryView = field
    a.addButton(withTitle: "OK")
    a.addButton(withTitle: "Cancel")
    a.window.initialFirstResponder = field
    a.beginSheetModal(for: window) { r in completionHandler(r == .alertFirstButtonReturn ? field.stringValue : nil) }
  }

  func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
    let panel = NSOpenPanel()
    panel.allowsMultipleSelection = parameters.allowsMultipleSelection
    panel.canChooseDirectories = parameters.allowsDirectories
    panel.beginSheetModal(for: window) { r in completionHandler(r == .OK ? panel.urls : nil) }
  }

  // Messages from the page: {theme: "light"|"dark"} keeps the window chrome in step.
  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    guard let body = message.body as? [String: Any] else { return }
    if let theme = body["theme"] as? String {
      window.appearance = theme == "dark" ? NSAppearance(named: .darkAqua) : NSAppearance(named: .aqua)
    }
    if let badge = body["badge"] as? String {
      NSApp.dockTile.badgeLabel = badge.isEmpty ? nil : badge
    }
    if let n = body["notify"] as? [String: Any] {
      postNotification(id: n["id"] as? String ?? "", title: n["title"] as? String ?? "Central", body: n["body"] as? String ?? "")
    }
  }

  // MARK: notifications

  // A session needs you. Posted by the app (not the server's osascript) so it
  // carries Central's name and icon, and clicking it opens that session.
  func postNotification(id: String, title: String, body: String) {
    let center = UNUserNotificationCenter.current()
    center.requestAuthorization(options: [.alert, .sound]) { granted, error in
      guard granted else {
        if let error { NSLog("Central: notifications not allowed: \(error.localizedDescription)") }
        return
      }
      let content = UNMutableNotificationContent()
      content.title = title
      content.subtitle = "Central"
      content.body = body
      content.sound = UNNotificationSound(named: UNNotificationSoundName("Tink"))
      content.userInfo = ["sessionId": id]
      // One notification per session: a newer one replaces the old.
      let req = UNNotificationRequest(identifier: id.isEmpty ? UUID().uuidString : "session-\(id)", content: content, trigger: nil)
      center.add(req) { error in
        if let error { NSLog("Central: couldn't post a notification: \(error.localizedDescription)") }
      }
    }
  }

  // While Central is frontmost the page shows its own toast, so stay quiet.
  func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
    completionHandler([])
  }

  func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler completionHandler: @escaping () -> Void) {
    let id = response.notification.request.content.userInfo["sessionId"] as? String ?? ""
    DispatchQueue.main.async {
      self.window.makeKeyAndOrderFront(nil)
      NSApp.activate(ignoringOtherApps: true)
      // Percent-encoded, the id is safe inside a JS string literal.
      if let safe = id.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-_"))), !safe.isEmpty {
        self.webView.evaluateJavaScript("location.hash = '#/sessions/\(safe)'")
      }
      completionHandler()
    }
  }

  // MARK: menu

  @objc func reload() { webView.reload() }
  @objc func goHome() { webView.evaluateJavaScript("location.hash = '#/today'") }
  @objc func openInBrowser() {
    if let url = webView.url { NSWorkspace.shared.open(url) }
  }
  @objc func stopServer() {
    let a = NSAlert()
    a.messageText = "Stop the Central server and quit?"
    a.informativeText = "Every terminal closes, including Claude sessions running in them. You can resume those sessions later."
    a.addButton(withTitle: "Stop and Quit")
    a.addButton(withTitle: "Cancel")
    a.beginSheetModal(for: window) { r in
      guard r == .alertFirstButtonReturn else { return }
      self.webView.evaluateJavaScript("fetch('/api/shutdown', {method: 'POST'})") { _, _ in
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { NSApp.terminate(nil) }
      }
    }
  }
  @objc func zoomIn() { webView.pageZoom = min(2, webView.pageZoom + 0.1) }
  @objc func zoomOut() { webView.pageZoom = max(0.6, webView.pageZoom - 0.1) }
  @objc func zoomReset() { webView.pageZoom = 1 }

  func buildMenu() {
    let main = NSMenu()
    func item(_ title: String, _ action: Selector?, _ key: String = "", _ mods: NSEvent.ModifierFlags = .command, target: AnyObject? = nil) -> NSMenuItem {
      let i = NSMenuItem(title: title, action: action, keyEquivalent: key)
      i.keyEquivalentModifierMask = mods
      i.target = target
      return i
    }
    let appItem = NSMenuItem()
    let app = NSMenu()
    app.addItem(item("About Central", #selector(NSApplication.orderFrontStandardAboutPanel(_:)), ""))
    app.addItem(.separator())
    app.addItem(item("Hide Central", #selector(NSApplication.hide(_:)), "h"))
    app.addItem(item("Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]))
    app.addItem(.separator())
    app.addItem(item("Stop Server and Quit…", #selector(stopServer), "", target: self))
    app.addItem(item("Quit Central", #selector(NSApplication.terminate(_:)), "q"))
    appItem.submenu = app
    main.addItem(appItem)

    let editItem = NSMenuItem()
    let edit = NSMenu(title: "Edit")
    edit.addItem(item("Undo", Selector(("undo:")), "z"))
    edit.addItem(item("Redo", Selector(("redo:")), "z", [.command, .shift]))
    edit.addItem(.separator())
    edit.addItem(item("Cut", #selector(NSText.cut(_:)), "x"))
    edit.addItem(item("Copy", #selector(NSText.copy(_:)), "c"))
    edit.addItem(item("Paste", #selector(NSText.paste(_:)), "v"))
    edit.addItem(item("Select All", #selector(NSText.selectAll(_:)), "a"))
    editItem.submenu = edit
    main.addItem(editItem)

    let viewItem = NSMenuItem()
    let view = NSMenu(title: "View")
    view.addItem(item("Today", #selector(goHome), "0", target: self))
    view.addItem(item("Reload", #selector(reload), "r", target: self))
    view.addItem(.separator())
    view.addItem(item("Zoom In", #selector(zoomIn), "+", target: self))
    view.addItem(item("Zoom Out", #selector(zoomOut), "-", target: self))
    view.addItem(item("Actual Size", #selector(zoomReset), "", target: self))
    view.addItem(.separator())
    view.addItem(item("Open in Browser", #selector(openInBrowser), "o", [.command, .shift], target: self))
    view.addItem(item("Enter Full Screen", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control]))
    viewItem.submenu = view
    main.addItem(viewItem)

    let windowItem = NSMenuItem()
    let win = NSMenu(title: "Window")
    win.addItem(item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"))
    win.addItem(item("Zoom", #selector(NSWindow.performZoom(_:)), ""))
    win.addItem(item("Close", #selector(NSWindow.performClose(_:)), "w"))
    windowItem.submenu = win
    main.addItem(windowItem)
    NSApp.windowsMenu = win

    NSApp.mainMenu = main
  }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
