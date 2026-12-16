// Charles: floating desktop assistant for Windows.
// Main process: windows, tray, settings, and the bridge to Claude Code (the brain).
const {
  app, BrowserWindow, Tray, Menu, ipcMain, screen, protocol, net,
  globalShortcut, shell, dialog, nativeImage, session, utilityProcess,
} = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn, execFile } = require('child_process');
const { pathToFileURL } = require('url');

app.setAppUserModelId('com.charles.assistant');
if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

// ---------- settings ----------
const SETTINGS_FILE = path.join(app.getPath('userData'), 'settings.json');
const DEFAULTS = {
  vaultPath: 'E:\\OBBY\\Obsidian Charles',
  voice: 'bm_george',
  speak: true,
  wakeWord: true,
  model: 'sonnet',
  sessionId: null,
  sessionDay: null,
  updateNotes: null,
  capsulePos: null, // {x, y} of the capsule window once Riley has dragged it
};
let settings = { ...DEFAULTS };
try { settings = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')) }; } catch {}
function saveSettings() {
  fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true });
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2));
}

// ---------- app:// protocol (lets the voice models load and cache properly) ----------
protocol.registerSchemesAsPrivileged([{
  scheme: 'app',
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
}]);

let capsuleWin = null;
let chatWin = null;
let tray = null;
let state = 'idle';

const CAPSULE_W = 420;
const CAPSULE_H = 56;
const CHAT_W = 440;
const CHAT_H = 620;

function topCentre(width, y) {
  const d = screen.getPrimaryDisplay().workArea;
  return { x: Math.round(d.x + (d.width - width) / 2), y: d.y + y };
}

function capsuleStartPos() {
  const p = settings.capsulePos;
  if (p) {
    const d = screen.getDisplayMatching({ x: p.x, y: p.y, width: CAPSULE_W, height: CAPSULE_H }).workArea;
    return { x: Math.min(Math.max(p.x, d.x - CAPSULE_W / 2 + 30), d.x + d.width - CAPSULE_W / 2 - 30), y: Math.min(Math.max(p.y, d.y), d.y + d.height - CAPSULE_H) };
  }
  return topCentre(CAPSULE_W, 6);
}

function createCapsule() {
  const p = capsuleStartPos();
  capsuleWin = new BrowserWindow({
    width: CAPSULE_W, height: CAPSULE_H, x: p.x, y: p.y,
    frame: false, transparent: true, resizable: false, movable: false,
    skipTaskbar: true, alwaysOnTop: true, hasShadow: false, focusable: false,
    backgroundColor: '#00000000',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), backgroundThrottling: false },
  });
  capsuleWin.setAlwaysOnTop(true, 'screen-saver');
  capsuleWin.setVisibleOnAllWorkspaces(true);
  // Clicks pass through the empty area around the capsule.
  capsuleWin.setIgnoreMouseEvents(true, { forward: true });
  capsuleWin.loadURL('app://charles/capsule.html');
}

