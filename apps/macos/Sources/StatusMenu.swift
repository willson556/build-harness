import AppKit

/// The menu-bar item and the Dock badge (Ben, 2026-12-17: Dock + menu bar). Both come from build's widget snapshot (GET /api/widget,
/// lib/widget.mjs: the sidebar's own list, pinned then recent, each chat need | run | unread | idle, and `all` counts over every chat),
/// read every 20 s while signed in and taken from the quiet background pushes build sends when the list changes.
/// - The icon: idle, working (some chat runs), unread, or needs you (a question card or an approval waits).
/// - The menu: chats that need you, then pinned, then recent; Quick thought; Open Build; Settings; updates; Quit.
/// - The Dock badge: chats that need you (plus unread ones, a Settings choice), the number build's own badge uses.
@MainActor
final class StatusMenu: NSObject, NSMenuDelegate {
	struct Row { let id, title, project, state: String; let pinned: Bool }
	private(set) var rows: [Row] = []
	private(set) var counts: [String: Int] = [:]
	private var item: NSStatusItem?
	private var timer: Timer?
	private var signedOut = false

	func install() {
		let it = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
		it.button?.toolTip = "Build"
		let m = NSMenu(); m.delegate = self; m.autoenablesItems = false
		it.menu = m
		item = it
		paint()
		timer = Timer.scheduledTimer(withTimeInterval: 20, repeats: true) { _ in Task { @MainActor in await self.poll() } }
		Task { await poll() }
	}

	func poll() async {
		guard Prefs.serverURL != nil else { return }
		do { apply(try await API.get("/api/widget?n=12")); signedOut = false }
		catch let e as AppError where e.signIn { signedOut = true; rows = []; counts = [:]; paint() }
		catch {}
	}

	func apply(_ o: [String: Any]) {
		let list = (o["rows"] as? [[String: Any]]) ?? []
		rows = list.compactMap { r in
			guard let id = r["id"] as? String else { return nil }
			return Row(id: id, title: (r["title"] as? String) ?? "Chat", project: (r["project"] as? String) ?? "", state: (r["state"] as? String) ?? "idle", pinned: (r["pinned"] as? Bool) ?? false)
		}
		// `all` (every chat) is newer than the rest of the snapshot; an older build only has the listed rows to count
		if let all = o["all"] as? [String: Any] { counts = all.compactMapValues { ($0 as? NSNumber)?.intValue } }
		else { counts = Dictionary(grouping: rows, by: \.state).mapValues(\.count) }
		paint()
	}

	private func paint() {
		let need = counts["need"] ?? 0, run = counts["run"] ?? 0, unread = counts["unread"] ?? 0
		let (sym, tip): (String, String) =
			signedOut ? ("person.crop.circle.badge.exclamationmark", "Build: sign in")
			: need > 0 ? ("exclamationmark.bubble.fill", "\(need) chat\(need == 1 ? "" : "s") need\(need == 1 ? "s" : "") you")
			: run > 0 ? ("ellipsis.bubble.fill", "\(run) working")
			: unread > 0 ? ("bubble.left.fill", "\(unread) unread")
			: ("bubble.left", "Build")
		let img = NSImage(systemSymbolName: sym, accessibilityDescription: tip)
		img?.isTemplate = true
		item?.button?.image = img
		item?.button?.toolTip = tip
		let badge = need + (Prefs.badgeUnread ? unread : 0)
		NSApp.dockTile.badgeLabel = badge > 0 ? String(badge) : nil
	}

	func menuNeedsUpdate(_ menu: NSMenu) {
		menu.removeAllItems()
		fill(menu)
		Task { await poll() } // fresh for next time
	}

	/// The chat rows and the app's actions; also the Dock icon's menu (AppDelegate.applicationDockMenu).
	func fill(_ menu: NSMenu, actions: Bool = true) {
		if signedOut {
			menu.addItem(withTitle: "Signed out of \(Prefs.serverLabel)", action: nil, keyEquivalent: "").isEnabled = false
		} else if rows.isEmpty {
			menu.addItem(withTitle: Prefs.serverURL == nil ? "No server set" : "No chats yet", action: nil, keyEquivalent: "").isEnabled = false
		}
		let need = rows.filter { $0.state == "need" }
		let pinned = rows.filter { $0.pinned && $0.state != "need" }
		let recent = rows.filter { !$0.pinned && $0.state != "need" }.prefix(8)
		for (title, group) in [("Needs you", Array(need)), ("Pinned", Array(pinned)), ("Recent", Array(recent))] where !group.isEmpty {
			if menu.items.count > 0 { menu.addItem(.separator()) }
			let h = NSMenuItem(title: title, action: nil, keyEquivalent: ""); h.isEnabled = false
			menu.addItem(h)
			for r in group { menu.addItem(chatItem(r)) }
		}
		guard actions else { return }
		menu.addItem(.separator())
		let qt = NSMenuItem(title: "Quick Thought…", action: #selector(AppDelegate.quickThought(_:)), keyEquivalent: "")
		if Prefs.hotKeyOn { HotKey.apply(Prefs.hotKey, to: qt) }
		menu.addItem(qt)
		menu.addItem(NSMenuItem(title: "Open Build", action: #selector(AppDelegate.showMain(_:)), keyEquivalent: ""))
		menu.addItem(.separator())
		menu.addItem(NSMenuItem(title: "Settings…", action: #selector(AppDelegate.showSettings(_:)), keyEquivalent: ""))
		menu.addItem(NSMenuItem(title: "Check for Updates…", action: #selector(AppDelegate.checkForUpdates(_:)), keyEquivalent: ""))
		menu.addItem(NSMenuItem(title: "Quit Build", action: #selector(NSApplication.terminate(_:)), keyEquivalent: ""))
		for i in menu.items where i.action != nil { i.target = i.action == #selector(NSApplication.terminate(_:)) ? NSApp : NSApp.delegate }
	}

	private func chatItem(_ r: Row) -> NSMenuItem {
		let dot = ["need": "●", "run": "◐", "unread": "•"][r.state] ?? " "
		let title = r.title.count > 56 ? String(r.title.prefix(55)) + "…" : r.title
		let i = NSMenuItem(title: "\(dot)  \(title)", action: #selector(openChat(_:)), keyEquivalent: "")
		i.target = self
		i.representedObject = r.id
		i.toolTip = [r.project, ["need": "needs you", "run": "working", "unread": "unread"][r.state] ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")
		return i
	}
	@objc private func openChat(_ sender: NSMenuItem) {
		guard let id = sender.representedObject as? String else { return }
		(NSApp.delegate as? AppDelegate)?.main.open(link: "#/s/\(id)")
	}
}
