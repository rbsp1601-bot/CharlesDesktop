// Packs Charles's program files into one small file that installed copies download to update themselves.
// Usage: node tools/make-update.mjs "What changed, in one or two plain sentences."
import fs from 'fs';
import path from 'path';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const list = ['main.js', 'preload.js', 'voice-service.mjs', 'package.json'];
for (const f of fs.readdirSync(path.join(root, 'renderer'))) if (/\.(html|js|css)$/.test(f)) list.push('renderer/' + f);
const files = {};
for (const f of list) files[f] = fs.readFileSync(path.join(root, f)).toString('base64');
fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
const out = path.join(root, 'dist', 'charles-update.json');
fs.writeFileSync(out, JSON.stringify({ version, notes: process.argv[2] || '', files }));
console.log(`dist/charles-update.json: version ${version}, ${list.length} files, ${(fs.statSync(out).size / 1024).toFixed(0)} KB`);
