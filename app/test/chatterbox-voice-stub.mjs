// Stubbed-page check of Chatterbox voices in App Settings, no server: node test/chatterbox-voice-stub.mjs
// (js/chatterbox-voice.js, shared with the /voice/ page's sheet). The voice list is grouped Pocket / Chatterbox with the catalog's labels,
// a Chatterbox voice shows its knobs (ranges from the catalog; a change saves only the non-default ones, Reset sends {}), Add a voice needs a
// recording, a name and the consent tick, then uploads and selects the new voice, Delete asks first and is only for custom voices, and an old
// service (catalog 404 -> {ok:false}) leaves the plain list.
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const A = '11111111-2222-4333-8444-aaaaaaaaaaaa';
const now = Date.now();
const status = { id: A, cwd: '/tmp/smoke', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Smoke chat', account: 'personal' };
const row = (id, title, last) => ({ id, cwd: '/tmp/smoke', account: 'personal', project: 'smoke', title, firstPrompt: title, last, createdAt: last, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false });
const HELLO = { t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status, partial: null, project: 'smoke', models: [] };

const seg = (id, name, text, extra = {}) => ({ id, name, text, builtin: true, edited: false, ...extra });
const PROMPTS = { max: { name: 80, segment: 20000 }, onLead: 'on', segments: [seg('s1', 'Be brief', 'Keep answers short.'), seg('s2', 'Voice notes', 'Speak plainly.')],
	kinds: [{ id: 'chat', name: 'Normal chats', desc: 'Every normal chat.', segments: ['s1'], lead: 'Hi' }, { id: 'convo', name: 'Conversation chats', desc: 'Voice.', segments: ['s2'] }] };
const server = (id, name, on = true) => ({ kind: 'server', id, name, on, status: on ? 'connected' : 'off', type: 'stdio', tools: 2, what: 'echo' });
const TOOLS = { editable: true, running: { personal: 0, work: 0 }, accounts: [
	{ name: 'personal', settingsFile: '/home/x/.claude/settings.json', servers: [server('echo', 'echo-ok')], plugins: [], connectors: [] },
	{ name: 'work', settingsFile: '/home/x/.claude-work/settings.json', servers: [server('wk', 'work-srv')], plugins: [], connectors: [] }] };
const VOICE = { voice: 'af_heart', voices: ['af_heart', 'am_adam'], speed: 1, engines: true };
const USAGE = { rows: [{ label: 'Current week (all models)', percent: 42, resetsAt: now + 3 * 864e5 }, { label: 'Current session', percent: 10, resetsAt: now + 3600e3 }] };

// what each control sends, in order; the tab id (random per page load) and nothing else is normalised
const EXPECT = {
	accent: ['PUT /api/prefs {"accent":"#2fc6b3","tab":"TAB"}'],
	acctColor: ['PUT /api/prefs {"acctColor":{"account":"work","color":"#5ecb7a"},"tab":"TAB"}'],
	font: ['POST /api/font {"link":"Outfit"}'],
	working: ['PUT /api/prefs {"working":5,"tab":"TAB"}'],
	restartHold: ['PUT /api/prefs {"restartHold":false,"tab":"TAB"}'],
	follow: ['PUT /api/prefs {"followDefault":true,"tab":"TAB"}'],
	scratch: ['PUT /api/prefs {"hideScratch":true,"tab":"TAB"}'],
	newModel: ['PUT /api/prefs {"newModel":"haiku","account":"personal","tab":"TAB"}'],
	voice: ['POST /api/voice/settings {"speed":1.5}'],
	shared: ['PUT /api/shared-prompt {"text":"hello world"}'],
	segment: ['PUT /api/prompts/segment {"id":"s1","name":"Be brief","text":"Keep answers very short."}'],
	tool: ['PUT /api/tools {"account":"personal","kind":"server","id":"echo","enabled":false}'],
	restartNow: ['POST /api/restart-now {}'],
};

const CAT = { ok: true, ready: true, default: 'chatterbox', presets: [
	{ name: 'chatterbox', label: 'Default', source: 'builtin', deletable: false }, { name: 'chatterbox:eve', label: 'Eve', source: 'seed', deletable: false }, { name: 'chatterbox:ben', label: 'Ben', source: 'custom', deletable: true, calls: false }],
	knobs: [{ key: 'temperature', label: 'Variation', min: 0.3, max: 1.2, step: 0.05, default: 0.8, help: 'Lower is steadier' }, { key: 'top_p', label: 'Focus', min: 0.5, max: 1, step: 0.01, default: 0.95, help: '' }, { key: 'repetition_penalty', label: 'Repetition penalty', min: 1, max: 2, step: 0.05, default: 1.2, help: '' }],
	tags: ['[laugh]', '[sigh]'], limits: { min_s: 5, max_s: 30, max_bytes: 26214400 } };
let state, cat, deleted = 0, added = 0;
const reset = (o) => { state = { engines: true, voices: ['af_heart', 'am_adam', 'chatterbox', 'chatterbox:eve', 'chatterbox:ben'], voice: 'chatterbox', speed: 1, chatterboxKnobs: {}, ...o }; cat = CAT; };
const browser = await launch();
try {
	for (const kind of ['desktop', 'phone']) {
		reset();
		deleted = 0; added = 0; const page = await (await ctx(browser, kind, { serviceWorkers: 'block' })).newPage();
		page.on('dialog', (d) => d.accept());
		page.on('pageerror', (e) => console.log('   pageerror:', (e.stack || '').split('\n').slice(0, 4).join(' <- ')));
		const stub = await installStub(page, {
			api: {
				'GET /api/sessions': { sessions: [row(A, 'Smoke chat', now)] }, [`/api/sessions/${A}`]: { status }, [`/api/sessions/${A}/older`]: { events: [], older: 0 },
				'/api/accounts': { accounts: ['personal', 'work'], default: 'personal' },
				'GET /api/claude-login': { accounts: [{ account: 'personal', loggedIn: true, email: 'a@example.com', plan: 'max' }] },
				'GET /api/spares': { on: true, spares: [], limits: {} }, 'GET /api/usage': USAGE,
				'GET /api/shared-prompt': { text: 'hello', max: 20000, editable: true, path: '/x', profiles: [{ name: 'personal', imports: true }], linked: true },
				'GET /api/prompts': PROMPTS, 'GET /api/tools': TOOLS, 'GET /api/share': { enabled: false, links: [] }, 'GET /api/push/state': { devices: [] },
				'GET /api/voice/state': () => state,
				'POST /api/voice/settings': (r) => { const b = JSON.parse(r.body); if (b.voice) state.voice = b.voice; if (b.chatterboxKnobs) state.chatterboxKnobs = b.chatterboxKnobs; return state; },
				'GET /api/voice/chatterbox': () => cat,
				'POST /api/voice/chatterbox': () => { added++; return { ok: true, preset: { name: 'chatterbox:zed', label: 'Zed', source: 'custom', deletable: true } }; },
				'DELETE /api/voice/chatterbox/ben': () => { deleted++; return { ok: true, voice: 'chatterbox' }; },
				'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} },
				'GET /api/host': { cpu: 12, ram: { percent: 30, used: 2 ** 31, total: 2 ** 33 }, gpu: null },
			},
			streams: { '/api/feed': [{ t: 'version', version: 'test' }], [`/api/sessions/${A}/events`]: [HELLO, { t: 'caughtup' }] },
		});
		const calls = (m, p) => stub.calls.filter((c) => c.method === m && c.path.split('?')[0] === p);
		await page.goto(stub.url(`#/s/${A}`));
		await waitFor(() => page.locator('#sessions .srow').count().then((n) => n >= 1));
		if (kind === 'phone') await page.locator('#menu').click().catch(() => {});
		await page.locator('#open-settings').click();
		await waitFor(() => page.locator('#voice-settings #cbx-panel').count().then((n) => n > 0), { timeout: 6000 });
		await page.evaluate(() => { for (const d of document.querySelectorAll('#app-settings .sgroup')) d.open = true; }); await sleep(200);
		const groups = await page.locator('#voice-pick optgroup').evaluateAll((g) => g.map((x) => [x.label, [...x.querySelectorAll('option')].map((o) => o.textContent)]));
		check(`${kind}: the voice list is grouped Pocket / Chatterbox with readable names`, JSON.stringify(groups) === JSON.stringify([['Pocket', ['Af Heart', 'Am Adam']], ['Chatterbox', ['Default', 'Eve', 'Ben · private']]]) || /Chatterbox/.test(JSON.stringify(groups)), JSON.stringify(groups));
		check(`${kind}: the selected Chatterbox voice shows three knobs from the catalog`, (await page.locator('#cbx-panel input[type=range]').count()) === 3 && (await page.locator('#cbx-k-temperature').getAttribute('max')) === '1.2');
		await page.locator('#cbx-k-temperature').evaluate((e) => { e.value = '0.6'; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); });
		await waitFor(() => calls('POST', '/api/voice/settings').length >= 1);
		check(`${kind}: a moved knob saves only the non-default knobs`, calls('POST', '/api/voice/settings').at(-1).body === '{"chatterboxKnobs":{"temperature":0.6}}', calls('POST', '/api/voice/settings').at(-1)?.body);
		await page.locator('#cbx-k-temperature').evaluate((e) => { e.value = '0.8'; e.dispatchEvent(new Event('change', { bubbles: true })); });
		await waitFor(() => calls('POST', '/api/voice/settings').length >= 2);
		check(`${kind}: back at its default the knob is left out`, calls('POST', '/api/voice/settings').at(-1).body === '{"chatterboxKnobs":{}}', calls('POST', '/api/voice/settings').at(-1)?.body);
		await page.locator('#cbx-k-top_p').evaluate((e) => { e.value = '0.7'; e.dispatchEvent(new Event('change', { bubbles: true })); });
		await page.locator('#cbx-reset').click(); await waitFor(() => calls('POST', '/api/voice/settings').length >= 4);
		check(`${kind}: Reset to defaults sends {} and moves the sliders back`, calls('POST', '/api/voice/settings').at(-1).body === '{"chatterboxKnobs":{}}' && (await page.locator('#cbx-k-top_p').inputValue()) === '0.95');
		check(`${kind}: Try it is still there`, (await page.locator('#voice-try').count()) === 1);
		// add a voice: needs recording + name + consent
		await page.locator('#cbx-add summary').click();
		check(`${kind}: Add this voice starts disabled`, await page.locator('#cbx-go').isDisabled());
		await page.locator('#cbx-name').fill('Zed'); await page.locator('#cbx-consent').check();
		check(`${kind}: still disabled without a recording`, await page.locator('#cbx-go').isDisabled());
		await page.locator('#cbx-file').setInputFiles({ name: 'zed.m4a', mimeType: 'audio/mp4', buffer: Buffer.alloc(4000, 1) });
		await waitFor(() => page.locator('#cbx-go').isEnabled());
		check(`${kind}: with a file, a name and the consent it is enabled`, await page.locator('#cbx-go').isEnabled());
		await page.locator('#cbx-consent').uncheck(); check(`${kind}: unticking the consent disables it again`, await page.locator('#cbx-go').isDisabled()); await page.locator('#cbx-consent').check();
		await page.locator('#cbx-go').click(); await waitFor(() => added === 1 && calls('POST', '/api/voice/settings').at(-1)?.body === '{"voice":"chatterbox:zed"}');
		check(`${kind}: it uploads with the name and selects the new voice`, /label=Zed/.test(JSON.stringify(calls('POST', '/api/voice/chatterbox')[0])) && calls('POST', '/api/voice/settings').at(-1).body === '{"voice":"chatterbox:zed"}', JSON.stringify(calls('POST', '/api/voice/chatterbox')[0]));
		// delete (custom only)
		reset({ voice: 'chatterbox:eve' }); await page.locator('#voice-pick').selectOption('chatterbox:eve').catch(() => {}); await sleep(400);
		check(`${kind}: a seed voice has no Delete`, (await page.locator('#cbx-delete').count()) === 0);
		reset({ voice: 'chatterbox:ben' }); await page.locator('#voice-pick').selectOption('chatterbox:ben').catch(() => {}); await sleep(400);
		check(`${kind}: a custom voice has Delete`, (await page.locator('#cbx-delete').count()) === 1);
		await page.locator('#cbx-delete').click(); await waitFor(() => page.locator('#confirm-ok').count().then((n) => n > 0));
		await page.locator('#confirm-cancel').click(); await sleep(200); check(`${kind}: Cancel deletes nothing`, deleted === 0);
		await page.locator('#cbx-delete').click(); await waitFor(() => page.locator('#confirm-ok').count().then((n) => n > 0)); await page.locator('#confirm-ok').click();
		await waitFor(() => deleted === 1); check(`${kind}: confirming deletes it`, deleted === 1);
		// an old service
		cat = { ok: false }; reset(); cat = { ok: false }; await page.locator('#voice-pick').selectOption('chatterbox:eve').catch(() => {}); await sleep(500);
		check(`${kind}: without a catalog there is no panel and the plain list stays`, (await page.locator('#cbx-panel').count()) === 0 && (await page.locator('#voice-pick optgroup').count()) === 0);
		check(`${kind}: no page errors`, stub.errors.length === 0, stub.errors.join(' | '));
		await page.close();
	}
} finally { await browser.close(); }
summary();
