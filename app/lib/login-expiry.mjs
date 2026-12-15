// Claude sign-in expiry monitor (Ben, 2026-12-11).
//
// Each profile's Claude login (personal, work, any added profile) ends about monthly. On 2026-12-11 scheduled trading jobs were two days
// from stopping and the only warning was a line inside the job logs. This asks every profile's `claude auth status` (lib/login.mjs) for
// `loginExpiresAt`, remembers it, and tells Ben by push at 7, 3 and 1 days left and once when it has expired. A "Renew" button on the
// profile's row in App Settings (public/js/signin.js, the LX helpers) and the push's own link start the existing sign-in sheet.
//
// THE 3-DAY WINDOW (an assumption, kept on purpose): the CLI's own warning names a window ("this sign-in ends between Dec 13 and Dec 16")
// and we do not know for certain which end `loginExpiresAt` reports. So the login is treated as possibly ending as early as
// `expiresAt - 3 days` (`earliest`): the 7/3/1-day warnings count down to `earliest`, and "expired" waits for `expiresAt` itself
// (or status saying the profile is not logged in). Worst case he is warned 3 days too soon, never too late.
//
// State: one small file (DATA_DIR/login-expiry.json), per profile { expiresAt, loggedIn, checkedAt, pushed: [...] }, written atomically
// through one promise chain. Checks are async spawns only; one at a time; never on a request path (a route may ask for one on demand).
// Seams for later: isExpired(profile) / info(profile), for the job runner to fall back to a spare login (not built).
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { loginExpiryConfig } from './config.mjs';

export const DAY = 86_400_000;
export const WINDOW_MS = 3 * DAY; // the CLI's own "ends between X and Y" window
export const THRESHOLDS = [['d7', 7], ['d3', 3], ['d1', 1]]; // marks, least urgent first

export const earliestOf = (expiresAt) => (expiresAt == null ? null : expiresAt - WINDOW_MS);

export const RENEW_MS = DAY; // an expiresAt that moves later by more than this is a renewal; smaller moves are the CLI's rounding, not a new login
// The whole decision, pure. prev: what was stored for this profile ({expiresAt, loggedIn, pushed}) or undefined (first time seen).
// cur: what status says now ({known, loggedIn, expiresAt}). Returns { send, next }: send is a mark to push ('d7' | 'd3' | 'd1' | 'expired')
// or null; next is the state to store ({expiresAt, loggedIn, pushed}). A status that could not be read (known false) changes nothing.
// Marks survive any change of expiresAt that is not a renewal, so an unstable value never sends a mark twice.
export function decide({ now, prev, cur }) {
	if (!cur.known) return { send: null, next: prev ?? null };
	const loggedIn = cur.loggedIn;
	const was = prev?.pushed || [];
	// signed out (credentials gone, or the CLI says so): "expired", once per stretch of being signed out, and only for a profile that was ever signed in
	if (!loggedIn) {
		const expiresAt = prev?.expiresAt ?? cur.expiresAt ?? null, pushed = prev && !prev.loggedIn ? [...was] : [];
		const everIn = Boolean(prev?.loggedIn) || expiresAt != null;
		if (!everIn || pushed.includes('expired')) return { send: null, next: { expiresAt, loggedIn, pushed } };
		return { send: 'expired', next: { expiresAt, loggedIn, pushed: ['expired'] } };
	}
	// a transient null (an older answer, a token hiccup) keeps the date we had while the profile stayed signed in
	const expiresAt = cur.expiresAt ?? (prev?.loggedIn ? prev.expiresAt : null) ?? null;
	const renewed = Boolean(prev) && (!prev.loggedIn || (prev.expiresAt != null && expiresAt != null && expiresAt - prev.expiresAt > RENEW_MS));
	const next = (marks) => ({ expiresAt, loggedIn, pushed: marks });
	if (expiresAt == null) return { send: null, next: next(renewed || !prev ? [] : [...was]) }; // a token login or an older CLI: nothing to count down to
	let applicable;
	if (now >= expiresAt) applicable = ['expired'];
	else { const left = earliestOf(expiresAt) - now; applicable = THRESHOLDS.filter(([, d]) => left <= d * DAY).map(([k]) => k); }
	// a renewal is not announced: marks for every threshold already inside are set quietly, later ones still fire
	if (renewed) return { send: null, next: next(applicable) };
	const fresh = applicable.filter((k) => !was.includes(k));
	if (!fresh.length) return { send: null, next: next([...was]) };
	// first seen (or crossed) inside several thresholds: only the most urgent one is pushed, the others are marked as covered
	return { send: fresh[fresh.length - 1], next: next([...new Set([...was, ...applicable])]) };
}

const day = (ms) => new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
// The push's words (plain and short). profile: the profile's name.
export function pushText({ profile, mark, expiresAt }) {
	const title = `Claude sign-in: ${profile}`;
	if (mark === 'expired' || expiresAt == null) return { title, body: 'Has expired. Tap to sign in again.' };
	return { title, body: `Ends between ${day(earliestOf(expiresAt))} and ${day(expiresAt)}. Tap to renew.` };
}

export class LoginExpiry {
	// file: the state file; accounts() -> profile names now; statusOf(name) -> Promise<{known, loggedIn, expiresAt}> (ClaudeLogin.status);
	// send(argvForNotify, { mark }) -> Promise<truthy when the push was handed on, falsy when not delivered> (the server wraps Notifier.external:
	// quiet hours defer d7/d3/d1); a falsy answer, a throw or no answer within sendMs puts the profile's marks back, so the next check decides again
	constructor({ file, accounts, statusOf, send, origin = '', now = () => Date.now(), log = (m) => console.log(m), sendMs = 30_000 } = {}) {
		Object.assign(this, { file, accounts, statusOf, send, origin, now, log, sendMs });
		this.state = {}; this.loaded = null; this.chain = Promise.resolve(); this.saving = Promise.resolve(); this.timers = []; this.pending = new Map();
	}

