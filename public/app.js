/* ============================================================================
 * 忆梦个人主页 (zhr035.com) — 4K Multi-Plane 2.5D Scroll Storytelling Stage
 * Reversible progress function p in [0..1] + dynamic CMS hydration + QA hooks
 * ============================================================================ */

const params = new URLSearchParams(window.location.search);
const IS_SCREENSHOT = params.get('screenshot') === '1';
const FORCED_P = params.has('p') ? Math.max(0, Math.min(1, Number(params.get('p')))) : null;
const REDUCED_MOTION =
  params.get('reducedMotion') === '1' ||
  (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
const COARSE_POINTER =
  window.matchMedia && window.matchMedia('(pointer: coarse)').matches;

if (REDUCED_MOTION) {
  document.body.classList.add('reduced-motion');
}

const DATA = window.__SITE_DATA__ || {
  site: { title: '忆梦 · 个人主页', loaderEnabled: true, parallaxIntensity: 'normal', launchDate: '2026-09-30', icpNumber: '新ICP备2026009182号', icpUrl: 'https://beian.miit.gov.cn/' },
  profile: { name: '忆梦', coverTitle: '忆梦', avatarUrl: '/assets/brand/yimeng-avatar.png', mottos: ['我热爱你所热爱的一切！'], aboutTitle: '关于我', aboutContent: '', location: '中国 · 武汉', roleLine: '数字创作者 / 全栈探索者' },
  modules: { about: true, quote: true, sites: true, lifestyle: true, friends: false, sponsor: false },
  headings: { sitesTitle: '公开空间', sitesSubtitle: '', lifestyleTitle: '日常与志趣', lifestyleSubtitle: '', friendsTitle: '同路友人', contactTitle: '保持联系', contactSubtitle: '' },
  scenes: [],
  sites: [],
  contacts: [],
  quote: { id: 0, content: '世事一场大梦，人生几度秋凉。', author: '苏轼' },
  lifestyle: { routines: [], interests: [] },
  friends: [],
  sponsors: []
};

// Transition windows (measured in normalized scroll progress p in [0..1])
// Matching QA command:
//   --chapters "0.00,0.06,0.29,0.54,0.77,0.97"
//   --transitions "0.15:0.21,0.38:0.44,0.61:0.67,0.81:0.87"
const T12 = { start: 0.15, end: 0.21 }; // Lateral column wipe (S1 -> S2)
const T23 = { start: 0.38, end: 0.44 }; // Lateral gallery pier wipe (S2 -> S3)
const T34 = { start: 0.61, end: 0.67, swap: 0.64 }; // Symmetrical parting doors (S3 -> S4)
const T45 = { start: 0.81, end: 0.87 }; // Vertical parapet tilt wipe (S4 -> S5)

const clamp = (v, lo = 0, hi = 1) => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a, b, t) => a + (b - a) * t;
const seg = (p, a, b) => clamp((p - a) / (b - a), 0, 1);
const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);
const easeInOutCubic = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

// Elements
const els = {
  loader: document.getElementById('stage-loader'),
  header: document.getElementById('site-header'),
  brandBtn: document.getElementById('brand-home-btn'),
  scrollTrack: document.getElementById('scroll-track'),
  s1: document.getElementById('scene-1'),
  s1Scene: document.getElementById('s1-scene'),
  s1TitlePlane: document.getElementById('s1-title-plane'),
  s1Mid: document.getElementById('s1-mid'),
  s1Near: document.getElementById('s1-near'),
  s1Copy: document.getElementById('s1-copy'),
  s2: document.getElementById('scene-2'),
  s2Scene: document.getElementById('s2-scene'),
  s2Mid: document.getElementById('s2-mid'),
  s2Near: document.getElementById('s2-near'),
  s2Copy: document.getElementById('s2-copy'),
  s3: document.getElementById('scene-3'),
  s3Scene: document.getElementById('s3-scene'),
  s3Mid: document.getElementById('s3-mid'),
  s3Near: document.getElementById('s3-near'),
  s3Copy: document.getElementById('s3-copy'),
  s4: document.getElementById('scene-4'),
  s4Scene: document.getElementById('s4-scene'),
  s4Mid: document.getElementById('s4-mid'),
  s4Near: document.getElementById('s4-near'),
  s4Copy: document.getElementById('s4-copy'),
  s5: document.getElementById('scene-5'),
  s5Scene: document.getElementById('s5-scene'),
  s5Mid: document.getElementById('s5-mid'),
  s5Near: document.getElementById('s5-near'),
  s5Copy: document.getElementById('s5-copy'),
  w12: document.getElementById('wipe-12'),
  w12Img: document.getElementById('w12-img'),
  w23: document.getElementById('wipe-23'),
  w23Img: document.getElementById('w23-img'),
  w34: document.getElementById('wipe-34'),
  w34Left: document.getElementById('w34-left'),
  w34Right: document.getElementById('w34-right'),
  w45: document.getElementById('wipe-45'),
  w45Img: document.getElementById('w45-img'),
  navDialog: document.getElementById('nav-dialog'),
  contactDialog: document.getElementById('contact-dialog'),
  friendsDialog: document.getElementById('friends-dialog'),
  sponsorDialog: document.getElementById('sponsor-dialog'),
  toast: document.getElementById('copy-toast')
};

