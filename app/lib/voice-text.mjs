// Small text helpers shared by the voice modules (moved out of lib/voice.mjs, 2026-12-08).
/* ---------- text for the ear ---------- */
import { forSpeech, detailsForSpeech, asSentence } from './speech-text.mjs';
import { splitReply } from '../public/js/speech-split.js';
// What is left of a piece of Claude's markdown once it has to be spoken.
// Since 2026-12-13 the same rules as Claude's spoken replies (lib/speech-text.mjs forSpeech: numbers, units, paths, IDs, his lexicon).
export function speakable(s) { return forSpeech(String(s)); }
// a chat title (or any text) short enough to say
export const clip = (s, n = 60) => { const t = speakable(s || 'Untitled'); return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t; };
export const andList = (a) => a.length < 2 ? a.join('') : a.length === 2 ? `${a[0]} and ${a[1]}` : `${a.slice(0, -1).join(', ')} and ${a.at(-1)}`;
// the part of a reply meant to be heard, as words (public/js/speech-split.js, lib/speech-text.mjs)
export function spokenWords(s) { const r = splitReply(s); return [...r.spoken, ...r.rescue].map((x) => asSentence(forSpeech(x))).filter((x) => /[\p{L}\p{N}]/u.test(x)).join(' '); }
// the shown-only part of a reply, read out on request ("read me the details"); '' when there is none
export function detailsWords(s) { const r = splitReply(s); return detailsForSpeech(r.segs.filter((x) => x.kind === 'aside').map((x) => x.text).join('\n')); }
// the spoken part as written, not as said (the voice push on a lock screen): markdown stripped, numbers and names left as they are
export function spokenPlain(s) { return splitReply(s).spoken.map((x) => x.replace(/```[\s\S]*?(```|$)/g, ' ').replace(/`([^`\n]*)`/g, '$1').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^\s*(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, '').replace(/^ {0,3}\|.*$/gm, '').replace(/\*\*|__|~~/g, '')).join(' ').replace(/\s+/g, ' ').trim(); }
