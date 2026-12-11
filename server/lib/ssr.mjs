import fs from 'node:fs';
import { escapeHtml, safeJsonForScript } from './validators.mjs';

const STATIC_HOME_CSS = `
:root{--sh-bg:#f5f0e6;--sh-card:#fbf8f2;--sh-ink:#181c24;--sh-soft:#424856;--sh-muted:#545a68;--sh-accent:#9e3222;--sh-line:rgba(24,28,36,.12);--sh-serif:"YM Title Serif","Noto Serif SC","Source Han Serif SC","Songti SC","STSong","SimSun",Georgia,serif;--sh-sans:"PingFang SC","Hiragino Sans GB","Microsoft YaHei",system-ui,-apple-system,sans-serif;--sh-mono:ui-monospace,"SFMono-Regular",Menlo,Consolas,monospace}
*{box-sizing:border-box}
[hidden]{display:none!important}
html,body{margin:0;padding:0;background:var(--sh-bg);color:var(--sh-ink);font-family:var(--sh-sans);-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility}
body.cinema-active{overflow:hidden;height:100%}
#cinema-canvas,#hud-root{opacity:0;visibility:hidden;pointer-events:none;transition:opacity 600ms cubic-bezier(.22,1,.36,1),visibility 0s linear 600ms}
body.cinema-ready #cinema-canvas,body.cinema-ready #hud-root{opacity:1;visibility:visible;transition:opacity 600ms cubic-bezier(.22,1,.36,1),visibility 0s linear 0s}
body.cinema-ready #cinema-canvas{pointer-events:auto}
#static-home{position:relative;z-index:1;min-height:100svh;background:radial-gradient(120% 60% at 18% 0%,#fbf8f1 0%,var(--sh-bg) 62%,#eee7da 100%);color:var(--sh-ink)}
body.cinema-ready #static-home{position:fixed;inset:0;visibility:hidden;pointer-events:none;overflow:hidden}
.sh-wrap{max-width:680px;margin:0 auto;padding:max(44px,env(safe-area-inset-top) + 28px) 22px max(56px,env(safe-area-inset-bottom) + 32px)}
.sh-cover{padding:12px 0 36px;border-bottom:1px solid var(--sh-line)}
.sh-brand-row{display:flex;align-items:center;gap:14px;margin-bottom:22px}
.sh-avatar{width:46px;height:46px;border-radius:4px;object-fit:cover;border:1px solid var(--sh-line);background:#fff;flex-shrink:0}
.sh-eyebrow{font-family:var(--sh-mono);font-size:12px;letter-spacing:.18em;color:var(--sh-muted);text-transform:uppercase}
.sh-role-mini{font-size:13px;color:var(--sh-soft);margin-top:2px}
.sh-title{margin:0 0 14px;font-family:var(--sh-serif);font-size:clamp(2.35rem,7vw,3.4rem);font-weight:400;line-height:1.15;letter-spacing:.14em;color:var(--sh-ink)}
.sh-sub{margin:0 0 18px;font-size:1.05rem;line-height:1.78;color:var(--sh-soft)}
.sh-mottos{list-style:none;margin:0 0 22px;padding:0;display:flex;flex-direction:column;gap:6px}
.sh-mottos li{font-size:14px;line-height:1.65;color:var(--sh-muted)}
.sh-quote{margin:24px 0 0;padding:14px 18px;border-left:2px solid var(--sh-accent);background:var(--sh-card);border-top:1px solid var(--sh-line);border-right:1px solid var(--sh-line);border-bottom:1px solid var(--sh-line);border-radius:0 4px 4px 0}
.sh-quote blockquote{margin:0;font-family:var(--sh-serif);font-size:1rem;line-height:1.75;color:var(--sh-ink)}
.sh-quote-foot{margin-top:10px;display:flex;align-items:center;justify-content:space-between;gap:12px;font-size:13px;color:var(--sh-muted)}
.sh-text-btn{appearance:none;border:0;border-bottom:1px solid rgba(158,50,34,.45);background:transparent;color:var(--sh-accent);font:inherit;font-size:13px;padding:2px 2px;cursor:pointer}
.sh-text-btn:hover{border-bottom-color:var(--sh-accent);color:#7b2215}
.sh-sec{padding:34px 0;border-bottom:1px solid var(--sh-line)}
.sh-sec-head{margin-bottom:18px}
.sh-sec-title{margin:0 0 6px;font-family:var(--sh-serif);font-size:1.35rem;font-weight:500;letter-spacing:.08em;color:var(--sh-ink)}
.sh-sec-sub{margin:0;font-size:14px;line-height:1.7;color:var(--sh-muted)}
.sh-sites{display:flex;flex-direction:column;gap:10px}
.sh-site-card{display:flex;align-items:flex-start;justify-content:space-between;gap:14px;padding:15px 16px;background:var(--sh-card);border:1px solid var(--sh-line);border-radius:4px;text-decoration:none;color:var(--sh-ink);transition:border-color .2s ease}
.sh-site-card:hover{border-color:var(--sh-accent)}
.sh-site-main{min-width:0;flex:1}
.sh-site-name{font-family:var(--sh-serif);font-size:1.06rem;font-weight:600;color:var(--sh-ink);margin:0 0 4px;display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.sh-site-host{font-family:var(--sh-mono);font-size:12px;color:var(--sh-accent);font-weight:400}
.sh-site-desc{margin:0;font-size:14px;line-height:1.65;color:var(--sh-soft)}
.sh-site-arrow{color:var(--sh-muted);font-size:15px;flex-shrink:0;padding-top:2px}
.sh-about-meta{font-size:13px;color:var(--sh-muted);margin:0 0 12px;letter-spacing:.04em}
.sh-about-body{margin:0;font-size:15px;line-height:1.9;color:var(--sh-soft)}
.sh-life-grid{display:grid;grid-template-columns:1fr;gap:20px}
@media(min-width:600px){.sh-life-grid{grid-template-columns:1fr 1fr;gap:26px}}
.sh-subhead{margin:0 0 10px;font-size:12px;letter-spacing:.12em;color:var(--sh-muted);text-transform:uppercase}
.sh-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:12px}
.sh-life-item{padding:11px 13px;background:var(--sh-card);border:1px solid var(--sh-line);border-radius:4px}
.sh-life-top{display:flex;align-items:baseline;justify-content:space-between;gap:8px;margin-bottom:4px}
.sh-life-label{font-size:14px;font-weight:600;color:var(--sh-ink)}
.sh-life-pct{font-family:var(--sh-mono);font-size:12px;color:var(--sh-muted)}
.sh-life-detail{font-size:13px;line-height:1.6;color:var(--sh-soft);margin:0}
.sh-bar{margin-top:8px;height:3px;background:rgba(24,28,36,.09);border-radius:2px;overflow:hidden}
.sh-bar i{display:block;height:100%;background:var(--sh-accent)}
.sh-contacts{display:flex;flex-direction:column;gap:10px}
.sh-contact-card{padding:14px 16px;background:var(--sh-card);border:1px solid var(--sh-line);border-radius:4px}
.sh-contact-row{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.sh-contact-info{min-width:0}
.sh-contact-label{font-size:14px;font-weight:600;color:var(--sh-ink)}
.sh-contact-val{font-size:13px;color:var(--sh-soft);word-break:break-all;margin-top:2px}
.sh-contact-actions{display:flex;align-items:center;gap:8px;flex-shrink:0}
.sh-btn{appearance:none;display:inline-flex;align-items:center;gap:4px;padding:6px 12px;border:1px solid var(--sh-line);border-radius:4px;background:#fff;color:var(--sh-ink);text-decoration:none;font:inherit;font-size:13px;cursor:pointer;line-height:1.3}
.sh-btn:hover{border-color:var(--sh-accent);color:var(--sh-accent)}
.sh-qr-figure{margin:12px 0 0;padding-top:12px;border-top:1px dashed var(--sh-line);display:flex;align-items:center;gap:14px}
.sh-qr-img{width:120px;height:120px;object-fit:contain;background:#fff;padding:6px;border:1px solid var(--sh-line);border-radius:4px;display:block}
.sh-qr-cap{font-size:13px;color:var(--sh-muted);margin:0}
.sh-friends{display:grid;grid-template-columns:1fr;gap:10px}
@media(min-width:560px){.sh-friends{grid-template-columns:1fr 1fr}}
.sh-friend-card{display:flex;align-items:center;gap:12px;padding:12px 14px;background:var(--sh-card);border:1px solid var(--sh-line);border-radius:4px;text-decoration:none;color:var(--sh-ink)}
.sh-friend-card:hover{border-color:var(--sh-accent)}
.sh-friend-avatar{width:38px;height:38px;border-radius:4px;object-fit:cover;border:1px solid var(--sh-line);background:#fff;flex-shrink:0}
.sh-friend-name{font-size:14px;font-weight:600;color:var(--sh-ink)}
.sh-friend-desc{font-size:12.5px;color:var(--sh-muted);margin-top:2px;line-height:1.45}
.sh-sponsor-list{margin:14px 0 0;padding:0;list-style:none;display:flex;flex-direction:column;gap:8px}
.sh-sponsor-list li{font-size:13.5px;color:var(--sh-soft);padding:8px 12px;background:var(--sh-card);border:1px solid var(--sh-line);border-radius:4px;display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap}
.sh-finale{padding:36px 0 28px;text-align:center;border-bottom:1px solid var(--sh-line)}
.sh-finale h2{margin:0 0 8px;font-family:var(--sh-serif);font-size:1.3rem;font-weight:400;letter-spacing:.1em;color:var(--sh-ink)}
.sh-finale p{margin:0;font-size:14px;line-height:1.75;color:var(--sh-muted)}
.sh-footer{padding-top:24px;text-align:center;font-size:12.5px;color:var(--sh-muted);display:flex;flex-direction:column;align-items:center;gap:12px}
.sh-footer-links{display:flex;align-items:center;justify-content:center;gap:10px;flex-wrap:wrap}
.sh-footer a{color:var(--sh-soft);text-decoration:none}
.sh-footer a:hover{color:var(--sh-accent);text-decoration:underline}
.sh-sep{opacity:.45}
.sh-mode-bar{display:flex;align-items:center;justify-content:center;gap:10px;flex-wrap:wrap}
.sh-mode-hint{font-size:12px;color:var(--sh-muted)}
`.trim();

