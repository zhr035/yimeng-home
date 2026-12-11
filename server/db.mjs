import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { resolveBeaconAppearance } from '../shared/beacon-dna.mjs';

/**
 * @typedef {import('../shared/contract').PublicPayload} PublicPayload
 * @typedef {import('../shared/contract').ActKey} ActKey
 * @typedef {import('../shared/contract').ActCopy} ActCopy
 * @typedef {import('../shared/contract').QualityCap} QualityCap
 * @typedef {import('../shared/contract').ContactIconType} ContactIconType
 * @typedef {import('../shared/contract').ContactActionType} ContactActionType
 * @typedef {import('../shared/contract').PublicSite} PublicSite
 * @typedef {import('../shared/contract').PublicContact} PublicContact
 * @typedef {import('../shared/contract').LifeItem} LifeItem
 * @typedef {import('../shared/contract').PublicFriend} PublicFriend
 * @typedef {import('../shared/contract').PublicSponsor} PublicSponsor
 */

export const ACT_DEFINITIONS = Object.freeze([
  {
    key: /** @type {ActKey} */ ('a1'),
    sort_order: 1,
    name: '第 01 幕 · 纸上起风',
    legacyKey: 's1',
    lockEnabled: true,
    headline: '忆梦',
    subcopy: '我热爱你所热爱的一切！',
  },
  {
    key: /** @type {ActKey} */ ('a2'),
    sort_order: 2,
    name: '第 02 幕 · 星梦航线',
    legacyKey: 's3',
    lockEnabled: false,
    headline: '正在生长的公开空间',
    subcopy: '把长文笔记留在博客，把打磨过的数字作品收进展厅。点击任意空间，直接推门进入。',
  },
  {
    key: /** @type {ActKey} */ ('a3'),
    sort_order: 3,
    name: '第 03 幕 · 光影书房',
    legacyKey: 's2',
    lockEnabled: false,
    headline: '写给现实世界的安静作品',
    subcopy: '热爱设计与全栈折腾的探索者，喜欢把零散的灵感打磨成真正可用、经得起细看的页面与工具。',
  },
  {
    key: /** @type {ActKey} */ ('a4'),
    sort_order: 4,
    name: '第 04 幕 · 光学联络台',
    legacyKey: 's5',
    lockEnabled: false,
    headline: '山海可越，欢迎来信',
    subcopy: '无论是交流想法、分享作品，还是简单打声招呼，都可以通过下面的方式找到我。',
  },
  {
    key: /** @type {ActKey} */ ('a5'),
    sort_order: 5,
    name: '第 05 幕 · 云海彼岸',
    legacyKey: null,
    lockEnabled: true,
    headline: '山海之外，仍有星光',
    subcopy: '谢谢你一路看到这里。',
  },
]);

const DEFAULT_CONFIG = {
  // Basic & SEO
  site_title: '忆梦 · 个人主页',
  site_subtitle: '夜墨星尘，写给现实世界的安静作品',
  keywords: '忆梦,Yimeng,个人主页,忆梦博客,忆梦SHOW,zhr035',
  description: '忆梦的个人主页：记录技术探索、数字作品与日常随想。',
  favicon_url: '/favicon.png',
  site_enabled: '1',
  maintenance_notice: '站点正在短暂维护中，稍后回来。',

  // ICP & Public Security Filing (Compliant defaults)
  icp_number: '新ICP备2026009182号',
  icp_url: 'https://beian.miit.gov.cn/',
  police_number: '',
  police_code: '',
  launch_date: '2026-09-30',
  copyright_holder: '忆梦',

  // Visual & Quality Cap (replaces legacy parallax_intensity)
  loader_enabled: '1',
  quality_cap: 'auto',

  // Profile
  profile_name: '忆梦',
  profile_en: 'YIMENG',
  cover_title: '忆梦',
  avatar_url: '/assets/brand/yimeng-avatar.png',
  mottos_json: JSON.stringify([
    '我热爱你所热爱的一切！',
    '把复杂的事情，打磨得安静而好用。',
  ]),
  about_title: '关于我',
  about_content:
    '热爱设计与全栈折腾的探索者，喜欢用代码把脑海里的画面与工具做成真正可用的作品。这里收录公开的博客笔记与个人项目展厅，欢迎慢慢逛。',
  location: '中国 · 武汉',
  role_line: '数字创作者 / 全栈探索者',

  // Module toggles (compliance-safe defaults)
  show_about: '1',
  show_quote: '1',
  show_sites: '1',
  show_lifestyle: '1',
  show_friends: '0',
  show_sponsor: '0',
  enable_custom_code: '0',

  // Section titles
  sites_title: '公开空间',
  sites_subtitle: '从日常写作到数字作品，这里直达我持续维护的公开角落。',
  lifestyle_title: '日常与志趣',
  lifestyle_subtitle: '在规律的节奏里保持好奇，把热爱的方向一点点做深。',
  friends_title: '同路友人',
  contact_title: '保持联系',
  contact_subtitle: '如果你对某个项目感兴趣，或者想聊聊设计与技术，随时写信给我。',

  // Sponsor (disabled by default)
  sponsor_title: '赞赏支持',
  sponsor_desc: '感谢每一份善意与鼓励，你的支持会化作持续创作的动力。',
  sponsor_qr_url: '',

  // Rate limit & IP guard
  rate_window_sec: '60',
  rate_max_visits: '120',
  rate_ban_sec: '180',

  // Custom code injection (disabled by default for clean compliance)
  custom_head_html: '',
  custom_css: '',
  custom_footer_html: '',
  custom_footer_js: '',
};

