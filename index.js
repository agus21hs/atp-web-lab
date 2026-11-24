import makeWASocket, { useMultiFileAuthState, DisconnectReason } from '@whiskeysockets/baileys';
import qrcode from 'qrcode-terminal';
import fs from 'node:fs';

// ---------- baca .env manual (tanpa library tambahan) ----------
for (const line of fs.readFileSync(new URL('./.env', import.meta.url), 'utf8').split('\n')) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m) process.env[m[1]] = m[2].trim();
}

const NOMOR_KAMU = (process.env.NOMOR_KAMU || '').replace(/\D/g, '');
const API_BASE = process.env.API_BASE || 'http://localhost:20128/v1';
const API_KEY = process.env.API_KEY || '';
const MODEL = process.env.MODEL || 'deepseek/deepseek-chat';
const PERSONA = fs.readFileSync(new URL('./persona.md', import.meta.url), 'utf8');

// ---------- memori chat sederhana ----------
const MEMO_FILE = new URL('./memory.json', import.meta.url);
let memory = {};
try { memory = JSON.parse(fs.readFileSync(MEMO_FILE, 'utf8')); } catch {}
function simpan() { fs.writeFileSync(MEMO_FILE, JSON.stringify(memory, null, 2)); }

// ---------- tanya model lewat 9Router (format OpenAI) ----------
async function tanyaModel(jid, teksUser) {
  const riwayat = memory[jid] || [];
  const messages = [
    { role: 'system', content: PERSONA },
    ...riwayat.slice(-20),
    { role: 'user', content: teksUser },
  ];
  const res = await fetch(`${API_BASE}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(API_KEY ? { Authorization: `Bearer ${API_KEY}` } : {}),
    },
    body: JSON.stringify({ model: MODEL, messages }),
  });
  if (!res.ok) throw new Error(`API error ${res.status}: ${await res.text()}`);
  const data = await res.json();
  const balasan = data.choices?.[0]?.message?.content?.trim() || '(kosong)';
  memory[jid] = [...riwayat, { role: 'user', content: teksUser }, { role: 'assistant', content: balasan }];
  simpan();
  return balasan;
}

// ---------- koneksi WhatsApp ----------
async function start() {
  const { state, saveCreds } = await useMultiFileAuthState('auth');
  const sock = makeWASocket({ auth: state, printQRInTerminal: false });

  sock.ev.on('creds.update', saveCreds);
  sock.ev.on('connection.update', ({ connection, lastDisconnect, qr }) => {
    if (qr) {
      console.log('scan QR ini pakai WhatsApp di nomor cadangan (Setelan > Perangkat tertaut):');
      qrcode.generate(qr, { small: true });
    }
    if (connection === 'open') console.log('vio aktif. silakan chat nomor ini dari nomor utamamu.');
    if (connection === 'close') {
      const loggedOut = lastDisconnect?.error?.output?.statusCode === DisconnectReason.loggedOut;
      console.log('koneksi putus.', loggedOut ? 'logout, hapus folder auth lalu scan ulang.' : 'menyambung ulang...');
      if (!loggedOut) start();
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const msg of messages) {
      try {
        if (msg.key.fromMe) continue;
        const jid = msg.key.remoteJid || '';
        if (!jid.endsWith('@s.whatsapp.net')) continue; // hanya chat pribadi
        const pengirim = jid.split('@')[0];
        if (NOMOR_KAMU && pengirim !== NOMOR_KAMU) continue; // hanya layani nomor kamu
        const teks = msg.message?.conversation || msg.message?.extendedTextMessage?.text;
        if (!teks) continue;
        const balasan = await tanyaModel(jid, teks);
        await sock.sendMessage(jid, { text: balasan }, { quoted: msg });
      } catch (e) {
        console.error('gagal membalas:', e.message);
      }
    }
  });
}

start();
