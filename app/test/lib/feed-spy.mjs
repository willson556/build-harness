// Preload for feed-wire.test.mjs (node --import): marks each call of the three feed-ping listeners on stdout, so the test can see
// that server.mjs still registers board.syncSoon, bgReplies.soon and follows.soon with chat.feed.onPing.
import { Board } from '../../lib/board.mjs';
import { BgReplies } from '../../lib/bgreply.mjs';
import { Follows } from '../../lib/follows.mjs';
for (const [C, name, tag] of [[Board, 'syncSoon', 'board'], [BgReplies, 'soon', 'bgreplies'], [Follows, 'soon', 'follows']]) {
	const orig = C.prototype[name];
	C.prototype[name] = function (...a) { console.log(`[feed-spy] ${tag}`); return orig.apply(this, a); };
}