const DEFAULT_SITES = [
  {
    name: '忆梦博客',
    subtitle: 'blog.zhr035.com',
    description: '记录技术折腾、课程笔记与生活随想的安静自留地。',
    url: 'https://blog.zhr035.com',
    icon_url: '/assets/brand/yimeng-avatar.png',
    beacon_style: 'auto',
    beacon_color: 'auto',
    sort_order: 1,
    enabled: 1,
  },
  {
    name: '忆梦 SHOW',
    subtitle: 'show.zhr035.com',
    description: '收录亲手设计与打磨的数字工具与交互作品展厅。',
    url: 'https://show.zhr035.com',
    icon_url: '/assets/brand/yimeng-avatar.png',
    beacon_style: 'auto',
    beacon_color: 'auto',
    sort_order: 2,
    enabled: 1,
  },
];

const DEFAULT_CONTACTS = [
  {
    label: '电子邮箱',
    value: 'contact@example.com',
    url: 'mailto:contact@example.com',
    icon_type: 'email',
    action_type: 'copy_and_link',
    qr_url: '',
    sort_order: 1,
    enabled: 1,
  },
  {
    label: 'QQ',
    value: '10000',
    url: 'tencent://message/?uin=10000&site=qq&Menu=yes',
    icon_type: 'qq',
    action_type: 'copy',
    qr_url: '',
    sort_order: 2,
    enabled: 1,
  },
  {
    label: 'GitHub',
    value: 'github.com',
    url: 'https://github.com/',
    icon_type: 'github',
    action_type: 'link',
    qr_url: '',
    sort_order: 3,
    enabled: 0,
  },
];

const DEFAULT_QUOTES = [
  { content: '世事一场大梦，人生几度秋凉。', author: '苏轼' },
  { content: '长风破浪会有时，直挂云帆济沧海。', author: '李白' },
  { content: '星垂平野阔，月涌大江流。', author: '杜甫' },
  { content: '纸上得来终觉浅，绝知此事要躬行。', author: '陆游' },
  { content: '路漫漫其修远兮，吾将上下而求索。', author: '屈原' },
  { content: '且将新火试新茶，诗酒趁年华。', author: '苏轼' },
  { content: '博学之，审问之，慎思之，明辨之，笃行之。', author: '礼记' },
  { content: '不积跬步，无以至千里；不积小流，无以成江海。', author: '荀子' },
  { content: '追风赶月莫停留，平芜尽处是春山。', author: '田锡' },
  { content: '凡是过往，皆为序章。', author: '莎士比亚' },
  { content: '醉后不知天在水，满船清梦压星河。', author: '唐温如' },
  { content: '知不足而奋进，望远山而前行。', author: '格言' },
];