// ---------------- Toast helper ----------------
let toastTimer = null;
function showToast(text) {
  if (!els.toast) return;
  els.toast.textContent = text;
  els.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove('show'), 2400);
}

async function copyText(text, label) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(`已复制${label}：${text}`);
  } catch {
    showToast(`${label}：${text}`);
  }
}

// ---------------- Hydrate CMS Content ----------------
function hydrateFromData() {
  const { site, profile, modules, headings, scenes, sites, contacts, quote, lifestyle, friends, sponsors } = DATA;
  const sceneMap = Object.fromEntries((scenes || []).map((s) => [s.scene_key, s]));

  // Apply custom scene image overrides from Admin if customized
  const layerBindings = [
    ['s1', els.s1Scene, els.s1Mid, els.s1Near],
    ['s2', els.s2Scene, els.s2Mid, els.s2Near],
    ['s3', els.s3Scene, els.s3Mid, els.s3Near],
    ['s4', els.s4Scene, els.s4Mid, els.s4Near],
    ['s5', els.s5Scene, els.s5Mid, els.s5Near]
  ];
  for (const [key, scImg, midImg, nearImg] of layerBindings) {
    const row = sceneMap[key];
    if (!row) continue;
    if (row.scene_layer && scImg && scImg.getAttribute('src') !== row.scene_layer) scImg.src = row.scene_layer;
    if (row.mid_layer && midImg && midImg.getAttribute('src') !== row.mid_layer) midImg.src = row.mid_layer;
    if (row.near_layer && nearImg && nearImg.getAttribute('src') !== row.near_layer) nearImg.src = row.near_layer;
  }

  // Brand & Scene 1 Cover
  const coverTitle = profile.coverTitle || profile.name || '忆梦';
  const coverEl = document.getElementById('cover-title');
  const loaderGlyph = document.getElementById('loader-glyph');
  if (coverEl) coverEl.textContent = coverTitle;
  if (loaderGlyph) loaderGlyph.textContent = coverTitle;
  if (els.brandBtn) els.brandBtn.textContent = profile.name || '忆梦';

  const mottoEl = document.getElementById('cover-motto');
  if (mottoEl) {
    mottoEl.textContent = (profile.mottos && profile.mottos[0]) || sceneMap.s1?.subcopy || '我热爱你所热爱的一切！';
  }

  // Scene 2: Profile + Local Daily Quote
  const avatarEl = document.getElementById('profile-avatar');
  if (avatarEl && profile.avatarUrl) avatarEl.src = profile.avatarUrl;
  const nameEl = document.getElementById('profile-name');
  if (nameEl) nameEl.textContent = profile.name || '忆梦';
  const roleEl = document.getElementById('profile-role');
  if (roleEl) {
    const bits = [profile.location, profile.roleLine].filter(Boolean);
    roleEl.textContent = bits.join(' / ');
  }
  const s2Heading = document.getElementById('s2-heading');
  const s2Body = document.getElementById('s2-body');
  if (s2Heading) s2Heading.textContent = sceneMap.s2?.headline || profile.aboutTitle || '关于我';
  if (s2Body) s2Body.textContent = profile.aboutContent || sceneMap.s2?.subcopy || '';

  const identityEl = document.getElementById('profile-identity');
  if (identityEl && !modules.about) {
    identityEl.style.display = 'none';
    if (s2Body) s2Body.style.display = 'none';
  }

  const quoteBlock = document.getElementById('quote-block');
  const quoteText = document.getElementById('quote-text');
  const quoteAuthor = document.getElementById('quote-author');
  let currentQuoteId = quote?.id || 0;
  if (!modules.quote && quoteBlock) {
    quoteBlock.style.display = 'none';
  } else if (quoteText && quoteAuthor && quote) {
    quoteText.textContent = quote.content;
    quoteAuthor.textContent = quote.author ? `摘自 ${quote.author}` : '';
  }

  const refreshBtn = document.getElementById('refresh-quote-btn');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', async () => {
      refreshBtn.disabled = true;
      try {
        const res = await fetch(`/api/public/quote?exclude=${currentQuoteId}`);
        if (res.ok) {
          const next = await res.json();
          currentQuoteId = next.id || 0;
          if (quoteText) quoteText.textContent = next.content;
          if (quoteAuthor) quoteAuthor.textContent = next.author ? `摘自 ${next.author}` : '';
        }
      } catch {
        // ignore transient network failure
      } finally {
        refreshBtn.disabled = false;
      }
    });
  }

  // Scene 3: Public Spaces (Blog & SHOW + Admin managed)
  const s3Heading = document.getElementById('s3-heading');
  const s3Body = document.getElementById('s3-body');
  if (s3Heading) s3Heading.textContent = sceneMap.s3?.headline || headings.sitesTitle || '公开空间';
  if (s3Body) s3Body.textContent = headings.sitesSubtitle || sceneMap.s3?.subcopy || '';

  const sitesList = document.getElementById('sites-list');
  const dialogSitesLinks = document.getElementById('dialog-sites-links');
  const dialogSitesGroup = document.getElementById('dialog-sites-group');
  if (sitesList) {
    sitesList.innerHTML = '';
    if (modules.sites && sites.length > 0) {
      for (const item of sites) {
        const a = document.createElement('a');
        a.className = 'space-row';
        a.href = item.url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';

        const left = document.createElement('div');
        left.className = 'space-row-left';

        if (item.icon_url) {
          const img = document.createElement('img');
          img.className = 'space-icon';
          img.src = item.icon_url;
          img.alt = item.name;
          left.appendChild(img);
        }

        const textWrap = document.createElement('div');
        textWrap.className = 'space-text';
        const nm = document.createElement('span');
        nm.className = 'space-name';
        nm.textContent = item.name;
        const desc = document.createElement('span');
        desc.className = 'space-desc';
        desc.textContent = item.description || item.subtitle || item.url;
        textWrap.append(nm, desc);
        left.appendChild(textWrap);

        const arrow = document.createElement('span');
        arrow.className = 'space-arrow';
        arrow.textContent = '进入空间 →';

        a.append(left, arrow);
        sitesList.appendChild(a);
      }
    }
  }

  if (dialogSitesLinks && dialogSitesGroup) {
    dialogSitesLinks.innerHTML = '';
    if (modules.sites && sites.length > 0) {
      for (const item of sites) {
        const a = document.createElement('a');
        a.className = 'dialog-row';
        a.href = item.url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        const s1 = document.createElement('span');
        s1.textContent = item.name;
        const s2 = document.createElement('span');
        s2.className = 'dialog-meta';
        s2.textContent = item.subtitle || '打开';
        a.append(s1, s2);
        dialogSitesLinks.appendChild(a);
      }
    } else {
      dialogSitesGroup.style.display = 'none';
    }
  }

  // Scene 4: Routine & Interests + Optional Friends Drawer
  const s4Heading = document.getElementById('s4-heading');
  const s4Body = document.getElementById('s4-body');
  if (s4Heading) s4Heading.textContent = sceneMap.s4?.headline || headings.lifestyleTitle || '日常与志趣';
  if (s4Body) s4Body.textContent = headings.lifestyleSubtitle || sceneMap.s4?.subcopy || '';

  const routineList = document.getElementById('routine-list');
  const interestList = document.getElementById('interest-list');
  const lifestyleGrid = document.getElementById('lifestyle-grid');
  if (!modules.lifestyle && lifestyleGrid) {
    lifestyleGrid.style.display = 'none';
  } else {
    if (routineList) {
      routineList.innerHTML = '';
      for (const r of (lifestyle.routines || []).slice(0, 3)) {
        const div = document.createElement('div');
        div.className = 'routine-item';
        const t = document.createElement('span');
        t.className = 'routine-time';
        t.textContent = r.label;
        const d = document.createElement('span');
        d.className = 'routine-detail';
        d.textContent = r.detail;
        div.append(t, d);
        routineList.appendChild(div);
      }
    }
    if (interestList) {
      interestList.innerHTML = '';
      for (const it of (lifestyle.interests || []).slice(0, 4)) {
        const row = document.createElement('div');
        row.className = 'interest-row';
        const head = document.createElement('div');
        head.className = 'interest-head';
        const nm = document.createElement('span');
        nm.className = 'interest-name';
        nm.textContent = it.label;
        const pct = document.createElement('span');
        pct.className = 'interest-pct';
        pct.textContent = `${it.pct}%`;
        head.append(nm, pct);
        const track = document.createElement('div');
        track.className = 'interest-track';
        const fill = document.createElement('div');
        fill.className = 'interest-fill';
        fill.style.width = `${clamp(Number(it.pct) || 0, 0, 100)}%`;
        track.appendChild(fill);
        row.append(head, track);
        interestList.appendChild(row);
      }
    }
  }

  const s4Actions = document.getElementById('s4-actions');
  const friendsBody = document.getElementById('friends-dialog-body');
  if (s4Actions && modules.friends && friends && friends.length > 0) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cta-btn';
    btn.textContent = headings.friendsTitle || '同路友人';
    btn.addEventListener('click', () => els.friendsDialog?.showModal());
    s4Actions.appendChild(btn);

    if (friendsBody) {
      friendsBody.innerHTML = '';
      const wrap = document.createElement('div');
      wrap.className = 'chapter-links';
      for (const fr of friends) {
        const a = document.createElement('a');
        a.className = 'dialog-row';
        a.href = fr.url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        const s1 = document.createElement('span');
        s1.textContent = fr.name;
        const s2 = document.createElement('span');
        s2.className = 'dialog-meta';
        s2.textContent = fr.description || '访问';
        a.append(s1, s2);
        wrap.appendChild(a);
      }
      friendsBody.appendChild(wrap);
    }
  }

  // Scene 5: Contact Actions, Optional Sponsor & Uptime
  const s5Heading = document.getElementById('s5-heading');
  const s5Body = document.getElementById('s5-body');
  if (s5Heading) s5Heading.textContent = sceneMap.s5?.headline || headings.contactTitle || '保持联系';
  if (s5Body) s5Body.textContent = headings.contactSubtitle || sceneMap.s5?.subcopy || '';

  const contactStrip = document.getElementById('contact-strip');
  const contactDialogBody = document.getElementById('contact-dialog-body');

  function makeContactControl(c, isPrimary) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = isPrimary ? 'cta-btn cta-btn-primary' : 'cta-btn';
    btn.textContent = c.label;
    btn.addEventListener('click', () => {
      if (c.action_type === 'qr' && c.qr_url) {
        openContactDialogWithQr(c);
      } else if (c.action_type === 'copy') {
        copyText(c.value || c.url, c.label);
      } else if (c.action_type === 'copy_and_link') {
        copyText(c.value || c.url, c.label);
        if (c.url) {
          if (c.url.startsWith('mailto:') || c.url.startsWith('tencent:')) {
            window.location.href = c.url;
          } else {
            window.open(c.url, '_blank', 'noopener,noreferrer');
          }
        }
      } else if (c.url) {
        window.open(c.url, '_blank', 'noopener,noreferrer');
      }
    });
    return btn;
  }

  function renderContactDialog(highlightQr = null) {
    if (!contactDialogBody) return;
    contactDialogBody.innerHTML = '';
    const list = document.createElement('div');
    list.className = 'chapter-links';
    for (const c of contacts) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'dialog-row';
      const s1 = document.createElement('span');
      s1.textContent = c.label;
      const s2 = document.createElement('span');
      s2.className = 'dialog-meta';
      s2.textContent = c.action_type === 'qr' ? '查看二维码' : (c.value || '打开');
      row.append(s1, s2);
      row.addEventListener('click', () => {
        if (c.action_type === 'qr' && c.qr_url) {
          renderContactDialog(c);
        } else if (c.action_type === 'copy' || c.action_type === 'copy_and_link') {
          copyText(c.value || c.url, c.label);
        } else if (c.url) {
          window.open(c.url, '_blank', 'noopener,noreferrer');
        }
      });
      list.appendChild(row);
    }
    contactDialogBody.appendChild(list);

    if (highlightQr && highlightQr.qr_url) {
      const box = document.createElement('div');
      box.style.textAlign = 'center';
      const p = document.createElement('p');
      p.className = 'dialog-label';
      p.textContent = `${highlightQr.label} 二维码`;
      const img = document.createElement('img');
      img.className = 'qr-preview';
      img.src = highlightQr.qr_url;
      img.alt = highlightQr.label;
      box.append(p, img);
      contactDialogBody.appendChild(box);
    }
  }

  function openContactDialogWithQr(contact) {
    renderContactDialog(contact);
    els.contactDialog?.showModal();
  }

  if (contactStrip) {
    contactStrip.innerHTML = '';
    contacts.forEach((c, idx) => {
      contactStrip.appendChild(makeContactControl(c, idx === 0));
    });
    if (modules.sponsor) {
      const spBtn = document.createElement('button');
      spBtn.type = 'button';
      spBtn.className = 'cta-btn';
      spBtn.textContent = headings.sponsorTitle || '赞赏支持';
      spBtn.addEventListener('click', () => els.sponsorDialog?.showModal());
      contactStrip.appendChild(spBtn);
    }
  }
  renderContactDialog(null);

  if (modules.sponsor) {
    const sponsorBody = document.getElementById('sponsor-dialog-body');
    if (sponsorBody) {
      sponsorBody.innerHTML = '';
      if (headings.sponsorDesc) {
        const p = document.createElement('p');
        p.className = 'scene-body';
        p.textContent = headings.sponsorDesc;
        sponsorBody.appendChild(p);
      }
      if (headings.sponsorQrUrl) {
        const img = document.createElement('img');
        img.className = 'qr-preview';
        img.src = headings.sponsorQrUrl;
        img.alt = '赞赏二维码';
        sponsorBody.appendChild(img);
      }
      if (sponsors && sponsors.length > 0) {
        const list = document.createElement('div');
        list.className = 'chapter-links';
        for (const sp of sponsors) {
          const row = document.createElement('div');
          row.className = 'dialog-row';
          row.style.cursor = 'default';
          const s1 = document.createElement('span');
          s1.textContent = sp.name;
          const s2 = document.createElement('span');
          s2.className = 'dialog-meta';
          s2.textContent = [sp.amount, sp.message].filter(Boolean).join(' / ');
          row.append(s1, s2);
          list.appendChild(row);
        }
        sponsorBody.appendChild(list);
      }
    }
  }

  // Site uptime
  const uptimeEl = document.getElementById('uptime-line');
  if (uptimeEl && site.launchDate) {
    const ts = Date.parse(site.launchDate);
    if (Number.isFinite(ts)) {
      const days = Math.max(1, Math.floor((Date.now() - ts) / 86400000) + 1);
      uptimeEl.textContent = `始于 ${site.launchDate}，已稳定运行 ${days} 天`;
    }
  }
}

