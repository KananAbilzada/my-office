// Ofis serverini macOS-un arxa plan xidməti (launchd) kimi işlədir: Claude tətbiqi və ya terminal açıq olmasa da.
//
//   npm run service:install     quraşdırır və işə salır (kompüter açılanda özü başlayır, çöksə özü qalxır)
//   npm run service:restart     yenidən başladır (məs. server kodu dəyişəndən sonra)
//   npm run service:status      işləyirmi, son log sətirləri
//   npm run service:uninstall   xidməti silir (bu qovluqdakı fayllara toxunmur)
//
// Quraşdırma zamanı ~/Applications/<ofisin adı>.app da yaranır: klikləyəndə ofis brauzerdə açılır.
// Qovluq başqa yerə köçəndə və ya Node yenilənəndə `service:install`-u yenidən işlədin (yollar plist-ə yazılır).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT, RUNTIME, PORT } from '../server/lib.mjs';

// xidmətin adı qovluqdan gəlir: bir kompüterdə bir neçə ofis (məs. iki clone) bir-birinin üstünə yazılmır
const SLUG = path.basename(ROOT).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'office';
const LABEL = `com.myoffice.${SLUG}`;
const PLIST = path.join(os.homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`);
const LOG = path.join(RUNTIME, 'server.log');
const OFFICE_NAME = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'office.json'), 'utf8')).name; } catch { return ''; } })();
const APP = path.join(os.homedir(), 'Applications', `${String(OFFICE_NAME || 'Office').replace(/[/:\\]/g, '-')}.app`);
const DOMAIN = `gui/${process.getuid()}`;
const URL_ = `http://127.0.0.1:${PORT}`;
// Homebrew Node-un sabit yolu (/opt/homebrew/bin/node): Cellar-dakı versiyalı yol "brew upgrade"-dən sonra itir
const NODE = ['/opt/homebrew/bin/node', '/usr/local/bin/node'].find((p) => {
  try { return fs.realpathSync(p) === fs.realpathSync(process.execPath); } catch { return false; }
}) ?? process.execPath;

if (process.platform !== 'darwin') {
  console.error('Bu skript yalnız macOS üçündür. Linux/VPS-də systemd və ya pm2 istifadə edin.');
  process.exit(1);
}

const launchctl = (...args) => {
  try { return execFileSync('launchctl', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { return null; }
};
const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Agentlər Bash ilə git, npm, xcodebuild və s. işlədir: launchd-nin qısa PATH-ı bəs etmir, ona görə
// quraşdıran anda olan PATH saxlanılır (Homebrew yolları mütləq daxil edilir).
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

// Kiçik tətbiq: Dock-a və ya Launchpad-a qoymaq olar, klik → ofis brauzerdə açılır
function makeApp() {
  try {
    fs.mkdirSync(path.dirname(APP), { recursive: true });
    fs.rmSync(APP, { recursive: true, force: true });
    execFileSync('osacompile', ['-o', APP, '-e', `open location "${URL_}"`], { stdio: 'ignore' });
    return true;
  } catch { return false; }
}

const loaded = () => launchctl('print', `${DOMAIN}/${LABEL}`) !== null;
const tail = (n = 8) => { try { return fs.readFileSync(LOG, 'utf8').trimEnd().split('\n').slice(-n).join('\n'); } catch { return '(log hələ yoxdur)'; } };

function portBusy() {
  try { return execFileSync('lsof', ['-nP', `-iTCP:${PORT}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8' }).trim(); } catch { return ''; }
}

const cmd = process.argv[2] || 'status';
switch (cmd) {
  case 'install': {
    if (loaded()) launchctl('bootout', `${DOMAIN}/${LABEL}`);
    const busy = portBusy();
    if (busy) {
      console.error(`✖ ${PORT} portu artıq məşğuldur (PID ${busy.split('\n').join(', ')}). Əvvəl o serveri dayandırın (terminalda Ctrl+C və ya: kill ${busy.split('\n')[0]}).`);
      process.exit(1);
    }
    fs.mkdirSync(RUNTIME, { recursive: true, mode: 0o700 });
    fs.mkdirSync(path.dirname(PLIST), { recursive: true });
    fs.writeFileSync(PLIST, plist(), { mode: 0o644 });
    if (launchctl('bootstrap', DOMAIN, PLIST) === null && !loaded()) {
      console.error('✖ launchctl xidməti yükləyə bilmədi. Bax: ' + PLIST);
      process.exit(1);
    }
    const app = makeApp();
    console.log(`✓ Ofis xidmət kimi işləyir: ${URL_}`);
    console.log('  Kompüter açılanda özü başlayır, çöksə 10 san. sonra özü qalxır. Claude tətbiqi lazım deyil.');
    console.log(`  Log: ${LOG}`);
    if (app) console.log(`  Qısayol: ${APP} (Dock-a sürüşdürə bilərsiniz)`);
    break;
  }
  case 'restart':
    if (!loaded()) { console.error('Xidmət quraşdırılmayıb: npm run service:install'); process.exit(1); }
    launchctl('kickstart', '-k', `${DOMAIN}/${LABEL}`);
    console.log(`✓ Yenidən başladı: ${URL_}`);
    break;
  case 'uninstall':
    launchctl('bootout', `${DOMAIN}/${LABEL}`);
    fs.rmSync(PLIST, { force: true });
    fs.rmSync(APP, { recursive: true, force: true });
    console.log('✓ Xidmət silindi. İndi server yalnız `npm start` ilə işləyir.');
    break;
  case 'status': {
    const info = launchctl('print', `${DOMAIN}/${LABEL}`);
    if (!info) { console.log('Xidmət quraşdırılmayıb (npm run service:install).'); break; }
    const pid = /\bpid = (\d+)/.exec(info)?.[1];
    const exit = /last exit code = (.+)/.exec(info)?.[1];
    console.log(pid ? `● İşləyir (PID ${pid}): ${URL_}` : `○ Dayanıb${exit ? ` (son çıxış: ${exit})` : ''}`);
    console.log('--- son log ---\n' + tail());
    break;
  }
  default:
    console.error('İstifadə: node scripts/service.mjs install | restart | status | uninstall');
    process.exit(1);
}
