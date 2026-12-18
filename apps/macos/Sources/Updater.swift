import AppKit
import Sparkle

/// Auto-update with Sparkle 2 (Ben, 2026-12-17: a notarised DMG + Sparkle). The feed is on the build server the app talks to,
/// `<server>/app/mac/appcast.xml` (build-harness routes/app.mjs serves DATA_DIR/mac-app), behind the same sign-in as the page, so the
/// app sends its cookies with every check and download (SPUUpdater.httpHeaders). Every update is checked against the EdDSA key in
/// Info.plist (SUPublicEDKey) and the Developer ID signature; a build without that key never updates itself.
@MainActor
final class Updater: NSObject, SPUUpdaterDelegate {
	private var controller: SPUStandardUpdaterController?
	var available: Bool { !(((Bundle.main.object(forInfoDictionaryKey: "SUPublicEDKey") as? String) ?? "").isEmpty) }

	func start() {
		guard available else { return }
		let c = SPUStandardUpdaterController(startingUpdater: false, updaterDelegate: self, userDriverDelegate: nil)
		controller = c
		Task {
			await refreshHeaders()
			do { try c.updater.start() } catch { NSLog("build: updater did not start: \(error.localizedDescription)") }
		}
	}

	var automatic: Bool {
		get { controller?.updater.automaticallyDownloadsUpdates ?? false }
		set { controller?.updater.automaticallyChecksForUpdates = true; controller?.updater.automaticallyDownloadsUpdates = newValue }
	}

	/// the sign-in cookie can change (a new sign-in): refreshed before each check
	func refreshHeaders() async {
		guard let base = Prefs.serverURL else { return }
		var h = ["Origin": base.absoluteString]
		if let c = await Cookies.header(for: base) { h["Cookie"] = c }
		controller?.updater.httpHeaders = h
	}

	func check() { Task { await refreshHeaders(); controller?.checkForUpdates(nil) } }

	nonisolated func feedURLString(for updater: SPUUpdater) -> String? {
		MainActor.assumeIsolated { Prefs.serverURL.map { $0.absoluteString + "/app/mac/appcast.xml" } }
	}
	nonisolated func updater(_ updater: SPUUpdater, willScheduleUpdateCheckAfterDelay delay: TimeInterval) {
		Task { @MainActor in await self.refreshHeaders() }
	}
}
