// Where a lasting rule from the user is written, and how everyone gets it.
//
// Without this a Claude worker saves "don't do this" in Claude's auto memory, which belongs to the folder: every worker of
// the project opens in the same folder and gets the rule too, workers on other AIs never see it, and it stays on this
// computer only. So each rule has one place:
//   projects/<id>/agents/<agent>.md   one worker
//   projects/<id>/team-rules.md       everyone in one room (not in agents/: every .md there is an agent)
//   office/office-rules.md            everyone in every room, the Boss too
//   office/rehber.md                  the Boss
// The shared files' text goes into everyone's instructions, so nobody has to remember to read them. Claude keeps a chat's
// instructions as they were when the chat started, so an open chat gets what changed since then with its next message
// (rulesNote; tasks.mjs → run).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { z } from 'zod';
import { ROOT, agentsDir, projectDir } from './lib.mjs';
import { memoryRules, memoryIndex } from './memory.mjs';

export const teamRulesFile = (projectId) => path.join(projectDir(projectId), 'team-rules.md');
export const OFFICE_RULES_FILE = path.join(ROOT, 'office', 'office-rules.md');
const BOSS_FILE = path.join(ROOT, 'office', 'rehber.md');
const HEADING = '## Rules from the user';
const read = (file) => { try { return fs.readFileSync(file, 'utf8').trim(); } catch { return ''; } };
// the "Rules from the user" part of a file: from its heading to the next heading of the same level
const SECTION = /^## Rules from the user[ \t]*\n[\s\S]*?(?=^#{1,2} |$(?![\s\S]))/m;
const sectionOf = (file) => read(file).match(SECTION)?.[0].trim() ?? '';

/** The rules everyone follows: the whole office's, then (project) this room's. '' if there are none. */
export function sharedRules(project) {
  const office = read(OFFICE_RULES_FILE);
  const team = project && !project.office ? read(teamRulesFile(project.id)) : '';
  return [office && `# Office rules (from the user, for everyone in every room)\n${office}`,
    team && `# Team rules (from the user, for everyone on this project)\n${team}`].filter(Boolean).join('\n\n');
}

function whereToWrite(project, agent) {
  const own = agent && agent !== 'main' ? path.join(agentsDir(project.id), `${agent}.md`) : null;
  const lead = !!own && !!project.people?.some((x) => x.agent === agent && x.teamLead);
  return `# Where the user's rules are written (office rule)
When the user gives a lasting rule ("don't do this any more", "from now on always...", "remember: always use..."), write it down in the same turn, in exactly one place:
${lead ? `- You lead this team, so a rule said to you is for the whole team by default (tools to use, how to work, what not to do), even when the user does not say "everyone": the shared team file, \`${teamRulesFile(project.id)}\`. The rest of the office does not get it.
- Only a rule about your own job as the lead (how you hand out work, report, answer the user) or one the user says is just for you: your own agent file, \`${own}\`.` : own ? `- For you only ("don't do X", said to you): your own agent file, \`${own}\`. This is the default: a rule said to you is yours alone, even if it would suit the others too.` : ''}${own ? `
- Write it there even when another shared file already has a similar rule, and leave that file as it is.
` : ''}- For one other worker, named by the user: that worker's agent file in \`${agentsDir(project.id)}\`.
- For everyone on this project ("nobody should...", "all of you..."): the shared team file, \`${teamRulesFile(project.id)}\` (create it if it is missing).
- For the whole office, only when the user clearly means every room ("in the whole office", "in all projects"): \`${OFFICE_RULES_FILE}\` (create it if it is missing; the office asks the user to approve this write).
- About the code of one repo (style, architecture, build, tests): that repo's own rules file (AGENTS.md / CLAUDE.md; if one is a link to the other, edit the real file), so it travels with the code.
- A one-time request ("not now", "skip it this time") is not a rule: do not write it anywhere.
- Not clear whether it is for you or for everyone: ${lead ? 'treat it as the team\'s' : 'treat it as yours'}, or ask in one short question.
How to write it:
- Open the file with Read and change it with Edit or Write (not with shell commands, they ask the user for permission), under a "Rules from the user" heading at the end of the file (add the heading if it is missing): one short line per rule, with the date, in the language of that file. If that same file already has a line on the subject, change that line. Never widen, reword or "confirm" a line in a file that is for more people than this rule. Write what the user said, without adding cases of your own. If the user takes a rule back, delete its line. Leave the rest of the file as it is.
- Never save such a rule in memory (the folder with MEMORY.md): memory is for facts, and the whole team reads it. If you are told elsewhere to save the user's feedback or rules there, this rule wins.
- You may read and edit these rule files even if your own instructions keep you inside one folder or name another place for the user's rules. Other notes (decisions about the product, accounts, results of finished work) still go where your instructions say.
- Tell the user in one sentence where you wrote it. Never write passwords, keys or logins into these files.`;
}

