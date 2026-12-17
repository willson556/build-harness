/* 3D models in the file viewer (Ben, 2026-12-09: "can you add stl and step preview"). js/viewer.js imports this module only when a
   model opens (the server says kind 'model', lib/files.mjs), and this module imports three.js and its loaders only then too, from
   /vendor/3d/ (lib/vendor3d.mjs): a normal chat page loads none of it. STEP and IGES go through OpenCascade compiled to WASM
   (occt-import-js) in a worker, so a slow tessellation never freezes the page. Nothing runs at load.
   Gestures: drag / one finger turns it, right-drag, shift-drag or two fingers pan, wheel, pinch, ⌃+wheel and a Safari trackpad
   pinch zoom; keys: arrows turn, + − zoom, 0 resets, W cycles Shaded / Edges / Wire. The canvas owns its strokes (the viewer's
   swipe-away stands aside on it: .m3d in viewer.js). Renders only when something moved; ends itself once the box leaves the page. */
import { h } from '/js/core.js';

const V3 = '/vendor/3d/';
// what each extension is read as, and its size limit: meshes are cheap to show; a STEP file grows 10-50x when tessellated in WASM
const FMT = { stl: 'stl', obj: 'obj', glb: 'glb', '3mf': '3mf', step: 'step', stp: 'step', iges: 'iges', igs: 'iges' };
// (a 22 MB STEP assembly took 12 s and 1.3 GB to read on the maintainer's server); a phone gets lower limits, a tab there is killed sooner
export const MODEL_CAP = { mesh: 150 << 20, cad: 30 << 20, phoneMesh: 60 << 20, phoneCad: 15 << 20 };
const EDGE_MAX = 1_500_000, EDGE_AUTO = 300_000; // triangles: above the first Edges is not offered (EdgesGeometry runs on the main thread), above the second it is not the default
const MERGE_OVER = 50; // a STEP assembly with more parts than this has its same-coloured parts merged: one draw call per colour
const MODES = [['shaded', 'Shaded'], ['edges', 'Edges'], ['wire', 'Wire']];
const isCad = (f) => f === 'step' || f === 'iges';
const mb = (n) => `${(n / (1 << 20)).toFixed(n < 10 << 20 ? 1 : 0)} MB`;
const num = (x) => (Math.abs(x) >= 100 ? x.toFixed(1) : Math.abs(x) >= 1 ? x.toFixed(2) : x.toPrecision(3)).replace(/\.0+$|(\.\d*?)0+$/, '$1');

export function modelFormat(name) { return FMT[(/\.([A-Za-z0-9]+)$/.exec(name || '')?.[1] || '').toLowerCase()] || null; }

// box: the viewer's holder (.m3d, already on the page); d: /api/file's answer; raw: the file's bytes URL
export function modelView(box, d, raw) {
	const fmt = modelFormat(d.name);
	if (!fmt) return box.replaceChildren(msg('Not a model this viewer reads', d.name));
	const phone = matchMedia('(pointer: coarse)').matches, cap = MODEL_CAP[(phone ? 'phone' : '') + (isCad(fmt) ? (phone ? 'Cad' : 'cad') : (phone ? 'Mesh' : 'mesh'))];
	if (d.size > cap) {
		const go = h('button', { class: 'vbtn', type: 'button', onclick: () => show(box, d, raw, fmt) }, 'Try anyway');
		return box.replaceChildren(msg(`Too big to preview (${mb(d.size)}; the limit for ${fmt.toUpperCase()}${phone ? ' on a phone' : ''} is ${mb(cap)})`,
			isCad(fmt) ? 'OpenCascade needs many times the file size in memory to tessellate it, and a phone tab may crash. Download opens it in a CAD program.' : 'A phone tab may run out of memory. Download opens it in a 3D program.', go));
	}
	return show(box, d, raw, fmt);
}

