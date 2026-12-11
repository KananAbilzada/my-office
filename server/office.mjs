// Ofisin Rəhbəri (adı office.json → "bossName"): heç bir layihəyə bağlı deyil, bütün ofis üçün bir sessiyadır.
// Tapşırığı oxuyur, layihəni və işçini seçir, assign_task aləti ilə göndərir, işçinin sessiyası dərhal başlayır.
//
// - Qaydaları: office/rehber.md (istədiyiniz kimi dəyişə bilərsiniz)
// - Komanda siyahısı hər tapşırıqda projects/*/project.json və agent fayllarından yenidən qurulur.
import { fillNames } from './names.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { ROOT, agentsDir } from './lib.mjs';

/** Rəhbərin söhbəti bu "layihə" adı altında saxlanılır ("office:main"). */
export const OFFICE_ID = 'office';
export const officeProject = () => ({ id: OFFICE_ID, room: 'Ofis', path: ROOT, office: true });

const RULES = path.join(ROOT, 'office', 'rehber.md');

function agentDescription(projectId, agent) {
  try {
    const text = fs.readFileSync(path.join(agentsDir(projectId), `${agent}.md`), 'utf8');
    const fm = text.match(/^---\s*\n([\s\S]*?)\n---/)?.[1] ?? '';
    return fm.match(/^description:\s*(.+)$/m)?.[1].trim() ?? '';
  } catch { return ''; }
}

/**
 * İşçinin öz modeli (agents/<agent>.md → "model:"), birbaşa söhbətdə də işlənsin deyə.
 * "inherit" və ya yoxdursa null (ofisin standart modeli). "opus" yazılıbsa və ofisin modeli Opus-dursa, o versiya qalır.
 */
export function agentModel(projectId, agent, officeModel) {
  if (!agent || agent === 'main') return null;
  try {
    const text = fs.readFileSync(path.join(agentsDir(projectId), `${agent}.md`), 'utf8');
    const fm = text.match(/^---\s*\n([\s\S]*?)\n---/)?.[1] ?? '';
    const m = fm.match(/^model:\s*["']?([\w.\-[\]]+)["']?\s*$/m)?.[1]?.trim();
    if (!m || m === 'inherit') return null;
    if (m === 'opus' && /opus/i.test(officeModel ?? '')) return officeModel;
    return m;
  } catch { return null; }
}

function roster(projects) {
  const lines = ['## Layihələr və işçilər'];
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
 * Claude sessiyası üçün seçimlər: yalnız assign_task aləti, fayl/əmr alətləri yoxdur,
 * istifadəçi və layihə ayarları (hook-lar, pluginlər, CLAUDE.md) yüklənmir.
 */
export function rehberOptions({ projects, assign }) {
  const server = createSdkMcpServer({
    name: 'office',
    version: '1.0.0',
    tools: [
      tool(
        'assign_task',
        'Tapşırığı layihənin işçisinə göndərir. İşçi dərhal öz sessiyasında işə başlayır.',
        {
          project: z.string().describe('Layihənin id-si, məs. "demo"'),
          agent: z.string().describe('İşçinin agent adı, məs. "ios", "lead"'),
          title: z.string().describe('Vərəqin başlığı: 3–7 söz'),
          task: z.string().describe('İşçiyə gedən tam tapşırıq mətni (işçi bu söhbəti görmür)'),
        },
        async ({ project, agent, title, task }) => {
          try {
            const who = assign({ project, agent, title, task });
            return { content: [{ type: 'text', text: `Göndərildi: ${who}. İşçi işə başladı.` }] };
          } catch (e) {
            return { content: [{ type: 'text', text: `Göndərilmədi: ${e.message}` }], isError: true };
          }
        },
      ),
    ],
  });
  return {
    systemPrompt: rehberPrompt(projects),
    mcpServers: { office: server },
    tools: [],
    allowedTools: ['mcp__office__assign_task'],
    settingSources: [],
  };
}

/**
 * Layihə işçisinin sessiyası üçün: ask_teammate aləti. İşçi komanda yoldaşından (adətən lead-dən) nəsə istəyir;
 * ofisdə soruşan özü durub o işçinin masasına gedir , çatanda həmin işçinin yeni söhbəti başlayır.
 * O işçinin son cavabı avtomatik soruşanın söhbətinə qayıdır.
 */
export function workerOptions({ projects, from, ask }) {
  const p = projects.find((x) => x.id === from.project && !x.error);
  const mates = (p?.people ?? []).filter((x) => x.agent !== 'main' && x.agent !== from.agent);
  if (!mates.length) return {};
  const list = mates.map((x) => `"${x.agent}" = ${x.name} (${x.role})`).join('; ');
  const server = createSdkMcpServer({
    name: 'office',
    version: '1.0.0',
    tools: [
      tool(
        'ask_teammate',
        `Ask a teammate in your office team for something you need (a screenshot, a screen recording, a fact from their repo, a small change). You walk to their desk and hand it over; they work on it in their own session and their final reply comes back to this chat as a new message automatically, so do not wait or poll — continue other work or end your turn. Asking the same teammate again from this chat continues your earlier thread with them (they still see what you asked and what they did), so a follow-up only needs the new part. If you are working on a teammate's request and need to ask that same teammate something, ask_teammate them: it lands in the chat they asked you from, where they have the context. The team lead is the default person to ask; ask someone else only if the request is clearly theirs. Teammates: ${list}.`,
        {
          agent: z.string().describe(`Teammate's agent name, e.g. ${mates.map((x) => `"${x.agent}"`).join(', ')}`),
          title: z.string().describe('Short title for the paper: 3–7 words'),
          request: z.string().describe('Full request: what you need, why, the format and where to save it (they do not see this chat)'),
        },
        async ({ agent, title, request }) => {
          try {
            const who = ask({ project: from.project, agent, title, task: request, from });
            return { content: [{ type: 'text', text: `Sent to ${who}. You are walking it to their desk; their reply will arrive here as a new message.` }] };
          } catch (e) {
            return { content: [{ type: 'text', text: `Not sent: ${e.message}` }], isError: true };
          }
        },
      ),
    ],
  });
  return { mcpServers: { office: server }, allowedTools: ['mcp__office__ask_teammate'] };
}
