// App Settings is grouped into folded <details> (Ben 2026-12-02 design review P2-1): only Chats and Look start open. A test that drives a
// control in another group opens them all first (the open state is then also saved, so the sheet's own repaints keep it).
export const openAllSettings = (page) => page.evaluate(() => { document.querySelectorAll('#app-settings .sgroup').forEach((g) => { g.open = true; }); return new Promise((r) => setTimeout(r, 150)); });