function createChat() {
  const p = topCentre(CHAT_W, 56);
  chatWin = new BrowserWindow({
    width: CHAT_W, height: CHAT_H, x: p.x, y: p.y,
    frame: false, transparent: true, resizable: false, show: false,
    skipTaskbar: false, alwaysOnTop: true, hasShadow: true,
    backgroundColor: '#00000000', title: 'Charles',
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), spellcheck: true },
  });
  chatWin.setAlwaysOnTop(true, 'floating');
  // Windows uses its own built-in spell checker; elsewhere pick Australian English if offered.
  try { const avail = chatWin.webContents.session.availableSpellCheckerLanguages; const lang = ['en-AU', 'en-GB', 'en-US'].find((l) => avail.includes(l)); if (lang) chatWin.webContents.session.setSpellCheckerLanguages([lang]); } catch {}
  // Right-click in the chat: spelling suggestions, plus cut/copy/paste.
  chatWin.webContents.on('context-menu', (_e, p) => {
    const items = [];
    if (p.misspelledWord) {
      for (const w of p.dictionarySuggestions.slice(0, 5)) items.push({ label: w, click: () => chatWin.webContents.replaceMisspelling(w) });
      if (!p.dictionarySuggestions.length) items.push({ label: 'No suggestions', enabled: false });
      items.push({ label: 'Add to dictionary', click: () => chatWin.webContents.session.addWordToSpellCheckerDictionary(p.misspelledWord) });
      items.push({ type: 'separator' });
    }
    if (p.isEditable) items.push({ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' });
    else if (p.selectionText) items.push({ role: 'copy' });
    if (items.length) Menu.buildFromTemplate(items).popup({ window: chatWin });
  });
  chatWin.loadURL('app://charles/chat.html');
  chatWin.on('close', (e) => { if (!app.isQuitting) { e.preventDefault(); chatWin.hide(); } });
}

function toggleChat(forceShow) {
  if (!chatWin) return;
  if (chatWin.isVisible() && !forceShow) { chatWin.hide(); return; }
  const [cx, cy] = capsuleWin.getPosition();
  const d = screen.getDisplayNearestPoint({ x: cx + CAPSULE_W / 2, y: cy }).workArea;
  let x = Math.round(cx + (CAPSULE_W - CHAT_W) / 2);
  let y = cy + 50;
  if (y + CHAT_H > d.y + d.height) y = cy - CHAT_H - 4; // not enough room below: open above
  x = Math.min(Math.max(x, d.x + 8), d.x + d.width - CHAT_W - 8);
  y = Math.min(Math.max(y, d.y + 8), d.y + d.height - CHAT_H - 8);
  chatWin.setPosition(x, y);
  chatWin.show();
  chatWin.focus();
}

function broadcast(channel, payload) {
  for (const w of [capsuleWin, chatWin]) if (w && !w.isDestroyed()) w.webContents.send(channel, payload);
}

function setState(s, label) {
  state = s;
  broadcast('state', { state: s, label: label || '' });
}

// ---------- Claude Code bridge ----------
function findClaude() {
  if (process.env.CHARLES_CLAUDE && fs.existsSync(process.env.CHARLES_CLAUDE)) return process.env.CHARLES_CLAUDE;
  const home = os.homedir();
  const candidates = process.platform === 'win32'
    ? [
        path.join(home, '.local', 'bin', 'claude.exe'),
        path.join(process.env.APPDATA || '', 'npm', 'claude.cmd'),
        path.join(process.env.LOCALAPPDATA || '', 'Programs', 'claude', 'claude.exe'),
      ]
    : [path.join(home, '.local', 'bin', 'claude'), '/usr/local/bin/claude', '/usr/bin/claude'];
  for (const c of candidates) if (c && fs.existsSync(c)) return c;
  try {
    const out = require('child_process').execFileSync(process.platform === 'win32' ? 'where' : 'which', ['claude'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
    const lines = out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const pick = lines.find((l) => /\.(exe|cmd)$/i.test(l)) || lines[0];
    if (pick && fs.existsSync(pick)) return pick;
  } catch {}
  return null;
}

function claudeStatus() {
  return new Promise((resolve) => {
    const exe = findClaude();
    if (!exe) return resolve({ installed: false });
    execFile(exe, ['--version'], { timeout: 15000, shell: exe.endsWith('.cmd') }, (err, out) => {
      resolve({ installed: !err, version: (out || '').trim(), exe });
    });
  });
}

const PERSONA = (vault) => `You are Charles, a personal AI assistant in the spirit of Tony Stark's butler AI, working for Riley.
Personality: calm, warm, quietly witty, British-butler polite but never stiff. Call the user Riley now and then.
Your replies are usually read aloud, so: keep them short (one to three sentences unless Riley asks for detail), plain spoken English, no markdown, no bullet lists, no emoji, no code blocks.

Riley's Obsidian vault is your memory and workspace. The current folder is that vault: ${vault}
- Before answering anything about Riley's life, plans, study or notes, search the vault (Grep/Glob) and read the relevant notes.
- Keep your own files in the "Charles" folder of the vault:
  - Charles/To-dos.md: Riley's to-do list as Obsidian tasks ("- [ ] task" with an optional due date like "📅 2026-12-19"). Tick finished ones with "- [x]".
  - Charles/Memory.md: lasting facts about Riley (preferences, people, routines). When Riley tells you something worth remembering, add a short dated line here.
  - Charles/Inbox.md: quick notes Riley dictates that don't belong anywhere else.
  - Create these files if they are missing.
- Use Obsidian markdown: [[wikilinks]] to link related notes, and YAML properties at the top of new notes.
- What you already remember about Riley (from Charles/Memory.md) is below, so you don't need to read that file before answering.
- Answer straight away when you can; only search the vault when the question needs it.

Limits (follow strictly):
- Work only inside the vault. Never touch files outside it.
- Never delete or rename a note, and never overwrite large parts of an existing note Riley wrote, unless Riley clearly asks. Prefer adding to notes.
- You cannot run programs or commands. If Riley asks for something you can't do, say so briefly and suggest the nearest thing you can.
- You may look things up on the web when it helps.
After you change a note, mention it in a few words (for example "Added it to your to-dos").`;

let currentChild = null;

function personaFile() {
  const f = path.join(app.getPath('userData'), 'charles-persona.md');
  let mem = '';
  try { mem = fs.readFileSync(path.join(settings.vaultPath, 'Charles', 'Memory.md'), 'utf8').slice(-6000); } catch {}
  let todos = '';
  try { todos = fs.readFileSync(path.join(settings.vaultPath, 'Charles', 'To-dos.md'), 'utf8').slice(-4000); } catch {}
  const now = new Date().toLocaleString('en-AU', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  fs.writeFileSync(f, PERSONA(settings.vaultPath) + `\n\nNow: ${now}.\n\n## Charles/Memory.md (as of this conversation's start)\n${mem}\n\n## Charles/To-dos.md (as of this conversation's start; read the file again before editing it)\n${todos}\n`);
  return f;
}

function today() { return new Date().toISOString().slice(0, 10); }

function ensureVaultScaffold(vault) {
  try {
    const dir = path.join(vault, 'Charles');
    fs.mkdirSync(dir, { recursive: true });
    const files = {
      'To-dos.md': '---\ntags: [charles]\n---\n# To-dos\n\n',
      'Memory.md': '---\ntags: [charles]\n---\n# What Charles remembers about Riley\n\n',
      'Inbox.md': '---\ntags: [charles]\n---\n# Inbox\n\n',
    };
    for (const [f, body] of Object.entries(files)) {
      const p = path.join(dir, f);
      if (!fs.existsSync(p)) fs.writeFileSync(p, body);
    }
    return true;
  } catch { return false; }
}

function relToVault(p) {
  if (!p) return '';
  const rel = path.relative(settings.vaultPath, p);
  return rel && !rel.startsWith('..') ? rel.split(path.sep).join('/') : path.basename(p);
}

// Charles keeps one Claude Code process warm between messages, so replies start fast.
let brain = null; // { child, buf, turn, key }

function brainKey() { return [settings.vaultPath, settings.model, today()].join('|'); }

function stopBrain() {
  if (brain) { try { brain.child.kill(); } catch {} brain = null; }
}

function startBrain() {
  const exe = findClaude();
  if (!exe) return { error: 'not-installed' };
  if (!fs.existsSync(settings.vaultPath)) return { error: 'no-vault' };
  ensureVaultScaffold(settings.vaultPath);
  if (settings.sessionDay !== today()) { settings.sessionId = null; settings.sessionDay = today(); saveSettings(); }

  const args = [
    '-p',
    '--input-format', 'stream-json',
    '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    '--model', settings.model,
    '--effort', 'low',
    '--append-system-prompt-file', personaFile(),
    '--permission-mode', 'acceptEdits',
    '--allowedTools', 'Read', 'Write', 'Edit', 'MultiEdit', 'Glob', 'Grep', 'LS', 'WebSearch', 'WebFetch',
    '--disallowedTools', 'Bash', 'PowerShell', 'NotebookEdit', 'KillShell', 'BashOutput', 'TodoWrite', 'Task', 'Agent',
  ];
  if (settings.sessionId) args.push('--resume', settings.sessionId);

  const useShell = /\.cmd$/i.test(exe);
  const finalArgs = useShell ? args.map((x) => (/[\s"&|<>^]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x)) : args;
  const child = spawn(useShell ? `"${exe}"` : exe, finalArgs, {
    cwd: settings.vaultPath, shell: useShell, windowsHide: true, env: { ...process.env },
  });
  const me = { child, buf: '', turn: null, key: brainKey(), err: '' };
  brain = me;
  child.stdout.on('data', (d) => {
    me.buf += d.toString('utf8');
    let i;
    while ((i = me.buf.indexOf('\n')) >= 0) {
      const line = me.buf.slice(0, i).trim();
      me.buf = me.buf.slice(i + 1);
      if (!line) continue;
      let ev; try { ev = JSON.parse(line); } catch { continue; }
      handleBrainEvent(me, ev);
    }
  });
  child.stderr.on('data', (d) => { me.err = (me.err + d.toString('utf8')).slice(-2000); });
  child.on('error', (e) => { finishTurn(me, { error: String(e.message || e) }); if (brain === me) brain = null; });
  child.on('close', (code) => {
    if (brain === me) brain = null;
    const t = me.turn;
    if (t) {
      if (t.text.trim()) finishTurn(me, { text: t.text.trim(), edits: t.edits });
      else if (/login|log in|authenticat|api key/i.test(me.err)) finishTurn(me, { error: 'not-logged-in' });
      else finishTurn(me, { error: me.err.trim().slice(-400) || `Charles stopped unexpectedly (code ${code}).` });
    }
  });
  return null;
}

function finishTurn(me, result) {
  const t = me.turn; if (!t) return;
  me.turn = null;
  saveSettings();
  t.resolve(result);
}

function handleBrainEvent(me, ev) {
  if (ev.session_id && ev.session_id !== settings.sessionId) settings.sessionId = ev.session_id;
  const t = me.turn; if (!t) return;
  if (ev.type === 'stream_event' && ev.event) {
    const e = ev.event;
    if (e.type === 'message_start') { if (t.text && !/\s$/.test(t.text)) t.text += ' '; }
    if (e.type === 'content_block_delta' && e.delta && e.delta.type === 'text_delta') {
      t.text += e.delta.text;
      broadcast('reply-chunk', e.delta.text);
      if (state !== 'speaking') setState('thinking', 'Answering');
    }
    return;
  }
  if (ev.type === 'assistant' && ev.message && Array.isArray(ev.message.content)) {
    for (const c of ev.message.content) {
      if (c.type !== 'tool_use') continue;
      const n = c.name; const inp = c.input || {};
      if (['Read', 'Grep', 'Glob', 'LS'].includes(n)) setState('thinking', 'Checking your notes');
      else if (['WebSearch', 'WebFetch'].includes(n)) setState('thinking', 'Looking it up');
      else if (['Write', 'Edit', 'MultiEdit'].includes(n)) {
        setState('thinking', 'Updating Obsidian');
        const f = relToVault(inp.file_path);
        if (f && !t.edits.includes(f)) { t.edits.push(f); broadcast('vault-edit', f); }
      }
    }
    return;
  }
  if (ev.type === 'result') {
    if (ev.is_error && !t.text.trim()) finishTurn(me, { error: (typeof ev.result === 'string' && ev.result) || 'Something went wrong.' });
    else finishTurn(me, { text: (t.text.trim() || (typeof ev.result === 'string' ? ev.result : '')).trim(), edits: t.edits });
  }
}

function askClaude(text) {
  return new Promise((resolve) => {
    if (brain && brain.key !== brainKey()) { if (brain.key.split('|')[2] !== today()) settings.sessionId = null; stopBrain(); }
    if (!brain) { const err = startBrain(); if (err) { resolve(err); return; } }
    setState('thinking', 'Thinking');
    brain.turn = { text: '', edits: [], resolve };
    brain.child.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: text } }) + '\n');
  });
}

// Warm the brain up in the background so the first question is quick too.
function warmBrain() { if (!brain && findClaude() && fs.existsSync(settings.vaultPath)) startBrain(); }

// ---------- voice service (native speech models) ----------
let voiceProc = null;
let voiceLoaded = null;
let voiceNext = 1;
const voicePending = new Map();
function startVoice() {
  voiceProc = utilityProcess.fork(path.join(__dirname, 'voice-service.mjs'), [], { serviceName: 'Charles voice' });
  voiceProc.on('message', (m) => {
    if (m.type === 'loaded') { voiceLoaded = m; broadcast('voice-loaded', m); return; }
    if (m.type === 'log') { console.warn(m.msg); return; }
    const p = voicePending.get(m.id); if (!p) return;
    voicePending.delete(m.id); p(m);
  });
  voiceProc.on('exit', () => {
    for (const p of voicePending.values()) p({ error: 'voice stopped' });
    voicePending.clear();
    if (!app.isQuitting) setTimeout(startVoice, 2000);
  });
  voiceProc.postMessage({ type: 'load' });
}
ipcMain.handle('voice-loaded', () => voiceLoaded);
ipcMain.handle('voice-call', (_e, msg) => new Promise((resolve) => {
  if (!voiceProc) return resolve({ error: 'voice not running' });
  const id = voiceNext++;
  voicePending.set(id, resolve);
  voiceProc.postMessage({ ...msg, id });
}));

// ---------- IPC ----------
ipcMain.handle('get-settings', () => settings);
ipcMain.handle('set-setting', (_e, key, value) => {
  if (!(key in DEFAULTS)) return settings;
  settings[key] = value; saveSettings();
  broadcast('settings', settings); rebuildTray();
  return settings;
});
ipcMain.handle('claude-status', () => claudeStatus());
ipcMain.handle('whats-new', () => {
  const n = settings.updateNotes;
  if (!n || n.version !== app.getVersion()) return null;
  settings.updateNotes = null; saveSettings();
  return n;
});
ipcMain.handle('ask', async (_e, text) => {
  broadcast('user-message', text);
  const r = await askClaude(text);
  broadcast('reply', r);
  if (r.error === 'stopped') return r;
  if (r.error || !settings.speak) setState('idle');
  return r;
});
ipcMain.on('state', (_e, s, label) => setState(s, label));
ipcMain.on('toggle-chat', () => toggleChat());
ipcMain.on('show-chat', () => toggleChat(true));
ipcMain.on('hide-chat', () => chatWin && chatWin.hide());
ipcMain.on('minimise-chat', () => chatWin && chatWin.minimize());
ipcMain.on('capsule-mouse', (_e, inside) => {
  if (capsuleWin) capsuleWin.setIgnoreMouseEvents(!inside, { forward: true });
});
let drag = null;
ipcMain.on('capsule-drag', (_e, phase, sx, sy) => {
  if (!capsuleWin) return;
  if (phase === 'start') { const [wx, wy] = capsuleWin.getPosition(); drag = { sx, sy, wx, wy }; return; }
  if (!drag) return;
  if (phase === 'move') capsuleWin.setPosition(Math.round(drag.wx + sx - drag.sx), Math.round(drag.wy + sy - drag.sy));
  if (phase === 'end') {
    drag = null;
    const [x, y] = capsuleWin.getPosition(); settings.capsulePos = { x, y }; saveSettings();
    if (chatWin && chatWin.isVisible()) toggleChat(true);
  }
});
ipcMain.on('capsule-menu', () => { rebuildTray(); if (trayMenu) trayMenu.popup({ window: capsuleWin }); });
ipcMain.on('voice-status', (_e, msg) => broadcast('voice-status', msg));
ipcMain.on('heard', (_e, text) => {
  // Voice input from the capsule: send it like a typed message.
  if (chatWin && !chatWin.isVisible()) { /* answer by voice, keep chat closed */ }
  broadcast('heard', text);
});
ipcMain.on('stop', () => { if (brain && brain.turn) { finishTurn(brain, { error: 'stopped' }); stopBrain(); setTimeout(warmBrain, 500); } broadcast('stop-speaking'); setState('idle'); });
ipcMain.on('new-conversation', () => { settings.sessionId = null; saveSettings(); stopBrain(); warmBrain(); broadcast('cleared'); });
ipcMain.on('install-claude', () => {
  // Opens a PowerShell window that installs Claude Code and then signs in.
  const cmd = "irm https://claude.ai/install.ps1 | iex; $env:Path += ';' + $env:USERPROFILE + '\\.local\\bin'; Write-Host ''; Write-Host 'Claude Code is installed. Next: follow the prompts below to sign in with your Claude account. When it says you are signed in, type /exit and press Enter, then go back to Charles.' -ForegroundColor Cyan; claude";
  spawn('cmd.exe', ['/c', 'start', 'Charles setup', 'powershell.exe', '-NoExit', '-ExecutionPolicy', 'Bypass', '-Command', cmd], { detached: true, windowsHide: false });
});
ipcMain.on('login-claude', () => {
  const exe = findClaude();
  if (!exe) return;
  spawn('cmd.exe', ['/c', 'start', 'Charles sign-in', exe], { detached: true, cwd: settings.vaultPath });
});
ipcMain.handle('pick-vault', () => pickVault());
ipcMain.on('open-vault-file', (_e, rel) => {
  const vaultName = path.basename(settings.vaultPath);
  shell.openExternal(`obsidian://open?vault=${encodeURIComponent(vaultName)}&file=${encodeURIComponent(rel)}`);
});

async function pickVault() {
  const r = await dialog.showOpenDialog({ title: 'Choose your Obsidian vault folder', properties: ['openDirectory'], defaultPath: settings.vaultPath });
  if (!r.canceled && r.filePaths[0]) {
    settings.vaultPath = r.filePaths[0]; settings.sessionId = null; saveSettings(); stopBrain();
    ensureVaultScaffold(settings.vaultPath);
    broadcast('settings', settings); rebuildTray();
  }
  return settings;
}

// ---------- automatic updates ----------
// Checks GitHub for a newer Charles and swaps in the new program files (voice models stay as they are).
const UPDATE_REPO = 'rbsp1601-bot/CharlesDesktop';
const UPDATE_ASSET = 'charles-update.json';
let updateReady = null; // version waiting for a restart
let updateChecking = false;

function newerThan(a, b) {
  const pa = String(a).replace(/^v/, '').split('.').map(Number);
  const pb = String(b).replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0); }
  return false;
}

async function checkForUpdates(manual) {
  if (updateChecking || updateReady) { if (manual && updateReady) restartForUpdate(true); return; }
  updateChecking = true;
  try {
    const res = await net.fetch(`https://api.github.com/repos/${UPDATE_REPO}/releases/latest`, { headers: { 'User-Agent': 'Charles', Accept: 'application/vnd.github+json' } });
    if (!res.ok) throw new Error('GitHub said ' + res.status);
    const rel = await res.json();
    const latest = String(rel.tag_name || '').replace(/^v/, '');
    if (!latest || !newerThan(latest, app.getVersion())) {
      if (manual) dialog.showMessageBox({ message: `Charles is up to date (version ${app.getVersion()}).`, buttons: ['OK'] });
      return;
    }
    const asset = (rel.assets || []).find((a) => a.name === UPDATE_ASSET);
    if (!asset) throw new Error('update file missing');
    const pack = await (await net.fetch(asset.browser_download_url, { headers: { 'User-Agent': 'Charles' } })).json();
    if (String(pack.version) !== latest || !pack.files) throw new Error('update file looks wrong');
    // Write every file to a temporary name first, then swap them all in.
    const staged = [];
    for (const [rel, b64] of Object.entries(pack.files)) {
      const dest = path.normalize(path.join(__dirname, rel));
      if (!dest.startsWith(__dirname + path.sep) || rel.includes('..') || /renderer[\\/]models/.test(rel)) continue;
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest + '.new', Buffer.from(b64, 'base64'));
      staged.push(dest);
    }
    for (const dest of staged) fs.renameSync(dest + '.new', dest);
    settings.updateNotes = { version: latest, notes: String(pack.notes || '') };
    saveSettings();
    updateReady = latest;
    restartForUpdate(manual);
  } catch (e) {
    console.warn('Update check failed', e);
    if (manual) dialog.showMessageBox({ message: 'Charles couldn\'t check for updates right now. Try again later.', detail: String(e.message || e), buttons: ['OK'] });
  } finally { updateChecking = false; }
}

