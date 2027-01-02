// Who finished something the user has not looked at yet (the blue dot, like in Claude). The server keeps the mark
// (server/tasks.mjs, history.mjs → unread), web/tasks.js reports every change and clears it when the chat is opened.
import { create } from 'zustand';

/** By person key (config.ts → keyFor): how many chats and tasks are unread. */
export const useUnread = create<{ byAgent: Record<string, number> }>(() => ({ byAgent: {} }));

export function setUnread(list: { project: string; agent: string }[], keyOf: (x: { project: string; agent: string }) => string | undefined) {
  const byAgent: Record<string, number> = {};
  for (const x of list) {
    const key = keyOf(x); // no desk in the office (e.g. Claude's built-in Explore): nobody to mark
    if (key) byAgent[key] = (byAgent[key] ?? 0) + 1;
  }
  useUnread.setState({ byAgent });
}
