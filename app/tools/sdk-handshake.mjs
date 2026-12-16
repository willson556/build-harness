#!/usr/bin/env node
// The SDK handshake for the updater's health check (app/updater/updater.mjs healthy(); docs/features/packaging.md "Claude Code version"):
// starts claude the way chats do (through the host runner in host mode, lib/runner.mjs) and waits for the SDK's initialize answer, which
// needs no model call and no login (about 0.2 s). It proves this SDK and that claude speak the same protocol, which `claude --version` does not.
//   node tools/sdk-handshake.mjs [--timeout-s 45]   -> one JSON line {ok, ms, models, login} or {ok: false, error}; exit 0 / 1
import { query } from '@anthropic-ai/claude-agent-sdk';
import os from 'node:os';
import { runnerSpawner } from '../lib/runner.mjs';

const i = process.argv.indexOf('--timeout-s');
const timeoutMs = Math.max(5, Number(i > 0 ? process.argv[i + 1] : 45) || 45) * 1000;
const t0 = Date.now(), ac = new AbortController();
async function* never() { await new Promise(() => {}); } // no user message: nothing reaches the model
const spawn = runnerSpawner(null);
const q = query({ prompt: never(), options: { abortController: ac, settingSources: [], strictMcpConfig: true, persistSession: false, cwd: os.tmpdir(), ...(spawn ? { spawnClaudeCodeProcess: spawn } : {}) } });
const drain = (async () => { for await (const _ of q) { /* nothing comes before a prompt */ } })().catch(() => {});
let out;
try {
	const r = await Promise.race([q.initializationResult(), new Promise((_, rej) => setTimeout(() => rej(new Error(`no initialize answer in ${timeoutMs / 1000} s`)), timeoutMs))]);
	out = { ok: true, ms: Date.now() - t0, models: Array.isArray(r?.models) ? r.models.length : null, login: r?.account?.tokenSource || null, host: Boolean(spawn) };
} catch (e) { out = { ok: false, ms: Date.now() - t0, error: String(e?.message || e).slice(0, 300), host: Boolean(spawn) }; }
ac.abort(); await Promise.race([drain, new Promise((r) => setTimeout(r, 2000))]);
console.log(JSON.stringify(out));
process.exitCode = out.ok ? 0 : 1;
setTimeout(() => process.exit(), 3000).unref(); // the SDK's child may hold the loop a moment after the abort
