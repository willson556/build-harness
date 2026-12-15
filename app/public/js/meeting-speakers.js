// Editing speakers on the Meetings page (Ben, 2026-12-01: "allow for editing speaker names in transcript after the meeting ends. this should
// continually improve speaker identification."). Server: lib/meeting-edit.mjs, POST /api/meetings/<mid>/speakers; notes in docs/features/meeting.md
// "Editing speakers after the meeting". Used by js/meetings.js: it hands in `act(body, message)` (sends one edit, repaints, shows the Undo toast).
//   speakerList(d, onPick)      the header's "Speakers: Ana 12 · Speaker 2 5" buttons
//   decorate(tr, d, handlers)   makes the transcript's speaker labels tappable and adds a ⋯ per line (and a press-and-hold on touch) (the page's own rows stay as meeting-view.js draws them)
//   speakerSheet(d, person)     Rename (a merge says so), Confirm / Not this person for a voice match
//   lineSheet(d, line)          "This line is …": a speaker of this meeting, or a new name; an Unclear line's best guess is marked
//   similarSheet(d, spk, list)  after a line move (2026-12-07): "Also move these?" the lines that sound more like that speaker, one tap for all
//   speakerSheet also offers "Split into two people" (cut by voice on the server; the new half shows as a new speaker to name)
// Nothing at load.
import { h } from '/js/core.js';
import { icon } from '/js/icons.js';

