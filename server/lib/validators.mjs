import crypto from 'node:crypto';

export function str(val, maxLen = 500, fallback = '') {
  if (val === null || val === undefined) return fallback;
  return String(val).trim().slice(0, maxLen);
}

export function boolInt(val, fallback = 0) {
  if (val === true || val === 1 || val === '1' || val === 'true') return 1;
  if (val === false || val === 0 || val === '0' || val === 'false') return 0;
  return fallback;
}

export function intRange(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

export function isSafeUrl(raw, { allowEmpty = true, allowRelative = true, allowTencent = false } = {}) {
  const s = String(raw ?? '').trim();
  if (!s) return allowEmpty;
  if (allowRelative && s.startsWith('/') && !s.startsWith('//')) return true;
  try {
    const u = new URL(s);
    const allowed = new Set(['http:', 'https:', 'mailto:']);
    if (allowTencent) allowed.add('tencent:');
    return allowed.has(u.protocol);
  } catch {
    return false;
  }
}

export function sanitizeUrl(raw, opts = {}) {
  const s = str(raw, 1000, '');
  return isSafeUrl(s, opts) ? s : '';
}

export function detectImageType(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
    buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
  ) {
    return { ext: 'png', mime: 'image/png' };
  }
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: 'jpg', mime: 'image/jpeg' };
  }
  // WebP: RIFF....WEBP
  if (
    buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
    buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
  ) {
    return { ext: 'webp', mime: 'image/webp' };
  }
  return null;
}

export function randomUploadName(ext) {
  return `${Date.now().toString(36)}_${crypto.randomBytes(8).toString('hex')}.${ext}`;
}

export function escapeHtml(raw) {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function safeJsonForScript(obj) {
  return JSON.stringify(obj)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function parseUserAgentOS(ua = '') {
  const s = String(ua);
  if (/Windows NT/i.test(s)) return 'Windows';
  if (/iPhone|iPad|iPod/i.test(s)) return 'iOS';
  if (/Android/i.test(s)) return 'Android';
  if (/Mac OS X|Macintosh/i.test(s)) return 'macOS';
  if (/Linux/i.test(s)) return 'Linux';
  if (/bot|crawl|spider|curl|wget/i.test(s)) return 'Bot/CLI';
  return 'Other';
}

export function normalizeIp(raw) {
  const s = String(raw || '').trim();
  if (!s) return '0.0.0.0';
  return s.replace(/^::ffff:/, '').slice(0, 64);
}
