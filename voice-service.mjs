// Runs Charles's speech models natively (fast, multi-core) in a background process.
import { env, pipeline } from '@huggingface/transformers';
import { KokoroTTS } from 'kokoro-js';
import path from 'path';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = path.join(here, 'renderer', 'models') + path.sep;

let tts = null;
let asr = null;
const port = process.parentPort;

async function load() {
  await Promise.all([
    KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', { dtype: 'q8', device: 'cpu' })
      .then((m) => { tts = m; }).catch((e) => port.postMessage({ type: 'log', msg: 'TTS load failed: ' + e.message })),
    pipeline('automatic-speech-recognition', 'onnx-community/whisper-base.en', {
      dtype: { encoder_model: 'fp32', decoder_model_merged: 'q8' }, device: 'cpu',
    }).then((m) => { asr = m; }).catch((e) => port.postMessage({ type: 'log', msg: 'ASR load failed: ' + e.message })),
  ]);
  port.postMessage({ type: 'loaded', tts: !!tts, asr: !!asr });
}

port.on('message', async ({ data: m }) => {
  try {
    if (m.type === 'load') return load();
    if (m.type === 'tts') {
      const a = await tts.generate(m.text, { voice: m.voice });
      port.postMessage({ type: 'result', id: m.id, samples: a.audio, rate: a.sampling_rate });
    } else if (m.type === 'asr') {
      const out = await asr(new Float32Array(m.samples));
      port.postMessage({ type: 'result', id: m.id, text: (out && out.text) || '' });
    }
  } catch (e) {
    port.postMessage({ type: 'result', id: m.id, error: String((e && e.message) || e) });
  }
});
