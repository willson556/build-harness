// The model name the chat header and the phone chip show (pure: no DOM, so the unit test loads it as it is).
// Never the bare word "Default" (Ben 2026-12-02 design review: "default should still indicate what is actually being used"): a chat
// with a reported model shows that model, one on the default setting with nothing reported shows what the default row resolves to.
export const bareModel = (x) => String(x || '').replace(/\[1m\]$/, '').replace(/^claude-/, '').replace(/-\d{8}$/, '');
const pretty = (m) => bareModel(m).split('-').map((p) => (/^\d+$/.test(p) ? p : p.charAt(0).toUpperCase() + p.slice(1))).join(' ').replace(/(\d) (\d)/, '$1.$2');
// the model an id or alias stands for: the picker row's resolvedModel when it has one
export function shortModel(models, m) {
	if (!m || m === 'default') return 'default model';
	const row = models.find((r) => bareModel(r.value) === bareModel(m));
	if (row?.local) return row.name || m; // a local model row (lib/local-llm.mjs): its own name, e.g. "Local · Qwen3.6 35B"
	return pretty(row?.resolvedModel || m);
}
// the header's label: the name, then ` · effort` when one is set (nothing else); `isDefault` says it is the default setting's model, for a tooltip
export function headLabel(models, m, effort) {
	let name = shortModel(models, m), isDefault = false;
	if (name === 'default model') {
		isDefault = true;
		const row = models.find((r) => r.value === 'default'), d = row?.description || '';
		const hit = row?.resolvedModel ? pretty(row.resolvedModel) : (d.match(/^([A-Z][A-Za-z]+ \d+(?:\.\d+)?)(?= |$)/) || d.match(/currently ([A-Z][A-Za-z]+ \d+(?:\.\d+)?)/) || [])[1];
		name = hit || 'Default';
	}
	if (models.find((r) => r.local && r.value === m)) effort = null; // a local chat runs without an effort level
	return { name, isDefault, text: name + (effort ? ` · ${effort}` : '') };
}
