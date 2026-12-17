// The insight lookups' file access (lib/meeting-search.mjs): search_notes (rg) and read_file. No network, no model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { searchNotes, readNote, okFile, redact, realRoot, SL, EXTS } from '../lib/meeting-search.mjs';
import { rootsFor } from '../lib/meeting-insights.mjs';
import { verifySource } from '../lib/meeting-insights.mjs';

const until = async (f, ms = 5000) => { const end = Date.now() + ms; while (!(await f()) && Date.now() < end) await new Promise((x) => setImmediate(x)); assert.ok(await f(), 'timed out'); };
const mk = mkdirSync;
const tree = () => {
	const root = mkdtempSync(path.join(tmpdir(), 'msearch-')), proj = path.join(root, 'proj'), out = path.join(root, 'outside');
	for (const d of ['docs', 'node_modules/x', 'data', '.hidden']) mk(path.join(proj, d), { recursive: true }); mk(out);
	const w = (f, t) => writeFileSync(path.join(proj, f), t);
	w('docs/pins.md', 'The pins are 12 mm wide.\n'); w('.env', 'pinsecret=hunter2 pins\n'); w('docs/api-token.txt', 'pins token abc\n'); w('docs/creds.pem', 'pins -----BEGIN\n'); w('node_modules/x/a.md', 'pins in modules\n');
	w('data/log.md', 'pins in data\n'); w('.hidden/h.md', 'pins hidden\n'); w('docs/notes.md', 'pins password: hunter2hunter2 and key sk-abcdefghijklmnopqrstuvwx\n'); w('docs/img.png', 'pins'); // secret-scan:fake
	writeFileSync(path.join(out, 'o.md'), 'pins outside\n'); symlinkSync(out, path.join(proj, 'docs', 'link')); symlinkSync(path.join(out, 'o.md'), path.join(proj, 'docs', 'olink.md'));
	return { root, proj, out };
};
test('search_notes: fixed roots, text docs only, no secrets, hidden, symlinks, modules or data; capped; scrubbed', async () => {
	const t = tree();
	try {
		const r = await searchNotes('pins', [t.proj]);
		const files = [...new Set(r.text.split('\n').map((l) => l.split(':')[0]))].map((f) => path.relative(t.proj, f)).filter(Boolean).sort();
		assert.deepEqual(files, ['docs/notes.md', 'docs/pins.md']);
		assert.doesNotMatch(r.text, /hunter2hunter2|sk-abcdef/); assert.match(r.text, /\[redacted\]/);
		assert.match((await searchNotes('nothing-like-this', [t.proj])).text, /no matches/);
		assert.ok((await searchNotes('x', [t.proj])).error, 'too short');
		// a result cap
		for (let i = 0; i < 80; i++) writeFileSync(path.join(t.proj, 'docs', `f${i}.md`), 'cap line\n');
		const big = await searchNotes('cap line', [t.proj]); assert.ok(big.text.split('\n').length <= SL.MAX_LINES + 1); assert.match(big.text, /left out/);
	} finally { rmSync(t.root, { recursive: true, force: true }); }
});
test('search_notes: the rg child is SIGKILLed with its group at the time limit and on abort', async () => {
	const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
	let grand;
	const fake = (bin, args, o) => { assert.ok(o.detached, 'own process group'); const c = spawn('sh', ['-c', 'sleep 60 & echo $!; wait'], { ...o, stdio: ['ignore', 'pipe', 'ignore'] }); c.stdout.once('data', (d) => { grand = Number(String(d).trim()); }); return c; };
	const r = await searchNotes('anything', ['/tmp'], { spawnFn: fake, limitMs: 100 });
	assert.match(r.text, /search stopped after/);
	await until(() => grand && !alive(grand));
	grand = null; const ac = new AbortController(); const p = searchNotes('anything', ['/tmp'], { spawnFn: fake, limitMs: 60_000, signal: ac.signal });
	await until(() => grand); ac.abort(); assert.equal((await p).error, 'cancelled'); await until(() => !alive(grand));
});
test('read_file: only under the roots, document types, no secret names (as given or after realpath), size cap, scrubbed', async () => {
	const t = tree(); const roots = [t.proj];
	try {
		assert.match((await readNote(path.join(t.proj, 'docs/pins.md'), roots)).text, /12 mm/);
		for (const f of ['.env', 'docs/api-token.txt', 'docs/creds.pem', 'node_modules/x/a.md', 'data/log.md', 'docs/img.png', 'docs/link/o.md', 'docs/olink.md', '../outside/o.md', 'nope.md']) assert.ok((await readNote(path.join(t.proj, f), roots)).error, f);
		assert.ok((await readNote('/etc/passwd', roots)).error);
		assert.doesNotMatch((await readNote(path.join(t.proj, 'docs/notes.md'), roots)).text, /hunter2hunter2/);
		writeFileSync(path.join(t.proj, 'docs/huge.md'), 'x'.repeat(SL.MAX_FILE + 10)); assert.match((await readNote(path.join(t.proj, 'docs/huge.md'), roots)).error, /too large/);
		assert.equal(await verifySource({ kind: 'file', ref: path.join(t.proj, 'docs/pins.md') }, roots), true);
		assert.equal(await verifySource({ kind: 'file', ref: path.join(t.proj, '.env') }, roots), false);
	} finally { rmSync(t.root, { recursive: true, force: true }); }
});


