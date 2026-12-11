import './styles.css';
import { getActiveActModules, type ActModule } from './engine/acts';
import { CinemaAudioEngine, NOTE } from './engine/audio';
import { BakeCache } from './engine/bake-cache';
import { probeWebGL2HalfFloat, resolveDeviceTier, type Active3DTier } from './engine/device-tier';
import { ActLifecycleManager } from './engine/lifecycle';
import { PerfMonitor, type PerfReportJson } from './engine/perf-monitor';
import { MasterPostPipeline } from './engine/post-pipeline';
import { ScaleGridOverlay } from './engine/scale-grid';
import { TransitionGfxRunner } from './engine/transition-core';
import { resolveTransitionNameForPair, TransitionRegistry } from './engine/transitions';
import { SceneTextSystem, TITLE_FONT_FAMILY } from './engine/typography';
import {
  clamp,
  type ActCopy,
  type ActKey,
  type ActLifecycleState,
  type BeaconColor,
  type BeaconStyle,
  type DebugViewMode,
  type EngineContext,
  type PointerState,
  type PublicPayload,
  type PublicQuote,
  type PublicSite,
  type SiteItem,
  type TransitionPlugin,
} from './engine/types';
import { GpuMemoryLedger } from './engine/vram-ledger';

declare global {
  interface Window {
    __SITE_DATA__?: PublicPayload;
    __CINEMA__?: {
      ready: boolean;
      mode: 'static' | '3d';
      goToAct: (idxOrKey: number | ActKey, instant?: boolean) => void;
      setDebugMode: (mode: DebugViewMode) => void;
      setFoldFreeze: (p: number | null) => void;
      setTransitionFreeze: (name: string | null, p: number | null) => void;
      getPerfReport: () => PerfReportJson | null;
      getTypographyStats: () => {
        atlasWidth: number;
        atlasHeight: number;
        glyphCount: number;
        buildMs: number;
        cached: boolean;
      } | null;
      getLifecycleStates: () => Array<{ key: ActKey; state: ActLifecycleState }>;
      getState: () => {
        act: number;
        actKey: ActKey;
        tier: string;
        debugMode: DebugViewMode;
        transitioning: boolean;
        mode: 'static' | '3d';
      };
    };
  }
}

const VIEW_MODE_STORAGE_KEY = 'ym_view_mode';
const CINEMA_WARM_TIMEOUT_MS = 8000;
const MOBILE_IDLE_THROTTLE_MS = 8000;

function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) | 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function generateMockSites(count: number, seed: number): PublicSite[] {
  const styles: BeaconStyle[] = ['stone', 'bronze', 'observatory'];
  const colors: BeaconColor[] = ['amber', 'azure', 'ivory', 'cinnabar'];
  const names = ['忆梦博客', '忆梦 SHOW', '星海手札', '晨光工坊', '远岸灯塔', '静夜书斋', '云端归档', '潮汐实验'];
  const rng = mulberry32(seed);
  const out: PublicSite[] = [];
  for (let i = 0; i < count; i++) {
    const id = i + 1;
    const baseName = names[i % names.length];
    const name = i < names.length ? baseName : `${baseName} ${i + 1}`;
    const subHost = `s${id}.zhr035.com`;
    out.push({
      id,
      name,
      host: subHost,
      description: `第 ${id} 座公开航标空间`,
      url: `https://${subHost}`,
      iconUrl: '',
      beaconStyle: styles[Math.floor(rng() * styles.length) % styles.length],
      beaconColor: colors[Math.floor(rng() * colors.length) % colors.length],
    });
  }
  return out;
}

function parseDebugMode(raw: string | null): DebugViewMode {
  if (raw === 'clay' || raw === '1') return 1;
  if (raw === 'normals' || raw === '2') return 2;
  if (raw === 'heat' || raw === '3') return 3;
  return 0;
}

function resolveActIndex(raw: string | null, modules: ActModule[]): number {
  if (!raw || modules.length === 0) return 0;
  const trimmed = raw.trim().toLowerCase();
  const byKey = modules.findIndex((m) => m.key === trimmed);
  if (byKey >= 0) return byKey;
  const num = Number(trimmed);
  if (Number.isFinite(num)) {
    return clamp(Math.round(num), 0, modules.length - 1);
  }
  return 0;
}

function showToast(msg: string): void {
  const el = document.getElementById('cinema-toast');
  if (!el) return;
  el.textContent = msg;
  el.hidden = false;
  window.clearTimeout(Number(el.dataset.tid || 0));
  const tid = window.setTimeout(() => {
    el.hidden = true;
  }, 2200);
  el.dataset.tid = String(tid);
}

async function copyText(val: string, label: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(val);
    showToast(`已复制 ${label}`);
  } catch {
    showToast(`${label} 已生成`);
  }
}

async function loadSitePayload(): Promise<PublicPayload | null> {
  if (window.__SITE_DATA__ && window.__SITE_DATA__.version === 2) {
    return window.__SITE_DATA__;
  }
  try {
    const resp = await fetch('/api/public/site', { cache: 'no-store' });
    if (!resp.ok) return null;
    const json = (await resp.json()) as PublicPayload;
    window.__SITE_DATA__ = json;
    return json;
  } catch {
    return null;
  }
}

function getActCopy(data: PublicPayload, key: ActKey): ActCopy | undefined {
  return data.acts?.find((a) => a.key === key);
}

function readStoredViewMode(): 'static' | '3d' | null {
  try {
    const v = window.localStorage.getItem(VIEW_MODE_STORAGE_KEY);
    return v === 'static' || v === '3d' ? v : null;
  } catch {
    return null;
  }
}

function writeStoredViewMode(mode: 'static' | '3d'): void {
  try {
    window.localStorage.setItem(VIEW_MODE_STORAGE_KEY, mode);
  } catch {
    // ignore storage restriction
  }
}

function isTextInputElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

function isInteractiveControl(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (isTextInputElement(target)) return true;
  const tag = target.tagName;
  return tag === 'BUTTON' || tag === 'A' || Boolean(target.closest('button, a'));
}

/**
 * Checks whether an element sits inside a scrollable DOM region that can scroll further in `deltaY` (§5.3).
 */
