export type GlyphTier = 'hero' | 'body';

export interface GlyphRequestItem {
  char: string;
  tier: GlyphTier;
}

export interface GlyphMetric {
  key: string; // `${tier}:${char}`
  char: string;
  tier: GlyphTier;
  cellSize: number; // 256 for hero, 128 for body
  fontPx: number;   // rasterized em size inside cell
  /** Origin X of alphabetic baseline inside cell (in cell pixels, from left). */
  originX: number;
  /** Origin Y of alphabetic baseline inside cell (in cell pixels, from top). */
  originY: number;
  /** Horizontal advance normalized by fontPx (in em). */
  advanceEm: number;
  /** Atlas pixel rectangle [x, y, w, h]. */
  atlasX: number;
  atlasY: number;
  atlasW: number;
  atlasH: number;
  /** Number of connected stroke blocks detected in this glyph. */
  blockCount: number;
}

export interface BuiltGlyphAtlas {
  width: number;
  height: number;
  pixels: Uint8Array;
  glyphs: GlyphMetric[];
  elapsedMs: number;
}

const INF = 1e12;
const TILE_UNIT = 92;

/**
 * Exact 2D Euclidean Distance Transform (Felzenszwalb & Huttenlocher 2012)
 * simultaneously propagating the 2D flat pixel index `argOut` of the nearest seed!
 */
