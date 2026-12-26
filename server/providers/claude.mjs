// Claude (Claude Agent SDK): the office's default engine. Moved here from tasks.mjs without changing behavior.
import { query, getSessionMessages, createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { claudeEngine, engineOptions, rejectEngine } from './claude-engine.mjs';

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

// While you are signed out, Claude Code calls its models just "Opus", "Sonnet"...: the version comes from the id then (claude-opus-5-6 → Opus 5.6)
function modelName(id, shown) {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?!\d)/.exec(id);
  return /\d/.test(shown ?? '') || !m ? shown ?? id : `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ''}`;
}

// Models Claude Code itself offers for this account (its /model list): no message is sent, no tokens spent
async function readModels() {
  let release, timer;
  const idle = (async function* () { await new Promise((r) => { release = r; }); })();
  const q = query({ prompt: idle, options: { ...engineOptions(), settingSources: [], strictMcpConfig: true, mcpServers: {}, persistSession: false, settings: { disableClaudeAiConnectors: true } } });
  try {
    const list = await Promise.race([
      q.supportedModels(),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Claude did not respond')), 15_000); }),
    ]);
    const models = new Map(); // full model id → name (fast: the model has fast mode); "default" only repeats one of the others
    for (const m of list) {
      const id = m.resolvedModel ?? m.value;
      if (m.value !== 'default' && id.startsWith('claude-') && !models.has(id)) models.set(id, { id, name: modelName(id, m.displayName), ...(m.supportsFastMode ? { fast: true } : {}) });
    }
    if (!models.size) throw new Error('Claude returned no models');
    return [...models.values()];
  } finally {
    clearTimeout(timer);
    q.close();
    release?.();
  }
}
let modelCache = { list: [], engine: null }, modelsPending = null;

export const claude = {
  id: 'claude',
  label: 'Claude',
  // hooks: Claude sends its events itself through the project's hooks (scripts/connect.mjs)
  caps: { fast: true, rewindFiles: true, suggestions: true },
  query: ({ prompt, options }) => query({ prompt, options: { ...engineOptions(), ...withOfficeTools(options) } }),
  // read once per office start, and again after a sign-in or sign-out (accounts.mjs): the list depends on the account
  forgetModels() { modelCache = { list: [], engine: null }; },
  models() {
    const engine = claudeEngine();
    const key = `${engine.path}:${engine.version}`;
    if (modelCache.engine === key) return Promise.resolve(modelCache.list);
    modelsPending ??= (async () => {
      try {
        const list = await readModels().catch((e) => {
          if (!engine.path) throw e;
          rejectEngine(engine.path); // the newer copy does not work with this SDK: back to the SDK's own
          return readModels();
        });
        const now = claudeEngine();
        modelCache = { list, engine: `${now.path}:${now.version}` };
      } finally { modelsPending = null; }
      return modelCache.list;
    })();
    return modelsPending.catch(() => modelCache.list);
  },
  sessionMessages: (sessionId, opts) => getSessionMessages(sessionId, opts),
  async rewindFiles({ sessionId, cwd, uuid, dryRun }) {
    let release, timer;
    const idle = (async function* () { await new Promise((r) => { release = r; }); })();
    // file checkpoints live in the Claude session: to reach them we open the session briefly without giving it a task
    const q = query({ prompt: idle, options: { ...engineOptions(), cwd, resume: sessionId, enableFileCheckpointing: true, settingSources: [] } });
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
  // plan limits (like /usage in Claude Code): Claude reads them from claude.ai itself, no message is sent, no tokens spent
  async usage() {
    let release, timer;
    const idle = (async function* () { await new Promise((r) => { release = r; }); })();
    const q = query({ prompt: idle, options: { ...engineOptions(), settingSources: [], strictMcpConfig: true, mcpServers: {}, persistSession: false, settings: { disableClaudeAiConnectors: true } } });
    try {
      const read = q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET;
      if (typeof read !== 'function') return { windows: [], note: 'This Claude version can\'t report usage' };
      const r = await Promise.race([
        read.call(q, { skipBehaviors: true }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Claude did not respond')), 30_000); }),
      ]);
      if (!r.rate_limits_available || !r.rate_limits) return { plan: r.subscription_type, windows: [], note: 'No plan limits (API key or not signed in)' };
      const l = r.rate_limits;
      const win = (label, w) => (w && typeof w.utilization === 'number' ? [{ label, used: w.utilization, resetsAt: w.resets_at }] : []);
      return {
        plan: r.subscription_type,
        windows: [
          ...win('5 hours', l.five_hour), ...win('Week', l.seven_day),
          ...win('Week · Opus', l.seven_day_opus), ...win('Week · Sonnet', l.seven_day_sonnet),
          ...(l.model_scoped ?? []).flatMap((m) => win(`Week · ${m.display_name}`, m)),
        ],
      };
    } finally {
      clearTimeout(timer);
      q.close();
      release?.();
    }
  },
};
