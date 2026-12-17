// Public links to one reply or one file (lib/share-items.mjs, lib/secret-scan.mjs, lib/share.mjs items; Ben 2026-12-10): the secret scan,
// the store (drafts, confirm, frozen copies, expiry, revoke, the switch, the audit) and the public listener's answers and refusals.
// The route's path rules (traversal, symlinks, the deny list, build's own state) are in test/e2e-share-items.mjs against an instance.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, symlinkSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { scanText, redactText, mask } from '../lib/secret-scan.mjs';
import { ShareItems, Audit, readExact, viewOf, ITEM_TOKEN, decodeText, scanOff } from '../lib/share-items.mjs';
import { Shares, shareHandler } from '../lib/share.mjs';

const tmp = () => mkdtempSync(path.join(os.tmpdir(), 'share-items-test-'));
const ID = '11111111-2222-3333-4444-555555555555';
const store = (opts = {}) => { const d = tmp(); const audit = new Audit({ file: path.join(d, 'audit.jsonl') }); const s = new ShareItems({ file: path.join(d, 'items.json'), dir: path.join(d, 'items'), audit, log: { log() {}, error() {} }, ...opts }); return { d, s, audit }; };
const lines = async (a) => { await a.q; return readFileSync(a.file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)); };

/* ----- the scan ----- */
test('scan: finds keys, tokens, passwords, card numbers; samples are masked; placeholders are not findings', () => {
	const t = ['line one', 'ANTHROPIC_API_KEY=sk-' + 'ant-api03-abcdefghijklmnopqrstuvwxyz0123456789', 'gh: gh' + 'p_0123456789abcdefghijABCDEFGHIJ012345', 'AKIAABCDEFGHIJKLMNOP', // secret-scan:fake
		'url postgres://bob:s3cretpw@db.example.com/x', 'password: "hunter2hunter"', 'card 4111 1111 1111 1111', '-----' + 'BEGIN RSA PRIVATE KEY-----', 'Authorization: Bearer abcdefghijklmnop.qrstu',
		'token = ${GITHUB_TOKEN}', 'api_key: <your key here>', 'timeout = 30', 'the password is in the vault', 'const secret = process.env.SECRET', 'card 1234 5678 9012 3456'].join('\n');
	const f = scanText(t), kinds = f.map((x) => x.kind);
	for (const k of ['Anthropic API key', 'GitHub token', 'AWS access key', 'Password in a URL', 'Password or key', 'Payment card number', 'Private key', 'Authorization header']) assert.ok(kinds.includes(k), k);
	assert.equal(f.find((x) => x.kind === 'GitHub token').line, 3);
	assert.equal(kinds.filter((k) => k === 'Payment card number').length, 1, 'a number that fails Luhn is not a card');
	for (const x of f) { assert.doesNotMatch(x.sample, /hunter2hunter|s3cretpw|0123456789abcdefghij|ABCDEFGHIJKLMNOP|1111 1111/, `masked: ${x.sample}`); }
	assert.ok(!f.some((x) => /GITHUB_TOKEN|your key/.test(x.sample)), 'placeholders are not reported');
	assert.equal(scanText('Nothing to see here.\nconst x = 1;').length, 0);
	assert.match(mask('abcdefghijklmnopqrstuvwxyz'), /^abcd… \(26 characters\)$/);
});
test('scan: a private key without its END line is removed with everything after it; the re-scan cannot come back clean with its body left', () => {
	const t = 'the key:\n-----' + 'BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gt\nQyNTUxOQAAACBb';
	const r = redactText(t);
	assert.equal(r, 'the key:\n[redacted private key, and everything after it]'); assert.equal(scanText(r).length, 0);
	assert.ok(scanText('b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQ').some((f) => f.kind === 'Private key'), 'an OpenSSH body alone is a key'); // secret-scan:fake
});
test('scan: names ending in _KEY, quoted values with spaces, commands, .netrc, cookies, random-looking strings; code references are not secrets', () => {
	const kinds = (s) => scanText(s).map((f) => f.kind);
	for (const s of ['SECRET_KEY=django-insecure-abcdefgh12345', 'OPENAI_KEY: abcdefghijklmnop', 'password = "correct horse battery"', 'curl -u bob:hunter22 https://x', 'mysql -uroot -pS3cretPw db',
		'machine example.com login bob password p4ssw0rd', 'tskey-auth-kAbCdEfGh1CNTRL-abcdefghijklmnopqrstu', 'Cookie: session=abcdef0123456789xyz', 'here: Zq8sK2mP0xVb7nT4wR9yL1cH6gF3jD5aE']) // secret-scan:fake
		assert.ok(kinds(s).length >= 1, s);
	for (const s of ['const token = l.token;', 'password: req.body.password', 'token = randomBytes(16).toString("hex")', 'key: value', 'integrity: "sha512-AbCdEf0123456789AbCdEf0123456789AbCdEf0123456789"', 'path /usr/lib/node_modules/three/examples/jsm/loaders/STLLoader', 'id 0b9c2f5e-1a2b-4c3d-8e9f-0a1b2c3d4e5f', 'api_key = API_KEY'])
		assert.deepEqual(kinds(s), [], s);
	// line numbers in one pass, right at the far end of a long text
	const long = 'x\n'.repeat(50_000) + 'gh' + 'p_0123456789abcdefghijABCDEFGHIJ012345';
	assert.equal(scanText(long)[0].line, 50_001);
});
test('scan (second review): a key body without BEGIN goes with everything after it; real secrets the code filters used to skip; no slow inputs', () => {
	const pk = 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7VJTUt9Us8cKjMzEfYyjiWA4R4/M2bS1GB4t7NXp98C3SC6dVMvDuictGeurT8jNbvJZHtCSuYEvuNMoSfm76oqFvAp8Gy0iz5sxjZmSnXyCdPEovGhLa0VzMaQ8s+CLOyS56YyCFGeJZ\nqgtzJ6GR3eqoYSW9b9UMvkBpZODSctWSNGj3P7jRFDO5VoTwCQAWbFnOjDfH5Ulgp2PKSQnSJP3AJLQNFNe7br1XbrhV//eO+t51mIpGSDCUv3E0DDFcWDTH9cXDTTlRZVEiR2BwpZOOkE/Z0/BVnhZYL71oZV34bKfWjQIt6V/isSMahdsAASACp4ZTGtwiVuNd9tybC\nAgMBAAECggEBAKTmjaS6tkK8BlPXClTQ2vpz/N6uxDeS35mXpqasqskVlaAidgg/sWqpjXDbXr93otIMLlWsM+X0CqMDgSXKejLS2jx4GDjI1ZTXg++0AMJ8sJ74pWzVDOfmCEQ/7wXs3+cbnXhKriO8Z036q92Qc1+N87SI38nkGa0ABH9CN83HmQqt4fB7UdHz';
	for (const body of [pk, 'b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAABlwAAAAdzc2gtcn\nNhAAAAAwEAAQAAAYEAxyz0bQ8Ytsm/ab+cd/ef+ghi/jk+lmn/op+qrs/tuv+wx/yz']) { // secret-scan:fake
		const t = 'part of it:\n' + body + '\nthanks';
		assert.ok(scanText(t).some((f) => f.kind === 'Private key'), 'a headerless body is a key');
		const r = redactText(t); assert.equal(r, 'part of it:\n[redacted private key, and everything after it]'); assert.equal(scanText(r).length, 0);
	}
	for (const s of ['TOTP_SECRET=JBSWY3DPEHPK3PXP', 'api_key: ABCD1234EFGH5678IJKL', 'password=Spring.Time2024', 'client_secret = "Xk29.Lm38Qz"', 'DB_PASSWORD=Tr0ub4dor(3x', 'password: Passw0rd[1x', 'JWT_SIGNING_KEY=abcdefghijklmnop', 'STORAGE_ACCOUNT_KEY=abcdefgh12345678'])
		assert.ok(scanText(s).length >= 1, s);
	const N = 256 << 10;
	for (const t of ['\n'.repeat(N), ' '.repeat(N), 'mysql '.repeat(N / 6), 'Cookie:\n'.repeat(N / 8), 'password='.repeat(N / 9), 'ab/'.repeat(N / 3)]) {
		const t0 = performance.now(); scanText(t); redactText(t); assert.ok(performance.now() - t0 < 1500, `slow on ${JSON.stringify(t.slice(0, 12))}`);
	}
});
test('text: UTF-16 is read by its byte-order mark; NUL-riddled text is not text (not checked rather than scanned as garbage)', async () => {
	const s = 'API_KEY=sk-' + 'ant-api03-abcdefghijklmnopqrstuvwxyz0123456789';
	assert.equal(decodeText(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(s, 'utf16le')])), s);
	const be = Buffer.from(s, 'utf16le'); be.swap16(); assert.equal(decodeText(Buffer.concat([Buffer.from([0xfe, 0xff]), be, Buffer.from([0x41])])), s, 'big-endian, odd length');
	assert.equal(decodeText(Buffer.from(s, 'utf16le')), null, 'UTF-16 without a mark: NUL bytes');
	const d = tmp(), f = path.join(d, 'out.log'); writeFileSync(f, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(s, 'utf16le')]));
	const { s: st } = store(); const c = await st.checkFile({ session: ID, real: f });
	assert.equal(c.checked, true); assert.equal(c.findings.length >= 1, true, 'the secret in a UTF-16 file is found');
	const r = await st.create(c.draft, { redact: true }); assert.equal(readFileSync(st.pathOf(r.token, 'bin'), 'utf8'), 'API_KEY=[redacted]', 'served as the UTF-8 that was scanned');
	st.close();
});
test('big text is scanned off the event loop, with the same answer', async () => {
	const t = 'lorem ipsum\n'.repeat(40_000) + 'password=hunter2hunter\n';
	const a = await scanOff(t), b = { findings: scanText(t) };
	assert.deepEqual(a.findings, b.findings); assert.equal(a.findings[0].line, 40_001);
	const r = await scanOff(t, { redact: true }); assert.ok(r.text.endsWith('password=[redacted]\n')); assert.equal(r.findings.length, 0);
});
test('scan: redact replaces every finding and leaves the rest', () => {
	const t = 'key sk-' + 'ant-api03-abcdefghijklmnopqrstuvwxyz0123456789 and password=hunter2hunter, fine text\n-----' + 'BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----';
	const r = redactText(t);
	assert.equal(scanText(r).length, 0, r);
	assert.match(r, /fine text/); assert.doesNotMatch(r, /hunter2|abcdefghijklmnop|\nabc\n/);
});

