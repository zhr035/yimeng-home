import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { initDatabaseConnection, buildPublicPayload } from '../server/db.mjs';

const QUALITY_CAPS = new Set(['auto', 'high', 'low', 'static']);
const ACT_KEYS = new Set(['a1', 'a2', 'a3', 'a4', 'a5']);
const BEACON_STYLES = new Set(['stone', 'bronze', 'observatory']);
const BEACON_COLORS = new Set(['amber', 'azure', 'ivory', 'cinnabar']);
const ICON_TYPES = new Set(['email', 'qq', 'wechat', 'github', 'bilibili', 'telegram', 'link']);
const ACTION_TYPES = new Set(['link', 'copy', 'copy_and_link', 'qr']);

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function checkStr(obj, key, ctx) {
  assert.equal(typeof obj[key], 'string', `${ctx}.${key} must be string`);
}

function checkBool(obj, key, ctx) {
  assert.equal(typeof obj[key], 'boolean', `${ctx}.${key} must be boolean`);
}

function checkNum(obj, key, ctx) {
  assert.equal(typeof obj[key], 'number', `${ctx}.${key} must be number`);
  assert.ok(Number.isFinite(obj[key]), `${ctx}.${key} must be finite number`);
}

export function validatePublicPayload(p) {
  assert.ok(isObj(p), 'payload must be an object');
  assert.equal(p.version, 2, 'payload.version must be 2');
  assert.equal('scenes' in p, false, 'legacy payload.scenes must not exist');

  assert.ok(isObj(p.site), 'payload.site must be object');
  assert.equal('parallaxIntensity' in p.site, false, 'legacy site.parallaxIntensity must not exist');
  for (const k of [
    'title', 'subtitle', 'description', 'keywords', 'faviconUrl', 'maintenanceNotice',
    'copyrightHolder', 'launchDate', 'icpNumber', 'icpUrl', 'policeNumber', 'policeCode',
  ]) {
    checkStr(p.site, k, 'site');
  }
  checkBool(p.site, 'enabled', 'site');
  checkBool(p.site, 'loaderEnabled', 'site');
  assert.ok(QUALITY_CAPS.has(p.site.qualityCap), `invalid site.qualityCap: ${p.site.qualityCap}`);

  assert.ok(isObj(p.profile), 'payload.profile must be object');
  for (const k of ['name', 'enName', 'coverTitle', 'avatarUrl', 'aboutTitle', 'aboutContent', 'location', 'roleLine']) {
    checkStr(p.profile, k, 'profile');
  }
  assert.ok(Array.isArray(p.profile.mottos), 'profile.mottos must be array');
  for (const [i, m] of p.profile.mottos.entries()) {
    assert.equal(typeof m, 'string', `profile.mottos[${i}] must be string`);
  }

  assert.ok(isObj(p.modules), 'payload.modules must be object');
  assert.equal('allowFriendApply' in p.modules, false, 'legacy modules.allowFriendApply must not exist');
  for (const k of ['about', 'quote', 'sites', 'lifestyle', 'friends', 'sponsor', 'customCode']) {
    checkBool(p.modules, k, 'modules');
  }

  assert.ok(isObj(p.headings), 'payload.headings must be object');
  for (const k of [
    'sitesTitle', 'sitesSubtitle', 'lifestyleTitle', 'lifestyleSubtitle',
    'friendsTitle', 'contactTitle', 'contactSubtitle', 'sponsorTitle', 'sponsorDesc', 'sponsorQrUrl',
  ]) {
    checkStr(p.headings, k, 'headings');
  }

  assert.ok(Array.isArray(p.acts) && p.acts.length === 5, 'acts must have 5 entries');
  const seenKeys = new Set();
  for (const [i, a] of p.acts.entries()) {
    assert.ok(isObj(a), `acts[${i}] must be object`);
    assert.ok(ACT_KEYS.has(a.key), `acts[${i}].key invalid: ${a.key}`);
    seenKeys.add(a.key);
    checkBool(a, 'enabled', `acts[${i}]`);
    checkStr(a, 'headline', `acts[${i}]`);
    checkStr(a, 'subcopy', `acts[${i}]`);
    checkStr(a, 'lightingMood', `acts[${i}]`);
    if (a.key === 'a1' || a.key === 'a5') {
      assert.equal(a.enabled, true, `${a.key} must always be enabled`);
    }
  }
  assert.equal(seenKeys.size, 5, 'acts keys must cover a1..a5 uniquely');

  assert.ok(Array.isArray(p.sites), 'sites must be array');
  for (const [i, s] of p.sites.entries()) {
    assert.ok(isObj(s), `sites[${i}] must be object`);
    checkNum(s, 'id', `sites[${i}]`);
    for (const k of ['name', 'host', 'description', 'url', 'iconUrl']) checkStr(s, k, `sites[${i}]`);
    assert.ok(BEACON_STYLES.has(s.beaconStyle), `sites[${i}].beaconStyle invalid: ${s.beaconStyle}`);
    assert.ok(BEACON_COLORS.has(s.beaconColor), `sites[${i}].beaconColor invalid: ${s.beaconColor}`);
    assert.equal('icon_url' in s, false, `sites[${i}] must not leak snake_case icon_url`);
  }

  assert.ok(Array.isArray(p.contacts), 'contacts must be array');
  for (const [i, c] of p.contacts.entries()) {
    assert.ok(isObj(c), `contacts[${i}] must be object`);
    checkNum(c, 'id', `contacts[${i}]`);
    for (const k of ['label', 'value', 'url', 'qrUrl']) checkStr(c, k, `contacts[${i}]`);
    assert.ok(ICON_TYPES.has(c.iconType), `contacts[${i}].iconType invalid: ${c.iconType}`);
    assert.ok(ACTION_TYPES.has(c.actionType), `contacts[${i}].actionType invalid: ${c.actionType}`);
    assert.equal('qr_url' in c, false, `contacts[${i}] must not leak snake_case qr_url`);
  }

  assert.ok(isObj(p.quote), 'quote must be object');
  checkNum(p.quote, 'id', 'quote');
  checkStr(p.quote, 'content', 'quote');
  checkStr(p.quote, 'author', 'quote');
  checkNum(p, 'quoteCount', 'payload');

  assert.ok(isObj(p.lifestyle), 'lifestyle must be object');
  for (const bucket of ['routines', 'interests']) {
    assert.ok(Array.isArray(p.lifestyle[bucket]), `lifestyle.${bucket} must be array`);
    for (const [i, item] of p.lifestyle[bucket].entries()) {
      checkNum(item, 'id', `lifestyle.${bucket}[${i}]`);
      checkStr(item, 'label', `lifestyle.${bucket}[${i}]`);
      checkStr(item, 'detail', `lifestyle.${bucket}[${i}]`);
      checkNum(item, 'pct', `lifestyle.${bucket}[${i}]`);
    }
  }

  assert.ok(Array.isArray(p.friends), 'friends must be array');
  for (const [i, f] of p.friends.entries()) {
    checkNum(f, 'id', `friends[${i}]`);
    for (const k of ['name', 'description', 'url', 'avatarUrl']) checkStr(f, k, `friends[${i}]`);
  }

  assert.ok(Array.isArray(p.sponsors), 'sponsors must be array');
  for (const [i, sp] of p.sponsors.entries()) {
    checkNum(sp, 'id', `sponsors[${i}]`);
    for (const k of ['name', 'amount', 'message', 'avatarUrl', 'createdAt']) checkStr(sp, k, `sponsors[${i}]`);
  }
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  const db = new DatabaseSync(':memory:');
  initDatabaseConnection(db);

  // 1. Validate default seeded payload
  const basePayload = buildPublicPayload(db);
  validatePublicPayload(basePayload);
  assert.equal(basePayload.sites.length, 2, 'default seed should have 2 enabled sites');
  assert.equal(basePayload.sites[0].host, 'blog.zhr035.com');

  const firstSiteAppearance = {
    style: basePayload.sites[0].beaconStyle,
    color: basePayload.sites[0].beaconColor,
  };

  // 2. Verify unlimited sites (insert 13 more -> 15 total) + deterministic DNA stability
  const insSite = db.prepare(
    'INSERT INTO sites(name, subtitle, description, url, icon_url, beacon_style, beacon_color, sort_order, enabled) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)'
  );
  for (let i = 3; i <= 15; i += 1) {
    insSite.run(
      `测试空间 ${i}`,
      '',
      i === 3 ? '' : `第 ${i} 个公开空间描述`,
      `https://s${i}.zhr035.com/path`,
      '',
      i === 4 ? 'bronze' : 'auto',
      i === 4 ? 'cinnabar' : 'auto',
      i
    );
  }

  // 3. Verify QR contact, friends & sponsor camelCase output
  db.prepare(
    "INSERT INTO contacts(label, value, url, icon_type, action_type, qr_url, sort_order, enabled) VALUES ('微信', 'yimeng_wx', '', 'wechat', 'qr', '/uploads/test-qr.png', 5, 1)"
  ).run();
  db.prepare("INSERT INTO friends(name, description, url, avatar_url, sort_order, enabled) VALUES ('友人甲', '一起写代码', 'https://friend.example.com', '', 1, 1)").run();
  db.prepare("INSERT INTO sponsors(name, amount, message, avatar_url) VALUES ('支持者', '一杯拿铁', '加油', '')").run();
  db.prepare("UPDATE site_config SET value = '1' WHERE key IN ('show_friends', 'show_sponsor')").run();

  const extended = buildPublicPayload(db);
  validatePublicPayload(extended);
  assert.equal(extended.sites.length, 15, 'sites must not be capped');
  assert.equal(extended.sites[0].beaconStyle, firstSiteAppearance.style, 'site 1 beaconStyle must remain deterministic');
  assert.equal(extended.sites[0].beaconColor, firstSiteAppearance.color, 'site 1 beaconColor must remain deterministic');
  assert.equal(extended.sites[3].beaconStyle, 'bronze', 'explicit beaconStyle must be respected');
  assert.equal(extended.sites[3].beaconColor, 'cinnabar', 'explicit beaconColor must be respected');
  assert.equal(extended.sites[14].host, 's15.zhr035.com', 'host must be extracted from URL');

  const qrContact = extended.contacts.find((c) => c.actionType === 'qr');
  assert.ok(qrContact && qrContact.qrUrl === '/uploads/test-qr.png', 'QR contact must expose camelCase qrUrl');
  assert.equal(extended.friends.length, 1);
  assert.equal(extended.sponsors.length, 1);

  db.close();
  console.log('[contract-test] PASS (v2 schema, 15 unlimited sites, deterministic beacon DNA, QR/friends/sponsor)');
}
