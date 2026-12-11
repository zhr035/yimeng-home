import type { PublicPayload } from './types';

export type RenderTier = 'high' | 'low' | 'static';
export type Active3DTier = 'high' | 'low';

export interface TierBudget {
  tier: Active3DTier;
  isMobile: boolean;
  maxPixels: number;
  msaaSamples: number;
  bloomMips: number;
  shadowWidth: number;
  shadowHeight: number;
  vramLimitMb: number;
  halfResVolume: boolean;
}

export interface TierProbeResult {
  tier: RenderTier;
  forced: boolean;
  isMobile: boolean;
  reason: string;
}

export function detectMobileViewport(): boolean {
  const coarse = Boolean(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
  const touchPts = Number(navigator.maxTouchPoints || 0);
  const narrow = Math.min(window.innerWidth || 9999, window.screen?.width || 9999) <= 600;
  return (touchPts > 0 && coarse) || (touchPts > 0 && narrow);
}

export function probeWebGL2HalfFloat(): boolean {
  try {
    const testCanvas = document.createElement('canvas');
    const gl = testCanvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'default',
    });
    if (!gl) return false;
    const hasHalfFloat = Boolean(
      gl.getExtension('EXT_color_buffer_half_float') || gl.getExtension('EXT_color_buffer_float')
    );
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return hasHalfFloat;
  } catch {
    return false;
  }
}

export function resolveDeviceTier(opts: {
  payload: PublicPayload;
  params: URLSearchParams;
  debugAllowed: boolean;
  webgl2Ok: boolean;
  storedViewMode: 'static' | '3d' | null;
}): TierProbeResult {
  const isMobile = detectMobileViewport();
  const { payload, params, debugAllowed, webgl2Ok, storedViewMode } = opts;

  if (!webgl2Ok) {
    return { tier: 'static', forced: true, isMobile, reason: 'no-webgl2-halffloat' };
  }

  if (debugAllowed) {
    const rawTier = (params.get('tier') || '').trim().toLowerCase();
    if (rawTier === 'high' || rawTier === 'low' || rawTier === 'static') {
      return { tier: rawTier, forced: true, isMobile, reason: `query-override:${rawTier}` };
    }
  }

  if (payload.site.qualityCap === 'static') {
    return { tier: 'static', forced: true, isMobile, reason: 'site-cap-static' };
  }

  const isPreview = params.get('preview') === '1';
  if (!isPreview) {
    if (storedViewMode === 'static') {
      return { tier: 'static', forced: true, isMobile, reason: 'user-pref-static' };
    }
    if (
      storedViewMode !== '3d' &&
      window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      return { tier: 'static', forced: false, isMobile, reason: 'prefers-reduced-motion' };
    }
  }

  if (payload.site.qualityCap === 'low') {
    return { tier: 'low', forced: true, isMobile, reason: 'site-cap-low' };
  }

  // Hardware LOW conditions (§3.3.2)
  const cores = Number(navigator.hardwareConcurrency || 8);
  const devMem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  const dpr = window.devicePixelRatio || 1;
  const shortSidePx = Math.min(window.screen?.width || window.innerWidth, window.screen?.height || window.innerHeight) * dpr;

  if (cores <= 4) {
    return { tier: 'low', forced: false, isMobile, reason: `cores:${cores}` };
  }
  if (typeof devMem === 'number' && devMem <= 4) {
    return { tier: 'low', forced: false, isMobile, reason: `deviceMemory:${devMem}` };
  }
  if (isMobile && shortSidePx < 1000) {
    return { tier: 'low', forced: false, isMobile, reason: `touchShortSidePx:${Math.round(shortSidePx)}` };
  }

  return { tier: 'high', forced: false, isMobile, reason: 'auto-high' };
}

export function getTierBudget(tier: Active3DTier, isMobile: boolean): TierBudget {
  if (tier === 'low') {
    return {
      tier: 'low',
      isMobile,
      maxPixels: 1_000_000, // 1.0 MP
      msaaSamples: 0,
      bloomMips: 4,
      shadowWidth: 1024,
      shadowHeight: 1024,
      vramLimitMb: 110,
      halfResVolume: true,
    };
  }
  if (isMobile) {
    return {
      tier: 'high',
      isMobile: true,
      maxPixels: 1_600_000, // 1.6 MP
      msaaSamples: 0,
      bloomMips: 6,
      shadowWidth: 2048,
      shadowHeight: 1448,
      vramLimitMb: 160,
      halfResVolume: false,
    };
  }
  return {
    tier: 'high',
    isMobile: false,
    maxPixels: 2560 * 1600, // 4.1 MP
    msaaSamples: 4,
    bloomMips: 6,
    shadowWidth: 2048,
    shadowHeight: 1448,
    vramLimitMb: 450,
    halfResVolume: false,
  };
}
