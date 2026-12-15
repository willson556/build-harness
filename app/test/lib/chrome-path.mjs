// Which Chrome the e2e tests drive (the Playwright cache, ~/.cache/ms-playwright, was gone on this box on 2026-12-07): CHROME_EXE (the
// headless viewer) and CHROME_FULL (a headed browser run on a desktop), else Playwright's 1217 builds, else ~/.local/opt/google-chrome.
import { existsSync } from 'node:fs';
import os from 'node:os';

const PW = `${os.homedir()}/.cache/ms-playwright`;
const GC = `${os.homedir()}/.local/opt/google-chrome/opt/google/chrome/chrome`;
const pick = (...p) => p.find((x) => x && existsSync(x)) || p.filter(Boolean).at(-1);
export const SHELL_EXE = pick(process.env.CHROME_EXE, `${PW}/chromium_headless_shell-1217/chrome-headless-shell-linux64/chrome-headless-shell`, GC);
export const FULL_EXE = pick(process.env.CHROME_FULL, `${PW}/chromium-1217/chrome-linux64/chrome`, GC);
