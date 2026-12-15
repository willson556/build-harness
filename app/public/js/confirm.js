// askConfirm: the one in-app confirmation (Ben 2026-12-02 design review, P2-8: the native confirm() looked foreign in the iPhone
// home-screen app). It is its own small dialog above the sheet layer, NOT openSheet, so asking from inside a sheet (Settings) leaves
// that sheet exactly as it was whether the answer is yes or no. Nothing runs at load; the dialog exists only while a question is open.
//   askConfirm({ title, body, ok = 'OK', cancel = 'Cancel', danger = false }) -> Promise<boolean>
// Enter presses the focused button (OK when focus is not on a button), Esc, the scrim and the ✕ cancel. A danger question styles OK as
// a warn button and puts focus on Cancel, so a stray Enter does not destroy anything.
import { h } from '/js/core.js';
import { icon } from '/js/icons.js';
let asking = null; // the open question: a second ask while one is open (a double tap) gets the same answer, so inert is saved and restored once
export function askConfirm({ title, body = '', ok = 'OK', cancel = 'Cancel', danger = false } = {}) {
	if (asking) return asking;
	return asking = new Promise((resolve) => {
		const back = document.activeElement, sheet = document.getElementById('sheet'), sheetWasInert = sheet?.inert;
		let done = false;
		const finish = (v) => {
			if (done) return; done = true;
			removeEventListener('keydown', onKey, true); wrap.remove();
			if (sheet) sheet.inert = Boolean(sheetWasInert);
			asking = null; if (back?.isConnected) back.focus({ preventScroll: true }); document.dispatchEvent(new Event('focus-return')); resolve(v);
		};
		const okBtn = h('button', { class: 'btn ' + (danger ? 'warn' : 'go'), type: 'button', id: 'confirm-ok', onclick: () => finish(true) }, ok);
		const noBtn = h('button', { class: 'btn', type: 'button', id: 'confirm-cancel', onclick: () => finish(false) }, cancel);
		const card = h('div', { class: 'confirm-card', role: 'alertdialog', 'aria-modal': 'true', 'aria-label': title, tabindex: '-1' },
			h('button', { class: 'sheet-close', type: 'button', 'aria-label': 'Cancel', onclick: () => finish(false) }, icon('close')),
			h('h2', null, title), body ? h('p', { class: 'sub confirm-body' }, body) : null,
			h('div', { class: 'row' }, noBtn, okBtn));
		const wrap = h('div', { id: 'confirm', class: 'confirm' }, h('div', { class: 'confirm-scrim', onclick: () => finish(false) }), card);
		function onKey(e) {
			if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); finish(false); }
			else if (e.key === 'Enter' && !e.isComposing) {
				e.preventDefault(); e.stopImmediatePropagation();
				const f = document.activeElement; if (f === noBtn || f === okBtn) f.click(); else okBtn.click();
			} else if (e.key === 'Tab') {
				e.preventDefault(); e.stopImmediatePropagation();
				const set = [noBtn, okBtn], i = set.indexOf(document.activeElement);
				set[(i + (e.shiftKey ? set.length - 1 : 1)) % set.length].focus();
			}
		}
		if (sheet) sheet.inert = true;
		addEventListener('keydown', onKey, true);
		document.body.append(wrap);
		(danger ? noBtn : okBtn).focus({ preventScroll: true });
	});
}
