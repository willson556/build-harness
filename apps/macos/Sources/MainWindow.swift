import AppKit
import SwiftUI
import WebKit

/// The main window: build's page, or (when there is nothing to show yet) the app's own screen to set the server and sign in.
/// Closing it only hides it, so the page stays warm and opens instantly from the Dock, the menu-bar item or a notification.
@MainActor
final class MainWindow: WebWindow {
	let gate = GateModel()
	private var pendingHash: String?
	private var pageReady = false

	init() {
		let web = WebShell.shared.makeWebView()
		let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1320, height: 880), styleMask: [.titled, .closable, .miniaturizable, .resizable],
			backing: .buffered, defer: false)
		w.title = "Build"
		w.minSize = NSSize(width: 420, height: 360)
		w.isReleasedWhenClosed = false
		w.collectionBehavior.insert(.fullScreenPrimary)
		w.center()
		w.setFrameAutosaveName("BuildMain")
		super.init(web: web, window: w)
		Auth.shared.anchor = w
		gate.window = self
		show(page: false)
	}
	required init?(coder: NSCoder) { fatalError() }

	private lazy var gateView = NSHostingView(rootView: GateView(model: gate))
	private func show(page: Bool) {
		guard let w = window else { return }
		let v: NSView = page ? web : gateView
		if w.contentView !== v { w.contentView = v }
		if page { w.makeFirstResponder(web) }
	}

	func show() { showWindow(nil); window?.makeKeyAndOrderFront(nil); NSApp.activate(ignoringOtherApps: true) }
	func windowShouldClose(_ sender: NSWindow) -> Bool { sender.orderOut(nil); return false }

	/// First launch, a server change, or Retry.
	func start() {
		pageReady = false
		guard let base = Prefs.serverURL else { gate.screen = .setup; show(page: false); return }
		gate.screen = .loading
		Task {
			await Auth.shared.restore(base: base)
			var r = URLRequest(url: pendingHash.flatMap { URL(string: base.absoluteString + "/" + $0) } ?? base)
			r.cachePolicy = .useProtocolCachePolicy
			pendingHash = nil
			web.load(r)
		}
	}

	override func loaded() {
		guard web.url?.host?.lowercased() == Prefs.serverURL?.host?.lowercased() else { return }
		pageReady = true
		gate.screen = .none
		show(page: true)
		if let h = pendingHash { pendingHash = nil; go(hash: h) }
		(NSApp.delegate as? AppDelegate)?.signedInChanged()
	}
	override func loadFailed(_ why: String) {
		if pageReady { return } // a later navigation failing leaves the page as it is
		gate.screen = .error(why); show(page: false)
	}
	override func needsSignIn() {
		pageReady = false
		gate.screen = .signIn(nil); show(page: false); show()
	}

	/// Open a link from a notification, the menu-bar list or buildapp://: `/#/s/<id>`, `#/s/<id>` or buildapp://s/<id>.
	func open(link: String) {
		var h = link
		if let u = URL(string: link), u.scheme == "buildapp" { h = "#/" + [u.host ?? "", u.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))].filter { !$0.isEmpty }.joined(separator: "/") }
		if let i = h.firstIndex(of: "#") { h = String(h[i...]) } else { return }
		show()
		if pageReady { go(hash: h) } else { pendingHash = h; if case .loading = gate.screen {} else { start() } }
	}
	private func go(hash h: String) {
		let id = h.hasPrefix("#/s/") ? String(h.dropFirst(4)).components(separatedBy: CharacterSet(charactersIn: "/?")).first ?? "" : ""
		let js = id.range(of: "^[0-9a-fA-F-]{36}$", options: .regularExpression) != nil
			? "window.buildNative && window.buildNative.open ? window.buildNative.open({id: '\(id)'}) : (location.hash = '#/s/\(id)')"
			: "location.hash = \(String(data: try! JSONSerialization.data(withJSONObject: [h]), encoding: .utf8)!.dropFirst().dropLast())"
		web.evaluateJavaScript(js, completionHandler: nil)
	}

	/// Settings → Switch to this server: forget the old one (its cookies and Keychain item) and start over on the new one.
	func switchServer(to typed: String) async {
		if let old = Prefs.serverURL { await Auth.shared.signOut(base: old) }
		Prefs.server = typed
		web.loadHTMLString("", baseURL: nil)
		(NSApp.delegate as? AppDelegate)?.signedInChanged()
		start(); show()
	}
	func signOut() async {
		guard let base = Prefs.serverURL else { return }
		await Auth.shared.signOut(base: base)
		web.loadHTMLString("", baseURL: nil)
		(NSApp.delegate as? AppDelegate)?.signedInChanged()
		start()
	}

	/// The page's process memory (Settings shows it; MemoryWatch may reload a hidden page past the limit)
	var footprint: UInt64? { Footprint.pid(of: web).flatMap(Footprint.bytes) }
	var hidden: Bool { !(window?.isVisible ?? false) || (window?.isMiniaturized ?? false) }
}

