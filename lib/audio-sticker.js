// lib/audio-sticker.js — stiker WhatsApp ber-audio (.sa)
//
// WhatsApp menaruh audio stiker di dalam StickerMessage.audioMessage
// (field 26), lalu membungkusnya sebagai Message.audioStickerMessage
// (field 134, tipe FutureProofMessage).
// Protobuf bawaan Baileys belum punya kedua field itu, jadi encoder-nya
// ditambal di sini (tanpa menyentuh node_modules).

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import pbjs from 'protobufjs/minimal.js';
const { Writer, Reader } = pbjs;

const execFileAsync = promisify(execFile);

// WhatsApp pakai 64 titik waveform untuk stiker ber-audio; kalau kosong
// sebagian client tidak menampilkan audionya sama sekali.
function randomWaveform() {
  const raw = crypto.randomBytes(64);
  return Buffer.from(Array.from(raw, (b) => 20 + (b % 81)));
}

// jejak diagnosis: kalau SA_DUMP_FILE diisi, setiap decode pesan dicatat ke file
// (stdout bot tidak selalu kelihatan, file ini yang jadi bukti)
function dumpLine(obj) {
  const file = process.env.SA_DUMP_FILE;
  if (!file) return;
  try {
    fs.appendFileSync(file, `${JSON.stringify(obj)}\n`);
  } catch {
    /* jangan ganggu jalannya bot */
  }
}

// chunk ANIM menandakan WebP animasi
function isAnimatedWebp(buf) {
  return Buffer.isBuffer(buf) && buf.includes(Buffer.from('ANIM'));
}

// baca satu field length-delimited dari protobuf mentah — dipakai buat field
// yang belum dikenal skema Baileys (134 = audioStickerMessage, 210 = audioMessage)
function readField(buffer, fieldNo, decodeFn) {
  const r = Reader.create(buffer);
  while (r.pos < r.len) {
    const tag = r.uint32();
    const no = tag >>> 3;
    const wire = tag & 7;
    if (no === fieldNo && wire === 2) {
      const len = r.uint32();
      return decodeFn(r, len);
    }
    r.skipType(wire);
  }
  return null;
}

// daftar semua field top-level (nomor + wire type) — buat diagnosis:
// kalau stiker audio asli WA ternyata pakai field lain, ini yang nunjukin
function listFields(buffer, max = 40) {
  const out = [];
  try {
    const r = Reader.create(buffer);
    while (r.pos < r.len && out.length < max) {
      const tag = r.uint32();
      const no = tag >>> 3;
      const wire = tag & 7;
      if (wire === 2) {
        const len = r.uint32();
        out.push(`${no}:${len}B`);
        r.pos += len;
      } else if (wire === 0) {
        out.push(`${no}:varint`);
        r.skipType(wire);
      } else {
        out.push(`${no}:w${wire}`);
        r.skipType(wire);
      }
    }
  } catch {
    /* potongan terakhir boleh gagal */
  }
  return out;
}

function rawOf(input, length) {
  if (Buffer.isBuffer(input)) return input.subarray(0, length ?? input.length);
  if (input && input.buf) {
    // penting: protobufjs bisa memanggil decode() di tengah buffer (sub-message),
    // jadi posisi baca harus dihitung dari reader.pos, bukan dari awal buffer
    const u8 = input.buf;
    const pos = input.pos ?? 0;
    const avail = (input.len ?? u8.length) - pos;
    const total = Math.max(0, Math.min(length ?? avail, avail));
    return Buffer.from(u8.buffer, u8.byteOffset + pos, total);
  }
  return null;
}