export function initMeetingSpeakers({ openSheet, closeSheet, keyList, act }) {
	const who = (p) => p.name + (p.guess === 'likely' ? '?' : '');
	const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
	// another speaker this name would merge into (the server's rule: his name for it, or its Speaker N, never a voice match's)
	const mergeTarget = (d, p, name) => { const k = name.trim().toLowerCase(); return k ? (d.people || []).find((o) => o.spk !== p.spk && (o.guess ? `speaker ${o.spk}` : o.name.toLowerCase()) === k) : null; };

	function speakerSheet(d, p) {
		const f = h('input', { class: 'field', type: 'text', maxlength: 40, value: p.guess ? p.suggested : /^Speaker \d+$/.test(p.name) ? '' : p.name, placeholder: `Speaker ${p.spk}`, 'aria-label': 'Speaker name', autocomplete: 'off' });
		const note = h('div', { class: 'sub spk-note', role: 'status' });
		const save = h('button', { class: 'btn sm', type: 'button' }, 'Save');
		const sync = () => { const o = mergeTarget(d, p, f.value); note.textContent = o ? `This merges Speaker ${p.spk} into ${o.guess ? `Speaker ${o.spk}` : o.name}: their lines become one speaker, for good (Undo stays for a few seconds).` : ''; note.classList.toggle('warn', Boolean(o)); save.textContent = o ? 'Merge' : 'Save'; };
		const go = () => { const name = f.value.trim(); closeSheet(); act({ action: 'rename', spk: p.spk, name }, (r) => (r.merged ? `Merged into ${r.merged}.` : name ? `Renamed to ${name}.` : `Reset to Speaker ${p.spk}.`)); };
		f.addEventListener('input', sync); f.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } }); save.addEventListener('click', go); sync();
		const kids = [h('h2', null, p.guess ? `${who(p)} (voice match)` : p.name), h('div', { class: 'sub' }, plural(p.lines, 'line') + (p.guess ? `, recognised by voice (${p.guess})` : '') + ' in this meeting. Changes apply to every line of this speaker in the chat.')];
		if (p.guess) kids.push(h('div', { class: 'bd-opts' },
			h('button', { class: 'bd-btn pri', type: 'button', onclick: () => { closeSheet(); act({ action: 'confirm', spk: p.spk }, () => `Confirmed ${p.suggested}.`); } }, `Confirm ${p.suggested}`),
			h('button', { class: 'bd-btn', type: 'button', onclick: () => { closeSheet(); act({ action: 'reject', spk: p.spk }, () => `Not ${p.suggested}.`); } }, 'Not this person')));
		kids.push(h('div', { class: 'namerow' }, f, save), note);
		if (p.lines >= 4) kids.push(h('div', { class: 'bd-opts' }, h('button', { class: 'bd-btn', type: 'button', title: 'If these lines are really two people: split them in two by voice', onclick: () => { closeSheet(); act({ action: 'split', spk: p.spk }, (r) => (r.split ? `Split off ${r.split.name}: ${plural(r.split.lines, 'line')}. Tap it to give a name.` : 'Split.')); } }, 'Split into two people')));
		openSheet(h('div', { class: 'setsheet spk-sheet' }, ...kids));
		requestAnimationFrame(() => { f.focus(); f.select(); });
	}

	function lineSheet(d, line, { playFrom } = {}) { // playFrom: a function when this line has kept audio (js/meeting-audio.js): adds "Play from here"
		const ANY = { name: 'New name', desc: 'type a name', pin: true, raw: true, anyFolder: true, typed: (t) => (t ? `a new speaker called “${t}”` : 'type a name') };
		const ppl = d.people || [], g = line.unsure ? ppl.findIndex((p) => p.spk === line.guess) : -1;
		const items = [ANY, ...ppl.map((p) => ({ name: who(p), desc: `${plural(p.lines, 'line')}${p.spk === line.spk ? ', now' : p.spk === line.guess && line.unsure ? ', best guess' : ''}`, value: p.spk })), ...(playFrom ? [{ name: 'Play from here', desc: 'This line and the ones after it, with sound', play: playFrom }] : [])];
		keyList({ title: line.unsure ? 'Unclear: who said this?' : 'This line is…', items, sel: g >= 0 ? g + 1 : 1, filter: true, placeholder: 'A speaker or a new name', fuzzy: true, hintExtra: 'or type a new name',
			onPick: (p, typed) => {
				if (p.inert) return;
				if (p.play) { closeSheet(); p.play(); return; }
				const name = p.anyFolder ? (typed || '').trim() : '';
				if (p.anyFolder && !name) return;
				closeSheet();
				act({ action: 'line', n: line.n, ...(p.anyFolder ? { name } : { spk: p.value }) }, () => `That line is now ${p.anyFolder ? name : p.name}.`)
					.then((r) => { if (r?.similar?.length) { const to = (r.people || []).find((x) => x.name === (p.anyFolder ? name : p.name)) || (r.people || []).find((x) => x.spk === p.value); if (to) similarSheet(r, to, r.similar); } });
			} });
	}

	// the lines that sound more like `to` than like their own speaker, all ticked: one button moves the ticked ones (one Undo)
	function similarSheet(d, to, list) {
		const boxes = list.map((x) => h('input', { type: 'checkbox', checked: true, 'aria-label': `Move: ${x.text.slice(0, 60)}` }));
		const go = h('button', { class: 'btn sm', type: 'button' });
		const count = () => { const k = boxes.filter((b) => b.checked).length; go.textContent = k ? `Move ${plural(k, 'line')} to ${who(to)}` : 'Nothing ticked'; go.disabled = !k; };
		boxes.forEach((b) => b.addEventListener('change', count)); count();
		go.addEventListener('click', () => {
			const ns = list.filter((_, i) => boxes[i].checked).map((x) => x.n);
			if (!ns.length) return;
			closeSheet(); act({ action: 'lines', ns, spk: to.spk }, () => `Moved ${plural(ns.length, 'line')} to ${who(to)}.`);
		});
		openSheet(h('div', { class: 'setsheet spk-sheet spk-similar' },
			h('h2', null, `Also ${who(to)}?`),
			h('div', { class: 'sub' }, `These lines sound more like ${who(to)} than like the speaker they show now. Untick any that are not.`),
			h('div', { class: 'spk-simlist' }, ...list.map((x, i) => h('label', { class: 'spk-sim' }, boxes[i], h('span', null, h('b', null, x.who), ' ', x.text.length > 140 ? `${x.text.slice(0, 140)}…` : x.text)))),
			h('div', { class: 'namerow' }, h('button', { class: 'bd-btn', type: 'button', onclick: closeSheet }, 'No'), go)));
	}

	function speakerList(d, open) {
		const ppl = d.people || [];
		if (!ppl.length) return null;
		return h('div', { class: 'spk-list', role: 'group', 'aria-label': 'Speakers' }, h('span', { class: 'sub' }, 'Speakers'),
			...ppl.map((p) => h('button', { class: 'spk-chip' + (p.guess ? ' guess' : ''), type: 'button', title: 'Rename this speaker', onclick: () => open(p) }, who(p), h('span', { class: 'sub' }, ` ${p.lines}`))));
	}

	function decorate(tr, d, { onSpeaker, onLine }) {
		const byN = new Map((d.transcript || []).map((l) => [String(l.n), l])), ppl = new Map((d.people || []).map((p) => [p.spk, p]));
		for (const row of tr.querySelectorAll('p.ln')) {
			const l = byN.get(row.dataset.n), b = row.querySelector('b'); if (!l || l.img || !b || (l.spk == null && !l.unsure)) continue;
			const p = l.spk != null && ppl.get(l.spk);
			if (l.unsure) { b.classList.add('spk-who', 'unsure'); b.setAttribute('role', 'button'); b.tabIndex = 0; b.title = 'The voice matched no speaker well enough: tap to say who it was'; b.addEventListener('click', () => onLine(l)); b.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onLine(l); } }); }
			if (p) { b.classList.add('spk-who'); b.setAttribute('role', 'button'); b.tabIndex = 0; b.title = 'Rename this speaker'; b.addEventListener('click', () => onSpeaker(p)); b.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSpeaker(p); } }); }
			const more = h('button', { class: 'spk-more', type: 'button', 'aria-label': 'Who said this line?', title: 'This line is…', onclick: () => onLine(l) }, icon('more', 18));
			row.append(more);
			// press-and-hold on a phone (once; the browser's own menu after it is suppressed). A desktop right-click stays the browser's (copy).
			let t = 0, x = 0, y = 0, held = 0;
			row.addEventListener('contextmenu', (e) => { clearTimeout(t); if (held && Date.now() - held < 1500) e.preventDefault(); });
			row.addEventListener('touchstart', (e) => { if (e.target.closest?.('.mtg-play')) return; /* the ▶ has its own press-and-hold (Play from here) */ x = e.touches[0].clientX; y = e.touches[0].clientY; clearTimeout(t); t = setTimeout(() => { held = Date.now(); onLine(l); }, 520); }, { passive: true });
			row.addEventListener('touchmove', (e) => { if (Math.abs(e.touches[0].clientX - x) + Math.abs(e.touches[0].clientY - y) > 10) clearTimeout(t); }, { passive: true });
			for (const ev of ['touchend', 'touchcancel']) row.addEventListener(ev, () => clearTimeout(t));
		}
	}
	return { speakerSheet, lineSheet, similarSheet, speakerList, decorate };
}
