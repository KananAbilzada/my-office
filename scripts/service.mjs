// Runs the office server as a macOS background service (launchd), even when no Claude app or terminal is open.
//
//   npm run service:install     installs and starts it (starts by itself when the computer starts, restarts itself if it crashes)
//   npm run service:restart     restarts it (e.g. after the server code changes)
//   npm run service:status      is it running, last log lines
//   npm run service:uninstall   removes the service (does not touch the files in this folder)
//
// Installing also creates ~/Applications/<office name>.app: click it to open the office in the browser.
// Run `service:install` again after moving the folder or updating Node (the paths are written into the plist).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT, RUNTIME, PORT } from '../server/lib.mjs';

// the service name comes from the folder: several offices on one computer (e.g. two clones) do not overwrite each other
const SLUG = path.basename(ROOT).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'office';
const LABEL = `com.myoffice.${SLUG}`;
const PLIST = path.join(os.homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`);
const LOG = path.join(RUNTIME, 'server.log');
const OFFICE_NAME = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'office.json'), 'utf8')).name; } catch { return ''; } })();
const APP = path.join(os.homedir(), 'Applications', `${String(OFFICE_NAME || 'Office').replace(/[/:\\]/g, '-')}.app`);
const DOMAIN = `gui/${process.getuid()}`;
const URL_ = `http://127.0.0.1:${PORT}`;
// Homebrew Node's stable path (/opt/homebrew/bin/node): the versioned Cellar path disappears after "brew upgrade"
const NODE = ['/opt/homebrew/bin/node', '/usr/local/bin/node'].find((p) => {
  try { return fs.realpathSync(p) === fs.realpathSync(process.execPath); } catch { return false; }
}) ?? process.execPath;

if (process.platform !== 'darwin') {
  console.error('This script is for macOS only. On Linux/VPS use systemd or pm2.');
  process.exit(1);
}

const launchctl = (...args) => {
  try { return execFileSync('launchctl', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { return null; }
};
const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Agents run git, npm, xcodebuild etc. through Bash: launchd's short PATH is not enough, so
// the PATH at install time is kept (Homebrew paths are always included).
function servicePath() {
  const parts = (process.env.PATH || '').split(':').filter(Boolean);
  for (const p of [path.dirname(NODE), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin']) {
    if (!parts.includes(p)) parts.push(p);
  }
  return parts.join(':');
}

function plist() {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xml(NODE)}</string>
    <string>${xml(path.join(ROOT, 'server', 'server.mjs'))}</string>
  </array>
  <key>WorkingDirectory</key><string>${xml(ROOT)}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>${xml(servicePath())}</string>
    <key>HOME</key><string>${xml(os.homedir())}</string>
    <key>LANG</key><string>en_US.UTF-8</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>${xml(LOG)}</string>
  <key>StandardErrorPath</key><string>${xml(LOG)}</string>
</dict>
</plist>
`;
}

// A small app you can put in the Dock or Launchpad: click → the office opens in the browser
function makeApp() {
  try {
    fs.mkdirSync(path.dirname(APP), { recursive: true });
    fs.rmSync(APP, { recursive: true, force: true });
    execFileSync('osacompile', ['-o', APP, '-e', `open location "${URL_}"`], { stdio: 'ignore' });
    return true;
  } catch { return false; }
}

const loaded = () => launchctl('print', `${DOMAIN}/${LABEL}`) !== null;
const tail = (n = 8) => { try { return fs.readFileSync(LOG, 'utf8').trimEnd().split('\n').slice(-n).join('\n'); } catch { return '(no log yet)'; } };

function portBusy() {
  try { return execFileSync('lsof', ['-nP', `-iTCP:${PORT}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8' }).trim(); } catch { return ''; }
}

const cmd = process.argv[2] || 'status';
switch (cmd) {
  case 'install': {
    if (loaded()) launchctl('bootout', `${DOMAIN}/${LABEL}`);
    const busy = portBusy();
    if (busy) {
      console.error(`✖ Port ${PORT} is already in use (PID ${busy.split('\n').join(', ')}). Stop that server first (Ctrl+C in its terminal, or: kill ${busy.split('\n')[0]}).`);
      process.exit(1);
    }
    fs.mkdirSync(RUNTIME, { recursive: true, mode: 0o700 });
    fs.mkdirSync(path.dirname(PLIST), { recursive: true });
    fs.writeFileSync(PLIST, plist(), { mode: 0o644 });
    if (launchctl('bootstrap', DOMAIN, PLIST) === null && !loaded()) {
      console.error('✖ launchctl could not load the service. See: ' + PLIST);
      process.exit(1);
    }
    const app = makeApp();
    console.log(`✓ The office runs as a service: ${URL_}`);
    console.log('  It starts by itself when the computer starts and restarts 10 s after a crash. No Claude app needed.');
    console.log(`  Log: ${LOG}`);
    if (app) console.log(`  Shortcut: ${APP} (you can drag it to the Dock)`);
    break;
  }
  case 'restart':
    if (!loaded()) { console.error('The service is not installed: npm run service:install'); process.exit(1); }
    launchctl('kickstart', '-k', `${DOMAIN}/${LABEL}`);
    console.log(`✓ Restarted: ${URL_}`);
    break;
  case 'uninstall':
    launchctl('bootout', `${DOMAIN}/${LABEL}`);
    fs.rmSync(PLIST, { force: true });
    fs.rmSync(APP, { recursive: true, force: true });
    console.log('✓ Service removed. The server now runs only with `npm start`.');
    break;
  case 'status': {
    const info = launchctl('print', `${DOMAIN}/${LABEL}`);
    if (!info) { console.log('The service is not installed (npm run service:install).'); break; }
    const pid = /\bpid = (\d+)/.exec(info)?.[1];
    const exit = /last exit code = (.+)/.exec(info)?.[1];
    console.log(pid ? `● Running (PID ${pid}): ${URL_}` : `○ Stopped${exit ? ` (last exit: ${exit})` : ''}`);
    console.log('--- son log ---\n' + tail());
    break;
  }
  default:
    console.error('Usage: node scripts/service.mjs install | restart | status | uninstall');
    process.exit(1);
}
