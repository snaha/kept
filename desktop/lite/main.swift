import AppKit
import WebKit

// Standalone player experiment. No Electron IPC, Node plugins or desktop profile.
final class Player: NSObject, NSApplicationDelegate, WKNavigationDelegate {
    private let engine = Process()
    private let lifetime = Pipe()
    private var window: NSWindow?
    private var origin: URL?
    private let secret = UUID().uuidString
    private var quitting = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        let picker = NSOpenPanel()
        picker.canChooseDirectories = true
        picker.canChooseFiles = false
        picker.prompt = "Open Music Folder"
        let folder: URL
        if let argument = CommandLine.arguments.dropFirst().first, argument.hasPrefix("/") {
            folder = URL(fileURLWithPath: argument)
        } else if picker.runModal() == .OK, let url = picker.url {
            folder = url
        } else {
            NSApp.terminate(nil)
            return
        }
        let resources = Bundle.main.resourceURL!
        let storage = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Kept Lite Prototype")
        let pipe = Pipe()
        engine.executableURL = resources.appendingPathComponent("kept-engine")
        engine.standardOutput = pipe
        engine.standardInput = lifetime
        engine.environment = [
            "KEPT_LITE_PIPE": "1", "ND_MUSICFOLDER": folder.path, "ND_DATAFOLDER": storage.path,
            "ND_PORT": "0", "ND_DEVAUTOCREATEADMINPASSWORD": secret,
            "KEPT_WEB": resources.appendingPathComponent("web").path, "KEPT_AUDIO": "native"
        ]
        engine.terminationHandler = { _ in
            DispatchQueue.main.async { self.fail("The native music player stopped.") }
        }
        do { try engine.run() } catch {
            fail(error.localizedDescription)
            return
        }
        DispatchQueue.global().async {
            let data = pipe.fileHandleForReading.availableData
            DispatchQueue.main.async { self.open(data) }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 15) {
            if self.window == nil { self.fail("The native music player did not start.") }
        }
    }

    private func open(_ data: Data) {
        guard !quitting, let line = String(data: data, encoding: .utf8),
              let address = line.split(separator: " ").last,
              let url = URL(string: address.trimmingCharacters(in: .whitespacesAndNewlines)),
              url.scheme == "http", url.host == "127.0.0.1", url.port != nil else {
            fail("Could not connect to Kept.")
            return
        }
        origin = url
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let view = WKWebView(frame: .zero, configuration: config)
        #if KEPT_HIGH_REFRESH
        keptConfigureRefresh(view)
        #endif
        view.navigationDelegate = self
        let frame = NSRect(x: 0, y: 0, width: 1100, height: 740)
        let main = NSWindow(contentRect: frame, styleMask: [.titled, .closable, .resizable, .miniaturizable],
                            backing: .buffered, defer: false)
        main.title = "Kept Lite"
        main.isReleasedWhenClosed = false
        main.contentView = view
        main.center()
        main.makeKeyAndOrderFront(nil)
        window = main
        let login = url.absoluteString + "/#s=" + url.absoluteString + "&u=admin&p=" + secret
        view.load(URLRequest(url: URL(string: login)!))
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url, let host = origin,
              url.scheme == host.scheme, url.host == host.host, url.port == host.port else {
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    private func fail(_ message: String) {
        guard !quitting else { return }
        quitting = true
        let alert = NSAlert()
        alert.messageText = message
        alert.runModal()
        NSApp.terminate(nil)
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    func applicationWillTerminate(_ notification: Notification) {
        quitting = true
        if engine.isRunning { engine.terminate() }
    }
}

let app = NSApplication.shared
let player = Player()
app.delegate = player
app.setActivationPolicy(.regular)
let menu = NSMenu()
let item = menu.addItem(withTitle: "Kept Lite", action: nil, keyEquivalent: "")
item.submenu = NSMenu()
item.submenu?.addItem(withTitle: "Quit Kept Lite", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
app.mainMenu = menu
app.run()
