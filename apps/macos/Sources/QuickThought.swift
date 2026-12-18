import AppKit

/// Quick thought from anywhere (the global hot key, the menus): a small floating panel over whatever app is in front, like Spotlight.
/// Enter sends the text to build's board (POST /api/board, source "thought": the same path as the page's Quick thought and the iPhone
/// widget's Thought button), ⇧Enter is a new line, Esc closes. Native, so it opens at once even when no build window is loaded. A
/// thought closed without sending is kept for next time.
@MainActor
final class QuickThought: NSObject, NSWindowDelegate, NSTextViewDelegate {
	static let shared = QuickThought()
	private var panel: NSPanel?
	private var text: NSTextView!
	private var note: NSTextField!
	private var sending = false

	func toggle() {
		if let p = panel, p.isVisible, p.isKeyWindow { close() } else { show() }
	}

	func show() {
		let p = panel ?? make()
		panel = p
		if text.string.isEmpty { text.string = Prefs.draft }
		note.stringValue = "↩ Send   ⇧↩ New line   ⎋ Close"
		note.textColor = .secondaryLabelColor
		let scr = NSScreen.screens.first { NSMouseInRect(NSEvent.mouseLocation, $0.frame, false) } ?? NSScreen.main
		if let f = scr?.visibleFrame {
			p.setFrameOrigin(NSPoint(x: f.midX - p.frame.width / 2, y: f.minY + f.height * 0.68 - p.frame.height / 2))
		}
		p.makeKeyAndOrderFront(nil)
		p.makeFirstResponder(text)
		text.selectAll(nil)
	}

	func close() {
		Prefs.draft = text?.string ?? ""
		panel?.orderOut(nil)
	}

	private func make() -> NSPanel {
		let p = KeyPanel(contentRect: NSRect(x: 0, y: 0, width: 600, height: 150), styleMask: [.titled, .fullSizeContentView, .nonactivatingPanel, .closable],
			backing: .buffered, defer: false)
		p.titleVisibility = .hidden
		p.titlebarAppearsTransparent = true
		p.isMovableByWindowBackground = true
		p.level = .floating
		p.isFloatingPanel = true
		p.hidesOnDeactivate = false
		p.becomesKeyOnlyIfNeeded = false
		p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient]
		p.isReleasedWhenClosed = false
		p.delegate = self
		for b in [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton] { p.standardWindowButton(b)?.isHidden = true }

		let bg = NSVisualEffectView()
		bg.material = .popover; bg.blendingMode = .behindWindow; bg.state = .active
		bg.wantsLayer = true; bg.layer?.cornerRadius = 14; bg.layer?.masksToBounds = true

		let title = NSTextField(labelWithString: "Quick thought")
		title.font = .systemFont(ofSize: 12, weight: .semibold); title.textColor = .secondaryLabelColor

		let scroll = NSTextView.scrollableTextView()
		scroll.hasVerticalScroller = true; scroll.drawsBackground = false; scroll.borderType = .noBorder
		let tv = scroll.documentView as! NSTextView
		tv.font = .systemFont(ofSize: 16); tv.drawsBackground = false; tv.isRichText = false; tv.allowsUndo = true
		tv.isAutomaticQuoteSubstitutionEnabled = false; tv.isAutomaticDashSubstitutionEnabled = false
		tv.textContainerInset = NSSize(width: 0, height: 4)
		tv.delegate = self
		text = tv

		let n = NSTextField(labelWithString: "")
		n.font = .systemFont(ofSize: 11); n.lineBreakMode = .byTruncatingTail
		note = n

		let stack = NSStackView(views: [title, scroll, n])
		stack.orientation = .vertical; stack.alignment = .leading; stack.spacing = 6
		stack.edgeInsets = NSEdgeInsets(top: 14, left: 18, bottom: 12, right: 18)
		stack.translatesAutoresizingMaskIntoConstraints = false
		bg.addSubview(stack)
		NSLayoutConstraint.activate([
			stack.leadingAnchor.constraint(equalTo: bg.leadingAnchor), stack.trailingAnchor.constraint(equalTo: bg.trailingAnchor),
			stack.topAnchor.constraint(equalTo: bg.topAnchor), stack.bottomAnchor.constraint(equalTo: bg.bottomAnchor),
			scroll.widthAnchor.constraint(equalTo: stack.widthAnchor, constant: -36), scroll.heightAnchor.constraint(greaterThanOrEqualToConstant: 72),
		])
		p.contentView = bg
		return p
	}

	func textView(_ tv: NSTextView, doCommandBy sel: Selector) -> Bool {
		if sel == #selector(NSResponder.insertNewline(_:)) {
			if NSApp.currentEvent?.modifierFlags.contains(.shift) == true { tv.insertNewlineIgnoringFieldEditor(nil); return true }
			send(); return true
		}
		if sel == #selector(NSResponder.cancelOperation(_:)) { close(); return true }
		return false
	}
	func windowDidResignKey(_ n: Notification) { if !sending { close() } }

	private func send() {
		let t = text.string.trimmingCharacters(in: .whitespacesAndNewlines)
		guard !t.isEmpty, !sending else { return }
		sending = true
		note.stringValue = "Sending…"; note.textColor = .secondaryLabelColor
		Task {
			defer { sending = false }
			do {
				_ = try await API.post("/api/board", ["text": t, "source": "thought"])
				text.string = ""; Prefs.draft = ""
				note.stringValue = "Sent to build."; note.textColor = .systemGreen
				try? await Task.sleep(nanoseconds: 600_000_000)
				close()
			} catch let e as AppError {
				note.stringValue = e.signIn ? "Not signed in: open Build and sign in, then send again." : e.message; note.textColor = .systemRed
				if e.signIn { (NSApp.delegate as? AppDelegate)?.main.needsSignIn() }
			} catch {
				note.stringValue = error.localizedDescription; note.textColor = .systemRed
			}
		}
	}
}

/// A non-activating panel that still takes the keyboard (the app behind keeps its place in front).
private final class KeyPanel: NSPanel {
	override var canBecomeKey: Bool { true }
	override var canBecomeMain: Bool { false }
}
