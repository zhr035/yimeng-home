import * as THREE from 'three';
import { ACTS } from './acts';
import {
  buildGlyphAtlasAsync,
  type BuiltGlyphAtlas,
  type GlyphMetric,
  type GlyphRequestItem,
  type GlyphTier,
} from './typography-algos';
import type { WorkerAtlasRequest, WorkerAtlasResponse } from './typography.worker';
import { clamp, type ActKey, type PublicPayload, type PublicQuote } from './types';
import type { GpuMemoryLedger } from './vram-ledger';

export const TITLE_FONT_FAMILY = 'YM Title Serif';

const IDB_NAME = 'ym_typography_cache_v1';
const IDB_STORE = 'atlases';
const NO_LINE_START = new Set(Array.from(',.;:?!)]}，。、；：？！）》〉】〗〕”’…—·'));
const NO_LINE_END = new Set(Array.from('([（《〈【〖〔“‘'));

function hashStringHex(input: string): string {
  let h1 = 0xdeadbeef ^ input.length;
  let h2 = 0x41c6ce57 ^ input.length;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return ((h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0')).slice(0, 16);
}

interface CachedAtlasRecord {
  key: string;
  width: number;
  height: number;
  glyphs: GlyphMetric[];
  pixelsBuffer: ArrayBuffer;
}

function openAtlasDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function readCachedAtlas(cacheKey: string): Promise<BuiltGlyphAtlas | null> {
  const db = await openAtlasDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(cacheKey);
      req.onsuccess = () => {
        const rec = req.result as CachedAtlasRecord | undefined;
        if (rec && rec.pixelsBuffer && rec.width > 0 && rec.height > 0 && Array.isArray(rec.glyphs)) {
          resolve({
            width: rec.width,
            height: rec.height,
            pixels: new Uint8Array(rec.pixelsBuffer),
            glyphs: rec.glyphs,
            elapsedMs: 0,
          });
        } else {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function writeCachedAtlas(cacheKey: string, atlas: BuiltGlyphAtlas): Promise<void> {
  const db = await openAtlasDb();
  if (!db) return;
  try {
    const copyBuf = atlas.pixels.slice().buffer;
    const tx = db.transaction(IDB_STORE, 'readwrite');
    const store = tx.objectStore(IDB_STORE);
    store.put({
      key: cacheKey,
      width: atlas.width,
      height: atlas.height,
      glyphs: atlas.glyphs,
      pixelsBuffer: copyBuf,
    } satisfies CachedAtlasRecord);
  } catch {
    // ignore storage quota errors
  }
}

export async function discoverTitleFontMeta(): Promise<{ url: string; hash: string }> {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="ym-title-font"]');
  const url = meta?.content?.trim() || '';
  const hash = meta?.dataset.hash?.trim() || '';
  if (url) {
    return { url, hash: hash || hashStringHex(url) };
  }
  try {
    const resp = await fetch('/api/public/font-meta', { cache: 'no-store' });
    if (resp.ok) {
      const json = (await resp.json()) as { url?: string; hash?: string };
      if (json.url) {
        return { url: json.url, hash: json.hash || hashStringHex(json.url) };
      }
    }
  } catch {
    // ignore
  }
  return { url: '', hash: 'system-fallback' };
}

/**
 * Segment text using `Intl.Segmenter` and wrap lines according to Chinese Kinsoku Shori (`避头尾标点`, §3.5.3 item 6).
 */
export function layoutTextLinesKinsoku(
  text: string,
  fontSizeCss: number,
  letterSpacingEm: number,
  maxWidthCss: number,
  measureAdvanceEm: (ch: string) => number
): string[][] {
  const cleaned = (text || '').replace(/\r/g, '');
  if (!cleaned) return [];

  const paragraphs = cleaned.split('\n');
  const linesOut: string[][] = [];

  const segWord =
    typeof Intl !== 'undefined' && 'Segmenter' in Intl
      ? new Intl.Segmenter('zh-CN', { granularity: 'word' })
      : null;
  const segGrapheme =
    typeof Intl !== 'undefined' && 'Segmenter' in Intl
      ? new Intl.Segmenter('zh-CN', { granularity: 'grapheme' })
      : null;

  const toGraphemes = (s: string): string[] => {
    if (!segGrapheme) return Array.from(s);
    return Array.from(segGrapheme.segment(s), (x) => x.segment);
  };

  for (const para of paragraphs) {
    if (!para) {
      linesOut.push([]);
      continue;
    }

    // Tokenize: keep ASCII words together, keep individual CJK graphemes separate
    const tokens: string[][] = [];
    if (segWord) {
      for (const seg of segWord.segment(para)) {
        const piece = seg.segment;
        if (/^[\x21-\x7e]+$/.test(piece) && piece.length > 1) {
          tokens.push(toGraphemes(piece));
        } else {
          for (const g of toGraphemes(piece)) tokens.push([g]);
        }
      }
    } else {
      for (const g of Array.from(para)) tokens.push([g]);
    }

    let curLine: string[] = [];
    let curWidth = 0;

    const tokenWidth = (chars: string[]) => {
      let w = 0;
      for (const ch of chars) {
        w += (measureAdvanceEm(ch) + letterSpacingEm) * fontSizeCss;
      }
      return w;
    };

    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      const tw = tokenWidth(tok);
      const firstChar = tok[0] || '';

      if (curLine.length > 0 && curWidth + tw > maxWidthCss) {
        // Kinsoku 避头: do not start the new line with closing/stopping punctuation
        if (tok.length === 1 && NO_LINE_START.has(firstChar) && curWidth + tw <= maxWidthCss + fontSizeCss * 1.15) {
          curLine.push(...tok);
          curWidth += tw;
          continue;
        }

        // Kinsoku 避尾: if current line ends with opening bracket, move it to next line
        const tailChar = curLine[curLine.length - 1];
        if (tailChar && NO_LINE_END.has(tailChar) && curLine.length > 1) {
          const popped = curLine.pop()!;
          linesOut.push(curLine);
          curLine = [popped, ...tok];
          curWidth = tokenWidth(curLine);
          continue;
        }

        linesOut.push(curLine);
        curLine = [...tok];
        curWidth = tw;
      } else {
        curLine.push(...tok);
        curWidth += tw;
      }
    }

    if (curLine.length > 0) {
      linesOut.push(curLine);
    }
  }

  return linesOut;
}

// ============================================================================
// Dual-Channel RGBA Glyph Shader (THREE.GLSL3)
//   R = Exact Felzenszwalb SDF (0.5 = contour)
//   G = Medial Skeleton Distance (0 = stroke center spine, 1 = stroke edge)
//   B = Voronoi-flooded Connected Stroke Component Index
//   A = High-Res Skia Grayscale Coverage (used via 4-tap RGSS at rest for V9 <= 1px sharpness)
// ============================================================================

const SCENE_TEXT_VERT = /* glsl */ `
precision highp float;

in vec3 position;
in vec4 aScreenRect;   // (leftPx, topPx, widthPx, heightPx) in physical device pixels (top-down)
in vec4 aAtlasRect;    // (u0, v0, uSpan, vSpan) in [0, 1]
in vec4 aColor;        // linear RGB (or sRGB in V9 ref mode) + base opacity
in vec4 aAnimMeta;     // (charDelaySec, isAccentQuad, tierFlag, blockCount)

uniform vec2 uViewportPx;
uniform float uElapsed;
uniform float uRevealDur;
uniform float uDirectMode;

out vec2 vAtlasUv;
out vec4 vColor;
out vec4 vAnimMeta;

void main() {
  // position.xy is unit quad [0, 1] x [0, 1] (top-left = (0,0), bottom-right = (1,1))
  vec2 px = aScreenRect.xy + position.xy * aScreenRect.zw;

  // Lift stagger subtly (2px -> 0px) only during entrance reveal, zero displacement in V9 ref mode
  float tChar = clamp((uElapsed - aAnimMeta.x) / max(uRevealDur, 0.001), 0.0, 1.0);
  float ease = 1.0 - pow(1.0 - tChar, 3.0);
  if (uDirectMode < 0.5 && aAnimMeta.y < 0.5) {
    px.y += (1.0 - ease) * 4.0;
  }

  vec2 ndc = vec2(
    (px.x / max(uViewportPx.x, 1.0)) * 2.0 - 1.0,
    1.0 - (px.y / max(uViewportPx.y, 1.0)) * 2.0
  );

  vAtlasUv = aAtlasRect.xy + position.xy * aAtlasRect.zw;
  vColor = aColor;
  vAnimMeta = vec4(tChar, aAnimMeta.y, aAnimMeta.z, aAnimMeta.w);
  gl_Position = vec4(ndc, 0.0, 1.0);
}
`;

const SCENE_TEXT_FRAG = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;

in vec2 vAtlasUv;
in vec4 vColor;
in vec4 vAnimMeta;

out vec4 fragColor;

uniform sampler2D tAtlas;
uniform float uLowTier;

void main() {
  // Hoist ALL screen-space derivatives to top of main() (3d-quality-gate uniform control flow)
  vec2 duvdx = dFdx(vAtlasUv);
  vec2 duvdy = dFdy(vAtlasUv);
  float sdfFw = length(vec2(length(duvdx), length(duvdy)));

  // Solid decorative accent bar (e.g. vertical cinnabar rule beside Act 01 daily quote)
  if (vAnimMeta.y > 0.5) {
    float barAlpha = smoothstep(0.0, 1.0, vAnimMeta.x) * vColor.a;
    fragColor = vec4(vColor.rgb, barAlpha);
    return;
  }

  float tChar = vAnimMeta.x;
  if (tChar <= 0.001) {
    discard;
  }

  // Sample 4-tap Rotated Grid Super-Sampling (RGSS) at -1 LOD bias for razor-sharp Songti serifs (V9)
  vec4 centerSample = textureGrad(tAtlas, vAtlasUv, duvdx, duvdy);
  float covSharp;
  if (uLowTier > 0.5) {
    covSharp = centerSample.a;
  } else {
    vec2 gxHalf = duvdx * 0.5;
    vec2 gyHalf = duvdy * 0.5;
    vec2 o1 =  0.125 * duvdx + 0.375 * duvdy;
    vec2 o2 = -0.375 * duvdx + 0.125 * duvdy;
    float a0 = textureGrad(tAtlas, vAtlasUv + o1, gxHalf, gyHalf).a;
    float a1 = textureGrad(tAtlas, vAtlasUv - o1, gxHalf, gyHalf).a;
    float a2 = textureGrad(tAtlas, vAtlasUv + o2, gxHalf, gyHalf).a;
    float a3 = textureGrad(tAtlas, vAtlasUv - o2, gxHalf, gyHalf).a;
    covSharp = 0.25 * (a0 + a1 + a2 + a3);
  }

  float alpha = covSharp;
  if (tChar < 0.999) {
    // Dual-channel entrance: stroke block stagger (B) + medial skeleton ink spread (G) + SDF edge (R)
    float sdf = centerSample.r;
    float skel = centerSample.g;     // 0 at stroke center spine, 1 at stroke edge
    float comp = centerSample.b;     // [0..1] connected stroke component index

    float blockT = clamp((tChar - comp * 0.32) / 0.68, 0.0, 1.0);
    float easeB = blockT * blockT * (3.0 - 2.0 * blockT);

    // Grow outward from medial spine (skel 0 -> 1) and lock onto exact coverage A at completion
    float spineMask = 1.0 - smoothstep(max(0.0, easeB * 1.18 - 0.16), easeB * 1.18 + 0.04, skel);
    float aa = clamp(sdfFw * 140.0, 0.015, 0.09);
    float sdfMask = smoothstep(0.5 - aa, 0.5 + aa, sdf + (easeB - 1.0) * 0.22);
    float animMask = spineMask * sdfMask;

    alpha = mix(animMask * min(1.0, covSharp * 1.35 + sdfMask * 0.35), covSharp, smoothstep(0.76, 0.995, easeB));
  }

  float finalAlpha = alpha * vColor.a;
  if (finalAlpha < 0.002) {
    discard;
  }
  fragColor = vec4(vColor.rgb, finalAlpha);
}
`;

const V9_BG_VERT = /* glsl */ `
precision highp float;
in vec3 position;
void main() {
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const V9_BG_FRAG = /* glsl */ `
precision highp float;
out vec4 fragColor;
void main() {
  // Warm cotton-rag paper sRGB background (#f6f1e7) for V9 flat unlit sharpness audit
  fragColor = vec4(0.9647, 0.9451, 0.9059, 1.0);
}
`;

export interface Act1DomAnchors {
  /** Quote '换一句' button position in CSS pixels. */
  quoteBtnLeftCss: number;
  quoteBtnTopCss: number;
  quoteVisible: boolean;
  /** Primary '折纸启程' CTA row position in CSS pixels. */
  ctaLeftCss: number;
  ctaTopCss: number;
}

export interface V9GlyphOverlayItem {
  char: string;
  xCss: number;
  baselineYCss: number;
  fontSizeCss: number;
}

export class SceneTextSystem {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly ledger: GpuMemoryLedger;

  private worker: Worker | null = null;
  private reqSeq = 1;
  private atlasTex: THREE.DataTexture | null = null;
  private atlasWidth = 1024;
  private atlasHeight = 1024;
  private readonly glyphMap = new Map<string, GlyphMetric>();
  private loadedSpecKey = '';
  private lastBuildMs = 0;
  private usedCache = false;

  private readonly scene = new THREE.Scene();
  private readonly orthoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly instGeo: THREE.InstancedBufferGeometry;
  private readonly mat: THREE.RawShaderMaterial;
  private readonly mesh: THREE.Mesh;

  private readonly v9BgScene = new THREE.Scene();
  private readonly v9BgGeo: THREE.BufferGeometry;
  private readonly v9BgMat: THREE.RawShaderMaterial;

  private readonly maxInstances = 384;
  private readonly screenRectBuf: Float32Array;
  private readonly atlasRectBuf: Float32Array;
  private readonly colorBuf: Float32Array;
  private readonly animMetaBuf: Float32Array;
  private readonly attrScreenRect: THREE.InstancedBufferAttribute;
  private readonly attrAtlasRect: THREE.InstancedBufferAttribute;
  private readonly attrColor: THREE.InstancedBufferAttribute;
  private readonly attrAnimMeta: THREE.InstancedBufferAttribute;

  private actRevealStartSec = 0;
  private lastAct1Anchors: Act1DomAnchors = {
    quoteBtnLeftCss: 480,
    quoteBtnTopCss: 420,
    quoteVisible: true,
    ctaLeftCss: 220,
    ctaTopCss: 480,
  };
  /** Captured Y top of `#static-home .sh-title` before 3D fade-in for <= 3% viewport alignment (§3.5.3 item 6). */
  private staticHomeTitleRect: { left: number; top: number; width: number } | null = null;

  constructor(renderer: THREE.WebGLRenderer, ledger: GpuMemoryLedger) {
    this.renderer = renderer;
    this.ledger = ledger;

    this.screenRectBuf = new Float32Array(this.maxInstances * 4);
    this.atlasRectBuf = new Float32Array(this.maxInstances * 4);
    this.colorBuf = new Float32Array(this.maxInstances * 4);
    this.animMetaBuf = new Float32Array(this.maxInstances * 4);

    const baseGeo = new THREE.InstancedBufferGeometry();
    baseGeo.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], 3)
    );
    // Top-down pixel space flips Y in NDC (`ndc.y = 1 - 2*y`), so [0,2,1, 0,3,2] is CCW front-facing!
    baseGeo.setIndex([0, 2, 1, 0, 3, 2]);

    this.attrScreenRect = new THREE.InstancedBufferAttribute(this.screenRectBuf, 4);
    this.attrAtlasRect = new THREE.InstancedBufferAttribute(this.atlasRectBuf, 4);
    this.attrColor = new THREE.InstancedBufferAttribute(this.colorBuf, 4);
    this.attrAnimMeta = new THREE.InstancedBufferAttribute(this.animMetaBuf, 4);
    this.attrScreenRect.setUsage(THREE.DynamicDrawUsage);
    this.attrAtlasRect.setUsage(THREE.DynamicDrawUsage);
    this.attrColor.setUsage(THREE.DynamicDrawUsage);
    this.attrAnimMeta.setUsage(THREE.DynamicDrawUsage);

    baseGeo.setAttribute('aScreenRect', this.attrScreenRect);
    baseGeo.setAttribute('aAtlasRect', this.attrAtlasRect);
    baseGeo.setAttribute('aColor', this.attrColor);
    baseGeo.setAttribute('aAnimMeta', this.attrAnimMeta);
    baseGeo.instanceCount = 0;
    this.instGeo = ledger.trackGeometry(baseGeo, 'typography:instanced-quads');

    const dummyTex = ledger.trackTexture(
      new THREE.DataTexture(new Uint8Array([128, 255, 128, 0]), 1, 1, THREE.RGBAFormat),
      'typography:dummy-1x1'
    );
    dummyTex.needsUpdate = true;
    this.atlasTex = dummyTex;

    this.mat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: SCENE_TEXT_VERT,
      fragmentShader: SCENE_TEXT_FRAG,
      uniforms: {
        tAtlas: { value: dummyTex },
        uViewportPx: { value: new THREE.Vector2(1440, 810) },
        uElapsed: { value: 10 },
        uRevealDur: { value: 0.9 },
        uDirectMode: { value: 0 },
        uLowTier: { value: 0 },
      },
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.FrontSide,
    });

    this.mesh = new THREE.Mesh(this.instGeo, this.mat);
    this.mesh.frustumCulled = false;
    this.scene.matrixWorldAutoUpdate = false;
    this.scene.add(this.mesh);

    this.v9BgGeo = ledger.trackGeometry(new THREE.BufferGeometry(), 'typography:v9-bg-tri');
    this.v9BgGeo.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3)
    );
    ledger.refreshGeometry(this.v9BgGeo);
    this.v9BgMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: V9_BG_VERT,
      fragmentShader: V9_BG_FRAG,
      depthTest: false,
      depthWrite: false,
      side: THREE.FrontSide,
    });
    const bgMesh = new THREE.Mesh(this.v9BgGeo, this.v9BgMat);
    bgMesh.frustumCulled = false;
    this.v9BgScene.add(bgMesh);
  }

  captureStaticHomeAlignment(): void {
    const titleEl = document.querySelector<HTMLElement>('#static-home .sh-title');
    if (!titleEl) return;
    const rect = titleEl.getBoundingClientRect();
    if (rect.width > 10 && rect.height > 10 && rect.top >= 0 && rect.top < window.innerHeight * 0.55) {
      this.staticHomeTitleRect = { left: rect.left, top: rect.top, width: rect.width };
    }
  }

  resetEntranceClock(nowSec: number): void {
    this.actRevealStartSec = nowSec;
  }

  getStats(): { atlasWidth: number; atlasHeight: number; glyphCount: number; buildMs: number; cached: boolean } {
    return {
      atlasWidth: this.atlasWidth,
      atlasHeight: this.atlasHeight,
      glyphCount: this.glyphMap.size,
      buildMs: this.lastBuildMs,
      cached: this.usedCache,
    };
  }

  getAct1DomAnchors(): Act1DomAnchors {
    return this.lastAct1Anchors;
  }

  /**
   * Collects all required scene-level characters across enabled acts, live quote, and V9 test specimen,
   * and builds/loads the dual-channel RGBA glyph atlas via IndexedDB -> Web Worker -> time-sliced fallback.
   */
  async ensureAtlasForPayload(data: PublicPayload, liveQuote: PublicQuote, includeV9Specimen = false): Promise<void> {
    const items: GlyphRequestItem[] = [];
    const pushChars = (str: string | undefined, tier: GlyphTier) => {
      if (!str) return;
      for (const ch of str) {
        if ((ch.codePointAt(0) ?? 0) > 0x20) {
          items.push({ char: ch, tier });
        }
      }
    };

    const registeredKeys = new Set<ActKey>(ACTS.map((m) => m.key));
    const act1 = data.acts.find((a) => a.key === 'a1');
    const act2 = data.acts.find((a) => a.key === 'a2');
    const act5 = data.acts.find((a) => a.key === 'a5');

    if (registeredKeys.has('a1')) {
      pushChars(act1?.headline || data.profile.coverTitle || data.profile.name, 'hero');
      pushChars(act1?.subcopy || data.profile.mottos[0] || '', 'body');
      if (data.modules.quote && liveQuote) {
        pushChars(liveQuote.content, 'body');
        pushChars(liveQuote.author ? `—— ${liveQuote.author}` : '', 'body');
      }
    }

    if (registeredKeys.has('a2')) {
      pushChars(act2?.headline || data.headings.sitesTitle || '星梦航线', 'hero');
      pushChars(act2?.subcopy || data.headings.sitesSubtitle || '', 'body');
    }

    if (registeredKeys.has('a5') && act5) {
      pushChars(act5.headline, 'hero');
      pushChars(act5.subcopy, 'body');
    }

    if (includeV9Specimen) {
      pushChars('忆梦 · 纸上起风', 'hero');
      pushChars('永字八法，山海星光 —— 宋体衬线锐度核验', 'body');
    }

    const fontMeta = await discoverTitleFontMeta();
    const dedupSorted = Array.from(new Set(items.map((x) => `${x.tier}:${x.char}`))).sort().join('|');
    const specHash = hashStringHex(dedupSorted);
    const cacheKey = `v3:${fontMeta.hash}:${specHash}`;

    if (cacheKey === this.loadedSpecKey) return;

    const cached = await readCachedAtlas(cacheKey);
    if (cached) {
      this.usedCache = true;
      this.lastBuildMs = 0;
      this.uploadAtlasToGpu(cached);
      this.loadedSpecKey = cacheKey;
      return;
    }

    let built: BuiltGlyphAtlas | null = null;
    try {
      built = await this.buildViaWorker(fontMeta.url, items);
    } catch {
      built = null;
    }

    if (!built) {
      // Main-thread <= 3.8ms per-frame time-sliced fallback (§3.5.3 item 2)
      if (document.fonts && document.fonts.ready) {
        await document.fonts.ready;
      }
      const fallbackCanvases = new Map<
        number,
        { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D }
      >();
      built = await buildGlyphAtlasAsync(
        items,
        TITLE_FONT_FAMILY,
        (size) => {
          let c = fallbackCanvases.get(size);
          if (!c) {
            const canvas = document.createElement('canvas');
            canvas.width = size;
            canvas.height = size;
            const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
            c = { canvas, ctx };
            fallbackCanvases.set(size, c);
          }
          return c;
        },
        3.8
      );
    }

    this.usedCache = false;
    this.lastBuildMs = built.elapsedMs;
    this.uploadAtlasToGpu(built);
    this.loadedSpecKey = cacheKey;
    void writeCachedAtlas(cacheKey, built);
  }

  private buildViaWorker(fontUrl: string, items: GlyphRequestItem[]): Promise<BuiltGlyphAtlas> {
    if (typeof Worker === 'undefined') {
      return Promise.reject(new Error('Worker unsupported'));
    }
    if (!this.worker) {
      this.worker = new Worker(new URL('./typography.worker.ts', import.meta.url), { type: 'module' });
    }
    const worker = this.worker;
    const id = this.reqSeq++;

    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => {
        worker.removeEventListener('message', onMsg);
        reject(new Error('Typography worker timeout'));
      }, 4500);

      const onMsg = (ev: MessageEvent<WorkerAtlasResponse>) => {
        if (!ev.data || ev.data.id !== id) return;
        window.clearTimeout(timer);
        worker.removeEventListener('message', onMsg);
        if (!ev.data.ok || !ev.data.pixelsBuffer || !ev.data.glyphs || !ev.data.width || !ev.data.height) {
          reject(new Error(ev.data.error || 'Worker build failed'));
          return;
        }
        resolve({
          width: ev.data.width,
          height: ev.data.height,
          pixels: new Uint8Array(ev.data.pixelsBuffer),
          glyphs: ev.data.glyphs,
          elapsedMs: ev.data.elapsedMs ?? 0,
        });
      };

      worker.addEventListener('message', onMsg);
      const msg: WorkerAtlasRequest = {
        id,
        fontUrl,
        fontFamily: TITLE_FONT_FAMILY,
        items,
      };
      worker.postMessage(msg);
    });
  }

  private uploadAtlasToGpu(atlas: BuiltGlyphAtlas): void {
    this.glyphMap.clear();
    for (const g of atlas.glyphs) {
      this.glyphMap.set(g.key, g);
    }
    this.atlasWidth = atlas.width;
    this.atlasHeight = atlas.height;

    const tex = new THREE.DataTexture(
      atlas.pixels,
      atlas.width,
      atlas.height,
      THREE.RGBAFormat,
      THREE.UnsignedByteType
    );
    tex.colorSpace = THREE.NoColorSpace;
    tex.flipY = false;
    tex.premultiplyAlpha = false;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = true;
    tex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy() || 1);
    tex.needsUpdate = true;

    this.ledger.trackTexture(
      tex,
      `typography:atlas-${atlas.width}x${atlas.height}`,
      atlas.pixels.byteLength
    );

    const prev = this.atlasTex;
    this.atlasTex = tex;
    this.mat.uniforms.tAtlas.value = tex;
    prev?.dispose();
  }

  /**
   * Synchronizes `.sr-only` semantic DOM nodes with the currently rendered WebGL scene text (§3.5.2).
   */
  syncSemanticDom(actKey: ActKey, data: PublicPayload, liveQuote: PublicQuote): void {
    let container = document.getElementById('sr-scene-text');
    if (!container) {
      container = document.createElement('div');
      container.id = 'sr-scene-text';
      container.className = 'sr-only';
      document.body.appendChild(container);
    }

    if (actKey === 'a1') {
      const act1 = data.acts.find((a) => a.key === 'a1');
      const title = act1?.headline || data.profile.coverTitle || data.profile.name;
      const sub = act1?.subcopy || data.profile.mottos[0] || '';
      container.innerHTML = '';
      const h1 = document.createElement('h1');
      h1.textContent = title;
      container.appendChild(h1);
      if (sub) {
        const p = document.createElement('p');
        p.textContent = sub;
        container.appendChild(p);
      }
      if (data.modules.quote && liveQuote?.content) {
        const bq = document.createElement('blockquote');
        bq.textContent = liveQuote.author
          ? `${liveQuote.content} —— ${liveQuote.author}`
          : liveQuote.content;
        container.appendChild(bq);
      }
    } else if (actKey === 'a2') {
      const act2 = data.acts.find((a) => a.key === 'a2');
      const title = act2?.headline || data.headings.sitesTitle || '星梦航线';
      const sub = act2?.subcopy || data.headings.sitesSubtitle || '';
      container.innerHTML = '';
      const h2 = document.createElement('h2');
      h2.textContent = title;
      container.appendChild(h2);
      if (sub) {
        const p = document.createElement('p');
        p.textContent = sub;
        container.appendChild(p);
      }
    }
  }

  private getAdvanceEm(char: string, tier: GlyphTier): number {
    if (char === ' ') return 0.34;
    if (char === '\u3000') return 1.0;
    const g = this.glyphMap.get(`${tier}:${char}`) ?? this.glyphMap.get(`body:${char}`) ?? this.glyphMap.get(`hero:${char}`);
    if (g) return g.advanceEm;
    return (char.codePointAt(0) ?? 0) > 0x2ff ? 1.0 : 0.56;
  }

  private emitGlyphInstance(
    idx: number,
    metric: GlyphMetric,
    xCss: number,
    baselineYCss: number,
    fontSizeCss: number,
    pxPerCssX: number,
    pxPerCssY: number,
    colorRgb: [number, number, number],
    alpha: number,
    delaySec: number
  ): void {
    if (idx >= this.maxInstances) return;
    const scaleX = (fontSizeCss * pxPerCssX) / metric.fontPx;
    const scaleY = (fontSizeCss * pxPerCssY) / metric.fontPx;
    const leftPx = xCss * pxPerCssX - metric.originX * scaleX;
    const topPx = baselineYCss * pxPerCssY - metric.originY * scaleY;
    const wPx = metric.cellSize * scaleX;
    const hPx = metric.cellSize * scaleY;

    const o = idx * 4;
    this.screenRectBuf[o] = leftPx;
    this.screenRectBuf[o + 1] = topPx;
    this.screenRectBuf[o + 2] = wPx;
    this.screenRectBuf[o + 3] = hPx;

    this.atlasRectBuf[o] = metric.atlasX / this.atlasWidth;
    this.atlasRectBuf[o + 1] = metric.atlasY / this.atlasHeight;
    this.atlasRectBuf[o + 2] = metric.atlasW / this.atlasWidth;
    this.atlasRectBuf[o + 3] = metric.atlasH / this.atlasHeight;

    this.colorBuf[o] = colorRgb[0];
    this.colorBuf[o + 1] = colorRgb[1];
    this.colorBuf[o + 2] = colorRgb[2];
    this.colorBuf[o + 3] = alpha;

    this.animMetaBuf[o] = delaySec;
    this.animMetaBuf[o + 1] = 0; // glyph
    this.animMetaBuf[o + 2] = metric.tier === 'hero' ? 1 : 0;
    this.animMetaBuf[o + 3] = metric.blockCount;
  }

  private emitSolidQuadInstance(
    idx: number,
    leftCss: number,
    topCss: number,
    widthCss: number,
    heightCss: number,
    pxPerCssX: number,
    pxPerCssY: number,
    colorRgb: [number, number, number],
    alpha: number,
    delaySec: number
  ): void {
    if (idx >= this.maxInstances) return;
    const o = idx * 4;
    this.screenRectBuf[o] = leftCss * pxPerCssX;
    this.screenRectBuf[o + 1] = topCss * pxPerCssY;
    this.screenRectBuf[o + 2] = Math.max(1.5, widthCss * pxPerCssX);
    this.screenRectBuf[o + 3] = heightCss * pxPerCssY;

    this.atlasRectBuf[o] = 0;
    this.atlasRectBuf[o + 1] = 0;
    this.atlasRectBuf[o + 2] = 0;
    this.atlasRectBuf[o + 3] = 0;

    this.colorBuf[o] = colorRgb[0];
    this.colorBuf[o + 1] = colorRgb[1];
    this.colorBuf[o + 2] = colorRgb[2];
    this.colorBuf[o + 3] = alpha;

    this.animMetaBuf[o] = delaySec;
    this.animMetaBuf[o + 1] = 1; // solid accent bar
    this.animMetaBuf[o + 2] = 0;
    this.animMetaBuf[o + 3] = 1;
  }

  /**
   * Renders the active act's scene typography directly into the currently bound HDR render target
   * right before AgX/Bloom post-processing so it participates naturally in mastering & transitions.
   */
  renderActSceneText(params: {
    actKey: ActKey;
    data: PublicPayload;
    liveQuote: PublicQuote;
    targetWidthPx: number;
    targetHeightPx: number;
    timeSec: number;
    frozen: boolean;
    lowTier: boolean;
  }): void {
    const cssW = Math.max(320, window.innerWidth || params.targetWidthPx);
    const cssH = Math.max(320, window.innerHeight || params.targetHeightPx);
    const pxPerCssX = params.targetWidthPx / cssW;
    const pxPerCssY = params.targetHeightPx / cssH;
    const isNarrow = cssW < 768;

    let count = 0;
    let charOrder = 0;

    const placeBlock = (opts: {
      text: string;
      tier: GlyphTier;
      xCss: number;
      topYCss: number;
      maxWidthCss: number;
      fontSizeCss: number;
      lineHeight: number;
      letterSpacingEm: number;
      align: 'left' | 'center';
      colorLinear: [number, number, number];
      alpha: number;
      baseDelay: number;
      staggerSec: number;
    }): { bottomYCss: number; lastLineEndXCss: number; lastLineTopYCss: number } => {
      const lines = layoutTextLinesKinsoku(
        opts.text,
        opts.fontSizeCss,
        opts.letterSpacingEm,
        opts.maxWidthCss,
        (ch) => this.getAdvanceEm(ch, opts.tier)
      );
      if (lines.length === 0) {
        return { bottomYCss: opts.topYCss, lastLineEndXCss: opts.xCss, lastLineTopYCss: opts.topYCss };
      }

      const lineStep = opts.fontSizeCss * opts.lineHeight;
      let lastEndX = opts.xCss;
      let lastTopY = opts.topYCss;

      for (let li = 0; li < lines.length; li++) {
        const chars = lines[li];
        let lineW = 0;
        for (let ci = 0; ci < chars.length; ci++) {
          const adv = this.getAdvanceEm(chars[ci], opts.tier);
          lineW += adv * opts.fontSizeCss;
          if (ci + 1 < chars.length) lineW += opts.letterSpacingEm * opts.fontSizeCss;
        }

        let penX = opts.align === 'center' ? opts.xCss - lineW * 0.5 : opts.xCss;
        const lineTop = opts.topYCss + li * lineStep;
        const baselineY = lineTop + opts.fontSizeCss * 0.86;
        lastTopY = lineTop;

        for (let ci = 0; ci < chars.length; ci++) {
          const ch = chars[ci];
          const adv = this.getAdvanceEm(ch, opts.tier) * opts.fontSizeCss;
          const metric =
            this.glyphMap.get(`${opts.tier}:${ch}`) ??
            this.glyphMap.get(`body:${ch}`) ??
            this.glyphMap.get(`hero:${ch}`);
          if (metric && metric.blockCount > 0) {
            this.emitGlyphInstance(
              count++,
              metric,
              penX,
              baselineY,
              opts.fontSizeCss,
              pxPerCssX,
              pxPerCssY,
              opts.colorLinear,
              opts.alpha,
              opts.baseDelay + charOrder * opts.staggerSec
            );
            charOrder++;
          }
          penX += adv + opts.letterSpacingEm * opts.fontSizeCss;
        }
        lastEndX = penX;
      }

      return {
        bottomYCss: opts.topYCss + lines.length * lineStep,
        lastLineEndXCss: lastEndX,
        lastLineTopYCss: lastTopY,
      };
    };

    if (params.actKey === 'a1') {
      const act1 = params.data.acts.find((a) => a.key === 'a1');
      const titleText = act1?.headline || params.data.profile.coverTitle || params.data.profile.name;
      const subText = act1?.subcopy || params.data.profile.mottos[0] || '';

      const heroFontCss = isNarrow ? clamp(cssW * 0.145, 48, 66) : clamp(cssW * 0.062, 56, 86);
      const subFontCss = isNarrow ? 16 : clamp(cssW * 0.0125, 16, 19);
      const quoteFontCss = isNarrow ? 15 : clamp(cssW * 0.0112, 15, 17);

      // Align vertical & horizontal anchor closely with Static Home cover title (deviation <= 3% viewport height, §3.5.3 item 6)
      const defaultLeft = isNarrow ? 26 : Math.max(120, (cssW - Math.min(620, cssW * 0.72)) * 0.5 - cssW * 0.03);
      const leftCss = this.staticHomeTitleRect
        ? clamp(this.staticHomeTitleRect.left, isNarrow ? 20 : 120, cssW * 0.42)
        : defaultLeft;
      const maxWidthCss = isNarrow ? cssW - leftCss - 26 : Math.min(580, cssW - leftCss - 160);

      // Default top ~ 25.5% desktop / 35.5% mobile (inside illuminated cotton-rag paper surface),
      // snapped toward staticHomeTitleRect within safe paper bounds (§3.5.3 item 6)
      let curTopCss = isNarrow ? cssH * 0.355 : cssH * 0.255;
      if (this.staticHomeTitleRect) {
        const shTop = this.staticHomeTitleRect.top;
        curTopCss = isNarrow
          ? clamp(shTop, cssH * 0.34, cssH * 0.40)
          : clamp(shTop, cssH * 0.245, cssH * 0.30);
      }

      // Crisp sRGB carbon sumi-ink values (post-AgX target, >= 7:1 WCAG contrast on cotton paper, V7 & V9)
      const inkMain: [number, number, number] = [22 / 255, 25 / 255, 32 / 255];
      const inkSub: [number, number, number] = [34 / 255, 39 / 255, 49 / 255];
      const inkQuote: [number, number, number] = [40 / 255, 46 / 255, 57 / 255];
      const inkAuthor: [number, number, number] = [64 / 255, 72 / 255, 86 / 255];
      const cinnabarRule: [number, number, number] = [176 / 255, 55 / 255, 37 / 255];

      const heroRes = placeBlock({
        text: titleText,
        tier: 'hero',
        xCss: leftCss,
        topYCss: curTopCss,
        maxWidthCss,
        fontSizeCss: heroFontCss,
        lineHeight: 1.12,
        letterSpacingEm: 0.14,
        align: 'left',
        colorLinear: inkMain,
        alpha: 0.98,
        baseDelay: 0.02,
        staggerSec: 0.075,
      });
      curTopCss = heroRes.bottomYCss + (isNarrow ? 12 : 18);

      if (subText) {
        const subRes = placeBlock({
          text: subText,
          tier: 'body',
          xCss: leftCss,
          topYCss: curTopCss,
          maxWidthCss,
          fontSizeCss: subFontCss,
          lineHeight: 1.72,
          letterSpacingEm: 0.04,
          align: 'left',
          colorLinear: inkSub,
          alpha: 0.97,
          baseDelay: 0.18,
          staggerSec: 0.032,
        });
        curTopCss = subRes.bottomYCss + (isNarrow ? 18 : 26);
      }

      if (params.data.modules.quote && params.liveQuote?.content) {
        const quoteStartTop = curTopCss;
        const quoteX = leftCss + 16;
        const quoteRes = placeBlock({
          text: params.liveQuote.content,
          tier: 'body',
          xCss: quoteX,
          topYCss: curTopCss,
          maxWidthCss: Math.max(180, maxWidthCss - 72),
          fontSizeCss: quoteFontCss,
          lineHeight: 1.68,
          letterSpacingEm: 0.03,
          align: 'left',
          colorLinear: inkQuote,
          alpha: 0.96,
          baseDelay: 0.34,
          staggerSec: 0.025,
        });
        let quoteBottom = quoteRes.bottomYCss;

        if (params.liveQuote.author) {
          const authRes = placeBlock({
            text: `—— ${params.liveQuote.author}`,
            tier: 'body',
            xCss: quoteX,
            topYCss: quoteBottom + 4,
            maxWidthCss: maxWidthCss - 40,
            fontSizeCss: 13,
            lineHeight: 1.5,
            letterSpacingEm: 0.04,
            align: 'left',
            colorLinear: inkAuthor,
            alpha: 0.94,
            baseDelay: 0.55,
            staggerSec: 0.025,
          });
          quoteBottom = authRes.bottomYCss;
        }

        // Vertical 2px cinnabar border line beside the quote
        this.emitSolidQuadInstance(
          count++,
          leftCss,
          quoteStartTop + 3,
          2,
          Math.max(20, quoteBottom - quoteStartTop - 4),
          pxPerCssX,
          pxPerCssY,
          cinnabarRule,
          0.88,
          0.32
        );

        const btnLeft =
          quoteRes.lastLineEndXCss + 14 < leftCss + maxWidthCss - 48
            ? quoteRes.lastLineEndXCss + 14
            : quoteX;
        const btnTop =
          quoteRes.lastLineEndXCss + 14 < leftCss + maxWidthCss - 48
            ? quoteRes.lastLineTopYCss + 2
            : quoteBottom + 6;

        if (btnLeft === quoteX) {
          quoteBottom = btnTop + 26;
        }

        this.lastAct1Anchors = {
          quoteBtnLeftCss: Math.round(btnLeft),
          quoteBtnTopCss: Math.round(btnTop),
          quoteVisible: true,
          ctaLeftCss: Math.round(leftCss),
          ctaTopCss: Math.round(quoteBottom + (isNarrow ? 26 : 30)),
        };
      } else {
        this.lastAct1Anchors = {
          quoteBtnLeftCss: Math.round(leftCss),
          quoteBtnTopCss: Math.round(curTopCss),
          quoteVisible: false,
          ctaLeftCss: Math.round(leftCss),
          ctaTopCss: Math.round(curTopCss + 10),
        };
      }
    } else if (params.actKey === 'a2') {
      const act2 = params.data.acts.find((a) => a.key === 'a2');
      const titleText = act2?.headline || params.data.headings.sitesTitle || '星梦航线';
      const subText = act2?.subcopy || params.data.headings.sitesSubtitle || '';

      const centerX = cssW * 0.5;
      const topY = clamp(cssH * 0.095, 68, 102);
      const heroFont = isNarrow ? 30 : clamp(cssW * 0.032, 34, 46);
      const subFont = isNarrow ? 14 : 15.5;
      const maxW = Math.min(560, cssW * 0.84);

      // Crisp sRGB maritime slate ink (post-AgX target, >= 6.5:1 WCAG contrast against horizon sky, V7 & V9)
      const oceanInk: [number, number, number] = [18 / 255, 32 / 255, 48 / 255];
      const oceanSub: [number, number, number] = [34 / 255, 52 / 255, 72 / 255];

      const res = placeBlock({
        text: titleText,
        tier: 'hero',
        xCss: centerX,
        topYCss: topY,
        maxWidthCss: maxW,
        fontSizeCss: heroFont,
        lineHeight: 1.18,
        letterSpacingEm: 0.16,
        align: 'center',
        colorLinear: oceanInk,
        alpha: 0.98,
        baseDelay: 0.04,
        staggerSec: 0.065,
      });

      if (subText) {
        placeBlock({
          text: subText,
          tier: 'body',
          xCss: centerX,
          topYCss: res.bottomYCss + 8,
          maxWidthCss: maxW,
          fontSizeCss: subFont,
          lineHeight: 1.55,
          letterSpacingEm: 0.04,
          align: 'center',
          colorLinear: oceanSub,
          alpha: 0.96,
          baseDelay: 0.22,
          staggerSec: 0.028,
        });
      }
    }

    if (count === 0) return;

    this.instGeo.instanceCount = count;
    this.attrScreenRect.needsUpdate = true;
    this.attrAtlasRect.needsUpdate = true;
    this.attrColor.needsUpdate = true;
    this.attrAnimMeta.needsUpdate = true;

    const elapsed = params.frozen ? 10.0 : Math.max(0, params.timeSec - this.actRevealStartSec);
    this.mat.uniforms.uViewportPx.value.set(params.targetWidthPx, params.targetHeightPx);
    this.mat.uniforms.uElapsed.value = elapsed;
    this.mat.uniforms.uRevealDur.value = 0.78;
    this.mat.uniforms.uDirectMode.value = 0;
    this.mat.uniforms.uLowTier.value = params.lowTier ? 1 : 0;

    this.renderer.render(this.scene, this.orthoCam);
  }

  /**
   * V9 (`?textref=1`) Scene Typography Sharpness Harness (§1.3 V9):
   * Renders a serif-rich Songti test specimen directly to the screen backbuffer — camera-orthogonal,
   * unlit, undeformed — and returns exact `(char, xCss, baselineYCss, fontSizeCss)` coordinates
   * for the overlaid red semi-transparent DOM SVG `<text>` reference (`<= 1` device pixel deviation).
   */
  renderV9SharpnessAudit(backbufferWidthPx: number, backbufferHeightPx: number): V9GlyphOverlayItem[] {
    const cssW = Math.max(320, window.innerWidth || backbufferWidthPx);
    const cssH = Math.max(320, window.innerHeight || backbufferHeightPx);
    const pxPerCssX = backbufferWidthPx / cssW;
    const pxPerCssY = backbufferHeightPx / cssH;
    const isNarrow = cssW < 600;

    const heroFont = isNarrow ? 34 : 58;
    const bodyFont = isNarrow ? 17 : 26;
    const startX = isNarrow ? 22 : 88;
    const maxW = cssW - startX * 2;

    const srgbInk: [number, number, number] = [20 / 255, 23 / 255, 29 / 255];
    const overlayItems: V9GlyphOverlayItem[] = [];
    let count = 0;

    const emitSpecRow = (
      text: string,
      tier: GlyphTier,
      topYCss: number,
      fontSizeCss: number,
      letterSpacingEm: number,
      recordDomRef: boolean
    ): number => {
      const lines = layoutTextLinesKinsoku(text, fontSizeCss, letterSpacingEm, maxW, (ch) =>
        this.getAdvanceEm(ch, tier)
      );
      const stepY = fontSizeCss * 1.48;
      for (let li = 0; li < lines.length; li++) {
        let penX = startX;
        const baselineY = Math.round((topYCss + li * stepY + fontSizeCss * 0.86) * pxPerCssY) / pxPerCssY;
        for (const ch of lines[li]) {
          const adv = this.getAdvanceEm(ch, tier) * fontSizeCss;
          const snappedX = Math.round(penX * pxPerCssX) / pxPerCssX;
          const metric =
            this.glyphMap.get(`${tier}:${ch}`) ??
            this.glyphMap.get(`body:${ch}`) ??
            this.glyphMap.get(`hero:${ch}`);
          if (metric && metric.blockCount > 0) {
            this.emitGlyphInstance(
              count++,
              metric,
              snappedX,
              baselineY,
              fontSizeCss,
              pxPerCssX,
              pxPerCssY,
              srgbInk,
              1.0,
              0
            );
            if (recordDomRef) {
              overlayItems.push({
                char: ch,
                xCss: snappedX,
                baselineYCss: baselineY,
                fontSizeCss,
              });
            }
          }
          penX += adv + letterSpacingEm * fontSizeCss;
        }
      }
      return topYCss + Math.max(1, lines.length) * stepY;
    };

    // Block A (Upper): WebGL Scene Text + Red Semi-Transparent DOM Reference Overlay (V9 edge deviation audit)
    let curY = isNarrow ? 96 : 118;
    curY = emitSpecRow('忆梦 · 纸上起风', 'hero', curY, heroFont, 0.12, true);
    curY = emitSpecRow('永字八法，山海星光 —— 宋体衬线锐度核验', 'body', curY + 12, bodyFont, 0.05, true);

    // Subtle divider rule
    this.emitSolidQuadInstance(
      count++,
      startX,
      curY + (isNarrow ? 26 : 36),
      maxW,
      1,
      pxPerCssX,
      pxPerCssY,
      [0.1, 0.12, 0.16],
      0.16,
      0
    );

    // Block B (Lower): Pure WebGL Scene Text Specimen (unobscured by red DOM layer, inspecting raw serif corners)
    const pureTop = curY + (isNarrow ? 54 : 74);
    const nextY = emitSpecRow('忆梦 · 纸上起风', 'hero', pureTop, heroFont, 0.12, false);
    emitSpecRow('永字八法，山海星光 —— 宋体衬线锐度核验', 'body', nextY + 12, bodyFont, 0.05, false);

    this.instGeo.instanceCount = count;
    this.attrScreenRect.needsUpdate = true;
    this.attrAtlasRect.needsUpdate = true;
    this.attrColor.needsUpdate = true;
    this.attrAnimMeta.needsUpdate = true;

    this.mat.uniforms.uViewportPx.value.set(backbufferWidthPx, backbufferHeightPx);
    this.mat.uniforms.uElapsed.value = 10.0;
    this.mat.uniforms.uRevealDur.value = 0.5;
    this.mat.uniforms.uDirectMode.value = 1.0;
    this.mat.uniforms.uLowTier.value = 0.0;

    this.renderer.setRenderTarget(null);
    this.renderer.render(this.v9BgScene, this.orthoCam);
    this.renderer.render(this.scene, this.orthoCam);

    return overlayItems;
  }

  dispose(): void {
    this.worker?.terminate();
    this.worker = null;
    this.atlasTex?.dispose();
    this.atlasTex = null;
    this.instGeo.dispose();
    this.mat.dispose();
    this.v9BgGeo.dispose();
    this.v9BgMat.dispose();
  }
}
