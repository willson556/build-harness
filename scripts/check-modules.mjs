#!/usr/bin/env node
// Links (never evaluates) the page's ES modules: public/app.js and every public/js/*.js. A missing or misspelt export, a missing
// file or a duplicate top-level name fails with the file and the name; node --check cannot see any of these, and the page is blank.
// Usage: node --experimental-vm-modules scripts/check-modules.mjs [public dir]   (default: app/public beside this script)
// Specifiers: '/js/x.js' (from the public root, as the page loads them), './x.js' and '../x.js' (from the importing file); any other is an error.
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (!vm.SourceTextModule) { console.error('check-modules: run with node --experimental-vm-modules'); process.exit(2); }
const pub = path.resolve(process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'app', 'public'));
const rel = (f) => path.relative(pub, f) || f;
const entries = [path.join(pub, 'app.js')];
const jsDir = path.join(pub, 'js');
if (fs.existsSync(jsDir)) for (const n of fs.readdirSync(jsDir).sort()) if (n.endsWith('.js')) entries.push(path.join(jsDir, n));

const context = vm.createContext({});
function resolveSpec(spec, from) {
	let f;
	if (spec.startsWith('/')) f = path.join(pub, spec);
	else if (spec.startsWith('./') || spec.startsWith('../')) f = path.resolve(path.dirname(from), spec);
	else throw new Error(`${rel(from)}: cannot resolve import '${spec}' (only '/js/x.js', './x.js' and '../x.js' are allowed)`);
	f = path.normalize(f);
	if (f !== pub && !f.startsWith(pub + path.sep)) throw new Error(`${rel(from)}: import '${spec}' leaves the public folder`);
	if (!fs.existsSync(f) || !fs.statSync(f).isFile()) throw new Error(`${rel(from)}: import '${spec}' names a file that does not exist (${rel(f)})`);
	return f;
}
const fails = [];
const cache = new Map();   // file -> module, or the Error that building it threw
function load(f) {
	if (cache.has(f)) { const m = cache.get(f); if (m instanceof Error) throw m; return m; }
	try {
		const m = new vm.SourceTextModule(fs.readFileSync(f, 'utf8'), { context, identifier: f });
		cache.set(f, m); return m;
	} catch (e) { const w = new Error(`${rel(f)}: ${e.message}`); cache.set(f, w); throw w; }
}
for (const f of entries) {
	if (!fs.existsSync(f)) { fails.push(`${rel(f)}: file does not exist`); continue; }
	try {
		const m = load(f);
		if (m.status === 'unlinked') await m.link((spec, ref) => load(resolveSpec(spec, ref.identifier)));
	} catch (e) {
		// V8's link errors name the export but not the file: add the importing file when the message lacks one
		const msg = String(e.message || e);
		fails.push(msg.includes(rel(f)) || /\.js[: ]/.test(msg.split('\n')[0]) ? msg : `${rel(f)}: ${msg}`);
	}
}
if (fails.length) { console.error('check-modules: the page modules do not link:\n' + [...new Set(fails)].map((x) => '  ' + x).join('\n')); process.exit(1); }
console.log(`check-modules: ok (${entries.length} modules linked)`);