test('redact: the shapes a note may hold a secret in', () => {
	const cases = [
		['"db_password": "hunter2hunter2"', /hunter2hunter2/], ['STRIPE_SECRET_KEY=sk_live_abcdefghijklmnop', /sk_live_abcdefghijklmnop/], ['POSTGRES_PASSWORD=s3cr3tpass', /s3cr3tpass/], // secret-scan:fake
		['client_secret: abcd1234efgh', /abcd1234efgh/], ['my_token = zzzz9999yyyy', /zzzz9999yyyy/], ['aws_secret_access_key=wJalrXUtnFEMI/K7MDENG', /wJalrXUtnFEMI/],
		['DATABASE_URL=postgres://admin:pw0rd-long@db.example.com/prod', /pw0rd-long/], ['Authorization: Bearer abcdefghijklmnop.qrstuv', /abcdefghijklmnop/],
		['password: "p4ss w0rd"', /p4ss/], ["API_KEY='k3y-valu3-1234'", /k3y-valu3/], ['-----BEGIN RSA PRIV' + 'ATE KEY-----\nMIIEabc\n-----END RSA PRIV' + 'ATE KEY-----', /MIIEabc/], ['token=gh' + 'p_abcdefghijklmnopqrstuvwx', /ghp_abcdefgh/]];
	for (const [text, leak] of cases) { const r = redact(text); assert.doesNotMatch(r, leak, text); assert.match(r, /\[redacted\]/, text); }
	assert.equal(redact('The pins are 12 mm.'), 'The pins are 12 mm.');
	assert.match(redact('db_password: x1y2z3'), /^db_password: \[redacted\]$/, 'the name stays, so the note still reads');
	assert.match(redact('postgres://u:pw1234@h/db'), /^postgres:\/\/u:\[redacted\]@h\/db$/);
});

test('extensions and names: no settings-type files; secret names refused in any case, as a stem or a directory', async () => {
	for (const x of ['ini', 'cfg', 'toml', 'sh', 'env']) assert.ok(!EXTS.includes(x), x);
	const root = mkdtempSync(path.join(tmpdir(), 'mname-')); mk(path.join(root, 'Settings'), { recursive: true });
	const names = ['.ENV', 'Config.json', 'CONFIG.yaml', 'settings.md', 'Settings.JSON', 'Secrets.txt', 'CREDENTIALS.md', 'Credentials.TXT', 'App.Config.json'.replace('App.', ''), 'Id_RSA.md', 'AUTH.JSON', 'Voice.JSON', 'My-TOKEN-notes.md', 'x.PEM', 'setup.toml', 'run.sh', 'notes.INI', 'Settings/a.md'];
	for (const n of names) writeFileSync(path.join(root, n), 'pins marker\n');
	writeFileSync(path.join(root, 'settings-and-prefs.md'), 'pins marker\n'); writeFileSync(path.join(root, 'plan.MD'), 'pins marker\n');
	try {
		for (const n of names) assert.ok((await okFile(path.join(root, n), [root])).error, n);
		assert.ok(!(await okFile(path.join(root, 'settings-and-prefs.md'), [root])).error, 'a name that only starts with settings is a document');
		assert.ok(!(await okFile(path.join(root, 'plan.MD'), [root])).error);
		const r = await searchNotes('pins marker', [root]);
		assert.deepEqual([...new Set(r.text.split('\n').map((l) => path.basename(l.split(':')[0])))].sort(), ['plan.MD', 'settings-and-prefs.md']);
	} finally { rmSync(root, { recursive: true, force: true }); }
});