function msg(title, sub, action) { return h('div', { class: 'vmsg' + (action === false ? ' err' : '') }, h('b', null, title), sub ? h('div', { class: 'sub m3d-sub' }, sub) : null, action || null); }

async function show(box, d, raw, fmt) {
	const prog = h('div', { class: 'm3d-prog', role: 'status' }, 'Loading the 3D viewer…');
	const stage = h('div', { class: 'm3d-stage' }), bar = h('div', { class: 'm3d-bar' }), info = h('div', { class: 'm3d-info' });
	box.replaceChildren(stage, prog);
	// everything that holds memory, the GPU or a timer, so stop() can let go of whatever exists so far (a throw mid-setup included)
	const ac = new AbortController(); let worker = null, ended = false, renderer = null, scene = null, controls = null, ro = null, envTex = null, tick = 0, slow = 0;
	const gone = () => !box.isConnected || Boolean(box.closest('[hidden]')); // closed (the viewer is hidden; opening again paints afresh) or replaced
	const stop = () => {
		if (ended) return; ended = true; ac.abort(); worker?.terminate(); clearInterval(watch); clearInterval(tick); clearTimeout(slow); ro?.disconnect(); controls?.dispose();
		scene?.traverse((o) => { o.geometry?.dispose?.(); for (const m of [].concat(o.material || [])) { m.map?.dispose?.(); m.dispose?.(); } });
		envTex?.dispose(); if (renderer) { renderer.dispose(); renderer.forceContextLoss(); }
	};
	const watch = setInterval(() => { if (gone()) { clearInterval(watch); stop(); } }, 2000);
	const fail = (title, sub) => { const was = gone(); stop(); if (!was) box.replaceChildren(msg(title, sub, false)); };
	try {
		const [THREE, { OrbitControls }, { RoomEnvironment }] = await Promise.all([import(V3 + 'three.module.js'), import(V3 + 'addons/controls/OrbitControls.js'), import(V3 + 'addons/environments/RoomEnvironment.js')]);
		if (gone()) return stop();
		// the bytes, with progress (the server sends the length)
		const res = await fetch(raw, { signal: ac.signal, credentials: 'same-origin' });
		if (!res.ok) return fail(`Could not fetch the file (${res.status})`, d.path);
		const total = Number(res.headers.get('content-length')) || d.size || 0, rd = res.body?.getReader?.();
		let buf;
		if (rd) {
			const parts = []; let got = 0, t = 0;
			for (;;) {
				const { done, value } = await rd.read(); if (done) break;
				parts.push(value); got += value.length;
				if (Date.now() - t > 120) { t = Date.now(); prog.textContent = `Downloading ${mb(got)}${total ? ` of ${mb(total)}` : ''}…`; }
			}
			buf = new Uint8Array(got); let o = 0; for (const p of parts) { buf.set(p, o); o += p.length; } parts.length = 0; // not two copies at once
		} else buf = new Uint8Array(await res.arrayBuffer());
		if (gone()) return stop();
		prog.textContent = isCad(fmt) ? `Tessellating the ${fmt.toUpperCase()} model in OpenCascade…` : 'Reading the model…';
		await new Promise((r) => requestAnimationFrame(() => setTimeout(r))); // let that line paint before a parse that takes a moment
		let obj, units, parts = 0;
		if (isCad(fmt)) {
			const out = await new Promise((resolve, reject) => {
				worker = new Worker(V3 + 'occt/worker.js'); // lib/vendor3d.mjs
				const t0 = Date.now(), line = prog.textContent; tick = setInterval(() => { prog.textContent = `${line} ${Math.round((Date.now() - t0) / 1000)} s`; }, 1000); // it is working, not stuck
				slow = setTimeout(() => { clearInterval(tick); reject(new Error('OpenCascade took more than 3 minutes')); }, 180_000);
				worker.onmessage = (e) => { clearTimeout(slow); clearInterval(tick); if (e.data?.ok) resolve(e.data.result); else reject(new Error(e.data?.error || 'the STEP reader failed')); };
				worker.onerror = (e) => { clearTimeout(slow); clearInterval(tick); e.preventDefault?.(); reject(new Error(e.message || 'the STEP reader did not start')); };
				worker.postMessage({ format: fmt, buffer: buf, params: { linearUnit: 'millimeter', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.001, angularDeflection: 0.5 } }, [buf.buffer]);
			});
			worker.terminate(); worker = null;
			if (gone()) return stop();
			if (!out?.success) return fail(`OpenCascade could not read this ${fmt.toUpperCase()} file`, 'It may be damaged, or use a schema the reader does not know. Download opens it in a CAD program.');
			obj = cadGroup(THREE, out); units = 'mm'; parts = out.meshes.length;
		} else {
			obj = await meshObject(THREE, fmt, buf);
			units = fmt === 'glb' ? 'm' : null;
		}
		if (gone()) return stop();
		// what is in it
		let tris = 0, meshes = 0;
		obj.traverse((o) => { if (o.isMesh && o.geometry) { meshes++; const g = o.geometry; tris += (g.index ? g.index.count : g.attributes.position.count) / 3; } });
		obj.updateMatrixWorld(true);
		const bb = new THREE.Box3().setFromObject(obj);
		if (!meshes || bb.isEmpty()) return fail('Nothing to draw in this file', isCad(fmt) ? 'It has no solids or surfaces (only curves, points or annotations), which this preview does not show.' : 'It holds no triangles.');

		// the scene: colours from the theme (read now; the background is the CSS one, so it follows a theme change by itself)
		const css = getComputedStyle(box), col = (v, f) => { try { return new THREE.Color(css.getPropertyValue(v).trim() || f); } catch { return new THREE.Color(f); } };
		const fg = col('--fg', '#ebe8e3'), bgc = col('--sunken', '#141311'), acc = col('--accent', '#8286ff');
		const dark = bgc.getHSL({}).l < 0.5, body = bgc.clone().lerp(fg, 0.62), edge = dark ? bgc : fg;
		renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
		renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2)); renderer.setClearColor(0x000000, 0); renderer.toneMapping = THREE.NeutralToneMapping;
		const cv = renderer.domElement; cv.className = 'm3d-cv'; cv.tabIndex = -1;
		cv.setAttribute('aria-label', `3D view of ${d.name}`); cv.setAttribute('role', 'img');
		scene = new THREE.Scene(); const pmrem = new THREE.PMREMGenerator(renderer); envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture; pmrem.dispose();
		scene.environment = envTex; scene.environmentIntensity = 0.35; // soft reflections, so PBR materials (GLB, 3MF) are not black
		const camera = new THREE.PerspectiveCamera(40, 1, 1, 10);
		scene.add(new THREE.HemisphereLight(0xffffff, 0x444444, 0.8));
		const head = new THREE.DirectionalLight(0xffffff, 1.5); head.position.set(0.4, 0.8, 1); camera.add(head); scene.add(camera); // a headlight: lit from where you look
		// default material for files that carry none (STL, OBJ); colours of their own (STEP, 3MF, GLB) are kept
		const mats = new Set();
		obj.traverse((o) => {
			if (!o.isMesh) return;
			if (!o.material || fmt === 'stl' || fmt === 'obj') o.material = new THREE.MeshStandardMaterial({ color: body, metalness: 0.05, roughness: 0.6, vertexColors: !!(fmt === 'stl' && o.geometry.attributes.color) });
			for (const m of [].concat(o.material)) { if (m.userData.plain) m.color.copy(body); m.side = THREE.DoubleSide; m.polygonOffset = true; m.polygonOffsetFactor = 1; m.polygonOffsetUnits = 1; mats.add(m); }
		});
		scene.add(obj); // from here stop() disposes its geometry and materials too
		const centre = bb.getCenter(new THREE.Vector3()), size = bb.getSize(new THREE.Vector3()), radius = Math.max(size.length() / 2, 1e-6);

		const zUp = isCad(fmt) || fmt === 'stl' || fmt === '3mf'; // CAD and print files are Z-up; glTF and OBJ are Y-up
		camera.up.set(0, zUp ? 0 : 1, zUp ? 1 : 0); // before the controls: they take their axis from it once
		controls = new OrbitControls(camera, cv);
		controls.enableDamping = true; controls.dampingFactor = 0.12; controls.screenSpacePanning = true; controls.zoomToCursor = true;
		const fit = () => {
			controls.enableDamping = false; controls.update(); controls.enableDamping = true; // drop any turn or zoom still easing out
			const half = Math.min(camera.fov / 2, (Math.atan(Math.tan((camera.fov * Math.PI) / 360) * camera.aspect) * 180) / Math.PI); // the narrower of the two: a tall phone view fits the width
			const dist = radius / Math.sin((half * Math.PI) / 180) * 1.05;
			const dir = (zUp ? new THREE.Vector3(1, -1.2, 0.8) : new THREE.Vector3(1, 0.8, 1.2)).normalize(); // three-quarters from the front right, above
			camera.near = radius / 1000; camera.far = radius * 1000; camera.updateProjectionMatrix();
			controls.target.copy(centre); camera.position.copy(centre).addScaledVector(dir, dist);
			camera.lookAt(centre); controls.minDistance = radius / 500; controls.maxDistance = radius * 50; controls.update(); kick();
		};
		let queued = false, frames = 0;
		const frame = () => { queued = false; if (gone()) return stop(); controls.update(); renderer.render(scene, camera); frames++; };
		const kick = () => { if (!queued && !ended) { queued = true; requestAnimationFrame(frame); } };
		controls.addEventListener('change', kick);
		const sizeIt = () => { const w = stage.clientWidth, hh = stage.clientHeight; if (!w || !hh) return; renderer.setSize(w, hh, false); camera.aspect = w / hh; camera.updateProjectionMatrix(); kick(); };
		ro = new ResizeObserver(() => { if (gone()) return stop(); sizeIt(); });

		// display modes: shaded, shaded with feature edges, wireframe
		let mode = isCad(fmt) && tris <= EDGE_AUTO ? 'edges' : 'shaded', edges = null;
		const setMode = (m) => {
			mode = m;
			if (m === 'edges' && !edges) {
				edges = new THREE.Group(); const lm = new THREE.LineBasicMaterial({ color: edge });
				obj.traverse((o) => { if (o.isMesh) { const l = new THREE.LineSegments(new THREE.EdgesGeometry(o.geometry, 25), lm); l.matrixAutoUpdate = false; l.matrix.copy(o.matrixWorld); edges.add(l); } });
				scene.add(edges);
			}
			if (edges) edges.visible = m === 'edges';
			for (const mt of mats) { mt.wireframe = m === 'wire'; if (mt.color && m === 'wire') { mt.userData.c ??= mt.color.clone(); mt.color.copy(acc); } else if (mt.userData.c) mt.color.copy(mt.userData.c); mt.needsUpdate = true; }
			for (const b of seg.children) b.setAttribute('aria-pressed', String(b.dataset.m === m));
			kick();
		};
		const seg = h('div', { class: 'm3d-seg', role: 'group', 'aria-label': 'Display' }, MODES.map(([m, label]) => h('button', { type: 'button', class: 'm3d-b', 'data-m': m, title: `${label} (W cycles)`, disabled: m === 'edges' && tris > EDGE_MAX ? '' : null, onclick: () => setMode(m) }, label)));
		const reset = h('button', { type: 'button', class: 'm3d-b', title: 'Reset the view (0)', 'aria-label': 'Reset the view', onclick: () => fit() }, 'Reset');
		bar.append(seg, reset);
		const dims = `${num(size.x)} × ${num(size.y)} × ${num(size.z)}${units ? ' ' + units : ''}`;
		const unitNote = units === 'mm' ? `${fmt.toUpperCase()}, converted to mm` : units === 'm' ? 'glTF, metres' : fmt === '3mf' ? '3MF units (millimetres unless the file says otherwise)' : `${fmt.toUpperCase()} stores no units (numbers as in the file, usually mm)`;
		info.append(h('b', null, dims), h('span', null, `${Math.round(tris).toLocaleString()} triangles${parts > 1 ? ` · ${parts} parts` : ''}`), h('span', { class: 'm3d-u' }, unitNote));
		info.title = `Bounding box ${dims}\nfrom ${num(bb.min.x)}, ${num(bb.min.y)}, ${num(bb.min.z)} to ${num(bb.max.x)}, ${num(bb.max.y)}, ${num(bb.max.z)}`;
		stage.append(cv); box.replaceChildren(stage, bar, info);

		// Safari's trackpad pinch arrives as gesture events, not ⌃+wheel; on iOS the same events copy a touch pinch (OrbitControls has it)
		let touches = 0, gs = 1;
		cv.addEventListener('pointerdown', (e) => { if (e.pointerType === 'touch') touches++; });
		const up = (e) => { if (e.pointerType === 'touch') touches = Math.max(0, touches - 1); };
		cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
		cv.addEventListener('gesturestart', (e) => { e.preventDefault(); gs = 1; }, { passive: false });
		cv.addEventListener('gesturechange', (e) => { e.preventDefault(); if (touches || !e.scale) return; const r = e.scale / gs; gs = e.scale; if (r > 1) controls.dollyOut(r); else controls.dollyIn(1 / r); controls.update(); kick(); }, { passive: false });
		cv.addEventListener('contextmenu', (e) => e.preventDefault()); // right-drag pans
		box._key = (e) => {
			const k = e.key, step = Math.PI / 12;
			if (k === '+' || k === '=') controls.dollyOut(1.25); else if (k === '-' || k === '_') controls.dollyIn(1.25);
			else if (k === '0') return (e.preventDefault(), fit());
			else if (k === 'w' || k === 'W') { const i = MODES.findIndex(([m]) => m === mode); let n = (i + 1) % MODES.length; if (MODES[n][0] === 'edges' && tris > EDGE_MAX) n = (n + 1) % MODES.length; setMode(MODES[n][0]); }
			else if (k === 'ArrowLeft') controls.rotateLeft(-step); else if (k === 'ArrowRight') controls.rotateLeft(step);
			else if (k === 'ArrowUp') controls.rotateUp(-step); else if (k === 'ArrowDown') controls.rotateUp(step);
			else return;
			e.preventDefault(); controls.update(); kick();
		};
		box._state = () => ({ fmt, tris: Math.round(tris), meshes, parts, size: [size.x, size.y, size.z], units, mode, cam: camera.position.toArray(), target: controls.target.toArray(), w: cv.width, h: cv.height, frames }); // read by the tests
		setMode(mode); ro.observe(stage); sizeIt(); fit();
	} catch (e) {
		if (ac.signal.aborted || gone()) return stop();
		fail(`Could not show this ${fmt.toUpperCase()} model`, e?.message || String(e));
	}
}

