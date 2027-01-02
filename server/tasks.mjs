// Tasks given from the office: runs Claude in the project's own folder (with the Claude Agent SDK).
//
// - Each worker has its own chats: the Boss (agent "main") and each sub-agent separately. A worker can have
//   several chats and they can run at the same time (each with its own Claude session).
//   A task given to an agent goes straight to it: the session runs with Claude Code's full instructions + that agent's file.
// - When you reply, the same session continues.
// - When Claude asks for permission or asks a question, the task pauses, the request is sent to the office and
//   waits for your answer. The card opens over whichever agent the request came from.
// - The project's own settings (agents, CLAUDE.md, hooks, permissions) load as in the terminal.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { PROVIDERS, providerOf, usageOf } from './providers/index.mjs';
import { claudeAccount } from './providers/accounts.mjs';
import { createChangeTracker } from './changes.mjs';
import { inheritSubagents, agentIdIn, lastContext } from './agentlog.mjs';
import path from 'node:path';
import { agentsDir, MODEL_RE, uploadsDir } from './lib.mjs';
import { userRules, rulesState, rulesNote, helperRulesHook, officeRulesHook, teamRulesFile, OFFICE_RULES_FILE } from './rules.mjs';
import { ensureMemory, isMemoryNote } from './memory.mjs';
import { decide, alwaysRule } from './permissions.mjs';
import { setTeamPermissions } from './office.mjs';

// What Claude says to the user in one message. Between tool calls its short notes (an answer to a question asked mid-work too)
// often come as a thinking block with text in it; private reasoning comes as an empty one, so only blocks with text are shown.
const spokenText = (content) => content.map((b) => (b.type === 'text' ? b.text : b.type === 'thinking' ? b.thinking : '')?.trim())
  .filter(Boolean).join('\n\n');

// goes with a message written while a reply is being written (not shown in the chat)
const ANSWER_FIRST_NOTE = '(Office note, not written by the user: this message arrived while you are working. Before your next tool call, answer it in a normal text reply: a question gets its answer, a request a short confirmation. Then go on with the work, unless the message says to stop or change it.)';
const withAnswerFirst = (prompt) => (prompt.startsWith('/') ? prompt : `${prompt}\n\n${ANSWER_FIRST_NOTE}`);