const DEFAULT_LIFESTYLE = [
  { kind: 'routine', label: '07:00 晨起', detail: '保持清晨的清醒与专注', pct: 100, sort_order: 1, enabled: 1 },
  { kind: 'routine', label: '14:00 研习', detail: '专注课程、代码与交互打磨', pct: 100, sort_order: 2, enabled: 1 },
  { kind: 'routine', label: '23:00 入梦', detail: '收尾复盘，留给夜晚安静呼吸', pct: 100, sort_order: 3, enabled: 1 },
  { kind: 'interest', label: '全栈工程', detail: 'React / TypeScript / Node / Python / Java', pct: 92, sort_order: 1, enabled: 1 },
  { kind: 'interest', label: '视觉与动效', detail: 'WebGL / 2.5D 视差 / 细腻微交互', pct: 90, sort_order: 2, enabled: 1 },
  { kind: 'interest', label: '系统运维', detail: 'Linux / Nginx / 容器化与安全加固', pct: 86, sort_order: 3, enabled: 1 },
  { kind: 'interest', label: '摄影与光影', detail: '观察光线层次与空间构图', pct: 80, sort_order: 4, enabled: 1 },
];

/**
 * @param {string} plain
 * @returns {string}
 */
export function hashSecret(plain) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(plain), salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

/**
 * @param {string} plain
 * @param {string} stored
 * @returns {boolean}
 */