// ---------------- Dialog & Navigation Wiring ----------------
function bindDialogs() {
  document.getElementById('open-nav-btn')?.addEventListener('click', () => els.navDialog?.showModal());
  document.getElementById('open-contact-btn')?.addEventListener('click', () => els.contactDialog?.showModal());

  for (const btn of document.querySelectorAll('[data-close-dialog]')) {
    btn.addEventListener('click', () => btn.closest('dialog')?.close());
  }
  for (const dlg of [els.navDialog, els.contactDialog, els.friendsDialog, els.sponsorDialog]) {
    dlg?.addEventListener('click', (e) => {
      if (e.target === dlg) dlg.close();
    });
  }

  function jumpToProgress(targetP) {
    const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
    window.scrollTo({
      top: Math.round(targetP * maxScroll),
      behavior: REDUCED_MOTION ? 'auto' : 'smooth'
    });
  }

  els.brandBtn?.addEventListener('click', (e) => {
    e.preventDefault();
    jumpToProgress(0);
  });

  for (const btn of document.querySelectorAll('[data-jump]')) {
    btn.addEventListener('click', () => {
      const targetP = Number(btn.getAttribute('data-jump') || 0);
      els.navDialog?.close();
      jumpToProgress(targetP);
    });
  }
}

// ---------------- Pointer Parallax State ----------------
const pointer = { tx: 0, ty: 0, x: 0, y: 0 };
const intensityScale =
  DATA.site?.parallaxIntensity === 'subtle' ? 0.55 :
  DATA.site?.parallaxIntensity === 'vivid' ? 1.35 : 1.0;

