// Claude (Claude Agent SDK): the office's default engine. Moved here from tasks.mjs without changing behavior.
import { query, getSessionMessages, createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';

// the office's own tools (assign_task, ask_teammate) don't depend on the provider: here they become the SDK's built-in MCP server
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
  // hooks: Claude sends its events itself through the project's hooks (scripts/connect.mjs)
  caps: { fast: true, rewindFiles: true, suggestions: true },
  query: ({ prompt, options }) => query({ prompt, options: withOfficeTools(options) }),
  sessionMessages: (sessionId, opts) => getSessionMessages(sessionId, opts),
  async rewindFiles({ sessionId, cwd, uuid, dryRun }) {
    let release, timer;
    const idle = (async function* () { await new Promise((r) => { release = r; }); })();
    // file checkpoints live in the Claude session: to reach them we open the session briefly without giving it a task
    const q = query({ prompt: idle, options: { cwd, resume: sessionId, enableFileCheckpointing: true, settingSources: [] } });
    try {
      return await Promise.race([
        q.rewindFiles(uuid, { dryRun }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Claude did not respond')), 30_000); }),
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
