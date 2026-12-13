/**
 * The page's one live connection to the My Office server (/events).
 * A browser keeps at most 6 connections per address over HTTP/1.1, shared by all tabs, and a live stream holds one
 * for as long as the tab is open. With a stream per feature, three open tabs used them all up and messages sent
 * from the task panel waited forever. So: every feature listens here, never through its own EventSource.
 */
type Listener = {
  onMessage: (data: any) => void;
  onStatus?: (s: 'open' | 'error') => void;
};

const listeners = new Set<Listener>();
let es: EventSource | null = null;
let opening: ReturnType<typeof setTimeout> | null = null;

function open() {
  opening = null;
  es?.close();
  es = new EventSource('/events');
  es.onopen = () => listeners.forEach((l) => l.onStatus?.('open'));
  es.onerror = () => listeners.forEach((l) => l.onStatus?.('error'));
  es.onmessage = (e) => {
    let data: unknown;
    try { data = JSON.parse(e.data); } catch { return; }
    // one listener's error must not stop the others
    for (const l of [...listeners]) { try { l.onMessage(data); } catch (err) { console.error(err); } }
  };
}

/** Listen to the server. A new listener gets the server's snapshot too: the connection is (re)opened once for
 *  everyone who joins in the same moment. Returns the function that stops listening. */
export function listenToServer(l: Listener): () => void {
  listeners.add(l);
  opening ??= setTimeout(open, 0);
  return () => {
    listeners.delete(l);
    if (listeners.size) return;
    if (opening) { clearTimeout(opening); opening = null; }
    es?.close();
    es = null;
  };
}
