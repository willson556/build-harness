import { test } from 'node:test';
import assert from 'node:assert/strict';
const { headLabel, shortModel } = await import('../public/js/model-label.js');
const rows = (def) => [{ value: 'default', resolvedModel: def.resolved || null, description: def.desc || '' }, { value: 'opus', resolvedModel: 'claude-opus-5-5' }, { value: 'haiku', resolvedModel: 'claude-haiku-4-5-20251001' }];
test('reported model shows its short name, effort compact', () => {
	assert.equal(headLabel(rows({}), 'claude-opus-5-5', 'high').text, 'Opus 5.5 · high');
	assert.equal(headLabel(rows({}), 'opus[1m]').text, 'Opus 5.5');
	assert.equal(shortModel(rows({}), 'claude-haiku-4-5-20251001'), 'Haiku 4.5');
});
test('default setting resolves to the model it stands for, never "Default ·"', () => {
	assert.deepEqual(headLabel(rows({ resolved: 'claude-opus-5-5' }), null, 'low'), { name: 'Opus 5.5', isDefault: true, text: 'Opus 5.5 · low' });
	assert.equal(headLabel(rows({ desc: 'Opus 5.5 with 1M context · Best for complex tasks' }), '').name, 'Opus 5.5');
	assert.equal(headLabel(rows({ desc: 'Use the default model (currently Sonnet 5.5)' }), undefined).name, 'Sonnet 5.5');
});
test('nothing known falls back to plain Default', () => {
	assert.equal(headLabel([], null).text, 'Default');
	assert.equal(headLabel(rows({}), 'default').text, 'Default');
});
test('a status carrying the string "default" resolves like none', () => {
	assert.equal(headLabel(rows({ resolved: 'claude-opus-5-5' }), 'default').text, 'Opus 5.5');
});
test('a local model row shows its own name and no effort', () => {
	const r = [...rows({}), { value: 'qwen3.6-35b-a3b', resolvedModel: 'qwen3.6-35b-a3b', name: 'Local · Qwen3.6 35B', local: true }];
	assert.equal(shortModel(r, 'qwen3.6-35b-a3b'), 'Local · Qwen3.6 35B');
	assert.equal(headLabel(r, 'qwen3.6-35b-a3b', 'high').text, 'Local · Qwen3.6 35B');
});