function findAct(acts, key) {
  return Array.isArray(acts) ? acts.find((a) => a.key === key) : undefined;
}

function formatParagraphHtml(text) {
  return escapeHtml(text || '').replace(/\r?\n/g, '<br />');
}

function buildComplianceFooterHtml(payload) {
  const { site, profile } = payload;
  const year = new Date().getFullYear();
  const holder = escapeHtml(site.copyrightHolder || profile.name || '忆梦');
  const footerParts = [`<span>&copy; ${year} ${holder}</span>`];
  if (site.icpNumber) {
    const icpUrl = escapeHtml(site.icpUrl || 'https://beian.miit.gov.cn/');
    footerParts.push(
      `<a href="${icpUrl}" target="_blank" rel="noopener noreferrer">${escapeHtml(site.icpNumber)}</a>`
    );
  }
  if (site.policeNumber) {
    const codeParam = site.policeCode ? `?recordcode=${encodeURIComponent(site.policeCode)}` : '';
    const policeHref = `https://beian.mps.gov.cn/#/query/webSearch${codeParam}`;
    footerParts.push(
      `<a href="${escapeHtml(policeHref)}" target="_blank" rel="noopener noreferrer">${escapeHtml(site.policeNumber)}</a>`
    );
  }
  return footerParts.join('<span class="footer-sep sh-sep" aria-hidden="true">/</span>');
}

