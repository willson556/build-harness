// Chats a deploy restart cut short wake up by themselves (Ben's task board, 2026-12-05: "Update build to deploy script to queue
// wakes after restarts for chats that are in progress (working)"). A deploy normally waits until nothing is busy, but "Restart
// now" in the page, --force, a server that stopped answering, or a turn that started in the last seconds still get cut, and those
// chats used to sit there until someone noticed.
//
// How: deploy/deploy.sh writes DATA/restart-wakes.json right before `systemctl restart build`:
//   { at (epoch ms), commit, from (the chat that asked for the deploy), by (the tree), max (cap on wakes; 0 = off) }
// The dying server reads it in its SIGTERM handler (server.mjs), BEFORE the sessions are put to sleep, and gives every chat that
// is working at that moment an after-restart wake hook (lib/wakes.mjs, the same as wake_me with after_restart and the deploy's
// commit), saved in wakes.json. The next server's Wakes.start() fires them (7 s after boot), and the reason line says which commit
// is live and whether it is the one deployed (a rollback says so). The marker is then rewritten with what was done (recordedAt,
// chats, skipped), so deploy.sh can print it and a second SIGTERM (a rollback restart) does nothing more.
// No marker, a stale one (older than FRESH_MS), max 0, or nothing working: nothing happens, so a quiet deploy is exactly as before,
// and a restart that is not a deploy (Restart now with no deploy waiting, a hand-run systemctl restart, a host shutdown) wakes no one.
//
// Working = a running or starting turn, a question or approval waiting inside one, background tasks (killed with the process), or
// messages of Ben's queued to go after a turn or for a free slot. Not: idle chats, chats with only "After the update restart" chips or
// build's own queued messages (a wake-up behind the turn: those go out by themselves after the boot), asleep chats, /btw side chats
// (store meta sideOf: a quick hidden answer, not work to resume), meeting hosts (they have no view), and chats that already have an
// after-restart wake (the deploying chat's own).
import path from 'node:path';
import { readJson, writeJsonAtomic } from './store.mjs';

export const MARKER = 'restart-wakes.json';
export const FRESH_MS = 10 * 60_000; // deploy.sh writes it seconds before the restart; anything older is left over from a failed run
export const HARD_MAX = 50, DEFAULT_MAX = 10;
export const DEADLINE_S = 6 * 3600; // a backstop only: an after-restart hook fires at the next boot whatever its deadline

const bgRunning = (l) => Boolean(l && ((l.bgTasks && l.bgTasks.length) || (l.tasks && [...l.tasks.values()].some((x) => x.background))));

// what each view was doing, newest first; only views that were doing something
export function interruptedChats(mgr, { exclude = () => false } = {}) {
	const out = [];
	for (const v of mgr.views.values()) {
		if (!v?.id || exclude(v.id)) continue;
		let meta = null; try { meta = mgr.store?.session?.(v.id) || null; } catch {}
		if (meta?.sideOf) continue;
		const l = v.live, why = [];
		if (v.starting || l?.working) why.push('running a turn');
		if (l?.pending?.size) why.push('waiting for an answer');
		if (bgRunning(l)) why.push('running background tasks');
		if ((v.queued || []).some((q) => !q.system && (q.reason === 'after' || q.reason === 'slot'))) why.push('with a message queued');
		if (!why.length) continue;
		let title = null; try { title = v.status?.()?.title || meta?.title || null; } catch {}
		out.push({ id: v.id, title, why, last: Number(l?.lastActivity) || 0 });
	}
	return out.sort((a, b) => b.last - a.last);
}

export function message({ why, commit }) {
	const doing = why.join(', ');
	return `Your turn was cut short: build restarted to install a deploy${commit ? ` (commit ${commit.slice(0, 9)})` : ''} while this chat was ${doing}. `
		+ 'Pick up where you left off: look at your last steps above, redo anything the restart killed (running commands, background tasks and subagents all stopped; '
		+ 'a question card or approval you were waiting on was lost, so ask again if you still need it), and finish the task. '
		+ 'If it was already done, say so in one line. The line above says which commit is live now.';
}

// Called once from the SIGTERM handler. Returns what it did (also written into the marker), or null when there was nothing to do.
export async function recordInterrupted({ chat, wakes, dataDir, now = Date.now, log = console.log }) {
	const file = path.join(dataDir, MARKER);
	const m = readJson(file, null);
	if (!m || typeof m !== 'object' || m.recordedAt) return null;
	const at = Number(m.at);
	if (!Number.isFinite(at) || now() - at > FRESH_MS || at - now() > 60_000) return null;
	const max = Math.max(0, Math.min(HARD_MAX, Number.isFinite(Number(m.max)) ? Math.floor(Number(m.max)) : DEFAULT_MAX));
	const commit = typeof m.commit === 'string' && /^[0-9a-f]{7,64}$/i.test(m.commit) ? m.commit.toLowerCase() : null;
	const hooked = (id) => wakes.waiting(id).some((w) => w.when?.after_restart);
	const all = max ? interruptedChats(chat, { exclude: hooked }) : [];
	const done = [], failed = [];
	for (const c of all.slice(0, max)) {
		try {
			const r = await wakes.create(c.id, { message: message({ why: c.why, commit }), after_restart: true, ...(commit ? { commit } : {}), deadline_s: DEADLINE_S }, { by: 'restart' });
			done.push({ id: c.id, title: c.title, why: c.why, wake: r.id });
		} catch (e) { failed.push({ id: c.id, title: c.title, error: String(e?.message || e).slice(0, 200) }); }
	}
	const skipped = all.slice(max).map((c) => ({ id: c.id, title: c.title }));
	const out = { ...m, recordedAt: now(), max, chats: done, ...(failed.length ? { failed } : {}), ...(skipped.length ? { skipped } : {}) };
	try { writeJsonAtomic(file, out); } catch (e) { console.error('[restart wakes] cannot write', file, e.message); }
	if (done.length || failed.length || skipped.length) log(`[restart wakes] ${done.length} chat(s) the restart cuts short wake after it${skipped.length ? `, ${skipped.length} over the cap of ${max} do not` : ''}${failed.length ? `, ${failed.length} failed` : ''}: ${done.map((c) => c.title || c.id.slice(0, 8)).join(', ')}`);
	return out;
}
