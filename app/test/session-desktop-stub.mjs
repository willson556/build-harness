// Session code (open, status, history, suggestions, branches, scroll memory, prefetch, dig) on the desktop viewport.
// Shares its body and golden file (session-stub.golden.json) with its sibling; node test/session-desktop-stub.mjs [--record] (2026-12-10: with the Quote message style the first screen no longer fills and the open loads one older stretch; the default Bubble keeps the recorded run.)
globalThis.STUB_KINDS = ['desktop'];
await import('./lib/session-stub-body.mjs');
