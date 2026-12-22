// The office's AI providers. Each AI runs on its maker's own official engine, and you sign in with your own account:
//   Claude  → Claude Code (Claude Agent SDK)
//   ChatGPT → OpenAI Codex (Codex App Server)
//   Gemini  → Google Antigravity CLI (agy, Agent Client Protocol)
// Every provider exposes the same small interface:
//
//   id, label
//   caps                         { fast, rewindFiles, suggestions } — hides panel buttons the provider doesn't support
//   query({ prompt, options })   takes a message stream, yields events in the Claude Agent SDK format;
//                                the returned object has: interrupt(), stopTask(id), applyFlagSettings(), close()
//   sessionMessages(id, { dir }) the session's messages (with uuids) — for going back in the chat
//   rewindFiles({ sessionId, cwd, uuid, dryRun })
//
// The provider is known from the model name: "claude-opus-5-5", "opus" → Claude; "chatgpt/gpt-6.3-astra" → ChatGPT;
// "gemini/gemini-4-neon" → Gemini.
import { claude } from './claude.mjs';
import { codex, PREFIX as CHATGPT } from './codex.mjs';
import { gemini, PREFIX as GEMINI } from './gemini.mjs';

export const PROVIDERS = { claude, codex, gemini };
export const providerOf = (model) => {
  const m = String(model ?? '');
  return m.startsWith(CHATGPT) ? codex : m.startsWith(GEMINI) ? gemini : claude;
};

// AIs other than Claude (AI accounts, model list, "＋ Add ..."): account id, engine, download size
export const OTHER_AIS = [
  { id: 'chatgpt', name: 'ChatGPT', provider: codex, engine: "OpenAI's official Codex app", size: 'about 370 MB', signIn: 'Sign in to ChatGPT', connect: '＋ Add ChatGPT…' },
  { id: 'gemini', name: 'Gemini', provider: gemini, engine: "Google's official Antigravity CLI", size: 'about 110 MB', signIn: 'Sign in to Gemini', connect: '＋ Add Gemini…' },
];

// When the office starts: ChatGPT's and Gemini's engines are updated in the background (only if you are signed in), so their
// models are current too. Claude's engine is chosen at start as well (claude-engine.mjs). The office does not wait for this.
export async function updateEngines(onUpdated) {
  await Promise.all(OTHER_AIS.map(async (a) => {
    try {
      const r = await a.provider.update();
      if (!r) return;
      console.log(`✓ ${a.name} engine updated: ${r.from} → ${r.to}`);
      onUpdated();
    } catch (e) { console.log(`  ⚠ ${a.name} engine not updated: ${e.message}`); }
  }));
}
export const otherAi = (id) => OTHER_AIS.find((a) => a.id === id) ?? null;

// Plan usage of the chat's AI (the chat panel's usage button): { ai, plan, windows: [{ label, used %, resetsAt }], note }.
// Each engine reads its own account's limits (no message is sent, no tokens spent). Kept for a minute;
// fresh (a click on the button) reads again if the answer is older than 10 seconds.
const usageCache = new Map(); // provider id → { t, value, pending }
export async function usageOf(model, fresh = false) {
  const p = providerOf(model);
  const c = usageCache.get(p.id);
  const age = c ? Date.now() - c.t : Infinity;
  if (c?.value && age < (fresh ? 10_000 : 60_000)) return c.value;
  if (c?.pending) return c.pending;
  const pending = (async () => {
    let value;
    try { value = await p.usage(); } catch (e) { value = { windows: [], note: `Could not read usage: ${String(e?.message ?? e).slice(0, 200)}` }; }
    value = { ai: p.label, at: new Date().toISOString(), ...value };
    usageCache.set(p.id, { t: Date.now(), value });
    return value;
  })();
  usageCache.set(p.id, { ...c, pending });
  return pending;
}
