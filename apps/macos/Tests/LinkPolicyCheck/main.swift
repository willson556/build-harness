// Table test for Sources/LinkPolicy.swift (not part of any Xcode target). Run on the Mac:
//   swiftc -o /tmp/linkpolicy Sources/LinkPolicy.swift Tests/LinkPolicyCheck/main.swift && /tmp/linkpolicy
import Foundation

let app = "build.example.net"
var failed = 0, ran = 0

func check(_ what: String, _ url: String, main: Bool, tapped: Bool, gate want: Bool) {
	ran += 1
	let got = LinkPolicy.isSignInGate(URL(string: url)!, appHost: app, mainFrame: main, tapped: tapped)
	if got != want { failed += 1; print("FAIL \(what): \(url) main=\(main) tapped=\(tapped) -> gate=\(got), want \(want)") }
}

// Links Ben taps in a chat or on the board. build gives every outside link target=_blank, so WebKit asks with no target frame.
check("Gmail link from the board", "https://mail.google.com/mail/?authuser=someone@example.com#all/1a1cbdca1d33d88a", main: false, tapped: true, gate: false)
check("Gmail link, same window", "https://mail.google.com/mail/u/0/#inbox", main: true, tapped: true, gate: false)
check("Google Doc", "https://docs.google.com/document/d/abc/edit", main: false, tapped: true, gate: false)
check("Drive", "https://drive.google.com/drive/my-drive", main: false, tapped: true, gate: false)
check("Calendar", "https://calendar.google.com/calendar/r", main: false, tapped: true, gate: false)
check("google.com search", "https://www.google.com/search?q=x", main: false, tapped: true, gate: false)
check("Google account page, tapped", "https://accounts.google.com/SignOutOptions", main: true, tapped: true, gate: false)
check("Google account page, new tab", "https://accounts.google.com/", main: false, tapped: true, gate: false)
check("an artifacts page", "https://artifacts.example.net/calcutta/", main: false, tapped: true, gate: false)
check("portal opened in a new tab", "https://artifacts.example.net/auth/", main: false, tapped: true, gate: false)
check("another site's /auth", "https://example.com/auth/login", main: true, tapped: true, gate: false)
check("GitHub OAuth redirect", "https://github.com/login/oauth/authorize?client_id=x", main: true, tapped: false, gate: false)
check("look-alike host", "https://evilexample.net/auth/", main: true, tapped: false, gate: false)
check("look-alike Google", "https://accounts.google.com.evil.example/", main: true, tapped: false, gate: false)
check("/authority is not /auth", "https://artifacts.example.net/authority", main: true, tapped: false, gate: false)

// The real gate: Caddy redirects the app's page to the portal, which goes on to Google
check("portal redirect", "https://artifacts.example.net/auth/?redirect_url=https%3A%2F%2Fbuild.example.net%2F", main: true, tapped: false, gate: true)
check("portal login step", "https://artifacts.example.net/auth/login", main: true, tapped: false, gate: true)
check("portal Google callback", "https://artifacts.example.net/auth/oauth2/google/authorization-code-callback", main: true, tapped: false, gate: true)
check("portal /oauth2", "https://artifacts.example.net/oauth2/google", main: true, tapped: false, gate: true)
check("bare /auth", "https://artifacts.example.net/auth", main: true, tapped: false, gate: true)
check("Google sign-in after a redirect", "https://accounts.google.com/o/oauth2/v2/auth?client_id=x", main: true, tapped: false, gate: true)
check("portal link tapped in the page", "https://artifacts.example.net/auth/", main: true, tapped: true, gate: true)

// site(of:)
for (h, want) in [("build.example.net", "example.net"), ("example.net", "example.net"), ("localhost", "localhost"),
                  ("192.168.1.142", "192.168.1.142"), ("a.b.example.net", "b.example.net")] {
	ran += 1
	if LinkPolicy.site(of: h) != want { failed += 1; print("FAIL site(of: \(h)) = \(LinkPolicy.site(of: h) ?? "nil"), want \(want)") }
}
ran += 1; if LinkPolicy.site(of: nil) != nil { failed += 1; print("FAIL site(of: nil)") }

// Before/after for the report: the old rule (WebShell.isGate until 2026-11-24) on the links that broke
func oldIsGate(_ u: URL) -> Bool { let h = u.host?.lowercased() ?? ""; return h.hasSuffix("google.com") || u.path.hasPrefix("/auth") || u.path.hasPrefix("/oauth") }
for s in ["https://mail.google.com/mail/?authuser=someone@example.com#all/1a1cbdca1d33d88a", "https://docs.google.com/document/d/abc/edit"] {
	let u = URL(string: s)!
	print("\(u.host!): old rule gate=\(oldIsGate(u)), new rule gate=\(LinkPolicy.isSignInGate(u, appHost: app, mainFrame: false, tapped: true))")
}

print(failed == 0 ? "OK \(ran) checks" : "\(failed) of \(ran) checks FAILED")
exit(failed == 0 ? 0 : 1)
