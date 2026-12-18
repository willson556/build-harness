import AppKit
import Carbon.HIToolbox

/// The menu bar. Standard Mac keys are the app's (⌘, ⌘W ⌘Q ⌘H ⌘M, ⌘R reload, ⌘+ ⌘- ⌘0 zoom, editing). build's own page keys stay
/// Control keys, as in the browser (Ben, 2026-12-17: "Keep ⌃ only"); the Chats and View menus list them so they can be found, and
/// choosing one with the mouse types it into the page (WebWindow.pageKey). The page sees each key first, so nothing changes for it.
@MainActor
enum MainMenu {
	static func install() {
		let bar = NSMenu()
		bar.addItem(sub("Build", appMenu()))
		bar.addItem(sub("File", fileMenu()))
		bar.addItem(sub("Edit", editMenu()))
		bar.addItem(sub("View", viewMenu()))
		bar.addItem(sub("Chats", chatsMenu()))
		let win = windowMenu()
		bar.addItem(sub("Window", win))
		let help = NSMenu(title: "Help")
		help.addItem(page("Keyboard Shortcuts", "/", kVK_ANSI_Slash, [.control]))
		bar.addItem(sub("Help", help))
		NSApp.mainMenu = bar
		NSApp.windowsMenu = win
		NSApp.helpMenu = help
	}

