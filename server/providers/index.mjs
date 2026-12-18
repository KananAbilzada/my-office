// Ofisin AI provayderləri. Hər AI-ı şirkətin öz rəsmi mühərriki işlədir, siz öz hesabınızla daxil olursunuz:
//   Claude  → Claude Code (Claude Agent SDK)
//   ChatGPT → OpenAI Codex (Codex App Server)
//   Gemini  → Google Antigravity CLI (agy, Agent Client Protocol)
// Hər provayder eyni kiçik interfeysi verir:
//
//   id, label
//   caps                         { fast, rewindFiles, suggestions } — panel olmayan düymələri gizlədir
//   query({ prompt, options })   mesaj axını qəbul edir, Claude Agent SDK formasında hadisələr verir;
//                                qaytarılan obyektdə: interrupt(), stopTask(id), applyFlagSettings(), close()
//   sessionMessages(id, { dir }) sessiyanın mesajları (uuid-lərlə) — söhbətdə geri qayıtmaq üçün
//   rewindFiles({ sessionId, cwd, uuid, dryRun })
//
// Provayder modelin adından bilinir: "claude-opus-5-5", "opus" → Claude; "chatgpt/gpt-6.3-astra" → ChatGPT;
// "gemini/gemini-4-neon" → Gemini.
import { claude } from './claude.mjs';
import { codex, PREFIX as CHATGPT } from './codex.mjs';
import { gemini, PREFIX as GEMINI } from './gemini.mjs';

export const PROVIDERS = { claude, codex, gemini };
export const providerOf = (model) => {
  const m = String(model ?? '');
  return m.startsWith(CHATGPT) ? codex : m.startsWith(GEMINI) ? gemini : claude;
};

// Claude-dan başqa AI-lar (AI hesabları, model siyahısı, "＋ ... qoş"): hesab id-si, mühərrik, yüklənən həcm
export const OTHER_AIS = [
  { id: 'chatgpt', name: 'ChatGPT', provider: codex, engine: 'OpenAI-ın rəsmi Codex proqramı', size: 'təxminən 370 MB', signIn: 'ChatGPT-yə daxil ol', connect: '＋ ChatGPT qoş…' },
  { id: 'gemini', name: 'Gemini', provider: gemini, engine: 'Google-un rəsmi Antigravity CLI-ı', size: 'təxminən 110 MB', signIn: 'Gemini-yə daxil ol', connect: '＋ Gemini qoş…' },
];
export const otherAi = (id) => OTHER_AIS.find((a) => a.id === id) ?? null;
