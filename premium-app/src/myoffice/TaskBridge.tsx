// My Office: clicking a person in the premium office opens My Office's own task panel (web/tasks.js):
// the task goes straight to that agent (its own Claude session), the Rəhbər hands work out to the team,
// and permission/question cards show over the asking person's head.
import { useEffect } from 'react';
import { createTaskUI } from '@office-web/tasks.js';
import './tasks.css';
import { useOffice } from '../store/useOffice';
import { uid } from '../core/types';
import { keyFor, LEAD, office, personOf } from './config';
import { handleServerMessage } from './handoff';

/** Card containers over each person's head (Agents.tsx registers them). */
export const cardHosts = new Map<string, HTMLElement>();

const MARKUP = `
<aside id="taskPanel" class="task-panel" hidden>
  <header class="tp-head">
    <div><b id="tpRoom"></b><small id="tpState"></small></div>
    <button id="tpClose" class="tp-icon" title="Bağla">✕</button>
  </header>
  <div class="tp-tools">
    <select id="tpMode" title="Claude nə vaxt soruşsun">
      <option value="default">Soruşsun (normal)</option>
      <option value="acceptEdits">Redaktələri özü qəbul etsin</option>
      <option value="auto">Avtomatik (riskli olanda soruşur)</option>
      <option value="plan">Yalnız plan qursun</option>
    </select>
    <button id="tpFast" type="button" class="tp-ibtn tp-fast" aria-pressed="false" aria-label="Fast mode" title="Fast mode: daha sürətli cavab (bahalıdır)"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13 2 4 14h7l-1 8 9-12h-7z"/></svg></button>
    <button id="tpReset" type="button" class="tp-ibtn" aria-label="Yeni söhbət" title="Yeni söhbət. Köhnə söhbətlər silinmir: yuxarıdakı siyahıda qalır, onlara qayıdıb davam etmək olar."><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg></button>
    <button id="tpStop" type="button" class="tp-ibtn danger" aria-label="Dayandır" hidden><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg></button>
  </div>
  <div id="tpConvs" class="tp-convs" hidden></div>
  <div class="tp-tabs">
    <button type="button" data-tab="chat" class="on">Söhbət</button>
    <button type="button" data-tab="history">Tapşırıqlar <span id="tpHistCount"></span></button>
  </div>
  <div id="tpAsks" class="tp-asks"></div>
  <ol id="tpChat" class="tp-chat"></ol>
  <ol id="tpHistory" class="tp-history" hidden></ol>
  <form id="tpForm" class="tp-form">
    <textarea id="tpInput" rows="3"></textarea>
    <button id="tpSend" type="submit">Göndər</button>
  </form>
  <p class="tp-note">Tapşırıq layihənin öz qovluğunda icra olunur. Bir işçinin bir neçə söhbəti eyni vaxtda işləyə bilər; eyni faylı dəyişsələr, Claude faylın dəyişdiyini görüb yenidən oxuyur.</p>
</aside>`;

/** The Rəhbər belongs to no project: his conversation is the office's own ("office:main" on the server).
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

let ui: ReturnType<typeof createTaskUI> | null = null;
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

/** A general task for the Rəhbər: he decides who in the team does it. Opens his panel so the answer shows. */
export async function sendToLead(prompt: string) {
  const r = await fetch('/api/task', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-office-ui': '1' },
    body: JSON.stringify({ project: OFFICE, agent: 'main', prompt, mode: localStorage.getItem('office-mode') || 'default' }),
  });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `Xəta ${r.status}`);
  openTasks(LEAD);
}

/** An image pasted into the Rəhbər box: his panel opens with the image (and the typed text) ready to send. */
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
    ui = createTaskUI({ findPerson });
    // closing our panel also clears the selection in the 3D office
    panel.querySelector('#tpClose')?.addEventListener('click', () => useOffice.getState().select(null));
    const es = new EventSource('/events');
    es.onmessage = (e) => {
      try {
        const m = JSON.parse(e.data);
        handleServerMessage(m);
        ui?.handle(m);
      } catch { /* ignore */ }
    };
    const unsub = useOffice.subscribe((s, prev) => {
      if (s.selectedId && s.selectedId !== prev.selectedId) openTasks(s.selectedId);
    });
    return () => { es.close(); unsub(); panel.remove(); ui = null; };
  }, []);
  return null;
}
