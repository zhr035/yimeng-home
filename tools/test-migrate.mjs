import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { initDatabase, buildPublicPayload, getConfigMap } from '../server/db.mjs';
import { validatePublicPayload } from './contract-test.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function findV0SourcePath(dataDir) {
  const backups = fs
    .readdirSync(dataDir)
    .filter((f) => f.startsWith('me.db.bak-v0-'))
    .sort();
  if (backups.length > 0) {
    return path.join(dataDir, backups[0]);
  }
  return path.join(dataDir, 'me.db');
}

function testMigrateRealCopy() {
  const dataDir = path.join(rootDir, 'data');
  const realDbPath = findV0SourcePath(dataDir);
  assert.ok(fs.existsSync(realDbPath), 'v0 source db (data/me.db or data/me.db.bak-v0-*) must exist for migration verification');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yimeng-migrate-real-'));
  try {
    // Copy v0 source db (+ optional wal/shm if using unmigrated me.db) into isolated temp dir
    fs.copyFileSync(realDbPath, path.join(tmpDir, 'me.db'));
    if (path.basename(realDbPath) === 'me.db') {
      for (const suffix of ['-wal', '-shm']) {
        const src = `${realDbPath}${suffix}`;
        if (fs.existsSync(src)) fs.copyFileSync(src, path.join(tmpDir, `me.db${suffix}`));
      }
    }

    const db = initDatabase(tmpDir);
    try {
      const ver = Number(db.prepare('PRAGMA user_version').get()?.user_version || 0);
      assert.equal(ver, 1, 'migrated user_version must be 1');

      const backups = fs.readdirSync(tmpDir).filter((f) => f.startsWith('me.db.bak-v0-'));
      assert.equal(backups.length, 1, 'pre-migration backup me.db.bak-v0-* must be created');
      assert.ok(fs.statSync(path.join(tmpDir, backups[0])).size > 0, 'backup file must be non-empty');

      const siteCols = new Set(db.prepare('PRAGMA table_info(sites)').all().map((r) => r.name));
      assert.ok(siteCols.has('beacon_style'), 'sites.beacon_style must exist');
      assert.ok(siteCols.has('beacon_color'), 'sites.beacon_color must exist');

      const acts = db.prepare('SELECT * FROM acts ORDER BY sort_order ASC').all();
      assert.equal(acts.length, 5, 'acts table must have 5 rows');
      assert.deepEqual(
        acts.map((a) => a.key),
        ['a1', 'a2', 'a3', 'a4', 'a5']
      );

      // Verify legacy scenes mapping per DESIGN_PLAN_v2.md §3.1.4
      const scenes = new Map(db.prepare('SELECT * FROM scenes').all().map((s) => [s.scene_key, s]));
      assert.equal(scenes.size, 5, 'legacy scenes table must be preserved read-only');
      assert.equal(acts[0].headline, scenes.get('s1').headline, 'a1 must inherit s1');
      assert.equal(acts[1].headline, scenes.get('s3').headline, 'a2 must inherit s3');
      assert.equal(acts[2].headline, scenes.get('s2').headline, 'a3 must inherit s2');
      assert.equal(acts[3].headline, scenes.get('s5').headline, 'a4 must inherit s5');
      assert.equal(acts[4].headline, '山海之外，仍有星光', 'a5 must have default placeholder');

      const cfg = getConfigMap(db);
      assert.equal(cfg.quality_cap, 'auto', 'quality_cap must default to auto');
      assert.equal('parallax_intensity' in cfg, false, 'parallax_intensity must be removed');
      assert.equal('allow_friend_apply' in cfg, false, 'allow_friend_apply must be removed');

      // Existing data intact
      assert.ok(db.prepare('SELECT COUNT(*) AS c FROM sites').get().c >= 2, 'existing sites preserved');
      assert.ok(db.prepare('SELECT COUNT(*) AS c FROM quotes').get().c >= 12, 'existing quotes preserved');
      assert.ok(db.prepare('SELECT COUNT(*) AS c FROM admin_users').get().c >= 1, 'admin_users preserved');

      const payload = buildPublicPayload(db);
      validatePublicPayload(payload);
    } finally {
      db.close();
    }

    // Re-open to verify idempotency (no second backup created)
    const db2 = initDatabase(tmpDir);
    try {
      const ver2 = Number(db2.prepare('PRAGMA user_version').get()?.user_version || 0);
      assert.equal(ver2, 1);
      const backups2 = fs.readdirSync(tmpDir).filter((f) => f.startsWith('me.db.bak-v0-'));
      assert.equal(backups2.length, 1, 're-opening migrated DB must not create duplicate backup');
      validatePublicPayload(buildPublicPayload(db2));
    } finally {
      db2.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function testMigrateSyntheticS4Merge() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yimeng-migrate-s4-'));
  try {
    const dbPath = path.join(tmpDir, 'me.db');
    const raw = new DatabaseSync(dbPath);
    raw.exec(`
      CREATE TABLE site_config (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '');
      CREATE TABLE sites (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, subtitle TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '', url TEXT NOT NULL, icon_url TEXT NOT NULL DEFAULT '', sort_order INTEGER NOT NULL DEFAULT 0, enabled INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now')));
      CREATE TABLE scenes (scene_key TEXT PRIMARY KEY, sort_order INTEGER NOT NULL, name TEXT NOT NULL, headline TEXT NOT NULL, subcopy TEXT NOT NULL DEFAULT '', scene_layer TEXT NOT NULL DEFAULT '', mid_layer TEXT NOT NULL DEFAULT '', near_layer TEXT NOT NULL DEFAULT '');
      INSERT INTO site_config(key, value) VALUES ('parallax_intensity', 'vivid'), ('lifestyle_subtitle', '');
      INSERT INTO scenes(scene_key, sort_order, name, headline, subcopy) VALUES
        ('s1', 1, '旧1', '自定义首幕', '自定义副标'),
        ('s2', 2, '旧2', '自定义书房', '书房文案'),
        ('s3', 3, '旧3', '自定义空间', '空间文案'),
        ('s4', 4, '旧4', '静夜庭轩', '来自旧 s4 的日常副文案'),
        ('s5', 5, '旧5', '自定义联络', '联络文案');
      INSERT INTO sites(name, subtitle, description, url) VALUES ('仅副标站点', '副标兜底简介', '', 'https://demo.zhr035.com');
    `);
    raw.close();

    const db = initDatabase(tmpDir);
    try {
      const cfg = getConfigMap(db);
      assert.equal(cfg.lifestyle_subtitle, '来自旧 s4 的日常副文案', 'empty lifestyle_subtitle must inherit s4.subcopy');
      const payload = buildPublicPayload(db);
      validatePublicPayload(payload);
      assert.equal(payload.acts[0].headline, '自定义首幕');
      assert.equal(payload.acts[1].headline, '自定义空间');
      assert.equal(payload.acts[2].headline, '自定义书房');
      assert.equal(payload.acts[3].headline, '自定义联络');
      assert.equal(payload.sites[0].host, 'demo.zhr035.com');
      assert.equal(payload.sites[0].description, '副标兜底简介', 'legacy subtitle must fallback into description when description is empty');
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

testMigrateRealCopy();
testMigrateSyntheticS4Merge();
console.log('[test-migrate] PASS (real v0 copy + backup + idempotency + s4 merge + legacy subtitle fallback)');
