// The office's Boss (name in office.json → "bossName"): tied to no project, one session for the whole office.
// Reads the task, picks the project and the worker, sends it with the assign_task tool, and the worker's session starts at once.
//
// - Rules: office/rehber.md (change them as you like)
// - The team list is rebuilt on every task from projects/*/project.json and the agent files.
import { fillNames } from './names.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { ROOT, agentsDir } from './lib.mjs';
import { sharedRules, saveRuleTool } from './rules.mjs';

/** The Boss's chat is kept under this "project" name ("office:main"). */
export const OFFICE_ID = 'office';
export const officeProject = () => ({ id: OFFICE_ID, room: 'Office', path: ROOT, office: true });

const RULES = path.join(ROOT, 'office', 'rehber.md');

function agentDescription(projectId, agent) {
  try {
    const text = fs.readFileSync(path.join(agentsDir(projectId), `${agent}.md`), 'utf8');
    const fm = text.match(/^---\s*\n([\s\S]*?)\n---/)?.[1] ?? '';
    return fm.match(/^description:\s*(.+)$/m)?.[1].trim() ?? '';
  } catch { return ''; }
}

// Model of the office's own agents (Boss...): office.json → "agentModels" ({ "main": "gemini/gemini-4-neon" }); null if missing (the office default)
export function officeAgentModel(settings, agent) {
  const m = settings?.agentModels?.[agent];
  return typeof m === 'string' && m && m !== 'inherit' ? m : null;
}

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const effortOk = (e) => (typeof e === 'string' && EFFORTS.includes(e) ? e : null);

/**
 * The agent's own effort (thinking level), null → the office default (office.json → "effort").
 * Office agents (Boss, Hannah): office.json → "agentEfforts"; workers: agents/<agent>.md → "effort:".
 */
