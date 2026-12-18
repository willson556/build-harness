import AppKit
import ServiceManagement
import SwiftUI

/// The app's own Settings (⌘,): the server (docs/features/native-apps-server.md rules), sign-in, the Quick thought key, the Dock badge,
/// launch at login, the page's memory, updates. build's own settings stay in the page (⌃,).
@MainActor
final class SettingsModel: ObservableObject {
	@Published var typed = Prefs.server
	@Published var check = ""
	@Published var busy = false
	@Published var hotKeyText = Prefs.hotKey.text
	@Published var hotKeyOn = Prefs.hotKeyOn { didSet { Prefs.hotKeyOn = hotKeyOn; app?.registerHotKey() } }
	@Published var hotKeyProblem = ""
	@Published var recording = false
	@Published var badgeUnread = Prefs.badgeUnread { didSet { Prefs.badgeUnread = badgeUnread; Task { await app?.status.poll() } } }
	@Published var atLogin = SMAppService.mainApp.status == .enabled
	@Published var loginProblem = ""
	@Published var memory = ""
	@Published var memoryReload = Prefs.memoryReload { didSet { Prefs.memoryReload = memoryReload } }
	@Published var autoUpdate = true { didSet { app?.updater.automatic = autoUpdate } }
	private var monitor: Any?
	var app: AppDelegate? { NSApp.delegate as? AppDelegate }

	func refresh() {
		typed = Prefs.server
		hotKeyText = Prefs.hotKey.text
		atLogin = SMAppService.mainApp.status == .enabled
		memory = Footprint.text(app?.main.footprint)
		autoUpdate = app?.updater.automatic ?? false
		hotKeyProblem = app?.hotKeyFailed == true ? "Another app already uses \(Prefs.hotKey.text). Pick another key." : ""
	}

	var differs: Bool { !ServerAddress.same(typed, Prefs.server) }
	func checkServer() {
		guard let u = ServerAddress.normalize(typed) else { check = "That is not a server address."; return }
		busy = true; check = "Checking…"
		Task {
			defer { busy = false }
			do { check = ServerAddress.describe(try await ServerAddress.probe(u), host: u.host ?? typed) } catch { check = (error as? AppError)?.message ?? error.localizedDescription }
		}
	}
	func switchServer() {
		guard let u = ServerAddress.normalize(typed) else { check = "That is not a server address."; return }
		Task { await app?.main.switchServer(to: u.absoluteString); typed = Prefs.server; check = "" }
	}
	func signOut() { Task { await app?.main.signOut() } }

	func record() {
		recording = true
		app?.hotKey?.unregister()
		monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] e in
			guard let self else { return e }
			if e.keyCode == 53 && e.modifierFlags.intersection([.control, .option, .command]).isEmpty { self.stop(); return nil } // Esc: keep the old one
			let mods = HotKey.carbon(e.modifierFlags.intersection(.deviceIndependentFlagsMask))
			guard e.modifierFlags.intersection([.control, .option, .command]).isEmpty == false else { NSSound.beep(); return nil } // needs ⌃, ⌥ or ⌘
			Prefs.hotKey = HotKey.Combo(keyCode: UInt32(e.keyCode), mods: mods, label: HotKey.label(for: e))
			self.stop()
			return nil
		}
	}
	private func stop() {
		if let monitor { NSEvent.removeMonitor(monitor) }
		monitor = nil; recording = false
		app?.registerHotKey()
		refresh()
	}
	func resetHotKey() { Prefs.hotKey = .defaultCombo; app?.registerHotKey(); refresh() }

	func setLogin(_ on: Bool) {
		do { if on { try SMAppService.mainApp.register() } else { try SMAppService.mainApp.unregister() }; loginProblem = "" }
		catch { loginProblem = error.localizedDescription }
		atLogin = SMAppService.mainApp.status == .enabled
		if SMAppService.mainApp.status == .requiresApproval { loginProblem = "Allow it in System Settings → General → Login Items." }
	}
}

struct SettingsView: View {
	@ObservedObject var m: SettingsModel
	var body: some View {
		Form {
			Section("Server") {
				TextField("Address", text: $m.typed).onSubmit { m.checkServer() }
				HStack {
					Button("Check this server") { m.checkServer() }.disabled(m.busy)
					if !Prefs.defaultServer.isEmpty && !ServerAddress.same(m.typed, Prefs.defaultServer) { Button("Use the default") { m.typed = Prefs.defaultServer } }
					Spacer()
					if m.differs { Button("Switch to this server") { m.switchServer() }.keyboardShortcut(.defaultAction) }
				}
				if !m.check.isEmpty { Text(m.check).font(.callout).foregroundStyle(.secondary) }
				HStack { Text("Signed in to \(Prefs.serverLabel) in this app."); Spacer(); Button("Sign out") { m.signOut() } }.font(.callout)
			}
			Section("Quick thought") {
				Toggle("A key that opens Quick thought from any app", isOn: $m.hotKeyOn)
				HStack {
					Text(m.recording ? "Press the new key… (Esc keeps the old one)" : m.hotKeyText).font(.body.monospaced())
					Spacer()
					Button(m.recording ? "Recording…" : "Change…") { m.record() }.disabled(m.recording || !m.hotKeyOn)
					Button("Default") { m.resetHotKey() }.disabled(m.recording || Prefs.hotKey == .defaultCombo)
				}
				if !m.hotKeyProblem.isEmpty { Text(m.hotKeyProblem).font(.callout).foregroundStyle(.red) }
			}
			Section("Dock and menu bar") {
				Toggle("The Dock badge counts unread chats too (not only chats that need you)", isOn: $m.badgeUnread)
				Toggle("Open Build at login", isOn: Binding(get: { m.atLogin }, set: { m.setLogin($0) }))
				if !m.loginProblem.isEmpty { Text(m.loginProblem).font(.callout).foregroundStyle(.secondary) }
			}
			Section("Memory") {
				Text("The page uses \(m.memory) now.").font(.callout)
				Toggle("Reload the page while its window is closed once it uses more than \(Int(Prefs.memoryLimitGB)) GB", isOn: $m.memoryReload)
			}
			Section("Updates") {
				Toggle("Install updates automatically", isOn: $m.autoUpdate).disabled(!(m.app?.updater.available ?? false))
				HStack {
					Text("Version \(Prefs.version)").foregroundStyle(.secondary)
					Spacer()
					Button("Check now") { m.app?.updater.check() }.disabled(!(m.app?.updater.available ?? false))
				}
				if !(m.app?.updater.available ?? false) { Text("This build has no update key, so it does not update itself.").font(.callout).foregroundStyle(.secondary) }
			}
		}
		.formStyle(.grouped)
		.frame(width: 560)
		.fixedSize(horizontal: false, vertical: true)
		.onAppear { m.refresh() }
	}
}

@MainActor
final class SettingsWindow: NSWindowController {
	let model = SettingsModel()
	init() {
		let w = NSWindow(contentViewController: NSHostingController(rootView: SettingsView(m: model)))
		w.title = "Build Settings"
		w.styleMask = [.titled, .closable]
		w.isReleasedWhenClosed = false
		w.tabbingMode = .disallowed
		super.init(window: w)
	}
	required init?(coder: NSCoder) { fatalError() }
	func present() { model.refresh(); window?.center(); showWindow(nil); window?.makeKeyAndOrderFront(nil); NSApp.activate(ignoringOtherApps: true) }
}