/** A project worker's part of the instructions: where rules and facts are written + the shared rules themselves.
 *  index: with the memory index too (a Claude chat loads it itself). */
export const userRules = (project, agent, { index = false } = {}) => [whereToWrite(project, agent), memoryRules(project), sharedRules(project), index ? memoryIndex(project) : ''].filter(Boolean).join('\n\n');

// ---------- rules that changed after a chat started ----------
const hash = (text) => crypto.createHash('sha1').update(text).digest('hex').slice(0, 12);
const ownFile = (project, agent) => (project.office ? (agent === 'main' ? BOSS_FILE : null)
  : agent && agent !== 'main' ? path.join(agentsDir(project.id), `${agent}.md`) : null);

/** What a chat that starts now has in its instructions (hashes, kept with the chat). */
export function rulesState(project, agent) {
  const own = ownFile(project, agent);
  return {
    how: project.office ? '' : hash(whereToWrite(project, agent) + memoryRules(project)),
    shared: hash(sharedRules(project)),
    own: own ? hash(project.office ? sectionOf(own) : read(own)) : '',
  };
}

/** What changed since "seen" (null: the chat is older than these rules) as a note for the next message; '' if nothing did. */
export function rulesNote(project, agent, seen) {
  const now = rulesState(project, agent);
  const shared = sharedRules(project);
  const parts = [];
  if (now.how !== (seen?.how ?? '')) parts.push(whereToWrite(project, agent), memoryRules(project));
  if (now.shared !== (seen?.shared ?? hash(''))) parts.push(shared || 'There are no office or team rules any more: the earlier ones were taken back.');
  if (project.office) {
    if (now.own && now.own !== (seen?.own ?? hash(''))) parts.push(sectionOf(BOSS_FILE) || 'The user took back the rules given to you.');
  } else if (seen?.own && now.own !== seen.own) {
    parts.push(`Your own agent file changed after this chat started (maybe by you, in this chat). If you have not seen the change, read it again before you go on: \`${ownFile(project, agent)}\``);
  }
  return parts.length ? `[Office note, not written by the user: the rules below are new or changed since this chat started. They replace the earlier version; follow them from now on, and do not mention this note.\n\n${parts.join('\n\n')}\n\nEnd of the office note.]\n\n` : '';
}

// A helper started inside a chat (Claude's Agent tool) does not get the chat's instructions, only its own agent file: the
// rules are added when it starts. A teammate started this way gets the whole section, any other helper just the shared rules.
export const helperRulesHook = (project) => async (inp) => {
  const mate = project.people?.some((x) => x.agent === inp.agent_type);
  const additionalContext = mate ? userRules(project, inp.agent_type, { index: true }) : sharedRules(project);
  return additionalContext ? { hookSpecificOutput: { hookEventName: 'SubagentStart', additionalContext } } : {};
};

