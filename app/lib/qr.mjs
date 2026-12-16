// A small QR code encoder for the pairing link (remote access, docs/features/remote-access.md): byte mode, error correction level M,
// versions 1 to 10 (up to 213 bytes, plenty for `http://<address>:<port>/pair#<22 characters>`), mask picked by the standard penalty
// score. Written for build after Project Nayuki's reference implementation (MIT, nayuki.io/page/qr-code-generator-library); no
// dependency. Made on the server as SVG, so the page loads no QR code at all (Settings shows it as an <img> data: URL).
// Checked against an independent decoder (jsQR, 2026-12-15: every length up to version 10, every mask, all decoded); test/devices.test.mjs pins
// fingerprints of matrices decoded then, so a change to the encoder shows.

// level M, index = version (0 unused)
const ECC_PER_BLOCK = [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26];
const BLOCKS = [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5];
const FORMAT_M = 0; // format bits for level M
export const MAX_VERSION = 10;

const rawModules = (ver) => { let r = (16 * ver + 128) * ver + 64; if (ver >= 2) { const n = Math.floor(ver / 7) + 2; r -= (25 * n - 10) * n - 55; if (ver >= 7) r -= 36; } return r; };
const dataCodewords = (ver) => Math.floor(rawModules(ver) / 8) - ECC_PER_BLOCK[ver] * BLOCKS[ver];
const bit = (x, i) => ((x >>> i) & 1) !== 0;

function gfMul(x, y) { let z = 0; for (let i = 7; i >= 0; i--) { z = (z << 1) ^ ((z >>> 7) * 0x11d); z ^= ((y >>> i) & 1) * x; } return z; }
function rsDivisor(degree) {
	const r = new Array(degree).fill(0); r[degree - 1] = 1;
	let root = 1;
	for (let i = 0; i < degree; i++) { for (let j = 0; j < r.length; j++) { r[j] = gfMul(r[j], root); if (j + 1 < r.length) r[j] ^= r[j + 1]; } root = gfMul(root, 0x02); }
	return r;
}
function rsRemainder(data, div) {
	const r = div.map(() => 0);
	for (const b of data) { const f = b ^ r.shift(); r.push(0); div.forEach((c, i) => { r[i] ^= gfMul(c, f); }); }
	return r;
}
function interleave(data, ver) {
	const nb = BLOCKS[ver], ecc = ECC_PER_BLOCK[ver], raw = Math.floor(rawModules(ver) / 8);
	const short = nb - (raw % nb), shortLen = Math.floor(raw / nb), div = rsDivisor(ecc), blocks = [];
	for (let i = 0, k = 0; i < nb; i++) {
		const dat = data.slice(k, k + shortLen - ecc + (i < short ? 0 : 1)); k += dat.length;
		const e = rsRemainder(dat, div); if (i < short) dat.push(0);
		blocks.push(dat.concat(e));
	}
	const out = [];
	for (let i = 0; i < blocks[0].length; i++) blocks.forEach((b, j) => { if (i !== shortLen - ecc || j >= short) out.push(b[i]); });
	return out;
}