function edt2dWithArg(
  f: Float32Array,
  seedIdx: Int32Array,
  w: number,
  h: number,
  outDistSq: Float32Array,
  outArg: Int32Array
): void {
  const maxDim = Math.max(w, h);
  const g = new Float32Array(w * h);
  const gArg = new Int32Array(w * h);

  const v = new Int32Array(maxDim);
  const z = new Float32Array(maxDim + 1);
  const d = new Float32Array(maxDim);
  const sArg = new Int32Array(maxDim);

  // Pass 1: 1D parabola lower envelope along columns (y)
  for (let x = 0; x < w; x++) {
    let k = 0;
    v[0] = 0;
    z[0] = -INF;
    z[1] = INF;
    for (let y = 0; y < h; y++) {
      const idx = y * w + x;
      d[y] = f[idx];
      sArg[y] = seedIdx[idx];
    }

    for (let q = 1; q < h; q++) {
      const dq = d[q];
      if (dq >= INF) continue;
      let s = (dq + q * q - (d[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= z[k]) {
        k--;
        if (k < 0) {
          k = 0;
          s = -INF;
          break;
        }
        s = (dq + q * q - (d[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      }
      if (d[v[k]] >= INF) {
        v[0] = q;
        z[0] = -INF;
        z[1] = INF;
        k = 0;
      } else {
        k++;
        v[k] = q;
        z[k] = s;
        z[k + 1] = INF;
      }
    }

    k = 0;
    for (let q = 0; q < h; q++) {
      while (z[k + 1] < q) k++;
      const vk = v[k];
      const idx = q * w + x;
      const base = d[vk];
      if (base >= INF) {
        g[idx] = INF;
        gArg[idx] = 0;
      } else {
        const diff = q - vk;
        g[idx] = diff * diff + base;
        gArg[idx] = sArg[vk];
      }
    }
  }

  // Pass 2: 1D parabola lower envelope along rows (x)
  for (let y = 0; y < h; y++) {
    const rowOff = y * w;
    let k = 0;
    v[0] = 0;
    z[0] = -INF;
    z[1] = INF;
    for (let x = 0; x < w; x++) {
      d[x] = g[rowOff + x];
      sArg[x] = gArg[rowOff + x];
    }

    for (let q = 1; q < w; q++) {
      const dq = d[q];
      if (dq >= INF) continue;
      let s = (dq + q * q - (d[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= z[k]) {
        k--;
        if (k < 0) {
          k = 0;
          s = -INF;
          break;
        }
        s = (dq + q * q - (d[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      }
      if (d[v[k]] >= INF) {
        v[0] = q;
        z[0] = -INF;
        z[1] = INF;
        k = 0;
      } else {
        k++;
        v[k] = q;
        z[k] = s;
        z[k + 1] = INF;
      }
    }

    k = 0;
    for (let q = 0; q < w; q++) {
      while (z[k + 1] < q) k++;
      const vk = v[k];
      const idx = rowOff + q;
      const base = d[vk];
      if (base >= INF) {
        outDistSq[idx] = INF;
        outArg[idx] = 0;
      } else {
        const diff = q - vk;
        outDistSq[idx] = diff * diff + base;
        outArg[idx] = sArg[vk];
      }
    }
  }
}

/**
 * O(W*H) 2D sliding-window maximum via separable 1D monotonic deques.
 * Approximates local stroke half-width from internal EDT values (§3.5.3 item 2).
 */
function maxFilter2D(src: Float32Array, w: number, h: number, radius: number, out: Float32Array): void {
  const tmp = new Float32Array(w * h);
  const dq = new Int32Array(Math.max(w, h));

  // Horizontal pass
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let head = 0;
    let tail = 0;
    for (let x = 0; x < w; x++) {
      const val = src[row + x];
      while (tail > head && src[row + dq[tail - 1]] <= val) tail--;
      dq[tail++] = x;
      const minX = x - radius;
      while (head < tail && dq[head] < minX) head++;
      const outX = x - radius;
      if (outX >= 0) {
        tmp[row + outX] = src[row + dq[head]];
      }
    }
    for (let outX = Math.max(0, w - radius); outX < w; outX++) {
      const minX = outX - radius;
      while (head < tail && dq[head] < minX) head++;
      tmp[row + outX] = head < tail ? src[row + dq[head]] : 0;
    }
  }

  // Vertical pass
  for (let x = 0; x < w; x++) {
    let head = 0;
    let tail = 0;
    for (let y = 0; y < h; y++) {
      const val = tmp[y * w + x];
      while (tail > head && tmp[dq[tail - 1] * w + x] <= val) tail--;
      dq[tail++] = y;
      const minY = y - radius;
      while (head < tail && dq[head] < minY) head++;
      const outY = y - radius;
      if (outY >= 0) {
        out[outY * w + x] = tmp[dq[head] * w + x];
      }
    }
    for (let outY = Math.max(0, h - radius); outY < h; outY++) {
      const minY = outY - radius;
      while (head < tail && dq[head] < minY) head++;
      out[outY * w + x] = head < tail ? tmp[dq[head] * w + x] : 0;
    }
  }
}

/**
 * 8-connected stroke/component labeling sorted top-left -> bottom-right.
 * Returns component count and writes normalized block index [1..255] for foreground pixels.
 */
function computeConnectedComponents(cov: Uint8Array, w: number, h: number, compByteOut: Uint8Array): number {
  const n = w * h;
  const labels = new Int32Array(n);
  const queue = new Int32Array(n);
  const comps: Array<{ id: number; score: number }> = [];
  let nextId = 1;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const start = y * w + x;
      if (cov[start] < 72 || labels[start] !== 0) continue;

      const id = nextId++;
      labels[start] = id;
      let qHead = 0;
      let qTail = 0;
      queue[qTail++] = start;
      let sumX = 0;
      let sumY = 0;
      let count = 0;

      while (qHead < qTail) {
        const cur = queue[qHead++];
        const cy = (cur / w) | 0;
        const cx = cur - cy * w;
        sumX += cx;
        sumY += cy;
        count++;

        const y0 = cy > 0 ? cy - 1 : 0;
        const y1 = cy + 1 < h ? cy + 1 : h - 1;
        const x0 = cx > 0 ? cx - 1 : 0;
        const x1 = cx + 1 < w ? cx + 1 : w - 1;
        for (let ny = y0; ny <= y1; ny++) {
          const rOff = ny * w;
          for (let nx = x0; nx <= x1; nx++) {
            const ni = rOff + nx;
            if (labels[ni] === 0 && cov[ni] >= 72) {
              labels[ni] = id;
              queue[qTail++] = ni;
            }
          }
        }
      }

      const meanX = sumX / Math.max(1, count);
      const meanY = sumY / Math.max(1, count);
      comps.push({ id, score: meanY * 0.42 + meanX * 0.58 });
    }
  }

  if (comps.length === 0) {
    compByteOut.fill(128);
    return 0;
  }

  comps.sort((a, b) => a.score - b.score);
  const idToByte = new Uint8Array(nextId);
  const total = comps.length;
  for (let i = 0; i < total; i++) {
    idToByte[comps[i].id] = Math.max(1, Math.min(255, Math.round(((i + 0.5) / total) * 255)));
  }

  for (let i = 0; i < n; i++) {
    const lbl = labels[i];
    compByteOut[i] = lbl > 0 ? idToByte[lbl] : 0;
  }
  return total;
}

export type Canvas2DFactory = (
  w: number,
  h: number
) => {
  canvas: OffscreenCanvas | HTMLCanvasElement;
  ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;
};

/**
 * Encodes a single glyph into its 4-channel RGBA cell:
 *   R = Exact Felzenszwalb Signed Distance Field (spread >= 14% of fontPx, 128 = contour)
 *   G = Medial Skeleton Distance (0 at stroke medial axis, 255 at stroke edge)
 *   B = Voronoi-flooded Connected Stroke Component Index
 *   A = Exact Skia High-Resolution Grayscale Coverage
 */
export function buildSingleGlyphCell(
  item: GlyphRequestItem,
  fontFamily: string,
  makeCanvas: Canvas2DFactory
): {
  cellSize: number;
  fontPx: number;
  originX: number;
  originY: number;
  advanceEm: number;
  blockCount: number;
  rgba: Uint8Array;
} {
  const cellSize = item.tier === 'hero' ? TILE_UNIT * 2 : TILE_UNIT; // 184 for hero, 92 for body
  // Keep >= 16% margin on all sides so SDF spread (>= 12% of fontPx) never clips cell borders!
  const fontPx = item.tier === 'hero' ? 130 : 64;
  const spreadPx = fontPx * 0.145; // 14.5% > 12% hard requirement

  const { ctx } = makeCanvas(cellSize, cellSize);
  ctx.clearRect(0, 0, cellSize, cellSize);
  ctx.font = `300 ${fontPx}px "${fontFamily}", "Noto Serif SC", "Songti SC", serif`;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.fillStyle = '#ffffff';

  const m = ctx.measureText(item.char);
  const advPx = m.width > 0 ? m.width : fontPx;
  const advanceEm = advPx / fontPx;

  // Center the glyph inside the cell while recording exact alphabetic baseline origin
  const originX = Math.round((cellSize - advPx) * 0.5);
  // Noto Serif SC ascent is ~0.88em, descent ~0.12em -> baseline at ~74% of font box centered in cell
  const originY = Math.round(cellSize * 0.5 + fontPx * 0.34);

  if (item.char.trim().length === 0) {
    return {
      cellSize,
      fontPx,
      originX,
      originY,
      advanceEm,
      blockCount: 0,
      rgba: new Uint8Array(cellSize * cellSize * 4),
    };
  }

  ctx.fillText(item.char, originX, originY);
  const imgData = ctx.getImageData(0, 0, cellSize, cellSize).data;
  const n = cellSize * cellSize;
  const cov = new Uint8Array(n);
  let hasInk = false;
  for (let i = 0; i < n; i++) {
    const a = imgData[i * 4 + 3];
    cov[i] = a;
    if (a >= 16) hasInk = true;
  }

  const rgba = new Uint8Array(n * 4);
  if (!hasInk) {
    return { cellSize, fontPx, originX, originY, advanceEm, blockCount: 0, rgba };
  }

  // Sub-pixel seeded Felzenszwalb 2D EDT for foreground & background
  const fFg = new Float32Array(n);
  const fBg = new Float32Array(n);
  const seedFg = new Int32Array(n);
  const seedBg = new Int32Array(n);

  for (let i = 0; i < n; i++) {
    const a = cov[i] / 255;
    seedFg[i] = i;
    seedBg[i] = i;
    if (a >= 0.999) {
      fFg[i] = 0;
      fBg[i] = INF;
    } else if (a <= 0.001) {
      fFg[i] = INF;
      fBg[i] = 0;
    } else if (a >= 0.5) {
      fFg[i] = 0;
      const dToEdge = a - 0.5;
      fBg[i] = dToEdge * dToEdge;
    } else {
      const dToEdge = 0.5 - a;
      fFg[i] = dToEdge * dToEdge;
      fBg[i] = 0;
    }
  }

  const distToFgSq = new Float32Array(n);
  const nearestFgIdx = new Int32Array(n);
  const distToBgSq = new Float32Array(n);
  const dummyBgIdx = new Int32Array(n);

  edt2dWithArg(fFg, seedFg, cellSize, cellSize, distToFgSq, nearestFgIdx);
  edt2dWithArg(fBg, seedBg, cellSize, cellSize, distToBgSq, dummyBgIdx);

  // Internal positive distance inside stroke
  const dIn = new Float32Array(n);
  const signedDist = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const din = Math.sqrt(distToBgSq[i]);
    const dout = Math.sqrt(distToFgSq[i]);
    const sd = cov[i] >= 128 ? din : -dout;
    signedDist[i] = sd;
    dIn[i] = sd > 0 ? sd : 0;
  }

  // Local stroke half-width via separable monotonic-deque 2D max filter
  const localHalfWidth = new Float32Array(n);
  const maxRadius = Math.max(4, Math.round(fontPx * 0.095));
  maxFilter2D(dIn, cellSize, cellSize, maxRadius, localHalfWidth);

  // Connected stroke blocks + Voronoi nearest-foreground propagation
  const compRaw = new Uint8Array(n);
  const blockCount = computeConnectedComponents(cov, cellSize, cellSize, compRaw);

  const invTwoSpread = 1 / (2 * spreadPx);
  for (let i = 0; i < n; i++) {
    const rNorm = 0.5 + signedDist[i] * invTwoSpread;
    const rByte = rNorm <= 0 ? 0 : rNorm >= 1 ? 255 : Math.round(rNorm * 255);

    // G = 0 at medial skeleton axis, 1 (255) at stroke edge & outside (§3.5.3 item 2)
    let gByte = 255;
    if (dIn[i] > 0) {
      const hw = Math.max(0.85, localHalfWidth[i]);
      const skel = 1.0 - Math.min(1.0, dIn[i] / hw);
      gByte = Math.max(0, Math.min(255, Math.round(skel * 255)));
    }

    // Voronoi flood-fill of component index from nearest foreground pixel
    let bByte = compRaw[i];
    if (bByte === 0) {
      const near = nearestFgIdx[i];
      bByte = compRaw[near] || 128;
    }

    const o = i * 4;
    const py = (i / cellSize) | 0;
    const px = i - py * cellSize;
    const onGutter = px <= 1 || py <= 1 || px >= cellSize - 2 || py >= cellSize - 2;
    rgba[o] = onGutter ? 0 : rByte;
    rgba[o + 1] = onGutter ? 255 : gByte;
    rgba[o + 2] = bByte;
    rgba[o + 3] = onGutter ? 0 : cov[i];
  }

  return { cellSize, fontPx, originX, originY, advanceEm, blockCount, rgba };
}

function nextPowerOfTwo(n: number): number {
  let p = 128;
  while (p < n) p <<= 1;
  return p;
}

/**
 * Packs hero (256x256 = 2x2 tiles) and body (128x128 = 1x1 tile) cells into a single POT RGBA8 atlas
 * strictly bounded <= 16 MB VRAM (§3.5.3 item 5).
 */
export async function buildGlyphAtlasAsync(
  items: GlyphRequestItem[],
  fontFamily: string,
  makeCanvas: Canvas2DFactory,
  yieldIfExceededMs?: number
): Promise<BuiltGlyphAtlas> {
  const t0 = performance.now();

  // Deduplicate & place hero (256) before body (128) for zero-fragmentation 2D grid packing
  const map = new Map<string, GlyphRequestItem>();
  for (const it of items) {
    const key = `${it.tier}:${it.char}`;
    if (!map.has(key)) map.set(key, it);
  }
  const unique = Array.from(map.values()).sort((a, b) => {
    if (a.tier !== b.tier) return a.tier === 'hero' ? -1 : 1;
    return a.char.localeCompare(b.char);
  });

  // Estimate required 92x92 tile count: 1024x1024 holds 11x11 = 121 tiles (5.33 MB w/ mips);
  // 2048x1024 holds 22x11 = 242 tiles (10.67 MB w/ mips, strictly <= 16 MB hard cap, §3.5.3 item 5)
  let tileUnits = 0;
  for (const it of unique) {
    tileUnits += it.tier === 'hero' ? 4 : 1;
  }
  const atlasWidth = tileUnits <= 112 ? 1024 : 2048;
  const cols = Math.floor(atlasWidth / TILE_UNIT); // 11 or 22
  const maxRows = Math.floor(1024 / TILE_UNIT);    // 11 rows -> height <= 1024
  const occupied = new Uint8Array(cols * maxRows);

  const placements: Array<{ item: GlyphRequestItem; gx: number; gy: number; span: number }> = [];
  let maxUsedRow = 1;

  for (const item of unique) {
    const span = item.tier === 'hero' ? 2 : 1;
    let placed = false;
    for (let gy = 0; gy <= maxRows - span && !placed; gy++) {
      for (let gx = 0; gx <= cols - span; gx++) {
        let free = true;
        for (let dy = 0; dy < span && free; dy++) {
          for (let dx = 0; dx < span; dx++) {
            if (occupied[(gy + dy) * cols + (gx + dx)]) {
              free = false;
              break;
            }
          }
        }
        if (free) {
          for (let dy = 0; dy < span; dy++) {
            for (let dx = 0; dx < span; dx++) {
              occupied[(gy + dy) * cols + (gx + dx)] = 1;
            }
          }
          placements.push({ item, gx, gy, span });
          maxUsedRow = Math.max(maxUsedRow, gy + span);
          placed = true;
          break;
        }
      }
    }
  }

  const atlasHeight = Math.min(1024, nextPowerOfTwo(maxUsedRow * TILE_UNIT));
  const pixels = new Uint8Array(atlasWidth * atlasHeight * 4);
  const glyphs: GlyphMetric[] = [];

  let sliceStart = performance.now();
  for (const p of placements) {
    const cell = buildSingleGlyphCell(p.item, fontFamily, makeCanvas);
    const ax = p.gx * TILE_UNIT;
    const ay = p.gy * TILE_UNIT;
    const cs = cell.cellSize;

    // Copy cell rows into atlas buffer (top-down row order; WebGL flipY=false uses direct V coordinates)
    for (let row = 0; row < cs; row++) {
      const srcOff = row * cs * 4;
      const dstOff = ((ay + row) * atlasWidth + ax) * 4;
      pixels.set(cell.rgba.subarray(srcOff, srcOff + cs * 4), dstOff);
    }

    glyphs.push({
      key: `${p.item.tier}:${p.item.char}`,
      char: p.item.char,
      tier: p.item.tier,
      cellSize: cs,
      fontPx: cell.fontPx,
      originX: cell.originX,
      originY: cell.originY,
      advanceEm: cell.advanceEm,
      atlasX: ax,
      atlasY: ay,
      atlasW: cs,
      atlasH: cs,
      blockCount: cell.blockCount,
    });

    // Main-thread fallback time-slice budget (<= 4 ms per frame, §3.5.3 item 2)
    if (yieldIfExceededMs && performance.now() - sliceStart >= yieldIfExceededMs) {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      sliceStart = performance.now();
    }
  }

  return {
    width: atlasWidth,
    height: atlasHeight,
    pixels,
    glyphs,
    elapsedMs: Number((performance.now() - t0).toFixed(2)),
  };
}
