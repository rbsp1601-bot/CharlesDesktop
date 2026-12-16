// Charles's ears and voice. Everything runs on this PC: no cloud speech services.
// Hearing: Whisper (base.en). Speaking: Kokoro 82M. Both bundled with the app.
// The models run natively in a background process (voice-service.mjs), reached through main.
const C = window.charles;
let onLoaded = null;
C.onVoiceLoaded((m) => { ready.tts = m.tts; ready.asr = m.asr; onLoaded && onLoaded(m); });
async function call(msg) {
  const r = await C.voiceCall(msg);
  if (r && r.error) throw new Error(r.error);
  return r;
}

export const ready = { tts: false, asr: false };

export function loadModels(onStatus) {
  return new Promise((resolve) => {
    onLoaded = (m) => {
      onStatus && onStatus(m.tts ? 'voice-ready' : 'voice-failed');
      onStatus && onStatus(m.asr ? 'ears-ready' : 'ears-failed');
      resolve(m);
    };
    C.voiceLoaded().then((m) => { if (m) { ready.tts = m.tts; ready.asr = m.asr; onLoaded(m); } });
  });
}
const tts = { generate: (text, { voice }) => call({ type: 'tts', text, voice }).then((r) => ({ audio: r.samples instanceof Float32Array ? r.samples : new Float32Array(Object.values(r.samples)), sampling_rate: r.rate })) };

// ---------------- speaking ----------------
let audioCtx = null;
let speakToken = 0;
let currentSource = null;

function ctx() {
  if (!audioCtx) audioCtx = new AudioContext();
  if (audioCtx.state === 'suspended') audioCtx.resume();
  return audioCtx;
}

export function splitSentences(text) {
  const clean = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[*_#`>|]/g, '')
    .replace(/\[\[([^\]|]+)(\|([^\]]+))?\]\]/g, (_m, a, _b, c) => c || a)
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'the link')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
    .replace(/\s+/g, ' ').trim();
  const parts = clean.match(/[^.!?]+[.!?]+["')\]]*|[^.!?]+$/g) || [];
  // Merge tiny fragments so speech flows naturally.
  const out = [];
  for (const p of parts.map((s) => s.trim()).filter(Boolean)) {
    if (out.length && (out[out.length - 1].length < 25 || p.length < 8)) out[out.length - 1] += ' ' + p;
    else out.push(p);
  }
  return out;
}

function playBuffer(samples, rate) {
  return new Promise((resolve) => {
    const c = ctx();
    const buf = c.createBuffer(1, samples.length, rate);
    buf.copyToChannel(samples, 0);
    const src = c.createBufferSource();
    src.buffer = buf; src.connect(c.destination);
    src.onended = () => { if (currentSource === src) currentSource = null; resolve(); };
    currentSource = src;
    src.start();
  });
}

// Speaks text sentence by sentence; generates the next sentence while the current one plays.
export async function speak(text, voice, onSentence) {
  if (!ready.tts) return false;
  const token = ++speakToken;
  const sentences = splitSentences(text);
  if (!sentences.length) return true;
  let next = tts.generate(sentences[0], { voice });
  for (let i = 0; i < sentences.length; i++) {
    let audio;
    try { audio = await next; } catch (e) { console.error(e); break; }
    if (token !== speakToken) return false;
    if (i + 1 < sentences.length) next = tts.generate(sentences[i + 1], { voice });
    onSentence && onSentence(sentences[i]);
    await playBuffer(audio.audio, audio.sampling_rate);
    if (token !== speakToken) return false;
  }
  return true;
}

export function stopSpeaking() {
  speakToken++;
  if (currentSource) { try { currentSource.stop(); } catch {} currentSource = null; }
}

export function isSpeaking() { return !!currentSource; }

export function chime(up = true) {
  const c = ctx();
  const o = c.createOscillator(); const g = c.createGain();
  o.type = 'sine';
  const t = c.currentTime;
  o.frequency.setValueAtTime(up ? 660 : 880, t);
  o.frequency.linearRampToValueAtTime(up ? 880 : 660, t + 0.12);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(0.08, t + 0.02);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
  o.connect(g); g.connect(c.destination); o.start(t); o.stop(t + 0.25);
}

// ---------------- hearing ----------------
// A simple voice-activity detector cuts the microphone stream into utterances.
const RATE = 16000;
let mic = null;
let onUtterance = null;
let onLevel = null;
let enabled = false;

export async function startMic(utteranceHandler, levelHandler) {
  onUtterance = utteranceHandler; onLevel = levelHandler;
  if (mic) { enabled = true; return; }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  const ac = new AudioContext({ sampleRate: RATE });
  const srcNode = ac.createMediaStreamSource(stream);
  const proc = ac.createScriptProcessor(1024, 1, 1);
  const sink = ac.createGain(); sink.gain.value = 0;

  let noise = 0.004;
  let speaking = false;
  let silenceMs = 0;
  let chunks = [];
  let pre = [];
  const FRAME_MS = (1024 / RATE) * 1000;

  proc.onaudioprocess = (e) => {
    if (!enabled) return;
    const data = new Float32Array(e.inputBuffer.getChannelData(0));
    let sum = 0; for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
    const rms = Math.sqrt(sum / data.length);
    onLevel && onLevel(rms);
    const threshold = Math.max(0.012, noise * 3.2);
    if (!speaking) {
      noise = noise * 0.97 + rms * 0.03;
      pre.push(data); if (pre.length > 6) pre.shift();
      if (rms > threshold) { speaking = true; silenceMs = 0; chunks = [...pre]; pre = []; }
    } else {
      chunks.push(data);
      silenceMs = rms > threshold * 0.7 ? 0 : silenceMs + FRAME_MS;
      const lengthMs = chunks.length * FRAME_MS;
      if (silenceMs > 750 || lengthMs > 20000) {
        speaking = false;
        const total = chunks.reduce((n, c) => n + c.length, 0);
        if (lengthMs > 350) {
          const all = new Float32Array(total); let o = 0;
          for (const c of chunks) { all.set(c, o); o += c.length; }
          onUtterance && onUtterance(all);
        }
        chunks = [];
      }
    }
  };
  srcNode.connect(proc); proc.connect(sink); sink.connect(ac.destination);
  mic = { stream, ac };
  enabled = true;
}

export function pauseMic() { enabled = false; }
export function resumeMic() { if (mic) enabled = true; }
export function micOn() { return !!mic && enabled; }

export async function transcribe(samples) {
  if (!ready.asr) return '';
  const out = await call({ type: 'asr', samples: Array.from(samples) }).catch(() => ({ text: '' }));
  let text = (out.text || '').trim();
  // Whisper sometimes "hears" these in silence.
  if (/^\[?(blank_audio|music|silence|inaudible)\]?$/i.test(text) || /^(thank you\.?|thanks for watching!?|you)$/i.test(text)) text = '';
  return text.replace(/\[[^\]]*\]|\([^)]*\)/g, '').trim();
}