/* ----- the store ----- */
test('reply: a draft, then a link only with confirm when the scan found something; frozen text; audit', async () => {
	const { s, audit } = store();
	const d = await s.checkReply({ session: ID, ref: 'u.0', text: 'Here: gh' + 'p_0123456789abcdefghijABCDEFGHIJ012345', title: 'My chat' });
	assert.equal(d.findings.length, 1); assert.equal(d.canRedact, true); assert.equal(d.title, 'Reply · My chat');
	await assert.rejects(s.create(d.draft, {}), (e) => e.status === 409, 'no confirm: refused');
	await assert.rejects(s.create('nope', { confirm: true }), (e) => e.status === 410, 'an unknown draft');
	await assert.rejects(s.create(d.draft, { confirm: true, days: 3 }), (e) => e.status === 400, 'expiry must be 0, 1, 7 or 30');
	const r = await s.create(d.draft, { confirm: true, title: 'Shared‮ reply\u0000' });
	assert.match(r.token, ITEM_TOKEN); assert.equal(r.title, 'Shared reply', 'control and format characters out of the title');
	assert.equal(await s.replyText(s.open(r.token)), 'Here: gh' + 'p_0123456789abcdefghijABCDEFGHIJ012345');
	await assert.rejects(s.create(d.draft, { confirm: true }), (e) => e.status === 410, 'a draft makes one link');
	const twice = await s.checkReply({ session: ID, ref: 'u.0', text: 'two taps', title: 'T' });
	const both = await Promise.allSettled([s.create(twice.draft, {}), s.create(twice.draft, {})]);
	assert.deepEqual(both.map((x) => x.status).sort(), ['fulfilled', 'rejected'], 'two taps at once: one link');
	const c = await s.checkReply({ session: ID, ref: 'u.0', text: 'clean text', title: 'T' });
	assert.equal(c.findings.length, 0); const r2 = await s.create(c.draft, {}); assert.ok(r2.token, 'nothing found: no confirm needed');
	const red = await s.checkReply({ session: ID, ref: 'u.1', text: 'pw: password=hunter2hunter ok', title: 'T' });
	const r3 = await s.create(red.draft, { redact: true });
	assert.equal(await s.replyText(r3), 'pw: password=[redacted] ok', 'redact: no confirm needed once nothing is left'); assert.equal(r3.redacted, true);
	assert.equal(statSync(s.pathOf(r.token, 'json')).mode & 0o777, 0o600); assert.equal(statSync(s.dir).mode & 0o777, 0o700);
	assert.equal(statSync(s.file).mode & 0o777, 0o600);
	const a = await lines(audit); assert.deepEqual(a.map((x) => x.ev), ['create', 'create', 'create', 'create']); assert.equal(a[0].findings, 1);
	assert.equal(JSON.stringify(a).includes('ghp_'), false, 'the audit never holds the content');
});
test('file: read through one handle; symlinks, directories, FIFOs and big files refused; the copy is frozen', async () => {
	const d = tmp(), f = path.join(d, 'notes.md'); writeFileSync(f, '# Notes\nplain');
	symlinkSync(f, path.join(d, 'link.md'));
	await assert.rejects(readExact(path.join(d, 'link.md')), (e) => e.status === 403, 'a symlink as the last part');
	await assert.rejects(readExact(d), (e) => e.status === 400, 'a directory');
	execFileSync('mkfifo', [path.join(d, 'pipe')]); await assert.rejects(readExact(path.join(d, 'pipe')), (e) => e.status === 400, 'a FIFO (opened without blocking)');
	writeFileSync(path.join(d, 'big.txt'), 'x'.repeat(2000)); await assert.rejects(readExact(path.join(d, 'big.txt'), 1000), (e) => e.status === 413);
	const { s } = store();
	const c = await s.checkFile({ session: ID, real: f });
	assert.equal(c.view, 'markdown'); assert.equal(c.checked, true); assert.equal(c.findings.length, 0); assert.equal(c.name, 'notes.md');
	const r = await s.create(c.draft, { days: 7 });
	writeFileSync(f, '# Changed\ngh' + 'p_0123456789abcdefghijABCDEFGHIJ012345');
	assert.equal(readFileSync(s.pathOf(r.token, 'bin'), 'utf8'), '# Notes\nplain', 'the link keeps what was checked');
	assert.ok(r.expires > Date.now() + 6.9 * 86400_000 && r.expires < Date.now() + 7.1 * 86400_000);
	// a picture cannot be checked: confirm needed even with no findings
	const png = path.join(d, 'pic.png'); writeFileSync(png, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0]));
	const p = await s.checkFile({ session: ID, real: png }); assert.equal(p.checked, false); assert.equal(p.canRedact, false);
	await assert.rejects(s.create(p.draft, {}), (e) => e.status === 409); assert.ok((await s.create(p.draft, { confirm: true })).token);
	// a text file with a secret may be redacted
	writeFileSync(path.join(d, 'cfg.txt'), 'API_KEY=sk-' + 'ant-api03-abcdefghijklmnopqrstuvwxyz0123456789\nname=x');
	const t = await s.checkFile({ session: ID, real: path.join(d, 'cfg.txt') }); assert.equal(t.canRedact, true);
	const rt = await s.create(t.draft, { redact: true }); assert.equal(readFileSync(s.pathOf(rt.token, 'bin'), 'utf8'), 'API_KEY=[redacted]\nname=x');
});
test('views: what the public page does with each kind of file', () => {
	for (const [n, v] of [['a.md', 'markdown'], ['a.csv', 'csv'], ['a.TSV', 'csv'], ['a.png', 'image'], ['a.svg', 'image'], ['a.mp4', 'video'], ['a.mp3', 'audio'], ['a.pdf', 'pdf'], ['a.docx', 'office'], ['a.pptx', 'office'],
		['a.stl', 'model'], ['a.glb', 'model'], ['a.step', 'download'], ['a.html', 'text'], ['a.py', 'text'], ['Makefile', 'text'], ['a.zip', 'download'], ['a.xlsx', 'download']]) assert.equal(viewOf(n, Buffer.from('text')), v, n);
	assert.equal(viewOf('blob.bin', Buffer.from([0, 1, 2])), 'download'); assert.equal(viewOf('README-ish', Buffer.from('hello')), 'text');
});
test('expiry, revoke and the switch: the link stops at once and its copy is deleted', async () => {
	let now = Date.now(), on = true;
	const { s, audit } = store({ now: () => now, isOn: () => on });
	const mk = async (days) => s.create((await s.checkReply({ session: ID, ref: 'u.0', text: 'hello', title: 'T' })).draft, { days });
	const a = await mk(1), b = await mk(0), c = await mk(30);
	assert.ok(s.open(a.token) && s.open(b.token) && s.open(c.token));
	on = false; assert.equal(s.open(a.token), null, 'switch off: nothing opens'); on = true;
	assert.equal(s.open('0'.repeat(32)), null); assert.equal(s.open(a.token.toUpperCase()), null); assert.equal(s.open('../' + a.token), null);
	now += 86400_000 + 1; assert.equal(s.open(a.token), null, 'expired');
	await new Promise((r) => setTimeout(r, 50));
	assert.equal(existsSync(s.pathOf(a.token, 'json')), false, 'its copy is gone');
	assert.ok(s.open(b.token), 'never expires'); assert.ok(s.open(c.token));
	assert.equal(await s.revoke(b.token), true); assert.equal(s.open(b.token), null); assert.equal(existsSync(s.pathOf(b.token, 'json')), false);
	assert.equal(await s.revoke(b.token), false, 'twice');
	now += 30 * 86400_000; await s.sweep(); assert.equal(s.list().length, 0, 'the sweep takes the rest');
	assert.deepEqual((await lines(audit)).map((x) => x.ev), ['create', 'create', 'create', 'expired', 'revoked', 'expired']);
	// a restart keeps the links
	const again = new ShareItems({ file: s.file, dir: s.dir, log: { log() {}, error() {} } }); await again.ready; assert.equal(again.list().length, 0);
	s.close(); again.close();
});
test('audit: a view once per 10 minutes per address and link', async () => {
	const a = new Audit({ file: path.join(tmp(), 'a.jsonl') });
	assert.equal(a.view({ link: 'abcd1234' }, '1.2.3.4'), true); assert.equal(a.view({ link: 'abcd1234' }, '1.2.3.4'), false);
	assert.equal(a.view({ link: 'abcd1234' }, '5.6.7.8'), true); assert.equal(a.view({ link: 'ffff0000' }, '1.2.3.4'), true);
	assert.equal((await lines(a)).length, 3); assert.equal(statSync(a.file).mode & 0o777, 0o600);
});