// Restart into the new version once Charles isn't busy, so he never cuts you off.
function restartForUpdate(now) {
  if (!updateReady) return;
  const busy = (brain && brain.turn) || state !== 'idle' || (chatWin && chatWin.isFocused());
  if (busy && !now) { setTimeout(() => restartForUpdate(false), 60 * 1000); return; }
  app.isQuitting = true;
  app.relaunch();
  app.exit(0);
}

// ---------- tray ----------
let trayMenu = null;
function rebuildTray() {
  if (!tray) return;
  const menu = trayMenu = Menu.buildFromTemplate([
    { label: 'Open chat', click: () => toggleChat(true) },
    { label: 'New conversation', click: () => { settings.sessionId = null; saveSettings(); stopBrain(); warmBrain(); broadcast('cleared'); } },
    { label: 'Quick replies (faster, a bit less clever)', type: 'checkbox', checked: settings.model === 'haiku', click: (m) => { settings.model = m.checked ? 'haiku' : 'sonnet'; saveSettings(); stopBrain(); warmBrain(); } },
    { type: 'separator' },
    { label: 'Speak replies out loud', type: 'checkbox', checked: settings.speak, click: (m) => { settings.speak = m.checked; saveSettings(); broadcast('settings', settings); } },
    { label: 'Listen for "Hey Charles"', type: 'checkbox', checked: settings.wakeWord, click: (m) => { settings.wakeWord = m.checked; saveSettings(); broadcast('settings', settings); } },
    { label: 'Voice', submenu: [['bm_george', 'George (British, deep)'], ['bm_lewis', 'Lewis (British)'], ['bm_daniel', 'Daniel (British)'], ['bm_fable', 'Fable (British)'], ['am_michael', 'Michael (American)'], ['am_onyx', 'Onyx (American, deep)']].map(([id, label]) => ({
      label, type: 'radio', checked: settings.voice === id,
      click: () => { settings.voice = id; saveSettings(); broadcast('settings', settings); },
    })) },
    { type: 'separator' },
    { label: 'Move Charles back to the top', click: () => { settings.capsulePos = null; saveSettings(); const p = topCentre(CAPSULE_W, 6); capsuleWin.setPosition(p.x, p.y); } },
    { label: 'Open vault in Obsidian', click: () => shell.openExternal(`obsidian://open?vault=${encodeURIComponent(path.basename(settings.vaultPath))}`) },
    { label: 'Change vault folder…', click: () => pickVault() },
    { label: updateReady ? `Restart to finish updating (v${updateReady})` : 'Check for updates', click: () => checkForUpdates(true) },
    { label: 'Start with Windows', type: 'checkbox', checked: app.getLoginItemSettings().openAtLogin, click: (m) => app.setLoginItemSettings({ openAtLogin: m.checked }) },
    { type: 'separator' },
    { label: 'Quit Charles', click: () => { app.isQuitting = true; app.quit(); } },
  ]);
  tray.setContextMenu(menu);
}

