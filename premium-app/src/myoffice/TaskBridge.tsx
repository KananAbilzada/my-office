// My Office: clicking a person in the premium office opens My Office's own task panel (web/tasks.js):
// the task goes straight to that agent (its own Claude session), the Boss hands work out to the team,
// and permission/question cards show over the asking person's head.
import { useEffect } from 'react';
import { listenToServer } from '../core/serverStream';
import { createTaskUI } from '@office-web/tasks.js';
import './tasks.css';
import { useOffice } from '../store/useOffice';
import { uid } from '../core/types';
import { keyFor, LEAD, office, personOf } from './config';
import { handleServerMessage } from './handoff';
import { setAsks, type OpenAsk } from './asks';
import { setUnread } from './unread';
import { setHelpers, type LiveHelper } from './helpers';

/** Card containers over each person's head (Agents.tsx registers them). */
export const cardHosts = new Map<string, HTMLElement>();

const MARKUP = `
<aside id="taskPanel" class="task-panel" hidden>
  <header class="tp-head">
    <div><b id="tpRoom"></b><small id="tpState"></small></div>
    <button id="tpClose" class="tp-icon" title="Close">✕</button>
  </header>
  <div class="tp-tools">
    <select id="tpMode" title="When Claude should ask">
      <option value="default">Ask first (normal)</option>
      <option value="acceptEdits">Accept edits on its own</option>
      <option value="auto">Auto (asks when risky)</option>
      <option value="plan">Plan only</option>
    </select>
    <button id="tpFast" type="button" class="tp-ibtn tp-fast" aria-pressed="false" aria-label="Fast mode" title="Fast mode: faster replies (costs more)"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13 2 4 14h7l-1 8 9-12h-7z"/></svg></button>
    <button id="tpReset" type="button" class="tp-ibtn" aria-label="New chat" title="New chat. Old chats are not deleted: they stay in the list above, and you can go back and continue them."><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg></button>
    <button id="tpStop" type="button" class="tp-ibtn danger" aria-label="Stop" hidden><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg></button>
  </div>
  <div id="tpConvs" class="tp-convs" hidden></div>
  <div class="tp-tabs">
    <button type="button" data-tab="chat" class="on">Chat</button>
    <button type="button" data-tab="history">Tasks <span id="tpHistCount"></span></button>
  </div>
  <div id="tpAsks" class="tp-asks"></div>
  <ol id="tpChat" class="tp-chat"></ol>
  <ol id="tpHistory" class="tp-history" hidden></ol>
  <form id="tpForm" class="tp-form">
    <textarea id="tpInput" rows="3"></textarea>
    <button id="tpSend" type="submit">Send</button>
  </form>
  <p class="tp-note">Tasks run in the project's own folder. A worker can have several chats running at once; if they change the same file, Claude sees the change and reads the file again.</p>
</aside>`;

/** The Boss belongs to no project: his conversation is the office's own ("office:main" on the server).
 *  He picks the project and the worker himself; the worker starts at once. */
const OFFICE = 'office';
function findPerson(project: string, agent: string) {
  const key = keyFor(project, agent);
  const p = personOf(key);
  if (!p) return null;
  return {
    name: p.name,
    role: p.role,
    roomName: key === LEAD ? office().name : p.roomName,
    attachCard(el: HTMLElement) { cardHosts.get(key)?.append(el); },
    /** fly to this person and select them (the task panel itself is opened by tasks.js) */
    open() { useOffice.getState().select(key); },
    say(text: string, _kind?: string, _ms?: number, extra?: { ask?: string }) {
      useOffice.getState().dispatch({ type: 'message', message: { id: uid('msg'), ts: Date.now(), from: key, to: 'user', text, channel: 'team', ask: extra?.ask } });
    },
  };
}

/** The person's key, if they have a desk in the office. */
function personKey(project: string, agent: string) {
  const key = keyFor(project, agent);
  return personOf(key) ? key : undefined;
}

/** The person marked as waiting: the asker, or the owner of the chat when the asker has no desk (a sub-agent). */
const askerKey = (a: OpenAsk) => personKey(a.project, a.agent) ?? personKey(a.project, a.owner);

let ui: ReturnType<typeof createTaskUI> | null = null;
/** Opens the chat where this request waits for an answer. */
export const openAsk = (id: string) => ui?.openAsk(id);
/** Opens a helper's live chat in its worker's panel. */
export const openHelper = (h: LiveHelper) => ui?.openHelper(h);
let reattachTimer: ReturnType<typeof setTimeout> | undefined;
/** A person's card host appeared (or moved): put any open cards back over their head. */
export function cardsChanged() {
  clearTimeout(reattachTimer);
  reattachTimer = setTimeout(() => ui?.reattach(), 50);
}

export function openTasks(key: string) {
  const p = personOf(key);
  if (!p || !ui) return;
  if (key === LEAD) ui.openPanel(OFFICE, 'main');
  else ui.openPanel(p.project, p.agent);
}

/** A general task for the Boss: he decides who in the team does it. Opens his panel so the answer shows. */
export async function sendToLead(prompt: string) {
  const r = await fetch('/api/task', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-office-ui': '1' },
    body: JSON.stringify({ project: OFFICE, agent: 'main', prompt }), // no mode: the Boss's chat keeps its own
  });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `Error ${r.status}`);
  openTasks(LEAD);
}

/** An image pasted into the Boss box: his panel opens with the image (and the typed text) ready to send. */
export function pasteToLead(files: File[], text: string) {
  openTasks(LEAD);
  return ui?.attach(files, text);
}

export function TaskBridge() {
  useEffect(() => {
    const holder = document.createElement('div');
    holder.innerHTML = MARKUP.trim();
    const panel = holder.firstElementChild as HTMLElement;
    document.body.append(panel);
    ui = createTaskUI({ findPerson, onAsks: (list) => setAsks(list, askerKey), onHelpers: (list) => setHelpers(list, (h) => personKey(h.project, h.agent), (h) => (h.kind ? personKey(h.project, h.kind) : undefined)), onUnread: (list) => setUnread(list, (x) => personKey(x.project, x.agent)) });
    // closing our panel also clears the selection in the 3D office
    panel.querySelector('#tpClose')?.addEventListener('click', () => useOffice.getState().select(null));
    const stop = listenToServer({ onMessage: (m) => { handleServerMessage(m); ui?.handle(m); } });
    const unsub = useOffice.subscribe((s, prev) => {
      if (s.selectedId && s.selectedId !== prev.selectedId) openTasks(s.selectedId);
    });
    return () => { stop(); unsub(); panel.remove(); ui = null; };
  }, []);
  return null;
}
