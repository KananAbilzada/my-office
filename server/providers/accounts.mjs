// AI hesabları: hər AI ofisdə hansı hesabla işləyir və hesabı necə dəyişmək olar.
//
// Yoxlama yalnız yerli faylı oxuyur (AI çağırılmır, token getmir) və 30 saniyə yadda saxlanır.
// Niyə lazımdır: ofisin girişi Claude app-in və Chrome extension-un girişindən ayrıdır. Hesabın özünə bağlı
// alətlər (Claude in Chrome, claude.ai konnektorları) hesab dəyişəndə başqa brauzer və bağlantılar görür:
// işçi "giriş yoxdur" deyir. Ofis dəyişikliyi görüb həm sizə, həm işçiyə deyir (tasks.mjs → accountNote).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFile } from 'node:child_process';
import { opencode } from './opencode.mjs';

const require = createRequire(import.meta.url);

// ofisin işlətdiyi Claude proqramı (Agent SDK-nın öz faylı): giriş də onunla olur ki, eyni yerə yazılsın
function claudeBin() {
  try {
    const dir = path.dirname(require.resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/package.json`));
    const bin = path.join(dir, process.platform === 'win32' ? 'claude.exe' : 'claude');
    if (fs.existsSync(bin)) return bin;
  } catch {}
  return 'claude';
}

const claudeConfigFile = () => (process.env.CLAUDE_CONFIG_DIR
  ? path.join(process.env.CLAUDE_CONFIG_DIR, '.claude.json')
  : path.join(os.homedir(), '.claude.json'));

function readClaude() {
  if (process.env.ANTHROPIC_API_KEY) return { id: 'apikey', label: 'API açarı (ANTHROPIC_API_KEY)', accountTools: false };
  try {
    const a = JSON.parse(fs.readFileSync(claudeConfigFile(), 'utf8')).oauthAccount;
    if (!a?.emailAddress) return null;
    // Claude in Chrome və claude.ai konnektorları bu hesaba bağlıdır
    return { id: a.accountUuid ?? a.emailAddress, label: a.emailAddress, org: a.organizationName ?? null, accountTools: true };
  } catch { return null; }
}

let cache = { t: 0, claude: null };
export function claudeAccount() {
  if (Date.now() - cache.t > 30_000) cache = { t: Date.now(), claude: readClaude() };
  return cache.claude;
}
export const forgetAccounts = () => { cache = { t: 0, claude: null }; };

// OpenCode-un qoşulmuş provayderləri (ChatGPT, Gemini...): yalnız adları, açarlar heç vaxt göstərilmir
const NAMES = { openai: 'ChatGPT (OpenAI)', google: 'Gemini (Google)', anthropic: 'Anthropic', 'github-copilot': 'GitHub Copilot', openrouter: 'OpenRouter', xai: 'Grok (xAI)', deepseek: 'DeepSeek', mistral: 'Mistral', groq: 'Groq' };
export const providerName = (id) => NAMES[id] ?? id;

export function accounts() {
  forgetAccounts();
  const c = claudeAccount();
  const list = [{
    id: 'claude', name: 'Claude', connected: !!c, account: c?.label ?? null, org: c?.org ?? null,
    note: c?.accountTools ? 'Claude in Chrome və claude.ai konnektorları (Slack, Gmail...) bu hesaba bağlıdır: Chrome extension-da da eyni hesabla daxil olun.' : null,
  }];
  const oc = opencode.installed();
  list.push({ id: 'opencode', name: 'Digər AI-lar (OpenCode)', connected: oc, account: null,
    providers: oc ? ['opencode', ...opencode.authProviders()].map((p) => (p === 'opencode' ? 'Pulsuz modellər' : providerName(p))) : [],
    note: oc ? null : 'Qoşulmayıb: model siyahısında “＋ Pulsuz AI qoş” ilə qurulur, sonra burada ChatGPT, Gemini və başqalarına daxil olmaq olar.' });
  return list;
}

// "Daxil ol / Hesabı dəyiş": giriş ofisin içində yox, Terminal-da olur (parolu və kodu yalnız siz yazırsınız)
export function loginCommand(id) {
  const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
  if (id === 'claude') return `${q(claudeBin())} auth login`;
  if (id === 'opencode') {
    const { bin, env } = opencode.authCommand();
    return `${Object.entries(env).map(([k, v]) => `${k}=${q(v)}`).join(' ')} ${q(bin)} auth login`;
  }
  throw new Error('naməlum AI');
}

export function openLogin(id) {
  const cmd = loginCommand(id);
  forgetAccounts();
  if (process.platform !== 'darwin') return Promise.resolve({ opened: false, command: cmd });
  const esc = cmd.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return new Promise((resolve) => execFile('osascript', ['-e', 'tell application "Terminal" to activate', '-e', `tell application "Terminal" to do script "${esc}"`],
    (e) => resolve({ opened: !e, command: cmd })));
}
