import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import subsetFont from 'subset-font';
import { buildPublicPayload } from '../db.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SOURCE_FONT_PATH = path.resolve(__dirname, '..', 'assets', 'fonts', 'NotoSerifSC-Light.ttf');

const BASE_CHARS =
  ' !"#$%&\'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~' +
  '，。、；：？！“”‘’（）《》〈〉【】〖〗〔〕——…·「」『』—–•©↗←→↑↓' +
  '忆梦纸上起风星梦航线光影书房光学联络台云海彼岸山海之外仍有星光谢谢你一路看到这里' +
  '永字八法宋体衬线锐度测试核验晨曦手稿折纸碧海空间声景目录简洁版观看版换一句折纸启程返回序幕前往访问';

let cachedSourceFontBuf = null;
let activeTitleFont = null;
let pendingRefresh = null;

function getSourceFontBuffer() {
  if (!cachedSourceFontBuf) {
    cachedSourceFontBuf = fs.readFileSync(SOURCE_FONT_PATH);
  }
  return cachedSourceFontBuf;
}

export function collectPublicGlyphString(db) {
  const payload = buildPublicPayload(db);
  const chunks = [
    BASE_CHARS,
    payload.site.title,
    payload.site.subtitle,
    payload.site.copyrightHolder,
    payload.profile.name,
    payload.profile.enName,
    payload.profile.coverTitle,
    payload.profile.aboutTitle,
    ...(payload.profile.mottos || []),
    payload.headings.sitesTitle,
    payload.headings.sitesSubtitle,
    payload.headings.lifestyleTitle,
    payload.headings.friendsTitle,
    payload.headings.contactTitle,
    payload.headings.sponsorTitle,
  ];

  for (const act of payload.acts || []) {
    chunks.push(act.headline, act.subcopy);
  }
  for (const s of payload.sites || []) {
    chunks.push(s.name);
  }
  for (const f of payload.friends || []) {
    chunks.push(f.name);
  }
  if (payload.quote) {
    chunks.push(payload.quote.content, payload.quote.author);
  }

  try {
    const quotes = db.prepare('SELECT content, author FROM quotes WHERE enabled = 1').all();
    for (const q of quotes) {
      if (q.content) chunks.push(String(q.content));
      if (q.author) chunks.push(String(q.author));
    }
  } catch {
    // ignore if quotes table unavailable
  }

  try {
    const acts = db.prepare('SELECT headline, subcopy FROM acts').all();
    for (const a of acts) {
      if (a.headline) chunks.push(String(a.headline));
      if (a.subcopy) chunks.push(String(a.subcopy));
    }
  } catch {
    // ignore
  }

  const charSet = new Set();
  for (const piece of chunks) {
    if (!piece) continue;
    for (const ch of String(piece)) {
      const cp = ch.codePointAt(0) ?? 0;
      if (cp >= 0x20 && cp !== 0x7f) {
        charSet.add(ch);
      }
    }
  }
  return Array.from(charSet).sort().join('');
}

function pruneOldSubsets(fontsDir, keepFilename) {
  try {
    const files = fs
      .readdirSync(fontsDir)
      .filter((f) => /^title-[0-9a-f]+\.woff2$/i.test(f))
      .map((name) => {
        const full = path.join(fontsDir, name);
        const stat = fs.statSync(full);
        return { name, full, mtimeMs: stat.mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);

    let keptOther = 0;
    for (const item of files) {
      if (item.name === keepFilename) continue;
      if (keptOther < 1) {
        keptOther += 1;
        continue;
      }
      try {
        fs.unlinkSync(item.full);
      } catch {
        // ignore unlink race
      }
    }
  } catch {
    // ignore cleanup errors
  }
}

export async function refreshTitleFontSubset(db, dataDir) {
  const fontsDir = path.join(dataDir, 'fonts');
  fs.mkdirSync(fontsDir, { recursive: true });

  const sortedChars = collectPublicGlyphString(db);
  const hash = crypto.createHash('sha256').update(sortedChars, 'utf8').digest('hex').slice(0, 12);
  const filename = `title-${hash}.woff2`;
  const filePath = path.join(fontsDir, filename);
  const url = `/fonts/${filename}`;

  if (fs.existsSync(filePath)) {
    const stat = fs.statSync(filePath);
    if (stat.size > 128) {
      activeTitleFont = {
        url,
        hash,
        filePath,
        byteLength: stat.size,
        glyphCount: Array.from(sortedChars).length,
      };
      return activeTitleFont;
    }
  }

  const srcBuf = getSourceFontBuffer();
  const woff2Buf = await subsetFont(srcBuf, sortedChars, {
    targetFormat: 'woff2',
    noLayoutClosure: true,
    layoutFeatures: ['kern'],
  });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, woff2Buf);
  fs.renameSync(tmpPath, filePath);

  activeTitleFont = {
    url,
    hash,
    filePath,
    byteLength: woff2Buf.byteLength,
    glyphCount: Array.from(sortedChars).length,
  };
  pruneOldSubsets(fontsDir, filename);
  return activeTitleFont;
}

export function scheduleTitleFontRefresh(db, dataDir) {
  pendingRefresh = Promise.resolve(pendingRefresh)
    .catch(() => null)
    .then(() => refreshTitleFontSubset(db, dataDir))
    .catch((err) => {
      console.error('[font-subset] failed to refresh title subset:', err);
      return activeTitleFont;
    });
  return pendingRefresh;
}

export function getActiveTitleFont() {
  return activeTitleFont;
}