export function patchProtoForAudioSticker(proto) {
  const Msg = proto.Message;
  const FPM = proto.Message.FutureProofMessage;
  const SM = proto.Message.StickerMessage;
  const AM = proto.Message.AudioMessage;

  const origMsgEncode = Msg.encode;
  const origFpmEncode = FPM.encode;
  const origStickerEncode = SM.encode;

  Msg.encode = function (message, writer) {
    if (message && message.audioStickerMessage) {
      const w = writer || Writer.create();
      // encoder asli mengabaikan properti yang tidak dikenal skema, jadi
      // field lain (mis. stickerMessage) tetap ikut ter-encode
      origMsgEncode.call(this, message, w);
      w.uint32(1074).fork(); // field 134, wire type 2
      origFpmEncode.call(FPM, message.audioStickerMessage, w);
      w.ldelim();
      return w;
    }
    return origMsgEncode.call(this, message, writer);
  };

  SM.encode = function (message, writer) {
    if (message && message.audioMessage) {
      const w = writer || Writer.create();
      origStickerEncode.call(this, message, w);
      w.uint32(210).fork(); // field 26 (oneof audio), wire type 2
      AM.encode(message.audioMessage, w);
      w.ldelim();
      return w;
    }
    return origStickerEncode.call(this, message, writer);
  };

  // --- decoder: biar stiker audio yang MASUK ke bot juga kebaca.
  // Hasilnya disimpan di properti __audioSticker (bukan nama field protobuf)
  // supaya getContentType Baileys tidak menganggap ini tipe pesan baru.
  const origMsgDecode = Msg.decode;
  const origStickerDecode = SM.decode;

  Msg.decode = function (input, length) {
    // WAJIB ambil byte mentah SEBELUM decode asli jalan — decode asli
    // menghabiskan reader, kalau dibaca setelahnya hasilnya kosong
    let buf = null;
    try {
      buf = rawOf(input, length);
    } catch {
      /* biarkan null */
    }
    const m = origMsgDecode.call(this, input, length);
    try {
      if (m && buf) {
        m.__fields = listFields(buf);
        dumpLine({ t: 'msg', len: buf.length, fields: m.__fields, hex: buf.subarray(0, 120).toString('hex') });
        if (buf.length <= 20000) m.__raw = Buffer.from(buf);
        if (!m.__audioSticker) {
          const fpm = readField(buf, 134, (r, l) => FPM.decode(r, l));
          if (fpm) m.__audioSticker = fpm;
        }
      }
    } catch {
      /* gagal baca field baru jangan sampai bikin pesan gagal dipakai */
    }
    return m;
  };

  SM.decode = function (input, length) {
    let buf = null;
    try {
      buf = rawOf(input, length);
    } catch {
      /* biarkan null */
    }
    const m = origStickerDecode.call(this, input, length);
    try {
      if (m && buf) {
        m.__fields = listFields(buf);
        dumpLine({ t: 'sticker', len: buf.length, fields: m.__fields, hex: buf.subarray(0, 120).toString('hex') });
        if (!m.audioMessage) {
          const am = readField(buf, 26, (r, l) => AM.decode(r, l));
          if (am) m.audioMessage = am;
        }
      }
    } catch {
      /* sama: abaikan */
    }
    return m;
  };
}