/* ----- the public listener ----- */
async function serve({ items, shares }) {
	const d = tmp(); writeFileSync(path.join(d, 'index.html'), '<!doctype html><title>Shared chat</title><p>page</p>'); writeFileSync(path.join(d, 'share.js'), '1');
	mkdirSync(path.join(d, 'pub', 'js'), { recursive: true }); writeFileSync(path.join(d, 'pub', 'js', 'model-view.js'), "import { h } from '/js/core.js'; const V3 = '/vendor/3d/';"); writeFileSync(path.join(d, 'pub', 'js', 'app.js'), 'secret page code');
	const F = { 'index.html': path.join(d, 'index.html'), 'share.js': path.join(d, 'share.js') }, files = (n) => (Object.hasOwn(F, n) ? F[n] : null);
	const audit = new Audit({ file: path.join(d, 'audit.jsonl') });
	const chat = { dataDir: d, view: async () => null };
	const srv = http.createServer(shareHandler({ shares, chat, trusted: (req) => req.headers['x-test-ip'] || 'local', files, historyCut: () => 0, items, audit, pub: path.join(d, 'pub') }));
	await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
	return { base: `http://127.0.0.1:${srv.address().port}`, audit, close: () => srv.close() };
}
test('listener: a reply link answers its page (title only), its data and nothing else; wrong, revoked, expired and switched-off links are the same 404', async () => {
	let now = Date.now();
	const shares = new Shares({ file: path.join(tmp(), 'share.json') }); shares.setEnabled(true);
	const { s } = store({ isOn: () => shares.enabled, now: () => now });
	const r = await s.create((await s.checkReply({ session: ID, ref: 'u.0', text: 'The SECRET-FREE reply body', title: 'Chat' })).draft, { title: 'A <b>reply</b>', days: 1 });
	const S = await serve({ items: s, shares });
	try {
		const page = await fetch(`${S.base}/s/${r.token}`), html = await page.text();
		assert.equal(page.status, 200);
		assert.ok(html.includes('<title>A &lt;b&gt;reply&lt;/b&gt;</title>') && html.includes('<meta property="og:title" content="A &lt;b&gt;reply&lt;/b&gt;">'));
		assert.equal(html.includes('SECRET-FREE'), false, 'link previews get the title, never the content');
		const csp = page.headers.get('content-security-policy');
		assert.match(csp, /^sandbox allow-scripts/); assert.doesNotMatch(csp, /allow-same-origin/); assert.match(csp, /frame-ancestors 'none'/);
		assert.match(page.headers.get('x-robots-tag'), /noindex/); assert.equal(page.headers.get('referrer-policy'), 'no-referrer'); assert.equal(page.headers.get('set-cookie'), null);
		const data = await (await fetch(`${S.base}/s/${r.token}/data`)).json();
		assert.equal(data.item.kind, 'reply'); assert.deepEqual(data.events.map((e) => e.blocks[0].text), ['The SECRET-FREE reply body']);
		assert.equal(JSON.stringify(data).includes(ID), false, 'no chat id'); assert.equal(data.suggest, false);
		assert.equal((await (await fetch(`${S.base}/s/${r.token}/data?epoch=${data.epoch}&after=1`)).json()).events.length, 0);
		for (const bad of [`/s/${r.token}/older`, `/s/${r.token}/raw`, `/s/${r.token}/page/1.png`, `/s/${r.token}/cache/a.png`, `/s/${r.token}/data/x`, `/s/${r.token}/..%2f..%2fapi`, `/s/${r.token.toUpperCase()}`, `/s/${r.token}x`, '/api/share-items', '/api/sessions', '/', '/uploads/x', `/s/${'0'.repeat(32)}`])
			assert.equal((await fetch(S.base + bad)).status, 404, bad);
		assert.equal((await fetch(`${S.base}/s/${r.token}/suggest`, { method: 'POST', body: '{}' })).status, 404, 'nothing can be posted to an item');
		assert.equal((await fetch(`${S.base}/s/${r.token}`, { method: 'DELETE' })).status, 405);
		await S.audit.q; await new Promise((ok) => setTimeout(ok, 30)); assert.ok(readFileSync(path.join(path.dirname(s.file), 'audit.jsonl'), 'utf8').includes('"ev":"view"'), 'a page load is in the audit');
		shares.setEnabled(false); assert.equal((await fetch(`${S.base}/s/${r.token}`)).status, 404, 'switch off'); shares.setEnabled(true);
		now += 86400_000 + 5; assert.equal((await fetch(`${S.base}/s/${r.token}/data`)).status, 404, 'expired');
		const r2 = await s.create((await s.checkReply({ session: ID, ref: 'u.0', text: 'x', title: 'C' })).draft, {});
		assert.equal((await fetch(`${S.base}/s/${r2.token}/data`)).status, 200); await s.revoke(r2.token);
		assert.equal((await fetch(`${S.base}/s/${r2.token}/data`)).status, 404, 'revoked');
		// a chat's link never answers an item's paths
		const ct = shares.share(ID).token; assert.equal((await fetch(`${S.base}/s/${ct}/raw`)).status, 404);
	} finally { S.close(); s.close(); }
});
test('listener: a file link serves its frozen copy, sandboxed, never as HTML; ranges; pages only up to what was rendered; a cap on bytes per address', async () => {
	const shares = new Shares({ file: path.join(tmp(), 'share.json') }); shares.setEnabled(true);
	const { s } = store({ isOn: () => shares.enabled });
	const d = tmp(), f = path.join(d, 'page.html'); writeFileSync(f, '<script>alert(1)</script><h1>hi</h1>');
	const r = await s.create((await s.checkFile({ session: ID, real: f })).draft, {});
	writeFileSync(path.join(d, 'blob.zip'), Buffer.from([0x50, 0x4b, 3, 4, 0, 1, 2, 3, 4, 5]));
	const z = await s.create((await s.checkFile({ session: ID, real: path.join(d, 'blob.zip') })).draft, { confirm: true });
	const S = await serve({ items: s, shares });
	try {
		const raw = await fetch(`${S.base}/s/${r.token}/raw`);
		assert.equal(raw.status, 200); assert.equal(raw.headers.get('content-type'), 'text/plain; charset=utf-8', 'HTML is text');
		assert.match(raw.headers.get('content-security-policy'), /^sandbox; default-src 'none'/); assert.equal(raw.headers.get('x-content-type-options'), 'nosniff');
		assert.match(raw.headers.get('content-disposition'), /^inline; filename\*=UTF-8''page\.html$/);
		assert.equal(await raw.text(), '<script>alert(1)</script><h1>hi</h1>');
		const part = await fetch(`${S.base}/s/${r.token}/raw`, { headers: { range: 'bytes=8-13' } });
		assert.equal(part.status, 206); assert.equal(await part.text(), 'alert('); assert.match(part.headers.get('content-range'), /^bytes 8-13\/\d+$/);
		assert.equal((await fetch(`${S.base}/s/${r.token}/raw`, { headers: { range: 'bytes=999-' } })).status, 416);
		assert.match((await fetch(`${S.base}/s/${r.token}/raw?dl=1`)).headers.get('content-disposition'), /^attachment/);
		const zr = await fetch(`${S.base}/s/${z.token}/raw`); assert.equal(zr.headers.get('content-type'), 'application/octet-stream'); assert.match(zr.headers.get('content-disposition'), /^attachment/, 'no preview: always a download');
		assert.equal((await fetch(`${S.base}/s/${r.token}/page/1.png`)).status, 404, 'no pages were rendered');
		const pd = path.join(d, 'x.pdf'); writeFileSync(pd, '%PDF-1.4\n%%EOF\n');
		const pc = await s.checkFile({ session: ID, real: pd }); assert.equal(pc.partial, true, 'a PDF is only partly checked');
		await assert.rejects(s.create(pc.draft, {}), (e) => e.status === 409, 'so it needs the tick');
		const pl = await s.create(pc.draft, { confirm: true }); const praw = await fetch(`${S.base}/s/${pl.token}/raw`);
		assert.match(praw.headers.get('content-disposition'), /^attachment/, 'a PDF is only a download'); assert.match(praw.headers.get('content-security-policy'), /^sandbox/);
		assert.equal(readdirSync(s.dir).filter((n) => n.startsWith(pl.token)).length, 1, 'one copy (no second .pdf)');
		for (const bad of [`/s/${r.token}/raw/..%2f..%2fetc%2fpasswd`, `/s/${r.token}/raw/x`, `/s/${r.token}/bin`, `/s/${r.token}/json`, `/s/${r.token}/page/0.png`, `/s/${r.token}/page/..%2f1.png`])
			assert.equal((await fetch(S.base + bad)).status, 404, bad);
		const data = await (await fetch(`${S.base}/s/${r.token}/data`)).json();
		assert.deepEqual({ kind: data.item.kind, view: data.item.view, name: data.item.name }, { kind: 'file', view: 'text', name: 'page.html' }); assert.equal(data.events.length, 0);
		assert.equal(JSON.stringify(data).includes(d), false, 'no path');
		let last = 0; for (let i = 0; i < 62; i++) last = (await fetch(`${S.base}/s/${r.token}/raw`, { headers: { 'x-test-ip': '9.9.9.9' } })).status;
		assert.equal(last, 429, 'bytes: 60 a minute per address');
		assert.equal((await fetch(`${S.base}/s/${r.token}/raw`, { headers: { 'x-test-ip': '8.8.8.8' } })).status, 200, 'another address is not held up');
	} finally { S.close(); s.close(); }
});
test('listener: the preview modules are a fixed list, their paths pointed under /s/_/', async () => {
	const shares = new Shares({ file: path.join(tmp(), 'share.json') });
	const { s } = store();
	const S = await serve({ items: s, shares });
	try {
		const m = await fetch(`${S.base}/s/_/js/model-view.js`); assert.equal(m.status, 200);
		assert.equal(await m.text(), "import { h } from '/s/_/js/core.js'; const V3 = '/s/_/3d/';");
		for (const bad of ['/s/_/js/app.js', '/s/_/js/..%2fapp.js', '/s/_/js/', '/s/_/3d/occt/worker.js', '/s/_/3d/occt/occt-import-js.wasm', '/s/_/3d/../../package.json', '/s/_/3d/nope.js']) assert.equal((await fetch(S.base + bad)).status, 404, bad);
	} finally { S.close(); s.close(); }
});