// -> { size, modules: boolean[][] (row-major, true = dark), version, mask }
export function qrMatrix(text, { mask: forceMask = -1 } = {}) {
	const bytes = [...Buffer.from(String(text), 'utf8')];
	let ver = 1;
	for (; ver <= MAX_VERSION; ver++) if (4 + (ver < 10 ? 8 : 16) + 8 * bytes.length <= dataCodewords(ver) * 8) break;
	if (ver > MAX_VERSION) throw new Error(`too long for a QR code here (${bytes.length} bytes)`);
	// the data bits: mode (byte), count, bytes, terminator, padding
	const bits = []; const put = (v, n) => { for (let i = n - 1; i >= 0; i--) bits.push((v >>> i) & 1); };
	put(4, 4); put(bytes.length, ver < 10 ? 8 : 16); for (const b of bytes) put(b, 8);
	const cap = dataCodewords(ver) * 8;
	put(0, Math.min(4, cap - bits.length)); put(0, (8 - (bits.length % 8)) % 8);
	for (let pad = 0xec; bits.length < cap; pad ^= 0xec ^ 0x11) put(pad, 8);
	const words = []; for (let i = 0; i < bits.length; i += 8) words.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));
	const all = interleave(words, ver);

	const size = ver * 4 + 17;
	const mod = Array.from({ length: size }, () => new Array(size).fill(false));
	const fn = Array.from({ length: size }, () => new Array(size).fill(false));
	const set = (x, y, dark) => { mod[y][x] = dark; fn[y][x] = true; };
	for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
	const finder = (x, y) => { for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) { const d = Math.max(Math.abs(dx), Math.abs(dy)), xx = x + dx, yy = y + dy; if (xx >= 0 && xx < size && yy >= 0 && yy < size) set(xx, yy, d !== 2 && d !== 4); } };
	finder(3, 3); finder(size - 4, 3); finder(3, size - 4);
	if (ver > 1) {
		const n = Math.floor(ver / 7) + 2, step = Math.floor((ver * 8 + n * 3 + 5) / (n * 4 - 4)) * 2, pos = [6];
		for (let p = size - 7; pos.length < n; p -= step) pos.splice(1, 0, p);
		for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
			if ((i === 0 && j === 0) || (i === 0 && j === n - 1) || (i === n - 1 && j === 0)) continue;
			for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(pos[i] + dx, pos[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
		}
	}
	const format = (m) => {
		const data = (FORMAT_M << 3) | m; let rem = data; for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
		const b = ((data << 10) | rem) ^ 0x5412;
		for (let i = 0; i <= 5; i++) set(8, i, bit(b, i));
		set(8, 7, bit(b, 6)); set(8, 8, bit(b, 7)); set(7, 8, bit(b, 8));
		for (let i = 9; i < 15; i++) set(14 - i, 8, bit(b, i));
		for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(b, i));
		for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(b, i));
		set(8, size - 8, true);
	};
	format(0);
	if (ver >= 7) {
		let rem = ver; for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
		const b = (ver << 12) | rem;
		for (let i = 0; i < 18; i++) { const a = size - 11 + (i % 3), c = Math.floor(i / 3); set(a, c, bit(b, i)); set(c, a, bit(b, i)); }
	}
	// the codewords, in the zigzag
	let i = 0;
	for (let right = size - 1; right >= 1; right -= 2) {
		if (right === 6) right = 5;
		for (let v = 0; v < size; v++) for (let j = 0; j < 2; j++) {
			const x = right - j, up = ((right + 1) & 2) === 0, y = up ? size - 1 - v : v;
			if (!fn[y][x] && i < all.length * 8) { mod[y][x] = bit(all[i >>> 3], 7 - (i & 7)); i++; }
		}
	}
	const flip = (m) => {
		for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
			if (fn[y][x]) continue;
			const inv = [(x + y) % 2 === 0, y % 2 === 0, x % 3 === 0, (x + y) % 3 === 0, (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, ((x * y) % 2) + ((x * y) % 3) === 0, (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (((x + y) % 2) + ((x * y) % 3)) % 2 === 0][m];
			if (inv) mod[y][x] = !mod[y][x];
		}
	};
	let mask = forceMask;
	if (mask < 0) {
		let best = Infinity;
		for (let m = 0; m < 8; m++) { flip(m); format(m); const p = penalty(mod, size); if (p < best) { best = p; mask = m; } flip(m); }
	}
	flip(mask); format(mask);
	return { size, modules: mod, version: ver, mask };
}

// the standard penalty (ISO/IEC 18004 §7.8.3): runs, 2x2 blocks, finder-like patterns, dark balance
function penalty(mod, size) {
	let r = 0;
	const addHist = (len, h) => { if (h[0] === 0) len += size; h.pop(); h.unshift(len); };
	const count = (h) => { const n = h[1], core = n > 0 && h[2] === n && h[3] === n * 3 && h[4] === n && h[5] === n; return (core && h[0] >= n * 4 && h[6] >= n ? 1 : 0) + (core && h[6] >= n * 4 && h[0] >= n ? 1 : 0); };
	const term = (color, len, h) => { if (color) { addHist(len, h); len = 0; } len += size; addHist(len, h); return count(h); };
	for (const vertical of [false, true]) {
		for (let a = 0; a < size; a++) {
			let color = false, run = 0; const h = [0, 0, 0, 0, 0, 0, 0];
			for (let b = 0; b < size; b++) {
				const c = vertical ? mod[b][a] : mod[a][b];
				if (c === color) { run++; if (run === 5) r += 3; else if (run > 5) r++; }
				else { addHist(run, h); if (!color) r += count(h) * 40; color = c; run = 1; }
			}
			r += term(color, run, h) * 40;
		}
	}
	for (let y = 0; y < size - 1; y++) for (let x = 0; x < size - 1; x++) { const c = mod[y][x]; if (c === mod[y][x + 1] && c === mod[y + 1][x] && c === mod[y + 1][x + 1]) r += 3; }
	let dark = 0; for (const row of mod) for (const c of row) if (c) dark++;
	const total = size * size;
	r += (Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1) * 10;
	return r;
}

// an SVG (black on white, 4-module quiet zone) for an <img src="data:image/svg+xml,...">
export function qrSvg(text) {
	const { size, modules } = qrMatrix(text), q = 4, n = size + q * 2;
	let d = '';
	for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (modules[y][x]) d += `M${x + q} ${y + q}h1v1h-1z`;
	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges"><rect width="${n}" height="${n}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}
