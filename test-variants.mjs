// test-variants.mjs — kirim beberapa bentuk payload stiker audio ke satu chat,
// lalu bandingkan mana yang benar-benar tampil di HP penerima.
// Pakai: node test-variants.mjs <jid-tujuan>
import makeWASocket, {
  useMultiFileAuthState,
  downloadMediaMessage,
  prepareWAMessageMedia,
  proto,
  jidNormalizedUser,
} from '@whiskeysockets/baileys';
import { createAudioSticker } from './lib/audio-sticker.js';
import Pino from 'pino';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const target = process.argv[2];
if (!target) {
  console.error('butuh jid tujuan, contoh: node test-variants.mjs 86633936351377@lid');
  process.exit(1);
}

fs.mkdirSync('./tmp-sticker', { recursive: true });
const SA = createAudioSticker({
  proto, prepareWAMessageMedia, downloadMediaMessage,
  logger: Pino({ level: 'silent' }), tmpDir: './tmp-sticker',
});

const vid = './tmp-sticker/var.mp4';
execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'testsrc=size=480x480:rate=20',
  '-f', 'lavfi', '-i', 'sine=frequency=600:sample_rate=48000',
  '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', vid], { stdio: 'ignore' });
const webp = await SA.videoToStickerWebp(vid);
const opus = await SA.audioToOpus(vid, 2);
console.log(`media siap: webp ${webp.buffer.length}B, opus ${opus.buffer.length}B`);

const { state, saveCreds } = await useMultiFileAuthState('./auth-sticker');
const sock = makeWASocket({
  auth: state, logger: Pino({ level: 'warn' }), printQRInTerminal: false,
  markOnlineOnConnect: false, browser: ['MyLife Sticker', 'Chrome', '1.0.0'],
});
sock.ev.on('creds.update', saveCreds);

const acks = [];
sock.ws.on('CB:ack,class:message', (node) => acks.push(node.attrs));

await new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error('timeout konek')), 60000);
  sock.ev.on('connection.update', ({ connection, lastDisconnect }) => {
    if (connection === 'open') { clearTimeout(t); resolve(); }
    if (connection === 'close') { clearTimeout(t); reject(new Error('tutup: ' + (lastDisconnect?.error?.message || '?'))); }
  });
});
console.log('tersambung:', jidNormalizedUser(sock.user.id), '-> tujuan', target);

const ids = {};
const label = async (text) => {
  const r = await sock.sendMessage(target, { text });
  return r?.key?.id;
};
const run = async (name, text, fn) => {
  try {
    await label(text);
    ids[name] = await fn();
    console.log(`  ${name}: ${ids[name]}`);
  } catch (e) {
    console.log(`  ${name} GAGAL: ${e.message}`);
  }
  await new Promise((r) => setTimeout(r, 1200));
};

await run('Z-kontrol', '🔬 Z = stiker biasa (kontrol)', () => sock.sendMessage(target, { sticker: webp.buffer }));
await run('D-tanpa-134', '🔬 D = stiker + audio, tanpa pembungkus 134', () =>
  SA.sendAudioSticker(sock, target, webp.buffer, opus.buffer, { seconds: opus.seconds, isAnimated: true, variant: 'D' }));
await run('E-26-dan-134', '🔬 E = field 26 DAN field 134 sekaligus', () =>
  SA.sendAudioSticker(sock, target, webp.buffer, opus.buffer, { seconds: opus.seconds, isAnimated: true, variant: 'E' }));
await run('F-minimal', '🔬 F = pembungkus 134, payload minimal', () =>
  SA.sendAudioSticker(sock, target, webp.buffer, opus.buffer, { seconds: opus.seconds, variant: 'F' }));

console.log('tunggu ACK 20 detik...');
await new Promise((r) => setTimeout(r, 20000));

console.log('\n=== ACK dari server ===');
for (const [name, id] of Object.entries(ids)) {
  const hits = acks.filter((a) => a.id === id);
  console.log(`${name.padEnd(16)} ${hits.length ? hits.map((h) => `class=${h.class} error=${h.error || 'tidak ada'}`).join(' | ') : 'tanpa ack'}`);
}

for (const f of [vid, webp.path, opus.path]) fs.rmSync(f, { force: true });
try { sock.end(undefined); } catch {}
setTimeout(() => process.exit(0), 1500);
