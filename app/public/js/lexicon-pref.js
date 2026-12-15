// App Settings → Voice & meetings → "Pronunciations" (task board, 2026-12-13: "a user-editable lexicon" for names and acronyms).
// One "word = how to say it" per line; server-wide (voice.json, lib/speech-text.mjs lexicon), so
// conversation mode, Read aloud, the voice page, the iPhone app and the Siri Shortcut all say it the same way. A word with a capital
// letter matches exactly; an all-lowercase one in any case. Nothing runs at load: lexiconPref() builds the block when the sheet opens.
export function lexiconPref({ h, api, toast, fail }) {
	const ta = h('textarea', { class: 'field', id: 'voice-lexicon', rows: '6', spellcheck: 'false', 'aria-label': 'Pronunciations, one per line: word = how to say it', placeholder: 'Nguyen = Win\nAcmeCo = Ack-mee co\nPSU = P S U' });
	const save = h('button', { class: 'btn', type: 'button', id: 'voice-lexicon-save', disabled: true }, 'Save');
	const status = h('div', { class: 'sub mt-2' }, 'Loading…');
	let saved = '';
	ta.addEventListener('input', () => { save.disabled = ta.value === saved; });
	save.addEventListener('click', async () => {
		save.disabled = true;
		try { const r = await api('POST', '/api/voice/lexicon', { text: ta.value }); saved = ta.value; toast(`Pronunciations saved (${r.count}).`); status.textContent = `${r.count} saved. They apply to the next sentence spoken.`; }
		catch (e) { save.disabled = false; fail(e); }
	});
	api('GET', '/api/voice/lexicon').then((r) => {
		ta.value = saved = r.text || '';
		const built = Object.keys(r.builtIn || {});
		status.textContent = `One per line: word = how to say it. Spell it the way it sounds ("Lithy-on"); letters said one by one go with spaces ("B M S"). Built in already: ${built.slice(0, 12).join(', ')}${built.length > 12 ? ', …' : ''}. Yours win.`;
	}, (e) => { status.textContent = `Could not load them: ${e.message}`; });
	return [h('h3', null, 'Pronunciations'), ta, h('div', { class: 'row mt-2' }, save), status];
}
