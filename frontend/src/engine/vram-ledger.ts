import * as THREE from 'three';

export type VramCategory = 'rt' | 'tex' | 'geo';

export interface VramEntry {
  id: number;
  category: VramCategory;
  label: string;
  bytes: number;
}

export interface VramSummary {
  totalBytes: number;
  totalMb: number;
  rtBytes: number;
  texBytes: number;
  geoBytes: number;
  peakBytes: number;
  peakMb: number;
  entries: VramEntry[];
}

const TRACKED_SYM = Symbol('ym_vram_tracked');

function bytesPerPixel(format: number, type: number): number {
  const isHalf = type === THREE.HalfFloatType;
  const isFloat = type === THREE.FloatType;
  if (format === THREE.RedFormat) {
    return isFloat ? 4 : isHalf ? 2 : 1;
  }
  if (format === THREE.RGFormat) {
    return isFloat ? 8 : isHalf ? 4 : 2;
  }
  // RGBAFormat (or default)
  return isFloat ? 16 : isHalf ? 8 : 4;
}

export function computeRenderTargetBytes(rt: THREE.WebGLRenderTarget): number {
  const w = Math.max(1, rt.width | 0);
  const h = Math.max(1, rt.height | 0);
  const pixels = w * h;
  const bpp = bytesPerPixel(rt.texture.format, rt.texture.type);
  const mipFactor = rt.texture.generateMipmaps ? 4 / 3 : 1;
  const samples = Math.max(0, rt.samples | 0);

  if (samples > 1) {
    // WebGL 2 MSAA FBO holds multisampled renderbuffer + resolved single-sample color texture
    let total = pixels * bpp * samples + Math.round(pixels * bpp * mipFactor);
    if (rt.depthBuffer) {
      total += pixels * 4 * samples;
      if (rt.depthTexture) {
        total += pixels * 4;
      }
    }
    return total;
  }

  let total = Math.round(pixels * bpp * mipFactor);
  if (rt.depthBuffer || rt.depthTexture) {
    total += pixels * 4;
  }
  return total;
}

export function computeTextureBytes(tex: THREE.Texture, explicitBytes?: number): number {
  if (typeof explicitBytes === 'number' && explicitBytes >= 0) {
    return Math.round(explicitBytes * (tex.generateMipmaps ? 4 / 3 : 1));
  }
  const img = tex.image as { width?: number; height?: number; data?: ArrayBufferView } | undefined;
  const mipFactor = tex.generateMipmaps ? 4 / 3 : 1;
  if (img?.data && typeof img.data.byteLength === 'number') {
    return Math.round(img.data.byteLength * mipFactor);
  }
  const w = Math.max(0, Number(img?.width || 0));
  const h = Math.max(0, Number(img?.height || 0));
  if (w > 0 && h > 0) {
    const bpp = bytesPerPixel(tex.format, tex.type);
    return Math.round(w * h * bpp * mipFactor);
  }
  return 0;
}

export function computeGeometryBytes(geo: THREE.BufferGeometry): number {
  let bytes = 0;
  for (const key of Object.keys(geo.attributes)) {
    const attr = geo.attributes[key];
    if (attr && attr.array && typeof attr.array.byteLength === 'number') {
      bytes += attr.array.byteLength;
    }
  }
  if (geo.index && geo.index.array && typeof geo.index.array.byteLength === 'number') {
    bytes += geo.index.array.byteLength;
  }
  return bytes;
}

interface InternalVramEntry extends VramEntry {
  measure: () => number;
}

/**
 * Self-accounting GPU VRAM ledger (§3.3.3).
 * Automatically hooks `.setSize()` and `.dispose()` on tracked resources (including guarding against
 * Three.js `RenderTarget.setSize()` calling `.dispose()` internally) and evaluates live byte getters
 * so accounted VRAM never drifts.
 */
export class GpuMemoryLedger {
  private nextId = 1;
  private readonly entries = new Map<number, InternalVramEntry>();
  private totalBytes = 0;
  private peakBytes = 0;
  private rtBytes = 0;
  private texBytes = 0;
  private geoBytes = 0;

