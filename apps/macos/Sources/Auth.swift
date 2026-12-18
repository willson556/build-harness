import AppKit
import AuthenticationServices

/// Signing in, as the iPhone app does (docs/features/native-apps-server.md). The server is probed first (`/api/app/info`, no cookie):
/// - no gate (build answers directly, or a remote port that pairs): nothing to sign in to; the page itself handles pairing (/pair/);
/// - a gate (the Pi's Google login): macOS's sign-in sheet (ASWebAuthenticationSession: Safari, so Google accepts it and Safari's own
///   Google sign-in is reused) opens `<server>/api/app/login?state=<nonce>`; build redirects to `buildvoice://auth?state=&name=&token=`
///   and the cookie goes into the web view's store and the Keychain. Only the sheet that asked gets that callback (the scheme is not
///   registered in Info.plist on purpose).
@MainActor
final class Auth: NSObject, ASWebAuthenticationPresentationContextProviding {
	static let shared = Auth()
	weak var anchor: NSWindow?
	private var running: ASWebAuthenticationSession?

	func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
		anchor ?? NSApp.keyWindow ?? NSApp.windows.first ?? ASPresentationAnchor()
	}

	/// The Keychain copy back into the web view's store (a cleared WebKit store, or the first launch after an update).
	func restore(base: URL) async {
		if let c = Keychain.get(base.absoluteString) { await Cookies.put(c, base: base) }
	}

	func signIn(base: URL) async throws {
		let kind = try await ServerAddress.probe(base)
		switch kind {
		case .open: return
		case .locked, .refused: throw AppError(ServerAddress.describe(kind, host: base.host ?? base.absoluteString))
		case .gate, .unknown: break
		}
		let state = UUID().uuidString.replacingOccurrences(of: "-", with: "")
		guard let url = URL(string: "\(base.absoluteString)/api/app/login?state=\(state)") else { throw AppError("The server address is not a valid URL.") }
		let back: URL = try await withCheckedThrowingContinuation { cont in
			let ses = ASWebAuthenticationSession(url: url, callbackURLScheme: "buildvoice") { cb, err in
				if let cb { cont.resume(returning: cb) }
				else if let e = err as? ASWebAuthenticationSessionError, e.code == .canceledLogin { cont.resume(throwing: AppError("Sign-in was cancelled.")) }
				else { cont.resume(throwing: AppError("Sign-in failed: \(err?.localizedDescription ?? "no answer").")) }
			}
			ses.presentationContextProvider = self
			ses.prefersEphemeralWebBrowserSession = false // reuse Safari's Google sign-in
			running = ses
			if !ses.start() { cont.resume(throwing: AppError("Could not open the sign-in sheet.")) }
		}
		running = nil
		let items = URLComponents(url: back, resolvingAgainstBaseURL: false)?.queryItems ?? []
		guard items.first(where: { $0.name == "state" })?.value == state, let tok = items.first(where: { $0.name == "token" })?.value, tok.count > 20 else {
			throw AppError("Sign-in came back without a token.")
		}
		// the gate's cookie name varies with its version: send it back exactly as build saw it
		let raw = items.first(where: { $0.name == "name" })?.value ?? "access_token"
		let name = !raw.isEmpty && raw.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "_" || $0 == "-" || $0 == "." }) ? raw : "access_token"
		let pair = "\(name)=\(tok)"
		Keychain.set(pair, for: base.absoluteString)
		await Cookies.put(pair, base: base)
	}

	func signOut(base: URL) async {
		Keychain.delete(base.absoluteString)
		await Cookies.clear(base: base)
	}
}