// office-rules.md is for every room, so a worker never changes it on its own: with a file tool the user is asked, even where
// the project allows Edit, and a shell command that would write it is turned down (nobody would see what it changes).
const SHELL = /^Bash$|execute|ctx_batch/;
const WRITES = />(?!\s*(\/dev\/null|&))|\b(tee|mv|cp|rm|dd|truncate|perl|ruby|python3?|node|write\w*|open)\b|\bsed\b[^|;]*\s-\w*i/;
export const officeRulesHook = async (inp) => {
  const answer = (permissionDecision, permissionDecisionReason) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision, permissionDecisionReason } });
  const input = inp.tool_input ?? {};
  const name = path.basename(OFFICE_RULES_FILE);
  if (/^(Edit|Write|MultiEdit)$/.test(inp.tool_name) && path.basename(String(input.file_path ?? '')) === name) {
    return answer('ask', 'This changes the rules of the whole office: every worker in every room gets them.');
  }
  const command = SHELL.test(inp.tool_name) ? Object.values(input).filter((v) => typeof v === 'string').join('\n') : '';
  if (command.includes(name) && WRITES.test(command)) {
    return answer('deny', `${name} holds the rules of the whole office. Write the rule where your instructions say: your own agent file, or the team file if it is for your team. Only if they said it is for every room, change ${name} with Edit or Write, so they can approve it.`);
  }
  return {};
};

// ---------- the Boss writes rules with a tool (it has no file tools) ----------
function editRules(file, title, { rule, replaces }) {
  let text = read(file) || (title ? `# ${title}` : '');
  const old = text.match(SECTION)?.[0] ?? '';
  let lines = old.split('\n').slice(1).filter((l) => l.trim());
  if (replaces) {
    const hit = lines.filter((l) => l.includes(replaces));
    if (hit.length !== 1) throw new Error(`${hit.length ? 'more than one line has' : 'no line has'} "${replaces}". Rules there now:\n${lines.join('\n') || '(none)'}`);
    lines = lines.filter((l) => l !== hit[0]);
  }
  if (rule) lines.push(`- ${new Date().toLocaleDateString('sv')}: ${rule}`);
  const section = lines.length ? `${HEADING}\n${lines.join('\n')}` : '';
  text = old ? text.replace(old, () => (section ? `${section}\n\n` : '')) : `${text}\n\n${section}`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${text.trim()}\n`);
  return lines.join('\n') || '(none)';
}

export function saveRuleTool(projects) {
  return {
    name: 'save_rule',
    description: 'Writes down a lasting rule from the user ("from now on...", "nobody should..."), or takes one back. Call it in the same turn whenever the user gives such a rule: without it the rule is forgotten in the next chat. Do not send a worker a task just to pass a rule on; everyone gets it from here by themselves. Not for one-time requests. Never write passwords, keys or logins.',
    schema: {
      scope: z.enum(['me', 'worker', 'project', 'office']).describe('"me" = for you, the Boss, only (a rule said to you, the default); "worker" = one worker; "project" = everyone in one room; "office" = everyone in every room'),
      project: z.string().optional().describe('The project id (for "worker" and "project")'),
      agent: z.string().optional().describe('The worker\'s agent name (for "worker")'),
      rule: z.string().max(400).optional().describe('The rule: one short line in the user\'s language. Leave out to only take an old rule back'),
      replaces: z.string().optional().describe('Part of the old rule\'s line, when this changes it or takes it back'),
    },
    run: async ({ scope, project, agent, rule, replaces }) => {
      try {
        const line = rule?.replace(/\s+/g, ' ').trim();
        if (!line && !replaces?.trim()) throw new Error('give a rule, or the old line to take back');
        const p = scope === 'worker' || scope === 'project' ? projects.find((x) => x.id === project && !x.error) : null;
        if ((scope === 'worker' || scope === 'project') && !p) throw new Error(`no project "${project}"`);
        if (scope === 'worker' && !(agent !== 'main' && p.people?.some((x) => x.agent === agent))) throw new Error(`no worker "${agent}" in "${project}"`);
        const [file, title] = scope === 'me' ? [BOSS_FILE] : scope === 'office' ? [OFFICE_RULES_FILE, 'Office rules']
          : scope === 'project' ? [teamRulesFile(p.id), 'Team rules'] : [path.join(agentsDir(p.id), `${agent}.md`)];
        if (scope === 'worker' && !fs.existsSync(file)) throw new Error(`the worker has no agent file: ${file}`);
        const left = editRules(file, title, { rule: line, replaces: replaces?.trim() });
        return { text: `Written to ${path.relative(ROOT, file)}. Rules there now:\n${left}` };
      } catch (e) {
        return { text: `Not written: ${e.message}`, isError: true };
      }
    },
  };
}