  trackRenderTarget<T extends THREE.WebGLRenderTarget>(rt: T, label: string): T {
    const existingId = (rt as unknown as Record<symbol, number | undefined>)[TRACKED_SYM];
    if (existingId !== undefined) {
      this.recalculate();
      return rt;
    }

    const measure = () => computeRenderTargetBytes(rt);
    const id = this.addEntry('rt', label, measure);
    (rt as unknown as Record<symbol, number | undefined>)[TRACKED_SYM] = id;

    let isResizing = false;
    const origSetSize = rt.setSize.bind(rt);
    rt.setSize = (width: number, height: number, depth?: number) => {
      isResizing = true;
      try {
        origSetSize(width, height, depth);
      } finally {
        isResizing = false;
      }
      this.recalculate();
    };

    const origDispose = rt.dispose.bind(rt);
    rt.dispose = () => {
      if (!isResizing) {
        this.entries.delete(id);
        (rt as unknown as Record<symbol, number | undefined>)[TRACKED_SYM] = undefined;
        this.recalculate();
      }
      origDispose();
    };

    return rt;
  }

  trackTexture<T extends THREE.Texture>(tex: T, label: string, explicitBytes?: number): T {
    const existingId = (tex as unknown as Record<symbol, number | undefined>)[TRACKED_SYM];
    if (existingId !== undefined) {
      this.recalculate();
      return tex;
    }

    const measure = () => computeTextureBytes(tex, explicitBytes);
    const id = this.addEntry('tex', label, measure);
    (tex as unknown as Record<symbol, number | undefined>)[TRACKED_SYM] = id;

    const origDispose = tex.dispose.bind(tex);
    tex.dispose = () => {
      this.entries.delete(id);
      (tex as unknown as Record<symbol, number | undefined>)[TRACKED_SYM] = undefined;
      this.recalculate();
      origDispose();
    };

    return tex;
  }

  trackGeometry<T extends THREE.BufferGeometry>(geo: T, label: string): T {
    const existingId = (geo as unknown as Record<symbol, number | undefined>)[TRACKED_SYM];
    if (existingId !== undefined) {
      this.recalculate();
      return geo;
    }

    const measure = () => computeGeometryBytes(geo);
    const id = this.addEntry('geo', label, measure);
    (geo as unknown as Record<symbol, number | undefined>)[TRACKED_SYM] = id;

    const origDispose = geo.dispose.bind(geo);
    geo.dispose = () => {
      this.entries.delete(id);
      (geo as unknown as Record<symbol, number | undefined>)[TRACKED_SYM] = undefined;
      this.recalculate();
      origDispose();
    };

    return geo;
  }

  refreshGeometry(geo: THREE.BufferGeometry): void {
    const existingId = (geo as unknown as Record<symbol, number | undefined>)[TRACKED_SYM];
    if (existingId !== undefined) {
      this.recalculate();
    }
  }

  reset(): void {
    this.entries.clear();
    this.totalBytes = 0;
    this.rtBytes = 0;
    this.texBytes = 0;
    this.geoBytes = 0;
  }

  getTotalMb(): number {
    this.recalculate();
    return this.totalBytes / (1024 * 1024);
  }

  getSummary(): VramSummary {
    this.recalculate();
    const mb = 1024 * 1024;
    const publicEntries: VramEntry[] = [];
    for (const e of this.entries.values()) {
      publicEntries.push({
        id: e.id,
        category: e.category,
        label: e.label,
        bytes: e.bytes,
      });
    }
    return {
      totalBytes: this.totalBytes,
      totalMb: Number((this.totalBytes / mb).toFixed(2)),
      rtBytes: this.rtBytes,
      texBytes: this.texBytes,
      geoBytes: this.geoBytes,
      peakBytes: this.peakBytes,
      peakMb: Number((this.peakBytes / mb).toFixed(2)),
      entries: publicEntries,
    };
  }

  private addEntry(category: VramCategory, label: string, measure: () => number): number {
    const id = this.nextId++;
    const safeBytes = Math.max(0, Math.round(measure()));
    this.entries.set(id, { id, category, label, bytes: safeBytes, measure });
    this.recalculate();
    return id;
  }

  private recalculate(): void {
    let rt = 0;
    let tex = 0;
    let geo = 0;
    for (const entry of this.entries.values()) {
      const b = Math.max(0, Math.round(entry.measure()));
      entry.bytes = b;
      if (entry.category === 'rt') rt += b;
      else if (entry.category === 'tex') tex += b;
      else geo += b;
    }
    this.rtBytes = rt;
    this.texBytes = tex;
    this.geoBytes = geo;
    this.totalBytes = rt + tex + geo;
    if (this.totalBytes > this.peakBytes) {
      this.peakBytes = this.totalBytes;
    }
  }
}
