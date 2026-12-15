// The sidebar's event feed (GET /api/feed, roadmap stage 2): one place that owns the open pages' event streams.
//   subscribe(res) / unsubscribe(res)   a page's SSE response
//   send(ev)        one `data: <json>` line to every subscriber
//   ping()          the debounced {"t":"changed"} ("something in the chat list changed"), 150 ms after the first call
//   onPing(fn)      listeners called on EVERY ping() call (the board, background replies, follows look soon); errors are logged
//   restart()       {"t":"restart"} at once (a deploy is waiting for running work)
// Every write goes through sseWrite(): a subscriber that is ended, destroyed, throws or has too much unsent data queued
// (a phone that stopped reading) is dropped instead of crashing the server or growing memory.
export const MAX_QUEUED = 4 * 1024 * 1024;

// An event-stream write to a page that may already be gone. During shutdown the HTTP server has ended the open streams before
// ChatManager.shutdown() puts the sessions to sleep, and a write after end is an unhandled 'error' that killed node mid-shutdown
// (2026-11-19: the sessions were never put to sleep and store.flush() never ran). False: drop this subscriber.
export function sseWrite(res, data) {
	if (res.writableEnded || res.destroyed) return false;
	try { res.write(data); return true; } catch { return false; }
}

export class Feed {
	constructor({ delay = 150, maxQueued = MAX_QUEUED } = {}) { this.subs = new Set(); this.timer = null; this.listeners = []; this.delay = delay; this.maxQueued = maxQueued; }
	subscribe(res) { this.subs.add(res); return () => this.unsubscribe(res); }
	unsubscribe(res) { this.subs.delete(res); }
	get size() { return this.subs.size; }
	// the same text to everyone; false-returning subscribers are removed
	raw(line) {
		for (const r of [...this.subs]) if (!sseWrite(r, line) || r.writableLength > this.maxQueued) { this.subs.delete(r); if (!r.writableEnded && !r.destroyed) try { r.destroy(); } catch {} }
	}
	send(ev) { this.raw(`data: ${JSON.stringify(ev)}\n\n`); }
	onPing(fn) { this.listeners.push(fn); return this; }
	ping() {
		for (const fn of this.listeners) { try { fn(); } catch (e) { console.error('[feed] ping listener:', e?.message || e); } }
		if (this.timer) return;
		this.timer = setTimeout(() => { this.timer = null; this.send({ t: 'changed' }); }, this.delay);
	}
	restart() { this.send({ t: 'restart' }); }
}