if (!COARSE_POINTER && !REDUCED_MOTION && !IS_SCREENSHOT) {
  window.addEventListener('pointermove', (e) => {
    const nx = (e.clientX / Math.max(1, window.innerWidth)) * 2 - 1;
    const ny = (e.clientY / Math.max(1, window.innerHeight)) * 2 - 1;
    pointer.tx = clamp(nx, -1, 1);
    pointer.ty = clamp(ny, -1, 1);
  }, { passive: true });
}

// ---------------- Pure Reversible Render Function f(p, mx, my) ----------------
function setSceneState(sceneEl, active, clipPath = 'none') {
  if (!sceneEl) return;
  if (active) {
    if (!sceneEl.classList.contains('active')) sceneEl.classList.add('active');
    sceneEl.style.clipPath = clipPath;
  } else {
    sceneEl.classList.remove('active');
    sceneEl.style.clipPath = 'none';
  }
}

function setCopyState(copyEl, opacity, translateY = 0, interactive = false) {
  if (!copyEl) return;
  const visible = opacity > 0.01;
  copyEl.classList.toggle('active', visible);
  copyEl.classList.toggle('interactive', visible && interactive);
  copyEl.style.opacity = visible ? opacity.toFixed(3) : '0';
  copyEl.style.transform = REDUCED_MOTION || !visible
    ? 'none'
    : `translate3d(0, ${translateY.toFixed(1)}px, 0)`;
}

