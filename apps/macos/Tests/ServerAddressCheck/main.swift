// Table test for Sources/ServerAddress.swift's pure parts (not part of any Xcode target). Run on the Mac:
//   swiftc -o /tmp/serveraddr Sources/ServerAddress.swift Tests/ServerAddressCheck/main.swift && /tmp/serveraddr
import Foundation

// ServerAddress.probe throws AppError (Support.swift in the app); a stand-in so this compiles without the app
struct AppError: Error { let message: String; init(_ m: String) { message = m } }

var failed = 0, ran = 0
func norm(_ typed: String, _ want: String?) {
	ran += 1
	let got = ServerAddress.normalize(typed)?.absoluteString
	if got != want { failed += 1; print("FAIL normalize \(typed.debugDescription) -> \(got ?? "nil"), want \(want ?? "nil")") }
}
norm("build.example.net", "https://build.example.net")
norm("  https://build.example.net/  ", "https://build.example.net")
norm("HTTPS://Build.Example.COM//", "https://build.example.com")
norm("https://build.example.com:443", "https://build.example.com")
norm("https://build.example.com:8443/x/y?z=1#f", "https://build.example.com:8443")
norm("http://192.168.1.5:3009", "http://192.168.1.5:3009")
norm("http://192.168.1.5:80/", "http://192.168.1.5")
norm("192.168.1.5:3009", "https://192.168.1.5:3009")
norm("http://[fd00::5]:3009", "http://[fd00::5]:3009")
norm("", nil)
norm("   ", nil)
norm("ftp://build.example.com", nil)
norm("javascript:alert(1)", nil)
norm("https://", nil)
norm("https://user:pw@build.example.com", nil)

func same(_ a: String, _ b: String, _ want: Bool) {
	ran += 1
	if ServerAddress.same(a, b) != want { failed += 1; print("FAIL same \(a) \(b) want \(want)") }
}
same("build.example.net", "https://build.example.net/", true)
same("build.example.net", "http://build.example.net", false)
same("https://a.example.com", "https://b.example.com", false)
same("https://a.example.com:8443", "https://a.example.com", false)

func kind(_ status: Int, _ body: String, _ want: ServerAddress.Kind) {
	ran += 1
	let got = ServerAddress.classify(status: status, body: Data(body.utf8))
	if got != want { failed += 1; print("FAIL classify \(status) \(body) -> \(got), want \(want)") }
}
kind(200, #"{"app":"build","api":1,"name":"homebox","locked":false}"#, .open(name: "homebox"))
kind(200, #"{"app":"build","api":1,"locked":true}"#, .locked(name: ""))
kind(302, "", .gate)
kind(303, "", .gate)
kind(401, #"{"error":"locked"}"#, .gate)
kind(403, "", .refused)
kind(404, #"{"error":"no such endpoint"}"#, .unknown(status: 404))
kind(200, "<html>login</html>", .unknown(status: 200))
kind(200, #"{"app":"other"}"#, .unknown(status: 200))
kind(502, "", .unknown(status: 502))

print(failed == 0 ? "ok \(ran) checks" : "\(failed) of \(ran) FAILED")
exit(failed == 0 ? 0 : 1)
