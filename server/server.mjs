// Starts the office and keeps it current:
//   1. prepare.mjs — new packages or a changed page (e.g. after `git pull`)? Installs and builds only that.
//   2. main.mjs    — the office server itself. Exit code 75 = "start me again" (Settings → ↻, or a `git pull`): back to 1.
// Both run as their own processes, so after an update they are read fresh from the disk.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
let child = null, stopping = false;
const run = (file) => new Promise((resolve) => {
  // the ipc channel tells main.mjs that it has a starter (it can restart) and when the starter is gone (it stops too)
  child = spawn(process.execPath, [path.join(DIR, file)], { cwd: path.dirname(DIR), stdio: ['inherit', 'inherit', 'inherit', 'ipc'] });
  child.on('error', (e) => { console.error(`✖ ${file}: ${e.message}`); resolve(1); });
  child.on('exit', (code) => resolve(code ?? 1));
});
// Ctrl+C or the launchd service: the server saves the chats first, then everything ends
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { stopping = true; child?.kill('SIGTERM'); });

let code;
do {
  await run('prepare.mjs'); // a failed install or build is only reported: the office opens with what it has
  code = stopping ? 0 : await run('main.mjs');
} while (code === 75 && !stopping);
process.exit(stopping ? 0 : code);
