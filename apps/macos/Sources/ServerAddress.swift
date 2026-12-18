import Foundation

/// The build server the app talks to, as the user types it in Settings or on the sign-in screen (task board 2026-12-14: "let both
/// native apps connect to a specific build server endpoint that the user can set, instead of a fixed one"). The contract both apps
/// follow (iOS, Android, and this Mac app; copied from workspace/ios-voice Sources/ServerAddress.swift, keep them in step) is build-harness docs/features/native-apps-server.md.
/// - `normalize` turns what was typed into `scheme://host[:port]` (https unless http is typed; no path, query or trailing slash).
/// - `probe` asks `GET /api/app/info` WITHOUT the sign-in cookie and never follows a redirect, then `classify` says what it is:
///   a build server open to this device (no sign-in gate: nothing to sign in to), one behind a sign-in gate (the gate redirects:
///   Google sign-in), or something that is not going to work (not build, refused, unreachable).
/// Pure parts (`normalize`, `classify`) are table-tested by Tests/ServerAddressCheck (swiftc, no Xcode target).
enum ServerAddress {
	/// The address, or nil when it cannot be one (empty, a scheme other than http/https, no host, spaces in the host).
	static func normalize(_ typed: String) -> URL? {
		var s = typed.trimmingCharacters(in: .whitespacesAndNewlines)
		if s.isEmpty { return nil }
		if !s.contains("://") { s = "https://" + s }
		guard let c = URLComponents(string: s), let scheme = c.scheme?.lowercased(), scheme == "https" || scheme == "http",
			let host = c.host?.lowercased(), !host.isEmpty, !host.contains(" "), c.user == nil, c.password == nil else { return nil }
		var out = URLComponents()
		out.scheme = scheme; out.host = host
		if let p = c.port, !(scheme == "https" && p == 443), !(scheme == "http" && p == 80) { out.port = p }
		return out.url
	}

	/// Same server? (scheme, host and port after normalizing; "build.example.com" and "https://build.example.com/" are the same)
	static func same(_ a: String, _ b: String) -> Bool {
		guard let x = normalize(a), let y = normalize(b) else { return a.trimmingCharacters(in: .whitespaces) == b.trimmingCharacters(in: .whitespaces) }
		return x == y
	}

	/// What `GET <server>/api/app/info` (no cookie, no redirects) says about the server.
	enum Kind: Equatable {
		/// build answered directly: no sign-in gate in front, so the app needs no Google sign-in. `name` is the host label.
		case open(name: String)
		/// build answered, but its Face ID (passkey) lock is on: the app cannot pass it (the lock is for browsers).
		case locked(name: String)
		/// a sign-in gate redirected (or answered 401): sign in with Google through it.
		case gate
		/// the server refused this device's address (403): not on its allowed networks (home Wi-Fi or the VPN?).
		case refused
		/// something answered, but not build (or a build too old to have /api/app/info). Google sign-in may still work.
		case unknown(status: Int)
	}

	static func classify(status: Int, body: Data) -> Kind {
		if status == 200, let o = try? JSONSerialization.jsonObject(with: body) as? [String: Any], o["app"] as? String == "build" {
			let name = (o["name"] as? String) ?? ""
			return (o["locked"] as? Bool) == true ? .locked(name: name) : .open(name: name)
		}
		if (300..<400).contains(status) || status == 401 { return .gate }
		if status == 403 { return .refused }
		return .unknown(status: status)
	}

	/// One line for the user about a probe's result.
	static func describe(_ k: Kind, host: String) -> String {
		switch k {
		case .open(let n): return "Build\(n.isEmpty ? "" : " on \(n)") answers at \(host) with no sign-in gate: no Google sign-in needed."
		case .locked: return "Build answers at \(host), but its Face ID lock is on. The app cannot get past that lock: turn it off in build's Settings, or put the server behind a sign-in gate."
		case .gate: return "\(host) has a sign-in gate: sign in with Google."
		case .refused: return "\(host) refused this device (403). Is this Mac on the home network or the VPN?"
		case .unknown(let s): return "\(host) answered \(s), which is not a build server (or a build too old to say). Sign-in may still work."
		}
	}

	private final class NoRedirect: NSObject, URLSessionTaskDelegate {
		func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest) async -> URLRequest? { nil }
	}
	private static let session: URLSession = {
		let cfg = URLSessionConfiguration.ephemeral
		cfg.httpShouldSetCookies = false; cfg.httpCookieAcceptPolicy = .never; cfg.httpCookieStorage = nil
		cfg.waitsForConnectivity = false; cfg.timeoutIntervalForRequest = 10; cfg.timeoutIntervalForResource = 15
		return URLSession(configuration: cfg, delegate: NoRedirect(), delegateQueue: nil)
	}()

	/// Ask the server. Throws (with a message for the user) when the address is not valid or nothing answers.
	static func probe(_ base: URL) async throws -> Kind {
		var r = URLRequest(url: base.appendingPathComponent("api/app/info"))
		r.httpShouldHandleCookies = false
		let (d, resp): (Data, URLResponse)
		do { (d, resp) = try await session.data(for: r) } catch {
			throw AppError("Nothing answered at \(base.host ?? base.absoluteString): \(error.localizedDescription)")
		}
		return classify(status: (resp as? HTTPURLResponse)?.statusCode ?? 0, body: d)
	}
}
