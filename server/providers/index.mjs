// Ofisin AI provayderləri. Hər AI-ı şirkətin öz rəsmi mühərriki işlədir, siz öz hesabınızla daxil olursunuz:
//   Claude  → Claude Code (Claude Agent SDK)
//   ChatGPT → OpenAI Codex (Codex App Server)
// Hər provayder eyni kiçik interfeysi verir:
//
//   id, label
//   caps                         { fast, rewindFiles, suggestions } — panel olmayan düymələri gizlədir
//   query({ prompt, options })   mesaj axını qəbul edir, Claude Agent SDK formasında hadisələr verir;
//                                qaytarılan obyektdə: interrupt(), stopTask(id), applyFlagSettings(), close()
//   sessionMessages(id, { dir }) sessiyanın mesajları (uuid-lərlə) — söhbətdə geri qayıtmaq üçün
//   rewindFiles({ sessionId, cwd, uuid, dryRun })
//
// Provayder modelin adından bilinir: "claude-opus-5-5", "opus" → Claude; "chatgpt/gpt-6.3-astra" → ChatGPT.
import { claude } from './claude.mjs';
import { codex, PREFIX } from './codex.mjs';

export const PROVIDERS = { claude, codex };
export const providerOf = (model) => (String(model ?? '').startsWith(PREFIX) ? codex : claude);