// The worker should work like Claude in the terminal / Claude app: Claude Code's full system prompt + the agent's own file.
// If no systemPrompt is given in the SDK, a short "You are a Claude agent..." line goes instead of Claude Code's prompt;
// and the `agent` option puts the agent file IN PLACE OF Claude Code's prompt (like "claude --agent" in the terminal).
// Then Claude doesn't know how to talk with the user (e.g. answer a question asked while work is going on).
function agentPrompt(projectId, agent) {
  const none = { body: '', effort: null };
  if (!agent || agent === 'main') return none;
  try {
    const text = fs.readFileSync(path.join(agentsDir(projectId), `${agent}.md`), 'utf8');
    const head = text.match(/^---\s*\n([\s\S]*?)\n---[ \t]*\n?/);
    return {
      body: (head ? text.slice(head[0].length) : text).trim(),
      effort: head?.[1].match(/^effort:\s*["']?(\w+)/m)?.[1] ?? null,
    };
  } catch { return none; }
}

// The worker's office name is not in the agent file but in project.json → people, so it is written at the start of the
// instructions. Without it an AI introduces itself by its program's name ("I'm Claude", "I'm Antigravity").
function identityOf(project, agent) {
  const who = !project.office && project.people?.find((x) => x.agent === agent);
  if (!who?.name) return '';
  return `Your name is ${who.name}${who.role ? ` (${who.role})` : ''}: you work in the user's office (My Office) on the "${project.room || project.name || project.id}" project. When you introduce yourself or are asked your name, say ${who.name}, not the name of the program you run in.`;
}

// Errors about the Claude account (the error field of the SDK assistant message): we tell the user what to do
const AUTH_ERRORS = new Set(['authentication_failed', 'oauth_org_not_allowed', 'account_on_hold', 'verification_required']);
const AUTH_TEXT = 'Claude sign-in needed: the sign-in expired or the account was signed out. 🕸 Map → You → Edit → “AI accounts” → Claude → “Sign in” (or “Change account”), then send the message again.';

// ---------- AI plan limits ----------
// When a chat's AI hits its plan limit (Claude's 5-hour / weekly limit, the ChatGPT or Google AI plan quota), the work used to
// stop until someone wrote again — at night nobody does. Now the office keeps the chat waiting and continues it by itself:
// at the reset time read from the AI account (+ a short margin), or at once on the worker's backup AI if one is set for that
// worker (limitFallbackFor: agent file → "limitFallback:", off by default; back to the first AI after its reset).
// office.json → "limitResume": false turns the waiting off (then a worker with no backup AI just stops).
// The wait is saved in tasks.json, so a restart of the office does not lose it.
const LIMIT_MARGIN = 90_000; // after the reset we wait this much more, the account's counter is not always on time
const LIMIT_RETRY = [30, 60, 120].map((m) => m * 60_000); // no reset time known: try again after this long (grows on each try)
const BUSY_RETRY = 10 * 60_000; // the AI was overloaded (not a plan limit): try again after this long
const LIMIT_CHECK = 30_000; // how often waiting chats are checked (a timer would stop while the Mac sleeps)
const LIMIT_PROMPT = '[Office note: your previous reply was cut off by the AI plan\'s usage limit. The office waited for the limit to reset (or moved this chat to another AI) and now sends this automatically — nobody wrote a new message. Continue the task from where you stopped; do not start over and do not redo finished steps. If background helpers were stopped, continue them as noted. If the task was already finished, give your final answer again in short.]';
// unix seconds / ms / ISO text → ms
const toMs = (v) => (typeof v === 'number' && v > 0 ? (v < 1e12 ? v * 1000 : v)
  : typeof v === 'string' ? (/^\d+$/.test(v) ? toMs(Number(v)) : Date.parse(v) || null) : null);
// "Resets in 4h24m24s", "resets in 2 hours" → the time it resets
function resetFromText(text) {
  const m = String(text ?? '').match(/resets?\s+in\s+((?:\d+\s*[dhms][a-z]*[\s,]*)+)/i);
  if (!m) return null;
  let ms = 0;
  for (const [, n, u] of m[1].matchAll(/(\d+)\s*([dhms])/gi)) ms += Number(n) * { d: 864e5, h: 36e5, m: 6e4, s: 1e3 }[u.toLowerCase()];
  return ms ? Date.now() + ms : null;
}
// when the AI account's full window resets (read from the account itself; null if unknown)
async function limitReset(model, hint) {
  if (hint && hint > Date.now()) return hint;
  try {
    const u = await usageOf(model, true);
    const full = (u.windows ?? []).filter((w) => w.used >= 95).map((w) => toMs(w.resetsAt)).filter((t) => t && t > Date.now());
    if (full.length) return Math.max(...full);
  } catch {}
  return null;
}
const clock = (t) => new Date(t).toLocaleString('en-GB', { ...(t - Date.now() > 20 * 36e5 ? { weekday: 'short' } : {}), hour: '2-digit', minute: '2-digit' });

// after a reply ends, we wait at most this long for Claude's next-message suggestion (prompt_suggestion)
const SUGGEST_WAIT = 15_000;
// /goal loop: if within one reply the worker "finishes" this many times in a row without calling a tool, but the /goal checker (Stop hook)
// sends it back each time (the worker can't meet the condition itself and repeats the same "I'm waiting" reply), the office stops
// the loop and clears the goal. Claude Code itself only cuts it off after 9 blocks, then starts again on every new message.
const GOAL_IDLE_LIMIT = 3;
// a teammate's answer goes into the asker's chat only if its context is below this share of the compaction window
// (~90k in a 150k window); if it has grown too big, a new chat is opened. The same goes for a teammate's follow-up:
// a thread above this size is not continued, a fresh chat gets a short handover of it (every step re-reads the whole context)
const BACK_SHARE = 0.6;
// a chat that asked several teammates gets their answers together: every answer on its own wakes the worker, and each wake-up
// re-reads the whole chat. An answer waits for the others at most HOLD_MAX; HOLD_CHECK: how often waiting answers are looked at
const HOLD_MAX = Number(process.env.OFFICE_HOLD_MAX) || 10 * 60_000;
const HOLD_CHECK = 5000;
// Project workers' instructions start with this (before their own agent file): what makes a chat expensive.
// Every step re-reads the whole context, and screenshots / images stay in it until the chat is compacted.
const CONTEXT_RULES = `# Keep your context small (office rule)
Every step you take re-reads this whole chat, so everything you put in it is paid for again on every later step. Screenshots and images stay in the chat until it is compacted.
- Web pages: read them as text (get_page_text, read_page, find, javascript_tool to pull just the fields you need). Take a screenshot only when you must see how something looks, and not as a routine step after every click or inside every browser_batch.
- Image-heavy or long browsing work (comparing product photos, checking many listings or videos, scrolling feeds, scraping many pages): give it to a sub-agent (Agent tool) with a clear brief, and have it return a short text result (findings, links, file paths). Its screenshots and images stay in its own context, not here.
- Do not Read many image files into this chat; look at them in a sub-agent, or describe/compare them with a script.
- Large command or file output: filter it in the command or a script and print only what you need.
- Long material (big design files, specs, long logs, a codebase you do not know yet): give it to a sub-agent, if you have one, and take back a short result. If this chat was compacted twice within about half an hour, too much is being read into it: hand that reading over.
- Same job: stay in this chat, also after it is compacted. New job: a new chat. When the user starts an unrelated job in a chat that already has a lot in it, do the job, and tell them once, in one short sentence, that a new chat would use fewer tokens. Do not say it for follow-ups to the same work.
- A job long enough to be compacted more than once: keep a short notes file with what is done, what is left and what the user decided or rejected, and update it after each stage, because a summary of a summary loses details. Put it where the project keeps its notes; if there is no such place, in your temporary folder. Do not commit it unless asked. Read it again after a compaction, and give the user its path when the job ends or moves to a new chat.`;
// Project workers' instructions also carry this: which language to write in. It is in the system prompt (not only in the
// agent's own file) so it still holds after a chat is compacted or after a long run of teammate replies.
const LANGUAGE_RULES = `# Language (office rule)
- When the user writes to you, answer in the language of that message: an Azerbaijani message gets an Azerbaijani answer, an English one an English answer. Look at their latest message each time; a compacted chat or a run of teammate replies before it does not change this. The final result of a task the user gave you is an answer to them too.
- Everything between workers is in English: ask_teammate requests, your replies to a teammate, sub-agent briefs.
- A message that says it is from a teammate (for example "💬 Reply from ...") is not from the user and does not set the language.`;
const MODES = new Set(['default', 'acceptEdits', 'auto', 'plan']);
const MODE_NAMES = { default: 'Asks first', acceptEdits: 'Accepts file edits on its own', auto: 'Auto: asks only when risky', plan: 'Plan only' };
const keyOf = (project, agent) => `${project}:${agent || 'main'}`;
// A worker can have several chats (like in Claude): each has its own Claude session and
// they can run at the same time. Key: "project:agent#chat".
const convKey = (project, agent, id) => `${keyOf(project, agent)}#${id}`;
const newId = () => crypto.randomUUID().slice(0, 8);
const titleOf = (text) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);

// storeFile: chats and session ids are saved here so they aren't lost when the server restarts
// sessionOptions(c, project): extra Claude options for the chat (e.g. the office Boss's tool and instructions)
// defaults(): model and effort from office.json (e.g. { model: 'claude-opus-5-5', effort: 'high' })
// merges helper lists by id
const mergeHelpers = (...lists) => {
  const out = new Map();
  for (const l of lists) for (const h of l ?? []) if (h?.id) out.set(h.id, h);
  return [...out.values()];
};

// Claude in Chrome tabs are tied to the process: the office closes the process after each reply, the next message's new process
// can't see the old tabs and opens the same link in a new tab again. So: a Claude that opened tabs in this reply must
// close them before finishing the reply (the Stop hook sends it back once). Next time a fresh tab is opened.
const CHROME = 'mcp__claude-in-chrome__';
function chromeTabHooks() {
  let opened = false;
  let closed = false;
  const track = async (inp) => {
    const name = inp.tool_name ?? '';
    const ti = inp.tool_input ?? {};
    if (name === `${CHROME}tabs_create_mcp` || (name === `${CHROME}navigate` && ti.newTab) || (name === `${CHROME}tabs_context_mcp` && ti.createIfEmpty)) opened = true;
    if (name === `${CHROME}tabs_close_mcp`) closed = true;
    return {};
  };
  const stop = async (inp) => {
    const leftOpen = opened && !closed && !inp.stop_hook_active;
    opened = false;
    closed = false;
    if (!leftOpen) return {};
    return {
      decision: 'block',
      reason: 'Office rule (Chrome tabs): you opened Chrome tabs in this turn and did not close them. The next message runs in a new browser session that cannot see or reuse these tabs, so leaving them open makes duplicate tabs of the same link. Close every tab you opened in this turn with tabs_close_mcp now (call tabs_context_mcp first if you need the ids), then finish. Keep a tab open only if the user must act in it right now (for example to sign in), and say so in one line.',
    };
  };
  return {
    PostToolUse: [{ matcher: `${CHROME}.*`, hooks: [track] }],
    Stop: [{ hooks: [stop] }],
  };
}

// carrying({ project, agent, conv }): names of teammates this chat's request is still being walked to (ask_teammate)
// onReply(replyTo, { ok, text, from }): a question asked of a worker is done (ask_teammate) — the answer goes back to the asker
// modelFor(c): the worker's own model (from the agent file) or null → the office default model
// compactWindow(): auto-compaction window (in tokens, ≥100000); 150000 if not given
// limitFallbackFor(c): the AI this chat moves to at its AI's plan limit, { model, effort } (null: wait for the reset)
// effortFor(c): the agent's own effort (agent file / office.json → agentEfforts) or null → the office default
export function createTasks({ broadcast, getProject, storeFile, sessionOptions = () => ({}), defaults = () => ({}), onReply = () => {}, onHook = () => {}, modelFor = () => null, effortFor = () => null, compactWindow = () => undefined, limitFallbackFor = () => null, carrying = () => [] }) {
  // c.pick: the model picked in the panel for this chat (wins over the agent's own model); if none — the agent's own model, then the office default
  const modelOf = (c) => c.pick ?? modelFor(c) ?? defaults().model ?? null;
  // effort the same way: picked for this chat → the agent's own → the office default
  const effortOf = (c) => c.effortPick ?? effortFor(c) ?? defaults().effort ?? null;
  // which AI the chat's current session is on (if no session — the AI of the picked model)
  const sessionProvider = (c) => (c.sessionId ? PROVIDERS[c.provider ?? 'claude'] : null) ?? providerOf(modelOf(c));
  const shownModel = (c) => {
    const want = c.pick ?? modelFor(c);
    const family = want?.replace(/^claude-/, '').split('-')[0];
    return want && !(c.model ?? '').includes(family) ? want : (c.model ?? modelOf(c));
  };
  const windowOf = () => Math.max(100000, Number(compactWindow()) || 150000);
  const convs = new Map();     // "project:agent#chat" → { id, project, agent, title, created, t, sessionId, running, mode, chat: [] }
  const pending = new Map();   // request id → { req, resolve, input }
  const toolOwner = new Map(); // tool_use_id → agent_type (from hooks)
  const agentType = new Map(); // agent_id → agent_type (from hooks)

  // ---------- saving to disk ----------
  try {
    const saved = JSON.parse(fs.readFileSync(storeFile, 'utf8'));
    for (const [k, s] of Object.entries(saved)) {
      // in old formats the key was "project" or "project:agent" (the worker's single chat)
      const [who, savedId] = k.split('#');
      const [project, agent = 'main'] = who.split(':');
      const id = savedId || s.id || '1';
      const chat = s.chat ?? [];
      const created = s.created ?? chat[0]?.t ?? Date.now();
      convs.set(convKey(project, agent, id), {
        id, project, agent, title: s.title ?? titleOf(chat.find((m) => m.role === 'user')?.text),
        created, t: s.t ?? chat.at(-1)?.t ?? created,
        sessionId: s.sessionId ?? null, forkAt: s.forkAt ?? null, running: null,
        model: s.model ?? null, provider: s.provider ?? null, pick: s.pick ?? null, effortPick: s.effortPick ?? null, fast: !!s.fast, mode: MODES.has(s.mode) ? s.mode : 'default',
        chat: chat.map((m) => ({ ...m, agent: m.agent ?? agent, conv: id })), queue: [],
        // the process died while running in the background (the office restarted): the helpers were left unfinished
        interrupted: mergeHelpers(s.interrupted, s.helpersLive),
        killedAtStart: s.helpersLive ?? [],
        replyTo: s.replyTo ?? null, // it is another worker's question: the answer goes back to them
        // which worker's which chat this chat serves requests from (ask_teammate): follow-up requests land here
        askedBy: s.askedBy ?? (s.replyTo ? { agent: s.replyTo.agent, conv: s.replyTo.conv } : null),
        // teammates' answers waiting for the other teammates' answers: [{ name, title, prompt, display, t }] — giveReplies
        heldReplies: s.heldReplies ?? [],
        // other chats were merged into this one: their content is told to Claude once with the next message (run())
        carry: s.carry ?? null,
        // which version of the user's rules the chat has: in its instructions (start), and with later notes (seen) — rules.mjs
        rules: s.rules ?? null,
        unread: !!s.unread, // work finished here and the user has not looked at it yet (blue dot)
        suggestion: s.suggestion ?? null, // Claude's next-message suggestion (placeholder in the input box)
        fromTask: s.fromTask ?? null, // opened from a handed-on task (the sub-agent's transcript)
        account: s.account ?? null, // which AI account the chat's last message went with (run → did the account change)
        fromSession: s.fromSession ?? null, // opened from an old chat (a copy of another Claude session)
        ctx: s.ctx ?? (s.sessionId ? lastContext(s.sessionId) : null), // the chat's last context size (tokens)
        // waiting for an AI plan limit: { provider, at, tries } — continued at "at" (a continue that was running when the office
        // closed is tried again: fired is dropped). limitBack: moved to another AI, back to { pick } after "at"
        limit: s.limit ? { provider: s.limit.provider, at: s.limit.at, tries: s.limit.tries ?? 1 } : null,
        limitBack: s.limitBack ?? null,
      });
    }
  } catch {} // the file doesn't exist yet
  let saveTimer, saveNow = null;
  const save = () => {
    clearTimeout(saveTimer);
    saveNow = () => {
      saveNow = null;
      const data = Object.fromEntries([...convs].map(([k, s]) => [k, {
        id: s.id, title: s.title, created: s.created, t: s.t, sessionId: s.sessionId, forkAt: s.forkAt, model: s.model, mode: s.mode, chat: s.chat,
        // running helpers: if the office closes right now, on the next start we know they were left unfinished
        helpersLive: s.running ? (s.helpers ?? []) : [], interrupted: s.interrupted ?? [],
        ...(s.replyTo ? { replyTo: s.replyTo } : {}),
        ...(s.askedBy ? { askedBy: s.askedBy } : {}),
        ...(s.carry ? { carry: s.carry } : {}),
        ...(s.heldReplies?.length ? { heldReplies: s.heldReplies } : {}),
        ...(s.rules ? { rules: s.rules } : {}),
        ...(s.fromTask ? { fromTask: s.fromTask } : {}),
        ...(s.fromSession ? { fromSession: s.fromSession } : {}),
        ...(s.ctx ? { ctx: s.ctx } : {}),
        ...(s.account ? { account: s.account } : {}),
        ...(s.pick ? { pick: s.pick } : {}),
        ...(s.effortPick ? { effortPick: s.effortPick } : {}),
        ...(s.provider && s.provider !== 'claude' ? { provider: s.provider } : {}),
        ...(s.fast ? { fast: true } : {}),
        ...(s.suggestion ? { suggestion: s.suggestion } : {}),
        ...(s.unread ? { unread: true } : {}),
        ...(s.limit ? { limit: s.limit } : {}),
        ...(s.limitBack ? { limitBack: s.limitBack } : {}),
      }]));
      // chats may hold project data: the file is readable only by your user
      fs.writeFileSync(storeFile, JSON.stringify(data, null, 1), { mode: 0o600 });
    };
    saveTimer = setTimeout(() => saveNow?.(), 400);
  };

  const convsOf = (project, agent = 'main') => [...convs.values()].filter((c) => c.project === project && c.agent === agent);
  // the office restarted, helpers were left unfinished: a note in the chat (Claude is told with the next message — run())
  const interruptedAtStart = [];
  for (const c of convs.values()) {
    const killed = c.killedAtStart;
    delete c.killedAtStart;
    if (!killed?.length) continue;
    for (const h of killed) interruptedAtStart.push({ session: c.sessionId, ...h });
    c.chat.push({ project: c.project, agent: c.agent, conv: c.id, role: 'note', t: Date.now(),
      text: `⚠ The office restarted: ${killed.map((h) => h.description || h.agent || 'helper').join(', ')}, running in the background, did not finish. Their work is saved — write “continue” and they will pick up where they left off.` });
  }
  if (interruptedAtStart.length) save();
  // a chat with askedBy may look empty but is reserved for another worker's request: it is not reused
  const blank = (c) => !c.running && !c.sessionId && !c.chat.length && !c.queue.length && !c.askedBy;
  function createConv(project, agent = 'main', mode) {
    // if an empty chat already exists, we don't create a new one (so pressing ＋ several times doesn't fill the list)
    const empty = convsOf(project, agent).find(blank);
    if (empty) return empty;
    const now = Date.now();
    const last = convsOf(project, agent).sort((a, b) => b.t - a.t)[0];
    const c = {
      id: newId(), project, agent, title: '', created: now, t: now, sessionId: null, forkAt: null, running: null,
      model: null, mode: MODES.has(mode) ? mode : (last?.mode ?? 'default'), chat: [], queue: [],
    };
    convs.set(convKey(project, agent, c.id), c);
    return c;
  }
  // if no chat id is given (a task from the Boss, old UI): the worker's most recently used chat
  const conv = (project, agent = 'main', id) => {
    if (id) {
      const c = convs.get(convKey(project, agent, id));
      if (!c) throw new Error('Chat not found');
      return c;
    }
    return convsOf(project, agent).sort((a, b) => b.t - a.t)[0] ?? createConv(project, agent);
  };
  const say = (c, role, text, extra = {}) => {
    const msg = { project: c.project, agent: c.agent, conv: c.id, role, text, t: Date.now(), ...extra };
    c.t = msg.t;
    if (role === 'user' && !c.title && (text || extra.images)) c.title = titleOf(text) || '🖼 Image';
    c.chat.push(msg);
    if (c.chat.length > 200) c.chat.shift();
    broadcast({ type: 'chat', msg });
    save();
  };
  // a message written while work is going on (steer): pending → sent to Claude, it will read it on the next step;
  // seen → Claude read it; cancelled → it never reached Claude (stopped)
  const markSteer = (c, uuid, steer) => {
    const msg = uuid && c.chat.find((x) => x.uuid === uuid && x.steer);
    if (!msg || msg.steer === steer || msg.steer === 'seen') return;
    msg.steer = steer;
    broadcast({ type: 'chat-update', project: c.project, agent: c.agent, conv: c.id, uuid, patch: { steer } });
    save();
  };
  // model: the model the session really runs on (Claude reports it at start), otherwise the default in office.json
  const withInfo = (c, list) => (list ?? []).map((h) => {
    const i = c.helperInfo?.get(h.id);
    return i ? { ...h, t: i.t, now: i.now ?? null, toolUseId: i.toolUseId ?? null } : h;
  });
  const stateOf = (c) => ({
    project: c.project, agent: c.agent, conv: c.id, title: c.title, created: c.created, t: c.t,
    // running: the Claude process is running; turn: a reply is being written; helpers: helpers running in the background
    running: !!c.running, turn: !!c.turn, helpers: withInfo(c, c.helpers), waited: c.running && c.turn ? withInfo(c, c.waited) : [], hasSession: !!c.sessionId, session: c.sessionId ?? null, mode: c.mode, queued: c.queue.length,
    // c.model: the model Claude last reported; if the agent file names another family (e.g. sonnet), the next run will use that
    // effort: what the next message runs with; effortPick: picked for this chat (null — the agent's own); ownEffort: used if nothing is picked
    model: shownModel(c), effort: effortOf(c), effortPick: c.effortPick ?? null, ownEffort: effortFor(c) ?? defaults().effort ?? null,
    // pick: the model picked in the panel for this chat (null — the agent's own model); ownModel: the model used if nothing is picked
    pick: c.pick ?? null, ownModel: modelFor(c) ?? defaults().model ?? null,
    // fast: ⚡ is on in the panel; fastState/fastWhy: the real state Claude reports (on/off/cooldown and why it isn't working)
    // fastNote: Claude refused fast mode for the last reply (e.g. out of usage credits); fastState stays "on" then
    fast: !!c.fast, fastState: c.fastState ?? null, fastWhy: c.fastWhy ?? null, fastNote: c.fastNote ?? null,
    // provider: the AI the next message goes to; caps: what it can do (the panel hides buttons it lacks)
    provider: providerOf(modelOf(c)).id, caps: providerOf(modelOf(c)).caps,
    // context: tokens re-read on every call (each step costs more as it grows); compacted at compactAt
    ctx: c.ctx ?? null, compactAt: windowOf(),
    // the next message Claude guesses (like in Claude Code): a grey placeholder in the input box, accepted with Tab
    suggestion: c.suggestion ?? null,
    // finished, and the user has not opened this chat since (seen() clears it)
    unread: !!c.unread,
    // teammates' answers that are in, and who the chat still waits for before it gets them all together
    held: c.heldReplies?.length ? { names: c.heldReplies.map((r) => r.name), waiting: awaited(c) } : null,
    // waiting for an AI plan limit: when the office continues the chat by itself
    limit: c.limit && !c.limit.fired ? { at: c.limit.at, ai: PROVIDERS[c.limit.provider]?.label ?? c.limit.provider } : null,
    ...(c.fromTask ? { fromTask: c.fromTask } : {}),
    ...(c.fromSession ? { fromSession: c.fromSession } : {}),
  });
  const publishState = (c) => { save(); broadcast({ type: 'task-state', ...stateOf(c) }); };

  // to tie a direct agent session's hook events to that agent
  function agentForSession(sessionId) {
    if (!sessionId) return null;
    for (const c of convs.values()) if (c.sessionId === sessionId) return c.agent;
    return null;
  }

  // when this session ends, is another chat of the worker still running? (then the worker should stay "Working" in the office)
  // a reply ended while helpers of the same chat are still running. held: nobody has told the office yet that the worker is free
  function helpersBusy(sessionId) {
    const c = sessionId && [...convs.values()].find((x) => x.sessionId === sessionId);
    if (!c) return false;
    c.held = !!c.running && !!c.helpers?.length;
    return c.held;
  }
  function busyElsewhere(sessionId) {
    const c = sessionId && [...convs.values()].find((x) => x.sessionId === sessionId);
    return !!c && convsOf(c.project, c.agent).some((x) => x !== c && x.running);
  }

  // we learn from hook events who is using which tool
  function observe(ev) {
    if (ev.agent_id && ev.agent_type) agentType.set(ev.agent_id, ev.agent_type);
    if (ev.tool_use_id) {
      toolOwner.set(ev.tool_use_id, ev.agent_type ?? 'main');
      if (toolOwner.size > 2000) toolOwner.delete(toolOwner.keys().next().value);
    }
  }

  function describe(tool, input) {
    if (tool === 'Bash') return String(input.command ?? '').slice(0, 300);
    if (input.file_path) return String(input.file_path);
    if (input.url) return String(input.url);
    if (input.pattern) return String(input.pattern);
    return '';
  }

  // The project's .claude/agents is a symlink into the office (projects/<id>/agents), so Claude sees those files as
  // outside the project and asks even in auto / acceptEdits. In those modes the team's own agent files and its shared
  // team-rules.md (see userRules) and the notes in its memory folder are allowed; reading them is allowed in every mode.
  const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
  function ownRuleFile(c, tool, input) {
    if (tool !== 'Read' && !(EDIT_TOOLS.has(tool) && (c.mode === 'auto' || c.mode === 'acceptEdits'))) return false;
    const file = input?.file_path ?? input?.notebook_path;
    if (typeof file !== 'string' || !file.endsWith('.md')) return false;
    try {
      const real = (p) => { try { return fs.realpathSync(p); } catch { return path.join(fs.realpathSync(path.dirname(p)), path.basename(p)); } };
      const dir = fs.realpathSync(agentsDir(c.project));
      const target = real(path.resolve(file));
      if (target === real(teamRulesFile(c.project)) || isMemoryNote(c.project, target)) return true;
      if (tool === 'Read' && target === real(OFFICE_RULES_FILE)) return true; // writing it always asks: it is for every room
      const rel = path.relative(dir, target);
      return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel) && !rel.includes(path.sep);
    } catch { return false; }
  }

  // office.json → "askTimeoutMinutes" (default 10; 0: wait for the user for as long as it takes)
  const askTimeout = () => { const m = Number(defaults().askTimeout ?? 10); return Number.isFinite(m) && m > 0 ? m : 0; };
  const skipped = (minutes, kind) => `The user did not answer within ${minutes} minutes and may be away. This is not an approval. ${kind === 'question'
    ? 'Do not ask again now: leave the part that depends on the answer undone'
    : 'Do not try this step again and do not get the same thing done another way: skip it'}, finish everything else you can, and at the end tell the user what was skipped and why you needed it.`;

  function ask(c, tool, input, opts) {
    if (ownRuleFile(c, tool, input)) return Promise.resolve({ behavior: 'allow', updatedInput: input });
    // the user's permission list is for every AI: Claude applies it itself, for Gemini and ChatGPT the office does (permissions.mjs)
    const project = getProject(c.project);
    if ((c.provider ?? 'claude') !== 'claude' && project && !project.office) {
      const listed = decide({ dir: project.path, tool, input, mode: c.mode, mustAsk: !!opts.mustAsk });
      if (listed === 'allow') return Promise.resolve({ behavior: 'allow', updatedInput: input });
      if (listed === 'deny') return Promise.resolve({ behavior: 'deny', message: 'The user\'s permission list forbids this. Do not get it done another way.' });
    }
    return new Promise((resolve) => {
      const id = crypto.randomUUID();
      const asker = toolOwner.get(opts.toolUseID) ?? (opts.agentID && agentType.get(opts.agentID)) ?? c.agent;
      const req = {
        id,
        project: c.project,
        agent: asker,
        conv: c.id,
        kind: tool === 'AskUserQuestion' ? 'question' : 'permission',
        tool,
        title: opts.title ?? `Wants to use ${tool}`,
        detail: describe(tool, input),
        reason: opts.decisionReason,
        defaultToNo: !!opts.defaultToNo,
        // the rule "Always allow" saves for this project; null: no such button (deleting, private files, plan mode...)
        always: project && !project.office ? alwaysRule({ dir: project.path, tool, input, mode: c.mode, mustAsk: !!opts.mustAsk }) : null,
        questions: tool === 'AskUserQuestion' ? input.questions : undefined,
      };
      // nobody answers (night, away from the desk): the step is refused, never allowed, and the worker goes on with the rest
      const minutes = askTimeout();
      const timer = minutes ? setTimeout(() => {
        if (!pending.has(id)) return;
        say(c, 'note', `⏱ No answer in ${minutes} min, so this was skipped: ${req.kind === 'question' ? 'a question for you' : req.tool}. The work goes on without it.`);
        answer(id, { allow: false, message: skipped(minutes, req.kind) });
      }, minutes * 60_000) : null;
      timer?.unref?.();
      pending.set(id, { req, resolve, input, conv: c, timer });
      broadcast({ type: 'ask', req });
      opts.signal?.addEventListener('abort', () => {
        clearTimeout(timer);
        if (!pending.delete(id)) return;
        broadcast({ type: 'ask-closed', id });
        resolve({ behavior: 'deny', message: 'Request cancelled' });
      });
    });
  }

  function answer(id, body) {
    const p = pending.get(id);
    if (!p) return false;
    clearTimeout(p.timer);
    pending.delete(id);
    if (p.req.kind === 'question' && body.allow !== false) {
      p.resolve({ behavior: 'allow', updatedInput: { ...p.input, answers: body.answers ?? {} } });
      say(p.conv, 'user', Object.values(body.answers ?? {}).join(', '));
    } else if (body.allow) {
      // the rule comes from the request itself, never from the browser's message
      const rule = body.always === true ? p.req.always : null;
      let saved = false;
      if (rule) {
        try {
          setTeamPermissions(getProject(p.conv.project), { allow: [rule] });
          saved = true;
          console.log(`🔐 the user always allows ${rule} in ${p.conv.project}`);
          say(p.conv, 'note', `🔐 Always allowed in this project, for every AI: ${rule}`);
        } catch (e) { say(p.conv, 'note', `⚠ Allowed once, but the rule was not saved: ${e.message}`); }
      }
      const m = saved && /^([^(]+)(?:\(([\s\S]*)\))?$/.exec(rule);
      p.resolve({
        behavior: 'allow', updatedInput: p.input,
        // a running Claude chat follows the rule at once too, not only new chats
        ...(m && (p.conv.provider ?? 'claude') === 'claude' ? { updatedPermissions: [{ type: 'addRules', behavior: 'allow', destination: 'session', rules: [{ toolName: m[1], ...(m[2] ? { ruleContent: m[2] } : {}) }] }] } : {}),
      });
    } else {
      p.resolve({ behavior: 'deny', message: body.message || 'The user denied it' });
    }
    broadcast({ type: 'ask-closed', id });
    return true;
  }

  // the chat keeps only a small preview of an image, not the image itself
  // PDFs come in this list too (document block): they have no preview, their name shows in the message text
  const shown = (images) => { const pics = images.filter((i) => i.media_type !== 'application/pdf'); return pics.length ? { images: pics.map((i) => i.thumb) } : {}; };

  // The message goes to Claude as content blocks (images + text). We set the uuid ourselves: when going back to that
  // message in the chat (rewind), we find it by this id in the Claude session and the file checkpoints.
  const userMessage = (prompt, images, uuid) => ({
    type: 'user',
    uuid,
    parent_tool_use_id: null,
    message: {
      role: 'user',
      content: [
        ...images.map((i) => (i.media_type === 'application/pdf'
          ? { type: 'document', source: { type: 'base64', media_type: i.media_type, data: i.data }, ...(i.name ? { title: i.name } : {}) }
          : { type: 'image', source: { type: 'base64', media_type: i.media_type, data: i.data } })),
        { type: 'text', text: prompt || 'Look at the image.' },
      ],
    },
  });

  // Message stream to the Claude process. The process stays open (like in the Claude app) until the reply ends AND no
  // helper is left running in the background. When a helper finishes, Claude gets its notice itself and continues in the same session;
  // a message written meanwhile goes to the same process too.
  function inbox(first) {
    const items = [first];
    let wake = null, closed = false;
    return {
      // if the stream is closed the message won't reach Claude: returns false so the sender queues it
      push(m) { if (closed) return false; items.push(m); wake?.(); return true; },
      close() { closed = true; wake?.(); },
      async *stream() {
        for (;;) {
          while (items.length) yield items.shift();
          if (closed) return;
          await new Promise((r) => { wake = r; });
          wake = null;
        }
      },
    };
  }

  // Stop (■) only cuts the current reply: helpers the worker launched in the background (e.g. the lead's
  // backend helper) keep working. A helper itself can be stopped separately (stopHelper).
  async function run(c, prompt, alreadyShown = false, images = [], uuid = crypto.randomUUID()) {
    const project = getProject(c.project);
    c.suggestion = null; // a new message went out: the old suggestion no longer fits
    if (!alreadyShown) say(c, 'user', prompt, { uuid, ...shown(images) });
    // the chat was moved to another AI for a plan limit and the first AI's limit has reset: back to it
    if (c.limitBack && Date.now() >= c.limitBack.at) {
      const back = c.limitBack;
      c.limitBack = null;
      if ((c.pick ?? null) === back.to) {
        c.pick = back.pick;
        if ('effortPick' in back) c.effortPick = back.effortPick;
        say(c, 'note', `↩ Back to ${PROVIDERS[back.provider]?.label ?? back.provider}: its plan limit has reset`);
      }
    }

    // another AI was picked: its session is separate. A new session opens, and the chat's content is passed once with the first message
    const provider = providerOf(modelOf(c));
    if (c.sessionId && (c.provider ?? 'claude') !== provider.id) {
      const past = c.chat.filter((m) => (m.role === 'user' || m.role === 'assistant') && m.text && m.uuid !== uuid).slice(-30)
        .map((m) => `${m.role === 'user' ? 'User' : 'You'}: ${m.text.slice(0, 1500)}`).join('\n\n');
      if (past) c.carry = `[Office note: this chat was continued from another AI. What was said so far:\n\n${past.slice(-20_000)}\n\nEnd of the earlier chat.]`;
      c.sessionId = null;
      c.forkAt = null;
      c.interrupted = [];
    }
    c.provider = provider.id;
    // if the AI account changed (signed out in the Claude app and into another account, etc.): account-bound tools (Claude in Chrome,
    // claude.ai connectors) now see other browsers and connections. A note for you, a short one-time notice for the worker.
    // The check reads a local file (providers/accounts.mjs), no token is sent.
    const acct = provider.id === 'claude' ? claudeAccount() : null;
    let acctNote = '';
    if (acct && c.account && c.account.id !== acct.id) {
      say(c, 'note', `⚠ Claude account changed: ${c.account.label} → ${acct.label}.${acct.accountTools ? ` Claude in Chrome and claude.ai connectors (Slack, Gmail...) are tied to the account: sign in to the Chrome extension with ${acct.label} too, or the worker won't see your Chrome.` : ''} You can see and change accounts under “AI accounts” in the office settings.`);
      acctNote = `[Office note: the AI account changed from ${c.account.label} to ${acct.label} since the last message in this chat. Tools tied to the account (Claude in Chrome, claude.ai connectors) may now see other browsers or connections, or none. If such a tool fails or shows an unexpected browser, do not just say you have no access: name the tool and tell the user it is tied to the AI account, so the Chrome extension (or connector) must be signed in to ${acct.label}.]\n\n`;
    }
    if (acct) c.account = { id: acct.id, label: acct.label };
    // in a new chat we set the session id ourselves so the first hook event is tied to the right agent too
    const fresh = !c.sessionId;
    // if we went back to an earlier message: the old session is taken up to that point and continues as a new session
    const fork = !fresh && c.forkAt ? { from: c.sessionId, at: c.forkAt } : null;
    if (fresh || fork) c.sessionId = crypto.randomUUID();
    // fork: so the old session's sub-agents (e.g. a worker that stopped at a limit) can be resumed in the new session too
    if (fork) { try { inheritSubagents(fork.from, c.sessionId); } catch {} }
    // helpers left unfinished when the office closed: Claude doesn't know they died — we tell it with the next message
    const lost = c.interrupted ?? [];
    const note = lost.length ? `[Office note: the office app restarted while these background agents were running, so they were stopped mid-task. Their work so far is saved. To continue one from where it stopped, use SendMessage with its id (do not start a new agent):\n${lost.map((h) => `- ${h.id}${h.agent ? ` (${h.agent})` : ''}: ${h.description}`).join('\n')}]\n\n` : '';
    const carried = c.carry ?? null;
    // the user's rules that changed after this chat started (its instructions stay as they were then). After going back to an
    // earlier message a later note may be gone, so everything since the start is sent again
    const rulesNow = rulesState(project, c.agent);
    const rulesSeen = fork ? c.rules?.start : c.rules?.seen;
    const ruleNote = fresh || prompt.startsWith('/') ? '' : rulesNote(project, c.agent, rulesSeen);
    const input = inbox(userMessage((carried ? `${carried}\n\n` : '') + acctNote + ruleNote + note + prompt, images, uuid));
    const role = project.office ? { body: '', effort: null } : agentPrompt(project.id, c.agent);
    const memory = project.office ? null : ensureMemory(project); // facts stay with the project (memory.mjs)
    const q = provider.query({
      prompt: input.stream(),
      options: {
        cwd: project.path,
        additionalDirectories: [uploadsDir(project.id)], // the files you attach: read without a permission prompt
        ...(fresh ? { sessionId: c.sessionId }
          : fork ? { resume: fork.from, resumeSessionAt: fork.at, forkSession: true, sessionId: c.sessionId }
            : { resume: c.sessionId }),
        // Claude's file changes are recorded so they are rolled back too when going back in the chat
        enableFileCheckpointing: true,
        // stopping doesn't kill background helpers (they can be stopped separately)
        perTaskStopAffordance: true,
        // after each reply Claude guesses the next message (prompt_suggestion, comes after result; not on the first turn)
        promptSuggestions: true,
        // the office's own chats (Boss) are not a project agent: sessionOptions gives the instructions
        // Project workers: Claude Code's full instructions, with the agent's own file at the end (see agentPrompt)
        ...(!project.office ? { systemPrompt: { type: 'preset', preset: 'claude_code', append: [c.agent === 'main' ? '' : identityOf(project, c.agent), CONTEXT_RULES, LANGUAGE_RULES, userRules(project, c.agent), role.body].filter(Boolean).join('\n\n') } } : {}),
        permissionMode: c.mode,
        canUseTool: (tool, input, opts) => ask(c, tool, input, opts),
        // for non-Claude providers: the worker's instructions, name and office events (in Claude, systemPrompt and hooks do this)
        ...(provider.id !== 'claude' ? {
          instructions: [identityOf(project, c.agent), ...(project.office ? [] : [CONTEXT_RULES, LANGUAGE_RULES, userRules(project, c.agent, { index: true })]), role.body].filter(Boolean).join('\n\n'),
          agentName: `${project.id}-${c.agent}`,
          ...(project.office ? {} : { onHook: (ev) => onHook({ ...ev, cwd: project.path, ...(c.agent !== 'main' ? { agent_type: c.agent } : {}) }) }),
        } : {}),
        ...(modelOf(c) ? { model: modelOf(c) } : {}),
        // a long chat is auto-compacted at the compaction window (office.json → "compactWindow", default 150k): each step re-reads the whole context, a 1M chat costs a lot
        // the office's own chats (Boss) need only their own tools: if the account's claude.ai connectors
        // (Slack, Gmail, Figma...) are loaded, ~100k extra tokens are read on every step
        settings: { autoCompactWindow: windowOf(), ...(memory ? { autoMemoryDirectory: memory } : {}), ...(project.office ? { disableClaudeAiConnectors: true } : {}), ...(c.fast ? { fastMode: true } : {}) },
        ...(project.office ? { strictMcpConfig: true } : {}),
        ...(effortOf(c) ? { effort: effortOf(c) } : {}),
        // Claude in Chrome (your Chrome browser): like "claude --chrome" in the terminal — in every chat, Boss and helpers included.
        // turned off with office.json → "chrome": false
        ...(defaults().chrome !== false ? { extraArgs: { chrome: null } } : {}),
        hooks: {
          ...(defaults().chrome !== false ? chromeTabHooks() : {}),
          ...(!project.office ? { SubagentStart: [{ hooks: [helperRulesHook(project)] }], PreToolUse: [{ hooks: [officeRulesHook] }] } : {}),
        },
        // Claude's own timers (CronCreate, /loop) live only while the process is open; an office chat closes after each reply,
        // so they never fire. Waiting for a plan limit is the server's job (limit → resume)
        disallowedTools: ['CronCreate', 'CronDelete', 'CronList', 'ScheduleWakeup'],
        ...sessionOptions(c, project),
      },
    });
    c.running = q;
    c.live = input;
    c.turn = true;
    c.helpers = [];
    c.waited = [];
    c.helperInfo = new Map(); // helper id → { t, title, now, toolUseId }
    c.stopping = false;
    publishState(c);
    // the office Boss's session has no hooks: we report the start and end to the office ourselves so the Boss comes alive.
    // An agent session ends with the "Stop" hook, but on stop or error Claude doesn't fire that hook —
    // then we also report the end ourselves so the worker doesn't get stuck in "Working".
    const sessionId = c.sessionId;
    const signal = (hook, extra = {}) => broadcast({ type: 'event', ev: {
      hook, project: project.id, session_id: sessionId, ...(c.agent !== 'main' ? { agent_type: c.agent } : {}), t: Date.now(), ...extra,
    } });
    const busy = () => (convsOf(c.project, c.agent).some((x) => x !== c && x.running) ? { busy: true } : {});
    const lead = project.office && c.agent === 'main'; // office events bring the Boss to life
    if (lead) signal('UserPromptSubmit', { prompt: prompt.slice(0, 400) });

    // /goal loop guard: how many Claude messages in a row ended without a tool in this reply (the SDK doesn't send active_goal:
    // if another Claude message follows a tool-less message within the same reply, the Stop hook sent it back)
    let goalIdle = 0, goalMsg = null;
    let authFailed = false;
    // the AI plan limit stopped this reply: { text, hint (reset time), busy (overloaded, not a limit) } — handled when the process ends
    let limited = null;
    let resetHint = null; // Claude reports its limit's reset time (rate_limit_event) before the error
    const runModel = modelOf(c);
    // the reply ended and no helper is left: we wait a bit and close the process (a helper's notice may start a new reply)
    let closeTimer = null;
    // the suggestion comes a bit after result: the process stays open until then (at most SUGGEST_WAIT ms)
    let suggestUntil = 0;
    const maybeClose = () => {
      clearTimeout(closeTimer);
      if (c.turn || c.helpers.length || c.queue.length) return;
      const wait = Math.max(1500, suggestUntil - Date.now());
      closeTimer = setTimeout(() => { if (!c.turn && !c.helpers.length && !c.queue.length) input.close(); }, wait);
    };
    // the message goes to the same process. If a reply is being written, Claude reads it on the next step (after a tool call)
    // within the reply — like Claude Code in the terminal; if there is no reply, a new reply starts.
    c.send = (next) => {
      clearTimeout(closeTimer);
      suggestUntil = 0;
      goalIdle = 0; // new message: the goal loop counter starts from zero
      if (c.suggestion) c.suggestion = null; // publishState below
      // a rule may have changed while this process was open (e.g. the user told it to a teammate)
      const ruleNote = !c.rules || next.prompt.startsWith('/') ? '' : rulesNote(project, c.agent, c.rules.seen);
      if (!input.push(userMessage(ruleNote + next.prompt, next.images, next.uuid))) {
        c.queue.push(next); // the process is closing: the message goes with the next process (finally)
        return;
      }
      if (ruleNote) c.rules.seen = rulesState(project, c.agent);
      if (lead && !c.turn) signal('UserPromptSubmit', { prompt: next.prompt.slice(0, 400) });
      c.turn = true;
      publishState(c);
    };

    // the "which files changed" card when the reply ends (Edit/Writes by the worker itself and its helpers)
    const changes = createChangeTracker(project.path);
    const showChanges = () => {
      const files = changes.take();
      if (files.length) say(c, 'changes', '', { files });
    };

    const breakGoalLoop = async () => {
      c.stopping = true;
      const r = await q.interrupt({ cancelQueued: true }).catch(() => null);
      for (const uuid of r?.cancelled ?? []) markSteer(c, uuid, 'cancelled');
      // stopping doesn't clear the goal: the loop would start again on the next message. "/goal clear" goes after the stopped reply
      c.queue.unshift({ prompt: '/goal clear', images: [], uuid: crypto.randomUUID() });
      say(c, 'note', `⚠ /goal got stuck in a loop: the worker tried to end its reply ${goalIdle} times in a row without doing anything, and each time the goal checker sent it back saying “condition not met” (the worker can't meet the condition itself). The loop was stopped and the goal cleared — if needed, write /goal again with a condition the worker can check itself.`);
    };

    let stoppedLast = false; // the last reply was stopped with ■
    let fastRefused = false; // Claude refused fast mode during this reply
    let started = false; // Claude opened the session (even if stopped, the next message continues in the same chat)
    try {
      for await (const m of q) {
        if ((m.type === 'assistant' || m.type === 'user') && !started) {
          started = true;
          if (fork) { c.forkAt = null; save(); } // the fork worked: the next message continues normally in the new session
          if (lost.length) { c.interrupted = c.interrupted.filter((h) => !lost.includes(h)); save(); }
          if (carried && c.carry === carried) { c.carry = null; save(); }
          if (fresh || ruleNote) { c.rules = { start: fresh ? rulesNow : (c.rules?.start ?? null), seen: rulesNow }; save(); }
        }
        if (m.session_id && m.session_id !== c.sessionId) { c.sessionId = m.session_id; save(); }
        changes.observe(m);
        // the real fast mode state (comes in init and result): if it didn't turn on, the panel shows why
        if ('fast_mode_state' in m && (m.fast_mode_state !== c.fastState || (m.fast_mode_disabled_reason ?? null) !== c.fastWhy)) {
          c.fastState = m.fast_mode_state ?? null;
          c.fastWhy = m.fast_mode_disabled_reason ?? null;
          publishState(c);
        }
        // refused for credits or account reasons: Claude says it only in a notification, once per reply ("Fast mode disabled · Out of usage credits")
        if (m.type === 'system' && m.subtype === 'notification' && (m.key === 'fast-mode-overage-rejected' || /^Fast mode disabled/.test(m.text ?? ''))) {
          fastRefused = true;
          const note = String(m.text ?? '').replace(/^Fast mode disabled\W*/, '').slice(0, 200) || 'refused by Claude';
          if (note !== c.fastNote) { c.fastNote = note; publishState(c); }
        } else if (m.type === 'result') {
          if (!fastRefused && c.fastNote) { c.fastNote = null; publishState(c); } // a whole reply without a refusal: it works again
          fastRefused = false;
        }
        if (m.type === 'rate_limit_event') {
          const i = m.rate_limit_info ?? {};
          if (i.status === 'rejected') resetHint = toMs(i.resetsAt);
        } else if (m.type === 'system' && m.subtype === 'init') {
          if (m.model && m.model !== c.model) c.model = m.model;
          // a helper's notice arrived and Claude started a new reply itself
          if (!c.turn) { clearTimeout(closeTimer); c.turn = true; }
          publishState(c);
        } else if (m.type === 'system' && (m.subtype === 'task_started' || m.subtype === 'task_progress')) {
          const old = c.helperInfo.get(m.task_id);
          const info = { ...old, ...(m.tool_use_id ? { toolUseId: m.tool_use_id } : {}) };
          if (m.subtype === 'task_started') {
            Object.assign(info, { t: Date.now(), title: String(m.description ?? '').slice(0, 120), now: null });
            // a helper Claude waits for is not in the background list
            if (m.is_backgrounded === false && m.task_type === 'local_agent') {
              c.waited = [...c.waited.filter((h) => h.id !== m.task_id), { id: m.task_id, type: m.task_type, agent: m.subagent_type ?? null, description: info.title }];
            }
          } else {
            const doing = m.summary || (m.description && m.description !== info.title ? m.description : m.last_tool_name);
            if (doing) info.now = String(doing).replace(/\s+/g, ' ').slice(0, 120);
          }
          c.helperInfo.set(m.task_id, info);
          // many steps a second with several helpers: the page hears about it at most every 2 seconds
          if (m.subtype === 'task_started') publishState(c);
          else c.helperTimer ??= setTimeout(() => { c.helperTimer = null; if (c.running) publishState(c); }, 2000);
        } else if (m.type === 'system' && m.subtype === 'task_notification') {
          if (c.waited.some((h) => h.id === m.task_id)) {
            c.waited = c.waited.filter((h) => h.id !== m.task_id);
            publishState(c);
          }
        } else if (m.type === 'system' && m.subtype === 'background_tasks_changed') {
          c.helpers = (m.tasks ?? []).filter((x) => !x.ambient)
            .map((x) => ({ id: x.task_id, type: x.task_type, agent: x.subagent_type ?? null, description: String(x.description ?? '').slice(0, 120) }));
          c.waited = c.waited.filter((h) => !c.helpers.some((x) => x.id === h.id));
          publishState(c);
          maybeClose();
        } else if (m.type === 'system' && m.subtype === 'compact_boundary') {
          if (c.rules) c.rules.seen = c.rules.start; // the summary may have dropped the notes about changed rules: they go again
          const pre = m.compact_metadata?.pre_tokens;
          say(c, 'note', `Chat compacted${pre ? ` (${Math.round(pre / 1000)}k tokens)` : ''} · a summary of the older part was kept`);
          c.ctx = null;
          publishState(c);
        } else if (m.type === 'assistant' && !m.parent_tool_use_id) {
          const u = m.message?.usage;
          if (u) {
            const ctx = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
            if (ctx && Math.abs(ctx - (c.ctx ?? 0)) >= 2000) { c.ctx = ctx; publishState(c); }
          }
          const text = spokenText(m.message.content);
          // the sign-in expired or the account was signed out: Claude writes this as an English "reply", then the process exits with code 1
          if (AUTH_ERRORS.has(m.error)) { authFailed = true; say(c, 'error', AUTH_TEXT); }
          // the plan limit ("You've hit your limit · resets 3am") or Claude overloaded after its own retries: not a reply
          else if (m.error === 'rate_limit' || m.error === 'overloaded') limited = { text, hint: resetHint, busy: m.error === 'overloaded' };
          else if (text) say(c, 'assistant', text);
          // the SDK may send the blocks of one Claude message separately (same message.id): we count by id
          if (m.message.content.some((b) => b.type === 'tool_use')) { goalIdle = 0; goalMsg = null; }
          else if (m.message.id && m.message.id !== goalMsg) {
            goalMsg = m.message.id;
            if (++goalIdle >= GOAL_IDLE_LIMIT && !c.stopping) await breakGoalLoop();
          }
        } else if (m.type === 'prompt_suggestion') {
          // comes after the reply ends; if the user wrote a new message meanwhile, it no longer fits
          suggestUntil = 0;
          if (!c.turn && !c.queue.length) {
            const text = String(m.suggestion ?? '').trim();
            c.suggestion = text ? text.slice(0, 500) : null;
            publishState(c);
          }
          maybeClose();
        } else if (m.type === 'command_lifecycle') {
          // the fate of a message written while work was going on: Claude read it (started) or it was cancelled
          if (m.state === 'started') markSteer(c, m.command_uuid, 'seen');
          else if (m.state === 'cancelled') markSteer(c, m.command_uuid, 'cancelled');
        } else if (m.type === 'result') {
          // a reply ended (the process may stay open for helpers).
          // If a message didn't make it into the reply (Claude finished without calling a tool), Claude reads it right away in a new reply.
          if (m.limit) limited = { text: m.limit.text, hint: toMs(m.limit.resetsAt) };
          c.waited = []; // nothing Claude waits for outlives its reply
          goalIdle = 0; goalMsg = null; // the reply ended: the goal loop counter starts from zero in the new reply
          // the plan limit: the reply is not an answer — a teammate's request keeps waiting for the real answer (replyTo stays),
          // and the process closes; the wait (or the move to another AI) starts when it has closed (finally)
          if (limited && !c.stopping) {
            showChanges();
            signal('Stop', { stopped: true, ...busy() });
            for (const [id, p] of pending) if (p.conv === c) answer(id, { allow: false, message: 'The AI plan limit was reached' });
            c.turn = false;
            publishState(c);
            input.close();
            continue;
          }
          if (m.subtype === 'success' && c.limit?.fired) c.limit = null; // the continue after a limit worked
          const more = m.queued_turn_count > 0 && !c.stopping;
          showChanges();
          stoppedLast = c.stopping;
          if (c.stopping) {
            say(c, 'note', c.helpers.length ? 'Reply stopped · background helpers keep working' : 'Task stopped');
            signal('Stop', { stopped: true, ...(c.helpers.length ? { spare: true } : {}), ...busy() });
          } else if (m.subtype !== 'success') {
            say(c, 'error', `Task ended with an error (${m.subtype})`);
            signal('Stop', { stopped: true, ...busy() });
          } else if (lead && !more) signal('Stop', busy());
          const wasStopped = c.stopping;
          c.stopping = false;
          for (const [id, p] of pending) if (p.conv === c) answer(id, { allow: false, message: 'The reply ended' });
          if (more) { publishState(c); continue; }
          const wasReply = !!c.replyTo; // it is an answer to another worker: no suggestion needed for the user
          // it was another worker's question: we send the answer (the last message) back to them, once
          if (c.replyTo) {
            const r = c.replyTo;
            c.replyTo = null;
            save();
            const ok = !wasStopped && m.subtype === 'success';
            const text = ok ? ([...c.chat].reverse().find((x) => x.role === 'assistant')?.text ?? '') : '';
            try { onReply(r, { ok, stopped: wasStopped, text, from: c }); } catch (e) { console.error(`✖ Could not send the answer back: ${e.message}`); }
          }
          c.turn = false;
          if (!wasStopped) c.unread = true; // ■ is the user's own doing: nothing new to read
          // a suggestion may come after a successful reply: the process waits for it
          if (!wasStopped && m.subtype === 'success' && !wasReply && provider.caps.suggestions) suggestUntil = Date.now() + SUGGEST_WAIT;
          const next = c.queue.shift();
          if (next) c.send(next);
          else { publishState(c); maybeClose(); }
        }
      }
    } catch (e) {
      // on stop the SDK throws too, and Claude exits with code 1 when the stopped process closes:
      // that is your command, not an error
      // (at the plan limit Claude also exits with code 1: the limit note says it)
      if (!c.stopping && !authFailed && !limited && !(stoppedLast && !c.turn)) say(c, 'error', e.plain ? e.message : `${provider.label} failed to start: ${e.message}`);
      if (fresh && !started) c.sessionId = null; // if the session never started, open a new one next time
    } finally {
      clearTimeout(closeTimer);
      showChanges();
      const hitLimit = limited && !c.stopping && !stoppedLast ? limited : null;
      if (fork && !started) c.sessionId = fork.from; // the fork failed: the rewind point stays, it is tried again next time
      // the process ended while helpers were running (error): they were left unfinished, Claude is told with the next message
      if (c.helpers.length && !c.stopping) {
        c.interrupted = mergeHelpers(c.interrupted, c.helpers);
        say(c, 'note', `⚠ ${c.helpers.map((h) => h.description || h.agent || 'helper').join(', ')} did not finish.${hitLimit ? ' They continue with the chat after the limit.' : ' Write “continue” and it will pick up where it left off.'}`);
      }
      // a continue after a limit ended some other way (error, stopped): the chat is no longer waiting
      if (!hitLimit && c.limit?.fired) c.limit = null;
      // the process ended mid-reply (error, closed): so the worker doesn't get stuck in "Working"
      if (c.turn || c.helpers.length) {
        if (c.stopping) say(c, 'note', 'Task stopped');
        else if (!hitLimit) c.unread = true; // ended with an error
        signal('Stop', { stopped: true, ...busy() });
      } else if (c.held) signal('Stop', busy()); // the last helper ended without another reply (e.g. it was stopped)
      c.held = false;
      c.stopping = false;
      c.running = null;
      c.live = null;
      c.send = null;
      c.turn = false;
      c.helpers = [];
      for (const [id, p] of pending) if (p.conv === c) answer(id, { allow: false, message: 'The task ended' });
      // the process ended but a message Claude hadn't read yet is left: it never reached Claude
      for (const msg of c.chat) if (msg.steer === 'pending') markSteer(c, msg.uuid, 'cancelled');
      publishState(c);
      // a message left in the queue when the process closed: a new process in the same chat
      const next = c.queue.shift();
      if (next) run(c, next.prompt, true, next.images, next.uuid);
      else if (hitLimit) onLimit(c, provider, runModel, hitLimit).catch((e) => console.error(`✖ Limit wait: ${e.message}`));
    }
  }

  // ---------- AI plan limits (see LIMIT_PROMPT) ----------
  async function onLimit(c, provider, model, { text, hint, busy }) {
    const d = defaults();
    const label = provider.label;
    const prev = c.limit?.provider === provider.id ? c.limit.tries : 0;
    const reset = busy ? null : await limitReset(model, hint ?? resetFromText(text));
    if (c.running || !convs.has(convKey(c.project, c.agent, c.id))) return; // a new message came meanwhile, or the chat was deleted
    const what = busy ? `${label} is overloaded right now` : `${label} plan limit reached${reset ? ` · resets ${clock(reset)}` : ''}`;
    // the worker's backup AI (off unless set for that worker): the chat moves there at once and comes back after the reset
    const backup = busy ? null : limitFallbackFor(c);
    const fb = backup?.model;
    if (fb && providerOf(fb).id !== provider.id && (!c.limitBack || c.limitBack.provider === provider.id)) {
      c.limitBack = c.limitBack ?? { pick: c.pick ?? null, to: fb, provider: provider.id, at: reset ?? Date.now() + LIMIT_RETRY[0], ...(backup.effort ? { effortPick: c.effortPick ?? null } : {}) };
      c.pick = fb;
      if (backup.effort) c.effortPick = backup.effort;
      c.limit = { provider: provider.id, at: Date.now(), tries: prev + 1 };
      say(c, 'note', `⏸ ${what}. Continuing on ${fb}${backup.effort ? ` (${backup.effort})` : ''} meanwhile${reset ? `; back to ${label} after ${clock(reset)}` : ''}.`);
      tellAsker(c, `${label} hit its plan limit: the work moved to ${fb} and goes on.`);
      publishState(c);
      return checkLimits();
    }
    if (d.limitResume === false) {
      say(c, 'error', `${what}. Write again${reset ? ` after ${clock(reset)}` : ' later'} or pick another AI (automatic continue is off in the office settings).`);
      c.unread = true;
      publishState(c);
      tellAsker(c, `${label} hit its plan limit and the work stopped: the answer comes here once the user continues it.`);
      return;
    }
    let at = reset ? reset + LIMIT_MARGIN : Date.now() + (busy ? BUSY_RETRY : LIMIT_RETRY[Math.min(prev, LIMIT_RETRY.length - 1)]);
    // on the other AI now and the first AI resets sooner: continue then (run() moves the chat back)
    if (c.limitBack && c.limitBack.provider !== provider.id) at = Math.min(at, c.limitBack.at + LIMIT_MARGIN);
    at = Math.max(at, Date.now() + 60_000);
    c.limit = { provider: provider.id, at, tries: prev + 1 };
    say(c, 'note', `⏸ ${what}. The office will continue this chat by itself at ${clock(at)}${reset || busy ? '' : ' (the reset time is unknown, it checks again then)'} — writing a message continues it sooner.`);
    tellAsker(c, `${label} hit its plan limit: the office continues it by itself at ${clock(at)} and the answer comes here then. Do not send the request again.`);
    publishState(c);
  }
  // a teammate's request (ask_teammate) waits: the asker's chat shows why (a note only, the asker's AI is not woken up)
  function tellAsker(c, why) {
    const r = c.replyTo;
    const a = r && convs.get(convKey(r.project, r.agent, r.conv));
    if (a) say(a, 'note', `⏸ ${r.toName ?? c.agent}: ${why}`);
  }
  // waiting chats whose time has come continue (a short interval instead of one long timer: it survives the Mac's sleep and restarts)
  function checkLimits() {
    for (const c of convs.values()) {
      if (!c.limit || c.limit.fired || c.running || Date.now() < c.limit.at) continue;
      c.limit.fired = true;
      say(c, 'note', `▶ Continuing after the ${PROVIDERS[c.limit.provider]?.label ?? c.limit.provider} limit (automatic)`);
      run(c, LIMIT_PROMPT, true);
    }
  }
  setInterval(checkLimits, LIMIT_CHECK).unref();
  setTimeout(checkLimits, 10_000).unref(); // after a restart: a wait whose time passed while the office was closed

  // ---------- teammates' answers (ask_teammate) ----------
  // names of the teammates this chat still waits for. One stuck at a plan limit is not running, so the others' answers do not wait for it
  function awaited(c) {
    const working = [...convs.values()].filter((x) => x.running && x.replyTo?.conv === c.id && x.replyTo.agent === c.agent && x.replyTo.project === c.project);
    return [...working.map((x) => x.replyTo.toName ?? x.agent), ...carrying({ project: c.project, agent: c.agent, conv: c.id })];
  }
  const takeReplies = (c) => { const r = c.heldReplies ?? []; c.heldReplies = []; return r; };
  // gives the waiting answers to the chat as one message, once nobody else is awaited (or the first one has waited long enough)
  function giveReplies(c) {
    if (!c.heldReplies?.length || !getProject(c.project)) return false;
    if (awaited(c).length && Date.now() - c.heldReplies[0].t < HOLD_MAX) return false;
    const all = takeReplies(c);
    sendTo(c, all.map((r) => r.prompt).join('\n\n---\n\n'), { display: all[0].display, after: all.slice(1) });
    return true;
  }
  setInterval(() => {
    for (const c of convs.values()) try { giveReplies(c); } catch (e) { console.error(`✖ Teammates' answers were not given to ${c.project}:${c.agent}: ${e.message}`); }
  }, HOLD_CHECK).unref();

  // a message goes to the chat's AI. before / after: teammates' answers that go inside the same message, shown around it in the chat
  function sendTo(c, prompt, { images = [], display = prompt, extra = {}, before = [], after = [] } = {}) {
    const uuid = crypto.randomUUID();
    const show = (more = {}) => {
      for (const r of before) say(c, 'user', r.display, { bundle: uuid });
      say(c, 'user', display, { uuid, ...extra, ...more, ...shown(images) });
      for (const r of after) say(c, 'user', r.display, { bundle: uuid });
    };
    if (c.running && c.send) {
      // The process is running: the message goes to the same process at once. If a reply is being written, Claude reads it on the next step
      // ("stop", "do it differently" — like Claude Code in the terminal). If only helpers are running, a new reply starts.
      show(c.turn ? { steer: 'pending' } : {});
      // Claude often sets aside a message read mid-reply with "I'll look later" and the question goes unanswered.
      // So we add an instruction to the message (not shown in the chat): answer the question/request right away, before the next tool.
      c.send({ prompt: c.turn ? withAnswerFirst(prompt) : prompt, images, uuid });
      return { queued: false, steer: !!c.turn, conv: c.id };
    }
    if (c.running) {
      // the process is still starting (rare): the message is queued and sent in the same chat as soon as the reply ends
      c.queue.push({ prompt, images, uuid });
      show({ queued: true });
      publishState(c);
      return { queued: true, conv: c.id };
    }
    show();
    run(c, prompt, true, images, uuid); // runs in the background, results come through the live stream
    return { queued: false, conv: c.id };
  }

  // Messages sent before this feature was added have no uuid: we find them in the Claude session history
  // by text (in order) and restore the uuid, so old messages can be rewound to as well.
  const promptText = (message) => {
    const content = message?.content;
    if (typeof content === 'string') return content.trim();
    if (!Array.isArray(content) || content.some((b) => b.type === 'tool_result')) return null;
    return content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
  };
  async function backfillUuids() {
    for (const c of convs.values()) {
      if (!c.sessionId || c.running || (c.provider ?? 'claude') !== 'claude' || !c.chat.some((m) => m.role === 'user' && !m.uuid && !m.bundle && m.text)) continue;
      const project = getProject(c.project);
      if (!project?.path) continue;
      let chain;
      try { chain = await PROVIDERS.claude.sessionMessages(c.sessionId, { dir: project.path }); } catch { continue; }
      const prompts = chain.filter((m) => m.type === 'user' && !m.parent_tool_use_id).map((m) => ({ uuid: m.uuid, text: promptText(m.message) })).filter((p) => p.text);
      let j = 0, changed = false;
      for (const m of c.chat) {
        if (m.role !== 'user' || m.bundle) continue; // bundle: went to Claude inside another message
        if (m.uuid) { const k = prompts.findIndex((p) => p.uuid === m.uuid); if (k >= 0) j = k + 1; continue; }
        // older sessions sent image-only messages as 'Şəkilə bax.' (Azerbaijani for 'Look at the image.')
        const want = (m.text || 'Look at the image.').trim();
        const k = prompts.findIndex((p, idx) => idx >= j && (p.text === want || (!m.text && p.text === 'Şəkilə bax.')));
        if (k < 0) continue;
        m.uuid = prompts[k].uuid;
        j = k + 1;
        changed = true;
      }
      if (changed) {
        save();
        broadcast({ type: 'chat-reset', project: c.project, agent: c.agent, conv: c.id, chat: c.chat });
      }
    }
  }
  setTimeout(() => backfillUuids().catch((e) => console.error('✖ Could not restore the ids of old messages:', e.message)), 1500);

  // ---------- going back to an earlier message (rewind) ----------
  // Like in Claude Code: take the chat back to before the chosen message and/or undo the file changes Claude
  // has made since then. Claude does not track changes made with Bash, so those stay.
  function rewindTarget(projectId, agent, convId, uuid) {
    const c = convId ? convs.get(convKey(projectId, agent, convId)) : null;
    const i = c && uuid ? c.chat.findIndex((m) => m.role === 'user' && m.uuid === uuid) : -1;
    if (i < 0) throw new Error('Can\'t go back to this message');
    return { c, i, project: getProject(c.project) };
  }

  // rewinding while the worker is working: first we stop everything (the reply, helpers, the queue) and wait for the process to close —
  // we can't roll back before the Claude session and the files have settled
  async function haltConv(c) {
    const q = c.running;
    if (!q) return;
    c.queue = [];
    c.stopping = true;
    if (c.turn) {
      const r = await q.interrupt({ cancelQueued: true }).catch(() => null);
      for (const uuid of r?.cancelled ?? []) markSteer(c, uuid, 'cancelled');
    }
    await Promise.all((c.helpers ?? []).map((h) => q.stopTask(h.id).catch(() => {})));
    try { c.live?.close(); } catch {}
    const settled = async (ms) => {
      for (const t = Date.now(); c.running === q && Date.now() - t < ms;) await new Promise((r) => setTimeout(r, 100));
      return c.running !== q;
    };
    if (await settled(15_000)) return;
    try { q.close(); } catch {}
    if (!(await settled(5_000))) throw new Error('The task did not stop, try again in a moment');
  }

  async function rewindFiles(c, project, uuid, dryRun) {
    if (!c.sessionId) return { canRewind: false, error: 'No session' };
    return sessionProvider(c).rewindFiles({ sessionId: c.sessionId, cwd: project.path, uuid, dryRun });
  }

  async function rewindPreview(projectId, agent, convId, uuid) {
    const { c, project } = rewindTarget(projectId, agent, convId, uuid);
    const r = await rewindFiles(c, project, uuid, true);
    const root = `${project.path.replace(/\/+$/, '')}/`;
    return {
      running: !!c.running, // the worker is working: rewinding will stop it (the file list is up to that moment)
      canRewind: !!r.canRewind,
      error: r.canRewind ? undefined : r.error,
      files: (r.filesChanged ?? []).map((f) => (f.startsWith(root) ? f.slice(root.length) : f)),
      insertions: r.insertions ?? 0,
      deletions: r.deletions ?? 0,
    };
  }

  async function rewind(projectId, agent, convId, uuid, { code = false, conversation = false } = {}) {
    let { c, i, project } = rewindTarget(projectId, agent, convId, uuid);
    if (!code && !conversation) throw new Error('What should we roll back: the chat, the code, or both?');
    if (c.running) {
      await haltConv(c);
      i = c.chat.findIndex((m) => m.role === 'user' && m.uuid === uuid); // stopping may add a note to the chat
      if (i < 0) throw new Error('Can\'t go back to this message');
    }
    const msg = c.chat[i];

    // chat: the last entry before this message in the Claude session — the next message will continue from there.
    // We check before touching files so the rewind isn't left half done.
    let forkAt = null;
    if (conversation && c.sessionId) {
      const chain = await sessionProvider(c).sessionMessages(c.sessionId, { dir: project.path });
      const at = chain.findIndex((m) => m.uuid === uuid);
      if (at < 0) throw new Error('Claude did not find this message in the session, so the chat can\'t be rolled back');
      forkAt = at > 0 ? chain[at - 1].uuid : null;
    }

    let files = 0;
    if (code) {
      const preview = await rewindFiles(c, project, uuid, true);
      if (!preview.canRewind) throw new Error(`Files were not rolled back: ${preview.error ?? 'unknown error'}`);
      files = preview.filesChanged?.length ?? 0;
      if (files) {
        const r = await rewindFiles(c, project, uuid, false);
        if (!r.canRewind) throw new Error(`Files were not rolled back: ${r.error ?? 'unknown error'}`);
      }
    }

    const short = (msg.text || '🖼').replace(/\s+/g, ' ').slice(0, 60);
    const filesNote = code ? (files ? `${files} file(s) rolled back` : 'no file changes') : 'files left as they were';
    if (conversation) {
      if (forkAt) c.forkAt = forkAt;
      else { c.sessionId = null; c.forkAt = null; } // went back to the first message: the chat starts from scratch
      c.queue = [];
      // teammates' answers that went to Claude inside this message stay in the chat: Claude gets them again with the next message
      const kept = c.chat.slice(0, i).filter((m) => m.bundle === uuid);
      if (kept.length) c.carry = [c.carry, `[Office note: replies from your teammates, already shown in this chat:\n\n${kept.map((m) => m.text).join('\n\n')}\n\nEnd of the replies.]`].filter(Boolean).join('\n\n');
      c.chat = c.chat.slice(0, i);
      broadcast({ type: 'chat-reset', project: c.project, agent: c.agent, conv: c.id, chat: c.chat });
      say(c, 'note', `↩ Chat rolled back to before “${short}” · ${filesNote}`);
      publishState(c);
    } else {
      say(c, 'note', `↩ Changes made since “${short}” were undone · ${filesNote} · chat left as it was`);
    }

    return { prompt: msg.text ?? '', files };
  }

  return {
    // when the service stops, writes the pending save to disk at once (otherwise the last 0.4 seconds of changes are lost)
    flush() { clearTimeout(saveTimer); saveNow?.(); },
    observe,
    agentForSession,
    interruptedAtStart,
    // the model this session runs on (a handed-on task's sub-agent inherits it if it has no model of its own)
    modelOfSession(sessionId) {
      for (const c of convs.values()) if (sessionId && c.sessionId === sessionId) return c.model ?? null;
      return null;
    },
    // the owner of a handed-on task (sub-agent): whichever chat's session holds its transcript (most recently used)
    ownerOf(toolUseId) {
      for (const c of [...convs.values()].filter((x) => x.sessionId).sort((a, b) => b.t - a.t)) {
        const agentId = agentIdIn(c.sessionId, toolUseId);
        if (agentId) return { project: c.project, agent: c.agent, conv: c.id, agentId };
      }
      return null;
    },
    // if there is no convId: the worker's most recent chat (a task from the Boss lands there too)
    // display: the text shown in the chat (may differ from the prompt sent to Claude)
    // extra: extra fields of the message in the chat (e.g. { relay: 'Ada' } — a message passed to a sub-agent, not to the sender itself)
    start(projectId, agent, prompt, mode, images = [], convId, display = prompt, extra = {}) {
      if (!getProject(projectId)) throw new Error('Project not found');
      const c = conv(projectId, agent, convId);
      if (MODES.has(mode)) c.mode = mode;
      // the chat was waiting for an AI plan limit: this message continues it now (no automatic continue later)
      if (c.limit && !c.running) c.limit = null;
      // teammates' answers that are waiting go along with the new message. Not with a slash command (it must stand alone),
      // a message for a sub-agent or a portal card's line
      const before = prompt.startsWith('/') || extra.relay || extra.portal ? [] : takeReplies(c);
      const full = before.length ? `${before.map((r) => r.prompt).join('\n\n---\n\n')}\n\n---\n\n[Office note: the teammate replies above came in meanwhile, they are not from the user. The new message in this chat is:]\n\n${prompt}` : prompt;
      return sendTo(c, full, { images, display, extra, before });
    },
    // a teammate's answer to this chat's request: { name, title, prompt, display }. It goes in at once, or waits for the other teammates
    reply(projectId, agent, convId, r) {
      const c = conv(projectId, agent, convId);
      c.heldReplies = [...(c.heldReplies ?? []), { ...r, t: Date.now() }];
      if (!giveReplies(c)) publishState(c);
    },
    rewindPreview,
    rewind,
    answer,
    busyElsewhere,
    helpersBusy,
    // stops the current reply; background helpers keep working.
    // If there is no reply (only helpers are running) — stops the helpers.
    async stop(projectId, agent, convId) {
      const c = convId ? convs.get(convKey(projectId, agent, convId)) : null;
      if (!c) return;
      c.queue = []; // stopping also cancels queued messages
      // ■ while the chat waits for an AI plan limit: the automatic continue is cancelled
      if (c.limit && !c.limit.fired) {
        c.limit = null;
        say(c, 'note', 'Automatic continue after the limit cancelled');
        publishState(c);
      }
      if (!c.running) return;
      if (c.turn) {
        c.stopping = true;
        // messages Claude hasn't read yet are cancelled too (■ — stops everything)
        const r = await c.running.interrupt({ cancelQueued: true }).catch(() => null);
        for (const uuid of r?.cancelled ?? []) markSteer(c, uuid, 'cancelled');
      } else {
        await Promise.all((c.helpers ?? []).map((h) => c.running?.stopTask(h.id).catch(() => {})));
      }
    },
    // stop one background helper
    async stopHelper(projectId, agent, convId, taskId) {
      const c = convId ? convs.get(convKey(projectId, agent, convId)) : null;
      if (!c?.running || !(c.helpers ?? []).some((h) => h.id === taskId)) return false;
      await c.running.stopTask(taskId).catch(() => {});
      return true;
    },
    convExists: (projectId, agent, convId) => !!convId && convs.has(convKey(projectId, agent, convId)),
    // this chat's next reply will be sent back to another worker (ask_teammate)
    setReplyTo(projectId, agent, convId, replyTo) {
      const c = convs.get(convKey(projectId, agent, convId));
      if (!c) return;
      c.replyTo = replyTo;
      save();
    },
    // ask_teammate: if a request already came from this chat of the asker, that chat continues (not opened as a new task);
    // if not (or the user deleted it), a new chat is opened. { conv, followUp }
    teammateConv(projectId, agent, from) {
      // the last requests and answers of a big thread, for the fresh chat that continues it
      const handover = (prev) => {
        let text = prev.chat.filter((m) => (m.role === 'user' || m.role === 'assistant') && m.text)
          .slice(-6).map((m) => `${m.role === 'user' ? 'Request' : 'Your answer'}:\n${String(m.text).slice(0, 3000)}`).join('\n\n');
        if (text.length > 12000) text = text.slice(-12000);
        return `[Office note: this follow-up continues your earlier thread with the same teammate ("${prev.title || 'request'}"). That chat had grown to ~${Math.round((prev.ctx ?? 0) / 1000)}k tokens, so it continues here in a fresh chat to keep each step cheap. The last messages of that thread:\n\n${text}\n\nEnd of the earlier thread. If you need more detail, read the files named there instead of redoing the work.]`;
      };
      if (!getProject(projectId)) throw new Error('Project not found');
      const prev = convsOf(projectId, agent)
        .filter((c) => c.askedBy?.agent === from.agent && c.askedBy?.conv === from.conv)
        .sort((a, b) => b.t - a.t)[0];
      if (prev) {
        // the thread has grown big (and is not working right now): the follow-up starts a fresh chat with a short handover,
        // so each of its steps does not re-read the whole old thread
        if (!prev.running && (prev.ctx ?? 0) >= windowOf() * BACK_SHARE) {
          const c = createConv(projectId, agent);
          c.askedBy = { agent: from.agent, conv: from.conv };
          c.carry = handover(prev);
          save();
          publishState(c);
          return { conv: c.id, followUp: true, fresh: true };
        }
        return { conv: prev.id, followUp: true };
      }
      // going back: if this chat of the asker was itself opened by this worker's request (lead asked marketing, marketing writes to lead),
      // the message goes back to the chat the worker sent the request from — if that chat's context hasn't grown too big and it isn't waiting on someone else's answer
      const src = convs.get(convKey(projectId, from.agent, from.conv));
      const back = src?.askedBy?.agent === agent ? convs.get(convKey(projectId, agent, src.askedBy.conv)) : null;
      if (back && (back.ctx ?? 0) < windowOf() * BACK_SHARE && (!back.replyTo || back.replyTo.agent === from.agent)) {
        return { conv: back.id, followUp: true, back: true };
      }
      const c = createConv(projectId, agent);
      c.askedBy = { agent: from.agent, conv: from.conv };
      save();
      publishState(c);
      return { conv: c.id, followUp: false };
    },
    // if a handed-on task is already open as the worker's own chat, that chat
    convForTask(taskId) {
      for (const c of convs.values()) if (taskId && c.fromTask === taskId) return c.id;
      return null;
    },
    // turns a handed-on task into the worker's own chat: sessionId — a session copied from the sub-agent's transcript,
    // chat — the history shown in the panel, note — an explanation told to Claude once with the next message
    // if an old chat (Claude session) is already open as a tab in the office, that chat
    convForSession(projectId, agent, session) {
      for (const c of convsOf(projectId, agent)) if (session && (c.sessionId === session || c.fromSession === session)) return c.id;
      return null;
    },
    adoptTask(projectId, agent, { taskId = null, fromSession = null, title, sessionId, chat, note }) {
      if (!getProject(projectId)) throw new Error('Project not found');
      const c = createConv(projectId, agent);
      Object.assign(c, { title: titleOf(title) || 'Task', sessionId, fromTask: taskId, fromSession, carry: note ?? null });
      c.chat = chat.map((m) => ({ ...m, project: c.project, agent: c.agent, conv: c.id }));
      c.t = c.chat.at(-1)?.t ?? Date.now();
      c.ctx = lastContext(sessionId);
      publishState(c);
      broadcast({ type: 'chat-reset', project: c.project, agent: c.agent, conv: c.id, chat: c.chat });
      return { conv: c.id };
    },
    // change the chat's model (e.g. Fable): used from the next message; null — back to the agent's own model
    setModel(projectId, agent, convId, model) {
      if (model != null && !(/^claude-[\w.\-[\]]{1,50}$/.test(model) || (model.includes('/') && MODEL_RE.test(model)))) throw new Error('No such model');
      const c = conv(projectId, agent, convId);
      if ((c.pick ?? null) === (model ?? null)) return { conv: c.id };
      c.pick = model ?? null;
      c.fastState = c.fastWhy = c.fastNote = null; // they were about the previous model
      c.limitBack = null; // picked by hand: the office no longer moves it back after a limit
      const name = modelOf(c) ?? 'default model';
      say(c, 'note', `🧠 Model: ${name}${model ? '' : ' (the worker\'s own model)'}${c.running ? ' — from the next message, after the current work ends' : ' — from the next message'}`);
      publishState(c);
      return { conv: c.id };
    },
    // when the worker asks the user (default / acceptEdits / auto / plan): right away in a running chat if its AI can, otherwise from the next message
    async setMode(projectId, agent, convId, mode) {
      if (!MODES.has(mode)) throw new Error('No such mode');
      const c = conv(projectId, agent, convId);
      if (c.mode === mode) return { conv: c.id };
      c.mode = mode;
      const live = c.running && await Promise.resolve(c.running.setPermissionMode?.(mode) ?? false).then((r) => r !== false, () => false);
      say(c, 'note', `✋ ${MODE_NAMES[mode]}${c.running && !live ? ' — after the current work ends. To apply it now: ■ Stop, then write “continue”' : ''}`);
      publishState(c);
      return { conv: c.id };
    },
    // effort for this chat (low…max): from the next message; null — back to the agent's own effort
    setEffort(projectId, agent, convId, effort) {
      if (effort != null && !['low', 'medium', 'high', 'xhigh', 'max'].includes(effort)) throw new Error('No such effort');
      const c = conv(projectId, agent, convId);
      if ((c.effortPick ?? null) === (effort ?? null)) return { conv: c.id };
      c.effortPick = effort ?? null;
      if (c.limitBack) delete c.limitBack.effortPick; // picked by hand: it stays after the move back too
      save();
      say(c, 'note', `🎚 Effort: ${effortOf(c) ?? 'default'}${effort ? '' : ' (the worker\'s own)'}${c.running ? ' — from the next message, after the current work ends' : ' — from the next message'}`);
      publishState(c);
      return { conv: c.id };
    },
    // ⚡ fast mode (like /fast in Claude Code): right away in a running chat, otherwise from the next message
    async setFast(projectId, agent, convId, on) {
      const c = conv(projectId, agent, convId);
      on = !!on;
      if (!!c.fast === on) return { conv: c.id };
      c.fast = on;
      c.fastNote = null;
      if (c.running) await c.running.applyFlagSettings({ fastMode: on ? true : null }).catch((e) => say(c, 'note', `⚠ Fast mode did not change: ${e.message}`));
      // the model may have no fast mode (e.g. Opus 5.6): the note says so
      const id = (modelOf(c) ?? c.model ?? '').replace(/\[.*\]$/, '');
      const model = on && providerOf(id).id === 'claude' ? (await PROVIDERS.claude.models()).find((m) => m.id === id) : null;
      say(c, 'note', !on ? 'Fast mode off' : model && !model.fast ? `⚡ Fast mode on, but not available for ${model.name}` : '⚡ Fast mode on');
      save();
      publishState(c);
      return { conv: c.id };
    },
    // new chat: old ones aren't deleted, they stay in the list
    newConv(projectId, agent, mode) {
      if (!getProject(projectId)) throw new Error('Project not found');
      const c = createConv(projectId, agent, mode);
      publishState(c);
      return { conv: c.id };
    },
    // the user looked at the chat: its blue dot goes away on every open page
    seen(projectId, agent, convId) {
      const c = convs.get(convKey(projectId, agent, convId));
      if (!c?.unread) return;
      c.unread = false;
      publishState(c);
    },
    // delete a chat (separately, with confirmation): Claude no longer remembers it, files are not touched
    removeConv(projectId, agent, convId) {
      const k = convKey(projectId, agent, convId);
      const c = convs.get(k);
      if (!c) return;
      if (c.running) throw new Error('Stop the task first');
      for (const [id, p] of pending) if (p.conv === c) answer(id, { allow: false, message: 'The chat was deleted' });
      convs.delete(k);
      save();
      broadcast({ type: 'conv-removed', project: c.project, agent: c.agent, conv: c.id });
    },
    snapshot() {
      return {
        chats: Object.fromEntries([...convs].map(([k, c]) => [k, c.chat])), // key: "project:agent#chat"
        states: [...convs.values()].map(stateOf),
        asks: [...pending.values()].map((p) => p.req),
      };
    },
  };
}
