// The sandbox side of run_script (see lib/script.mjs). Started by the build server as
//   node --permission --allow-fs-read=<this file> script-child.mjs
// so the script it runs has no file system, child process, network, worker or addon access of its own.
// Everything it does goes through `tools`, which asks the server over the IPC channel; the server
// checks each call (danger list, permission mode), performs it and logs it as a step in the chat.
// Node's permission model is a seat belt, not a security boundary (its docs say so): the point is that
// model-written code does its work through checked, visible calls, not that it is contained.

// Node's permission model does not cover signals (review 2026-11-17: process.kill(process.ppid) worked from a script, in
// any mode). The script gets no `process` of its own, and the real one, still reachable through import('node:process'),
// cannot signal anything.
const send = process.send.bind(process), exit = process.reallyExit.bind(process); // exit() itself goes through reallyExit, replaced below
for (const k of ['kill', '_kill', '_debugProcess', '_debugEnd', '_startProfilerIdleNotifier', 'abort', 'send', 'disconnect', 'exit', 'reallyExit', 'dlopen', 'binding', '_linkedBinding'])
	try { Object.defineProperty(process, k, { value: () => { throw new Error(`process.${k} is not available in a script`); }, writable: false, configurable: false }); } catch {}

const pending = new Map(); let seq = 0;
const call = (tool, args) => new Promise((resolve, reject) => {
	const id = ++seq; pending.set(id, { resolve, reject });
	send({ t: 'call', id, tool, args });
});
const out = []; let outLen = 0, sent = 0, flushing = false;
const print = (...xs) => {
	const s = xs.map((x) => (typeof x === 'string' ? x : safeJson(x))).join(' ');
	out.push(s); outLen += s.length + 1;
	// also sent as it goes (batched per tick), so a run cut short by the time limit, Stop or a crash still returns it
	if (!flushing) { flushing = true; setImmediate(() => { flushing = false; const batch = out.slice(sent).join('\n'); sent = out.length; if (batch) try { send({ t: 'out', s: batch }); } catch {} }); }
	if (outLen > 2_000_000) throw new Error('print(): more than 2 MB of output');
};
function safeJson(x) { try { return JSON.stringify(x, null, 2) ?? String(x); } catch { return String(x); } }

const tools = {
	read: (path, opts = {}) => call('read', { path, ...opts }),
	write: (path, content) => call('write', { path, content }),
	edit: (path, oldString, newString, opts = {}) => call('edit', { path, old: oldString, new: newString, ...opts }),
	glob: (pattern, opts = {}) => call('glob', { pattern, ...opts }),
	grep: (pattern, opts = {}) => call('grep', { pattern, ...opts }),
	bash: (command, opts = {}) => call('bash', { command, ...opts }),
	fetch: (url, opts = {}) => call('fetch', { url, ...opts }),
	mcp: (name, args = {}) => call('mcp', { name, args })
};
Object.freeze(tools);

process.on('message', async (m) => {
	if (m.t === 'reply') {
		const p = pending.get(m.id); if (!p) return; pending.delete(m.id);
		if (m.error) p.reject(Object.assign(new Error(m.error), { denied: Boolean(m.denied) })); else p.resolve(m.value);
		return;
	}
	if (m.t !== 'run') return;
	const AsyncFunction = (async () => {}).constructor;
	let value, error = null;
	try {
		const fn = new AsyncFunction('tools', 'print', 'console', 'process', m.code);
		const con = { log: print, info: print, warn: print, error: print };
		value = await fn(tools, print, con, undefined);
	} catch (e) { error = e?.stack ? String(e.stack).split('\n').slice(0, 4).join('\n') : String(e); }
	const ret = value === undefined ? null : typeof value === 'string' ? value : safeJson(value);
	send({ t: 'done', output: out.join('\n'), value: ret, error }, () => exit(0));
});
send({ t: 'ready' });
