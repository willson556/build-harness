// inAccount() (lib/chat.mjs) switches process.env.CLAUDE_CONFIG_DIR to the session's account for the length of an SDK call, which
// can be seconds. Anything else that reads or copies process.env meanwhile would see the wrong account (a work login in the voice
// fallback's credential read, a child that inherits it). This keeps the value the server booted with; read the account folder
// from here, and build a child's environment with baseEnv(). (architecture review, 2026-11-25)
import os from 'node:os';
import path from 'node:path';
export const BOOT_CONFIG_DIR = process.env.CLAUDE_CONFIG_DIR; // undefined = Claude Code's default, ~/.claude
export const defaultConfigDir = () => BOOT_CONFIG_DIR || path.join(os.homedir(), '.claude');
export function baseEnv() {
	const env = { ...process.env };
	if (BOOT_CONFIG_DIR === undefined) delete env.CLAUDE_CONFIG_DIR; else env.CLAUDE_CONFIG_DIR = BOOT_CONFIG_DIR;
	delete env.BUILD_LIVE; // the unit's flag is for the server alone: nothing a chat starts may count as the live service (lib/config.mjs)
	return env;
}