/// The app's own screen in the main window, before the page can show.
@MainActor
final class GateModel: ObservableObject {
	enum Screen: Equatable { case none, loading, setup, signIn(String?), error(String) }
	@Published var screen: Screen = .loading
	@Published var typed = Prefs.server.isEmpty ? "" : Prefs.server
	@Published var busy = false
	weak var window: MainWindow?

	func signIn() {
		guard let base = Prefs.serverURL else { screen = .setup; return }
		busy = true
		Task {
			defer { busy = false }
			do { try await Auth.shared.signIn(base: base); window?.start() }
			catch { screen = .signIn((error as? AppError)?.message ?? error.localizedDescription) }
		}
	}
	func useTyped() {
		guard let u = ServerAddress.normalize(typed) else { screen = .error("That is not a server address."); return }
		busy = true
		Task {
			defer { busy = false }
			do {
				let k = try await ServerAddress.probe(u)
				switch k {
				case .locked, .refused: screen = .error(ServerAddress.describe(k, host: u.host ?? u.absoluteString)); return
				default: break
				}
				await window?.switchServer(to: u.absoluteString)
			} catch { screen = .error((error as? AppError)?.message ?? error.localizedDescription) }
		}
	}
}

struct GateView: View {
	@ObservedObject var model: GateModel
	var body: some View {
		VStack(spacing: 18) {
			Image(nsImage: NSApp.applicationIconImage).resizable().frame(width: 96, height: 96)
			switch model.screen {
			case .none, .loading:
				ProgressView().controlSize(.small)
				Text("Opening \(Prefs.serverLabel)…").foregroundStyle(.secondary)
			case .setup:
				Text("Which build server?").font(.title2.weight(.semibold))
				Text("The address you open build at in a browser.").foregroundStyle(.secondary)
				server
			case .signIn(let why):
				Text("Sign in to \(Prefs.serverLabel)").font(.title2.weight(.semibold))
				Text("Build sits behind a sign-in. It opens in a Safari sheet, so an existing Google sign-in is reused.").foregroundStyle(.secondary)
					.multilineTextAlignment(.center).frame(maxWidth: 420)
				if let why { Text(why).foregroundStyle(.red).multilineTextAlignment(.center).frame(maxWidth: 420) }
				Button(model.busy ? "Signing in…" : "Sign in with Google") { model.signIn() }.keyboardShortcut(.defaultAction).disabled(model.busy).controlSize(.large)
				DisclosureGroup("Another server") { server.padding(.top, 8) }.frame(maxWidth: 420)
			case .error(let why):
				Text("Build did not open").font(.title2.weight(.semibold))
				Text(why).foregroundStyle(.secondary).multilineTextAlignment(.center).frame(maxWidth: 460)
				HStack {
					Button("Try again") { model.window?.start() }.keyboardShortcut(.defaultAction)
					Button("Sign in…") { model.screen = .signIn(nil) }
				}
				DisclosureGroup("Another server") { server.padding(.top, 8) }.frame(maxWidth: 420)
			}
		}
		.padding(40).frame(maxWidth: .infinity, maxHeight: .infinity)
	}
	private var server: some View {
		HStack {
			TextField("https://build.example.com", text: $model.typed).textFieldStyle(.roundedBorder).frame(width: 300).onSubmit { model.useTyped() }
			Button(model.busy ? "Checking…" : "Use this server") { model.useTyped() }.disabled(model.busy || model.typed.trimmingCharacters(in: .whitespaces).isEmpty)
		}
	}
}
