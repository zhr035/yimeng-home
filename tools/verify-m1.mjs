import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from 'playwright-core';
import { hashSecret } from '../server/db.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

function locateBrowserExecutable() {
  const candidates = [
    process.env.PLAYWRIGHT_EXECUTABLE_PATH,
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'),
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Google\\Chrome\\Application\\chrome.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft\\Edge\\Application\\msedge.exe'),
  ];
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  throw new Error('Browser executable not found');
}

function buildComparisonCollage() {
  const pyScript = `
import json
from PIL import Image, ImageDraw

def stitch(left_path, right_path, out_path, left_label, right_label):
    im_l = Image.open(left_path).convert("RGB")
    im_r = Image.open(right_path).convert("RGB")
    if im_l.size != im_r.size:
        im_l = im_l.resize(im_r.size, Image.Resampling.LANCZOS)
    w, h = im_r.size
    gap = 12
    bar = 44
    canvas = Image.new("RGB", (w * 2 + gap, h + bar), (24, 27, 34))
    draw = ImageDraw.Draw(canvas)
    draw.text((20, 14), left_label, fill=(245, 240, 230))
    draw.text((w + gap + 20, 14), right_label, fill=(245, 240, 230))
    canvas.paste(im_l, (0, bar))
    canvas.paste(im_r, (w + gap, bar))
    canvas.save(out_path, "PNG")

stitch("qa/M0/d-beauty.png", "qa/M1/d-beauty.png", "qa/M1/compare-m0-m1.png",
       "M0 Baseline (1440x810)", "M1 New Engine Foundation + WebGL Dual-Channel Typography (1440x810)")
stitch("qa/M0/m-beauty.png", "qa/M1/m-beauty.png", "qa/M1/compare-m0-m1-mobile.png",
       "M0 Mobile Baseline (390x844@3x)", "M1 Mobile Foundation + WebGL Typography (390x844@3x)")

def srgb_to_lum(rgb):
    vals = []
    for c in rgb:
        v = c / 255.0
        vals.append(v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4)
    return 0.2126 * vals[0] + 0.7152 * vals[1] + 0.0722 * vals[2]

def measure_box_contrast(img_path, box):
    import numpy as np
    arr = np.array(Image.open(img_path).convert("RGB").crop(box), dtype=np.float64) / 255.0
    lin = np.where(arr <= 0.04045, arr / 12.92, ((arr + 0.055) / 1.055) ** 2.4)
    lums = np.sort((0.2126 * lin[:, :, 0] + 0.7152 * lin[:, :, 1] + 0.0722 * lin[:, :, 2]).ravel())
    n = len(lums)
    # 0.25% darkest quantile samples true glyph stroke cores (thin wght-300 strokes cover ~0.4% of bounding box)
    dark = float(lums[:max(1, int(n * 0.0025))].mean())
    light = float(lums[int(n * 0.80):].mean())
    return round((light + 0.05) / (dark + 0.05), 2)

# Act 01 paper hero/subcopy/quote region & Act 02 sky title/subcopy region
c_a1_hero = measure_box_contrast("qa/M1/d-beauty.png", (380, 185, 620, 290))
c_a1_sub  = measure_box_contrast("qa/M1/d-beauty.png", (380, 285, 650, 385))
c_a2_hero = measure_box_contrast("qa/M1/d-a2-beauty.png", (460, 65, 980, 130))
c_a2_sub  = measure_box_contrast("qa/M1/d-a2-beauty.png", (430, 128, 1010, 190))

print(json.dumps({
    "contrast_a1_hero": c_a1_hero,
    "contrast_a1_sub_quote": c_a1_sub,
    "contrast_a2_hero": c_a2_hero,
    "contrast_a2_sub": c_a2_sub,
}))
`;
  const stdout = execFileSync('python', ['-c', pyScript], { cwd: ROOT_DIR, encoding: 'utf8' });
  const metrics = JSON.parse(stdout.trim());
  console.log('[verify-m1] visual contrast metrics:', metrics);
  assert(metrics.contrast_a1_hero >= 3.0, `Act 01 hero contrast ${metrics.contrast_a1_hero} < 3.0`);
  assert(metrics.contrast_a1_sub_quote >= 4.5, `Act 01 body contrast ${metrics.contrast_a1_sub_quote} < 4.5`);
  assert(metrics.contrast_a2_hero >= 3.0, `Act 02 hero contrast ${metrics.contrast_a2_hero} < 3.0`);
  assert(metrics.contrast_a2_sub >= 4.5, `Act 02 body contrast ${metrics.contrast_a2_sub} < 4.5`);
}

