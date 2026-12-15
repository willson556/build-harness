// Find, self-update, Face ID lock, restart pill and pop-outs on the phone viewport.
// Shares its body and golden file (shell-stub.golden.json) with its sibling; node test/shell-phone-stub.mjs [--record]
globalThis.STUB_KINDS = ['phone'];
await import('./lib/shell-stub-body.mjs');
