// Claude (Claude Agent SDK): ofisin standart mühərriki. Davranışı dəyişmədən tasks.mjs-dən buraya köçürülüb.
import { query, getSessionMessages, createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';

// ofisin öz alətləri (assign_task, ask_teammate) provayderdən asılı deyil: burada SDK-nın daxili MCP serverinə çevrilir
function withOfficeTools({ officeTools, instructions, onHook, ...options }) {
  if (!officeTools?.length) return options;
  const server = createSdkMcpServer({
    name: 'office',
    version: '1.0.0',
    tools: officeTools.map((t) => tool(t.name, t.description, t.schema, async (args) => {
      const { text, isError } = await t.run(args);
      return { content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) };
    })),
  });
  return { ...options, mcpServers: { office: server }, allowedTools: officeTools.map((t) => `mcp__office__${t.name}`) };
}

export const claude = {
  id: 'claude',
  label: 'Claude',
  // hooks: Claude hadisələri layihədəki hook-larla özü göndərir (scripts/connect.mjs)
  caps: { fast: true, rewindFiles: true, suggestions: true },
  query: ({ prompt, options }) => query({ prompt, options: withOfficeTools(options) }),
  sessionMessages: (sessionId, opts) => getSessionMessages(sessionId, opts),
  async rewindFiles({ sessionId, cwd, uuid, dryRun }) {
    let release, timer;
    const idle = (async function* () { await new Promise((r) => { release = r; }); })();
    // fayl checkpoint-ləri Claude sessiyasındadır: onlara çatmaq üçün sessiyanı tapşırıq vermədən qısa müddətə açırıq
    const q = query({ prompt: idle, options: { cwd, resume: sessionId, enableFileCheckpointing: true, settingSources: [] } });
    try {
      return await Promise.race([
        q.rewindFiles(uuid, { dryRun }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Claude cavab vermədi')), 30_000); }),
      ]);
    } catch (e) {
      return { canRewind: false, error: e.message };
    } finally {
      clearTimeout(timer);
      q.close();
      release?.();
    }
  },
};
