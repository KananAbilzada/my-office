import { office, isLead } from '../myoffice/config';
import type { Agent, AgentId, AgentProfile } from './types';

// My Office: the people come from project.json (myoffice/config.ts), with their own names and roles.
export const PROFILES: Record<AgentId, AgentProfile> = Object.fromEntries(office().people.map((p) => [p.key, {
  id: p.key,
  name: p.name,
  role: p.role || (isLead(p) ? 'Rəhbər' : p.agent),
  color: p.color,
  bio: p.role,
}]));

// Inside the Agent Office plugin seats stay empty until the team (from /agent-office:setup) fills them.


export function initialAgents(): Record<AgentId, Agent> {
  const out = {} as Record<AgentId, Agent>;
  for (const p of Object.values(PROFILES)) {
    out[p.id] = { ...p, status: 'idle', currentTaskId: null, place: 'desk', speaking: false, arrived: true, vacant: false };
  }
  return out;
}

export const STATUS_LABEL: Record<Agent['status'], string> = {
  idle: 'Idle',
  thinking: 'Thinking',
  working: 'Working',
  completed: 'Completed',
  error: 'Error',
  paused: 'Paused',
};

export const STATUS_COLOR: Record<Agent['status'], string> = {
  idle: '#8b93a7',
  thinking: '#fbbf24',
  working: '#22c55e',
  completed: '#38bdf8',
  error: '#ef4444',
  paused: '#a78bfa',
};