function setTransform(el, txPct, tyPct, scale = 1, blurPx = 0) {
  if (!el) return;
  el.style.transform = `translate3d(${txPct.toFixed(3)}%, ${tyPct.toFixed(3)}%, 0) scale(${scale.toFixed(4)})`;
  if (blurPx > 0.15) {
    el.style.filter = `blur(${blurPx.toFixed(2)}px)`;
  } else if (el.style.filter && el.style.filter !== 'none') {
    el.style.filter = 'none';
  }
}

function render(p, mx, my) {
  const pmx = REDUCED_MOTION ? 0 : mx * intensityScale;
  const pmy = REDUCED_MOTION ? 0 : my * intensityScale;

  // Header: strictly hidden & inert at p = 0; revealed cleanly once scrolling begins
  const headerVisible = p >= 0.04;
  if (els.header) {
    els.header.classList.toggle('visible', headerVisible);
    if (headerVisible) {
      els.header.removeAttribute('inert');
    } else {
      els.header.setAttribute('inert', '');
    }
  }

  // ==================== SCENE 1: OPENING COVER (0.00 .. 0.21) ====================
  const s1Active = p < T12.end;
  setSceneState(els.s1, s1Active);
  if (s1Active) {
    const local = seg(p, 0, T12.end);
    const tWipe = seg(p, T12.start, T12.end);
    const drift = REDUCED_MOTION ? 0 : local;

    // z-scene slow optical push-in
    setTransform(els.s1Scene, -pmx * 0.65, -pmy * 0.45 - drift * 1.4, 1.03 + drift * 0.06);

    // Monumental Z-Sandwiched Title drifts between z-scene and z-mid
    const titleOp = 1 - easeOutCubic(seg(p, 0.08, 0.165));
    els.s1TitlePlane.style.opacity = titleOp.toFixed(3);
    setTransform(els.s1TitlePlane, pmx * 0.35, -drift * 5.2 + pmy * 0.25, 1 + drift * 0.05);

    // z-mid crystal prism rises cleanly over the bottom-right stroke of 梦
    const midTx = -pmx * 1.55 - tWipe * 6.5;
    const midTy = Math.max(0.2, 1.8 - drift * 1.2 - pmy * 0.65) + tWipe * 4.5;
    setTransform(els.s1Mid, midTx, midTy, 1.06 + drift * 0.09);

    // z-near border column & pine frame moves 2.6x faster with gentle exit optical blur
    const nearBlur = REDUCED_MOTION ? 0 : tWipe * 6.5;
    setTransform(els.s1Near, -pmx * 2.4 - drift * 4.5 - tWipe * 14, -pmy * 1.2 - drift * 1.6, 1.04 + drift * 0.14 + tWipe * 0.12, nearBlur);

    // Cover motto fades out cleanly before transition
    const mottoOp = 1 - easeOutCubic(seg(p, 0.065, 0.145));
    setCopyState(els.s1Copy, mottoOp, -local * 22, p < T12.start);
  } else {
    setCopyState(els.s1Copy, 0, 0, false);
  }

  // ==================== WIPE 1 -> 2 (Lateral Basalt Column Pass-Through) ====================
  const w12Active = p >= T12.start && p <= T12.end;
  if (els.w12) {
    els.w12.classList.toggle('active', w12Active);
    if (w12Active) {
      const t = easeInOutCubic(seg(p, T12.start, T12.end));
      const colTx = lerp(72, -72, t);
      setTransform(els.w12Img, colTx, 0, 1.04);
      const revealLeftPct = clamp(50 + colTx, 0, 100);
      setSceneState(els.s2, true, `inset(0 0 0 ${revealLeftPct.toFixed(2)}%)`);
    }
  }

  // ==================== SCENE 2: NOCTURNAL STUDY (0.15 .. 0.44) ====================
  const s2Active = p >= T12.start && p < T23.end;
  if (!w12Active) {
    setSceneState(els.s2, s2Active, 'none');
  }
  if (s2Active) {
    const local = seg(p, T12.end, T23.start);
    const drift = REDUCED_MOTION ? 0 : local;

    setTransform(els.s2Scene, lerp(2.2, -2.0, drift) - pmx * 0.65, -pmy * 0.45, 1.05 + drift * 0.04);
    const midTx = Math.max(0.4, lerp(5.2, 0.6, drift) - pmx * 1.35);
    const midTy = Math.max(0.4, lerp(3.4, 0.6, drift) - pmy * 0.75);
    setTransform(els.s2Mid, midTx, midTy, 1.04 + drift * 0.04);
    const nearTx = Math.max(0.5, lerp(8.5, 0.8, drift) - pmx * 2.1);
    setTransform(els.s2Near, nearTx, -pmy * 0.9, 1.04 + drift * 0.06);

    const copyIn = easeOutCubic(seg(p, 0.21, 0.25));
    const copyOut = 1 - easeOutCubic(seg(p, 0.355, 0.38));
    setCopyState(els.s2Copy, copyIn * copyOut, (1 - copyIn) * 20 - (1 - copyOut) * 14, p >= T12.end && p < T23.start);
  } else {
    setCopyState(els.s2Copy, 0, 0, false);
  }

  // ==================== WIPE 2 -> 3 (Lateral Gallery Pier Pass-Through) ====================
  const w23Active = p >= T23.start && p <= T23.end;
  if (els.w23) {
    els.w23.classList.toggle('active', w23Active);
    if (w23Active) {
      const t = easeInOutCubic(seg(p, T23.start, T23.end));
      const colTx = lerp(72, -72, t);
      setTransform(els.w23Img, colTx, 0, 1.04);
      const revealLeftPct = clamp(50 + colTx, 0, 100);
      setSceneState(els.s3, true, `inset(0 0 0 ${revealLeftPct.toFixed(2)}%)`);
    }
  }

  // ==================== SCENE 3: OBSIDIAN GALLERY (0.38 .. 0.64) ====================
  const s3Active = p >= T23.start && p < T34.swap;
  if (!w23Active) {
    setSceneState(els.s3, s3Active, 'none');
  }
  if (s3Active) {
    const local = seg(p, T23.end, T34.start);
    const drift = REDUCED_MOTION ? 0 : local;

    setTransform(els.s3Scene, lerp(1.8, -1.8, drift) - pmx * 0.6, -pmy * 0.4, 1.05 + drift * 0.05);
    setTransform(els.s3Mid, lerp(4.2, -1.2, drift) - pmx * 1.45, lerp(7.2, 5.2, drift) - pmy * 0.65, 1.07 + drift * 0.04);
    const nearTx = Math.min(-0.4, lerp(-1.2, -8.5, drift) - pmx * 2.1);
    setTransform(els.s3Near, nearTx, -pmy * 0.85, 1.04 + drift * 0.06);

    const copyIn = easeOutCubic(seg(p, 0.44, 0.48));
    const copyOut = 1 - easeOutCubic(seg(p, 0.585, 0.61));
    setCopyState(els.s3Copy, copyIn * copyOut, (1 - copyIn) * 20 - (1 - copyOut) * 14, p >= T23.end && p < T34.start);
  } else {
    setCopyState(els.s3Copy, 0, 0, false);
  }

  // ==================== WIPE 3 -> 4 (Symmetrical Parting Obsidian Doors) ====================
  const w34Active = p >= T34.start && p <= T34.end;
  if (els.w34) {
    els.w34.classList.toggle('active', w34Active);
    if (w34Active) {
      let closedAmt;
      if (p < 0.638) {
        closedAmt = easeInOutCubic(seg(p, T34.start, 0.638));
      } else if (p <= 0.642) {
        closedAmt = 1;
      } else {
        closedAmt = 1 - easeInOutCubic(seg(p, 0.642, T34.end));
      }
      const leftTx = lerp(-58, 1.5, closedAmt);
      const rightTx = lerp(58, -1.5, closedAmt);
      setTransform(els.w34Left, leftTx, 0, 1.04);
      setTransform(els.w34Right, rightTx, 0, 1.04);
    }
  }

  // ==================== SCENE 4: NOCTURNAL COURTYARD (0.64 .. 0.87) ====================
  const s4Active = p >= T34.swap && p < T45.end;
  setSceneState(els.s4, s4Active, 'none');
  if (s4Active) {
    const local = seg(p, T34.end, T45.start);
    const drift = REDUCED_MOTION ? 0 : local;

    setTransform(els.s4Scene, lerp(-1.5, 1.5, drift) - pmx * 0.6, -pmy * 0.45, 1.05 + drift * 0.04);
    const midTx = Math.min(-0.4, lerp(-4.5, -0.6, drift) - pmx * 1.4);
    const midTy = Math.max(0.4, lerp(4.2, 0.6, drift) - pmy * 0.7);
    setTransform(els.s4Mid, midTx, midTy, 1.04 + drift * 0.04);
    const nearTx = Math.min(-0.4, lerp(-6.5, -0.8, drift) - pmx * 2.15);
    const nearTy = Math.min(-0.4, lerp(-4.8, -0.8, drift) - pmy * 1.15);
    setTransform(els.s4Near, nearTx, nearTy, 1.04 + drift * 0.06);

    const copyIn = easeOutCubic(seg(p, 0.67, 0.71));
    const copyOut = 1 - easeOutCubic(seg(p, 0.785, 0.81));
    setCopyState(els.s4Copy, copyIn * copyOut, (1 - copyIn) * 20 - (1 - copyOut) * 14, p >= T34.end && p < T45.start);
  } else {
    setCopyState(els.s4Copy, 0, 0, false);
  }

  // ==================== WIPE 4 -> 5 (One-Way Horizontal Parapet Vertical Tilt) ====================
  const w45Active = p >= T45.start && p <= T45.end;
  if (els.w45) {
    els.w45.classList.toggle('active', w45Active);
    if (w45Active) {
      const t = easeInOutCubic(seg(p, T45.start, T45.end));
      const barTy = lerp(72, -72, t);
      setTransform(els.w45Img, 0, barTy, 1.04);
      const revealTopPct = clamp(50 + barTy, 0, 100);
      setSceneState(els.s5, true, `inset(${revealTopPct.toFixed(2)}% 0 0 0)`);
    }
  }

  // ==================== SCENE 5: MIDNIGHT FINALE (0.81 .. 1.00) ====================
  const s5Active = p >= T45.start;
  if (!w45Active) {
    setSceneState(els.s5, s5Active, 'none');
  }
  if (s5Active) {
    const local = seg(p, T45.end, 1.0);
    const drift = REDUCED_MOTION ? 0 : local;

    setTransform(els.s5Scene, -pmx * 0.55, lerp(1.5, -1.2, drift) - pmy * 0.35, 1.04 + drift * 0.04);
    const midTy = Math.max(0.4, lerp(4.8, 0.6, drift) - pmy * 0.65);
    setTransform(els.s5Mid, -pmx * 1.25, midTy, 1.04 + drift * 0.03);
    setTransform(els.s5Near, -pmx * 1.9, lerp(2.5, -0.5, drift) - pmy * 0.9, 1.05 + drift * 0.05);

    const copyIn = easeOutCubic(seg(p, 0.87, 0.915));
    setCopyState(els.s5Copy, copyIn, (1 - copyIn) * 18, p >= T45.end);
  } else {
    setCopyState(els.s5Copy, 0, 0, false);
  }
}