async function startTempServer(tempDataDir, port) {
  const child = spawn(process.execPath, [path.join(ROOT_DIR, 'server', 'index.mjs')], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(port),
      DATA_DIR: tempDataDir,
      NODE_ENV: 'development',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${baseUrl}/api/public/health`);
      if (r.ok) return { baseUrl, stop: () => child.kill() };
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  child.kill();
  throw new Error('Temp server timeout');
}

async function runE2EChecks() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yimeng-m1-e2e-'));
  fs.cpSync(path.join(ROOT_DIR, 'data', 'me.db'), path.join(tmpDir, 'me.db'));

  // Set deterministic temporary admin password on the isolated copy
  const db = new DatabaseSync(path.join(tmpDir, 'me.db'));
  db.prepare('UPDATE admin_users SET password_hash = ?, admin_key_hash = ? WHERE id = 1').run(
    hashSecret('TestM1Pass!2026'),
    ''
  );
  const adminUser = db.prepare('SELECT username FROM admin_users WHERE id = 1').get();
  db.close();

  const srv = await startTempServer(tmpDir, 3299);
  const browser = await chromium.launch({
    executablePath: locateBrowserExecutable(),
    headless: true,
    args: ['--enable-webgl', '--ignore-gpu-blocklist', '--use-angle=default'],
  });

  try {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 810 }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });

    await page.goto(`${srv.baseUrl}/?act=a1`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.__CINEMA__?.ready));

    // 1. Registry-only navigation & HUD geometry audit (§3.3.1, §3.5.4)
    const hudAudit = await page.evaluate(() => {
      const railItems = Array.from(document.querySelectorAll('#chapter-rail .rail-item')).map((el) =>
        el.textContent?.trim()
      );
      const popItems = Array.from(document.querySelectorAll('#popover-list .popover-item')).map((el) =>
        el.textContent?.trim()
      );
      const hudBoxes = [
        '.brand-wordmark',
        '.hud-actions',
        '#chapter-rail',
        '.compliance-inner',
        '#btn-next-quote',
        '#act1-cta-anchor',
      ];
      let area = 0;
      let maxRadius = 0;
      for (const sel of hudBoxes) {
        const el = document.querySelector(sel);
        if (!el) continue;
        const r = el.getBoundingClientRect();
        const st = getComputedStyle(el);
        if (st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity) > 0) {
          area += Math.max(0, r.width * r.height);
        }
      }
      for (const el of document.querySelectorAll(
        '.paper-action-btn, .paper-ghost-btn, .beacon-pin-tag, .beacon-card, .chapter-popover, .dialog-shell, .compliance-inner'
      )) {
        const br = parseFloat(getComputedStyle(el).borderRadius || '0') || 0;
        if (br > maxRadius) maxRadius = br;
      }
      return {
        railCount: railItems.length,
        popCount: popItems.length,
        hudAreaRatioPct: Number(((area / (window.innerWidth * window.innerHeight)) * 100).toFixed(2)),
        maxBorderRadiusPx: maxRadius,
      };
    });
    console.log('[verify-m1] HUD & registry audit:', hudAudit);
    assert.equal(hudAudit.railCount, 2, 'Chapter rail must strictly contain only registered acts (a1, a2)');
    assert.equal(hudAudit.popCount, 2, 'Chapter popover must strictly contain only registered acts (a1, a2)');
    assert(hudAudit.hudAreaRatioPct <= 15.0, `HUD area ${hudAudit.hudAreaRatioPct}% exceeds 15% cap`);
    assert(hudAudit.maxBorderRadiusPx <= 4.0, `Border radius ${hudAudit.maxBorderRadiusPx}px exceeds 4px cap`);

    // 2. WebGL Context Loss -> Static Home fallback -> Context Restore -> 3D Recovery (§3.3.4)
    const lostMode = await page.evaluate(async () => {
      const canvas = document.getElementById('cinema-canvas');
      canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
      await new Promise((r) => setTimeout(r, 80));
      return {
        mode: window.__CINEMA__?.getState().mode,
        cinemaReadyClass: document.body.classList.contains('cinema-ready'),
      };
    });
    assert.equal(lostMode.mode, 'static', 'webglcontextlost must fall back to static view');
    assert.equal(lostMode.cinemaReadyClass, false, 'cinema-ready class must be removed during context loss');

    await page.evaluate(() => {
      const canvas = document.getElementById('cinema-canvas');
      canvas.dispatchEvent(new Event('webglcontextrestored'));
    });
    await page.waitForFunction(() => window.__CINEMA__?.getState().mode === '3d', null, { timeout: 10000 });
    console.log('[verify-m1] WebGL context loss & restoration PASS');

    // 3. Admin CMS -> Dynamic WOFF2 Subset -> Live 3D + SSR E2E Linkage (AGENTS.md Gate 4 & §3.5.1)
    const fontBefore = await (await fetch(`${srv.baseUrl}/api/public/font-meta`)).json();
    const loginResp = await fetch(`${srv.baseUrl}/admin/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: adminUser.username, password: 'TestM1Pass!2026' }),
    });
    assert.equal(loginResp.status, 200, 'Admin login must succeed');
    const cookie = loginResp.headers.get('set-cookie')?.split(';')[0] || '';
    const loginJson = await loginResp.json();

    // Update Act 01 headline/subcopy via `PUT /admin/api/acts/a1` with a rare character '霁' to trigger dynamic WOFF2 re-subsetting
    const saveActsResp = await fetch(`${srv.baseUrl}/admin/api/acts/a1`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookie,
        'X-CSRF-Token': loginJson.csrfToken,
      },
      body: JSON.stringify({
        enabled: 1,
        headline: '霁月清风',
        subcopy: '风起纸页，星海入怀。',
        lighting_mood: 'default',
      }),
    });
    assert.equal(saveActsResp.status, 200, 'PUT /admin/api/acts/a1 must succeed');

    // Wait briefly for async font subset refresh
    let fontAfter = fontBefore;
    for (let i = 0; i < 20; i++) {
      fontAfter = await (await fetch(`${srv.baseUrl}/api/public/font-meta`)).json();
      if (fontAfter.hash !== fontBefore.hash) break;
      await new Promise((r) => setTimeout(r, 120));
    }
    console.log('[verify-m1] dynamic font subset updated:', {
      before: fontBefore.hash,
      after: fontAfter.hash,
      bytes: fontAfter.byteLength,
    });
    assert.notEqual(fontAfter.hash, fontBefore.hash, 'Font subset hash must update when new glyph is saved in Admin');
    assert(fontAfter.byteLength <= 80 * 1024, `Font subset ${fontAfter.byteLength}B exceeds 80 KB cap`);

    await page.goto(`${srv.baseUrl}/?act=a1&t=4.2&freeze=1`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.__CINEMA__?.ready));
    const syncedText = await page.evaluate(() => ({
      srH1: document.querySelector('#sr-scene-text h1')?.textContent,
      srSub: document.querySelector('#sr-scene-text p')?.textContent,
      shTitle: document.querySelector('#static-home .sh-title')?.textContent,
      glyphCount: window.__CINEMA__?.getTypographyStats()?.glyphCount ?? 0,
    }));
    console.log('[verify-m1] CMS -> SSR + WebGL 3D E2E sync:', syncedText);
    assert.equal(syncedText.srH1, '霁月清风');
    assert.equal(syncedText.srSub, '风起纸页，星海入怀。');
    assert(syncedText.glyphCount > 15);
    assert.equal(errors.length, 0, `Unexpected console errors: ${errors.join('; ')}`);

    await ctx.close();
  } finally {
    await browser.close();
    srv.stop();
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore Windows file lock delay
    }
  }
}

buildComparisonCollage();
await runE2EChecks();
console.log('[verify-m1] ALL M1 VISUAL, CONTRAST, CONTEXT-LOSS & CMS E2E GATES PASSED');
