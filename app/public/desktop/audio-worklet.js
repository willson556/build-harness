// Plays a desktop's sound (desk.js sends Float32 chunks at the stream's rate, one array per channel) with a small jitter buffer:
// it starts once ~120 ms are queued, and when the queue grows past ~600 ms (the phone fell behind) it skips ahead to ~150 ms, so
// the sound never drifts far from the picture. Linear resampling from the stream's rate to the context's.
class DeskSound extends AudioWorkletProcessor {
	constructor() {
		super();
		this.q = []; this.qLen = 0; this.pos = 0; this.rate = 24000; this.ch = 1; this.started = false; this.frac = 0;
		this.port.onmessage = (e) => {
			const { rate, chans, reset } = e.data;
			if (reset) { this.q = []; this.qLen = 0; this.pos = 0; this.started = false; } // a new stream (another desktop): drop the old one's queue
			if (rate && rate !== this.rate) { this.rate = rate; this.q = []; this.qLen = 0; this.pos = 0; this.started = false; }
			if (!chans || !chans[0]?.length) return;
			this.ch = chans.length; this.q.push(chans); this.qLen += chans[0].length;
			const max = this.rate * 0.6, keep = this.rate * 0.15;
			if (this.qLen - this.pos > max) { // behind: drop whole chunks until ~150 ms remain
				while (this.q.length > 1 && this.qLen - this.pos - this.q[0][0].length > keep) { this.qLen -= this.q[0][0].length; this.q.shift(); this.pos = 0; }
			}
		};
	}
	// channel c at the current position, interpolated toward the next sample (which may start the next chunk)
	read(c) {
		const chunk = this.q[0]; if (!chunk) return 0;
		const ch = chunk[Math.min(c, chunk.length - 1)], a = ch[this.pos] ?? 0;
		let b = ch[this.pos + 1];
		if (b === undefined) { const nx = this.q[1]; b = nx ? nx[Math.min(c, nx.length - 1)][0] : a; }
		return a + (b - a) * this.frac;
	}
	advance() { if (!this.q.length) return; if (++this.pos >= this.q[0][0].length) { this.qLen -= this.q[0][0].length; this.q.shift(); this.pos = 0; } }
	process(_in, outputs) {
		const out = outputs[0], n = out[0].length, step = this.rate / sampleRate;
		const queued = this.qLen - this.pos;
		if (!this.started) { if (queued < this.rate * 0.12) { for (const o of out) o.fill(0); return true; } this.started = true; }
		for (let i = 0; i < n; i++) {
			if (!this.q.length) { this.started = false; for (const o of out) o.fill(0, i); break; } // ran dry: wait for a cushion again
			for (let c = 0; c < out.length; c++) out[c][i] = this.read(c);
			this.frac += step;
			while (this.frac >= 1) { this.frac -= 1; this.advance(); }
		}
		return true;
	}
}
registerProcessor('desk-sound', DeskSound);
