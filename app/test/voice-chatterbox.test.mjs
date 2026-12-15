// Chatterbox knobs and custom voices (lib/voice-chatterbox.mjs, routes/voice.mjs) against a fake speech service.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { mkdtempSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';

const seen = []; let catalogStatus = 200, addStatus = 200;
const presets = [{ name: 'chatterbox', label: 'Default', source: 'builtin', from: null, deletable: false }, { name: 'chatterbox:ben', label: 'Ben', source: 'custom', from: 'recording', deletable: true }];
const svc = createServer((req, res) => {
	const chunks = []; req.on('data', (c) => chunks.push(c));
	req.on('end', () => {
		const body = Buffer.concat(chunks);
		const rec = { m: req.method, url: req.url, body, type: req.headers['content-type'] }; seen.push(rec);
		const j = (code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
		if (req.url === '/health') return j(200, { voices: ['alba', 'chatterbox', 'chatterbox:ben'], voice: 'alba' });
		if (req.url === '/voices/chatterbox' && req.method === 'GET') return catalogStatus === 200 ? j(200, { ok: true, ready: true, default: 'chatterbox', presets, knobs: [{ key: 'temperature', label: 'Variation', min: 0.3, max: 1.2, step: 0.05, default: 0.8 }], tags: ['[laugh]'], limits: { min_s: 5, max_s: 30 } }) : j(catalogStatus, { detail: 'no' });
		if (req.url.startsWith('/voices/chatterbox?label=') && req.method === 'POST') return addStatus === 200 ? j(200, { ok: true, preset: { name: 'chatterbox:new', label: decodeURIComponent(req.url.split('=')[1]) } }) : j(addStatus, { detail: 'That recording is too short (3 s).' });
		if (req.url.startsWith('/voices/chatterbox/') && req.method === 'DELETE') return req.url.endsWith('/ben') ? j(200, { ok: true }) : j(req.url.endsWith('/eve') ? 400 : 404, { detail: 'cannot' });
		if (req.url === '/tts' || req.url === '/tts/stream') { res.writeHead(200, { 'content-type': 'audio/mpeg', 'x-sample-rate': '1000' }); return res.end(Buffer.alloc(400, 1)); }
		j(404, {});
	});
});
await new Promise((r) => svc.listen(0, '127.0.0.1', r));
process.env.VOICE_SVC = `http://127.0.0.1:${svc.address().port}`; process.env.VOICE_NOTIFY = '0';
after(() => svc.close());
const { Voice } = await import('../lib/voice.mjs');
const { voiceRoutes } = await import('../routes/voice.mjs');
const { cleanKnobs, knobsFor, isChatterbox } = await import('../lib/voice-chatterbox.mjs');
const { ttsPieces } = await import('../lib/voice-tts.mjs');

const mk = () => new Voice({ chat: {}, store: {}, file: join(mkdtempSync(join(tmpdir(), 'cbx-')), 'voice.json'), account: 'personal', projects: () => [] });
const routes = (voice) => voiceRoutes({ voice, voiceView: async () => ({}), mics: {}, chat: {}, UUID: /./, ORIGINS: new Set(['http://x']) });
async function call(voice, M, path, { body, query = '', params = {} } = {}) {
	const row = routes(voice).find((r) => r[0] === M && (r[1] === path || r[1] === path.replace(/\/[^/]+$/, '/:slug')));
	const out = { code: 0, text: '' };
	const res = { writeHead(c) { out.code = c; }, end(t) { out.text = String(t ?? ''); }, setHeader() {}, getHeader() {} };
	const req = Readable.from(body ? [Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body))] : []); req.headers = { 'content-type': Buffer.isBuffer(body) ? 'audio/mp4' : 'application/json' };
	try { await row[2]({ req, res, url: new URL('http://x' + path + query), p: path, M, params, who: {} }); } catch (e) { out.code = e.status || 500; out.text = JSON.stringify({ error: e.message }); }
	return { ...out, json: out.text ? JSON.parse(out.text) : null };
}

