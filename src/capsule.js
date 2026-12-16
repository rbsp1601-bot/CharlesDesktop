// The floating capsule: shows Charles's state, listens, and speaks.
import * as voice from './voice.js';

const C = window.charles;
window.__voice = voice;
const cap = document.getElementById('cap');
const label = document.getElementById('label');

let settings = {};
let state = 'idle';
let mode = 'wake'; // 'wake' = waiting for "Hey Charles", 'command' = next utterance is a request
let commandTimer = null;
let busy = false;

function show(s, text) {
  state = s;
  cap.dataset.state = s;
  cap.classList.toggle('open', s !== 'idle');
  if (text !== undefined) label.textContent = text;
}

// Clicks pass through everything except the capsule itself.
cap.addEventListener('mouseenter', () => C.capsuleMouse(true));
cap.addEventListener('mouseleave', () => { if (!press) C.capsuleMouse(false); });
// Drag him anywhere; a plain click still opens the chat.
let press = null;
let justDragged = false;
cap.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  press = { x: e.screenX, y: e.screenY, moved: false };
  cap.setPointerCapture(e.pointerId);
});
cap.addEventListener('pointermove', (e) => {
  if (!press) return;
  if (!press.moved && Math.hypot(e.screenX - press.x, e.screenY - press.y) > 4) {
    press.moved = true; cap.style.cursor = 'grabbing'; C.capsuleDrag('start', press.x, press.y);
  }
  if (press.moved) C.capsuleDrag('move', e.screenX, e.screenY);
});
function endPress(e) {
  if (!press) return;
  if (press.moved) { C.capsuleDrag('end', e.screenX, e.screenY); justDragged = true; setTimeout(() => { justDragged = false; }, 50); }
  cap.style.cursor = ''; press = null;
}
cap.addEventListener('pointerup', endPress);
cap.addEventListener('pointercancel', endPress);
cap.addEventListener('lostpointercapture', endPress);
cap.addEventListener('click', () => { if (!justDragged) C.toggleChat(); });
cap.addEventListener('contextmenu', (e) => { e.preventDefault(); C.capsuleMenu(); });
cap.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') C.toggleChat(); });

C.onState(({ state: s, label: l }) => {
  if (s === 'thinking') show('thinking', l || 'Thinking');
  else if (s === 'listening') show('listening', l || 'Listening');
  else if (s === 'speaking') show('speaking', l || '');
  else if (s === 'idle' && !voice.isSpeaking()) show('idle', '');
});

// ---------- replies: speak them ----------
let stream = null;
function newStream() {
  if (!settings.speak || !voice.ready.tts) return null;
  voice.pauseMic(); // don't hear ourselves
  return voice.createStreamSpeaker(settings.voice, (sentence) => { show('speaking', sentence); C.setState('speaking', sentence); });
}
C.onUserMessage(() => { voice.stopSpeaking(); stream = newStream(); });
C.onReplyChunk((chunk) => { if (stream) stream.push(chunk); });

C.onReply(async (r) => {
  busy = false;
  const s = stream; stream = null;
  if (!r || r.error) { voice.stopSpeaking(); show('idle', ''); afterTurn(); return; }
  if (!s) { show('idle', ''); afterTurn(); return; }
  await s.end(r.text);
  show('idle', '');
  C.setState('idle');
  afterTurn();
});

C.onStopSpeaking(() => { voice.stopSpeaking(); show('idle', ''); afterTurn(); });
C.onCleared(() => {});

function afterTurn() {
  if (settings.wakeWord) { mode = 'wake'; voice.resumeMic(); }
  else voice.pauseMic();
}

// ---------- hearing ----------
const WAKE = /\b(?:hey|hi|ok(?:ay)?|yo)?[\s,]*(charles|charl(?:ie|ey|s)|charlz)\b[\s,.!?]*/i;

async function handleUtterance(samples) {
  if (busy || voice.isSpeaking()) return;
  if (mode === 'wake') {
    // Only short-ish clips can be a wake phrase; skip long background speech to save effort.
    if (samples.length > 16000 * 8) return;
    const text = await voice.transcribe(samples);
    const m = text.match(WAKE);
    if (!m) return;
    const rest = text.slice(m.index + m[0].length).trim();
    if (rest.split(/\s+/).filter(Boolean).length >= 2) { send(rest); return; }
    startCommand();
    return;
  }
  // mode === 'command'
  clearTimeout(commandTimer);
  show('thinking', 'Got it');
  const text = await voice.transcribe(samples);
  if (!text) { show('idle', ''); afterTurn(); return; }
  send(text.replace(WAKE, '').trim() || text);
}

function startCommand() {
  if (!voice.ready.asr) { C.showChat(); return; }
  voice.stopSpeaking();
  mode = 'command';
  voice.chime(true);
  show('listening', 'Listening');
  ensureMic().then(() => voice.resumeMic());
  clearTimeout(commandTimer);
  commandTimer = setTimeout(() => { // nothing said: go back to sleep
    if (mode === 'command') { show('idle', ''); voice.chime(false); afterTurn(); }
  }, 8000);
}

function send(text) {
  mode = 'wake';
  busy = true;
  voice.pauseMic();
  show('thinking', 'Thinking');
  C.ask(text);
}

let micStarted = false;
async function ensureMic() {
  if (micStarted) return;
  try {
    await voice.startMic(handleUtterance);
    micStarted = true;
  } catch (e) {
    console.error('Microphone unavailable', e);
    C.voiceStatus('mic-failed');
  }
}

// Ctrl+Space: talk now (or stop Charles if he's talking/working).
C.onPtt(() => {
  if (voice.isSpeaking() || busy) { C.stop(); busy = false; voice.stopSpeaking(); }
  if (mode === 'command') { clearTimeout(commandTimer); mode = 'wake'; show('idle', ''); afterTurn(); return; }
  startCommand();
});
// Mic button in the chat window does the same.
C.onHeard((t) => { if (t === '__ptt__') startCommand(); });

C.onSettings((s) => {
  settings = s;
  if (s.wakeWord && voice.ready.asr) ensureMic().then(() => { if (!busy) voice.resumeMic(); });
  if (!s.wakeWord && mode === 'wake') voice.pauseMic();
});

(async () => {
  settings = await C.getSettings();
  show('thinking', 'Waking up');
  await voice.loadModels((s) => C.voiceStatus(s));
  show('idle', '');
  if (settings.wakeWord && voice.ready.asr) { await ensureMic(); }
  else voice.pauseMic();
  C.voiceStatus(`ready tts=${voice.ready.tts} asr=${voice.ready.asr}`);
})();
