// Chat window.
const C = window.charles;
const log = document.getElementById('log');
const input = document.getElementById('msg');
const sendBtn = document.getElementById('sendBtn');
const micIcon = document.getElementById('micIcon');
const sendIcon = document.getElementById('sendIcon');
const statusEl = document.getElementById('status');
const hglyph = document.getElementById('hglyph');

const HISTORY_KEY = 'charles-history';
let history = [];
try { history = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]'); } catch {}
let typingEl = null;
let busy = false;
let voiceNote = '';

const STATUS = { idle: 'Idle', listening: 'Listening', thinking: 'Thinking', speaking: 'Speaking' };

function saveHistory() {
  history = history.slice(-60);
  localStorage.setItem(HISTORY_KEY, JSON.stringify(history));
}

function esc(s) { return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function fmt(s) {
  return esc(s).replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, a, b) => b || a);
}

function scroll() { log.scrollTop = log.scrollHeight; }

const FILE_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#FAFAFA" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"></path><path d="M14 3v6h6"></path><path d="M8 13h8M8 17h5"></path></svg>';

function render(item, store = true) {
  const empty = log.querySelector('.empty'); if (empty) empty.remove();
  let el;
  if (item.t === 'me' || item.t === 'him' || item.t === 'err') {
    el = document.createElement('div');
    el.className = 'msg ' + item.t;
    el.innerHTML = fmt(item.text);
  } else if (item.t === 'edit') {
    el = document.createElement('button');
    el.className = 'chip';
    el.title = 'Open in Obsidian';
    el.innerHTML = FILE_SVG + 'Updated in Obsidian: ' + esc(item.file);
    el.addEventListener('click', () => C.openVaultFile(item.file));
  }
  if (!el) return;
  if (typingEl) log.insertBefore(el, typingEl); else log.appendChild(el);
  if (store) { history.push(item); saveHistory(); }
  scroll();
}

function showEmpty() {
  log.innerHTML = '<div class="empty">Ask Charles anything, or tell him something to remember.<br><br>Right-click the ring at the top of your screen for settings.<br><br>Say <kbd>Hey Charles</kbd> or press <kbd>Ctrl</kbd>+<kbd>Space</kbd> to talk.<br><kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Space</kbd> opens this window.</div>';
}

function setTyping(on) {
  if (on && !typingEl) {
    typingEl = document.createElement('div');
    typingEl.className = 'typing';
    typingEl.setAttribute('aria-label', 'Charles is thinking');
    typingEl.innerHTML = '<i></i><i></i><i></i>';
    log.appendChild(typingEl); scroll();
  } else if (!on && typingEl) { typingEl.remove(); typingEl = null; }
}

function setupCard(html, buttons) {
  const empty = log.querySelector('.empty'); if (empty) empty.remove();
  const card = document.createElement('div');
  card.className = 'setup';
  card.innerHTML = html;
  for (const [text, fn, ghost] of buttons) {
    const b = document.createElement('button');
    b.className = 'action' + (ghost ? ' ghost' : '');
    b.textContent = text; b.addEventListener('click', () => fn(card));
    card.appendChild(b);
  }
  log.appendChild(card); scroll();
  return card;
}

async function checkSetup() {
  const st = await C.claudeStatus();
  if (!st.installed) {
    setupCard('<b>One-time setup: Charles’s brain</b>Charles thinks using Claude Code with your Claude account. Click below and a blue window will install it, then ask you to sign in. When it says you’re signed in, type <b>/exit</b>, press Enter, and come back here.', [
      ['Set up Charles’s brain', () => C.installClaude()],
      ['I’ve done it, check again', (card) => { card.remove(); checkSetup(); }, true],
    ]);
    return false;
  }
  const s = await C.getSettings();
  return !!s;
}

async function send(text) {
  text = text.trim();
  if (!text || busy) return;
  input.value = ''; updateBtn();
  await C.ask(text); // the reply arrives through onReply
}

function updateBtn() {
  const typing = input.value.trim().length > 0;
  micIcon.style.display = typing ? 'none' : '';
  sendIcon.style.display = typing ? '' : 'none';
  sendBtn.setAttribute('aria-label', typing ? 'Send' : 'Talk to Charles');
}

input.addEventListener('input', updateBtn);
input.addEventListener('keydown', (e) => { if (e.key === 'Enter') send(input.value); if (e.key === 'Escape') C.hideChat(); });
sendBtn.addEventListener('click', () => { if (input.value.trim()) send(input.value); else C.heard('__ptt__'); });
document.getElementById('minBtn').addEventListener('click', () => C.minimiseChat());
document.getElementById('closeBtn').addEventListener('click', () => C.hideChat());
document.getElementById('newBtn').addEventListener('click', () => {
  C.newConversation(); history = []; saveHistory(); showEmpty();
});

let liveEl = null; let liveText = '';
C.onUserMessage((text) => { busy = true; liveEl = null; liveText = ''; render({ t: 'me', text }); setTyping(true); });
C.onReplyChunk((chunk) => {
  liveText += chunk;
  if (!liveEl) {
    liveEl = document.createElement('div'); liveEl.className = 'msg him';
    if (typingEl) log.insertBefore(liveEl, typingEl); else log.appendChild(liveEl);
  }
  liveEl.innerHTML = fmt(liveText.trim());
  scroll();
});
C.onVaultEdit((file) => render({ t: 'edit', file }));
C.onReply((r) => {
  busy = false; setTyping(false);
  if (r.error === 'not-installed') { checkSetup(); return; }
  if (r.error === 'no-vault') {
    setupCard('<b>I can’t find your Obsidian vault.</b>If the drive is plugged in, check the folder name, or pick the folder again.', [['Choose vault folder', () => C.pickVault()]]);
    return;
  }
  if (r.error === 'not-logged-in') {
    setupCard('<b>Charles needs you to sign in to Claude again.</b>A window will open: follow the prompts, then type <b>/exit</b> and come back.', [['Sign in', () => C.loginClaude()]]);
    return;
  }
  const live = liveEl; liveEl = null; liveText = '';
  if (r.error === 'stopped') { if (live && live.textContent.trim()) { history.push({ t: 'him', text: live.textContent }); saveHistory(); } return; }
  if (r.error) { if (live) live.remove(); render({ t: 'err', text: 'Something went wrong: ' + r.error }); return; }
  if (live) { live.innerHTML = fmt(r.text); history.push({ t: 'him', text: r.text }); saveHistory(); log.appendChild(live); scroll(); return; }
  render({ t: 'him', text: r.text });
});
C.onState(({ state, label }) => {
  hglyph.dataset.state = state;
  statusEl.textContent = (state === 'thinking' && label) ? label : (STATUS[state] || 'Idle');
  if (state === 'idle' && voiceNote) statusEl.textContent = voiceNote;
  sendBtn.classList.toggle('live', state === 'listening');
});
C.onVoiceStatus((m) => {
  if (m === 'mic-failed') voiceNote = 'No microphone found';
  else if (/failed/.test(m)) voiceNote = 'Voice unavailable, typing still works';
  else voiceNote = '';
  if (voiceNote && hglyph.dataset.state === 'idle') statusEl.textContent = voiceNote;
});
C.onCleared(() => { history = []; saveHistory(); showEmpty(); });

if (history.length) history.forEach((h) => render(h, false)); else showEmpty();
checkSetup();
C.whatsNew().then((n) => { if (n) render({ t: 'him', text: `I've just updated myself to version ${n.version}.` + (n.notes ? ' ' + n.notes : '') }); });
window.addEventListener('focus', () => input.focus());