test('cleanKnobs: whitelist, numbers, clamped, null drops a key', () => {
	assert.deepEqual(cleanKnobs({ temperature: 0.9, top_p: '0.9' }), { temperature: 0.9, top_p: 0.9 });
	assert.deepEqual(cleanKnobs({ temperature: 99, repetition_penalty: 0 }), { temperature: 2, repetition_penalty: 1 });
	assert.deepEqual(cleanKnobs({ temperature: null }), {});
	assert.deepEqual(cleanKnobs(undefined), {});
	assert.throws(() => cleanKnobs({ nope: 1 }), /unknown knob/);
	assert.throws(() => cleanKnobs({ temperature: 'x' }), /number/);
	assert.throws(() => cleanKnobs({ temperature: true }), /number/);
	assert.throws(() => cleanKnobs([1]), /object/);
});
test('knobsFor: only Chatterbox voices, only when set', () => {
	const cfg = { chatterboxKnobs: { temperature: 0.7 } };
	assert.deepEqual(knobsFor(cfg, 'chatterbox'), { temperature: 0.7 });
	assert.deepEqual(knobsFor(cfg, 'chatterbox:eve'), { temperature: 0.7 });
	assert.equal(knobsFor(cfg, 'alba'), undefined);
	assert.equal(knobsFor({}, 'chatterbox'), undefined);
	assert.equal(knobsFor({ chatterboxKnobs: {} }, 'chatterbox'), undefined);
	assert.equal(isChatterbox('chatterboxer'), false);
});
test('settings save the knobs, state returns them, tts and stream carry them for a Chatterbox voice only', async () => {
	const v = mk();
	let r = await call(v, 'POST', '/api/voice/settings', { body: { voice: 'chatterbox:ben', chatterboxKnobs: { temperature: 0.6, top_p: 0.9 } } });
	assert.equal(r.code, 200); assert.deepEqual(r.json.chatterboxKnobs, { temperature: 0.6, top_p: 0.9 });
	r = await call(v, 'GET', '/api/voice/state'); assert.deepEqual(r.json.chatterboxKnobs, { temperature: 0.6, top_p: 0.9 }); assert.equal(r.json.voice, 'chatterbox:ben');
	seen.length = 0; await v.tts('hello');
	assert.deepEqual(JSON.parse(seen.find((s) => s.url === '/tts').body).knobs, { temperature: 0.6, top_p: 0.9 });
	assert.equal(JSON.parse(seen.find((s) => s.url === '/tts').body).voice, 'chatterbox:ben');
	await ttsPieces(process.env.VOICE_SVC, { text: 'hi', voice: v.cfg.voice, speed: 1, knobs: v.knobs }, () => {});
	assert.deepEqual(JSON.parse(seen.find((s) => s.url === '/tts/stream').body).knobs, { temperature: 0.6, top_p: 0.9 });
	await call(v, 'POST', '/api/voice/settings', { body: { voice: 'alba' } });
	seen.length = 0; await v.tts('hello'); assert.equal('knobs' in JSON.parse(seen[0].body), false);
	r = await call(v, 'POST', '/api/voice/settings', { body: { voice: 'chatterbox', chatterboxKnobs: {} } });
	assert.deepEqual(r.json.chatterboxKnobs, {}); seen.length = 0; await v.tts('x'); assert.equal('knobs' in JSON.parse(seen[0].body), false, 'nothing sent when none changed');
	r = await call(v, 'POST', '/api/voice/settings', { body: { chatterboxKnobs: { bogus: 1 } } }); assert.equal(r.code, 400);
});
test('catalog proxy: pass-through, and an old service gives ok:false', async () => {
	const v = mk(); catalogStatus = 200;
	let r = await call(v, 'GET', '/api/voice/chatterbox'); assert.equal(r.json.ok, true); assert.equal(r.json.presets.length, 2); assert.equal(r.json.knobs[0].key, 'temperature');
	catalogStatus = 404; r = await call(v, 'GET', '/api/voice/chatterbox'); assert.deepEqual(r.json, { ok: false }); catalogStatus = 200;
});
test('add a voice: the body goes through as it is; label and size are checked; service errors keep their words', async () => {
	const v = mk(); const audio = Buffer.alloc(5000, 7); addStatus = 200; seen.length = 0;
	let r = await call(v, 'POST', '/api/voice/chatterbox', { body: audio, query: '?label=My%20Voice' });
	assert.equal(r.code, 200); assert.equal(r.json.preset.label, 'My Voice');
	const s = seen.find((x) => x.m === 'POST'); assert.equal(s.url, '/voices/chatterbox?label=My%20Voice'); assert.ok(s.body.equals(audio));
	assert.equal((await call(v, 'POST', '/api/voice/chatterbox', { body: audio, query: '?label=' })).code, 400);
	assert.equal((await call(v, 'POST', '/api/voice/chatterbox', { body: audio, query: '?label=' + 'x'.repeat(41) })).code, 400);
	assert.equal((await call(v, 'POST', '/api/voice/chatterbox', { body: Buffer.alloc(10), query: '?label=a' })).code, 400);
	addStatus = 400; r = await call(v, 'POST', '/api/voice/chatterbox', { body: audio, query: '?label=a' });
	assert.equal(r.code, 400); assert.match(r.json.error, /too short/);
	addStatus = 409; assert.equal((await call(v, 'POST', '/api/voice/chatterbox', { body: audio, query: '?label=a' })).code, 409, 'a duplicate stays a 409');
	addStatus = 500; assert.equal((await call(v, 'POST', '/api/voice/chatterbox', { body: audio, query: '?label=a' })).code, 502); addStatus = 200;
	const row = routes(v).find((x) => x[0] === 'POST' && x[1] === '/api/voice/chatterbox'); assert.equal(row[3]?.ctl, 'never', 'no chat clones a voice');
});
test('delete: forwards; the selected voice falls back to chatterbox; builtin 400, unknown 404', async () => {
	const v = mk(); v.cfg.voice = 'chatterbox:ben';
	let r = await call(v, 'DELETE', '/api/voice/chatterbox/ben', { params: { slug: 'ben' } });
	assert.equal(r.code, 200); assert.equal(r.json.voice, 'chatterbox'); assert.equal(v.cfg.voice, 'chatterbox');
	v.cfg.voice = 'alba'; r = await call(v, 'DELETE', '/api/voice/chatterbox/ben', { params: { slug: 'ben' } }); assert.equal(v.cfg.voice, 'alba', 'another voice stays');
	assert.equal((await call(v, 'DELETE', '/api/voice/chatterbox/eve', { params: { slug: 'eve' } })).code, 400);
	v.cfg.voice = 'chatterbox:zzz'; assert.equal((await call(v, 'DELETE', '/api/voice/chatterbox/zzz', { params: { slug: 'zzz' } })).code, 404);
	assert.equal(v.cfg.voice, 'chatterbox', 'a voice already gone is not left selected');
	assert.equal(routes(v).find((x) => x[0] === 'DELETE' && x[1] === '/api/voice/chatterbox/:slug')[3]?.ctl, 'never');
});
