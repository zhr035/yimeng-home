import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import {
  ACT_DEFINITIONS,
  getConfigMap,
  setConfigEntries,
  hashSecret,
  verifySecret
} from '../db.mjs';
import {
  authenticateCredentials,
  checkLoginRateLimit,
  recordLoginFailure,
  clearLoginFailures,
  createSession,
  destroySession,
  destroyOtherSessions,
  getSessionFromRequest,
  setSessionCookie,
  clearSessionCookie,
  requireAdmin
} from '../auth.mjs';
import {
  str,
  boolInt,
  intRange,
  sanitizeUrl,
  detectImageType,
  randomUploadName,
  normalizeIp
} from '../lib/validators.mjs';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024, files: 1 }
});

export function createAdminRouter(db, dataDir, invalidateCache) {
  const router = express.Router();
  const uploadsDir = path.join(dataDir, 'uploads');

  // ---------- Auth endpoints ----------
  router.get('/session', (req, res) => {
    const session = getSessionFromRequest(db, req);
    if (!session) {
      return res.status(401).json({ authenticated: false });
    }
    res.json({
      authenticated: true,
      username: session.username,
      hasAdminKey: Boolean(session.has_admin_key),
      csrfToken: session.csrf_token
    });
  });

  router.get('/auth-meta', (_req, res) => {
    const row = db.prepare("SELECT COUNT(*) AS c FROM admin_users WHERE admin_key_hash != ''").get();
    res.json({ requireAdminKey: row.c > 0 });
  });

  router.post('/login', (req, res) => {
    const ip = normalizeIp(req.ip);
    const limit = checkLoginRateLimit(ip);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSec));
      return res.status(429).json({ error: `尝试次数过多，请 ${limit.retryAfterSec} 秒后重试` });
    }
    const { username, password, adminKey } = req.body || {};
    const auth = authenticateCredentials(db, { username, password, adminKey });
    if (!auth.ok) {
      recordLoginFailure(ip);
      return res.status(401).json({ error: auth.reason });
    }
    clearLoginFailures(ip);
    const sess = createSession(db, auth.user.id, req);
    setSessionCookie(res, req, sess.rawToken);
    res.json({
      ok: true,
      username: auth.user.username,
      hasAdminKey: Boolean(auth.user.admin_key_hash),
      csrfToken: sess.csrfToken
    });
  });

  router.post('/logout', (req, res) => {
    destroySession(db, req);
    clearSessionCookie(res, req);
    res.json({ ok: true });
  });

  // Everything below requires valid admin session + CSRF on mutating methods
  router.use(requireAdmin(db));

  // ---------- Overview dashboard ----------
  router.get('/overview', (_req, res) => {
    const cfg = getConfigMap(db);
    const totals = db.prepare('SELECT COALESCE(SUM(pv), 0) AS totalPv, COALESCE(SUM(uv), 0) AS totalUv FROM daily_stats').get();
    const today = new Date().toISOString().slice(0, 10);
    const todayRow = db.prepare('SELECT pv, uv FROM daily_stats WHERE day = ?').get(today) || { pv: 0, uv: 0 };
    const trend = db.prepare('SELECT day, pv, uv FROM daily_stats ORDER BY day DESC LIMIT 14').all().reverse();
    const uniqueIps = db.prepare('SELECT COUNT(*) AS c FROM visitors').get().c;
    const bannedCount = db.prepare('SELECT COUNT(*) AS c FROM banned_ips WHERE expires_at = 0 OR expires_at > ?').get(Date.now()).c;
    const recentVisitors = db.prepare('SELECT * FROM visitors ORDER BY last_seen DESC LIMIT 10').all();
    const counts = {
      sites: db.prepare('SELECT COUNT(*) AS c FROM sites WHERE enabled = 1').get().c,
      contacts: db.prepare('SELECT COUNT(*) AS c FROM contacts WHERE enabled = 1').get().c,
      quotes: db.prepare('SELECT COUNT(*) AS c FROM quotes WHERE enabled = 1').get().c,
      friends: db.prepare('SELECT COUNT(*) AS c FROM friends WHERE enabled = 1').get().c
    };

    const launchTs = Date.parse(cfg.launch_date || '2026-09-30');
    const runningDays = Number.isFinite(launchTs)
      ? Math.max(1, Math.floor((Date.now() - launchTs) / 86400000) + 1)
      : 1;

    res.json({
      totalPv: totals.totalPv,
      totalUv: totals.totalUv,
      todayPv: todayRow.pv,
      todayUv: todayRow.uv,
      uniqueIps,
      bannedCount,
      runningDays,
      siteEnabled: cfg.site_enabled !== '0',
      icpNumber: cfg.icp_number || '',
      policeNumber: cfg.police_number || '',
      customCodeEnabled: cfg.enable_custom_code === '1',
      counts,
      trend,
      recentVisitors
    });
  });

  router.post('/cache/clear', (_req, res) => {
    invalidateCache();
    res.json({ ok: true, message: '页面与数据缓存已刷新' });
  });

  // ---------- Unified Config (Basic, Filing, Profile, Modules, Sponsor, Custom Code, Rate Limit) ----------
  router.get('/config', (_req, res) => {
    res.json(getConfigMap(db));
  });

  router.put('/config', (req, res) => {
    const b = req.body || {};
    const updates = {};

    const textLimits = {
      site_title: 120,
      site_subtitle: 200,
      keywords: 300,
      description: 400,
      maintenance_notice: 300,
      icp_number: 80,
      police_number: 80,
      police_code: 40,
      launch_date: 20,
      copyright_holder: 80,
      profile_name: 60,
      profile_en: 60,
      cover_title: 24,
      about_title: 80,
      about_content: 1200,
      location: 80,
      role_line: 120,
      sites_title: 80,
      sites_subtitle: 240,
      lifestyle_title: 80,
      lifestyle_subtitle: 240,
      friends_title: 80,
      contact_title: 80,
      contact_subtitle: 240,
      sponsor_title: 80,
      sponsor_desc: 300,
      custom_head_html: 16000,
      custom_css: 32000,
      custom_footer_html: 32000,
      custom_footer_js: 32000
    };

    for (const [k, maxLen] of Object.entries(textLimits)) {
      if (k in b) updates[k] = str(b[k], maxLen);
    }

    const urlKeys = ['favicon_url', 'icp_url', 'avatar_url', 'sponsor_qr_url'];
    for (const k of urlKeys) {
      if (k in b) {
        const cleaned = sanitizeUrl(b[k], { allowEmpty: true, allowRelative: true });
        if (b[k] && !cleaned) {
          return res.status(400).json({ error: `字段 ${k} 包含不安全的链接协议` });
        }
        updates[k] = cleaned;
      }
    }

    const boolKeys = [
      'site_enabled',
      'loader_enabled',
      'show_about',
      'show_quote',
      'show_sites',
      'show_lifestyle',
      'show_friends',
      'show_sponsor',
      'enable_custom_code'
    ];
    for (const k of boolKeys) {
      if (k in b) updates[k] = String(boolInt(b[k]));
    }

    if ('quality_cap' in b) {
      updates.quality_cap = ['auto', 'high', 'low', 'static'].includes(b.quality_cap)
        ? b.quality_cap
        : 'auto';
    }

    if ('mottos' in b && Array.isArray(b.mottos)) {
      const cleaned = b.mottos.map((m) => str(m, 140)).filter(Boolean).slice(0, 12);
      updates.mottos_json = JSON.stringify(cleaned.length ? cleaned : ['我热爱你所热爱的一切！']);
    } else if ('mottos_json' in b) {
      try {
        const parsed = JSON.parse(b.mottos_json);
        if (Array.isArray(parsed)) {
          updates.mottos_json = JSON.stringify(parsed.map((m) => str(m, 140)).filter(Boolean).slice(0, 12));
        }
      } catch {
        return res.status(400).json({ error: '座右铭格式无效' });
      }
    }

    if ('rate_window_sec' in b) updates.rate_window_sec = String(intRange(b.rate_window_sec, 10, 3600, 60));
    if ('rate_max_visits' in b) updates.rate_max_visits = String(intRange(b.rate_max_visits, 10, 5000, 120));
    if ('rate_ban_sec' in b) updates.rate_ban_sec = String(intRange(b.rate_ban_sec, 30, 86400, 180));

    setConfigEntries(db, updates);
    invalidateCache();
    res.json({ ok: true, config: getConfigMap(db) });
  });

  // ---------- Sites (旗下公开空间) ----------
  router.get('/sites', (_req, res) => {
    res.json(db.prepare('SELECT * FROM sites ORDER BY sort_order ASC, id ASC').all());
  });

  router.post('/sites', (req, res) => {
    const b = req.body || {};
    const name = str(b.name, 80);
    const url = sanitizeUrl(b.url, { allowEmpty: false, allowRelative: false });
    if (!name || !url) return res.status(400).json({ error: '站点名称和有效链接（http/https）为必填项' });
    const iconUrl = sanitizeUrl(b.icon_url, { allowEmpty: true, allowRelative: true });
    const beaconStyle = ['auto', 'stone', 'bronze', 'observatory'].includes(b.beacon_style)
      ? b.beacon_style
      : 'auto';
    const beaconColor = ['auto', 'amber', 'azure', 'ivory', 'cinnabar'].includes(b.beacon_color)
      ? b.beacon_color
      : 'auto';
    const info = db.prepare(
      'INSERT INTO sites(name, subtitle, description, url, icon_url, beacon_style, beacon_color, sort_order, enabled) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      name,
      str(b.subtitle, 100),
      str(b.description, 300),
      url,
      iconUrl,
      beaconStyle,
      beaconColor,
      intRange(b.sort_order, -999, 9999, 0),
      boolInt(b.enabled, 1)
    );
    invalidateCache();
    res.json(db.prepare('SELECT * FROM sites WHERE id = ?').get(info.lastInsertRowid));
  });

  router.put('/sites/:id', (req, res) => {
    const id = Number(req.params.id);
    const b = req.body || {};
    const name = str(b.name, 80);
    const url = sanitizeUrl(b.url, { allowEmpty: false, allowRelative: false });
    if (!name || !url) return res.status(400).json({ error: '站点名称和有效链接（http/https）为必填项' });
    const iconUrl = sanitizeUrl(b.icon_url, { allowEmpty: true, allowRelative: true });
    const existing = db.prepare('SELECT beacon_style, beacon_color FROM sites WHERE id = ?').get(id);
    const rawStyle = b.beacon_style ?? existing?.beacon_style ?? 'auto';
    const rawColor = b.beacon_color ?? existing?.beacon_color ?? 'auto';
    const beaconStyle = ['auto', 'stone', 'bronze', 'observatory'].includes(rawStyle)
      ? rawStyle
      : 'auto';
    const beaconColor = ['auto', 'amber', 'azure', 'ivory', 'cinnabar'].includes(rawColor)
      ? rawColor
      : 'auto';
    db.prepare(
      'UPDATE sites SET name=?, subtitle=?, description=?, url=?, icon_url=?, beacon_style=?, beacon_color=?, sort_order=?, enabled=? WHERE id=?'
    ).run(
      name,
      str(b.subtitle, 100),
      str(b.description, 300),
      url,
      iconUrl,
      beaconStyle,
      beaconColor,
      intRange(b.sort_order, -999, 9999, 0),
      boolInt(b.enabled, 1),
      id
    );
    invalidateCache();
    res.json(db.prepare('SELECT * FROM sites WHERE id = ?').get(id));
  });

  router.delete('/sites/:id', (req, res) => {
    db.prepare('DELETE FROM sites WHERE id = ?').run(Number(req.params.id));
    invalidateCache();
    res.json({ ok: true });
  });

  // ---------- Contacts (联系入口) ----------
  router.get('/contacts', (_req, res) => {
    res.json(db.prepare('SELECT * FROM contacts ORDER BY sort_order ASC, id ASC').all());
  });

  router.post('/contacts', (req, res) => {
    const b = req.body || {};
    const label = str(b.label, 60);
    if (!label) return res.status(400).json({ error: '名称不能为空' });
    const url = sanitizeUrl(b.url, { allowEmpty: true, allowRelative: true, allowTencent: true });
    const qrUrl = sanitizeUrl(b.qr_url, { allowEmpty: true, allowRelative: true });
    const iconType = ['email', 'qq', 'wechat', 'github', 'bilibili', 'telegram', 'link'].includes(b.icon_type)
      ? b.icon_type
      : 'link';
    const actionType = ['link', 'copy', 'copy_and_link', 'qr'].includes(b.action_type)
      ? b.action_type
      : 'link';
    const info = db.prepare(
      'INSERT INTO contacts(label, value, url, icon_type, action_type, qr_url, sort_order, enabled) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(label, str(b.value, 160), url, iconType, actionType, qrUrl, intRange(b.sort_order, -999, 9999, 0), boolInt(b.enabled, 1));
    invalidateCache();
    res.json(db.prepare('SELECT * FROM contacts WHERE id = ?').get(info.lastInsertRowid));
  });

  router.put('/contacts/:id', (req, res) => {
    const id = Number(req.params.id);
    const b = req.body || {};
    const label = str(b.label, 60);
    if (!label) return res.status(400).json({ error: '名称不能为空' });
    const url = sanitizeUrl(b.url, { allowEmpty: true, allowRelative: true, allowTencent: true });
    const qrUrl = sanitizeUrl(b.qr_url, { allowEmpty: true, allowRelative: true });
    const iconType = ['email', 'qq', 'wechat', 'github', 'bilibili', 'telegram', 'link'].includes(b.icon_type)
      ? b.icon_type
      : 'link';
    const actionType = ['link', 'copy', 'copy_and_link', 'qr'].includes(b.action_type)
      ? b.action_type
      : 'link';
    db.prepare(
      'UPDATE contacts SET label=?, value=?, url=?, icon_type=?, action_type=?, qr_url=?, sort_order=?, enabled=? WHERE id=?'
    ).run(label, str(b.value, 160), url, iconType, actionType, qrUrl, intRange(b.sort_order, -999, 9999, 0), boolInt(b.enabled, 1), id);
    invalidateCache();
    res.json(db.prepare('SELECT * FROM contacts WHERE id = ?').get(id));
  });

  router.delete('/contacts/:id', (req, res) => {
    db.prepare('DELETE FROM contacts WHERE id = ?').run(Number(req.params.id));
    invalidateCache();
    res.json({ ok: true });
  });

  // ---------- Quotes (本地每日一言库) ----------
  router.get('/quotes', (_req, res) => {
    res.json(db.prepare('SELECT * FROM quotes ORDER BY id DESC').all());
  });

  router.post('/quotes', (req, res) => {
    const b = req.body || {};
    const content = str(b.content, 240);
    if (!content) return res.status(400).json({ error: '语录内容不能为空' });
    const info = db.prepare('INSERT INTO quotes(content, author, enabled) VALUES (?, ?, ?)').run(
      content,
      str(b.author, 60),
      boolInt(b.enabled, 1)
    );
    invalidateCache();
    res.json(db.prepare('SELECT * FROM quotes WHERE id = ?').get(info.lastInsertRowid));
  });

  router.put('/quotes/:id', (req, res) => {
    const id = Number(req.params.id);
    const b = req.body || {};
    const content = str(b.content, 240);
    if (!content) return res.status(400).json({ error: '语录内容不能为空' });
    db.prepare('UPDATE quotes SET content=?, author=?, enabled=? WHERE id=?').run(
      content,
      str(b.author, 60),
      boolInt(b.enabled, 1),
      id
    );
    invalidateCache();
    res.json(db.prepare('SELECT * FROM quotes WHERE id = ?').get(id));
  });

  router.delete('/quotes/:id', (req, res) => {
    db.prepare('DELETE FROM quotes WHERE id = ?').run(Number(req.params.id));
    invalidateCache();
    res.json({ ok: true });
  });

  // ---------- Lifestyle / Routine & Interests (日常节律与志趣) ----------
  router.get('/lifestyle', (_req, res) => {
    res.json(db.prepare('SELECT * FROM lifestyle_items ORDER BY kind ASC, sort_order ASC, id ASC').all());
  });

  router.post('/lifestyle', (req, res) => {
    const b = req.body || {};
    const kind = b.kind === 'interest' ? 'interest' : 'routine';
    const label = str(b.label, 80);
    if (!label) return res.status(400).json({ error: '标题不能为空' });
    const info = db.prepare(
      'INSERT INTO lifestyle_items(kind, label, detail, pct, sort_order, enabled) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(kind, label, str(b.detail, 200), intRange(b.pct, 0, 100, 100), intRange(b.sort_order, -999, 9999, 0), boolInt(b.enabled, 1));
    invalidateCache();
    res.json(db.prepare('SELECT * FROM lifestyle_items WHERE id = ?').get(info.lastInsertRowid));
  });

  router.put('/lifestyle/:id', (req, res) => {
    const id = Number(req.params.id);
    const b = req.body || {};
    const kind = b.kind === 'interest' ? 'interest' : 'routine';
    const label = str(b.label, 80);
    if (!label) return res.status(400).json({ error: '标题不能为空' });
    db.prepare(
      'UPDATE lifestyle_items SET kind=?, label=?, detail=?, pct=?, sort_order=?, enabled=? WHERE id=?'
    ).run(kind, label, str(b.detail, 200), intRange(b.pct, 0, 100, 100), intRange(b.sort_order, -999, 9999, 0), boolInt(b.enabled, 1), id);
    invalidateCache();
    res.json(db.prepare('SELECT * FROM lifestyle_items WHERE id = ?').get(id));
  });

  router.delete('/lifestyle/:id', (req, res) => {
    db.prepare('DELETE FROM lifestyle_items WHERE id = ?').run(Number(req.params.id));
    invalidateCache();
    res.json({ ok: true });
  });

  // ---------- Friends (友情链接) ----------
  router.get('/friends', (_req, res) => {
    res.json(db.prepare('SELECT * FROM friends ORDER BY sort_order ASC, id ASC').all());
  });

  router.post('/friends', (req, res) => {
    const b = req.body || {};
    const name = str(b.name, 80);
    const url = sanitizeUrl(b.url, { allowEmpty: false, allowRelative: false });
    if (!name || !url) return res.status(400).json({ error: '友链名称和有效链接为必填项' });
    const avatarUrl = sanitizeUrl(b.avatar_url, { allowEmpty: true, allowRelative: true });
    const info = db.prepare(
      'INSERT INTO friends(name, description, url, avatar_url, contact, sort_order, enabled) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(name, str(b.description, 240), url, avatarUrl, str(b.contact, 120), intRange(b.sort_order, -999, 9999, 0), boolInt(b.enabled, 1));
    invalidateCache();
    res.json(db.prepare('SELECT * FROM friends WHERE id = ?').get(info.lastInsertRowid));
  });

  router.put('/friends/:id', (req, res) => {
    const id = Number(req.params.id);
    const b = req.body || {};
    const name = str(b.name, 80);
    const url = sanitizeUrl(b.url, { allowEmpty: false, allowRelative: false });
    if (!name || !url) return res.status(400).json({ error: '友链名称和有效链接为必填项' });
    const avatarUrl = sanitizeUrl(b.avatar_url, { allowEmpty: true, allowRelative: true });
    db.prepare(
      'UPDATE friends SET name=?, description=?, url=?, avatar_url=?, contact=?, sort_order=?, enabled=? WHERE id=?'
    ).run(name, str(b.description, 240), url, avatarUrl, str(b.contact, 120), intRange(b.sort_order, -999, 9999, 0), boolInt(b.enabled, 1), id);
    invalidateCache();
    res.json(db.prepare('SELECT * FROM friends WHERE id = ?').get(id));
  });

  router.delete('/friends/:id', (req, res) => {
    db.prepare('DELETE FROM friends WHERE id = ?').run(Number(req.params.id));
    invalidateCache();
    res.json({ ok: true });
  });

  // ---------- Sponsors (赞赏名单) ----------
  router.get('/sponsors', (_req, res) => {
    res.json(db.prepare('SELECT * FROM sponsors ORDER BY id DESC').all());
  });

  router.post('/sponsors', (req, res) => {
    const b = req.body || {};
    const name = str(b.name, 80);
    if (!name) return res.status(400).json({ error: '致谢名称不能为空' });
    const info = db.prepare(
      'INSERT INTO sponsors(name, amount, message, avatar_url) VALUES (?, ?, ?, ?)'
    ).run(name, str(b.amount, 40), str(b.message, 200), sanitizeUrl(b.avatar_url, { allowEmpty: true, allowRelative: true }));
    invalidateCache();
    res.json(db.prepare('SELECT * FROM sponsors WHERE id = ?').get(info.lastInsertRowid));
  });

  router.delete('/sponsors/:id', (req, res) => {
    db.prepare('DELETE FROM sponsors WHERE id = ?').run(Number(req.params.id));
    invalidateCache();
    res.json({ ok: true });
  });

  // ---------- 3D Director Console (五幕文案、开关与光照情绪) ----------
  const actMetaByKey = new Map(ACT_DEFINITIONS.map((d) => [d.key, d]));

  router.get('/acts', (_req, res) => {
    const rows = db.prepare('SELECT * FROM acts ORDER BY sort_order ASC').all();
    res.json(
      rows.map((r) => {
        const meta = actMetaByKey.get(r.key);
        const lockEnabled = Boolean(meta?.lockEnabled);
        return {
          key: r.key,
          sort_order: r.sort_order,
          name: meta?.name || r.key,
          lockEnabled,
          enabled: lockEnabled ? 1 : Number(r.enabled) !== 0 ? 1 : 0,
          headline: r.headline,
          subcopy: r.subcopy,
          lighting_mood: r.lighting_mood || 'default'
        };
      })
    );
  });

  router.put('/acts/:key', (req, res) => {
    const key = str(req.params.key, 16);
    const existing = db.prepare('SELECT * FROM acts WHERE key = ?').get(key);
    if (!existing) return res.status(404).json({ error: '幕次不存在' });
    const meta = actMetaByKey.get(key);
    const lockEnabled = Boolean(meta?.lockEnabled);
    const b = req.body || {};
    const enabled = lockEnabled ? 1 : boolInt(b.enabled ?? existing.enabled, 1);
    const headline = str(b.headline ?? existing.headline, 120);
    const subcopy = str(b.subcopy ?? existing.subcopy, 500);
    const lightingMood = str(b.lighting_mood ?? existing.lighting_mood ?? 'default', 40) || 'default';
    db.prepare(
      'UPDATE acts SET enabled=?, headline=?, subcopy=?, lighting_mood=? WHERE key=?'
    ).run(enabled, headline, subcopy, lightingMood, key);
    invalidateCache();
    const updated = db.prepare('SELECT * FROM acts WHERE key = ?').get(key);
    res.json({
      key: updated.key,
      sort_order: updated.sort_order,
      name: meta?.name || updated.key,
      lockEnabled,
      enabled: lockEnabled ? 1 : Number(updated.enabled) !== 0 ? 1 : 0,
      headline: updated.headline,
      subcopy: updated.subcopy,
      lighting_mood: updated.lighting_mood || 'default'
    });
  });

  // ---------- Visitors & IP Guard (访问信息与封禁) ----------
  router.get('/visitors', (_req, res) => {
    const visitors = db.prepare('SELECT * FROM visitors ORDER BY last_seen DESC LIMIT 200').all();
    const banned = db.prepare('SELECT * FROM banned_ips ORDER BY created_at DESC').all();
    const cfg = getConfigMap(db);
    res.json({
      visitors,
      banned,
      rateLimit: {
        windowSec: Number(cfg.rate_window_sec || 60),
        maxVisits: Number(cfg.rate_max_visits || 120),
        banSec: Number(cfg.rate_ban_sec || 180)
      }
    });
  });

  router.post('/visitors/ban', (req, res) => {
    const ip = normalizeIp(req.body?.ip);
    if (!ip || ip === '0.0.0.0') return res.status(400).json({ error: '请输入有效 IP' });
    const reason = str(req.body?.reason, 160, '管理员手动封禁');
    const durationSec = intRange(req.body?.durationSec, 0, 31536000, 0);
    const now = Date.now();
    const expiresAt = durationSec > 0 ? now + durationSec * 1000 : 0;
    db.prepare(
      'INSERT INTO banned_ips(ip, reason, expires_at, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(ip) DO UPDATE SET reason=excluded.reason, expires_at=excluded.expires_at, created_at=excluded.created_at'
    ).run(ip, reason, expiresAt, now);
    res.json({ ok: true });
  });

  router.delete('/visitors/ban/:ip', (req, res) => {
    const ip = normalizeIp(req.params.ip);
    db.prepare('DELETE FROM banned_ips WHERE ip = ?').run(ip);
    res.json({ ok: true });
  });

  router.delete('/visitors/logs', (_req, res) => {
    db.prepare('DELETE FROM visitors').run();
    res.json({ ok: true });
  });

  // ---------- Safe Media Upload (PNG / JPEG / WebP only, magic-byte checked) ----------
  router.post('/upload', upload.single('file'), (req, res) => {
    if (!req.file || !req.file.buffer) {
      return res.status(400).json({ error: '未收到图片文件' });
    }
    const detected = detectImageType(req.file.buffer);
    if (!detected) {
      return res.status(400).json({ error: '仅允许上传 PNG、JPG 或 WebP 图片（出于安全限制不支持 SVG）' });
    }
    const filename = randomUploadName(detected.ext);
    const destPath = path.join(uploadsDir, filename);
    fs.writeFileSync(destPath, req.file.buffer);
    res.json({
      ok: true,
      url: `/uploads/${filename}`,
      mime: detected.mime,
      size: req.file.size
    });
  });

  // ---------- Account Security (修改密码 / 登陆秘钥) ----------
  router.put('/account/password', (req, res) => {
    const { currentPassword, newUsername, newPassword, newAdminKey, clearAdminKey } = req.body || {};
    const user = db.prepare('SELECT * FROM admin_users WHERE id = ?').get(req.adminSession.user_id);
    if (!user || !verifySecret(currentPassword || '', user.password_hash)) {
      return res.status(400).json({ error: '当前密码验证失败' });
    }

    const nextUsername = str(newUsername || user.username, 40);
    if (nextUsername.length < 2) {
      return res.status(400).json({ error: '用户名至少需要 2 个字符' });
    }

    let nextPassHash = user.password_hash;
    if (newPassword) {
      if (String(newPassword).length < 8) {
        return res.status(400).json({ error: '新密码长度不能少于 8 位' });
      }
      nextPassHash = hashSecret(newPassword);
    }

    let nextKeyHash = user.admin_key_hash;
    if (clearAdminKey === true) {
      nextKeyHash = '';
    } else if (newAdminKey && String(newAdminKey).trim()) {
      nextKeyHash = hashSecret(String(newAdminKey).trim());
    }

    db.prepare(
      "UPDATE admin_users SET username=?, password_hash=?, admin_key_hash=?, updated_at=datetime('now') WHERE id=?"
    ).run(nextUsername, nextPassHash, nextKeyHash, user.id);

    // Revoke all other sessions on credential change
    destroyOtherSessions(db, user.id, req.adminSession.token_hash);
    res.json({ ok: true, username: nextUsername, hasAdminKey: Boolean(nextKeyHash) });
  });

  router.post('/account/revoke-others', (req, res) => {
    destroyOtherSessions(db, req.adminSession.user_id, req.adminSession.token_hash);
    res.json({ ok: true });
  });

  return router;
}