	private static func sub(_ title: String, _ m: NSMenu) -> NSMenuItem { let i = NSMenuItem(title: title, action: nil, keyEquivalent: ""); m.title = title; i.submenu = m; return i }
	private static func item(_ title: String, _ action: Selector?, _ key: String = "", _ mods: NSEvent.ModifierFlags = [.command], target: AnyObject? = nil) -> NSMenuItem {
		let i = NSMenuItem(title: title, action: action, keyEquivalent: key)
		i.keyEquivalentModifierMask = mods
		i.target = target
		return i
	}
	/// a build page key: shown with its key, typed into the page when chosen with the mouse
	static func page(_ title: String, _ chars: String, _ code: Int, _ mods: NSEvent.ModifierFlags) -> NSMenuItem {
		let i = NSMenuItem(title: title, action: #selector(WebWindow.pageKey(_:)), keyEquivalent: chars)
		i.keyEquivalentModifierMask = mods
		let typed: String = {
			if mods.contains(.control), chars.count == 1, let a = chars.unicodeScalars.first, a.isASCII, a.properties.isAlphabetic {
				return String(UnicodeScalar(UInt8(a.value & 0x1f))) // ⌃G types U+0007, as a real key press does
			}
			return chars
		}()
		i.representedObject = PageKey(code: UInt16(code), chars: typed, plain: chars, flags: mods)
		return i
	}

	private static func appMenu() -> NSMenu {
		let m = NSMenu()
		let d = NSApp.delegate
		m.addItem(item("About Build", #selector(NSApplication.orderFrontStandardAboutPanel(_:)), "", []))
		m.addItem(item("Check for Updates…", #selector(AppDelegate.checkForUpdates(_:)), "", [], target: d))
		m.addItem(.separator())
		m.addItem(item("Settings…", #selector(AppDelegate.showSettings(_:)), ",", [.command], target: d))
		m.addItem(page("build Settings", ",", kVK_ANSI_Comma, [.control]))
		m.addItem(.separator())
		let services = NSMenu(); NSApp.servicesMenu = services
		m.addItem(sub("Services", services))
		m.addItem(.separator())
		m.addItem(item("Hide Build", #selector(NSApplication.hide(_:)), "h"))
		m.addItem(item("Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]))
		m.addItem(item("Show All", #selector(NSApplication.unhideAllApplications(_:)), "", []))
		m.addItem(.separator())
		m.addItem(item("Quit Build", #selector(NSApplication.terminate(_:)), "q"))
		return m
	}
	private static func fileMenu() -> NSMenu {
		let m = NSMenu()
		let qt = item("Quick Thought…", #selector(AppDelegate.quickThought(_:)), "", [], target: NSApp.delegate)
		if Prefs.hotKeyOn { HotKey.apply(Prefs.hotKey, to: qt) }
		m.addItem(qt)
		m.addItem(page("New Chat", "n", kVK_ANSI_N, [.control]))
		m.addItem(page("New Window", "n", kVK_ANSI_N, [.control, .shift]))
		m.addItem(.separator())
		m.addItem(item("Close Window", #selector(NSWindow.performClose(_:)), "w"))
		return m
	}
	private static func editMenu() -> NSMenu {
		let m = NSMenu()
		m.addItem(item("Undo", Selector(("undo:")), "z"))
		m.addItem(item("Redo", Selector(("redo:")), "z", [.command, .shift]))
		m.addItem(.separator())
		m.addItem(item("Cut", #selector(NSText.cut(_:)), "x"))
		m.addItem(item("Copy", #selector(NSText.copy(_:)), "c"))
		m.addItem(item("Paste", #selector(NSText.paste(_:)), "v"))
		m.addItem(item("Paste and Match Style", #selector(NSTextView.pasteAsPlainText(_:)), "v", [.command, .option, .shift]))
		m.addItem(item("Delete", #selector(NSText.delete(_:)), "", []))
		m.addItem(item("Select All", #selector(NSText.selectAll(_:)), "a"))
		return m
	}
	private static func viewMenu() -> NSMenu {
		let m = NSMenu()
		m.addItem(page("Hide or Show the Sidebar", "[", kVK_ANSI_LeftBracket, [.control]))
		m.addItem(.separator())
		m.addItem(item("Reload Page", #selector(WebWindow.reloadPage(_:)), "r"))
		m.addItem(.separator())
		m.addItem(item("Actual Size", #selector(WebWindow.zoomReset(_:)), "0"))
		m.addItem(item("Zoom In", #selector(WebWindow.zoomIn(_:)), "+"))
		let zi = item("Zoom In", #selector(WebWindow.zoomIn(_:)), "="); zi.isAlternate = true; zi.isHidden = true; m.addItem(zi)
		m.addItem(item("Zoom Out", #selector(WebWindow.zoomOut(_:)), "-"))
		m.addItem(.separator())
		m.addItem(item("Enter Full Screen", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control]))
		return m
	}
	private static func chatsMenu() -> NSMenu {
		let m = NSMenu()
		m.addItem(page("Quick Thought and Search", "k", kVK_ANSI_K, [.command]))
		m.addItem(page("Search Chats", "g", kVK_ANSI_G, [.control]))
		m.addItem(page("Search Everything", "r", kVK_ANSI_R, [.control]))
		m.addItem(.separator())
		let open = NSMenu()
		let digits = [kVK_ANSI_1, kVK_ANSI_2, kVK_ANSI_3, kVK_ANSI_4, kVK_ANSI_5, kVK_ANSI_6, kVK_ANSI_7, kVK_ANSI_8, kVK_ANSI_9]
		for (n, code) in digits.enumerated() { open.addItem(page("Chat \(n + 1)", String(n + 1), code, [.control, .shift])) }
		m.addItem(sub("Open Chat", open))
		m.addItem(.separator())
		m.addItem(page("Stop the Turn", "\u{1b}", kVK_Escape, [.control]))
		return m
	}
	private static func windowMenu() -> NSMenu {
		let m = NSMenu()
		m.addItem(item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"))
		m.addItem(item("Zoom", #selector(NSWindow.performZoom(_:)), "", []))
		m.addItem(.separator())
		m.addItem(item("Build", #selector(AppDelegate.showMain(_:)), "", [], target: NSApp.delegate))
		m.addItem(.separator())
		m.addItem(item("Bring All to Front", #selector(NSApplication.arrangeInFront(_:)), "", []))
		return m
	}
}
