// Ofisin AI provayderləri. Hər provayder eyni kiçik interfeysi verir:
//
//   id, label
//   caps                         { fast, rewindFiles, suggestions } — panel olmayan düymələri gizlədir
//   query({ prompt, options })   mesaj axını qəbul edir, Claude Agent SDK formasında hadisələr verir;
//                                qaytarılan obyektdə: interrupt(), stopTask(id), applyFlagSettings(), close()
//   sessionMessages(id, { dir }) sessiyanın mesajları (uuid-lərlə) — söhbətdə geri qayıtmaq üçün
//   rewindFiles({ sessionId, cwd, uuid, dryRun })
//
// Provayder modelin adından bilinir: "claude-opus-5-5", "opus" → Claude;
// "provayder/model" (məs. "opencode/big-pickle", "openai/gpt-6.2-sol") → OpenCode.
import { claude } from './claude.mjs';
import { opencode } from './opencode.mjs';

export const PROVIDERS = { claude, opencode };
export const providerOf = (model) => (String(model ?? '').includes('/') ? opencode : claude);
