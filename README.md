# Charles

AI assistant, Jarvis-like. Just my lil goofy guy.

Charles is a small floating ring that sits on your Windows desktop. Talk to him ("Hey Charles" or Ctrl+Space) or click him to type. He uses your Obsidian vault as his memory and to-do list, and his voice and hearing run on your own PC.

## Install or update

Run `Charles-Setup.exe` once. After that, Charles checks `updates/latest.json` here every few hours and updates himself.

## How it works

- `main.js`: the floating ring, chat window, tray menu, self-updater, and the link to Claude Code (his brain).
- `voice-service.mjs`: speech (Kokoro) and hearing (Whisper), running locally.
- `src/`: the ring's listening and speaking logic, bundled into `renderer/capsule.bundle.js`.
- `renderer/`: the ring and chat window.

## Building

```
npm install
npm run build
node tools/make-update.mjs "What changed"   # writes updates/, then commit and push to release
```

The voice models go in `renderer/models/` (onnx-community/Kokoro-82M-v1.0-ONNX and onnx-community/whisper-base.en). The Windows installer is made with electron-builder (`--dir`), `tools/set-icon.mjs` and `makensis tools/installer.nsi`.