export function verifySecret(plain, stored) {
  if (!stored || !stored.startsWith('scrypt:')) return false;
  const parts = stored.split(':');
  if (parts.length !== 3) return false;
  const [, salt, hex] = parts;
  const actual = crypto.scryptSync(String(plain), salt, 64);
  const expected = Buffer.from(hex, 'hex');
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

/**
 * Migration 1 (v0 -> v1), per DESIGN_PLAN_v2.md §3.1.4 & §3.1.5:
 * - Add `beacon_style` and `beacon_color` to `sites`
 * - Create `acts` table and populate from legacy `scenes` (keeping `scenes` untouched as read-only backup)
 * - Merge `s4.subcopy` into `site_config.lifestyle_subtitle` if empty
 * - Add `quality_cap = 'auto'`, remove legacy `parallax_intensity` and `allow_friend_apply`
 * @param {DatabaseSync} db
 */
function migrateV0ToV1(db) {
  const siteCols = new Set(
    db.prepare('PRAGMA table_info(sites)').all().map((r) => String(r.name))
  );
  if (!siteCols.has('beacon_style')) {
    db.exec("ALTER TABLE sites ADD COLUMN beacon_style TEXT NOT NULL DEFAULT 'auto'");
  }
  if (!siteCols.has('beacon_color')) {
    db.exec("ALTER TABLE sites ADD COLUMN beacon_color TEXT NOT NULL DEFAULT 'auto'");
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS acts (
      key TEXT PRIMARY KEY,
      sort_order INTEGER NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      headline TEXT NOT NULL DEFAULT '',
      subcopy TEXT NOT NULL DEFAULT '',
      lighting_mood TEXT NOT NULL DEFAULT 'default'
    );
  `);

  /** @type {Record<string, { headline: string, subcopy: string }>} */
  const legacyScenes = {};
  const hasScenesTable = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'scenes'")
    .get();
  if (hasScenesTable) {
    const rows = db.prepare('SELECT scene_key, headline, subcopy FROM scenes').all();
    for (const row of rows) {
      legacyScenes[String(row.scene_key)] = {
        headline: String(row.headline || ''),
        subcopy: String(row.subcopy || ''),
      };
    }
  }

  const insAct = db.prepare(
    'INSERT OR IGNORE INTO acts(key, sort_order, enabled, headline, subcopy, lighting_mood) VALUES (?, ?, 1, ?, ?, ?)'
  );
  for (const def of ACT_DEFINITIONS) {
    const legacy = def.legacyKey ? legacyScenes[def.legacyKey] : undefined;
    const headline = legacy && legacy.headline.trim() ? legacy.headline : def.headline;
    const subcopy = legacy && legacy.subcopy.trim() ? legacy.subcopy : def.subcopy;
    insAct.run(def.key, def.sort_order, headline, subcopy, 'default');
  }

  // Merge legacy s4 (静夜庭轩) subcopy into lifestyle_subtitle if currently empty
  const s4 = legacyScenes.s4;
  if (s4 && s4.subcopy.trim()) {
    const curLife = db.prepare("SELECT value FROM site_config WHERE key = 'lifestyle_subtitle'").get();
    if (!curLife || !String(curLife.value || '').trim()) {
      db.prepare(
        "INSERT INTO site_config(key, value) VALUES ('lifestyle_subtitle', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
      ).run(s4.subcopy.trim());
    }
  }

  db.prepare("INSERT OR IGNORE INTO site_config(key, value) VALUES ('quality_cap', 'auto')").run();
  db.prepare("DELETE FROM site_config WHERE key IN ('parallax_intensity', 'allow_friend_apply')").run();
}

/** @type {Array<(db: DatabaseSync) => void>} */
export const MIGRATIONS = [migrateV0ToV1];

/**
 * Initialize schema, run versioned migrations, and seed defaults on an open DatabaseSync instance.
 * Supports both on-disk databases and `:memory:` test instances.
 * @param {DatabaseSync} db
 * @returns {DatabaseSync}
 */
export function initDatabaseConnection(db) {
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS site_config (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS admin_users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      admin_key_hash TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS admin_sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      csrf_token TEXT NOT NULL,
      ip TEXT NOT NULL DEFAULT '',
      user_agent TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES admin_users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS sites (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      subtitle TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      url TEXT NOT NULL,
      icon_url TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS contacts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      label TEXT NOT NULL,
      value TEXT NOT NULL DEFAULT '',
      url TEXT NOT NULL DEFAULT '',
      icon_type TEXT NOT NULL DEFAULT 'link',
      action_type TEXT NOT NULL DEFAULT 'link',
      qr_url TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS quotes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      content TEXT NOT NULL,
      author TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS lifestyle_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL DEFAULT 'routine',
      label TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      pct INTEGER NOT NULL DEFAULT 100,
      sort_order INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS friends (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      url TEXT NOT NULL,
      avatar_url TEXT NOT NULL DEFAULT '',
      contact TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sponsors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      amount TEXT NOT NULL DEFAULT '',
      message TEXT NOT NULL DEFAULT '',
      avatar_url TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS visitors (
      ip TEXT PRIMARY KEY,
      visit_count INTEGER NOT NULL DEFAULT 1,
      last_os TEXT NOT NULL DEFAULT 'Other',
      last_path TEXT NOT NULL DEFAULT '/',
      last_ua TEXT NOT NULL DEFAULT '',
      first_seen INTEGER NOT NULL,
      last_seen INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS daily_stats (
      day TEXT PRIMARY KEY,
      pv INTEGER NOT NULL DEFAULT 0,
      uv INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS daily_visitors (
      day TEXT NOT NULL,
      ip TEXT NOT NULL,
      PRIMARY KEY (day, ip)
    );

    CREATE TABLE IF NOT EXISTS banned_ips (
      ip TEXT PRIMARY KEY,
      reason TEXT NOT NULL DEFAULT '',
      expires_at INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
  `);

  // Run pending transactional migrations sequentially
  const verRow = db.prepare('PRAGMA user_version').get();
  let version = Number(verRow?.user_version || 0);
  while (version < MIGRATIONS.length) {
    const nextVersion = version + 1;
    db.exec('BEGIN IMMEDIATE');
    try {
      MIGRATIONS[version](db);
      db.exec(`PRAGMA user_version = ${nextVersion}`);
      db.exec('COMMIT');
      version = nextVersion;
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore rollback failure
      }
      throw err;
    }
  }

  // Seed default config keys without overwriting existing user edits
  const insertCfg = db.prepare('INSERT OR IGNORE INTO site_config(key, value) VALUES (?, ?)');
  for (const [k, v] of Object.entries(DEFAULT_CONFIG)) {
    insertCfg.run(k, String(v));
  }

  // Ensure all 5 acts exist
  const insAct = db.prepare(
    'INSERT OR IGNORE INTO acts(key, sort_order, enabled, headline, subcopy, lighting_mood) VALUES (?, ?, 1, ?, ?, ?)'
  );
  for (const def of ACT_DEFINITIONS) {
    insAct.run(def.key, def.sort_order, def.headline, def.subcopy, 'default');
  }

  // Seed initial admin user if empty
  const userCount = Number(db.prepare('SELECT COUNT(*) AS c FROM admin_users').get()?.c || 0);
  if (userCount === 0) {
    const initUser = (process.env.INIT_ADMIN_USER || 'admin').trim();
    const initPass = (process.env.INIT_ADMIN_PASS || 'ChangeMe@2026!').trim();
    const initKey = (process.env.INIT_ADMIN_KEY || '').trim();
    db.prepare(
      'INSERT INTO admin_users(username, password_hash, admin_key_hash) VALUES (?, ?, ?)'
    ).run(initUser, hashSecret(initPass), initKey ? hashSecret(initKey) : '');
  }

  // Seed sites if empty
  if (Number(db.prepare('SELECT COUNT(*) AS c FROM sites').get()?.c || 0) === 0) {
    const ins = db.prepare(
      'INSERT INTO sites(name, subtitle, description, url, icon_url, beacon_style, beacon_color, sort_order, enabled) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    for (const s of DEFAULT_SITES) {
      ins.run(
        s.name,
        s.subtitle,
        s.description,
        s.url,
        s.icon_url,
        s.beacon_style,
        s.beacon_color,
        s.sort_order,
        s.enabled
      );
    }
  }

  // Seed contacts if empty
  if (Number(db.prepare('SELECT COUNT(*) AS c FROM contacts').get()?.c || 0) === 0) {
    const ins = db.prepare(
      'INSERT INTO contacts(label, value, url, icon_type, action_type, qr_url, sort_order, enabled) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    );
    for (const c of DEFAULT_CONTACTS) {
      ins.run(c.label, c.value, c.url, c.icon_type, c.action_type, c.qr_url, c.sort_order, c.enabled);
    }
  }

  // Seed quotes if empty
  if (Number(db.prepare('SELECT COUNT(*) AS c FROM quotes').get()?.c || 0) === 0) {
    const ins = db.prepare('INSERT INTO quotes(content, author, enabled) VALUES (?, ?, 1)');
    for (const q of DEFAULT_QUOTES) {
      ins.run(q.content, q.author);
    }
  }

  // Seed lifestyle items if empty
  if (Number(db.prepare('SELECT COUNT(*) AS c FROM lifestyle_items').get()?.c || 0) === 0) {
    const ins = db.prepare(
      'INSERT INTO lifestyle_items(kind, label, detail, pct, sort_order, enabled) VALUES (?, ?, ?, ?, ?, ?)'
    );
    for (const l of DEFAULT_LIFESTYLE) {
      ins.run(l.kind, l.label, l.detail, l.pct, l.sort_order, l.enabled);
    }
  }

  return db;
}

/**
 * Open disk database in `dataDir`, creating an automatic pre-migration backup when upgrading schema.
 * @param {string} dataDir
 * @returns {DatabaseSync}
 */
export function initDatabase(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(path.join(dataDir, 'uploads'), { recursive: true });

  const dbPath = path.join(dataDir, 'me.db');
  const existedBefore = fs.existsSync(dbPath) && fs.statSync(dbPath).size > 0;
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');

  const currentVersion = Number(db.prepare('PRAGMA user_version').get()?.user_version || 0);
  if (existedBefore && currentVersion < MIGRATIONS.length) {
    const tableRow = db
      .prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .get();
    if (Number(tableRow?.c || 0) > 0) {
      // Flush WAL frames into the main db file before taking the backup snapshot
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const backupPath = path.join(dataDir, `me.db.bak-v${currentVersion}-${stamp}`);
      fs.copyFileSync(dbPath, backupPath);
      console.log(`[db] created pre-migration backup: ${backupPath}`);
    }
  }

  return initDatabaseConnection(db);
}

/**
 * @param {DatabaseSync} db
 * @returns {Record<string, string>}
 */
export function getConfigMap(db) {
  const rows = db.prepare('SELECT key, value FROM site_config').all();
  /** @type {Record<string, string>} */
  const map = {};
  for (const r of rows) map[String(r.key)] = String(r.value ?? '');
  return map;
}

/**
 * @param {DatabaseSync} db
 * @param {Record<string, unknown>} entries
 */
export function setConfigEntries(db, entries) {
  const stmt = db.prepare(
    'INSERT INTO site_config(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  );
  for (const [k, v] of Object.entries(entries)) {
    stmt.run(k, String(v ?? ''));
  }
}

/**
 * @param {string} raw
 * @returns {QualityCap}
 */
function parseQualityCap(raw) {
  if (raw === 'high' || raw === 'low' || raw === 'static') return raw;
  return 'auto';
}

/**
 * @param {string} raw
 * @returns {ContactIconType}
 */
function parseContactIconType(raw) {
  if (
    raw === 'email' ||
    raw === 'qq' ||
    raw === 'wechat' ||
    raw === 'github' ||
    raw === 'bilibili' ||
    raw === 'telegram' ||
    raw === 'link'
  ) {
    return raw;
  }
  return 'link';
}

/**
 * @param {string} raw
 * @returns {ContactActionType}
 */
function parseContactActionType(raw) {
  if (raw === 'link' || raw === 'copy' || raw === 'copy_and_link' || raw === 'qr') {
    return raw;
  }
  return 'link';
}

/**
 * @param {string} raw
 * @returns {ActKey}
 */
function parseActKey(raw) {
  if (raw === 'a1' || raw === 'a2' || raw === 'a3' || raw === 'a4' || raw === 'a5') {
    return raw;
  }
  return 'a1';
}

/**
 * @param {string} rawUrl
 * @param {string} fallback
 * @returns {string}
 */
function extractHostFromUrl(rawUrl, fallback = '') {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.host) return parsed.host;
  } catch {
    // keep fallback
  }
  return fallback || rawUrl;
}

