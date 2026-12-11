import crypto from 'node:crypto';
import { verifySecret } from './db.mjs';
import { normalizeIp } from './lib/validators.mjs';

export const SESSION_COOKIE = 'ym_admin_sid';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILS = 6;

const loginAttempts = new Map();
setInterval(() => {
  const now = Date.now();
  for (const [ip, entry] of loginAttempts.entries()) {
    if (now - entry.firstAt > LOGIN_WINDOW_MS) {
      loginAttempts.delete(ip);
    }
  }
}, 5 * 60 * 1000).unref();

function sha256(str) {
  return crypto.createHash('sha256').update(str).digest('hex');
}

export function parseCookies(cookieHeader = '') {
  const out = {};
  for (const part of String(cookieHeader).split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

export function checkLoginRateLimit(ip) {
  const now = Date.now();
  const entry = loginAttempts.get(ip);
  if (!entry) return { allowed: true };
  if (now - entry.firstAt > LOGIN_WINDOW_MS) {
    loginAttempts.delete(ip);
    return { allowed: true };
  }
  if (entry.count >= LOGIN_MAX_FAILS) {
    const retryAfterSec = Math.ceil((LOGIN_WINDOW_MS - (now - entry.firstAt)) / 1000);
    return { allowed: false, retryAfterSec };
  }
  return { allowed: true };
}

export function recordLoginFailure(ip) {
  const now = Date.now();
  const entry = loginAttempts.get(ip);
  if (!entry || now - entry.firstAt > LOGIN_WINDOW_MS) {
    loginAttempts.set(ip, { count: 1, firstAt: now });
  } else {
    entry.count += 1;
  }
}

export function clearLoginFailures(ip) {
  loginAttempts.delete(ip);
}

export function authenticateCredentials(db, { username, password, adminKey = '' }) {
  const user = db.prepare('SELECT * FROM admin_users WHERE username = ?').get(String(username || '').trim());
  if (!user) return { ok: false, reason: '账号或密码错误' };
  if (!verifySecret(password || '', user.password_hash)) {
    return { ok: false, reason: '账号或密码错误' };
  }
  if (user.admin_key_hash) {
    if (!adminKey || !verifySecret(adminKey, user.admin_key_hash)) {
      return { ok: false, reason: '登录口令密钥不正确' };
    }
  }
  return { ok: true, user };
}

export function createSession(db, userId, req) {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = sha256(rawToken);
  const csrfToken = crypto.randomBytes(24).toString('hex');
  const now = Date.now();
  const expiresAt = now + SESSION_TTL_MS;
  const ip = normalizeIp(req.ip);
  const ua = String(req.headers['user-agent'] || '').slice(0, 240);

  // Clean expired sessions opportunistically
  db.prepare('DELETE FROM admin_sessions WHERE expires_at < ?').run(now);
  db.prepare(
    'INSERT INTO admin_sessions(token_hash, user_id, csrf_token, ip, user_agent, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(tokenHash, userId, csrfToken, ip, ua, now, expiresAt);

  return { rawToken, csrfToken, expiresAt };
}

export function getSessionFromRequest(db, req) {
  const cookies = parseCookies(req.headers.cookie);
  const rawToken = cookies[SESSION_COOKIE];
  if (!rawToken || rawToken.length < 32) return null;
  const tokenHash = sha256(rawToken);
  const now = Date.now();
  const row = db.prepare(`
    SELECT s.token_hash, s.user_id, s.csrf_token, s.expires_at, u.username,
           (CASE WHEN u.admin_key_hash != '' THEN 1 ELSE 0 END) AS has_admin_key
    FROM admin_sessions s
    JOIN admin_users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ?
  `).get(tokenHash, now);
  return row || null;
}

export function destroySession(db, req) {
  const cookies = parseCookies(req.headers.cookie);
  const rawToken = cookies[SESSION_COOKIE];
  if (rawToken) {
    db.prepare('DELETE FROM admin_sessions WHERE token_hash = ?').run(sha256(rawToken));
  }
}

export function destroyOtherSessions(db, userId, currentTokenHash = '') {
  if (currentTokenHash) {
    db.prepare('DELETE FROM admin_sessions WHERE user_id = ? AND token_hash != ?').run(userId, currentTokenHash);
  } else {
    db.prepare('DELETE FROM admin_sessions WHERE user_id = ?').run(userId);
  }
}

export function isSecureCookie(req) {
  if (process.env.COOKIE_SECURE === 'true') return true;
  if (process.env.COOKIE_SECURE === 'false') return false;
  return Boolean(req.secure || req.headers['x-forwarded-proto'] === 'https');
}

export function setSessionCookie(res, req, rawToken) {
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(rawToken)}`,
    'Path=/admin',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`
  ];
  if (isSecureCookie(req)) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(res, req) {
  const parts = [
    `${SESSION_COOKIE}=`,
    'Path=/admin',
    'HttpOnly',
    'SameSite=Strict',
    'Max-Age=0'
  ];
  if (isSecureCookie(req)) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function requireAdmin(db) {
  return (req, res, next) => {
    const session = getSessionFromRequest(db, req);
    if (!session) {
      return res.status(401).json({ error: '请先登录后台' });
    }
    const method = req.method.toUpperCase();
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
      const headerToken = String(req.headers['x-csrf-token'] || '');
      const a = Buffer.from(headerToken);
      const b = Buffer.from(session.csrf_token);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        return res.status(403).json({ error: 'CSRF 校验失败，请刷新页面重试' });
      }
    }
    req.adminSession = session;
    next();
  };
}
