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
import { OTHER_AIS, otherAi } from './index.mjs';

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

// .claude.json girişin vaxtı bitəndən sonra da hesabı saxlayır: əsl vəziyyəti Claude proqramı özü deyir
// ("auth status" yerli yoxlamadır, AI çağırılmır). true / false, bilinmirsə null
function claudeSignedIn() {
  if (process.env.ANTHROPIC_API_KEY) return Promise.resolve(true);
  return new Promise((resolve) => execFile(claudeBin(), ['auth', 'status'], { timeout: 10_000 }, (err, out) => {
    try { const s = JSON.parse(String(out)); resolve(typeof s.loggedIn === 'boolean' ? s.loggedIn : null); } catch { resolve(null); }
  }));
}

export async function accounts() {
  forgetAccounts();
  const c = claudeAccount();
  const signed = await claudeSignedIn();
  const expired = signed === false;
  const list = [{
    id: 'claude', name: 'Claude', signIn: 'Claude-a daxil ol', connected: !!c && !expired, expired: expired && !!c, account: c?.label ?? null, org: c?.org ?? null,
    note: expired ? (c ? 'Girişin vaxtı bitib: işçilər Claude ilə işləyə bilmir. “Claude-a daxil ol” basın (Terminal açılır), girişi orada bitirin, sonra “Yenilə”.' : 'Daxil olunmayıb.')
      : c?.accountTools ? 'Claude in Chrome və claude.ai konnektorları (Slack, Gmail...) bu hesaba bağlıdır: Chrome extension-da da eyni hesabla daxil olun.' : null,
  }];
  // ChatGPT (OpenAI Codex), Gemini (Google Antigravity CLI): quraşdırılıbsa hesabını mühərrik özü deyir, token getmir
  for (const ai of OTHER_AIS) {
    const p = ai.provider;
    let g = null, err = null;
    if (p.installed()) try { g = await p.account(); } catch (e) { err = e.message; }
    const state = p.loginState();
    list.push({
      id: ai.id, name: ai.name, signIn: ai.signIn, engine: ai.engine, size: ai.size, installed: p.installed(), connected: !!g,
      account: g ? (g.email ?? (g.type === 'apiKey' ? 'API açarı' : 'daxil olunub')) : null, org: g?.plan ? `plan: ${g.plan}` : null,
      note: !p.installed() ? `Qoşulmayıb: “${ai.signIn}” basın — ofis ${ai.engine}nı öz qovluğuna yükləyir (${ai.size}), sonra brauzerdə ${ai.name} hesabınızla girirsiniz. Xərc planınızın limitindən çıxır.`
        : err ? `${ai.name} cavab vermədi: ${err}`
          : g ? null : (state && !state.done ? 'Brauzerdə girişi bitirin, sonra “Yenilə” basın.' : state?.error ? `Giriş alınmadı: ${state.error}` : 'Daxil olunmayıb.'),
    });
  }
  return list;
}

// "Daxil ol / Hesabı dəyiş": giriş ofisin içində yox, Terminal-da olur (parolu və kodu yalnız siz yazırsınız)
export function loginCommand(id) {
  const q = (x) => `'${String(x).replace(/'/g, `'\\''`)}'`;
  if (id === 'claude') return `${q(claudeBin())} auth login`;
  throw new Error('naməlum AI');
}

// Claude: giriş Terminal-da (ofisin işlətdiyi Claude proqramı ilə). ChatGPT, Gemini: giriş səhifəsi brauzerdə açılır
export async function openLogin(id) {
  if (otherAi(id)) return otherAi(id).provider.login();
  const cmd = loginCommand(id);
  forgetAccounts();
  if (process.platform !== 'darwin') return { opened: false, command: cmd };
  const esc = cmd.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return new Promise((resolve) => execFile('osascript', ['-e', 'tell application "Terminal" to activate', '-e', `tell application "Terminal" to do script "${esc}"`],
    (e) => resolve({ opened: !e, command: cmd })));
}
