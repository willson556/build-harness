// Usage: node app/test/ios-sim-wall-power.mjs <base as the simulator sees it> [webdriver url] [screenshot dir]
// The wall-power cell in real Mobile Safari (the iPhone Simulator on the Mac, driven by safaridriver; setup in ios-sim-convo-start.mjs):
// the instance must have WALL_POWER_* set (a real sensor or e2e-wall-power.mjs's fake). Checks the cell's text, that the bar keeps its
// height, that a tap opens the panel and a second one closes it, and saves a screenshot of each state.
// safaridriver's taps in the simulator deliver only touchstart, so the click is fired from the page (el.click()).
import fs from 'node:fs/promises';
import path from 'node:path';
import { check, summary } from './lib/browser.mjs';

const [simBase, WD = 'http://127.0.0.1:4444', shots = ''] = process.argv.slice(2);
const wd = async (m, p, body) => { const r = await fetch(WD + p, { method: m, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) }); const j = await r.json(); if (j.value?.error) throw new Error(`${p}: ${j.value.error} ${j.value.message}`); return j.value; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const { sessionId } = await wd('POST', '/session', { capabilities: { alwaysMatch: { browserName: 'safari', platformName: 'iOS', 'safari:useSimulator': true } } });
const S = `/session/${sessionId}`, js = (script, args = []) => wd('POST', `${S}/execute/sync`, { script, args });
const shot = async (name) => { if (shots) await fs.writeFile(path.join(shots, name), Buffer.from(await wd('GET', `${S}/screenshot`), 'base64')); };
try {
	await wd('POST', `${S}/url`, { url: `${simBase}/#/` });
	let ok = false; for (let i = 0; i < 150 && !(ok = await js("return Boolean(document.querySelector('#hostbar .pw'))")); i++) await sleep(200);
	check('sim: the Wall cell appears', ok);
	const m = await js(`const b = document.getElementById('hostbar'), c = b.querySelector('.pw'), t = c.querySelector('.utext'), cs = [...b.querySelectorAll(':scope > .hm')];
		return { text: t.textContent, fits: t.scrollWidth <= t.clientWidth + 1, h: b.getBoundingClientRect().height, cellH: cs.map((x) => Math.round(x.getBoundingClientRect().height * 10) / 10), cols: getComputedStyle(b).gridTemplateColumns.split(' ').length, ua: navigator.userAgent, spark: (c.querySelector('.pwspark path')?.getAttribute('d') || '').length }`);
	console.log(JSON.stringify(m));
	check('sim: reads Wall and watts', /^Wall\d+(\.\d)? W$/.test(m.text), m.text);
	check('sim: four columns, every cell the same height', m.cols === 4 && new Set(m.cellH).size === 1, JSON.stringify(m.cellH));
	check('sim: label and value fit', m.fits);
	check('sim: Mobile Safari', /iPhone.*Safari/.test(m.ua) && !/Chrome/.test(m.ua), m.ua);
	await shot('ios-wall-power-bar.png');
	await js("document.querySelector('#hostbar .pw').click()"); await sleep(400);
	const open = await js("const d = document.querySelector('#hostbar .pwdetail'); return { open: getComputedStyle(d).display === 'block', text: d.textContent, top: d.getBoundingClientRect().top, url: location.href }");
	check('sim: a tap opens the panel and stays on the page', open.open && open.url.startsWith(simBase), open.url);
	check('sim: the panel is on screen', open.top >= 0, String(open.top));
	check('sim: the panel names the sensor', /sensor\.\w+/.test(open.text), open.text);
	await shot('ios-wall-power-open.png');
	await js("document.querySelector('#hostbar .pw').click()"); await sleep(400);
	check('sim: a second tap closes it', await js("return getComputedStyle(document.querySelector('#hostbar .pwdetail')).display === 'none'"));
	check('sim: the bar kept its height', Math.abs((await js("return document.getElementById('hostbar').getBoundingClientRect().height")) - m.h) < 0.5);
} finally {
	await wd('DELETE', S).catch(() => {});
}
summary();
