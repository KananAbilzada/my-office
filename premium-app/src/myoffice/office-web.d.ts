// My Office's own browser modules (../web), imported through the @office-web alias (vite.config.ts).
declare module '@office-web/tasks.js' {
  interface TaskPerson {
    name: string;
    role?: string;
    roomName?: string;
    attachCard(el: HTMLElement): void;
    say(text: string, kind?: string, ms?: number): void;
  }
  export function createTaskUI(opts: {
    findPerson: (project: string, agent: string) => TaskPerson | null;
    onAsks?: (asks: import('./asks').OpenAsk[]) => void;
    onHelpers?: (helpers: import('./helpers').LiveHelper[]) => void;
    onUnread?: (list: { project: string; agent: string }[]) => void;
  }): {
    openPanel(project: string, agent?: string): void;
    openAsk(id: string): void;
    openHelper(h: { project: string; agent: string; conv: string; id: string }): void;
    attach(files: File[], text?: string): Promise<void>;
    reattach(): void;
    handle(msg: unknown): void;
  };
}

declare module '@office-web/markdown.js' {
  export function renderMarkdown(text: string): string;
  export function markdownEl(text: string, cls?: string): HTMLElement;
}
