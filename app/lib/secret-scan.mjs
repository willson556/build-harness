/* What looks like a secret in text that is about to be shared publicly (Ben, 2026-12-10: public links to one reply or one file; "strip or
   refuse secrets: run a secret-pattern scan on the reply or file, warn with the findings before the link is created, and require an explicit
   confirm"). lib/share-items.mjs runs it on the exact text that will be served; the page lists the findings and asks before the link exists.
   Pure: no I/O. A finding names the kind, the line and a MASKED sample (the first characters and the length, never the whole value), so
   the warning itself never repeats a secret. It errs on the side of warning: a placeholder value (xxx, <token>, ${VAR}, changeme) is not
   reported, anything else that fits is. It cannot see a secret in a picture or a 3D model; the caller says so (unchecked). */

// [kind, RegExp] — the value is the first capture group when there is one, else the whole match
const PATTERNS = [
	['Private key', /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g],
	['Private key', /\b(b3BlbnNzaC1rZXktdjE[A-Za-z0-9+/=]{20,})/g], // an OpenSSH key's body without its BEGIN line ("openssh-key-v1")
	['Private key', /(PuTTY-User-Key-File-\d+:[^\n]*)/g],
	['Private key', /(?:^|\n)[ \t]*(MII[A-Za-z0-9+/]{60,}={0,2}(?:\r?\n[ \t]*[A-Za-z0-9+/]{40,}={0,2})+)/g], // a PKCS#1/#8 key's body without its BEGIN line (a certificate looks the same: warned too)
	['AWS access key', /\b((?:AKIA|ASIA|ABIA|ACCA)[0-9A-Z]{16})\b/g],
	['GitHub token', /\b(gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b/g],
	['GitLab token', /\b(glpat-[A-Za-z0-9_-]{20,})\b/g],
	['Slack token', /\b(xox[abposr]-[A-Za-z0-9-]{10,})\b/g],
	['Slack token', /\b(xapp-\d-[A-Za-z0-9]{2,}-\d+-[A-Za-z0-9]{10,})\b/g], // an app-level token
	['Slack webhook', /(https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]{20,})/g],
	['Discord webhook', /(https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]{20,})/g],
	['Stripe key', /\b((?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,})\b/g],
	['Google API key', /\b(AIza[0-9A-Za-z_-]{35})\b/g],
	['Google OAuth secret', /\b(GOCSPX-[A-Za-z0-9_-]{20,})\b/g],
	['Google OAuth token', /\b(ya29\.[A-Za-z0-9_-]{30,})\b/g],
	['Anthropic API key', /\b(sk-ant-[A-Za-z0-9_-]{20,})\b/g],
	['OpenAI API key', /\b(sk-(?!ant-)(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,})\b/g],
	['Hugging Face token', /\b(hf_[A-Za-z0-9]{30,})\b/g],
	['npm token', /\b(npm_[A-Za-z0-9]{36})\b/g],
	['PyPI token', /\b(pypi-[A-Za-z0-9_-]{50,})\b/g],
	['SendGrid key', /\b(SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,})\b/g],
	['Twilio key', /\b(SK[0-9a-f]{32})\b/g],
	['Telegram bot token', /\b(\d{8,10}:AA[A-Za-z0-9_-]{33})\b/g],
	['ntfy token', /\b(tk_[a-z0-9]{29})\b/g],
	['Tailscale key', /\b(tskey-[A-Za-z0-9-]{20,})\b/g],
	['DigitalOcean token', /\b(do[opr]_v1_[a-f0-9]{64})\b/g],
	['Cookie header', /^[ \t]*(?:Set-)?Cookie:[ \t]*(\S[^\n]{9,})/gim], // [ \t], not \s: \s with ^ and m ran across blank lines in quadratic time (review)
	['Password in a command', /(?:^|\s)(?:-u|--user)\s+['"]?[^\s:'"]{1,64}:([^\s'"]{3,})/g], // curl -u user:pass
	['Password in a command', /\b(?:mysql|mysqldump|mariadb)\b[^\n]{0,200}?\s-p([^\s'"-][^\s'"]{2,})/g],
	['Password in a .netrc', /\bmachine\s+\S+\s+login\s+\S+\s+password\s+(\S+)/g],
	['JSON web token', /\b(eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/g],
	['Authorization header', /\bAuthorization:\s*(?:Bearer|Basic|Token|token)\s+([A-Za-z0-9._~+/=-]{12,})/gi],
	['Password in a URL', /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s/:@'"<>]{1,64}:([^\s/@'"<>]{3,})@[^\s/'"<>]+/gi],
	// name = value: a password, secret, token or key given a value in code, config or prose
	['Password or key', /\b(?:[A-Za-z0-9_]*?(?:pass(?:word|wd|phrase)?|secret|api[_-]?key|apikey|access[_-]?key|auth[_-]?token|access[_-]?token|refresh[_-]?token|private[_-]?key|client[_-]?secret|token))\b["']?[ \t]*(?:[:=]|=>)[ \t]*["'`]?([^\s"'`,;)}\]]{6,})/gi],
	// SECRET_KEY=, OPENAI_KEY:, AccountKey= (case-sensitive: a name ending in _KEY, _key or Key)
	['Password or key', /\b[A-Za-z0-9_]*(?:_KEY|_key|Key)\b["']?[ \t]*(?:[:=]|=>)[ \t]*["'`]?([^\s"'`,;)}\]]{8,})/g],
	// the same with a quoted value that has spaces or other quotes in it: password = "correct horse battery"
	['Password or key', /\b(?:[A-Za-z0-9_]*?(?:pass(?:word|wd|phrase)?|secret|api[_-]?key|token|_key))\b["']?[ \t]*(?:[:=]|=>)[ \t]*(?:"([^"\n]{6,200})"|'([^'\n]{6,200})')/gi],
];
// values that are clearly not a real secret
const PLACEHOLDER = /^(?:x{3,}|\*{3,}|\.{3,}|#{3,}|<.*|\$\{.*|\$\(.*|\$[A-Z_][A-Z0-9_]*|\{\{.*|%[A-Z_]+%|your[_-]?.*|example.*|changeme|change[_-]me|placeholder|redacted|\[redacted.*|null|none|nil|true|false|undefined|required|optional|string|password|secret|token|process\.env\..*|os\.environ.*|env\(.*|getenv.*|config\..*|settings\..*|self\..*|this\..*|args?\..*|req\..*|opts?\..*|options\..*|params?\..*)$/i;
const MAX_FINDINGS = 50;

// a sample that says what it is without giving it away: its first 4 characters (fewer for a short one), an ellipsis and the length
export function mask(v) {
	const s = String(v); const keep = s.length >= 24 ? 4 : s.length >= 12 ? 2 : 0;
	return `${s.slice(0, keep)}… (${s.length} characters)`;
}
// Luhn check for card numbers
function luhn(d) { let sum = 0, alt = false; for (let i = d.length - 1; i >= 0; i--) { let n = d.charCodeAt(i) - 48; if (alt) { n *= 2; if (n > 9) n -= 9; } sum += n; alt = !alt; } return sum % 10 === 0; }
const CARD = /\b(?:\d[ -]?){12,18}\d\b/g;

// a value that is clearly not a secret for the name = value kinds: a placeholder, a plain short word, a small number, a reference to code
// code, not a value: l.token, req.body.password (lowercase start, no digits), randomBytes(16)… (a name without digits, then a paren), an
// ENV_NAME (capitals and underscores, no digits), x[...]. A digit or a capital start keeps it a finding: Spring.Time2024, Tr0ub4dor(3x,
// a base32 seed JBSWY3DPEHPK3PXP (second review, 2026-12-10)
const CODE_REF = /^[a-z_$][A-Za-z_$]*(?:\.[A-Za-z_$][A-Za-z_$]*)+$|^[a-z_$][A-Za-z_$.]*\(|^[A-Z]+(?:_[A-Z]+)+$|^[a-z_$][A-Za-z_$]*\[/;
const notSecret = (kind, v) => (/^(Password or key|Password in a URL|Password in a command|Password in a \.netrc)$/.test(kind) && (PLACEHOLDER.test(v) || CODE_REF.test(v) || (/^[a-z]+$/.test(v) && v.length < 10) || /^\d{1,8}$/.test(v) || /^(true|false|null|none)$/i.test(v)));
// a random-looking word (a key nobody named): 32 to 200 characters of letters and digits (and + / _ - =), all three of upper, lower and
// digits, at least 4.3 bits of entropy per character; not a uuid, a hex hash or a data: URL's base64 (those are longer or one class)
const RANDOM = /(?<![A-Za-z0-9+/_=-])([A-Za-z0-9+/_-]{32,200}={0,2})(?![A-Za-z0-9+/_=-])/g;
function entropy(s) { const f = new Map(); for (const c of s) f.set(c, (f.get(c) || 0) + 1); let e = 0; for (const n of f.values()) { const p = n / s.length; e -= p * Math.log2(p); } return e; }
const randomLooking = (s) => !/^sha(1|256|384|512)-/i.test(s) && !((/[._-]/.test(s) || s.length < 40) && /[A-Za-z]{3,}\/[A-Za-z]{3,}/.test(s)) && /[A-Z]/.test(s) && /[a-z]/.test(s) && /\d/.test(s) && !/^[0-9a-f-]+$/i.test(s) && !/^[A-Za-z]+[-_][A-Za-z_-]+$/.test(s) && entropy(s) >= 4.3; // not an SRI hash or a path (a long pure-base64 run with slashes is not a path)

/* The vendor-token kinds only (a fixed prefix, almost no false positives): what the public export is scanned for (scripts/scan-export-secrets.mjs).
   The "name = value" and random-string kinds would flag ordinary source code, so they stay out of this one. */
const TOKEN_KIND = /^(?:Private key|AWS access key|GitHub token|GitLab token|Slack (?:token|webhook)|Discord webhook|Stripe key|Google (?:API key|OAuth secret|OAuth token)|Anthropic API key|OpenAI API key|Hugging Face token|npm token|PyPI token|SendGrid key|Twilio key|Telegram bot token|ntfy token|Tailscale key|DigitalOcean token)$/;
export function scanTokens(text) { return scanText(text, TOKEN_KIND); }

/* text -> [{ kind, line, sample }] (at most 50, in order of appearance; one per value). Linear in the text: line numbers in one pass. */
export function scanText(text, only = null) {
	text = String(text ?? '');
	const out = [], seen = new Set();
	const add = (kind, at, value) => {
		if (seen.has(value) || out.length >= MAX_FINDINGS * 4) return; seen.add(value);
		out.push({ kind, at, sample: kind === 'Private key' ? (value.startsWith('-----') ? 'a PEM private key block' : 'a private key') : mask(value) });
	};
	for (const [kind, re] of PATTERNS) {
		if (only && !only.test(kind)) continue;
		re.lastIndex = 0;
		for (let m; (m = re.exec(text));) {
			if (m[0].length === 0) { re.lastIndex++; continue; }
			const v = m[1] ?? m[2] ?? m[0];
			if (notSecret(kind, v)) continue; // "password = secret", "token: required", "timeout = 30"
			add(kind, m.index, v);
		}
	}
	if (only) return finish(out, text);
	CARD.lastIndex = 0;
	for (let m; (m = CARD.exec(text));) { const d = m[0].replace(/[ -]/g, ''); if (d.length >= 13 && d.length <= 19 && luhn(d) && !/^(\d)\1+$/.test(d)) add('Payment card number', m.index, d); }
	RANDOM.lastIndex = 0; let rnd = 0;
	for (let m; (m = RANDOM.exec(text)) && rnd < 10;) if (!seen.has(m[1]) && ![...seen].some((s) => s.includes(m[1]) || m[1].includes(s)) && randomLooking(m[1])) { add('Random-looking string (a key?)', m.index, m[1]); rnd++; }
	return finish(out, text);
}
function finish(out, text) {
	out.sort((a, b) => a.at - b.at);
	// line numbers: one walk over the text for all findings (sorted by place)
	const res = out.slice(0, MAX_FINDINGS); let line = 1, k = 0;
	for (const f of res) { for (let nl = text.indexOf('\n', k); nl >= 0 && nl < f.at; nl = text.indexOf('\n', nl + 1)) { line++; k = nl + 1; } f.line = line; }
	return res.map(({ kind, line: l, sample }) => ({ kind, line: l, sample }));
}

/* the same text with every finding's value replaced by [redacted] (the "Remove them" choice for a reply or a text file) */
export function redactText(text) {
	text = String(text ?? '');
	for (const [kind, re] of PATTERNS) {
		re.lastIndex = 0;
		// a key block goes whole; one without its END line (a head -5, a cut-off paste) takes everything after it (review, 2026-12-10):
		// what follows a BEGIN line cannot be told apart from the key, and a re-scan must not come back clean with the body still there
		// a key's body without its BEGIN line (an OpenSSH or PKCS body, a PuTTY file): everything from it to the end, as above (second review)
		if (kind === 'Private key' && !re.source.startsWith('-----')) { re.lastIndex = 0; const m = re.exec(text); if (m) text = text.slice(0, m.index + (m[0].length - m[0].trimStart().length)) + '[redacted private key, and everything after it]'; continue; }
		if (kind === 'Private key' && re.source.startsWith('-----')) { text = text.replace(/-----BEGIN ((?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?)-----[\s\S]*?-----END \1-----/g, '[redacted private key]').replace(/-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----[\s\S]*$/, '[redacted private key, and everything after it]'); continue; }
		text = text.replace(re, (all, a, b) => {
			const v = a ?? b; if (v == null) return '[redacted]';
			if (notSecret(kind, v)) return all;
			return all.replace(v, '[redacted]');
		});
	}
	text = text.replace(CARD, (m) => { const d = m.replace(/[ -]/g, ''); return d.length >= 13 && d.length <= 19 && luhn(d) && !/^(\d)\1+$/.test(d) ? '[redacted]' : m; });
	return text.replace(RANDOM, (m, v) => (randomLooking(v) ? '[redacted]' : m));
}
