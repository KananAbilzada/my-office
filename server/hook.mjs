#!/usr/bin/env node
// Claude Code hər hadisədə bu skripti çağırır (stdin-də JSON).
// Hadisənin qısa versiyasını lokal ofis serverinə göndərir.
// Heç vaxt xəta ilə bitmir və ~0.8 saniyədən çox gözləmir, Claude-u yavaşlatmır.
import { HOST, PORT, readToken, trim } from './lib.mjs';

const slimInput = (input) => {
  if (!input || typeof input !== 'object') return undefined;
  const out = {};
  for (const k of ['file_path', 'path', 'pattern', 'url', 'description', 'subagent_type']) {
    if (typeof input[k] === 'string') out[k] = trim(input[k], 160);
  }
  if (typeof input.command === 'string') out.command = trim(input.command, 120);
  // agentə verilən tapşırığın mətni (agentin tapşırıq tarixçəsi üçün)
  if (typeof input.prompt === 'string') out.prompt = trim(input.prompt, 400);
  // SendMessage: işləmiş agenti davam etdirmək (kimə və nə yazılıb) — tapşırıq siyahısında görünsün deyə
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
    // Debug: MY_OFFICE_DEBUG_FILE=/yol/fayl verilsə, Claude-un göndərdiyi sahələrin adlarını yazır
    if (process.env.MY_OFFICE_DEBUG_FILE) {
      const { appendFileSync } = await import('node:fs');
      appendFileSync(process.env.MY_OFFICE_DEBUG_FILE, JSON.stringify({
        hook: e.hook_event_name, tool: e.tool_name, agent_type: e.agent_type, agent_id: e.agent_id, keys: Object.keys(e),
      }) + '\n');
    }
    const ev = {
      hook: e.hook_event_name,
      tool: e.tool_name,
      tool_use_id: e.tool_use_id, // icazə sorğusunu düzgün agentə bağlamaq üçün
      input: slimInput(e.tool_input),
      // sub-agentin bitmə xəbərində səbəb (<summary>) sonda gəlir: onu kəsməmək üçün daha uzun saxlayırıq
    prompt: trim(e.prompt, /^\s*<task-notification\b/.test(e.prompt ?? '') ? 3000 : 400),
      // tapşırığın nəticəsi: agentin/Rəhbərin son cavabı (tarixçədə göstərilir)
      result: trim(e.last_assistant_message, 800),
      error: trim(typeof e.error === 'string' ? e.error : undefined, 200),
      session_id: e.session_id,
      agent_id: e.agent_id,
      agent_type: e.agent_type,
      permission_mode: e.permission_mode, // "plan" olanda komanda iclas otağına toplaşır
      cwd: e.cwd,
    };
    // Arxa planda (background) işə salınan sub-agent: PostToolUse dərhal gəlir, iş isə davam edir.
    // Bitəndə sessiyaya <task-notification> gəlir (UserPromptSubmit kimi).
    if (e.hook_event_name === 'PostToolUse' && (e.tool_name === 'Agent' || e.tool_name === 'Task')) {
      ev.async = e.tool_response?.status === 'async_launched' || e.tool_input?.run_in_background === true;
    }
    await fetch(`http://${HOST}:${PORT}/event`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-office-token': token },
      body: JSON.stringify(ev),
      signal: AbortSignal.timeout(800),
    });
  } catch {
    // ofis bağlıdır və ya giriş pozulub: Claude işinə davam edir
  } finally {
    process.exit(0);
  }
});
