// Address lists (moved out of server.mjs unchanged, 2026-12-15, so the remote listener's REMOTE_ALLOW uses the same check as ALLOW_IPS
// and DIRECT_ALLOW). An entry is an exact address or an IPv4 CIDR range (192.168.1.0/24); IPv4-mapped IPv6 (::ffff:1.2.3.4) counts as IPv4.
export const ip4 = (s) => { const m = /^(?:::ffff:)?(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(s); return m ? ((+m[1] << 24) | (+m[2] << 16) | (+m[3] << 8) | +m[4]) >>> 0 : null; };
export function allowed(addr, list) {
	const a = ip4(addr);
	return list.some((e) => {
		if (!e.includes('/')) return e === addr || (a !== null && ip4(e) === a);
		const [net, bits] = e.split('/'); const n = ip4(net); if (a === null || n === null) return false;
		const mask = Number(bits) === 0 ? 0 : (~0 << (32 - Number(bits))) >>> 0;
		return ((a & mask) >>> 0) === ((n & mask) >>> 0);
	});
}
export const isLoopback = (a) => a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