// For diagnostics: generate speech without playing it.
export async function synth(text, voice) { return tts.generate(text, { voice }); }

// Speaks text as it streams in: each finished sentence is voiced while the next is still being written.
export function createStreamSpeaker(voiceId, onSentence) {
  const token = ++speakToken;
  const queue = [];
  let pending = '';
  let done = false;
  let running = null;
  let finishResolve; const finished = new Promise((r) => { finishResolve = r; });

  function take(final) {
    const cut = final ? pending.length : Math.max(pending.lastIndexOf('. '), pending.lastIndexOf('! '), pending.lastIndexOf('? '), pending.lastIndexOf('\n'));
    if (cut < 0) return;
    const head = pending.slice(0, cut + 1); pending = pending.slice(cut + 1);
    for (const sn of splitSentences(head)) queue.push(sn);
  }
  async function loop() {
    let next = null;
    while (token === speakToken) {
      if (!next && queue.length) { const sn = queue.shift(); next = { sn, p: tts.generate(sn, { voice: voiceId }) }; }
      if (!next) { if (done) break; await new Promise((r) => setTimeout(r, 40)); continue; }
      const cur = next; next = null;
      let audio; try { audio = await cur.p; } catch (e) { console.error(e); continue; }
      if (token !== speakToken) break;
      if (queue.length) { const sn = queue.shift(); next = { sn, p: tts.generate(sn, { voice: voiceId }) }; }
      onSentence && onSentence(cur.sn);
      await playBuffer(audio.audio, audio.sampling_rate);
    }
    running = null; finishResolve();
  }
  return {
    push(chunk) { if (!ready.tts) return; pending += chunk; take(false); if (!running && queue.length) running = loop(); },
    end(fullText) {
      if (!ready.tts) { finishResolve(); return finished; }
      if (fullText !== undefined && !queue.length && !running && !pending.trim() && fullText.trim()) pending = fullText;
      take(true); done = true; if (!running) running = loop();
      return finished;
    },
    started() { return !!running; },
  };
}
