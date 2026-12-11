// My Office: task papers. The Rəhbər's tasks start at once (the server does not wait for the page). When a worker
// asks a teammate (ask_teammate), the asker walks the paper to that teammate's desk and tells the server it was
// delivered; only then does the teammate's session start.
import { useOffice } from '../store/useOffice';
import { uid } from '../core/types';
import { keyFor, LEAD, personOf } from './config';

export interface Delivery { id: string; key: string; title: string; from?: string }

/** Papers waiting to be carried, oldest first. The courier takes deliveries[0]. */
export const deliveries: Delivery[] = [];

/** A worker's own requests to a teammate (ask_teammate): the asker walks the paper over. */
export const errands: Delivery[] = [];
const errandListeners = new Set<() => void>();
const errandsChanged = () => errandListeners.forEach((f) => f());
export const onErrands = (f: () => void) => { errandListeners.add(f); return () => { errandListeners.delete(f); }; };
/** The paper this person is carrying (or about to carry) right now. */
export const errandOf = (key: string) => errands.find((e) => e.from === key);

function add(h: { id: string; project: string; agent: string; title: string; from?: string }, announce: boolean) {
  if (deliveries.some((d) => d.id === h.id) || errands.some((d) => d.id === h.id)) return;
  const key = keyFor(h.project, h.agent);
  if (!personOf(key)) return; // nobody to carry it to: the server's timeout starts the task
  const from = h.from ? keyFor(h.project, h.from) : undefined;
  if (from && from !== LEAD) {
    const d = { id: h.id, key, title: h.title, from };
    if (!personOf(from)) { delivered(d); return; } // the asker is not in the office: hand it over at once
    errands.push(d);
    errandsChanged();
    if (announce) {
      useOffice.getState().dispatch({ type: 'message', message: { id: uid('msg'), ts: Date.now(), from, to: key, text: `🙋 ${personOf(key)!.name}: ${h.title}`, channel: 'team' } });
    }
    return;
  }
  deliveries.push({ id: h.id, key, title: h.title });
  if (announce) {
    useOffice.getState().dispatch({ type: 'message', message: { id: uid('msg'), ts: Date.now(), from: LEAD, to: key, text: `📄 ${personOf(key)!.name}: ${h.title}`, channel: 'team' } });
  }
}

/** Messages from the server's /events stream. */
export function handleServerMessage(m: { type: string; [k: string]: unknown }) {
  if (m.type === 'handoff') add(m as never, true);
  else if (m.type === 'snapshot') for (const h of (m.handoffs as never[]) ?? []) add(h, false);
  else if (m.type === 'handoff-done') {
    // delivered (by this page, another tab or the server's timeout): drop it unless the courier holds it right now
    const i = deliveries.findIndex((d) => d.id === m.id);
    if (i > 0) deliveries.splice(i, 1);
    // a worker's own paper: once it is delivered anywhere, they stop carrying it and go back
    const j = errands.findIndex((d) => d.id === m.id);
    if (j >= 0) { errands.splice(j, 1); errandsChanged(); }
  }
}

/** For trying the courier from the browser console without starting any work:
 *  __myOfficeHandoff({ type: 'handoff', id: 'test-1', project: 'demo', agent: 'frontend', title: 'Test' })
 *  (the server ignores an id it did not issue, so no session starts). */
(globalThis as Record<string, unknown>).__myOfficeHandoff = handleServerMessage;

/** The courier reached the worker: start the task, take the paper off the queue. */
export function delivered(d: Delivery) {
  const i = deliveries.indexOf(d);
  if (i >= 0) deliveries.splice(i, 1);
  const j = errands.indexOf(d);
  if (j >= 0) { errands.splice(j, 1); errandsChanged(); }
  fetch('/api/handoff/delivered', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-office-ui': '1' },
    body: JSON.stringify({ id: d.id }),
  }).catch(() => { /* the server's timeout starts it anyway */ });
}