	load() {
		return (this.loaded ||= (async () => {
			let text; try { text = await fs.readFile(this.file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') this.log(`[login-expiry] cannot read ${this.file}: ${e.message}`); return; }
			try { const j = JSON.parse(text); if (j && typeof j.profiles === 'object' && j.profiles) this.state = j.profiles; }
			catch (e) { const keep = `${this.file}.corrupt-${Date.now()}`; await fs.rename(this.file, keep).catch(() => {}); this.log(`[login-expiry] ${this.file} is not valid JSON (${e.message}); kept as ${keep}`); }
		})());
	}
	save() {
		const data = JSON.stringify({ v: 1, profiles: this.state }, null, 1), tmp = `${this.file}.${process.pid}.tmp`;
		return (this.saving = this.saving.then(async () => { await fs.mkdir(path.dirname(this.file), { recursive: true }); await fs.writeFile(tmp, data, { mode: 0o600 }); await fs.rename(tmp, this.file); }).catch((e) => this.log(`[login-expiry] cannot save: ${e.message}`)));
	}

	// Check one profile, or every one. One at a time. A check for the same scope that is queued or running is shared (POST on demand cannot pile
	// them up); `fresh` (right after a sign-in) joins a queued one but not a running one, which may have read the old login.
	check(name, { fresh = false } = {}) {
		const key = name || '*', cur = this.pending.get(key);
		if (cur && (!fresh || !cur.started)) return cur.promise;
		const e = { started: false };
		const run = async () => {
			e.started = true;
			await this.load();
			for (const n of name ? [name] : this.accounts()) {
				try { await this.checkOne(n); } catch (err) { this.log(`[login-expiry] ${n}: ${err.message}`); }
			}
			return this.view();
		};
		e.promise = (this.chain = this.chain.then(run, run)).finally(() => { if (this.pending.get(key) === e) this.pending.delete(key); });
		this.pending.set(key, e);
		return e.promise;
	}
	async checkOne(name) {
		const st = await this.statusOf(name), now = this.now();
		if (!st?.known) return; // claude could not be run or printed nothing: keep what we had, try again next time
		const prev = this.state[name];
		const { send, next } = decide({ now, prev, cur: { known: true, loggedIn: Boolean(st.loggedIn), expiresAt: st.expiresAt ?? null } });
		this.state[name] = { ...next, checkedAt: now };
		if (send) {
			const t = pushText({ profile: name, mark: send, expiresAt: next.expiresAt });
			let delivered = false, timer;
			try {
				delivered = Boolean(await Promise.race([this.send(['-t', t.title, '--click', `${this.origin}/#/signin/${encodeURIComponent(name)}`, t.body], { mark: send }), new Promise((_, no) => { timer = setTimeout(() => no(new Error('no answer')), this.sendMs); })]));
			} catch (e) { this.log(`[login-expiry] ${name}: push failed (${e.message})`); } finally { clearTimeout(timer); }
			if (delivered) this.log(`[login-expiry] ${name}: pushed ${send}`);
			else { // not delivered (deferred, switched off, failed): the marks stay as they were, so the next check decides again
				this.log(`[login-expiry] ${name}: ${send} not delivered; will try again at the next check`);
				// only the marks go back: what status said now (signed in or not, the date) stays, so info() and isExpired() are never stale
				this.state[name] = { ...next, pushed: prev?.pushed ? [...prev.pushed] : [], checkedAt: now };
			}
		}
		await this.save();
	}

	// Cached, no spawn: one row per current profile.
	info(name) {
		const s = this.state[name]; if (!s) return { account: name, known: false, expiresAt: null, earliest: null, loggedIn: null, checkedAt: null, expired: false };
		return { account: name, known: true, expiresAt: s.expiresAt ?? null, earliest: earliestOf(s.expiresAt ?? null), loggedIn: s.loggedIn, checkedAt: s.checkedAt || null, expired: this.isExpired(name) };
	}
	// For a later step (the job runner using a spare when the profile's own login is gone): signed out, or past `expiresAt`.
	isExpired(name) { const s = this.state[name]; return Boolean(s && (s.loggedIn === false || (s.expiresAt != null && this.now() >= s.expiresAt))); }
	view() { return { profiles: this.accounts().map((n) => this.info(n)) }; }

	// First check shortly after boot, then every everyMs. Timers are unref'd and never block exit.
	start({ firstMs = 60_000, everyMs = 6 * 3600_000 } = {}) {
		this.stop();
		const run = () => this.check().catch((e) => this.log(`[login-expiry] ${e.message}`));
		const t1 = setTimeout(run, firstMs), t2 = setInterval(run, everyMs); t1.unref(); t2.unref(); this.timers = [t1, t2];
	}
	stop() { for (const t of this.timers) { clearTimeout(t); clearInterval(t); } this.timers = []; }
}

// The server's one call: build it, and start the clock unless this is a test instance (lib/config.mjs loginExpiryConfig).
export function startLoginExpiry(opts, cfg = loginExpiryConfig()) { const m = new LoginExpiry(opts); if (cfg.on) m.start({ firstMs: cfg.firstMs, everyMs: cfg.everyMs }); return m; }
