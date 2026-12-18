import AppKit
import UserNotifications

/// build's Mac app (Ben, 2026-12-17: "make build a macos desktop app"; docs/features/macos-app.md). A native shell around build's page:
/// the main window, tabless pop-ups, the menu bar, the menu-bar item and Dock badge, Apple Push, the global Quick thought key, Sparkle.
@main
@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
	static func main() {
		let app = NSApplication.shared
		let d = AppDelegate()
		app.delegate = d
		app.setActivationPolicy(.regular)
		app.run()
	}

	private(set) var main: MainWindow!
	let status = StatusMenu()
	let updater = Updater()
	private(set) var hotKey: HotKey?
	private(set) var hotKeyFailed = false
	private lazy var settings = SettingsWindow()
	private var memoryTimer: Timer?

	func applicationDidFinishLaunching(_ n: Notification) {
		MainMenu.install()
		main = MainWindow()
		Push.shared.report = { [weak self] o in
			guard let data = try? JSONSerialization.data(withJSONObject: o), let j = String(data: data, encoding: .utf8) else { return }
			self?.main.web.evaluateJavaScript("window.buildNative && window.buildNative.push && window.buildNative.push(\(j))", completionHandler: nil)
		}
		Push.shared.open = { [weak self] link in self?.main.open(link: link) }
		Push.shared.widget = { [weak self] w in self?.status.apply(w) }
		Push.shared.activate()
		main.show()
		main.start()
		status.install()
		registerHotKey()
		updater.start()
		memoryTimer = Timer.scheduledTimer(withTimeInterval: 60, repeats: true) { _ in Task { @MainActor in self.memoryCheck() } }
	}

	func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
		if !hasVisibleWindows { main.show() }
		return true
	}
	func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }
	func applicationDockMenu(_ sender: NSApplication) -> NSMenu? {
		let m = NSMenu()
		status.fill(m, actions: false)
		m.addItem(.separator())
		let qt = NSMenuItem(title: "Quick Thought…", action: #selector(quickThought(_:)), keyEquivalent: ""); qt.target = self
		m.addItem(qt)
		return m
	}
	func application(_ application: NSApplication, didRegisterForRemoteNotificationsWithDeviceToken t: Data) { Push.shared.registered(t) }
	func application(_ application: NSApplication, didFailToRegisterForRemoteNotificationsWithError e: Error) { Push.shared.failed(e) }
	func application(_ application: NSApplication, didReceiveRemoteNotification info: [String: Any]) { Push.shared.background(info) }
	func application(_ application: NSApplication, open urls: [URL]) { for u in urls where u.scheme == "buildapp" { main.open(link: u.absoluteString) } }

	func registerHotKey() {
		hotKey?.unregister(); hotKey = nil; hotKeyFailed = false
		guard Prefs.hotKeyOn else { return }
		hotKey = HotKey(Prefs.hotKey) { MainActor.assumeIsolated { QuickThought.shared.toggle() } }
		hotKeyFailed = hotKey == nil
		MainMenu.install() // the File menu shows the key
	}

	/// the page loaded, or the server or sign-in changed: refresh what depends on the cookie
	func signedInChanged() {
		Task { await status.poll(); await updater.refreshHeaders(); await Push.shared.refresh(register: true) }
	}

	private func memoryCheck() {
		guard Prefs.memoryReload, main.hidden, let b = main.footprint, Double(b) > Prefs.memoryLimitGB * 1_073_741_824 else { return }
		NSLog("build: page uses \(Footprint.text(b)) while hidden: reloading")
		main.web.reload()
	}

	@objc func quickThought(_ sender: Any?) { QuickThought.shared.show() }
	@objc func showMain(_ sender: Any?) { main.show() }
	@objc func showSettings(_ sender: Any?) { settings.present() }
	@objc func checkForUpdates(_ sender: Any?) { updater.check() }
}