// a mesh file read by three's own loaders (each imported on first use)
async function meshObject(THREE, fmt, buf) {
	const ab = buf.byteOffset === 0 && buf.byteLength === buf.buffer.byteLength ? buf.buffer : buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
	if (fmt === 'stl') {
		const { STLLoader } = await import(V3 + 'addons/loaders/STLLoader.js');
		const g = new STLLoader().parse(ab); g.computeVertexNormals(); // the file's own normals are often zero or wrong; one per face, from the winding
		return new THREE.Mesh(g);
	}
	if (fmt === 'obj') { const { OBJLoader } = await import(V3 + 'addons/loaders/OBJLoader.js'); return new OBJLoader().parse(new TextDecoder().decode(buf)); }
	if (fmt === '3mf') { const { ThreeMFLoader } = await import(V3 + 'addons/loaders/3MFLoader.js'); return new ThreeMFLoader().parse(ab); }
	const { GLTFLoader } = await import(V3 + 'addons/loaders/GLTFLoader.js'); // .glb: everything inside the one file (no Draco or KTX2 decoders here)
	return (await new GLTFLoader().parseAsync(ab, '')).scene;
}

const typed = (T, a) => (a instanceof T ? a : T.from(a)); // the worker sends typed arrays already
// OpenCascade's answer (occt-import-js): meshes already placed in the assembly, colours per solid and per face
function cadGroup(THREE, out) {
	const g = new THREE.Group(), C = (c) => new THREE.Color().setRGB(c[0], c[1], c[2], THREE.SRGBColorSpace);
	const key = (c) => (c ? c.map((x) => Math.round(x * 255)).join(',') : '');
	let list = out.meshes;
	if (list.length > MERGE_OVER) { // many parts: same colour, one mesh (parts with coloured faces stay as they are)
		const buckets = new Map(), rest = [];
		for (const m of list) { if ((m.brep_faces || []).some((f) => f.color)) rest.push(m); else { const k = key(m.color); if (!buckets.has(k)) buckets.set(k, []); buckets.get(k).push(m); } }
		list = rest;
		for (const ms of buckets.values()) {
			let nv = 0, ni = 0; for (const m of ms) { nv += m.attributes.position.array.length; ni += m.index.array.length; }
			const pos = new Float32Array(nv), idx = new Uint32Array(ni), allN = ms.every((m) => m.attributes.normal?.array?.length === m.attributes.position.array.length), nor = allN ? new Float32Array(nv) : null;
			let vo = 0, io = 0;
			for (const m of ms) {
				const p = m.attributes.position.array, ix = m.index.array, base = vo / 3;
				pos.set(p, vo); if (nor) nor.set(m.attributes.normal.array, vo);
				for (let i = 0; i < ix.length; i++) idx[io + i] = ix[i] + base;
				vo += p.length; io += ix.length;
			}
			list.push({ name: '', color: ms[0].color, attributes: { position: { array: pos }, ...(nor ? { normal: { array: nor } } : {}) }, index: { array: idx }, brep_faces: [] });
		}
	}
	for (const m of list) {
		const geo = new THREE.BufferGeometry();
		geo.setAttribute('position', new THREE.BufferAttribute(typed(Float32Array, m.attributes.position.array), 3));
		if (m.attributes.normal?.array?.length) geo.setAttribute('normal', new THREE.BufferAttribute(typed(Float32Array, m.attributes.normal.array), 3));
		geo.setIndex(new THREE.BufferAttribute(typed(Uint32Array, m.index.array), 1));
		if (!geo.attributes.normal) geo.computeVertexNormals();
		const base = m.color ? C(m.color) : null, faced = (m.brep_faces || []).some((f) => f.color);
		const mat = (c) => { const x = new THREE.MeshStandardMaterial({ color: c || 0xffffff, metalness: 0.05, roughness: 0.55 }); x.userData.plain = !c; return x; }; // plain: no colour in the file, the theme's model colour
		let mesh;
		if (faced) { // faces coloured on their own: one material per colour, the faces as groups
			const byKey = new Map(), mats = [];
			for (const f of m.brep_faces) {
				const k = key(f.color || m.color); if (!byKey.has(k)) { byKey.set(k, mats.length); mats.push(mat(f.color ? C(f.color) : base)); }
				geo.addGroup(f.first * 3, (f.last - f.first + 1) * 3, byKey.get(k));
			}
			mesh = new THREE.Mesh(geo, mats);
		} else mesh = new THREE.Mesh(geo, mat(base));
		mesh.name = m.name || '';
		g.add(mesh);
	}
	return g;
}
