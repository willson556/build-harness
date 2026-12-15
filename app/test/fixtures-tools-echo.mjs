// a minimal stdio MCP server for the Tools & connectors e2e test: answers initialize and tools/list with one tool
import { createInterface } from 'node:readline';
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
createInterface({ input: process.stdin }).on('line', (l) => {
	let m; try { m = JSON.parse(l); } catch { return; }
	if (m.method === 'initialize') out({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'echo-ok', version: '1.0.0' } } });
	else if (m.method === 'tools/list') out({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'echo', description: 'echo', inputSchema: { type: 'object', properties: {} } }] } });
	else if (m.id != null) out({ jsonrpc: '2.0', id: m.id, result: {} });
});
