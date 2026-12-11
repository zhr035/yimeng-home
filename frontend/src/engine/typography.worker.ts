import { buildGlyphAtlasAsync, type GlyphRequestItem } from './typography-algos';

export interface WorkerAtlasRequest {
  id: number;
  fontUrl: string;
  fontFamily: string;
  items: GlyphRequestItem[];
}

export interface WorkerAtlasResponse {
  id: number;
  ok: boolean;
  error?: string;
  width?: number;
  height?: number;
  pixelsBuffer?: ArrayBuffer;
  glyphs?: import('./typography-algos').GlyphMetric[];
  elapsedMs?: number;
}

let loadedFontUrl = '';

async function ensureWorkerFont(fontFamily: string, fontUrl: string): Promise<void> {
  if (!fontUrl || loadedFontUrl === fontUrl) return;
  const workerFonts = (self as unknown as { fonts?: { add: (f: FontFace) => void } }).fonts;
  if (!workerFonts || typeof FontFace === 'undefined') {
    throw new Error('Worker FontFace unsupported');
  }
  const absUrl = fontUrl.startsWith('http') ? fontUrl : `${self.location.origin}${fontUrl}`;
  const face = new FontFace(fontFamily, `url("${absUrl}")`, {
    weight: '300 400',
    style: 'normal',
  });
  const loaded = await face.load();
  workerFonts.add(loaded);
  loadedFontUrl = fontUrl;
}

const canvasPool = new Map<
  number,
  { canvas: OffscreenCanvas; ctx: OffscreenCanvasRenderingContext2D }
>();

function getOffscreen2D(size: number) {
  let entry = canvasPool.get(size);
  if (!entry) {
    if (typeof OffscreenCanvas === 'undefined') {
      throw new Error('OffscreenCanvas unsupported');
    }
    const canvas = new OffscreenCanvas(size, size);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('OffscreenCanvas 2D context unavailable');
    entry = { canvas, ctx };
    canvasPool.set(size, entry);
  }
  return entry;
}

self.addEventListener('message', async (ev: MessageEvent<WorkerAtlasRequest>) => {
  const req = ev.data;
  if (!req || typeof req.id !== 'number') return;

  try {
    await ensureWorkerFont(req.fontFamily, req.fontUrl);
    const built = await buildGlyphAtlasAsync(req.items, req.fontFamily, (w) => getOffscreen2D(w));
    const buf = built.pixels.buffer as ArrayBuffer;
    const resp: WorkerAtlasResponse = {
      id: req.id,
      ok: true,
      width: built.width,
      height: built.height,
      pixelsBuffer: buf,
      glyphs: built.glyphs,
      elapsedMs: built.elapsedMs,
    };
    (self as unknown as Worker).postMessage(resp, [buf]);
  } catch (err) {
    const resp: WorkerAtlasResponse = {
      id: req.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
    (self as unknown as Worker).postMessage(resp);
  }
});
