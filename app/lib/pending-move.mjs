// a planned move (meta pendingMove, lib/chat.mjs moveSoon) as the page draws it: sidebar row line, settings sheet. Never who or when.
import { projectName } from './transcripts.mjs';
export const pendingOf = (pm) => (pm?.cwd ? { project: projectName(pm.cwd), cwd: pm.cwd, account: pm.account } : null);
