// Ofisin öz alətləri (assign_task, ask_teammate) Claude-dan başqa AI-lar üçün: kiçik MCP serveri (HTTP).
//
// Hər söhbət öz gizli ünvanını alır (/mcp/ai/<açar>): kim çağırdığını ünvandan bilirik, başqa heç kim çağıra bilmir.
// Claude-da eyni alətlər SDK-nın daxili MCP serveri ilə verilir (providers/claude.mjs).
import crypto from 'node:crypto';
import { z } from 'zod';

const chats = new Map(); // açar → officeTools

export function registerTools(officeTools) {
  const key = crypto.randomBytes(24).toString('hex');
  chats.set(key, officeTools ?? []);
  return key;
}
export const unregisterTools = (key) => chats.delete(key);

/** MCP sorğusu (JSON-RPC). Açar tanınmırsa null; bildiriş (id yoxdur) üçün undefined */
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
