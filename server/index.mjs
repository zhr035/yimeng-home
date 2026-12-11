import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { initDatabase, getConfigMap, buildPublicPayload } from './db.mjs';
import { createPublicRouter } from './routes/public.mjs';
import { createAdminRouter } from './routes/admin.mjs';
import { renderPublicHtml } from './lib/ssr.mjs';
import { createCompressionMiddleware } from './lib/compression.mjs';
import { refreshTitleFontSubset, scheduleTitleFontRefresh, getActiveTitleFont } from './lib/font-subset.mjs';
import { normalizeIp, parseUserAgentOS } from './lib/validators.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const PUBLIC_DIST_DIR = path.join(ROOT_DIR, 'dist', 'public');
const ADMIN_DIST_DIR = path.join(ROOT_DIR, 'dist', 'admin');
const DATA_DIR = path.resolve(ROOT_DIR, process.env.DATA_DIR || './data');
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const FONTS_DIR = path.join(DATA_DIR, 'fonts');

const PORT = Number(process.env.PORT || 3099);
const HOST = process.env.HOST || '127.0.0.1';

const db = initDatabase(DATA_DIR);

// Lightweight in-memory public payload cache (invalidated immediately on any admin write)
let cachedPublicPayload = null;
function getCachedPublicPayload() {
  if (!cachedPublicPayload) {
    cachedPublicPayload = buildPublicPayload(db);
  }
  return cachedPublicPayload;
}
function invalidateCache() {
  cachedPublicPayload = null;
  scheduleTitleFontRefresh(db, DATA_DIR);
}

// Per-IP sliding-window rate limiter & visitor recorder
const ipBuckets = new Map();
const IP_BUCKET_SWEEP_MS = 5 * 60 * 1000;
setInterval(() => {
  const cfg = getConfigMap(db);
  const windowMs = Number(cfg.rate_window_sec || 60) * 1000;
  const now = Date.now();
  for (const [ip, bucket] of ipBuckets.entries()) {
    if (now - bucket.start > windowMs) {
      ipBuckets.delete(ip);
    }
  }
}, IP_BUCKET_SWEEP_MS).unref();

function isLocalAddress(ip) {
  return ip === '127.0.0.1' || ip === '::1' || ip === 'localhost';
}

function checkIpGuard(req, res, next) {
  if (req.path.startsWith('/admin') || req.path === '/api/public/health') {
    return next();
  }
  const ip = normalizeIp(req.ip);
  const now = Date.now();

  // Check explicit ban list
  const ban = db.prepare('SELECT reason, expires_at FROM banned_ips WHERE ip = ?').get(ip);
  if (ban) {
    if (ban.expires_at === 0 || ban.expires_at > now) {
      return res.status(403).type('text/plain; charset=utf-8').send('Access temporarily restricted.');
    }
    db.prepare('DELETE FROM banned_ips WHERE ip = ?').run(ip);
  }

  // Sliding window rate check for public HTML & API requests (skip static layer images & local QA)
  if (!isLocalAddress(ip) && (req.path === '/' || req.path.startsWith('/api/public/'))) {
    const cfg = getConfigMap(db);
    const windowMs = Number(cfg.rate_window_sec || 60) * 1000;
    const maxVisits = Number(cfg.rate_max_visits || 120);
    const banMs = Number(cfg.rate_ban_sec || 180) * 1000;

    let bucket = ipBuckets.get(ip);
    if (!bucket || now - bucket.start > windowMs) {
      bucket = { start: now, count: 1 };
      ipBuckets.set(ip, bucket);
    } else {
      bucket.count += 1;
      if (bucket.count > maxVisits) {
        db.prepare(
          'INSERT INTO banned_ips(ip, reason, expires_at, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(ip) DO UPDATE SET reason=excluded.reason, expires_at=excluded.expires_at, created_at=excluded.created_at'
        ).run(ip, '触发频率限制自动封禁', now + banMs, now);
        ipBuckets.delete(ip);
        return res.status(429).type('text/plain; charset=utf-8').send('Too many requests.');
      }
    }
  }
  next();
}

function recordPageVisit(req) {
  // Skip admin preview iframes & automated QA captures from polluting real visitor counts
  if (req.query && (req.query.preview === '1' || req.query.screenshot === '1')) return;
  const ip = normalizeIp(req.ip);
  const ua = String(req.headers['user-agent'] || '').slice(0, 240);
  const os = parseUserAgentOS(ua);
  const now = Date.now();
  const day = new Date().toISOString().slice(0, 10);

  db.prepare(`
    INSERT INTO visitors(ip, visit_count, last_os, last_path, last_ua, first_seen, last_seen)
    VALUES (?, 1, ?, ?, ?, ?, ?)
    ON CONFLICT(ip) DO UPDATE SET
      visit_count = visit_count + 1,
      last_os = excluded.last_os,
      last_path = excluded.last_path,
      last_ua = excluded.last_ua,
      last_seen = excluded.last_seen
  `).run(ip, os, req.path || '/', ua, now, now);

  const inserted = db.prepare('INSERT OR IGNORE INTO daily_visitors(day, ip) VALUES (?, ?)').run(day, ip);
  const uvDelta = inserted.changes > 0 ? 1 : 0;
  db.prepare(`
    INSERT INTO daily_stats(day, pv, uv) VALUES (?, 1, ?)
    ON CONFLICT(day) DO UPDATE SET pv = pv + 1, uv = uv + excluded.uv
  `).run(day, uvDelta);
}

