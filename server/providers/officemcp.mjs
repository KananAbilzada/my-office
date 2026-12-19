// The office's own tools (assign_task, ask_teammate) for AIs other than Claude: a small MCP server (HTTP).
//
// Each chat gets its own secret address (/mcp/ai/<key>): we know who is calling from the address, and nobody else can call it.
// In Claude the same tools come from the SDK's built-in MCP server (providers/claude.mjs).
import crypto from 'node:crypto';
import { z } from 'zod';

const chats = new Map(); // key → officeTools

export function registerTools(officeTools) {
  const key = crypto.randomBytes(24).toString('hex');
  chats.set(key, officeTools ?? []);
  return key;
}
export const unregisterTools = (key) => chats.delete(key);

/** MCP request (JSON-RPC). null if the key is unknown; undefined for a notification (no id) */
export async function officeMcp(key, m) {
  const tools = chats.get(key);
  if (!tools) return null;
  if (m?.id == null) return undefined;
  const ok = (result) => ({ jsonrpc: '2.0', id: m.id, result });
  if (m.method === 'initialize') return ok({ protocolVersion: m.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'office', version: '1.0.0' } });
  if (m.method === 'ping') return ok({});
  if (m.method === 'tools/list') {
    return ok({ tools: tools.map((t) => ({ name: t.name, description: t.description, inputSchema: z.toJSONSchema(z.object(t.schema)) })) });
  }
  if (m.method === 'tools/call') {
    const t = tools.find((x) => x.name === m.params?.name);
    if (!t) return ok({ content: [{ type: 'text', text: 'This tool is not available in this chat.' }], isError: true });
    const args = z.object(t.schema).safeParse(m.params.arguments ?? {});
    const r = args.success ? await t.run(args.data) : { text: `Wrong arguments: ${args.error.message}`, isError: true };
    return ok({ content: [{ type: 'text', text: r.text }], ...(r.isError ? { isError: true } : {}) });
  }
  return { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } };
}
