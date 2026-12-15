// Session code (open, status, history, suggestions, branches, scroll memory, prefetch, dig) on the phone viewport.
// Shares its body and golden file (session-stub.golden.json) with its sibling; node test/session-phone-stub.mjs [--record]
globalThis.STUB_KINDS = ['phone'];
await import('./lib/session-stub-body.mjs');
