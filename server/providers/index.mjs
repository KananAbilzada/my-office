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
export const otherAi = (id) => OTHER_AIS.find((a) => a.id === id) ?? null;
