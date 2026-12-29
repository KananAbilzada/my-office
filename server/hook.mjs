#!/usr/bin/env node
// Claude Code calls this script on every event (JSON on stdin).
// It sends a short version of the event to the local office server.
// It never exits with an error and never waits more than ~0.8 seconds, so it does not slow Claude down.
import { HOST, PORT, readToken, trim } from './lib.mjs';

const slimInput = (input) => {
  if (!input || typeof input !== 'object') return undefined;
  const out = {};
  for (const k of ['file_path', 'path', 'pattern', 'url', 'description', 'subagent_type']) {
    if (typeof input[k] === 'string') out[k] = trim(input[k], 160);
  }
  if (typeof input.command === 'string') out.command = trim(input.command, 120);
  // text of the task given to the agent (for the agent's task history)
  if (typeof input.prompt === 'string') out.prompt = trim(input.prompt, 400);
  // SendMessage: continuing an agent that already ran (to whom and what was written) — so it shows in the task list
  if (typeof input.to === 'string') out.to = trim(input.to, 80);
  if (typeof input.message === 'string') out.message = trim(input.message, 400);
  else if (typeof input.summary === 'string') out.message = trim(input.summary, 400);
  return out;
};

let raw = '';
process.stdin.on('data', (c) => (raw += c));
process.stdin.on('end', async () => {
  try {
    const token = readToken();
    if (!token) return;
    const e = JSON.parse(raw);
    // Debug: if MY_OFFICE_DEBUG_FILE=/path/file is set, writes the names of the fields Claude sends
    if (process.env.MY_OFFICE_DEBUG_FILE) {
      const { appendFileSync } = await import('node:fs');
      appendFileSync(process.env.MY_OFFICE_DEBUG_FILE, JSON.stringify({
        hook: e.hook_event_name, tool: e.tool_name, agent_type: e.agent_type, agent_id: e.agent_id, keys: Object.keys(e),
      }) + '\n');
    }
    const ev = {
      hook: e.hook_event_name,
      tool: e.tool_name,
      tool_use_id: e.tool_use_id, // to tie the permission request to the right agent
      input: slimInput(e.tool_input),
      // in a sub-agent's finish notice the reason (<summary>) comes last: we keep it longer so it is not cut off
    prompt: trim(e.prompt, /^\s*<task-notification\b/.test(e.prompt ?? '') ? 3000 : 400),
      // result of the task: the agent's/Boss's last answer (shown in the history)
      result: trim(e.last_assistant_message, 800),
      error: trim(typeof e.error === 'string' ? e.error : undefined, 200),
      session_id: e.session_id,
      agent_id: e.agent_id,
      agent_type: e.agent_type,
      permission_mode: e.permission_mode, // when "plan", the team gathers in the meeting room
      cwd: e.cwd,
    };
    // Sub-agent started in the background: PostToolUse arrives at once, while the work goes on.
    // When it finishes, a <task-notification> arrives in the session (as UserPromptSubmit).
    if (e.hook_event_name === 'PostToolUse' && (e.tool_name === 'Agent' || e.tool_name === 'Task')) {
      ev.async = e.tool_response?.status === 'async_launched' || e.tool_input?.run_in_background === true;
      if (typeof e.tool_response?.agentId === 'string') ev.launched_id = e.tool_response.agentId; // which helper this launch became
    }
    await fetch(`http://${HOST}:${PORT}/event`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-office-token': token },
      body: JSON.stringify(ev),
      signal: AbortSignal.timeout(800),
    });
  } catch {
    // office is closed or the input is broken: Claude carries on with its work
  } finally {
    process.exit(0);
  }
});
