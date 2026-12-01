// Deteksi media yang mau dijadikan stiker: foto, video, atau stiker (bisa dari pesan
// langsung atau dari pesan yang di-reply). Dipisah dari sticker-bot.js biar bisa dites.
export function buildMediaTarget(msg) {
  const m = msg?.message || {};

  if (m.imageMessage) return { target: msg, type: 'image' };
  if (m.videoMessage) return { target: msg, type: 'video' };
  if (m.stickerMessage) return { target: msg, type: 'sticker' };

  // contextInfo bisa nempel di extendedText, foto, atau video (caption .s)
  const q = m.extendedTextMessage?.contextInfo
    || m.imageMessage?.contextInfo
    || m.videoMessage?.contextInfo;
  const quoted = q?.quotedMessage;
  if (!quoted) return null;

  const type = quoted.imageMessage ? 'image'
    : quoted.videoMessage ? 'video'
      : quoted.stickerMessage ? 'sticker'
        : null;
  if (!type) return null;

  return {
    type,
    target: {
      key: {
        remoteJid: msg.key.remoteJid,
        id: q.stanzaId,
        participant: q.participant,
        fromMe: false,
      },
      message: quoted,
    },
  };
}

// ukuran file yang diklaim pesan (byte). 0 kalau tidak ada info.
export function mediaSizeHint(target) {
  const m = target?.message || {};
  const node = m.imageMessage || m.videoMessage || m.stickerMessage || {};
  return Number(node.fileLength) || 0;
}