export function renderStaticHomeHtml(payload, ssrFooterHtml) {
  const { profile, modules, headings, acts, sites, contacts, quote, quoteCount, lifestyle, friends, sponsors } =
    payload;

  const act1 = findAct(acts, 'a1');
  const act2 = findAct(acts, 'a2');
  const act4 = findAct(acts, 'a4');
  const act5 = findAct(acts, 'a5');

  const coverHeadline = escapeHtml(act1?.headline || profile.coverTitle || profile.name || '忆梦');
  const coverSubcopy = escapeHtml(act1?.subcopy || profile.mottos[0] || '');
  const extraMottos = (profile.mottos || []).filter((m) => m && m !== (act1?.subcopy || ''));

  const avatarHtml = profile.avatarUrl
    ? `<img class="sh-avatar" src="${escapeHtml(profile.avatarUrl)}" alt="${escapeHtml(profile.name || '头像')}" width="46" height="46" />`
    : '';

  const mottosHtml =
    extraMottos.length > 0
      ? `<ul class="sh-mottos">${extraMottos.map((m) => `<li>${escapeHtml(m)}</li>`).join('')}</ul>`
      : '';

  const quoteHtml =
    modules.quote && quote?.content
      ? `<div class="sh-quote" id="sh-quote-box">
          <blockquote id="sh-quote-text">${escapeHtml(quote.content)}</blockquote>
          <div class="sh-quote-foot">
            <span id="sh-quote-author">${quote.author ? `—— ${escapeHtml(quote.author)}` : ''}</span>
            ${
              quoteCount > 1
                ? `<button type="button" class="sh-text-btn" id="sh-next-quote" data-quote-id="${Number(quote.id) || 0}">换一句</button>`
                : ''
            }
          </div>
        </div>`
      : '';

  const sitesHtml =
    modules.sites && sites.length > 0
      ? `<section class="sh-sec" id="sh-sites" aria-labelledby="sh-sites-h">
          <div class="sh-sec-head">
            <h2 class="sh-sec-title" id="sh-sites-h">${escapeHtml(headings.sitesTitle || act2?.headline || '公开空间')}</h2>
            ${
              headings.sitesSubtitle || act2?.subcopy
                ? `<p class="sh-sec-sub">${escapeHtml(headings.sitesSubtitle || act2?.subcopy || '')}</p>`
                : ''
            }
          </div>
          <div class="sh-sites">
            ${sites
              .map(
                (s) => `<a class="sh-site-card" href="${escapeHtml(s.url)}" target="_blank" rel="noopener noreferrer">
                  <div class="sh-site-main">
                    <div class="sh-site-name">
                      <span>${escapeHtml(s.name)}</span>
                      <span class="sh-site-host">${escapeHtml(s.host)}</span>
                    </div>
                    ${s.description ? `<p class="sh-site-desc">${escapeHtml(s.description)}</p>` : ''}
                  </div>
                  <span class="sh-site-arrow" aria-hidden="true">↗</span>
                </a>`
              )
              .join('')}
          </div>
        </section>`
      : '';

  const aboutMetaParts = [profile.roleLine, profile.location].filter(Boolean).map(escapeHtml);
  const aboutHtml =
    modules.about && (profile.aboutContent || aboutMetaParts.length > 0)
      ? `<section class="sh-sec" id="sh-about" aria-labelledby="sh-about-h">
          <div class="sh-sec-head">
            <h2 class="sh-sec-title" id="sh-about-h">${escapeHtml(profile.aboutTitle || '关于我')}</h2>
          </div>
          ${aboutMetaParts.length > 0 ? `<p class="sh-about-meta">${aboutMetaParts.join(' · ')}</p>` : ''}
          ${profile.aboutContent ? `<p class="sh-about-body">${formatParagraphHtml(profile.aboutContent)}</p>` : ''}
        </section>`
      : '';

  const hasLife = lifestyle.routines.length > 0 || lifestyle.interests.length > 0;
  const lifestyleHtml =
    modules.lifestyle && hasLife
      ? `<section class="sh-sec" id="sh-lifestyle" aria-labelledby="sh-life-h">
          <div class="sh-sec-head">
            <h2 class="sh-sec-title" id="sh-life-h">${escapeHtml(headings.lifestyleTitle || '日常与志趣')}</h2>
            ${headings.lifestyleSubtitle ? `<p class="sh-sec-sub">${escapeHtml(headings.lifestyleSubtitle)}</p>` : ''}
          </div>
          <div class="sh-life-grid">
            ${
              lifestyle.routines.length > 0
                ? `<div>
                    <h3 class="sh-subhead">日常节律</h3>
                    <ul class="sh-list">
                      ${lifestyle.routines
                        .map(
                          (r) => `<li class="sh-life-item">
                            <div class="sh-life-top"><span class="sh-life-label">${escapeHtml(r.label)}</span></div>
                            ${r.detail ? `<p class="sh-life-detail">${escapeHtml(r.detail)}</p>` : ''}
                          </li>`
                        )
                        .join('')}
                    </ul>
                  </div>`
                : ''
            }
            ${
              lifestyle.interests.length > 0
                ? `<div>
                    <h3 class="sh-subhead">志趣方向</h3>
                    <ul class="sh-list">
                      ${lifestyle.interests
                        .map((it) => {
                          const pct = Math.max(0, Math.min(100, Math.round(Number(it.pct) || 0)));
                          return `<li class="sh-life-item">
                            <div class="sh-life-top">
                              <span class="sh-life-label">${escapeHtml(it.label)}</span>
                              <span class="sh-life-pct">${pct}%</span>
                            </div>
                            ${it.detail ? `<p class="sh-life-detail">${escapeHtml(it.detail)}</p>` : ''}
                            <div class="sh-bar" aria-hidden="true"><i style="width:${pct}%"></i></div>
                          </li>`;
                        })
                        .join('')}
                    </ul>
                  </div>`
                : ''
            }
          </div>
        </section>`
      : '';

  const contactsHtml =
    contacts.length > 0
      ? `<section class="sh-sec" id="sh-contacts" aria-labelledby="sh-contacts-h">
          <div class="sh-sec-head">
            <h2 class="sh-sec-title" id="sh-contacts-h">${escapeHtml(headings.contactTitle || act4?.headline || '保持联系')}</h2>
            ${
              headings.contactSubtitle || act4?.subcopy
                ? `<p class="sh-sec-sub">${escapeHtml(headings.contactSubtitle || act4?.subcopy || '')}</p>`
                : ''
            }
          </div>
          <div class="sh-contacts">
            ${contacts
              .map((c) => {
                const actionBtns = [];
                if ((c.actionType === 'copy' || c.actionType === 'copy_and_link') && c.value) {
                  actionBtns.push(
                    `<button type="button" class="sh-btn" data-sh-copy="${escapeHtml(c.value)}" data-sh-label="${escapeHtml(c.label)}">复制</button>`
                  );
                }
                if ((c.actionType === 'link' || c.actionType === 'copy_and_link') && c.url) {
                  const isExternal = /^https?:/i.test(c.url);
                  actionBtns.push(
                    `<a class="sh-btn" href="${escapeHtml(c.url)}"${isExternal ? ' target="_blank" rel="noopener noreferrer"' : ''}>前往 ↗</a>`
                  );
                }
                const qrBlock =
                  c.actionType === 'qr' && c.qrUrl
                    ? `<figure class="sh-qr-figure">
                        <img class="sh-qr-img" src="${escapeHtml(c.qrUrl)}" alt="${escapeHtml(c.label)}二维码" loading="lazy" />
                        <figcaption class="sh-qr-cap">${escapeHtml(c.label)}${c.value ? ` · ${escapeHtml(c.value)}` : ''}</figcaption>
                      </figure>`
                    : '';
                return `<div class="sh-contact-card">
                  <div class="sh-contact-row">
                    <div class="sh-contact-info">
                      <div class="sh-contact-label">${escapeHtml(c.label)}</div>
                      ${c.value ? `<div class="sh-contact-val">${escapeHtml(c.value)}</div>` : ''}
                    </div>
                    ${actionBtns.length > 0 ? `<div class="sh-contact-actions">${actionBtns.join('')}</div>` : ''}
                  </div>
                  ${qrBlock}
                </div>`;
              })
              .join('')}
          </div>
        </section>`
      : '';

  const friendsHtml =
    modules.friends && friends.length > 0
      ? `<section class="sh-sec" id="sh-friends" aria-labelledby="sh-friends-h">
          <div class="sh-sec-head">
            <h2 class="sh-sec-title" id="sh-friends-h">${escapeHtml(headings.friendsTitle || '同路友人')}</h2>
          </div>
          <div class="sh-friends">
            ${friends
              .map(
                (f) => `<a class="sh-friend-card" href="${escapeHtml(f.url)}" target="_blank" rel="noopener noreferrer">
                  ${
                    f.avatarUrl
                      ? `<img class="sh-friend-avatar" src="${escapeHtml(f.avatarUrl)}" alt="${escapeHtml(f.name)}" loading="lazy" />`
                      : ''
                  }
                  <div>
                    <div class="sh-friend-name">${escapeHtml(f.name)}</div>
                    ${f.description ? `<div class="sh-friend-desc">${escapeHtml(f.description)}</div>` : ''}
                  </div>
                </a>`
              )
              .join('')}
          </div>
        </section>`
      : '';

  const sponsorHtml =
    modules.sponsor
      ? `<section class="sh-sec" id="sh-sponsor" aria-labelledby="sh-sponsor-h">
          <div class="sh-sec-head">
            <h2 class="sh-sec-title" id="sh-sponsor-h">${escapeHtml(headings.sponsorTitle || '赞赏支持')}</h2>
            ${headings.sponsorDesc ? `<p class="sh-sec-sub">${escapeHtml(headings.sponsorDesc)}</p>` : ''}
          </div>
          ${
            headings.sponsorQrUrl
              ? `<figure class="sh-qr-figure" style="border-top:0;padding-top:0;margin-top:0">
                  <img class="sh-qr-img" src="${escapeHtml(headings.sponsorQrUrl)}" alt="赞赏二维码" loading="lazy" />
                  <figcaption class="sh-qr-cap">感谢每一份善意支持</figcaption>
                </figure>`
              : ''
          }
          ${
            sponsors.length > 0
              ? `<ul class="sh-sponsor-list">
                  ${sponsors
                    .map(
                      (sp) => `<li>
                        <span><strong>${escapeHtml(sp.name)}</strong>${sp.message ? ` · ${escapeHtml(sp.message)}` : ''}</span>
                        ${sp.amount ? `<span>${escapeHtml(sp.amount)}</span>` : ''}
                      </li>`
                    )
                    .join('')}
                </ul>`
              : ''
          }
        </section>`
      : '';

  const finaleHtml =
    act5 && (act5.headline || act5.subcopy)
      ? `<section class="sh-finale" id="sh-finale" aria-label="终幕寄语">
          ${act5.headline ? `<h2>${escapeHtml(act5.headline)}</h2>` : ''}
          ${act5.subcopy ? `<p>${escapeHtml(act5.subcopy)}</p>` : ''}
        </section>`
      : '';

  return `<main id="static-home" aria-label="${escapeHtml(profile.name || '忆梦')}个人主页">
  <div class="sh-wrap">
    <header class="sh-cover">
      <div class="sh-brand-row">
        ${avatarHtml}
        <div>
          <div class="sh-eyebrow">${escapeHtml(profile.enName || 'YIMENG')}</div>
          ${profile.roleLine ? `<div class="sh-role-mini">${escapeHtml(profile.roleLine)}</div>` : ''}
        </div>
      </div>
      <h1 class="sh-title">${coverHeadline}</h1>
      ${coverSubcopy ? `<p class="sh-sub">${coverSubcopy}</p>` : ''}
      ${mottosHtml}
      ${quoteHtml}
    </header>
    ${sitesHtml}
    ${aboutHtml}
    ${lifestyleHtml}
    ${contactsHtml}
    ${friendsHtml}
    ${sponsorHtml}
    ${finaleHtml}
    <footer class="sh-footer" aria-label="备案与视图切换">
      <div class="sh-footer-links">${ssrFooterHtml}</div>
      <div class="sh-mode-bar" id="sh-mode-bar">
        <span class="sh-mode-hint" id="sh-mode-status">简洁阅读版</span>
        <button type="button" class="sh-text-btn" id="btn-enter-3d" hidden>观看 3D 版</button>
      </div>
    </footer>
  </div>
</main>`;
}