test('rg arguments: a query that looks like an option is a pattern (-e), the roots come after --, nothing the model names reaches the command line', async () => {
	let args;
	const fake = (bin, a) => { args = a; const c = new EventEmitter(); c.stdout = new EventEmitter(); c.pid = 999_999; setImmediate(() => c.emit('close', 0)); return c; };
	const root = mkdtempSync(path.join(tmpdir(), 'marg-'));
	try {
		for (const q of ['--pre=/bin/sh', '--pre', '-f /etc/passwd', '--files', '-e x --follow']) {
			await searchNotes(q, [root], { spawnFn: fake });
			const i = args.indexOf('-e'); assert.equal(args[i + 1], q.slice(0, 200).trim(), q);
			assert.equal(args[i + 2], '--'); assert.deepEqual(args.slice(i + 3), [await realRoot(root)]);
			assert.ok(args.includes('-F') && args.includes('--no-follow') && args.includes('--no-config') && args.includes('--max-filesize') && args.includes('--max-depth'));
			assert.ok(!args.slice(0, i).some((x) => x === q), 'the query is only ever the -e value');
		}
	} finally { rmSync(root, { recursive: true, force: true }); }
});

test('where is an enum: anything else means all the job\'s own roots, never a path', () => {
	const job = { meetingsDir: '/m', mem: ['/mem'], projectDir: '/p' };
	assert.deepEqual(rootsFor(job, 'meetings'), ['/m']); assert.deepEqual(rootsFor(job, 'files'), ['/p']); assert.deepEqual(rootsFor(job, 'notes'), ['/mem', '/p/CLAUDE.md']);
	for (const w of ['/etc', '../..', '--pre', undefined, { x: 1 }, 'ALL']) assert.deepEqual(rootsFor(job, w), ['/m', '/mem', '/p/CLAUDE.md', '/p'], String(w));
	assert.deepEqual(rootsFor({ mem: [] }, 'all'), [], 'no meetings folder and no project folder: nothing');
});

test('a root that is a symlink leaving its folder is dropped before rg runs; a real one is searched by its real path', async () => {
	const t = tree(), elsewhere = mkdtempSync(path.join(tmpdir(), 'melse-')), link = path.join(t.root, 'linked');
	writeFileSync(path.join(elsewhere, 'x.md'), 'pins elsewhere\n'); symlinkSync(elsewhere, link);
	try {
		assert.equal(await realRoot(link), null); assert.equal(await realRoot(path.join(t.root, 'nope')), null);
		assert.equal(await realRoot(t.proj), (await import('node:fs')).realpathSync(t.proj));
		assert.match((await searchNotes('pins', [link])).text, /nothing to search/);
		assert.match((await searchNotes('pins', [link, t.proj])).text, /pins\.md/);
		assert.doesNotMatch((await searchNotes('pins', [link, t.proj])).text, /elsewhere|x\.md/);
	} finally { rmSync(t.root, { recursive: true, force: true }); rmSync(elsewhere, { recursive: true, force: true }); }
});

test('a child that already closed is never signalled (its pid may be reused)', async () => {
	const orig = process.kill, hits = []; process.kill = (pid, sig) => { hits.push([pid, sig]); return true; };
	try {
		const fake = () => { const c = new EventEmitter(); c.stdout = new EventEmitter(); c.pid = 4_242_424; c.kill = () => hits.push(['kill']); setImmediate(() => { c.stdout.emit('data', Buffer.from('/x/a.md:1:pins\n')); c.emit('close', 0); }); return c; };
		const r = await searchNotes('pins', ['/tmp'], { spawnFn: fake });
		assert.match(r.text, /a\.md:1:pins/); assert.deepEqual(hits.filter((h) => h[0] === -4_242_424 || h[0] === 4_242_424 || h[0] === 'kill'), []);
	} finally { process.kill = orig; }
});