/**
 * Build the canonical v2 camelCase PublicPayload from SQLite.
 * Strictly conforms to shared/contract.ts (`PublicPayload`).
 * @param {DatabaseSync} db
 * @returns {PublicPayload}
 */
export function buildPublicPayload(db) {
  const cfg = getConfigMap(db);
  let mottos = ['我热爱你所热爱的一切！'];
  try {
    const parsed = JSON.parse(cfg.mottos_json || '[]');
    if (Array.isArray(parsed) && parsed.length > 0) {
      const cleaned = parsed.map((x) => String(x || '').trim()).filter(Boolean);
      if (cleaned.length > 0) mottos = cleaned;
    }
  } catch {
    // keep default
  }

  const rawActs = db
    .prepare('SELECT key, enabled, headline, subcopy, lighting_mood FROM acts ORDER BY sort_order ASC')
    .all();
  /** @type {ActCopy[]} */
  const acts = rawActs.map((r) => {
    const key = parseActKey(String(r.key));
    return {
      key,
      enabled: key === 'a1' || key === 'a5' ? true : Number(r.enabled) !== 0,
      headline: String(r.headline || ''),
      subcopy: String(r.subcopy || ''),
      lightingMood: String(r.lighting_mood || 'default'),
    };
  });

  const rawSites = db
    .prepare(
      'SELECT id, name, subtitle, description, url, icon_url, beacon_style, beacon_color FROM sites WHERE enabled = 1 ORDER BY sort_order ASC, id ASC'
    )
    .all();
  /** @type {PublicSite[]} */
  const sites = rawSites.map((r) => {
    const id = Number(r.id);
    const url = String(r.url || '');
    const legacySub = String(r.subtitle || '').trim();
    const host = extractHostFromUrl(url, legacySub);
    const rawDesc = String(r.description || '').trim();
    const description = rawDesc || (legacySub && legacySub !== host ? legacySub : '');
    const { beaconStyle, beaconColor } = resolveBeaconAppearance(
      id,
      String(r.beacon_style || 'auto'),
      String(r.beacon_color || 'auto')
    );
    return {
      id,
      name: String(r.name || ''),
      host,
      description,
      url,
      iconUrl: String(r.icon_url || ''),
      beaconStyle,
      beaconColor,
    };
  });

  const rawContacts = db
    .prepare(
      'SELECT id, label, value, url, icon_type, action_type, qr_url FROM contacts WHERE enabled = 1 ORDER BY sort_order ASC, id ASC'
    )
    .all();
  /** @type {PublicContact[]} */
  const contacts = rawContacts.map((r) => ({
    id: Number(r.id),
    label: String(r.label || ''),
    value: String(r.value || ''),
    url: String(r.url || ''),
    iconType: parseContactIconType(String(r.icon_type || 'link')),
    actionType: parseContactActionType(String(r.action_type || 'link')),
    qrUrl: String(r.qr_url || ''),
  }));

  const rawQuotes = db
    .prepare('SELECT id, content, author FROM quotes WHERE enabled = 1 ORDER BY id ASC')
    .all();
  const todayIdx = Math.floor(Date.now() / 86400000);
  const pickedQuote =
    rawQuotes.length > 0
      ? rawQuotes[todayIdx % rawQuotes.length]
      : { id: 0, content: '世事一场大梦，人生几度秋凉。', author: '苏轼' };

  const rawLifestyle = db
    .prepare(
      'SELECT id, kind, label, detail, pct FROM lifestyle_items WHERE enabled = 1 ORDER BY kind ASC, sort_order ASC, id ASC'
    )
    .all();
  /** @type {LifeItem[]} */
  const routines = [];
  /** @type {LifeItem[]} */
  const interests = [];
  for (const r of rawLifestyle) {
    const item = {
      id: Number(r.id),
      label: String(r.label || ''),
      detail: String(r.detail || ''),
      pct: Number(r.pct ?? 100),
    };
    if (String(r.kind) === 'interest') interests.push(item);
    else routines.push(item);
  }

  const rawFriends = db
    .prepare(
      'SELECT id, name, description, url, avatar_url FROM friends WHERE enabled = 1 ORDER BY sort_order ASC, id ASC'
    )
    .all();
  /** @type {PublicFriend[]} */
  const friends = rawFriends.map((r) => ({
    id: Number(r.id),
    name: String(r.name || ''),
    description: String(r.description || ''),
    url: String(r.url || ''),
    avatarUrl: String(r.avatar_url || ''),
  }));

  const rawSponsors = db
    .prepare(
      'SELECT id, name, amount, message, avatar_url, created_at FROM sponsors ORDER BY id DESC LIMIT 50'
    )
    .all();
  /** @type {PublicSponsor[]} */
  const sponsors = rawSponsors.map((r) => ({
    id: Number(r.id),
    name: String(r.name || ''),
    amount: String(r.amount || ''),
    message: String(r.message || ''),
    avatarUrl: String(r.avatar_url || ''),
    createdAt: String(r.created_at || ''),
  }));

  return {
    version: 2,
    site: {
      title: cfg.site_title || '忆梦 · 个人主页',
      subtitle: cfg.site_subtitle || '',
      description: cfg.description || '',
      keywords: cfg.keywords || '',
      faviconUrl: cfg.favicon_url || '/favicon.png',
      enabled: cfg.site_enabled !== '0',
      maintenanceNotice: cfg.maintenance_notice || '',
      copyrightHolder: cfg.copyright_holder || '忆梦',
      launchDate: cfg.launch_date || '2026-09-30',
      icpNumber: cfg.icp_number || '',
      icpUrl: cfg.icp_url || 'https://beian.miit.gov.cn/',
      policeNumber: cfg.police_number || '',
      policeCode: cfg.police_code || '',
      qualityCap: parseQualityCap(cfg.quality_cap || 'auto'),
      loaderEnabled: cfg.loader_enabled !== '0',
    },
    profile: {
      name: cfg.profile_name || '忆梦',
      enName: cfg.profile_en || 'YIMENG',
      coverTitle: cfg.cover_title || '忆梦',
      avatarUrl: cfg.avatar_url || '/assets/brand/yimeng-avatar.png',
      mottos,
      aboutTitle: cfg.about_title || '关于我',
      aboutContent: cfg.about_content || '',
      location: cfg.location || '',
      roleLine: cfg.role_line || '',
    },
    modules: {
      about: cfg.show_about !== '0',
      quote: cfg.show_quote !== '0',
      sites: cfg.show_sites !== '0',
      lifestyle: cfg.show_lifestyle !== '0',
      friends: cfg.show_friends === '1',
      sponsor: cfg.show_sponsor === '1',
      customCode: cfg.enable_custom_code === '1',
    },
    headings: {
      sitesTitle: cfg.sites_title || '公开空间',
      sitesSubtitle: cfg.sites_subtitle || '',
      lifestyleTitle: cfg.lifestyle_title || '日常与志趣',
      lifestyleSubtitle: cfg.lifestyle_subtitle || '',
      friendsTitle: cfg.friends_title || '同路友人',
      contactTitle: cfg.contact_title || '保持联系',
      contactSubtitle: cfg.contact_subtitle || '',
      sponsorTitle: cfg.sponsor_title || '赞赏支持',
      sponsorDesc: cfg.sponsor_desc || '',
      sponsorQrUrl: cfg.sponsor_qr_url || '',
    },
    acts,
    sites,
    contacts,
    quote: {
      id: Number(pickedQuote.id || 0),
      content: String(pickedQuote.content || ''),
      author: String(pickedQuote.author || ''),
    },
    quoteCount: rawQuotes.length,
    lifestyle: {
      routines,
      interests,
    },
    friends,
    sponsors,
  };
}