const app = express();
app.disable('x-powered-by');
if (process.env.TRUST_PROXY !== '0') {
  app.set('trust proxy', Number(process.env.TRUST_PROXY) || 1);
}

// Security headers across all routes
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});

// Brotli (br) & Gzip response compression across HTML, JSON APIs & JS/CSS assets
app.use(createCompressionMiddleware());

app.use(express.json({ limit: '1mb' }));
app.use(checkIpGuard);

// Public & Admin APIs
app.use('/api/public', createPublicRouter(db, getCachedPublicPayload));
app.use('/admin/api', createAdminRouter(db, DATA_DIR, invalidateCache));

// Safely serve uploaded images (raster only, strict CSP)
app.use('/uploads', express.static(UPLOADS_DIR, {
  dotfiles: 'deny',
  index: false,
  setHeaders(res) {
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'none'");
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
  }
}));

// Serve self-hosted dynamic WOFF2 title font subsets
app.use('/fonts', express.static(FONTS_DIR, {
  dotfiles: 'deny',
  index: false,
  setHeaders(res, filePath) {
    if (filePath.endsWith('.woff2')) {
      res.setHeader('Content-Type', 'font/woff2');
    }
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
  }
}));

// Serve built Admin SPA at /admin
app.use('/admin', express.static(ADMIN_DIST_DIR, { index: 'index.html' }));
app.get(/^\/admin(?:\/.*)?$/, (req, res) => {
  const adminIndex = path.join(ADMIN_DIST_DIR, 'index.html');
  if (fs.existsSync(adminIndex)) {
    res.setHeader('Cache-Control', 'no-store');
    return res.sendFile(adminIndex);
  }
  res.status(503).type('text/plain; charset=utf-8').send('Admin panel not built yet. Run: npm run build:admin');
});

// SSR-hydrated public homepage (GET / and /index.html)
function resolvePublicTemplatePath() {
  const built = path.join(PUBLIC_DIST_DIR, 'index.html');
  if (fs.existsSync(built)) return built;
  return path.join(PUBLIC_DIR, 'index.html');
}

function handleHome(req, res) {
  try {
    recordPageVisit(req);
    const payload = getCachedPublicPayload();
    const cfg = getConfigMap(db);
    const nonce = crypto.randomBytes(16).toString('base64');
    const isDevEnv = process.env.NODE_ENV !== 'production';
    const configuredDebugToken = String(cfg.debug_token || '').trim();
    const queryDebugToken = typeof req.query?.debug === 'string' ? req.query.debug : '';
    const debugAllowed =
      isDevEnv || Boolean(configuredDebugToken && queryDebugToken && queryDebugToken === configuredDebugToken);

    const html = renderPublicHtml(resolvePublicTemplatePath(), payload, cfg, {
      nonce,
      titleFont: getActiveTitleFont(),
      debugAllowed,
    });
    if (payload.modules.customCode) {
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'self' https: http:; img-src 'self' data: blob: https: http:; font-src 'self' data: https: http:; worker-src 'self' blob:; style-src 'self' 'unsafe-inline' https: http:; script-src 'self' 'unsafe-inline' 'unsafe-eval' https: http:"
      );
    } else {
      res.setHeader(
        'Content-Security-Policy',
        `default-src 'self'; img-src 'self' data: blob:; font-src 'self'; worker-src 'self'; connect-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'nonce-${nonce}'`
      );
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.send(html);
  } catch (err) {
    console.error('[SSR Error]', err);
    res.status(500).type('text/plain; charset=utf-8').send('Internal Server Error');
  }
}

app.get('/', handleHome);
app.get('/index.html', handleHome);

// Static public assets (Vite-built 3D cinema bundles first, then static brand assets & favicon)
app.use('/assets', express.static(path.join(PUBLIC_DIST_DIR, 'assets'), {
  maxAge: '30d',
  immutable: true
}));
app.use('/assets', express.static(path.join(PUBLIC_DIR, 'assets'), {
  maxAge: '30d',
  immutable: true
}));
app.use(express.static(PUBLIC_DIST_DIR, { index: false }));
app.use(express.static(PUBLIC_DIR, { index: false }));

// Fallback 404
app.use((_req, res) => {
  res.status(404).type('text/plain; charset=utf-8').send('404 Not Found');
});

await refreshTitleFontSubset(db, DATA_DIR).catch((err) => {
  console.error('[font-subset] startup generation failed:', err);
});

app.listen(PORT, HOST, () => {
  console.log(`[yimeng-home] listening on http://${HOST}:${PORT} (data: ${DATA_DIR})`);
});
