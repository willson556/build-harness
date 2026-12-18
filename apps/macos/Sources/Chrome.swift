import AppKit
import WebKit

/// A window whose title bar is the page's own top bar (Slack-style): full-size content, a transparent title bar with no title text, the
/// traffic lights lowered to sit centred in a 38 pt strip, and the window's background the page's own colour so nothing white ever
/// shows (during load, resize, behind the sign-in screen). Used by the main window and the pop-ups (docs/features/macos-app.md).
/// WKWebView has no `-webkit-app-region`, so the page (js/mac-chrome.js) tells us when a press lands on an empty part of a top bar:
/// `drag` starts a window drag from the last mouse-down, and a second press (clickCount 2) does what the system's title-bar
/// double-click setting says (zoom or minimise).
@MainActor
final class ChromeWindow: NSWindow {
	static let barHeight: CGFloat = 38
	static let defaultBackground = NSColor(srgbRed: 0x1a / 255, green: 0x19 / 255, blue: 0x17 / 255, alpha: 1) // the Obsidian --bg until the page says
	private var lastDown: NSEvent?
	/// The width (points) of the empty strip at the top left that the page reports (js/mac-chrome.js `lead`): a press there drags the
	/// window at once, natively, whatever the page is doing.
	var lead: CGFloat = 84
	/// Set by the page's `chrome` message, cleared when a new document starts: until the page in the window now has said where its
	/// strip is, no press is taken from it.
	private var chromeReady = false
	func pageChanged() { chromeReady = false; lead = 84 }

	init(size: NSSize) {
		super.init(contentRect: NSRect(origin: .zero, size: size), styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
			backing: .buffered, defer: false)
		titlebarAppearsTransparent = true
		titleVisibility = .hidden // window.title stays set: Mission Control and the Window menu use it
		isMovableByWindowBackground = false
		backgroundColor = Self.defaultBackground
		appearance = NSAppearance(named: .darkAqua)
	}

	override func sendEvent(_ e: NSEvent) {
		if e.type == .leftMouseDown {
			lastDown = e
			let p = e.locationInWindow, top = (contentView?.bounds.height ?? frame.height) - p.y
			if chromeReady, !styleMask.contains(.fullScreen), top >= 0, top <= Self.barHeight, p.x <= lead, !overLights(p) {
				if e.clickCount >= 2 { doubleClickAction() } else { performDrag(with: e) }
				return
			}
		}
		super.sendEvent(e)
	}
	private func overLights(_ p: NSPoint) -> Bool {
		[NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton].contains { b in
			guard let v = standardWindowButton(b) else { return false }
			return v.convert(v.bounds, to: nil).insetBy(dx: -4, dy: -4).contains(p)
		}
	}
	override func layoutIfNeeded() { super.layoutIfNeeded(); positionLights() }

	/// Lower the three buttons into the strip: grow the title bar container to the strip's height and centre each button in it.
	func positionLights() {
		guard !styleMask.contains(.fullScreen),
			let close = standardWindowButton(.closeButton), let mini = standardWindowButton(.miniaturizeButton), let zoom = standardWindowButton(.zoomButton),
			let titlebar = close.superview, let container = titlebar.superview else { return }
		let h = Self.barHeight
		let want = NSRect(x: 0, y: container.superview.map { $0.bounds.height - h } ?? frame.height - h, width: container.frame.width, height: h)
		if container.frame != want { container.frame = want }
		if titlebar.frame.size != want.size || titlebar.frame.origin != .zero { titlebar.frame = NSRect(origin: .zero, size: want.size) }
		for (i, b) in [close, mini, zoom].enumerated() {
			let o = NSPoint(x: 14 + CGFloat(i) * (b.frame.width + 8), y: ((h - b.frame.height) / 2).rounded())
			if b.frame.origin != o { b.setFrameOrigin(o) }
		}
	}

	/// The page's top bar was pressed on an empty spot.
	func dragFromPage() {
		guard let e = lastDown, e.window === self else { return }
		if e.clickCount >= 2 { doubleClickAction(); return } // a double-click counts even once the button is up
		if NSEvent.pressedMouseButtons & 1 != 0 { performDrag(with: e) }
	}
	private func doubleClickAction() {
		let a = UserDefaults.standard.string(forKey: "AppleActionOnDoubleClick") ?? "Maximize"
		switch a {
		case "Minimize": miniaturize(nil)
		case "None": break
		default: zoom(nil)
		}
	}

	/// The page's background colour (`rgb(...)`) → the window's, and light or dark system chrome to match.
	func adopt(background css: String, lead l: CGFloat? = nil) {
		if let l { lead = max(0, l); chromeReady = true }
		let n = css.matches(of: /[0-9.]+/).compactMap { Double($0.output) }
		guard n.count >= 3 else { return }
		if n.count >= 4, n[3] < 0.5 { return } // transparent: keep what we have
		let c = NSColor(srgbRed: n[0] / 255, green: n[1] / 255, blue: n[2] / 255, alpha: 1)
		backgroundColor = c
		let lum = 0.2126 * n[0] + 0.7152 * n[1] + 0.0722 * n[2]
		appearance = NSAppearance(named: lum < 140 ? .darkAqua : .aqua)
	}
}
