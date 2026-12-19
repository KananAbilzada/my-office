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
  return `${fillNames(rules).trim()}\n\n${roster(projects)}\n`;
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
  }];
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
  if (!mates.length) return {};
  const list = mates.map((x) => `"${x.agent}" = ${x.name} (${x.role})`).join('; ');
  const officeTools = [{
    name: 'ask_teammate',
    description: `Ask a teammate in your office team for something you need (a screenshot, a screen recording, a fact from their repo, a small change). You walk to their desk and hand it over; they work on it in their own session and their final reply comes back to this chat as a new message automatically, so do not wait or poll — continue other work or end your turn. Asking the same teammate again from this chat continues your earlier thread with them (they still see what you asked and what they did), so a follow-up only needs the new part. If you are working on a teammate's request and need to ask that same teammate something, ask_teammate them: it lands in the chat they asked you from, where they have the context. The team lead is the default person to ask; ask someone else only if the request is clearly theirs. Teammates: ${list}.`,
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
  }];
  return { officeTools };
}
