#!/usr/bin/env node
// Get the latest My Office: `npm run update`.
// Only the engine changes (server, page, scripts, templates, defaults/). Your own files are not in git
// (office.json, office/, projects/, workspace/, designs/<yours>, .runtime/), so nothing of yours is overwritten.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const b = (s) => `\x1b[1m${s}\x1b[0m`, g = (s) => `\x1b[32m${s}\x1b[0m`, y = (s) => `\x1b[33m${s}\x1b[0m`, r = (s) => `\x1b[31m${s}\x1b[0m`;
const git = (...a) => spawnSync('git', a, { cwd: ROOT, encoding: 'utf8' });
const run = (cmd, args, cwd = ROOT) => {
  const x = spawnSync(cmd, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' });
  if (x.status !== 0) { console.error(r(`\n✖ "${cmd} ${args.join(' ')}" failed. Scroll up for the reason.\n`)); process.exit(1); }
};

console.log(`\n${b('🏢 My Office — update')}\n`);
if (!fs.existsSync(path.join(ROOT, '.git'))) { console.error(r('✖ This folder is not a git clone, so it cannot update itself. Clone the repo instead of downloading a ZIP.')); process.exit(1); }

// engine files you changed by hand would block the update: say which, do not touch them
const changed = git('status', '--porcelain', '--untracked-files=no').stdout.trimEnd();
if (changed) {
  console.error(y('These engine files were changed on this computer, so the update stops here (nothing was changed):\n'));
  console.error(changed.split('\n').map((l) => `    ${l.slice(3)}`).join('\n'));
  console.error(`\n  Your own office (agents, rules, rooms) is never in this list. To keep these edits, open a pull request;\n  to drop them: ${b('git stash')} (keeps a copy) and run ${b('npm run update')} again.\n`);
  process.exit(1);
}

const before = git('rev-parse', 'HEAD').stdout.trim();
run('git', ['pull', '--ff-only']);
const after = git('rev-parse', 'HEAD').stdout.trim();
if (before === after) { console.log(g('\n✓ Already up to date.\n')); process.exit(0); }
const files = git('diff', '--name-only', before, after).stdout.split('\n').filter(Boolean);
console.log(`\n${g('✓')} ${files.length} file(s) updated`);

if (files.some((f) => f === 'package-lock.json' || f === 'package.json')) run('npm', ['install']);
if (files.some((f) => f.startsWith('premium-app/package'))) run('npm', ['install'], path.join(ROOT, 'premium-app'));
if (files.some((f) => f.startsWith('premium-app/') || f.startsWith('web/') || f.startsWith('designs/'))) run('npm', ['run', 'build'], path.join(ROOT, 'premium-app'));
if (files.some((f) => f.startsWith('defaults/'))) {
  console.log(y('\nThe starting files in defaults/ changed (e.g. the Boss\'s default rules). Your copies were NOT changed.'));
  console.log(`  Compare if you like:  ${b('diff defaults/office/rehber.md office/rehber.md')}`);
}

// this folder's own background service (scripts/service.mjs names it after the folder)
const slug = path.basename(ROOT).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'office';
const service = process.platform === 'darwin' && fs.existsSync(path.join(os.homedir(), 'Library', 'LaunchAgents', `com.myoffice.${slug}.plist`));
console.log(`\n${g(b('Done!'))} ${service ? `Restart the office: ${b('npm run service:restart')}` : `Restart the office (${b('npm start')}) to use the new version.`}\n`);
