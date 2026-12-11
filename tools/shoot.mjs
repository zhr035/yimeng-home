import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

function locateBrowserExecutable() {
  if (process.env.PLAYWRIGHT_EXECUTABLE_PATH && fs.existsSync(process.env.PLAYWRIGHT_EXECUTABLE_PATH)) {
    return process.env.PLAYWRIGHT_EXECUTABLE_PATH;
  }
  const candidates = [
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'),
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Google\\Chrome\\Application\\chrome.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft\\Edge\\Application\\msedge.exe'),
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft\\Edge\\Application\\msedge.exe'),
    '/usr/bin/google-chrome',
    '/usr/bin/chromium-browser',
    '/usr/bin/chromium',
  ];
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  throw new Error('Could not find Chrome or Edge binary. Set PLAYWRIGHT_EXECUTABLE_PATH.');
}

async function isServerHealthy(baseUrl) {
  try {
    const resp = await fetch(`${baseUrl}/api/public/health`);
    return resp.ok;
  } catch {
    return false;
  }
}

async function startLocalServer(port) {
  const child = spawn(process.execPath, [path.join(ROOT_DIR, 'server', 'index.mjs')], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(port),
      NODE_ENV: 'development',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    if (await isServerHealthy(baseUrl)) {
      return { baseUrl, stop: () => child.kill() };
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  child.kill();
  throw new Error(`Timed out waiting for local server at ${baseUrl}`);
}

function resolveManifestPath(arg) {
  if (!arg) throw new Error('Usage: node tools/shoot.mjs <work-package-or-json-path>');
  if (arg.endsWith('.json') && fs.existsSync(arg)) return path.resolve(arg);
  const candidate = path.join(ROOT_DIR, 'qa', 'shots', `${arg}.json`);
  if (fs.existsSync(candidate)) return candidate;
  throw new Error(`Shot manifest not found: ${candidate}`);
}

async function main() {
  const arg = process.argv[2] || 'M1';
  const manifestPath = resolveManifestPath(arg);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const pkgName = manifest.package || path.basename(manifestPath, '.json');
  const outDir = path.join(ROOT_DIR, 'qa', pkgName);
  fs.mkdirSync(outDir, { recursive: true });

  let baseUrl = process.env.SHOOT_BASE_URL || '';
  let stopServer = null;
  if (!baseUrl || !(await isServerHealthy(baseUrl))) {
    const port = Number(process.env.SHOOT_PORT || 3199);
    const srv = await startLocalServer(port);
    baseUrl = srv.baseUrl;
    stopServer = srv.stop;
  }

  const executablePath = locateBrowserExecutable();
  console.log(`[shoot] browser: ${executablePath}`);
  console.log(`[shoot] target : ${baseUrl} -> qa/${pkgName}/ (${manifest.shots.length} shots)`);

  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: [
      '--enable-webgl',
      '--ignore-gpu-blocklist',
      '--use-angle=default',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
    ],
  });

  let totalConsoleErrors = 0;
  let totalConsoleWarnings = 0;

  try {
    const desktopCtx = await browser.newContext({
      viewport: { width: 1440, height: 810 },
      deviceScaleFactor: 1,
      isMobile: false,
      hasTouch: false,
    });

    const mobileCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 3,
      isMobile: true,
      hasTouch: true,
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
    });

    for (const shot of manifest.shots) {
      const isMobile = shot.device === 'mobile';
      const ctx = isMobile ? mobileCtx : desktopCtx;
      const page = await ctx.newPage();

      const errors = [];
      const warnings = [];
      page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
      page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(msg.text());
        else if (msg.type() === 'warning') warnings.push(msg.text());
      });

      const fullUrl = `${baseUrl}${shot.url}`;
      await page.goto(fullUrl, { waitUntil: 'domcontentloaded', timeout: 20000 });
      await page.waitForFunction(() => Boolean(window.__CINEMA__ && window.__CINEMA__.ready === true), null, {
        timeout: 15000,
      });
      await page.evaluate(async () => {
        if (document.fonts && document.fonts.ready) {
          await document.fonts.ready;
        }
      });

      if (shot.action === 'openOverview') {
        await page.keyboard.press('KeyO');
      } else if (shot.action === 'openChapters') {
        await page.click('#btn-chapters');
      }

      const waitMs = Number(shot.waitMs ?? (shot.perfJson ? 2200 : 700));
      if (waitMs > 0) {
        await page.waitForTimeout(waitMs);
      }

      const outPng = path.join(outDir, `${shot.name}.png`);
      await page.screenshot({ path: outPng, fullPage: false });

      if (shot.perfJson) {
        const perfData = await page.evaluate(() => ({
          perf: window.__CINEMA__?.getPerfReport?.() ?? null,
          typography: window.__CINEMA__?.getTypographyStats?.() ?? null,
          lifecycle: window.__CINEMA__?.getLifecycleStates?.() ?? [],
          state: window.__CINEMA__?.getState?.() ?? null,
        }));
        const outJson = path.join(outDir, shot.perfJson);
        fs.writeFileSync(outJson, JSON.stringify(perfData, null, 2));
      }

      if (errors.length > 0) {
        totalConsoleErrors += errors.length;
        console.error(`[shoot] ERROR in ${shot.name}:`, errors);
      }
      if (warnings.length > 0) {
        totalConsoleWarnings += warnings.length;
        console.warn(`[shoot] WARN in ${shot.name}:`, warnings);
      }
      console.log(
        `[shoot] OK ${shot.name}.png (${isMobile ? '390x844@3x' : '1440x810@1x'}) [err=${errors.length}, warn=${warnings.length}]`
      );
      await page.close();
    }

    await desktopCtx.close();
    await mobileCtx.close();
  } finally {
    await browser.close();
    stopServer?.();
  }

  if (totalConsoleErrors > 0) {
    console.error(`[shoot] FAILED with ${totalConsoleErrors} console/page error(s).`);
    process.exit(1);
  }
  console.log(`[shoot] DONE (0 errors, ${totalConsoleWarnings} warnings).`);
}

main().catch((err) => {
  console.error('[shoot] fatal:', err);
  process.exit(1);
});
