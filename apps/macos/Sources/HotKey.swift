import AppKit
import Carbon.HIToolbox

/// The system-wide Quick thought key (Ben, 2026-12-17: ⌃⌥Space by default, changeable). Carbon's RegisterEventHotKey: works from any
/// app without the Accessibility permission. Registering fails when another app already holds the same key; Settings says so.
final class HotKey {
	struct Combo: Equatable {
		var keyCode: UInt32, mods: UInt32, label: String
		static let defaultCombo = Combo(keyCode: UInt32(kVK_Space), mods: UInt32(controlKey | optionKey), label: "Space")
		var text: String { HotKey.symbols(mods) + (label.isEmpty ? HotKey.name(keyCode) : label) }
	}

	private static var handler: EventHandlerRef?
	private static var action: (() -> Void)?
	private var ref: EventHotKeyRef?

	/// nil when macOS refused it (another app holds the key)
	init?(_ c: Combo, action: @escaping () -> Void) {
		Self.action = action
		if Self.handler == nil {
			var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
			InstallEventHandler(GetApplicationEventTarget(), { _, _, _ in
				DispatchQueue.main.async { HotKey.action?() }
				return noErr
			}, 1, &spec, nil, &Self.handler)
		}
		let id = EventHotKeyID(signature: OSType(0x424C_4451), id: 1) // 'BLDQ'
		guard RegisterEventHotKey(c.keyCode, c.mods, id, GetApplicationEventTarget(), 0, &ref) == noErr, ref != nil else { return nil }
	}
	func unregister() { if let ref { UnregisterEventHotKey(ref) }; ref = nil }

	static func carbon(_ f: NSEvent.ModifierFlags) -> UInt32 {
		var m = 0
		if f.contains(.control) { m |= controlKey }
		if f.contains(.option) { m |= optionKey }
		if f.contains(.shift) { m |= shiftKey }
		if f.contains(.command) { m |= cmdKey }
		return UInt32(m)
	}
	static func cocoa(_ m: UInt32) -> NSEvent.ModifierFlags {
		var f: NSEvent.ModifierFlags = []
		if m & UInt32(controlKey) != 0 { f.insert(.control) }
		if m & UInt32(optionKey) != 0 { f.insert(.option) }
		if m & UInt32(shiftKey) != 0 { f.insert(.shift) }
		if m & UInt32(cmdKey) != 0 { f.insert(.command) }
		return f
	}
	static func symbols(_ m: UInt32) -> String {
		(m & UInt32(controlKey) != 0 ? "⌃" : "") + (m & UInt32(optionKey) != 0 ? "⌥" : "") + (m & UInt32(shiftKey) != 0 ? "⇧" : "") + (m & UInt32(cmdKey) != 0 ? "⌘" : "")
	}
	static let named: [Int: String] = [kVK_Space: "Space", kVK_Return: "↩", kVK_Tab: "⇥", kVK_Escape: "⎋", kVK_Delete: "⌫", kVK_ForwardDelete: "⌦",
		kVK_LeftArrow: "←", kVK_RightArrow: "→", kVK_UpArrow: "↑", kVK_DownArrow: "↓", kVK_Home: "↖", kVK_End: "↘", kVK_PageUp: "⇞", kVK_PageDown: "⇟",
		kVK_F1: "F1", kVK_F2: "F2", kVK_F3: "F3", kVK_F4: "F4", kVK_F5: "F5", kVK_F6: "F6", kVK_F7: "F7", kVK_F8: "F8", kVK_F9: "F9", kVK_F10: "F10", kVK_F11: "F11", kVK_F12: "F12"]
	static func name(_ code: UInt32) -> String { named[Int(code)] ?? "key \(code)" }
	/// the label to keep for a key just pressed: a named key, else the character it types without modifiers
	static func label(for e: NSEvent) -> String { named[Int(e.keyCode)] ?? (e.charactersIgnoringModifiers ?? "").uppercased() }

	/// show the combo on a menu item (for display: the hot key itself fires before any menu sees it)
	@MainActor static func apply(_ c: Combo, to item: NSMenuItem) {
		let special: [Int: String] = [kVK_Space: " ", kVK_Return: "\r", kVK_Tab: "\t", kVK_Escape: "\u{1b}"]
		if let s = special[Int(c.keyCode)] { item.keyEquivalent = s }
		else if c.label.count == 1 { item.keyEquivalent = c.label.lowercased() }
		else { return }
		item.keyEquivalentModifierMask = cocoa(c.mods)
	}
}
