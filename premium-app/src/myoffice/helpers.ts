// Helpers (sub-agents) at work right now. web/tasks.js reports Claude's own live list; the left panel
// (ui/Dashboard.tsx) nests them under their worker. A finished helper is no longer in the list, so its row goes away.
import { create } from 'zustand';

export interface LiveHelper {
  id: string;
  project: string;
  /** whose chat started it */
  agent: string;
  conv: string;
  /** sub-agent type: the worker's own kind (a copy of them), a teammate, or a built-in one like Explore */
  kind: string | null;
  title: string;
  /** when it started; null on an older server */
  t: number | null;
  /** what it is doing at the moment */
  now: string | null;
}

/** By person key (config.ts → keyFor). */
export const useHelpers = create<{ byAgent: Record<string, LiveHelper[]> }>(() => ({ byAgent: {} }));

/** ownerOf: the worker whose chat started it; deskOf: the teammate it runs as, if that is another person in the office. */
export function setHelpers(list: LiveHelper[], ownerOf: (h: LiveHelper) => string | undefined, deskOf: (h: LiveHelper) => string | undefined) {
  const byAgent: Record<string, LiveHelper[]> = {};
  const lent: Record<string, LiveHelper[]> = {};
  for (const h of list) {
    const owner = ownerOf(h);
    const desk = deskOf(h);
    if (desk && desk !== owner) (lent[desk] ??= []).push(h);
    else if (owner) (byAgent[owner] ??= []).push(h);
  }
  // one job of a teammate already shows on their own row; several at once are listed under them
  for (const [desk, jobs] of Object.entries(lent)) if (jobs.length > 1) byAgent[desk] = [...(byAgent[desk] ?? []), ...jobs];
  useHelpers.setState({ byAgent });
}
