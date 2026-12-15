// lib/secret-scan.mjs off build's event loop, for a big text (lib/share-items.mjs scanOff): { text, redact } in, { text?, findings } out.
import { parentPort, workerData } from 'node:worker_threads';
import { scanText, redactText } from './secret-scan.mjs';
const t = workerData.redact ? redactText(workerData.text) : workerData.text;
parentPort.postMessage({ text: workerData.redact ? t : undefined, findings: scanText(t) });