// ---------------- Scroll Smoothing & Boot Lifecycle ----------------
let targetP = FORCED_P !== null ? FORCED_P : 0;
let currentP = targetP;

function readScrollProgress() {
  if (FORCED_P !== null) return FORCED_P;
  const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
  return clamp(window.scrollY / maxScroll, 0, 1);
}

function tick() {
  targetP = readScrollProgress();
  if (IS_SCREENSHOT || REDUCED_MOTION) {
    currentP = targetP;
    pointer.x = 0;
    pointer.y = 0;
  } else {
    currentP += (targetP - currentP) * 0.14;
    if (Math.abs(targetP - currentP) < 0.0001) currentP = targetP;
    pointer.x += (pointer.tx - pointer.x) * 0.09;
    pointer.y += (pointer.ty - pointer.y) * 0.09;
  }
  render(currentP, pointer.x, pointer.y);
  if (!IS_SCREENSHOT) {
    requestAnimationFrame(tick);
  }
}

function waitForImage(img) {
  if (!img || (img.complete && img.naturalWidth > 0)) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => resolve();
    img.addEventListener('load', done, { once: true });
    img.addEventListener('error', done, { once: true });
  });
}

function warmDecodeOffscreenLayers() {
  const offscreen = Array.from(document.querySelectorAll('.stage-canvas img')).filter(
    (img) => !['s1-scene', 's1-mid', 's1-near'].includes(img.id)
  );
  for (const img of offscreen) {
    if (typeof img.decode === 'function') {
      img.decode().catch(() => {});
    }
  }
}

