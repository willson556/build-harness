import AppKit
import UserNotifications

/// Apple Push for the Mac app, the iPhone app's contract (workspace/ios-voice Sources/Push.swift; build-harness js/notices.js):
/// the page's "Turn on" posts {t:'push', action:'enable'}; the app asks macOS once, registers with Apple and hands the page
/// {status, token, env} through window.buildNative.push(); the page registers the token with build (POST /api/push/app, device
/// "Mac app"). build sends through the same APNs key and topic as to the iPhone (the Mac app has the same App ID).
/// - A tap opens the chat: the payload's `url` (/#/s/<id>) goes to the main window.
/// - A quiet background push with a `widget` snapshot (lib/widget.mjs) updates the menu-bar list and the Dock badge.
@MainActor
final class Push: NSObject, UNUserNotificationCenterDelegate {
	static let shared = Push()

	/// Which APNs host the token belongs to, from the signed profile's aps-environment (a Developer ID build is production)
	static let env: String = {
		guard let url = Bundle.main.url(forResource: "embedded", withExtension: "provisionprofile"), let data = try? Data(contentsOf: url) else { return "production" }
		let text = String(decoding: data, as: UTF8.self)
		guard let r = text.range(of: "<key>com.apple.developer.aps-environment</key>") ?? text.range(of: "<key>aps-environment</key>") else { return "production" }
		return text[r.upperBound...].prefix(120).contains("<string>development</string>") ? "development" : "production"
	}()

	private(set) var token: String?
	private(set) var status = "notDetermined"
	private(set) var tries = 0
	private(set) var lastError: String?
	/// the main window hands state to its page with this
	var report: (([String: Any]) -> Void)?
	var open: ((String) -> Void)?
	var widget: (([String: Any]) -> Void)?

	func activate() {
		UNUserNotificationCenter.current().delegate = self
		Task { await refresh(register: true) }
	}

	func enable() async {
		let c = UNUserNotificationCenter.current()
		tries += 1
		if await c.notificationSettings().authorizationStatus == .notDetermined {
			do { _ = try await c.requestAuthorization(options: [.alert, .sound, .badge]) } catch { lastError = error.localizedDescription }
		}
		await refresh(register: true)
	}

	func refresh(register: Bool) async {
		let s = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
		status = switch s { case .authorized: "granted"; case .denied: "denied"; case .provisional: "provisional"; case .ephemeral: "ephemeral"; default: "notDetermined" }
		if register && (s == .authorized || s == .provisional) { NSApp.registerForRemoteNotifications() }
		send()
	}

	func registered(_ data: Data) { token = data.map { String(format: "%02x", $0) }.joined(); lastError = nil; send() }
	func failed(_ e: Error) { lastError = e.localizedDescription; send() }

	private func send() {
		var o: [String: Any] = ["status": status, "env": Self.env, "tries": tries]
		if let token { o["token"] = token }
		if let lastError { o["error"] = lastError }
		report?(o)
	}

	func background(_ info: [AnyHashable: Any]) {
		if let w = info["widget"] as? [String: Any] { widget?(w) }
	}

	// a push that arrives while the app is in front: build already sends a toast instead when this page is in use, so show it
	nonisolated func userNotificationCenter(_ c: UNUserNotificationCenter, willPresent n: UNNotification) async -> UNNotificationPresentationOptions {
		[.banner, .sound, .list]
	}
	nonisolated func userNotificationCenter(_ c: UNUserNotificationCenter, didReceive r: UNNotificationResponse) async {
		let url = r.notification.request.content.userInfo["url"] as? String
		await MainActor.run { if let url { self.open?(url) } else { NSApp.activate(ignoringOtherApps: true) } }
	}
}