export function renderPublicHtml(templatePath, payload, configMap, options = {}) {
  let html = fs.readFileSync(templatePath, 'utf8');
  const { site, profile, modules } = payload;
  const nonce = String(options.nonce || '');
  const nonceAttr = nonce ? ` nonce="${escapeHtml(nonce)}"` : '';

  const title = escapeHtml(site.title || '忆梦 · 个人主页');
  const desc = escapeHtml(site.description || '');
  const keywords = escapeHtml(site.keywords || '');
  const favicon = escapeHtml(site.faviconUrl || '/favicon.png');
  const ssrFooterHtml = buildComplianceFooterHtml(payload);

  // Maintenance gate when site_enabled === 0
  if (!site.enabled) {
    const notice = escapeHtml(site.maintenanceNotice || '站点正在短暂维护中，稍后回来。');
    return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${title}</title>
  <link rel="icon" href="${favicon}" />
  <style>
    body{margin:0;min-height:100svh;display:grid;place-items:center;background:#f5f0e6;color:#181c24;font-family:"PingFang SC","Microsoft YaHei",system-ui,sans-serif;padding:24px;text-align:center}
    main{max-width:460px}
    h1{font-family:"Songti SC","STSong","Noto Serif SC",Georgia,serif;font-weight:400;font-size:2.1rem;margin:0 0 12px;letter-spacing:.1em}
    p{color:#424856;line-height:1.75;margin:0 0 28px}
    footer{font-size:13px;color:#545a68;display:flex;gap:12px;justify-content:center;flex-wrap:wrap}
    footer a{color:#424856;text-decoration:none}
    footer a:hover{color:#9e3222;text-decoration:underline}
  </style>
</head>
<body>
  <main>
    <h1>${escapeHtml(profile.name || '忆梦')}</h1>
    <p>${notice}</p>
    <footer>${ssrFooterHtml}</footer>
  </main>
</body>
</html>`;
  }

  let customHead = '';
  let customFooter = '';
  if (modules.customCode) {
    if (configMap.custom_head_html) {
      customHead += `\n${configMap.custom_head_html}\n`;
    }
    if (configMap.custom_css) {
      customHead += `\n<style id="ym-custom-css">\n${configMap.custom_css}\n</style>\n`;
    }
    if (configMap.custom_footer_html) {
      customFooter += `\n${configMap.custom_footer_html}\n`;
    }
    if (configMap.custom_footer_js) {
      customFooter += `\n<script id="ym-custom-js">\n${configMap.custom_footer_js}\n</script>\n`;
    }
  }

  const initialScript = `<script${nonceAttr}>window.__SITE_DATA__ = ${safeJsonForScript(payload)};</script>`;
  const titleFont = options.titleFont && options.titleFont.url ? options.titleFont : null;
  const fontFaceCss = titleFont
    ? `@font-face{font-family:"YM Title Serif";src:url("${escapeHtml(titleFont.url)}") format("woff2");font-weight:300 400;font-style:normal;font-display:swap}`
    : '';
  const fontPreloadHead = [
    titleFont
      ? `<link rel="preload" href="${escapeHtml(titleFont.url)}" as="font" type="font/woff2" crossorigin />`
      : '',
    titleFont
      ? `<meta name="ym-title-font" content="${escapeHtml(titleFont.url)}" data-hash="${escapeHtml(titleFont.hash || '')}" />`
      : '',
    `<meta name="ym-debug" content="${options.debugAllowed ? '1' : '0'}" />`,
  ]
    .filter(Boolean)
    .join('\n  ');
  const staticStyleTag = `${fontPreloadHead ? `${fontPreloadHead}\n  ` : ''}<style id="static-home-style">${fontFaceCss}${STATIC_HOME_CSS}</style>`;
  const staticHomeHtml = renderStaticHomeHtml(payload, ssrFooterHtml);

  html = html
    .replace('<!--SSR_TITLE-->', title)
    .replace('<!--SSR_DESCRIPTION-->', desc)
    .replace('<!--SSR_KEYWORDS-->', keywords)
    .replace('<!--SSR_FAVICON-->', favicon)
    .replace('<!--SSR_STATIC_CSS-->', staticStyleTag)
    .replace('<!--SSR_INITIAL_DATA-->', initialScript)
    .replace('<!--SSR_CUSTOM_HEAD-->', customHead)
    .replace('<!--SSR_STATIC_HOME-->', staticHomeHtml)
    .replaceAll('<!--SSR_COVER_TITLE-->', escapeHtml(profile.coverTitle || profile.name || '忆梦'))
    .replaceAll('<!--SSR_FOOTER_COMPLIANCE-->', ssrFooterHtml)
    .replace('<!--SSR_CUSTOM_FOOTER-->', customFooter);

  return html;
}
