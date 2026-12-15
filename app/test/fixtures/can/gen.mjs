// Generated CAN databases for the viewer's tests (test/dbc-parse.test.mjs, test/e2e-dbc-view.mjs): made in memory, nothing large is
// kept in git. `node app/test/fixtures/can/gen.mjs <dir>` writes them as files (for a look in a real browser).
import fs from 'node:fs';
import path from 'node:path';

const HEAD = 'VERSION "gen 1.0"\n\nNS_ :\n\tCM_\n\tBA_DEF_\n\tBA_\n\tVAL_\n\nBS_:\n\n';

// a big file: n messages of 10 signals each (about 14 lines a message), a value table, comments, cycle times
export function bigDbc(n = 3000) {
	const out = [HEAD, 'BU_: ECU1 ECU2 ECU3 Gateway\n\n'], tail = [];
	for (let i = 0; i < n; i++) {
		const id = 0x100 + i, ext = i % 3 === 2 || i >= 1500, raw = ext ? (0x80000000 | (0x18F00000 + i)) >>> 0 : id & 0x7FF;
		out.push(`BO_ ${raw} Msg_${i}: 8 ECU${1 + (i % 3)}\n`);
		for (let s = 0; s < 7; s++) out.push(` SG_ Sig_${i}_${s} : ${s * 8}|8@1+ (0.5,-10) [-10|117.5] "unit${s}" ECU2,Gateway\n`);
		out.push(` SG_ Flag_${i} : 63|1@0+ (1,0) [0|1] "" Gateway\n`);
		out.push('\n');
		tail.push(`CM_ BO_ ${raw} "Message ${i}: a comment with détails";\n`, `BA_ "GenMsgCycleTime" BO_ ${raw} ${10 * (1 + (i % 10))};\n`, `VAL_ ${raw} Sig_${i}_0 0 "Off" 1 "On" 2 "Error" ;\n`);
	}
	return out.join('') + 'BA_DEF_ BO_ "GenMsgCycleTime" INT 0 65535;\nBA_DEF_DEF_ "GenMsgCycleTime" 0;\n' + tail.join('');
}

// J1939: ProtocolType J1939, 29-bit IDs; one PDU1 (destination-specific) and one PDU2 (broadcast) message
export const j1939Dbc = () => `${HEAD}BU_: Engine Dash\n\n` +
	`BO_ ${(0x80000000 | 0x0CF00400) >>> 0} EEC1: 8 Engine\n SG_ EngineSpeed : 24|16@1+ (0.125,0) [0|8031.875] "rpm" Dash\n SG_ ActualTorque : 16|8@1+ (1,-125) [-125|125] "%" Dash\n\n` +
	`BO_ ${(0x80000000 | 0x0C000003) >>> 0} TSC1: 8 Dash\n SG_ RequestedSpeed : 8|16@1+ (0.125,0) [0|8031.875] "rpm" Engine\n\n` +
	'BA_DEF_  "ProtocolType" STRING ;\nBA_DEF_ BO_ "VFrameFormat" ENUM "StandardCAN","ExtendedCAN","reserved","J1939PG";\nBA_DEF_DEF_ "ProtocolType" "";\nBA_DEF_DEF_ "VFrameFormat" "J1939PG";\n' +
	'BA_ "ProtocolType" "J1939";\nBA_ "Baudrate" 250000;\n';

// CAN FD: a 64-byte frame, a 32-bit float, a 64-bit double, a big-endian 12-bit signal
export const fdDbc = () => `${HEAD}BU_: A B\n\n` +
	'BO_ 1024 FdFrame: 64 A\n SG_ Temp : 0|32@1- (1,0) [0|0] "degC" B\n SG_ Energy : 64|64@1- (1,0) [0|0] "kWh" B\n SG_ Count : 135|12@0+ (1,0) [0|4095] "" B\n SG_ Last : 504|8@1+ (1,0) [0|255] "" B\n\n' +
	'BA_DEF_ BO_ "VFrameFormat" ENUM "StandardCAN","ExtendedCAN","StandardCAN_FD","ExtendedCAN_FD";\nBA_DEF_  "BusType" STRING ;\nBA_DEF_ "BaudrateCANFD" INT 0 16000000;\n' +
	'BA_ "BusType" "CAN FD";\nBA_ "BaudrateCANFD" 2000000;\nBA_ "VFrameFormat" BO_ 1024 2;\nSIG_VALTYPE_ 1024 Temp : 1;\nSIG_VALTYPE_ 1024 Energy : 2;\n';

// problems the checks must find: overlap, past the frame, duplicate ID and names, no sender, an unknown receiver
export const problemsDbc = () => `${HEAD}BU_: A B\n\n` +
	'BO_ 100 One: 8 A\n SG_ X : 0|12@1+ (1,0) [0|0] "" B\n SG_ Y : 8|8@1+ (1,0) [0|0] "" B\n SG_ Y : 56|16@1+ (1,0) [0|0] "" Nobody\n\n' +
	'BO_ 100 Two: 2 Vector__XXX\n SG_ Z : 7|12@0+ (1,0) [0|0] "" B\n\n' +
	'BO_ 101 One: 8 C\n SG_ Mux M : 0|8@1+ (1,0) [0|0] "" B\n SG_ P m0 : 8|8@1+ (1,0) [0|0] "" B\n SG_ Q m1 : 8|8@1+ (1,0) [0|0] "" B\n SG_ R : 12|4@1+ (1,0) [0|0] "" B\n';

// a Windows-1252 file (° and µ as single bytes): not valid UTF-8, so the reader must fall back
export const cp1252Dbc = () => Buffer.from(`${HEAD}BU_: A\n\nBO_ 1 T: 8 A\n SG_ Temp : 0|8@1+ (1,0) [0|0] "\xB0C" A\n\nCM_ SG_ 1 Temp "Temperatur in \xB0C, Aufl\xF6sung 1 \xB5s";\n`, 'latin1');

// malformed: a broken SG_ line, text that is not a statement, an unclosed comment string; what can be read still is
export const brokenDbc = () => `${HEAD}BU_: A\n\nBO_ 1 Good: 8 A\n SG_ Fine : 0|8@1+ (1,0) [0|255] "" A\n SG_ Bad : zero|8@1+ (1,0) [0|255] "" A\n SG_ AlsoFine : 8|8@1+ (2,0) [0|510] "V" A\n\nthis is not dbc\n\nBO_ 2 Next: 8 A\n SG_ S : 0|8@1+ (1,0) [0|0] "" A\n\nCM_ BO_ 2 "never closed;\n`;

if (import.meta.url === `file://${process.argv[1]}`) {
	const dir = process.argv[2] || '/tmp/can-gen'; fs.mkdirSync(dir, { recursive: true });
	const files = { 'gen-big.dbc': bigDbc(), 'gen-j1939.dbc': j1939Dbc(), 'gen-fd.dbc': fdDbc(), 'gen-problems.dbc': problemsDbc(), 'gen-cp1252.dbc': cp1252Dbc(), 'gen-broken.dbc': brokenDbc() };
	for (const [f, t] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), t);
	console.log(`wrote ${Object.keys(files).length} files to ${dir}`);
}
