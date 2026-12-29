// Who is waiting for the user's answer right now (a permission or a question). web/tasks.js keeps the requests and
// reports every change; the left panel (ui/Dashboard.tsx) marks these people and their rooms.
import { create } from 'zustand';

export interface OpenAsk {
  id: string;
  project: string;
  /** the asker: can be a helper working in someone else's chat */
  agent: string;
  /** whose chat the request belongs to */
  owner: string;
  kind: 'question' | 'permission';
  tool: string;
}

export interface AgentAsk { id: string; kind: OpenAsk['kind']; what: string; count: number }

/** By person key (config.ts → keyFor). */
export const useAsks = create<{ byAgent: Record<string, AgentAsk> }>(() => ({ byAgent: {} }));

/** mcp__plugin_earshot_earshot__measure → "earshot: measure"; built-in tools keep their name */
export function toolLabel(tool: string) {
  const m = /^mcp__(.+?)__(.+)$/.exec(tool);
  if (!m) return tool;
  const server = m[1].startsWith('plugin_') ? m[1].split('_').pop()! : m[1];
  return `${server}: ${m[2].replace(/_/g, ' ')}`;
}

export function setAsks(list: OpenAsk[], keyOf: (a: OpenAsk) => string | undefined) {
  const byAgent: Record<string, AgentAsk> = {};
  for (const a of list) {
    const key = keyOf(a);
    if (!key) continue;
    // the oldest request is shown and opened first
    if (byAgent[key]) byAgent[key].count += 1;
    else byAgent[key] = { id: a.id, kind: a.kind, count: 1, what: a.kind === 'question' ? 'Has a question for you' : `Wants to use ${toolLabel(a.tool)}` };
  }
  useAsks.setState({ byAgent });
}
