/* What became of a message sent into a running turn (Ben, 2026-12-05, task board: "show clearly whether the model has already
   picked it up or it is still waiting ... make the state match what the server actually does").

   deliver() hands a message to the CLI while a turn runs (`midTurn`). The CLI keeps it in its command queue and folds it into the
   turn at the next step (with the result of the tool that is running), or, if the turn ends first, runs it as the next turn. It
   reports that on the stream as `command_lifecycle` frames keyed by the uuid build sent the message with (SDK 0.3.325, traced
   2026-12-05: `queued` at once, `started` the moment it is folded in or its own turn begins, `completed`, or `cancelled`).

   The user event carries `delivery`, and every change is a stored `{t:'delivery', uuid, state}` event, so a page that reconnects
   with ?after= catches up and a page that loads the log fresh reads the latest state off the user event itself:
     waiting  in the CLI's queue: Claude reads it at its next step
     seen     folded into the turn (or its own turn began): Claude has read it
     next     the turn ended before its next step: it goes out as the next turn, after this reply
     dropped  the CLI cancelled it (never read)
     lost     the process ended while it still waited (never read)
   Messages that start a turn of their own carry nothing: their reply follows them. Build's own queue (Queue for after, a full slot,
   the update restart, a preempt) is View.queued, shown as chips above the message box (js/session.js), not here. */

export const DELIVERY = ['waiting', 'seen', 'next', 'dropped', 'lost'];

function set(live, ev, state) {
	if (ev.delivery === state) return;
	ev.delivery = state;
	live.view.emit({ t: 'delivery', uuid: ev.uuid, state });
}
// deliver(): `ev` is the user event about to be emitted for a message that went into a running turn
export function trackMidTurn(live, ev) {
	ev.delivery = 'waiting';
	live.inflight.set(ev.uuid, ev);
}
// pump(): a `command_lifecycle` frame
export function onLifecycle(live, m) {
	const ev = live.inflight.get(m.command_uuid); if (!ev) return;
	const state = m.state === 'started' || m.state === 'completed' ? 'seen' : m.state === 'cancelled' ? 'dropped' : null;
	if (!state) return; // `queued`: it already is
	live.inflight.delete(m.command_uuid);
	set(live, ev, state);
}
// pump(): a turn's result. A message the turn consumed is listed in user_message_uuids (a backstop to the lifecycle frame);
// one still waiting goes out as the next turn; one that already was `next` ran in the turn that just ended, listed or not
// (a missed `started` must not leave it to read "not read" when the process later sleeps).
export function onResult(live, m) {
	const took = Array.isArray(m.user_message_uuids) ? m.user_message_uuids : [];
	for (const [uuid, ev] of live.inflight) {
		if (took.includes(uuid) || ev.delivery === 'next') { live.inflight.delete(uuid); set(live, ev, 'seen'); }
		else set(live, ev, 'next');
	}
}
// closed(): the process is gone; what still waited in its queue was never read
export function onClosed(live) {
	for (const ev of live.inflight.values()) set(live, ev, 'lost');
	live.inflight.clear();
}
