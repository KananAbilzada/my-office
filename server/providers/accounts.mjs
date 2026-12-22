// AI accounts: which account each AI uses in the office, and how to change it.
//
// The check only reads a local file (no AI call, no tokens spent) and is cached for 30 seconds.
// Why it matters: the office's sign-in is separate from the Claude app's and the Chrome extension's. Tools tied to
// the account itself (Claude in Chrome, claude.ai connectors) see a different browser and connections when the account
// changes: the worker says "no access". The office notices the change and tells both you and the worker (tasks.mjs → accountNote).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFile } from 'node:child_process';
import { PROVIDERS, OTHER_AIS, otherAi } from './index.mjs';

const require = createRequire(import.meta.url);

// the Claude program the office runs (the Agent SDK's own binary): sign-in uses it too, so it is saved in the same place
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
  if (process.env.ANTHROPIC_API_KEY) return { id: 'apikey', label: 'API key (ANTHROPIC_API_KEY)', accountTools: false };
  try {
    const a = JSON.parse(fs.readFileSync(claudeConfigFile(), 'utf8')).oauthAccount;
    if (!a?.emailAddress) return null;
    // Claude in Chrome and claude.ai connectors are tied to this account
    return { id: a.accountUuid ?? a.emailAddress, label: a.emailAddress, org: a.organizationName ?? null, accountTools: true };
  } catch { return null; }
}

let cache = { t: 0, claude: null };
export function claudeAccount() {
  if (Date.now() - cache.t > 30_000) cache = { t: Date.now(), claude: readClaude() };
  return cache.claude;
}
export const forgetAccounts = () => { cache = { t: 0, claude: null }; };

// .claude.json keeps the account even after the sign-in expires: the Claude program itself tells the real state
// ("auth status" is a local check, no AI call). true / false, null if unknown
function claudeSignedIn() {
  if (process.env.ANTHROPIC_API_KEY) return Promise.resolve(true);
  return new Promise((resolve) => execFile(claudeBin(), ['auth', 'status'], { timeout: 10_000 }, (err, out) => {
    try { const s = JSON.parse(String(out)); resolve(typeof s.loggedIn === 'boolean' ? s.loggedIn : null); } catch { resolve(null); }
  }));
}

let wasSigned; // Claude's last known sign-in state
export async function accounts() {
  forgetAccounts();
  const c = claudeAccount();
  const signed = await claudeSignedIn();
  if (signed !== wasSigned) { wasSigned = signed; PROVIDERS.claude.forgetModels(); }
  const expired = signed === false;
  const list = [{
    id: 'claude', name: 'Claude', signIn: 'Sign in to Claude', connected: !!c && !expired, expired: expired && !!c, account: c?.label ?? null, org: c?.org ?? null,
    note: expired ? (c ? 'Your sign-in has expired: workers can\'t work with Claude. Click “Sign in to Claude” (Terminal opens), finish signing in there, then click “Refresh”.' : 'Not signed in: click “Sign in to Claude”. Terminal opens, then the sign-in page in your browser. Usage counts against your Claude plan.')
      : c?.accountTools ? 'Claude in Chrome and claude.ai connectors (Slack, Gmail...) are tied to this account: sign in with the same account in the Chrome extension too.' : null,
  }];
  // ChatGPT (OpenAI Codex), Gemini (Google Antigravity CLI): if installed, the engine itself reports the account, no tokens spent
  for (const ai of OTHER_AIS) {
    const p = ai.provider;
    let g = null, err = null;
    if (p.installed()) try { g = await p.account(); } catch (e) { err = e.message; }
    const state = p.loginState();
    list.push({
      id: ai.id, name: ai.name, signIn: ai.signIn, engine: ai.engine, size: ai.size, installed: p.installed(), connected: !!g,
      account: g ? (g.email ?? (g.type === 'apiKey' ? 'API key' : 'signed in')) : null, org: g?.plan ? `plan: ${g.plan}` : null,
      note: !p.installed() ? `Not connected: click “${ai.signIn}” — the office downloads ${ai.engine} into its own folder (${ai.size}), then you sign in with your ${ai.name} account in the browser. Usage counts against your plan's limits.`
        : err ? `${ai.name} did not respond: ${err}`
          : g ? null : (state && !state.done ? 'Finish signing in in the browser, then click “Refresh”.' : state?.error ? `Sign-in failed: ${state.error}` : 'Not signed in.'),
    });
  }
  return list;
}

// "Sign in / Switch account": sign-in happens in Terminal, not inside the office (only you type the password and the code)
export function loginCommand(id) {
  const q = (x) => `'${String(x).replace(/'/g, `'\\''`)}'`;
  if (id === 'claude') return `${q(claudeBin())} auth login`;
  throw new Error('unknown AI');
}

// Claude: sign-in in Terminal (with the Claude program the office runs). ChatGPT, Gemini: the sign-in page opens in the browser
export async function openLogin(id) {
  if (otherAi(id)) return otherAi(id).provider.login();
  const cmd = loginCommand(id);
  forgetAccounts();
  if (process.platform !== 'darwin') return { opened: false, command: cmd };
  const esc = cmd.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return new Promise((resolve) => execFile('osascript', ['-e', 'tell application "Terminal" to activate', '-e', `tell application "Terminal" to do script "${esc}"`],
    (e) => resolve({ opened: !e, command: cmd })));
}
