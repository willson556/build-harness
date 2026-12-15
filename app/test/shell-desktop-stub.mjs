// Find, self-update, Face ID lock, restart pill and pop-outs on the desktop viewport.
// Shares its body and golden file (shell-stub.golden.json) with its sibling; node test/shell-desktop-stub.mjs [--record]
globalThis.STUB_KINDS = ['desktop'];
await import('./lib/shell-stub-body.mjs');
