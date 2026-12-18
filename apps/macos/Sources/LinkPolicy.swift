import Foundation

/// (Copied from workspace/ios-voice Sources/LinkPolicy.swift: keep them in step.)
/// Which navigations in the app's web view are build's sign-in gate (WebShell's decidePolicyFor). Foundation only, so
/// Tests/LinkPolicyCheck can run the rules on the Mac without a phone.
///
/// The gate is what Caddy on the Pi does when build.example.net gets a page load without a good cookie: it redirects the page
/// to the login portal, https://artifacts.example.net/auth/…, and from there to Google. The app never shows that in the web
/// view (Google refuses embedded web views); it shows its own sign-in screen instead (Auth.swift).
///
/// Until 2026-11-24 any host ending in google.com counted as the gate, so a Gmail, Docs or Drive link Ben tapped put the app
/// on its sign-in screen instead of opening (Ben: "Google and Gmail links don't open in build, and they force the build app to
/// its login page"). Now a link the user opens is never the gate: it goes to the browser like every other site.
enum LinkPolicy {
	/// - Parameters:
	///   - appHost: build's own host (build.example.net).
	///   - mainFrame: the navigation replaces the app's page (WKNavigationAction.targetFrame is the main frame). False for a new
	///     tab (target=_blank, window.open: targetFrame is nil), which is always a link being opened, never the gate.
	///   - tapped: the user tapped a link (navigationType .linkActivated), as opposed to a redirect or the page's own script.
	static func isSignInGate(_ url: URL, appHost: String?, mainFrame: Bool, tapped: Bool) -> Bool {
		guard mainFrame, let h = url.host?.lowercased(), !h.isEmpty else { return false }
		// Google's own sign-in, only when a redirect brought the page there (the portal sends it on to Google)
		if h == "accounts.google.com" { return !tapped }
		// the login portal: /auth or /oauth on build's own site (artifacts.example.net for build.example.net)
		guard let site = site(of: appHost), h == site || h.hasSuffix("." + site) else { return false }
		let p = url.path.lowercased()
		return p == "/auth" || p.hasPrefix("/auth/") || p == "/oauth" || p.hasPrefix("/oauth2") || p.hasPrefix("/oauth/")
	}

	/// build.example.net -> example.net. A host with two labels or fewer, or an IP address, is its own site.
	static func site(of host: String?) -> String? {
		guard let h = host?.lowercased(), !h.isEmpty else { return nil }
		let labels = h.split(separator: ".")
		if labels.count <= 2 || h.contains(":") || labels.allSatisfy({ $0.allSatisfy(\.isNumber) }) { return h }
		return labels.dropFirst().joined(separator: ".")
	}
}
