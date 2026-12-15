// A stand-in for the SDK's query(): what Live (lib/chat.mjs) iterates and calls, without a claude process. Pass `query` to
// `new ChatManager({ ..., query: fake.query })`; the fake records each call so a test can reach the Query object.
//   const fake = fakeQuery(); const mgr = new ChatManager({ store, dataDir, query: fake.query });
//   fake.last.push({ type: 'result', ... }); fake.last.fail(new Error('exited with code 1')); fake.last.end();
export class FakeQ {
	constructor({ prompt, options }) {
		this.options = options; this.sent = []; this.calls = []; this.closed = false; this.interrupted = 0;
		this.buf = []; this.waiters = []; this.done = false; this.error = null;
		this.contextUsage = { totalTokens: 1000, maxTokens: 200000, percentage: 0.5, categories: [] };
		this.models = [{ value: 'default', displayName: 'Default', description: '' }];
		// the SDK reads the input stream on its own: what the page sent shows up in `sent`
		(async () => { try { for await (const m of prompt) this.sent.push(m); } catch {} })();
	}
	push(...msgs) { for (const m of msgs) { const w = this.waiters.shift(); if (w) w.resolve({ value: m, done: false }); else this.buf.push(m); } return this; }
	fail(err) { this.error = err; const w = this.waiters.splice(0); for (const x of w) x.reject(err); return this; }
	end() { this.done = true; for (const x of this.waiters.splice(0)) x.resolve({ value: undefined, done: true }); return this; }
	[Symbol.asyncIterator]() {
		return { next: () => {
			if (this.buf.length) return Promise.resolve({ value: this.buf.shift(), done: false });
			if (this.error) { const e = this.error; this.error = null; return Promise.reject(e); }
			if (this.done) return Promise.resolve({ value: undefined, done: true });
			return new Promise((resolve, reject) => this.waiters.push({ resolve, reject }));
		} };
	}
	async interrupt() { this.interrupted++; }
	close() { this.closed = true; this.end(); }
	async setPermissionMode(m) { this.calls.push(['setPermissionMode', m]); }
	async supportedModels() { return this.models; }
	async getContextUsage() { return this.contextUsage; }
	async applyFlagSettings(s) { this.calls.push(['applyFlagSettings', s]); }
	async mcpServerStatus() { return []; }
	// /btw (lib/btw.mjs): answers `btwAnswer` (a function of the question and options, or a value); records the call
	async askSideQuestion(question, opts = {}) { this.calls.push(['askSideQuestion', question, opts.history || []]); const a = typeof this.btwAnswer === 'function' ? await this.btwAnswer(question, opts) : this.btwAnswer; return a === null ? null : { response: a ?? `side: ${question}`, synthetic: false }; }
}
export function fakeQuery() {
	const f = { queries: [], get last() { return f.queries.at(-1); }, query: (args) => { const q = new FakeQ(args); f.queries.push(q); return q; },
		// startup() for ChatManager.ask(): a warm process whose query() hands back a FakeQ
		startup: async () => ({ query: (prompt) => f.query({ prompt, options: {} }), close() {} }) };
	return f;
}
