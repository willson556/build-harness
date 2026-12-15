// Face ID sudo (Ben, 2026-12-07; PROTOCOL.md "Stage 2", plan: workspace/secrets-storage/2026-12-07-stage2-plan.md). The sudo gate (root,
// pam_exec) asks the vault whether a chat may run one command as root; the vault queues the request and waits up to 120 s. This is
// build's half: poll the vault's `sudo_pending`, show each request as a card in the chat that asked ("Run as root: <command>", the
// folder, how long it has left, a push like any approval), and let Ben answer it. Approve is Face ID over the request's own challenge,
// sent to the vault as `sudo_answer {id, assertion}`; Deny is `sudo_answer {id, deny: true}` (routes/vault.mjs vaultApproval does both
// from /respond). The vault verifies the signature against its pinned keys, never build: this file approves nothing by itself.
// The card is a normal `permission` event on a `Live.pending` entry (kind permission, vault, sudo), so the page, the resolved event,
// the push, history and reload all work as for any approval. It resolves when answered, or when the request leaves sudo_pending
// (the 120 s timeout, or answered elsewhere).
import { randomUUID } from 'node:crypto';
import { vaultSudoPending, VaultError } from './vault.mjs';
import { USER_NAME, cap } from './site.mjs';

const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const clip = (s, n) => { const t = String(s ?? ''); return t.length > n ? t.slice(0, n) + '…' : t; };

// One card for one request, in a live chat. Returns the card's reqId.
export function sudoCard(live, r, now = Date.now()) {
	const reqId = randomUUID().slice(0, 8), left = Math.max(0, Math.round((Number(r.expires) - now) / 1000));
	const done = (ev) => { if (!live.pending.delete(reqId)) return; live.view.emit({ t: 'resolved', reqId, ...ev }); live.view.pushStatus(); };
	live.pending.set(reqId, { kind: 'permission', danger: false, vault: true, stage2: true, sudo: { id: r.id }, answer: ({ decision }) => done({ decision }), cancel: () => done({ decision: 'deny', cancelled: true }) });
	const reason = [`${cap(USER_NAME)}, a chat wants to run a command as root.`, `Run as root: ${r.command}`, `In: ${r.cwd || '(unknown)'}${r.user && r.user !== 'root' ? `\nAs user: ${r.user}` : ''}`, `Expires in ${left} s. Approving covers this one command only.`].join('\n');
	live.view.emit({ t: 'permission', reqId, tool: 'Bash', input: { command: r.command, description: `as root, in ${r.cwd || ''}` }, toolUseId: `sudo-${r.id}`, danger: { reason, vault: true, sudo: true, stage2: true, expires: Number(r.expires) || null }, canAlways: false });
	live.mgr?.notice?.(live.view.id, 'ask', { text: `OK to run as root: ${clip(oneLine(r.command), 120)}`, sub: 'approval', danger: true });
	live.view.pushStatus();
	return reqId;
}

// Poll the vault; keep one card per waiting request. `chat` is the ChatManager (its `views`). Cheap: one tiny request every `ms`; a vault
// that is down, or an older one without the op, is ignored (and polled less often meanwhile).
export function startSudoWatch({ chat, ms = 2000, pending = vaultSudoPending, log = () => {} }) {
	const cards = new Map(); // vault request id -> { live, reqId }
	let timer = null, busy = false, stopped = false, quiet = 0;
	const viewFor = (id8) => { for (const [id, v] of chat.views || []) if (id.startsWith(id8)) return v; return null; };
	async function tick() {
		if (busy) return; busy = true;
		try {
			let list;
			try { list = await pending(); quiet = 0; } catch (e) { quiet = Math.min(quiet + 1, 5); if (!(e instanceof VaultError)) log(`sudo watch: ${e.message}`); return; }
			const ids = new Set();
			for (const r of list) {
				if (!r || typeof r.id !== 'string' || typeof r.command !== 'string' || !/^[0-9a-f]{8}$/.test(String(r.chat))) continue;
				ids.add(r.id);
				const known = cards.get(r.id);
				if (known && known.live.pending.has(known.reqId)) continue;
				if (known) continue; // answered (the card closed itself): nothing more to show for this request
				const live = viewFor(r.chat)?.live;
				if (!live?.pending) continue; // the chat is not running here: retry next tick, until the request expires
				cards.set(r.id, { live, reqId: sudoCard(live, r) });
			}
			for (const [id, c] of cards) if (!ids.has(id)) { cards.delete(id); c.live.pending.get(c.reqId)?.cancel(); }
		} finally { busy = false; }
	}
	const loop = () => { if (stopped) return; timer = setTimeout(async () => { await tick().catch((e) => log(e.message)); loop(); }, ms * (1 + Math.min(quiet, 2))); timer.unref?.(); };
	loop();
	return { tick, stop() { stopped = true; clearTimeout(timer); }, cards };
}
