// A stdio MCP server for test/script-mcp-api.mjs: `shout` upper-cases its text, `fail` always errors.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
const s = new McpServer({ name: 'echo', version: '1' });
s.tool('shout', 'Upper-cases text', { text: z.string() }, async ({ text }) => ({ content: [{ type: 'text', text: text.toUpperCase() }] }));
s.tool('fail', 'Always errors', {}, async () => ({ isError: true, content: [{ type: 'text', text: 'nope' }] }));
await s.connect(new StdioServerTransport());