export function agentEffort(settings, projectId, agent) {
  if (projectId === OFFICE_ID) return effortOk(settings?.agentEfforts?.[agent]);
  if (!agent || agent === 'main') return null;
  try {
    const text = fs.readFileSync(path.join(agentsDir(projectId), `${agent}.md`), 'utf8');
    const fm = text.match(/^---\s*\n([\s\S]*?)\n---/)?.[1] ?? '';
    return effortOk(fm.match(/^effort:\s*["']?(\w+)/m)?.[1]);
  } catch { return null; }
}

/**
 * The worker's own model (agents/<agent>.md → "model:"), so it is used in a direct chat too.
 * null for "inherit" or when missing (the office default model). If it says "opus" and the office model is Opus, that version stays.
 */
export function agentModel(projectId, agent, officeModel) {
  if (!agent || agent === 'main') return null;
  try {
    const text = fs.readFileSync(path.join(agentsDir(projectId), `${agent}.md`), 'utf8');
    const fm = text.match(/^---\s*\n([\s\S]*?)\n---/)?.[1] ?? '';
    const m = fm.match(/^model:\s*["']?([\w.\-[\]/:@]+)["']?\s*$/m)?.[1]?.trim();
    if (!m || m === 'inherit') return null;
    if (m === 'opus' && /opus/i.test(officeModel ?? '')) return officeModel;
    return m;
  } catch { return null; }
}

// The AI a worker moves to when its own AI hits the plan limit (tasks.mjs → onLimit). Off unless set for that worker:
// workers — agents/<agent>.md → "limitFallback:", "limitFallbackEffort:"; the office's own agents (Boss, Hannah) — office.json →
// "agentLimitFallbacks", "agentLimitFallbackEfforts". Returns { model, effort } (effort null: the chat's own effort stays).
// null: no move, the chat waits for the reset (office.json → "limitResume": false — it just stops).
export function agentLimitFallback(projectId, agent) {
  if (!agent || agent === 'main') return null;
  try {
    const text = fs.readFileSync(path.join(agentsDir(projectId), `${agent}.md`), 'utf8');
    const fm = text.match(/^---\s*\n([\s\S]*?)\n---/)?.[1] ?? '';
    const m = fm.match(/^limitFallback:\s*["']?([\w.\-[\]/:@]+)["']?\s*$/m)?.[1]?.trim();
    return m && m !== 'inherit' && m !== 'off' ? { model: m, effort: effortOk(fm.match(/^limitFallbackEffort:\s*["']?(\w+)/m)?.[1]) } : null;
  } catch { return null; }
}
export function officeAgentLimitFallback(settings, agent) {
  const m = settings?.agentLimitFallbacks?.[agent];
  return typeof m === 'string' && m && m !== 'inherit' ? { model: m, effort: effortOk(settings?.agentLimitFallbackEfforts?.[agent]) } : null;
}

function roster(projects) {
  const lines = ['## Projects and workers'];
  for (const p of projects) {
    if (p.error) continue;
    lines.push('', `### ${p.room ?? p.id} (project: \`${p.id}\`)`);
    for (const person of p.people ?? []) {
      if (person.agent === 'main') continue;
      const desc = agentDescription(p.id, person.agent);
      lines.push(`- \`${person.agent}\` — ${person.name} (${person.role})${desc ? `: ${desc}` : ''}`);
    }
  }
  return lines.join('\n');
}

export function rehberPrompt(projects) {
  let rules = '';
  try { rules = fs.readFileSync(RULES, 'utf8'); } catch {}
  return `${[fillNames(rules).trim(), sharedRules(null), roster(projects)].filter(Boolean).join('\n\n')}\n`;
}

// ---------- team permissions ----------
// Claude's permission rules for a project's workers live in <project>/.claude/settings.local.json → "permissions".
// An agent cannot edit that file itself: Claude's auto mode blocks an agent widening its own permissions. The user lets
// the team lead (own team) and the Boss (any project) change them, so the office writes the file for them with the
// set_team_permissions tool. Hooks and other settings in the file are kept; "Bash(sudo *)" always stays denied.
const KEEP_DENY = ['Bash(sudo *)'];
const RULE = /^[A-Za-z][\w-]*(\(.+\))?$/;

export function setTeamPermissions(project, { allow = [], deny = [], remove_allow = [], remove_deny = [] }) {
  if (!project?.path) throw new Error('unknown project');
  const bad = [...allow, ...deny, ...remove_allow, ...remove_deny].filter((r) => typeof r !== 'string' || !RULE.test(r.trim()));
  if (bad.length) throw new Error(`not a permission rule: ${bad.join(', ')} (examples: "Bash", "Bash(npm run *)", "WebFetch", "mcp__claude-in-chrome")`);
  const file = path.join(project.path, '.claude', 'settings.local.json');
  let s = {};
  try { s = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw new Error(`cannot read ${file}: ${e.message}`); }
  const perms = { ...(s.permissions ?? {}) };
  const edit = (list, add, remove) => [...new Set([...(list ?? []).filter((r) => !remove.map((x) => x.trim()).includes(r)), ...add.map((x) => x.trim())])];
  perms.allow = edit(perms.allow, allow, remove_allow);
  perms.deny = edit(perms.deny, [...deny, ...KEEP_DENY], remove_deny.filter((r) => !KEEP_DENY.includes(r.trim())));
  s.permissions = perms;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(s, null, 2)}\n`);
  return perms;
}

function permissionsTool({ projects, fixedProject, who }) {
  const schema = {
    ...(fixedProject ? {} : { project: z.string().describe('The project id, e.g. "demo"') }),
    allow: z.array(z.string()).optional().describe('Rules to add to "allow", e.g. ["Bash", "WebFetch", "mcp__claude-in-chrome"]'),
    deny: z.array(z.string()).optional().describe('Rules to add to "deny", e.g. ["Bash(git push --force *)"]'),
    remove_allow: z.array(z.string()).optional().describe('Rules to take out of "allow"'),
    remove_deny: z.array(z.string()).optional().describe('Rules to take out of "deny" ("Bash(sudo *)" always stays)'),
  };
  return {
    name: 'set_team_permissions',
    description: `Changes the Claude permission rules of ${fixedProject ? 'your team' : 'a project team'} (the project's .claude/settings.local.json → permissions.allow / deny), so the workers stop asking the user for those tools. The user gave ${who} this right: use it instead of asking the user to edit the file, and do not try to edit that file yourself (Claude blocks it). Rules use Claude Code's permission syntax: a tool name ("Bash", "Edit", "WebFetch"), a tool with a pattern ("Bash(npm run *)", "WebFetch(domain:example.com)") or an MCP server / tool ("mcp__claude-in-chrome", "mcp__office"). Hooks and other settings are kept. New chats get the rules; tell the user in one line what you changed. Spending, accounts, logins and publishing still need the user's own yes, whatever the rules say.`,
    schema,
    run: async (args) => {
      try {
        const id = fixedProject ?? args.project;
        const p = projects.find((x) => x.id === id && !x.error);
        if (!p) throw new Error(`no project "${id}"`);
        const perms = setTeamPermissions(p, args);
        console.log(`🔐 ${who} changed ${id} permissions: +allow ${JSON.stringify(args.allow ?? [])} +deny ${JSON.stringify(args.deny ?? [])} -allow ${JSON.stringify(args.remove_allow ?? [])} -deny ${JSON.stringify(args.remove_deny ?? [])}`);
        return { text: `Saved ${path.join(p.path, '.claude', 'settings.local.json')}.\nallow: ${JSON.stringify(perms.allow)}\ndeny: ${JSON.stringify(perms.deny)}` };
      } catch (e) {
        return { text: `Not changed: ${e.message}`, isError: true };
      }
    },
  };
}

/**
 * Options for the Claude session: only the assign_task tool, no file/command tools,
 * user and project settings (hooks, plugins, CLAUDE.md) are not loaded.
 */
export function rehberOptions({ projects, assign }) {
  const officeTools = [{
    name: 'assign_task',
    description: 'Sends the task to a project worker. The worker starts at once in their own session.',
    schema: {
      project: z.string().describe('The project id, e.g. "demo"'),
      agent: z.string().describe('The worker\'s agent name, e.g. "ios", "lead"'),
      title: z.string().describe('Title for the paper: 3–7 words'),
      task: z.string().describe('Full task text for the worker (the worker does not see this chat)'),
    },
    run: async ({ project, agent, title, task }) => {
      try {
        const who = assign({ project, agent, title, task });
        return { text: `Sent to ${who}. The worker has started.` };
      } catch (e) {
        return { text: `Not sent: ${e.message}`, isError: true };
      }
    },
  }, permissionsTool({ projects, who: 'the Boss' }), saveRuleTool(projects)];
  return {
    systemPrompt: rehberPrompt(projects),
    officeTools,
    tools: [],
    settingSources: [],
  };
}

/**
 * For a project worker's session: the ask_teammate tool. The worker asks a teammate (usually the lead) for something;
 * in the office the asker gets up and walks to that worker's desk, and on arrival that worker's new chat starts.
 * That worker's last answer comes back to the asker's chat automatically.
 */
export function workerOptions({ projects, from, ask }) {
  const p = projects.find((x) => x.id === from.project && !x.error);
  const mates = (p?.people ?? []).filter((x) => x.agent !== 'main' && x.agent !== from.agent);
  // the team lead also sets the team's permission rules (set_team_permissions)
  const lead = (p?.people ?? []).some((x) => x.agent === from.agent && x.teamLead);
  const extra = lead ? [permissionsTool({ projects, fixedProject: from.project, who: 'the team lead' })] : [];
  if (!mates.length) return extra.length ? { officeTools: extra } : {};
  const list = mates.map((x) => `"${x.agent}" = ${x.name} (${x.role})`).join('; ');
  const officeTools = [{
    name: 'ask_teammate',
    description: `Ask a teammate in your office team for something you need (a screenshot, a screen recording, a fact from their repo, a small change). You walk to their desk and hand it over; they work on it in their own session and their final reply comes back to this chat as a new message automatically, so do not wait or poll — continue other work or end your turn. If you asked several teammates, their replies are collected and arrive together in one message (after 10 minutes at most, whatever is in by then). Asking the same teammate again from this chat continues your earlier thread with them (they still see what you asked and what they did), so a follow-up only needs the new part. If you are working on a teammate's request and need to ask that same teammate something, ask_teammate them: it lands in the chat they asked you from, where they have the context. The team lead is the default person to ask; ask someone else only if the request is clearly theirs. Teammates: ${list}.`,
    schema: {
      agent: z.string().describe(`Teammate's agent name, e.g. ${mates.map((x) => `"${x.agent}"`).join(', ')}`),
      title: z.string().describe('Short title for the paper: 3–7 words'),
      request: z.string().describe('Full request: what you need, why, the format and where to save it (they do not see this chat)'),
    },
    run: async ({ agent, title, request }) => {
      try {
        const who = ask({ project: from.project, agent, title, task: request, from });
        return { text: `Sent to ${who}. You are walking it to their desk; their reply will arrive here as a new message.` };
      } catch (e) {
        return { text: `Not sent: ${e.message}`, isError: true };
      }
    },
  }, ...extra];
  return { officeTools };
}