export function createAudioSticker({
  proto,
  prepareWAMessageMedia,
  downloadMediaMessage,
  logger,
  tmpDir,
  maxStickerBytes = 900 * 1024,
  maxAudioSec = 30,
}) {
  patchProtoForAudioSticker(proto);

  async function ffmpeg(args) {
    try {
      return await execFileAsync('ffmpeg', args, { maxBuffer: 128 * 1024 * 1024, windowsHide: true });
    } catch (e) {
      const tail = String(e.stderr || e.message || '').trim().split('\n').filter(Boolean).slice(-2).join(' ');
      throw new Error(`ffmpeg: ${tail.slice(0, 180) || 'gagal proses media'}`);
    }
  }

  async function ffprobeJson(file) {
    try {
      const { stdout } = await execFileAsync(
        'ffprobe',
        ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', file],
        { maxBuffer: 32 * 1024 * 1024, windowsHide: true },
      );
      return JSON.parse(stdout);
    } catch {
      return null;
    }
  }

  const tmpFile = (ext) =>
    path.join(tmpDir, `sa-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${ext}`);

  async function imageToStickerWebp(buffer) {
    return sharp(buffer, { failOn: 'none' })
      .rotate()
      .resize(512, 512, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .webp({ quality: 82 })
      .toBuffer();
  }

  // video -> webp animasi (audionya diambil terpisah)
  async function videoToStickerWebp(inputPath) {
    const out = tmpFile('webp');
    const attempts = [
      { q: 45, dur: 6, fps: 15 },
      { q: 30, dur: 5, fps: 12 },
      { q: 18, dur: 4, fps: 10 },
    ];
    for (const a of attempts) {
      const vf = `scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000,fps=${a.fps}`;
      await ffmpeg([
        '-y', '-i', inputPath, '-t', String(a.dur), '-an',
        '-c:v', 'libwebp_anim', '-vf', vf, '-loop', '0',
        '-fps_mode', 'passthrough', '-q:v', String(a.q), out,
      ]);
      const st = await fsp.stat(out).catch(() => null);
      if (st && st.size > 0 && st.size <= maxStickerBytes) {
        return { buffer: await fsp.readFile(out), path: out };
      }
      await fsp.unlink(out).catch(() => {});
    }
    throw new Error('video terlalu besar untuk jadi stiker, coba video lebih pendek');
  }

  async function audioToOpus(inputPath, seconds = maxAudioSec) {
    const out = tmpFile('ogg');
    await ffmpeg([
      '-y', '-i', inputPath, '-t', String(Math.max(1, Math.min(maxAudioSec, seconds))),
      '-vn', '-c:a', 'libopus', '-b:a', '48k', '-ar', '48000', '-ac', '1', '-f', 'ogg', out,
    ]);
    const st = await fsp.stat(out).catch(() => null);
    if (!st || !st.size) throw new Error('audio kosong / tidak terbaca');
    const info = await ffprobeJson(out);
    const dur = Number(info?.format?.duration) || Number(seconds) || 5;
    return { buffer: await fsp.readFile(out), path: out, seconds: Math.max(1, Math.round(dur)) };
  }

  async function downloadToTmp(target, ext) {
    const buf = await downloadMediaMessage(target, 'buffer', {}, {
      logger,
      reuploadRequest: undefined,
    });
    const p = tmpFile(ext);
    await fsp.writeFile(p, buf);
    return { buffer: buf, path: p };
  }

  async function sendAudioSticker(sock, jid, webpBuffer, audioBuffer, opts = {}) {
    // variant cuma buat diagnosa (A = payload lengkap, B = tanpa ptt/waveform/messageContextInfo,
    // C = seperti B tapi isAnimated dimatikan). Default A.
    const variant = opts.variant || 'A';

    const [st, au] = await Promise.all([
      prepareWAMessageMedia({ sticker: webpBuffer }, { upload: sock.waUploadToServer }),
      prepareWAMessageMedia(
        { audio: audioBuffer, mimetype: 'audio/ogg; codecs=opus' },
        { upload: sock.waUploadToServer },
      ),
    ]);
    if (!st?.stickerMessage) throw new Error('upload stiker gagal');
    if (!au?.audioMessage) throw new Error('upload audio gagal');

    const audio = au.audioMessage;
    audio.mimetype = 'audio/ogg; codecs=opus';
    audio.seconds = Number(opts.seconds) || audio.seconds || 5;
    if (variant === 'A') {
      audio.ptt = true;
      if (!audio.waveform || !audio.waveform.length) audio.waveform = randomWaveform();
    }

    const sticker = st.stickerMessage;
    if (variant !== 'F') {
      sticker.isAnimated = variant === 'C' ? false : (opts.isAnimated ?? isAnimatedWebp(webpBuffer));
      sticker.width = 512;
      sticker.height = 512;
    }
    sticker.audioMessage = audio;

    const prepared = { stickerMessage: sticker };

    let content;
    if (variant === 'D') {
      // stiker biasa yang di dalamnya ada audio (tanpa pembungkus 134)
      content = { stickerMessage: sticker };
    } else if (variant === 'E') {
      // dua-duanya: field 26 dan field 134
      content = { stickerMessage: sticker, audioStickerMessage: { message: prepared } };
    } else {
      content = {
        __proto__: prepared, // biar baileys tetap mendeteksi ini "sticker"
        audioStickerMessage: { message: prepared },
      };
    }
    if (variant === 'A') content.messageContextInfo = { messageSecret: crypto.randomBytes(32) };

    return sock.relayMessage(jid, content, {});
  }

  return {
    collectMedia,
    imageToStickerWebp,
    videoToStickerWebp,
    audioToOpus,
    downloadToTmp,
    sendAudioSticker,
    ffprobeJson,
    tmpFile,
  };
}

// ambil media (gambar/video/stiker/audio) dari pesan langsung atau yang di-reply
export function collectMedia(msg) {
  const pick = (obj, target) => {
    if (obj.imageMessage) return { kind: 'image', target };
    if (obj.videoMessage) return { kind: 'video', target };
    if (obj.stickerMessage) return { kind: 'sticker', target };
    if (obj.audioMessage) return { kind: 'audio', target };
    return null;
  };
  const m = msg.message || {};
  const own = pick(m, msg);
  if (own) return own;

  const q = m.extendedTextMessage?.contextInfo;
  const quoted = q?.quotedMessage;
  if (quoted) {
    const t = {
      key: { remoteJid: msg.key.remoteJid, id: q.stanzaId, participant: q.participant, fromMe: false },
      message: quoted,
    };
    return pick(quoted, t);
  }
  return null;
}
