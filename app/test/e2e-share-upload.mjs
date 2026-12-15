// End to end against a throwaway instance (app/test/instance.sh): the phone's share, uploaded in either order, a ~200 MB file
// streamed to disk, and a "new" chat that gets exactly one message.   node app/test/e2e-share-upload.mjs <BASE> <D>
import { createReadStream, statSync, readdirSync, writeFileSync, truncateSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import path from 'node:path';
import { end } from './lib/end.mjs';

const [BASE, D] = process.argv.slice(2);
if (!BASE || !D) { console.error('usage: e2e-share-upload.mjs <BASE> <D>'); end(2); }
let fails = 0;
const check = (ok, what, extra = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${extra ? ' ' + extra : ''}`); if (!ok) fails++; };
const H = { origin: BASE };
const cid = () => randomUUID();
const post = async (id, m) => { const r = await fetch(`${BASE}/api/share/${id}`, { method: 'POST', headers: { ...H, 'content-type': 'application/json' }, body: JSON.stringify(m) }); return { status: r.status, json: await r.json().catch(() => null) }; };
const put = async (id, n, body, extra = {}) => { const r = await fetch(`${BASE}/api/share/${id}/${n}`, { method: 'PUT', headers: { ...H, ...extra }, body, duplex: 'half' }); return { status: r.status, json: await r.json().catch(() => null) }; };
const get = async (id) => (await fetch(`${BASE}/api/share/${id}`, { headers: H })).json();
const userMessages = async (chat) => { // the user messages in the chat's log, from its event stream up to "caughtup"
	const ac = new AbortController(); const r = await fetch(`${BASE}/api/sessions/${chat}/events`, { headers: H, signal: ac.signal });
	const out = []; let buf = '';
	for await (const c of r.body) { buf += Buffer.from(c).toString(); if (buf.includes('"t":"caughtup"')) break; }
	ac.abort();
	for (const line of buf.split('\n')) if (line.startsWith('data: ')) { try { const e = JSON.parse(line.slice(6)); if (e.t === 'user') out.push(e); } catch {} }
	return out;
};
const waitFor = async (what, fn, ms = 20000) => { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out: ' + what); await new Promise((r) => setTimeout(r, 100)); } };

// 1. manifest first, then the files, last one first; a thought goes to the board here (THOUGHT_CONCIERGE=0)
{
	const id = cid();
	let r = await post(id, { target: 'thought', note: 'look at this', url: 'https://example.com/x', files: [{ name: 'a.txt', mediaType: 'text/plain', bytes: 5 }, { name: 'b.bin', mediaType: 'application/octet-stream', bytes: 3 }] });
	check(r.status === 200 && r.json.manifest && !r.json.sent, 'manifest accepted', JSON.stringify(r.json));
	check((await post(id, { target: 'thought', files: [] })).json.manifest === true, 'a repeated manifest just reports');
	r = await put(id, 1, Buffer.from('xyz')); check(r.status === 200 && r.json.have.join() === '1' && !r.json.sent, 'file 1 first', JSON.stringify(r.json));
	r = await put(id, 0, Buffer.from('abc'), {}); check(r.status === 400, 'a wrong size is refused', String(r.status));
	r = await put(id, 0, Buffer.from('hello')); check(r.status === 200 && r.json.sent === true && r.json.to === 'board', 'the last file sends', JSON.stringify(r.json));
	r = await put(id, 0, Buffer.from('hello')); check(r.status === 200 && r.json.sent === true, 'a repeat PUT answers 200 without sending again');
	const g = await get(id); check(g.sent && g.have.join() === '0,1' && g.manifest, 'GET agrees', JSON.stringify(g));
	const { cards } = await (await fetch(`${BASE}/api/board`, { headers: H })).json();
	const mine = cards.filter((c) => /Shared files on this machine/.test(c.text)).length;
	check(mine === 1, 'exactly one board card carries the share', String(mine));
}

// 2. files first, then the manifest (a "new" chat in the scratch folder), one message in the chat, the 200 MB file by path
const big = path.join(D, 'big.bin');
writeFileSync(big, ''); truncateSync(big, 200 * 1024 * 1024); // sparse: streamed as 200 MB of zeros
{
	const id = cid(), size = statSync(big).size;
	const t0 = Date.now();
	let r = await put(id, 1, Readable.toWeb(createReadStream(big)), { 'content-length': String(size) });
	check(r.status === 200 && r.json.have.join() === '1' && !r.json.manifest, '200 MB file streamed before the manifest', `${((Date.now() - t0) / 1000).toFixed(1)} s, status ${r.status}`);
	r = await put(id, 0, Buffer.from('%PDF-1.4 tiny'));
	check(r.json.have.join() === '0,1', 'both files in, no manifest yet');
	const id2 = cid();
	r = await post(id2, { target: 'new', cwd: '/definitely/not/here', files: [] });
	check(r.status === 400, 'a bad folder is a 400 up front', JSON.stringify(r.json));
	r = await post(id2, { target: 'chat', chat: randomUUID(), files: [] });
	check(r.status === 400, 'an unknown chat is a 400 up front', JSON.stringify(r.json));
	r = await post(id, { target: 'new', cwd: path.join(D, 'scratch'), note: 'share e2e', files: [{ name: 'doc.pdf', mediaType: 'application/pdf', bytes: 13 }, { name: 'movie.mov', mediaType: 'video/quicktime', bytes: size }] });
	check(r.status === 200 && r.json.sent === true && r.json.to === 'chat' && r.json.id, 'the manifest completed it and sent it to a new chat', JSON.stringify(r.json));
	const chatId = r.json.id;
	check((await post(id, { target: 'thought', files: [] })).json.sent === true, 'a repeated manifest after the send only reports');
	const msgs = await waitFor('the chat has its user message', async () => { const m = await userMessages(chatId); return m.length ? m : null; });
	check(msgs.length === 1, 'the chat holds exactly one user message', String(msgs.length));
	check(/share e2e/.test(msgs[0].text) && /Shared files on this machine:\n- .*1-movie\.mov \(200\.0 MB, video\/quicktime\)/.test(msgs[0].text), 'it carries the note and the big file by path', msgs[0].text.slice(0, 300));
	check((msgs[0].files || []).some((f) => /doc\.pdf/.test(f.name)), 'the small PDF went in as an attachment');
	check(statSync(path.join(D, 'data/uploads/share', id, '1-movie.mov')).size === size, 'the big file is on disk whole');
	// a later chat-target share into that chat: exactly one more message
	const id3 = cid();
	r = await post(id3, { target: 'chat', chat: chatId, note: 'second share', files: [] });
	check(r.json.sent && r.json.to === 'chat' && r.json.id === chatId, 'target chat sends at once with no files', JSON.stringify(r.json));
	r = await put(id3, 0, Buffer.from('x')); check(r.status === 400, 'a PUT for a file the manifest does not have is a 400');
	const after = await waitFor('two user messages', async () => { const m = await userMessages(chatId); return m.length >= 2 ? m : null; });
	check(after.length === 2, 'exactly two user messages in all', String(after.length));
}
// 3. not public: the static route must not serve share files
{
	const files = readdirSync(path.join(D, 'data/uploads/share'));
	const r = await fetch(`${BASE}/uploads/share/${files[0]}/0-a.txt`, { headers: H });
	check(r.status === 404, '/uploads/share/<cid>/<file> is not served', String(r.status));
}
end(fails ? 1 : 0);