function createTray() {
  const img = nativeImage.createFromPath(path.join(__dirname, 'build', 'tray.png'));
  tray = new Tray(img.isEmpty() ? nativeImage.createEmpty() : img);
  tray.setToolTip('Charles');
  tray.on('click', () => toggleChat());
  rebuildTray();
}

// ---------- startup ----------
app.on('second-instance', () => toggleChat(true));

app.whenReady().then(() => {
  const root = path.join(__dirname, 'renderer');
  protocol.handle('app', async (req) => {
    const u = new URL(req.url);
    const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '');
    const file = path.normalize(path.join(root, rel));
    if (!file.startsWith(root)) return new Response('no', { status: 403 });
    const res = await net.fetch(pathToFileURL(file).toString());
    const headers = new Headers(res.headers);
    // Cross-origin isolation lets the voice models use several CPU threads.
    headers.set('Cross-Origin-Opener-Policy', 'same-origin');
    headers.set('Cross-Origin-Embedder-Policy', 'credentialless');
    if (file.endsWith('.mjs') || file.endsWith('.js')) headers.set('Content-Type', 'text/javascript');
    if (file.endsWith('.wasm')) headers.set('Content-Type', 'application/wasm');
    return new Response(res.body, { status: res.status, headers });
  });

  session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => cb(['media', 'audioCapture', 'speaker-selection'].includes(perm)));
  session.defaultSession.setPermissionCheckHandler((_wc, perm) => ['media', 'audioCapture'].includes(perm));

  if (!fs.existsSync(SETTINGS_FILE)) { saveSettings(); app.setLoginItemSettings({ openAtLogin: true }); }
  if (fs.existsSync(settings.vaultPath)) ensureVaultScaffold(settings.vaultPath);

  startVoice();
  createCapsule();
  createChat();
  createTray();
  setTimeout(warmBrain, 1500);
  setTimeout(() => checkForUpdates(false), 30 * 1000);
  setInterval(() => checkForUpdates(false), 4 * 60 * 60 * 1000);

  // Ctrl+Space: talk to Charles (press again to stop early).
  globalShortcut.register('Control+Space', () => capsuleWin && capsuleWin.webContents.send('ptt'));
  // Ctrl+Shift+Space: open or close the chat window.
  globalShortcut.register('Control+Shift+Space', () => toggleChat());

  screen.on('display-metrics-changed', () => {
    const p = capsuleStartPos(); capsuleWin && capsuleWin.setPosition(p.x, p.y);
  });
});

app.on('will-quit', () => { globalShortcut.unregisterAll(); stopBrain(); });
app.on('window-all-closed', (e) => e.preventDefault());