async function boot() {
  hydrateFromData();
  bindDialogs();

  // In screenshot mode, render target p immediately and wait for visible images at that p
  if (IS_SCREENSHOT || FORCED_P !== null) {
    render(currentP, 0, 0);
  }

  const beat0Imgs = [els.s1Scene, els.s1Mid, els.s1Near];
  const visibleImgs = IS_SCREENSHOT
    ? Array.from(document.querySelectorAll('.scene-layer-group.active img, .wipe-layer.active img'))
    : beat0Imgs;

  const imagesReady = Promise.all(visibleImgs.map(waitForImage));
  const timeoutGuard = new Promise((r) => setTimeout(r, IS_SCREENSHOT ? 8000 : 2800));
  const fontsReady = document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve();

  await Promise.race([Promise.all([imagesReady, fontsReady]), timeoutGuard]);

  render(currentP, 0, 0);

  if (IS_SCREENSHOT || DATA.site?.loaderEnabled === false) {
    if (els.loader) els.loader.style.display = 'none';
  } else if (els.loader) {
    els.loader.classList.add('hidden');
    setTimeout(() => {
      if (els.loader) els.loader.style.display = 'none';
    }, 460);
  }

  if (IS_SCREENSHOT) {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        render(currentP, 0, 0);
        document.body.id = 'screenshot-ready';
      });
    });
  } else {
    warmDecodeOffscreenLayers();
    requestAnimationFrame(tick);
  }
}

boot();