function canScrollDomInDirection(target: EventTarget | null, deltaY: number): boolean {
  let el = target instanceof HTMLElement ? target : null;
  while (el && el !== document.body && el !== document.documentElement) {
    const style = window.getComputedStyle(el);
    const oy = style.overflowY;
    if ((oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight + 1) {
      if (deltaY > 0 && el.scrollTop + el.clientHeight < el.scrollHeight - 1) return true;
      if (deltaY < 0 && el.scrollTop > 1) return true;
    }
    el = el.parentElement;
  }
  return false;
}

async function boot(): Promise<void> {
  const params = new URLSearchParams(window.location.search);
  const rawData = await loadSitePayload();
  if (!rawData) return;

  const isPreview = params.get('preview') === '1';
  const debugMeta = document.querySelector<HTMLMetaElement>('meta[name="ym-debug"]');
  const viteDev = Boolean((import.meta as ImportMeta & { env?: { DEV?: boolean } }).env?.DEV);
  const debugAllowed = Boolean(viteDev || debugMeta?.content === '1');

  const seed =
    debugAllowed && params.has('seed') && Number.isFinite(Number(params.get('seed')))
      ? Math.max(1, Math.round(Number(params.get('seed'))))
      : 1;

  // Deep-clone working payload so debug `?sites=N` or admin `?preview=1` drafts remain clean
  const data: PublicPayload = structuredClone(rawData);
  if (debugAllowed && params.has('sites')) {
    const mockCount = clamp(Math.round(Number(params.get('sites')) || 0), 0, 50);
    data.sites = generateMockSites(mockCount, seed);
    data.modules.sites = mockCount > 0;
  }

  const staticHomeEl = document.getElementById('static-home') as HTMLElement | null;
  const btnEnter3d = document.getElementById('btn-enter-3d') as HTMLButtonElement | null;
  const modeStatusEl = document.getElementById('sh-mode-status');

  // Shared live quote state across Static Home & WebGL Act 01
  let currentQuote: PublicQuote = { ...data.quote };
  let quoteBusy = false;
  let onQuoteChanged3D: (() => void) | null = null;

  const renderQuoteInStaticHome = () => {
    const shQuoteText = document.getElementById('sh-quote-text');
    const shQuoteAuthor = document.getElementById('sh-quote-author');
    const shNextBtn = document.getElementById('sh-next-quote') as HTMLButtonElement | null;
    if (shQuoteText) shQuoteText.textContent = currentQuote.content;
    if (shQuoteAuthor) {
      shQuoteAuthor.textContent = currentQuote.author ? `—— ${currentQuote.author}` : '';
    }
    if (shNextBtn) shNextBtn.dataset.quoteId = String(currentQuote.id || 0);
  };

  const fetchNextQuote = async (onSuccess?: () => void) => {
    if (quoteBusy) return;
    quoteBusy = true;
    try {
      const resp = await fetch(`/api/public/quote?exclude=${encodeURIComponent(String(currentQuote.id || 0))}`, {
        cache: 'no-store',
      });
      if (resp.ok) {
        const next = (await resp.json()) as PublicQuote;
        if (next && typeof next.content === 'string') {
          currentQuote = {
            id: Number(next.id || 0),
            content: next.content,
            author: String(next.author || ''),
          };
          renderQuoteInStaticHome();
          onQuoteChanged3D?.();
          onSuccess?.();
        }
      }
    } catch {
      showToast('语录加载失败，请稍后重试');
    } finally {
      quoteBusy = false;
    }
  };

  // Wire progressive enhancements on SSR Static Homepage
  document.getElementById('sh-next-quote')?.addEventListener('click', () => {
    void fetchNextQuote();
  });
  document.querySelectorAll<HTMLButtonElement>('[data-sh-copy]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const val = btn.dataset.shCopy || '';
      const label = btn.dataset.shLabel || '内容';
      if (val) void copyText(val, `${label}：${val}`);
    });
  });

  let spacesFilterQuery = '';
  let onSelectSiteFromDrawer: ((site: PublicSite) => void) | null = null;

  const renderSpacesList = (payload: PublicPayload) => {
    const sitesList = document.getElementById('dialog-sites-list');
    if (!sitesList) return;
    sitesList.innerHTML = '';
    const q = spacesFilterQuery.trim().toLowerCase();
    const filtered = q
      ? payload.sites.filter(
          (s) =>
            s.name.toLowerCase().includes(q) ||
            s.host.toLowerCase().includes(q) ||
            (s.description || '').toLowerCase().includes(q)
        )
      : payload.sites;

    for (const site of filtered) {
      const a = document.createElement('a');
      a.className = 'dialog-site-card';
      a.href = site.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      const meta = document.createElement('div');
      meta.className = 'dialog-site-meta';
      const strong = document.createElement('strong');
      strong.textContent = site.name;
      const descSpan = document.createElement('span');
      descSpan.textContent = site.description || site.host;
      meta.append(strong, descSpan);
      const hostSpan = document.createElement('span');
      hostSpan.className = 'dialog-site-host';
      hostSpan.textContent = `${site.host} ↗`;
      a.append(meta, hostSpan);
      a.addEventListener('click', (ev) => {
        if (onSelectSiteFromDrawer) {
          // Focus the corresponding 3D beacon if user holds Alt or let normal click open new tab while focusing
          onSelectSiteFromDrawer(site);
          if (ev.altKey) ev.preventDefault();
        }
      });
      sitesList.appendChild(a);
    }
  };

  const filterInput = document.getElementById('spaces-filter-input') as HTMLInputElement | null;
  filterInput?.addEventListener('input', () => {
    spacesFilterQuery = filterInput.value || '';
    renderSpacesList(data);
  });

  // Hydrate HUD, registry navigation & dialogs from canonical PublicPayload
  const hydrateHudAndDialogs = (payload: PublicPayload) => {
    const act1 = getActCopy(payload, 'a1');
    const act4 = getActCopy(payload, 'a4');
    const activeModules = getActiveActModules(payload);
    const hasAct2 = activeModules.some((m) => m.key === 'a2');

    const brandNameEl = document.querySelector('.brand-name');
    if (brandNameEl) brandNameEl.textContent = payload.profile.coverTitle || payload.profile.name;

    const btnNextQuote = document.getElementById('btn-next-quote') as HTMLButtonElement | null;
    if (btnNextQuote) {
      btnNextQuote.hidden = !payload.modules.quote || payload.quoteCount <= 1;
    }
    renderQuoteInStaticHome();

    const btnEmbark = document.getElementById('btn-embark') as HTMLButtonElement | null;
    const heroHint = document.getElementById('hero-hint');
    if (btnEmbark) btnEmbark.hidden = !hasAct2;
    if (heroHint) {
      heroHint.textContent = hasAct2 ? '滑过纸面感受晨风 · 滚轮或空格折纸入海' : '滑过纸面感受晨风';
    }

    // Static home headline preview sync
    const shTitleEl = staticHomeEl?.querySelector('.sh-title');
    const shSubEl = staticHomeEl?.querySelector('.sh-sub');
    if (shTitleEl && act1?.headline) shTitleEl.textContent = act1.headline;
    if (shSubEl && act1?.subcopy !== undefined) shSubEl.textContent = act1.subcopy;

    // Top-right "空间" button visibility
    const showSpaces = payload.modules.sites && payload.sites.length > 0;
    const btnSpaces = document.getElementById('btn-spaces') as HTMLButtonElement | null;
    const dotSpaces = document.getElementById('hud-dot-spaces');
    if (btnSpaces) btnSpaces.hidden = !showSpaces;
    if (dotSpaces) dotSpaces.hidden = !showSpaces;

    const spacesTitleEl = document.getElementById('dialog-spaces-title');
    const spacesSubEl = document.getElementById('dialog-spaces-sub');
    if (spacesTitleEl) spacesTitleEl.textContent = payload.headings.sitesTitle || '公开空间';
    if (spacesSubEl) {
      spacesSubEl.textContent = payload.headings.sitesSubtitle || '';
      spacesSubEl.hidden = !payload.headings.sitesSubtitle;
    }
    renderSpacesList(payload);

    // About & Lifestyle modal
    const hasLife =
      payload.modules.lifestyle &&
      (payload.lifestyle.routines.length > 0 || payload.lifestyle.interests.length > 0);
    const btnAbout = document.getElementById('btn-about') as HTMLButtonElement | null;
    if (btnAbout) btnAbout.hidden = !payload.modules.about && !hasLife;

    const aboutTitleEl = document.getElementById('dialog-about-title');
    const aboutSecEl = document.getElementById('dialog-about-section');
    const aboutAvatarEl = document.getElementById('dialog-about-avatar') as HTMLImageElement | null;
    const aboutNameEl = document.getElementById('dialog-about-name');
    const aboutMetaEl = document.getElementById('dialog-about-meta');
    const aboutBodyEl = document.getElementById('dialog-about-body');
    const aboutMottosEl = document.getElementById('dialog-about-mottos');

    if (aboutTitleEl) {
      aboutTitleEl.textContent = payload.modules.about
        ? payload.profile.aboutTitle || '关于我'
        : payload.headings.lifestyleTitle || '日常与志趣';
    }
    if (aboutSecEl) aboutSecEl.hidden = !payload.modules.about;
    if (aboutAvatarEl) {
      if (payload.profile.avatarUrl) {
        aboutAvatarEl.src = payload.profile.avatarUrl;
        aboutAvatarEl.alt = payload.profile.name;
        aboutAvatarEl.hidden = false;
      } else {
        aboutAvatarEl.hidden = true;
      }
    }
    if (aboutNameEl) aboutNameEl.textContent = payload.profile.name;
    if (aboutMetaEl) {
      aboutMetaEl.textContent = [payload.profile.roleLine, payload.profile.location]
        .filter(Boolean)
        .join(' · ');
    }
    if (aboutBodyEl) aboutBodyEl.textContent = payload.profile.aboutContent || '';
    if (aboutMottosEl) {
      aboutMottosEl.innerHTML = '';
      if (payload.profile.mottos.length > 0) {
        for (const m of payload.profile.mottos) {
          const li = document.createElement('li');
          li.textContent = m;
          aboutMottosEl.appendChild(li);
        }
        aboutMottosEl.hidden = false;
      } else {
        aboutMottosEl.hidden = true;
      }
    }

    const lifeSecEl = document.getElementById('dialog-life-section');
    const lifeTitleEl = document.getElementById('dialog-life-title');
    const lifeSubEl = document.getElementById('dialog-life-sub');
    const lifeListEl = document.getElementById('dialog-life-list');
    if (lifeSecEl) lifeSecEl.hidden = !hasLife;
    if (lifeTitleEl) lifeTitleEl.textContent = payload.headings.lifestyleTitle || '日常与志趣';
    if (lifeSubEl) {
      lifeSubEl.textContent = payload.headings.lifestyleSubtitle || '';
      lifeSubEl.hidden = !payload.headings.lifestyleSubtitle;
    }
    if (lifeListEl) {
      lifeListEl.innerHTML = '';
      for (const r of payload.lifestyle.routines) {
        const row = document.createElement('div');
        row.className = 'dialog-life-row';
        const top = document.createElement('div');
        top.className = 'dialog-life-top';
        const lbl = document.createElement('span');
        lbl.textContent = r.label;
        top.appendChild(lbl);
        row.appendChild(top);
        if (r.detail) {
          const p = document.createElement('p');
          p.className = 'dialog-life-detail';
          p.textContent = r.detail;
          row.appendChild(p);
        }
        lifeListEl.appendChild(row);
      }
      for (const it of payload.lifestyle.interests) {
        const row = document.createElement('div');
        row.className = 'dialog-life-row';
        const top = document.createElement('div');
        top.className = 'dialog-life-top';
        const lbl = document.createElement('span');
        lbl.textContent = it.label;
        const pct = document.createElement('span');
        pct.textContent = `${clamp(Math.round(it.pct), 0, 100)}%`;
        top.append(lbl, pct);
        row.appendChild(top);
        if (it.detail) {
          const p = document.createElement('p');
          p.className = 'dialog-life-detail';
          p.textContent = it.detail;
          row.appendChild(p);
        }
        lifeListEl.appendChild(row);
      }
    }

    // Contact, Friends & Sponsor modal
    const contactTitleEl = document.getElementById('dialog-contact-title');
    const contactSubEl = document.getElementById('dialog-contact-sub');
    if (contactTitleEl) {
      contactTitleEl.textContent = payload.headings.contactTitle || act4?.headline || '联系站长';
    }
    if (contactSubEl) {
      const subText = payload.headings.contactSubtitle || act4?.subcopy || '';
      contactSubEl.textContent = subText;
      contactSubEl.hidden = !subText;
    }

    const contactsList = document.getElementById('dialog-contacts-list');
    const qrBox = document.getElementById('dialog-qr-box') as HTMLElement | null;
    const qrImg = document.getElementById('dialog-qr-img') as HTMLImageElement | null;
    const qrCaption = document.getElementById('dialog-qr-caption') as HTMLElement | null;
    if (contactsList) {
      contactsList.innerHTML = '';
      for (const c of payload.contacts) {
        const row = document.createElement('div');
        row.className = 'dialog-contact-row';
        const meta = document.createElement('div');
        meta.className = 'dialog-contact-meta';
        const strong = document.createElement('strong');
        strong.textContent = c.label;
        const span = document.createElement('span');
        span.textContent = c.value || (c.actionType === 'qr' ? '扫码联系' : c.url);
        meta.append(strong, span);
        row.appendChild(meta);

        const actions = document.createElement('div');
        actions.className = 'dialog-contact-actions';

        if (c.actionType === 'qr' && c.qrUrl) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'dialog-copy-btn';
          btn.textContent = '查看二维码';
          btn.addEventListener('click', () => {
            if (qrBox && qrImg && qrCaption) {
              qrImg.src = c.qrUrl;
              qrCaption.textContent = c.value ? `${c.label} · ${c.value}` : c.label;
              qrBox.hidden = false;
            }
          });
          actions.appendChild(btn);
        } else {
          if ((c.actionType === 'copy' || c.actionType === 'copy_and_link') && c.value) {
            const copyBtn = document.createElement('button');
            copyBtn.type = 'button';
            copyBtn.className = 'dialog-copy-btn';
            copyBtn.textContent = '复制';
            copyBtn.addEventListener('click', () => {
              void copyText(c.value, `${c.label}：${c.value}`);
            });
            actions.appendChild(copyBtn);
          }
          if ((c.actionType === 'link' || c.actionType === 'copy_and_link') && c.url) {
            const linkEl = document.createElement('a');
            linkEl.className = 'dialog-copy-btn';
            linkEl.href = c.url;
            if (/^https?:/i.test(c.url)) {
              linkEl.target = '_blank';
              linkEl.rel = 'noopener noreferrer';
            }
            linkEl.textContent = '前往 ↗';
            linkEl.style.textDecoration = 'none';
            actions.appendChild(linkEl);
          }
        }

        row.appendChild(actions);
        contactsList.appendChild(row);
      }
    }

    const friendsSec = document.getElementById('dialog-friends-section');
    const friendsTitle = document.getElementById('dialog-friends-title');
    const friendsList = document.getElementById('dialog-friends-list');
    if (friendsSec && friendsList) {
      if (payload.modules.friends && payload.friends.length > 0) {
        if (friendsTitle) friendsTitle.textContent = payload.headings.friendsTitle || '同路友人';
        friendsList.innerHTML = '';
        for (const f of payload.friends) {
          const a = document.createElement('a');
          a.className = 'dialog-site-card';
          a.href = f.url;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          const meta = document.createElement('div');
          meta.className = 'dialog-site-meta';
          const strong = document.createElement('strong');
          strong.textContent = f.name;
          const desc = document.createElement('span');
          desc.textContent = f.description || f.url;
          meta.append(strong, desc);
          const arrow = document.createElement('span');
          arrow.className = 'dialog-site-host';
          arrow.textContent = '↗';
          a.append(meta, arrow);
          friendsList.appendChild(a);
        }
        friendsSec.hidden = false;
      } else {
        friendsSec.hidden = true;
      }
    }

    const sponsorSec = document.getElementById('dialog-sponsor-section');
    const sponsorTitle = document.getElementById('dialog-sponsor-title');
    const sponsorDesc = document.getElementById('dialog-sponsor-desc');
    const sponsorQrBox = document.getElementById('dialog-sponsor-qr-box');
    const sponsorQrImg = document.getElementById('dialog-sponsor-qr-img') as HTMLImageElement | null;
    const sponsorList = document.getElementById('dialog-sponsor-list');
    if (sponsorSec) {
      if (payload.modules.sponsor) {
        if (sponsorTitle) sponsorTitle.textContent = payload.headings.sponsorTitle || '赞赏支持';
        if (sponsorDesc) {
          sponsorDesc.textContent = payload.headings.sponsorDesc || '';
          sponsorDesc.hidden = !payload.headings.sponsorDesc;
        }
        if (sponsorQrBox && sponsorQrImg) {
          if (payload.headings.sponsorQrUrl) {
            sponsorQrImg.src = payload.headings.sponsorQrUrl;
            sponsorQrBox.hidden = false;
          } else {
            sponsorQrBox.hidden = true;
          }
        }
        if (sponsorList) {
          sponsorList.innerHTML = '';
          if (payload.sponsors.length > 0) {
            for (const sp of payload.sponsors) {
              const li = document.createElement('li');
              const left = document.createElement('span');
              left.textContent = sp.message ? `${sp.name} · ${sp.message}` : sp.name;
              const right = document.createElement('span');
              right.textContent = sp.amount;
              li.append(left, right);
              sponsorList.appendChild(li);
            }
            sponsorList.hidden = false;
          } else {
            sponsorList.hidden = true;
          }
        }
        sponsorSec.hidden = false;
      } else {
        sponsorSec.hidden = true;
      }
    }
  };

  hydrateHudAndDialogs(data);

  // Admin live preview postMessage bridge (`?preview=1`, §3.6)
  let onPreviewPayloadUpdate: ((targetActKey?: ActKey) => void) | null = null;
  if (isPreview) {
    window.addEventListener('message', (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin) return;
      const msg = ev.data as {
        type?: string;
        act?: { key: ActKey; headline?: string; subcopy?: string; enabled?: boolean; lightingMood?: string };
        payload?: PublicPayload;
      };
      if (!msg || msg.type !== 'ym:preview') return;
      if (msg.payload && msg.payload.version === 2) {
        Object.assign(data, msg.payload);
      } else if (msg.act) {
        const target = data.acts.find((a) => a.key === msg.act?.key);
        if (target) {
          if (typeof msg.act.headline === 'string') target.headline = msg.act.headline;
          if (typeof msg.act.subcopy === 'string') target.subcopy = msg.act.subcopy;
          if (typeof msg.act.enabled === 'boolean') target.enabled = msg.act.enabled;
          if (typeof msg.act.lightingMood === 'string') target.lightingMood = msg.act.lightingMood;
        }
      }
      hydrateHudAndDialogs(data);
      onPreviewPayloadUpdate?.(msg.act?.key);
    });
  }

  const webgl2Ok = probeWebGL2HalfFloat();
  let cinemaStarted = false;
  let cinemaRunning = false;
  let resumeCinemaLoop: (() => void) | null = null;
  let pauseCinemaLoop: (() => void) | null = null;

  const enterStaticView = (savePreference: boolean) => {
    if (savePreference) writeStoredViewMode('static');
    cinemaRunning = false;
    pauseCinemaLoop?.();
    document.documentElement.classList.remove('cinema-ready');
    document.body.classList.remove('cinema-ready');
    staticHomeEl?.removeAttribute('aria-hidden');
    if (btnEnter3d && webgl2Ok && data.site.qualityCap !== 'static') {
      btnEnter3d.hidden = false;
    }
    if (modeStatusEl) {
      modeStatusEl.textContent = webgl2Ok ? '简洁阅读版' : '简洁阅读版（当前设备未开启 WebGL 2）';
    }
    if (window.__CINEMA__) window.__CINEMA__.mode = 'static';
  };

  const revealCinemaView = () => {
    cinemaRunning = true;
    document.documentElement.classList.add('cinema-ready');
    document.body.classList.add('cinema-ready');
    staticHomeEl?.setAttribute('aria-hidden', 'true');
    if (window.__CINEMA__) window.__CINEMA__.mode = '3d';
  };

  const tierProbe = resolveDeviceTier({
    payload: data,
    params,
    debugAllowed,
    webgl2Ok,
    storedViewMode: readStoredViewMode(),
  });

  const startCinema = async (overrideTier?: Active3DTier) => {
    if (cinemaStarted) {
      revealCinemaView();
      resumeCinemaLoop?.();
      return;
    }
    cinemaStarted = true;

    const canvas = document.getElementById('cinema-canvas') as HTMLCanvasElement | null;
    const hudRoot = document.getElementById('hud-root') as HTMLElement | null;
    if (!canvas || !hudRoot) {
      cinemaStarted = false;
      enterStaticView(false);
      return;
    }

    const activeTier: Active3DTier =
      overrideTier ?? (tierProbe.tier === 'low' ? 'low' : 'high');

    let debugMode: DebugViewMode = debugAllowed ? parseDebugMode(params.get('mode')) : 0;
    const scaleGridEnabled = debugAllowed && params.get('scale') === '1';
    const showPerfPanel = debugAllowed && params.get('perf') === '1';
    const textRefMode = debugAllowed && params.get('textref') === '1';
    const hideHud = (debugAllowed && params.get('hud') === '0') || textRefMode;
    hudRoot.classList.toggle('is-hidden', hideHud);
    hudRoot.dataset.debugMode = String(debugMode);

    const scaleLegendEl = document.getElementById('scale-legend');

    const fixedTimeParam =
      debugAllowed && params.has('t') && Number.isFinite(Number(params.get('t')))
        ? Number(params.get('t'))
        : null;
    const isFrozen = debugAllowed && params.get('freeze') === '1';

    // Transition freeze (`?trans=dissolve&p=0.5` or legacy `?fold=0.5`)
    let frozenTransName: string | null = null;
    let frozenTransP: number | null = null;
    if (debugAllowed) {
      const transParam = params.get('trans');
      const pParam = params.get('p');
      const legacyFold = params.get('fold');
      if (transParam && pParam !== null && Number.isFinite(Number(pParam))) {
        frozenTransName = transParam.trim().toLowerCase();
        frozenTransP = clamp(Number(pParam), 0, 1);
      } else if (legacyFold !== null && Number.isFinite(Number(legacyFold))) {
        frozenTransName = 'fold';
        frozenTransP = clamp(Number(legacyFold), 0, 1);
      }
    }

    const activeModules = getActiveActModules(data);
    let currentAct = resolveActIndex(
      debugAllowed || isPreview ? params.get('act') : null,
      activeModules
    );

    const disposeRuntimeResources: Array<() => void> = [];
    const teardownRuntime = () => {
      for (let i = disposeRuntimeResources.length - 1; i >= 0; i--) {
        try {
          disposeRuntimeResources[i]();
        } catch {
          // ignore
        }
      }
      disposeRuntimeResources.length = 0;
    };

    // Cached 256x144 static snapshots per act for `O` key Act Overview (§5.3)
    const actSnapshots = new Map<ActKey, string>();

    try {
      const mountEngineInstance = async (initialActIdx: number) => {
        const ledger = new GpuMemoryLedger();
        const pipeline = new MasterPostPipeline(canvas, {
          preserveDrawingBuffer: false,
          tier: activeTier,
          tierForced: tierProbe.forced,
          isMobile: tierProbe.isMobile,
          ledger,
        });
        disposeRuntimeResources.push(() => pipeline.dispose());

        const gfx = new TransitionGfxRunner(pipeline);
        disposeRuntimeResources.push(() => gfx.dispose());

        const transitions = new TransitionRegistry(gfx);
        disposeRuntimeResources.push(() => transitions.dispose());

        const bakeCache = new BakeCache(tierProbe.isMobile);
        disposeRuntimeResources.push(() => bakeCache.disposeAll());

        const scaleGrid = new ScaleGridOverlay(ledger);
        disposeRuntimeResources.push(() => scaleGrid.dispose());

        const textSystem = new SceneTextSystem(pipeline.renderer, ledger);
        disposeRuntimeResources.push(() => textSystem.dispose());
        textSystem.captureStaticHomeAlignment();

        const perfMonitor = new PerfMonitor(pipeline, showPerfPanel);
        disposeRuntimeResources.push(() => perfMonitor.dispose());

        const audio = new CinemaAudioEngine();

        const beaconCard = document.getElementById('beacon-card') as HTMLElement | null;
        const beaconCardName = document.getElementById('beacon-card-name');
        const beaconCardHost = document.getElementById('beacon-card-host');
        const beaconCardDesc = document.getElementById('beacon-card-desc');
        const beaconCardLink = document.getElementById('beacon-card-link') as HTMLAnchorElement | null;

        const updateBeaconCard = (site: SiteItem | null) => {
          if (!beaconCard) return;
          if (!site) {
            beaconCard.hidden = true;
            return;
          }
          const matched = data.sites.find((s) => s.id === site.id);
          const host = matched?.host || site.domainLabel || site.url;
          const desc = matched?.description || site.description || '点击前往探索公开空间';
          if (beaconCardName) beaconCardName.textContent = site.name;
          if (beaconCardHost) beaconCardHost.textContent = host;
          if (beaconCardDesc) beaconCardDesc.textContent = desc;
          if (beaconCardLink) beaconCardLink.href = site.url;
          beaconCard.hidden = false;
        };

        const engineCtx: EngineContext = {
          pipeline,
          ledger,
          bakeCache,
          seed,
          debugAllowed,
          getTier: () => pipeline.budget.tier,
          getBudget: () => pipeline.budget,
          onQuoteRequestNext: () => {
            if (!data.modules.quote) return;
            void fetchNextQuote(() => {
              audio.playPluck(NOTE.A4, 0.16);
              showToast('已翻换一句');
            });
          },
          onAudioCue: (cue) => {
            if (cue === 'paper') audio.playPluck(NOTE.E4, 0.12);
            else if (cue === 'ripple') audio.playGlassChime(NOTE.D5, 0.11);
            else if (cue === 'beaconHover') audio.playGlassChime(NOTE.Cs5, 0.09);
            else if (cue === 'beaconClick') audio.playGlassChime(NOTE.E5, 0.15);
          },
          onBeaconHover: (site) => updateBeaconCard(site),
          onBeaconClick: (site) => {
            window.open(site.url, '_blank', 'noopener,noreferrer');
          },
        };

        // Ensure WebGL dual-channel glyph atlas is ready before revealing 3D
        await textSystem.ensureAtlasForPayload(data, currentQuote, textRefMode);

        // V9 (`?textref=1`) dedicated camera-orthogonal unlit sharpness audit mode (§1.3 V9)
        if (textRefMode) {
          const v9Layer = document.getElementById('v9-ref-layer');
          const renderV9 = () => {
            const cssW = Math.max(320, window.innerWidth);
            const cssH = Math.max(320, window.innerHeight);
            const dpr = Math.min(3, window.devicePixelRatio || 1);
            const nativeW = Math.max(2, Math.round(cssW * dpr));
            const nativeH = Math.max(2, Math.round(cssH * dpr));
            pipeline.renderer.setPixelRatio(1);
            pipeline.renderer.setSize(nativeW, nativeH, false);
            const items = textSystem.renderV9SharpnessAudit(nativeW, nativeH);
            if (v9Layer) {
              const svgNs = 'http://www.w3.org/2000/svg';
              v9Layer.innerHTML = '';
              const badge = document.createElement('div');
              badge.className = 'v9-ref-badge';
              badge.textContent =
                `V9 Sharpness Audit · Upper: WebGL Ink + Red 50% DOM Reference · Lower: Pure WebGL (${nativeW}×${nativeH})`;
              v9Layer.appendChild(badge);

              const svg = document.createElementNS(svgNs, 'svg');
              svg.setAttribute('width', String(cssW));
              svg.setAttribute('height', String(cssH));
              svg.setAttribute('viewBox', `0 0 ${cssW} ${cssH}`);
              svg.style.display = 'block';
              for (const g of items) {
                const t = document.createElementNS(svgNs, 'text');
                t.setAttribute('x', String(g.xCss));
                t.setAttribute('y', String(g.baselineYCss));
                t.setAttribute('dominant-baseline', 'alphabetic');
                t.setAttribute('text-anchor', 'start');
                t.setAttribute('fill', 'rgba(224, 34, 34, 0.50)');
                t.setAttribute('font-family', `"${TITLE_FONT_FAMILY}", "Noto Serif SC", serif`);
                t.setAttribute('font-size', `${g.fontSizeCss}px`);
                t.setAttribute('font-weight', '300');
                t.textContent = g.char;
                svg.appendChild(t);
              }
              v9Layer.appendChild(svg);
              v9Layer.hidden = false;
            }
          };
          renderV9();
          const onResizeV9 = () => renderV9();
          window.addEventListener('resize', onResizeV9);
          disposeRuntimeResources.push(() => window.removeEventListener('resize', onResizeV9));

          window.__CINEMA__ = {
            ready: true,
            mode: '3d',
            goToAct: () => {},
            setDebugMode: () => {},
            setFoldFreeze: () => {},
            setTransitionFreeze: () => {},
            getPerfReport: () => perfMonitor.buildReport(),
            getTypographyStats: () => textSystem.getStats(),
            getLifecycleStates: () => [],
            getState: () => ({
              act: 0,
              actKey: 'a1',
              tier: pipeline.budget.tier,
              debugMode: 0,
              transitioning: false,
              mode: '3d',
            }),
          };
          revealCinemaView();
          return;
        }

        const lifecycle = new ActLifecycleManager(engineCtx, activeModules, data);
        disposeRuntimeResources.push(() => lifecycle.disposeAll());

        currentAct = clamp(initialActIdx, 0, Math.max(0, lifecycle.getCount() - 1));

        // Build Chapter Rail & Chapter Popover strictly from `ACTS` registry (§3.3.1)
        const railEl = document.getElementById('chapter-rail');
        const popoverEl = document.getElementById('chapter-popover') as HTMLElement | null;
        const popoverList = document.getElementById('popover-list');

        const buildNavigationDom = () => {
          if (railEl) {
            railEl.innerHTML = '';
            activeModules.forEach((mod, idx) => {
              const actCopy = getActCopy(data, mod.key);
              const label = mod.defaultLabel || actCopy?.headline || mod.key;
              const btn = document.createElement('button');
              btn.type = 'button';
              btn.className = 'rail-item';
              btn.dataset.act = String(idx);
              btn.innerHTML = `<span class="rail-num">${mod.num}</span><span class="rail-dot"></span><span class="rail-label"></span>`;
              btn.querySelector('.rail-label')!.textContent = label;
              btn.addEventListener('click', () => goToAct(idx, false));
              railEl.appendChild(btn);
            });
          }
          if (popoverList) {
            popoverList.innerHTML = '';
            activeModules.forEach((mod, idx) => {
              const btn = document.createElement('button');
              btn.type = 'button';
              btn.className = 'popover-item';
              btn.dataset.act = String(idx);
              const left = document.createElement('span');
              left.textContent = `${mod.num} · ${mod.defaultLabel}`;
              const right = document.createElement('span');
              right.className = 'popover-tag';
              right.textContent = mod.tag;
              btn.append(left, right);
              btn.addEventListener('click', () => {
                if (popoverEl) popoverEl.hidden = true;
                document.getElementById('btn-chapters')?.setAttribute('aria-expanded', 'false');
                goToAct(idx, false);
              });
              popoverList.appendChild(btn);
            });
          }
        };
        buildNavigationDom();

        const beaconLayer = document.getElementById('beacon-layer');
        const beaconButtons = new Map<number, HTMLAnchorElement>();
        const syncBeaconPinsForScene = (actIdx: number) => {
          if (!beaconLayer) return;
          const actKey = lifecycle.getActKey(actIdx);
          if (actKey !== 'a2') return;
          const scene02 = lifecycle.getReadyScene(actIdx);
          if (!scene02) return;
          const anchors = scene02.getProjectedAnchors?.() ?? [];
          if (beaconButtons.size === anchors.length && anchors.every((a) => beaconButtons.has(a.id))) {
            return;
          }
          beaconLayer.innerHTML = '';
          beaconButtons.clear();
          for (const a of anchors) {
            const link = document.createElement('a');
            link.className = 'beacon-pin';
            link.href = a.url;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.innerHTML = `
              <span class="beacon-pin-tag">
                <span class="beacon-pin-dot"></span>
                <span class="beacon-pin-name"></span>
                <span class="beacon-pin-host"></span>
              </span>
              <span class="beacon-pin-stem"></span>
            `;
            link.querySelector('.beacon-pin-name')!.textContent = a.name;
            link.querySelector('.beacon-pin-host')!.textContent = a.host;
            link.addEventListener('mouseenter', () => scene02.setHoveredSiteId?.(a.id));
            link.addEventListener('mouseleave', () => scene02.setHoveredSiteId?.(null));
            beaconLayer.appendChild(link);
            beaconButtons.set(a.id, link);
          }
        };

        let transActive = false;
        let transFrom = 0;
        let transTo = 0;
        let transStartMs = 0;
        let transHoldAccumMs = 0;
        let transLastTickMs = 0;
        let transPlugin: TransitionPlugin | null = null;
        let transTargetReady = false;
        let fromCaptured = false;
        let simClockSec = fixedTimeParam ?? 0;

        const syncUiAct = (actIdx: number) => {
          const actKey = lifecycle.getActKey(actIdx);
          hudRoot.dataset.act = actKey;
          document.getElementById('overlay-act-a1')?.classList.toggle('is-active', actKey === 'a1');
          document.getElementById('overlay-act-a2')?.classList.toggle('is-active', actKey === 'a2');
          document.querySelectorAll<HTMLButtonElement>('.rail-item').forEach((btn) => {
            btn.classList.toggle('is-active', Number(btn.dataset.act) === actIdx);
          });
          document.querySelectorAll<HTMLButtonElement>('.popover-item').forEach((btn) => {
            btn.classList.toggle('is-active', Number(btn.dataset.act) === actIdx);
          });
          if (actKey !== 'a2') updateBeaconCard(null);
          textSystem.syncSemanticDom(actKey, data, currentQuote);
          syncBeaconPinsForScene(actIdx);
        };

        const renderOverviewGrid = () => {
          const grid = document.getElementById('overview-grid');
          if (!grid) return;
          // Refresh current active act snapshot right when opening overview
          const curKey = lifecycle.getActKey(currentAct);
          if (!transActive) {
            const snap = pipeline.captureActSnapshot(pipeline.pool.ldrOut);
            if (snap) actSnapshots.set(curKey, snap);
          }
          grid.innerHTML = '';
          activeModules.forEach((mod, idx) => {
            const card = document.createElement('button');
            card.type = 'button';
            card.className = `overview-card${idx === currentAct ? ' is-active' : ''}`;
            const thumb = document.createElement('div');
            thumb.className = 'overview-thumb';
            const snapUrl = actSnapshots.get(mod.key);
            if (snapUrl) {
              const img = document.createElement('img');
              img.src = snapUrl;
              img.alt = `${mod.num} ${mod.defaultLabel} 快照`;
              thumb.appendChild(img);
            } else {
              thumb.textContent = `${mod.num} · 尚未造访`;
            }
            const meta = document.createElement('div');
            meta.className = 'overview-meta';
            const strong = document.createElement('strong');
            strong.textContent = `${mod.num} · ${mod.defaultLabel}`;
            const tag = document.createElement('span');
            tag.textContent = mod.tag;
            meta.append(strong, tag);
            card.append(thumb, meta);
            card.addEventListener('click', () => {
              (document.getElementById('dialog-overview') as HTMLDialogElement | null)?.close();
              goToAct(idx, false);
            });
            grid.appendChild(card);
          });
        };

        let activeRenderingActKey: ActKey = lifecycle.getActKey(currentAct);
        let activeRenderingCamera: import('three').Camera | null = null;
        let activeRenderingScaleMode: 'tabletop' | 'world' = 'tabletop';

        // Hook Clay Scale Grid into HDR target (with depth buffer), and WebGL Scene Typography into LDR target
        // (`ldrOut` / `capA` / `capB`) right after AgX so thin Songti serifs stay razor-sharp without AgX log-toe washout
        // while still folding onto the origami boat and blurring in rack-focus transitions!
        pipeline.beforePostHook = () => {
          if (debugMode === 1 && scaleGridEnabled && activeRenderingCamera) {
            scaleGrid.render(pipeline.renderer, activeRenderingCamera, activeRenderingScaleMode);
          }
        };
        const hasDebugCam = debugAllowed && params.has('cam');
        pipeline.afterPostHook = (outTarget) => {
          if (debugMode === 0 && !hasDebugCam) {
            textSystem.renderActSceneText({
              actKey: activeRenderingActKey,
              data,
              liveQuote: currentQuote,
              targetWidthPx: outTarget ? outTarget.width : pipeline.width,
              targetHeightPx: outTarget ? outTarget.height : pipeline.height,
              timeSec: simClockSec,
              frozen: isFrozen || frozenTransP !== null || transActive,
              lowTier: pipeline.budget.tier === 'low',
            });
          }
        };

        const syncAct1DomButtonPositions = () => {
          const anchors = textSystem.getAct1DomAnchors();
          const quoteBtn = document.getElementById('btn-next-quote') as HTMLButtonElement | null;
          const ctaAnchor = document.getElementById('act1-cta-anchor') as HTMLElement | null;
          if (quoteBtn) {
            quoteBtn.style.left = `${anchors.quoteBtnLeftCss}px`;
            quoteBtn.style.top = `${anchors.quoteBtnTopCss}px`;
            quoteBtn.hidden = !anchors.quoteVisible || !data.modules.quote || data.quoteCount <= 1;
          }
          if (ctaAnchor) {
            ctaAnchor.style.left = `${anchors.ctaLeftCss}px`;
            ctaAnchor.style.top = `${anchors.ctaTopCss}px`;
          }
        };

        onQuoteChanged3D = () => {
          void textSystem.ensureAtlasForPayload(data, currentQuote, false).then(() => {
            textSystem.syncSemanticDom(lifecycle.getActKey(currentAct), data, currentQuote);
          });
        };

        onSelectSiteFromDrawer = (site) => {
          const dialogSpaces = document.getElementById('dialog-spaces') as HTMLDialogElement | null;
          dialogSpaces?.close();
          const a2Idx = activeModules.findIndex((m) => m.key === 'a2');
          if (a2Idx >= 0) {
            if (currentAct !== a2Idx) goToAct(a2Idx, false);
            window.setTimeout(() => {
              lifecycle.getReadyScene(a2Idx)?.setHoveredSiteId?.(site.id);
            }, 60);
          }
        };

        const goToAct = (idxOrKey: number | ActKey, instant = false) => {
          const targetIdx =
            typeof idxOrKey === 'string'
              ? Math.max(0, activeModules.findIndex((m) => m.key === idxOrKey))
              : clamp(idxOrKey, 0, lifecycle.getCount() - 1);

          if (targetIdx === currentAct && !transActive) return;
          if (transActive && !instant) return;
          frozenTransName = null;
          frozenTransP = null;

          // Cache static 256x144 snapshot of outgoing act before leaving (§5.3)
          const fromKey = lifecycle.getActKey(currentAct);
          const snap = pipeline.captureActSnapshot(pipeline.pool.ldrOut);
          if (snap) actSnapshots.set(fromKey, snap);

          if (instant || lifecycle.getCount() < 2) {
            transActive = false;
            hudRoot.classList.remove('is-transitioning');
            void lifecycle.ensureWarm(targetIdx).then((scene) => {
              currentAct = targetIdx;
              lifecycle.applyResidencyWindow(currentAct, true);
              textSystem.resetEntranceClock(simClockSec);
              scene.onEnter?.();
              audio.setAct(currentAct);
              syncUiAct(currentAct);
            });
            return;
          }

          const toKey = lifecycle.getActKey(targetIdx);
          const isForwardAdjacent = targetIdx === currentAct + 1;
          const transName = resolveTransitionNameForPair(fromKey, toKey, isForwardAdjacent);

          transFrom = currentAct;
          transTo = targetIdx;
          transActive = true;
          transStartMs = performance.now();
          transLastTickMs = transStartMs;
          transHoldAccumMs = 0;
          fromCaptured = false;
          transPlugin = transitions.getLoaded(transName) ?? transitions.getLoaded('dissolve') ?? null;
          transTargetReady = lifecycle.getReadyScene(targetIdx) !== null && transitions.getLoaded(transName) !== undefined;

          hudRoot.classList.add('is-transitioning');
          audio.playFoldCue(targetIdx < currentAct);
          audio.setAct(targetIdx);

          void Promise.all([
            lifecycle.ensureWarm(targetIdx),
            transitions.ensureTransition(transName),
          ])
            .then(([, loadedTrans]) => {
              transPlugin = loadedTrans;
              transTargetReady = true;
            })
            .catch(() => {
              // If async chunk fails, abort transition cleanly back to outgoing act
              transActive = false;
              hudRoot.classList.remove('is-transitioning');
            });
        };

        onPreviewPayloadUpdate = (targetKey) => {
          void (async () => {
            await textSystem.ensureAtlasForPayload(data, currentQuote, false);
            if (targetKey) {
              const idx = activeModules.findIndex((m) => m.key === targetKey);
              if (idx >= 0) {
                currentAct = idx;
              }
            }
            await lifecycle.rebuildActWithPayload(currentAct, data);
            syncUiAct(currentAct);
          })();
        };

        // Initial viewport resize + pipeline warm + initial act warm + universal `dissolve` warm
        const handleResize = () => {
          const w = window.innerWidth;
          const h = window.innerHeight;
          pipeline.resize(w, h, window.devicePixelRatio || 1);
          gfx.resize(pipeline.width, pipeline.height);
          lifecycle.resizeAll(pipeline.width, pipeline.height, pipeline.aspect);
          fromCaptured = false;
        };
        handleResize();
        window.addEventListener('resize', handleResize);
        disposeRuntimeResources.push(() => window.removeEventListener('resize', handleResize));

        await pipeline.warm();
        const initialScene = await lifecycle.ensureWarm(currentAct);
        await transitions.ensureTransition('dissolve');

        // If transition freeze was requested (`?trans=fold|dissolve&p=...`), prewarm both acts & that transition now
        let frozenToIdx = clamp(currentAct + 1, 0, lifecycle.getCount() - 1);
        if (debugAllowed && params.has('to')) {
          frozenToIdx = resolveActIndex(params.get('to'), activeModules);
        } else if (frozenTransName && currentAct === lifecycle.getCount() - 1 && currentAct > 0) {
          frozenToIdx = currentAct - 1;
        }

        if (frozenTransName && frozenTransP !== null && lifecycle.getCount() >= 2) {
          await lifecycle.ensureWarm(frozenToIdx);
          await transitions.ensureTransition(frozenTransName);
          if (frozenTransName === 'fold') {
            // Also warm forward pair
          }
          hudRoot.classList.add('is-transitioning');
        }

        const pointer: PointerState = { nx: 0, ny: 0, cx: 0, cy: 0, down: false, active: false };

        const renderSceneWithHooks = (
          actIdx: number,
          target: import('three').WebGLRenderTarget,
          state: import('./engine/types').SceneRenderState
        ) => {
          const scene = lifecycle.getReadyScene(actIdx);
          if (!scene) return;
          activeRenderingActKey = lifecycle.getActKey(actIdx);
          activeRenderingCamera = scene.getCamera?.() ?? null;
          activeRenderingScaleMode = scene.scaleMode ?? 'tabletop';
          scene.render(target, state);
        };

        // First-frame GPU benchmark (> 40ms -> downgrade auto HIGH to LOW, §3.3.2)
        const settleState = {
          time: simClockSec,
          dt: 0.016,
          elapsed: simClockSec,
          aspect: pipeline.aspect,
          width: pipeline.width,
          height: pipeline.height,
          quality: pipeline.qualityScale,
          tier: pipeline.budget.tier,
          debugMode,
          scaleGrid: scaleGridEnabled,
          pointer,
        };
        renderSceneWithHooks(currentAct, pipeline.pool.ldrOut, settleState);
        pipeline.present(pipeline.pool.ldrOut, simClockSec, 0);
        pipeline.gl.finish();

        if (!tierProbe.forced && pipeline.budget.tier === 'high' && !isFrozen && frozenTransP === null) {
          const benchStart = performance.now();
          renderSceneWithHooks(currentAct, pipeline.pool.ldrOut, settleState);
          pipeline.present(pipeline.pool.ldrOut, simClockSec, 0);
          pipeline.gl.finish();
          const benchMs = performance.now() - benchStart;
          if (benchMs > 40) {
            pipeline.setTier('low', tierProbe.isMobile);
            gfx.resize(pipeline.width, pipeline.height);
            lifecycle.resizeAll(pipeline.width, pipeline.height, pipeline.aspect);
            lifecycle.notifyTierChange(pipeline.budget);
          }
        }

        // Apply residency window: keeps currentAct `active`, schedules next act `warm` in idle!
        if (frozenTransP === null) {
          lifecycle.applyResidencyWindow(currentAct, true);
        }
        // Prewarm `fold` in idle if `a2` is enabled so `01 -> 02` starts instantly
        if (activeModules.some((m) => m.key === 'a2')) {
          window.setTimeout(() => {
            void transitions.ensureTransition('fold').catch(() => {});
          }, 260);
        }

        textSystem.resetEntranceClock(simClockSec);
        syncUiAct(currentAct);
        syncAct1DomButtonPositions();
        initialScene.onEnter?.();

        // Cache initial snapshot for overview
        const firstSnap = pipeline.captureActSnapshot(pipeline.pool.ldrOut);
        if (firstSnap) actSnapshots.set(lifecycle.getActKey(currentAct), firstSnap);

        // ==================== Input & Gesture Arbitration (§5.3) ====================
        let lastInteractionMs = performance.now();
        const markInteraction = () => {
          lastInteractionMs = performance.now();
        };

        const updatePointer = (ev: PointerEvent) => {
          pointer.cx = ev.clientX;
          pointer.cy = ev.clientY;
          pointer.nx = (ev.clientX / Math.max(1, window.innerWidth)) * 2 - 1;
          pointer.ny = (ev.clientY / Math.max(1, window.innerHeight)) * 2 - 1;
          pointer.active = true;
          markInteraction();
        };

        const onPointerMove = (ev: PointerEvent) => {
          updatePointer(ev);
          if (!transActive && cinemaRunning) {
            lifecycle.getReadyScene(currentAct)?.onPointerMove?.(pointer);
          }
        };
        const onPointerDown = (ev: PointerEvent) => {
          updatePointer(ev);
          pointer.down = true;
          if (!transActive && cinemaRunning) {
            lifecycle.getReadyScene(currentAct)?.onPointerDown?.(pointer);
          }
        };
        const onPointerUp = () => {
          pointer.down = false;
          markInteraction();
          if (cinemaRunning) {
            lifecycle.getReadyScene(currentAct)?.onPointerUp?.();
          }
        };

        canvas.addEventListener('pointermove', onPointerMove);
        canvas.addEventListener('pointerdown', onPointerDown);
        window.addEventListener('pointerup', onPointerUp);
        disposeRuntimeResources.push(() => {
          canvas.removeEventListener('pointermove', onPointerMove);
          canvas.removeEventListener('pointerdown', onPointerDown);
          window.removeEventListener('pointerup', onPointerUp);
        });

        // Directional touch swipe arbitration (>= 48px after 12px axis lock, respecting scrollable DOM, §5.3)
        let touchStartX = 0;
        let touchStartY = 0;
        let touchTarget: EventTarget | null = null;
        let touchAxis: 'none' | 'v' | 'h' = 'none';
        let touchActive = false;

        const onTouchStart = (ev: TouchEvent) => {
          markInteraction();
          if (!cinemaRunning || ev.touches.length !== 1 || document.querySelector('dialog[open]')) {
            touchActive = false;
            return;
          }
          touchStartX = ev.touches[0].clientX;
          touchStartY = ev.touches[0].clientY;
          touchTarget = ev.target;
          touchAxis = 'none';
          touchActive = true;
        };
        const onTouchMove = (ev: TouchEvent) => {
          markInteraction();
          if (!touchActive || ev.touches.length !== 1) return;
          const dx = ev.touches[0].clientX - touchStartX;
          const dy = ev.touches[0].clientY - touchStartY;
          if (touchAxis === 'none' && Math.hypot(dx, dy) >= 12) {
            touchAxis = Math.abs(dy) >= Math.abs(dx) ? 'v' : 'h';
          }
        };
        const onTouchEnd = (ev: TouchEvent) => {
          markInteraction();
          if (!touchActive || ev.changedTouches.length === 0) return;
          touchActive = false;
          if (transActive || document.querySelector('dialog[open]')) return;

          const dx = ev.changedTouches[0].clientX - touchStartX;
          const dy = ev.changedTouches[0].clientY - touchStartY;

          if (touchAxis === 'v' && Math.abs(dy) >= 48) {
            // Swipe up (dy < 0) scrolls down (deltaY > 0); swipe down (dy > 0) scrolls up (deltaY < 0)
            const scrollDir = -dy;
            if (canScrollDomInDirection(touchTarget, scrollDir)) return;
            if (dy < 0 && currentAct < lifecycle.getCount() - 1) {
              goToAct(currentAct + 1);
            } else if (dy > 0 && currentAct > 0) {
              goToAct(currentAct - 1);
            }
          } else if (touchAxis === 'h' && Math.abs(dx) >= 48) {
            lifecycle.getReadyScene(currentAct)?.onHorizontalSwipe?.(dx < 0 ? 'next' : 'prev');
          }
        };

        window.addEventListener('touchstart', onTouchStart, { passive: true });
        window.addEventListener('touchmove', onTouchMove, { passive: true });
        window.addEventListener('touchend', onTouchEnd, { passive: true });
        disposeRuntimeResources.push(() => {
          window.removeEventListener('touchstart', onTouchStart);
          window.removeEventListener('touchmove', onTouchMove);
          window.removeEventListener('touchend', onTouchEnd);
        });

        let wheelLockUntil = 0;
        const onWheel = (ev: WheelEvent) => {
          markInteraction();
          if (!cinemaRunning || document.querySelector('dialog[open]')) return;
          if (canScrollDomInDirection(ev.target, ev.deltaY)) return;
          const now = performance.now();
          if (now < wheelLockUntil || transActive) return;
          if (Math.abs(ev.deltaY) < 28) return;
          wheelLockUntil = now + 900;
          if (ev.deltaY > 0 && currentAct < lifecycle.getCount() - 1) {
            goToAct(currentAct + 1);
          } else if (ev.deltaY < 0 && currentAct > 0) {
            goToAct(currentAct - 1);
          }
        };
        window.addEventListener('wheel', onWheel, { passive: true });
        disposeRuntimeResources.push(() => window.removeEventListener('wheel', onWheel));

        const dialogSpaces = document.getElementById('dialog-spaces') as HTMLDialogElement | null;
        const dialogAbout = document.getElementById('dialog-about') as HTMLDialogElement | null;
        const dialogContact = document.getElementById('dialog-contact') as HTMLDialogElement | null;
        const dialogOverview = document.getElementById('dialog-overview') as HTMLDialogElement | null;
        const dialogHelp = document.getElementById('dialog-help') as HTMLDialogElement | null;
        const btnAudio = document.getElementById('btn-audio') as HTMLButtonElement | null;
        const audioLabel = document.getElementById('audio-label');
        const btnChapters = document.getElementById('btn-chapters') as HTMLButtonElement | null;

        const toggleAudio = () => {
          const on = audio.toggle();
          btnAudio?.setAttribute('aria-pressed', String(on));
          if (audioLabel) audioLabel.textContent = on ? '声景开' : '声景';
          audio.setAct(currentAct);
        };

        const openOverview = () => {
          if (!dialogOverview) return;
          if (popoverEl) popoverEl.hidden = true;
          btnChapters?.setAttribute('aria-expanded', 'false');
          if (dialogOverview.open) {
            dialogOverview.close();
          } else {
            renderOverviewGrid();
            dialogOverview.showModal();
          }
        };

        const toggleHelp = () => {
          if (!dialogHelp) return;
          if (popoverEl) popoverEl.hidden = true;
          btnChapters?.setAttribute('aria-expanded', 'false');
          if (dialogHelp.open) dialogHelp.close();
          else dialogHelp.showModal();
        };

        const onKeyDown = (ev: KeyboardEvent) => {
          markInteraction();
          if (!cinemaRunning) return;

          if (ev.key === 'Escape') {
            if (popoverEl && !popoverEl.hidden) {
              popoverEl.hidden = true;
              btnChapters?.setAttribute('aria-expanded', 'false');
              ev.preventDefault();
              return;
            }
            const openDlg = document.querySelector<HTMLDialogElement>('dialog[open]');
            if (openDlg) {
              openDlg.close();
              ev.preventDefault();
            }
            return;
          }

          if (isTextInputElement(ev.target) || isTextInputElement(document.activeElement)) {
            return;
          }

          if (ev.code === 'KeyO' && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
            ev.preventDefault();
            openOverview();
            return;
          }
          if (ev.code === 'KeyM' && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
            ev.preventDefault();
            toggleAudio();
            return;
          }
          if (ev.key === '?' && !ev.ctrlKey && !ev.metaKey) {
            ev.preventDefault();
            toggleHelp();
            return;
          }
          if (debugAllowed && ev.code === 'KeyP' && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
            ev.preventDefault();
            const json = JSON.stringify(perfMonitor.buildReport(), null, 2);
            void copyText(json, '最近 20 秒性能与显存 JSON');
            return;
          }

          if (document.querySelector('dialog[open]')) return;

          // §5.3: Do not hijack Space when focus is on a button or link
          if (
            ev.code === 'Space' &&
            (isInteractiveControl(ev.target) || isInteractiveControl(document.activeElement))
          ) {
            return;
          }

          if (ev.code === 'Space' || ev.code === 'ArrowRight' || ev.code === 'ArrowDown') {
            ev.preventDefault();
            if (currentAct < lifecycle.getCount() - 1) goToAct(currentAct + 1);
          } else if (ev.code === 'ArrowLeft' || ev.code === 'ArrowUp') {
            ev.preventDefault();
            if (currentAct > 0) goToAct(currentAct - 1);
          }
        };
        window.addEventListener('keydown', onKeyDown);
        disposeRuntimeResources.push(() => window.removeEventListener('keydown', onKeyDown));

        // Wire HUD buttons (cleanly removable on context rebuild)
        const bindClick = (id: string, fn: () => void) => {
          const el = document.getElementById(id);
          if (!el) return;
          el.addEventListener('click', fn);
          disposeRuntimeResources.push(() => el.removeEventListener('click', fn));
        };

        bindClick('btn-home', () => goToAct(0));
        bindClick('btn-embark', () => {
          if (lifecycle.getCount() > 1) goToAct(1);
        });
        bindClick('btn-back-origin', () => goToAct(0));
        bindClick('btn-next-quote', () => {
          lifecycle.getReadyScene(currentAct)?.triggerAction?.('flutter');
          void fetchNextQuote(() => audio.playPluck(NOTE.A4, 0.16));
        });
        bindClick('btn-static-mode', () => enterStaticView(true));
        bindClick('btn-audio', toggleAudio);
        bindClick('btn-chapters', () => {
          if (!popoverEl) return;
          popoverEl.hidden = !popoverEl.hidden;
          btnChapters?.setAttribute('aria-expanded', String(!popoverEl.hidden));
        });
        bindClick('btn-open-overview', openOverview);
        bindClick('btn-open-help', toggleHelp);
        bindClick('btn-spaces', () => {
          if (popoverEl) popoverEl.hidden = true;
          dialogSpaces?.showModal();
        });
        bindClick('btn-about', () => {
          if (popoverEl) popoverEl.hidden = true;
          dialogAbout?.showModal();
        });
        bindClick('btn-contact', () => {
          if (popoverEl) popoverEl.hidden = true;
          const qrBox = document.getElementById('dialog-qr-box');
          if (qrBox) qrBox.hidden = true;
          dialogContact?.showModal();
        });

        let rafId = 0;
        let lastMs = performance.now();
        let lastRenderedMs = 0;

        const tick = (nowMs: number) => {
          if (!cinemaRunning) {
            rafId = 0;
            return;
          }

          // §5.2 Mobile thermal guard: throttle to 30fps after 8s of inactivity, restore immediately on touch
          if (
            pipeline.budget.isMobile &&
            !transActive &&
            !isFrozen &&
            frozenTransP === null &&
            nowMs - lastInteractionMs > MOBILE_IDLE_THROTTLE_MS &&
            nowMs - lastRenderedMs < 32.0
          ) {
            rafId = requestAnimationFrame(tick);
            return;
          }
          lastRenderedMs = nowMs;

          const rawDtMs = nowMs - lastMs;
          lastMs = nowMs;
          const dt = isFrozen ? 0 : clamp(rawDtMs / 1000, 0.001, 0.05);
          if (!isFrozen) {
            simClockSec += dt;
          }
          const time = simClockSec;

          perfMonitor.beginFrame();

          if (!isFrozen && frozenTransP === null) {
            const adapt = pipeline.updateAdaptiveQuality(rawDtMs, transActive);
            if (adapt.resized) {
              gfx.resize(pipeline.width, pipeline.height);
              lifecycle.resizeAll(pipeline.width, pipeline.height, pipeline.aspect);
              if (adapt.downgradedToLow) {
                lifecycle.notifyTierChange(pipeline.budget);
              }
              fromCaptured = false;
            }
          }

          const renderState = {
            time,
            dt,
            elapsed: time,
            aspect: pipeline.aspect,
            width: pipeline.width,
            height: pipeline.height,
            quality: pipeline.qualityScale,
            tier: pipeline.budget.tier,
            debugMode,
            scaleGrid: scaleGridEnabled,
            pointer,
          };

          if (scaleLegendEl) {
            const showScale = debugMode === 1 && scaleGridEnabled;
            scaleLegendEl.hidden = !showScale;
            if (showScale) {
              const mode = lifecycle.getReadyScene(currentAct)?.scaleMode ?? 'tabletop';
              scaleLegendEl.textContent =
                mode === 'tabletop'
                  ? 'CLAY SCALE GRID · 1m (Blue) / 10cm (Slate) / 1cm (Rust)'
                  : 'CLAY SCALE GRID · 10m (Red) / 1m (Slate)';
            }
          }

          // Branch A: Deterministic frozen transition (`?trans=...&p=...`)
          if (frozenTransName && frozenTransP !== null && lifecycle.getCount() >= 2) {
            const plug = transitions.getLoaded(frozenTransName) ?? transitions.getLoaded('dissolve');
            const fromScene = lifecycle.getReadyScene(currentAct);
            const toScene = lifecycle.getReadyScene(frozenToIdx);
            if (plug && fromScene && toScene) {
              if (plug.name === 'fold') {
                toScene.triggerAction?.('setBoatVisible', frozenTransP >= 0.94);
              }
              if (!fromCaptured) {
                renderSceneWithHooks(currentAct, gfx.fboA, renderState);
                fromCaptured = true;
              }
              renderSceneWithHooks(frozenToIdx, gfx.fboB, renderState);
              plug.render({
                A: gfx.fboA,
                B: gfx.fboB,
                p: frozenTransP,
                out: pipeline.pool.ldrOut,
                aspect: pipeline.aspect,
                time,
                tier: pipeline.budget.tier,
                anchor: toScene.getLandingAnchor?.(),
              });
              pipeline.present(pipeline.pool.ldrOut, time, 0);
            }
          } else if (transActive) {
            // Branch B: Live transition with non-black-frame midpoint breathing hold (§3.3.4)
            const activePlug = transPlugin ?? transitions.getLoaded('dissolve');
            const stepMs = Math.max(0, nowMs - transLastTickMs);
            transLastTickMs = nowMs;

            if (!activePlug) {
              // Fallback: keep rendering outgoing act until dissolve finishes compiling
              renderSceneWithHooks(transFrom, pipeline.pool.ldrOut, renderState);
              pipeline.present(pipeline.pool.ldrOut, time, 0);
            } else {
              if (!fromCaptured) {
                renderSceneWithHooks(transFrom, gfx.fboA, renderState);
                // Seed capB with capA so even if B isn't ready yet, zero black pixels can ever appear!
                gfx.blit(gfx.fboA, gfx.fboB);
                fromCaptured = true;
              }

              const rawElapsedSec = (nowMs - transStartMs - transHoldAccumMs) / 1000;
              let effectiveP = clamp(rawElapsedSec / activePlug.dur, 0, 1);
              const incomingScene = lifecycle.getReadyScene(transTo);

              if ((!transTargetReady || !incomingScene) && effectiveP >= 0.45) {
                // Target act still loading/warming: hold at midpoint with 0.5s breathing oscillation (§3.3.4)
                transHoldAccumMs += stepMs;
                const holdSec = transHoldAccumMs / 1000;
                effectiveP = 0.45 + 0.025 * Math.sin(holdSec * Math.PI * 4);
              }

              if (incomingScene) {
                if (activePlug.name === 'fold') {
                  incomingScene.triggerAction?.('setBoatVisible', effectiveP >= 0.93);
                } else {
                  incomingScene.triggerAction?.('setBoatVisible', true);
                }
                renderSceneWithHooks(transTo, gfx.fboB, renderState);
              }

              activePlug.render({
                A: gfx.fboA,
                B: gfx.fboB,
                p: effectiveP,
                out: pipeline.pool.ldrOut,
                aspect: pipeline.aspect,
                time,
                tier: pipeline.budget.tier,
                anchor: incomingScene?.getLandingAnchor?.(),
              });
              pipeline.present(pipeline.pool.ldrOut, time, 0);

              if (transTargetReady && incomingScene && effectiveP >= 1) {
                transActive = false;
                currentAct = transTo;
                incomingScene.triggerAction?.('setBoatVisible', true);
                lifecycle.applyResidencyWindow(currentAct, true);
                hudRoot.classList.remove('is-transitioning');
                textSystem.resetEntranceClock(simClockSec);
                incomingScene.onEnter?.();
                syncUiAct(currentAct);
              }
            }
          } else {
            // Branch C: Steady active act rendering
            const activeScene = lifecycle.getReadyScene(currentAct);
            if (activeScene) {
              activeScene.triggerAction?.('setBoatVisible', true);
              renderSceneWithHooks(currentAct, pipeline.pool.ldrOut, renderState);
              pipeline.present(pipeline.pool.ldrOut, time, 0);

              const curKey = lifecycle.getActKey(currentAct);
              if (curKey === 'a1') {
                syncAct1DomButtonPositions();
              } else if (curKey === 'a2') {
                syncBeaconPinsForScene(currentAct);
                const anchors = activeScene.getProjectedAnchors?.() ?? [];
                const isNarrow = window.innerWidth < 768;
                anchors.forEach((a, idx) => {
                  const btn = beaconButtons.get(a.id);
                  if (!btn) return;
                  if (isNarrow) {
                    const xPct = anchors.length === 1 ? 50 : idx === 0 ? 28 : 72;
                    btn.style.left = `${xPct}%`;
                    btn.style.top = '36%';
                    btn.style.display = 'flex';
                  } else {
                    btn.style.left = `${(clamp(a.sx, 0.14, 0.84) * 100).toFixed(2)}%`;
                    btn.style.top = `${(clamp(a.sy, 0.20, 0.72) * 100).toFixed(2)}%`;
                    btn.style.display = a.visible ? 'flex' : 'none';
                  }
                  btn.classList.toggle('is-hovered', a.hovered);
                });
              }
            }
          }

          perfMonitor.endFrame(nowMs, rawDtMs, lifecycle.getActKey(currentAct));
          rafId = requestAnimationFrame(tick);
        };

        pauseCinemaLoop = () => {
          if (rafId) {
            cancelAnimationFrame(rafId);
            rafId = 0;
          }
        };
        resumeCinemaLoop = () => {
          if (!rafId && cinemaRunning) {
            lastMs = performance.now();
            rafId = requestAnimationFrame(tick);
          }
        };
        disposeRuntimeResources.push(() => pauseCinemaLoop?.());

        window.__CINEMA__ = {
          ready: true,
          mode: '3d',
          goToAct,
          setDebugMode: (m) => {
            debugMode = m;
            hudRoot.dataset.debugMode = String(m);
          },
          setFoldFreeze: (p) => {
            frozenTransName = p === null ? null : 'fold';
            frozenTransP = p;
            fromCaptured = false;
            hudRoot.classList.toggle('is-transitioning', p !== null);
          },
          setTransitionFreeze: (name, p) => {
            frozenTransName = name;
            frozenTransP = p;
            fromCaptured = false;
            hudRoot.classList.toggle('is-transitioning', p !== null);
            if (name) void transitions.ensureTransition(name);
          },
          getPerfReport: () => perfMonitor.buildReport(),
          getTypographyStats: () => textSystem.getStats(),
          getLifecycleStates: () => lifecycle.getStatesSnapshot(),
          getState: () => ({
            act: currentAct,
            actKey: lifecycle.getActKey(currentAct),
            tier: pipeline.budget.tier,
            debugMode,
            transitioning: transActive,
            mode: cinemaRunning ? '3d' : 'static',
          }),
        };

        revealCinemaView();
        rafId = requestAnimationFrame(tick);
      };

      // Close handlers on native dialogs (wired once on document)
      document.querySelectorAll<HTMLButtonElement>('[data-close]').forEach((btn) => {
        btn.addEventListener('click', () => btn.closest('dialog')?.close());
      });
      document.querySelectorAll<HTMLDialogElement>('dialog.cinema-dialog').forEach((dlg) => {
        dlg.addEventListener('click', (ev) => {
          if (ev.target === dlg) dlg.close();
        });
      });

      // WebGL Context Loss & Restoration (§3.3.4)
      canvas.addEventListener('webglcontextlost', (ev) => {
        ev.preventDefault();
        enterStaticView(false);
      });
      canvas.addEventListener('webglcontextrestored', () => {
        teardownRuntime();
        void mountEngineInstance(currentAct).catch(() => {
          enterStaticView(false);
        });
      });

      const timeoutPromise = new Promise<never>((_, reject) => {
        window.setTimeout(() => reject(new Error('cinema warm-up timeout')), CINEMA_WARM_TIMEOUT_MS);
      });

      await Promise.race([mountEngineInstance(currentAct), timeoutPromise]);
    } catch {
      // Per DESIGN_PLAN_v2.md §3.2: fail/timeout silently stays on static homepage
      cinemaStarted = false;
      teardownRuntime();
      enterStaticView(false);
    }
  };

  btnEnter3d?.addEventListener('click', () => {
    writeStoredViewMode('3d');
    void startCinema('high');
  });

  if (tierProbe.tier === 'static') {
    window.__CINEMA__ = {
      ready: true,
      mode: 'static',
      goToAct: () => {},
      setDebugMode: () => {},
      setFoldFreeze: () => {},
      setTransitionFreeze: () => {},
      getPerfReport: () => null,
      getTypographyStats: () => null,
      getLifecycleStates: () => [],
      getState: () => ({
        act: 0,
        actKey: 'a1',
        tier: 'static',
        debugMode: 0,
        transitioning: false,
        mode: 'static',
      }),
    };
    enterStaticView(false);
    return;
  }

  await startCinema(tierProbe.tier);
}

void boot();
