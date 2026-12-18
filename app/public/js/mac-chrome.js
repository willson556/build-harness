// The Mac app's window chrome (apps/macos, docs/features/macos-app.md "Window chrome"): no native title bar, the page's own top bars
// are the title bar (like Slack). The app adds html.mac-app before the page runs (its document-start script) and html.mac-fullscreen
// in full screen; the CSS (app.css "Mac app window chrome") leaves room for the traffic lights. This module does the two jobs CSS
// cannot: tells the app the page's background colour (the window paints it, so nothing white shows behind the page) and turns a press
// on an empty part of a top bar into a window drag (WKWebView has no -webkit-app-region). Does nothing outside the Mac app.
const BAR = 38; // px: the strip the traffic lights sit in (ChromeWindow.barHeight in apps/macos/Sources/Chrome.swift)
const TOP = '#top, .bd-top'; // the page's top bars
const BUSY = 'button, a, input, select, textarea, label, summary, [role="button"], [contenteditable="true"], [tabindex]:not([tabindex="-1"])';

export function initMacChrome() {
	if (window.buildNative?.platform !== 'mac') return;
	const post = (o) => { try { window.webkit.messageHandlers.build.postMessage(o); } catch {} };
	const root = document.documentElement;
	root.classList.add('mac-app');
	// lead: how wide the empty strip at the top left is (the sidebar's strip above its search box, else the room left for the lights):
	// the app drags the window from there by itself, at once, so moving the window never waits on this page (a quick press-drag-release
	// would beat the drag message below)
	const lead = () => {
		if (root.classList.contains('mac-fullscreen')) return 0;
		const d = document.getElementById('drawer'), r = d?.getBoundingClientRect();
		return r && r.width > 0 && r.left > -1 && r.left < 1 && !document.getElementById('app')?.classList.contains('side-hidden') ? Math.round(r.width) : 84;
	};
	let last = '', raf = 0;
	const report = () => {
		raf = 0;
		const c = getComputedStyle(root).backgroundColor, l = lead(), key = `${c}|${l}`;
		if (c && key !== last) { last = key; post({ t: 'chrome', bg: c, lead: l }); }
	};
	const soon = () => { if (!raf) raf = requestAnimationFrame(report); };
	report();
	new MutationObserver(soon).observe(root, { attributes: true, attributeFilter: ['data-theme', 'class', 'style'] });
	const app = document.getElementById('app'); if (app) new MutationObserver(soon).observe(app, { attributes: true, attributeFilter: ['class'] });
	addEventListener('resize', soon);
	document.addEventListener('mousedown', (e) => {
		if (e.button !== 0 || e.defaultPrevented || e.clientY >= (root.classList.contains('popout') ? 64 : 80)) return;
		const t = e.target instanceof Element ? e.target : null;
		if (!t || t.closest(BUSY)) return;
		const inBar = t.closest(TOP) || (t.closest('#drawer') && e.clientY < BAR && !root.classList.contains('mac-fullscreen'));
		if (!inBar) return;
		post({ t: 'drag' });
	}, true);
}
