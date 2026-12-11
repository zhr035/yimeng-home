import type * as THREE from 'three';
import type { BakeCache } from './bake-cache';
import type { Active3DTier, RenderTier, TierBudget } from './device-tier';
import type { MasterPostPipeline } from './post-pipeline';
import type { GpuMemoryLedger } from './vram-ledger';

export type {
  ActCopy,
  ActKey,
  BeaconColor,
  BeaconStyle,
  ContactActionType,
  ContactIconType,
  LifeItem,
  PublicContact,
  PublicFriend,
  PublicPayload,
  PublicQuote,
  PublicSite,
  PublicSponsor,
  QualityCap,
} from '../../../shared/contract';

export type DebugViewMode = 0 | 1 | 2 | 3;

export interface FullResTargetPool {
  /** Primary RGBA16F HDR scene target (4x MSAA on Desktop HIGH, 0x on Mobile HIGH & LOW; has depthBuffer). */
  hdrMain: THREE.WebGLRenderTarget;
  /** Single-sample RGBA16F HDR target (no MSAA, no depthBuffer). */
  hdrResolve: THREE.WebGLRenderTarget;
  /** Post-processed LDR target ready for present or transition capture (no MSAA, no depthBuffer). */
  ldrOut: THREE.WebGLRenderTarget;
  /** Outgoing transition snapshot capture target (no MSAA, no depthBuffer). */
  capA: THREE.WebGLRenderTarget;
  /** Incoming transition live capture target (no MSAA, no depthBuffer). */
  capB: THREE.WebGLRenderTarget;
}

export interface EngineContext {
  readonly pipeline: MasterPostPipeline;
  readonly ledger: GpuMemoryLedger;
  readonly bakeCache: BakeCache;
  readonly seed: number;
  readonly debugAllowed: boolean;
  getTier(): Active3DTier;
  getBudget(): TierBudget;
  onQuoteRequestNext?: () => void;
  onAudioCue?: (cue: 'paper' | 'seal' | 'ripple' | 'beaconHover' | 'beaconClick') => void;
  onBeaconHover?: (site: SiteItem | null) => void;
  onBeaconClick?: (site: SiteItem) => void;
}

/**
 * Legacy adapter shape consumed by untouched Act 02 (`scene02-ocean-voyage.ts`).
 * Will be replaced directly by `PublicSite` in work package A2.
 */
export interface SiteItem {
  id: number;
  name: string;
  subtitle: string;
  url: string;
  domainLabel?: string;
  description?: string;
}

export interface PointerState {
  /** Normalized cursor coordinates in [-1, 1] with origin at viewport center. */
  nx: number;
  ny: number;
  /** Screen client pixel coordinates. */
  cx: number;
  cy: number;
  /** True when primary button / touch is active. */
  down: boolean;
  /** True once pointer has entered the viewport. */
  active: boolean;
}

export interface OrigamiAnchorRect {
  /** Center X in 1920x1080 logical coordinates. */
  x: number;
  /** Center Y in 1920x1080 logical coordinates (top-down). */
  y: number;
  /** Target pixel span in 1920x1080 logical coordinates. */
  size: number;
  /** Target Z rotation angle in radians. */
  angle: number;
}

export interface ProjectedAnchor {
  id: number;
  name: string;
  subtitle: string;
  url: string;
  host: string;
  /** Viewport normalized [0, 1] screen X/Y (top-left origin). */
  sx: number;
  sy: number;
  visible: boolean;
  hovered: boolean;
}

export interface SceneRenderState {
  time: number;
  dt: number;
  elapsed: number;
  aspect: number;
  width: number;
  height: number;
  quality: number;
  tier: Active3DTier;
  debugMode: DebugViewMode;
  scaleGrid: boolean;
  pointer: PointerState;
}

export type ActLifecycleState = 'unloaded' | 'loading' | 'warm' | 'active' | 'resident' | 'disposed';

export interface CinemaScene {
  readonly id: string;
  readonly title: string;
  readonly theme: 'light' | 'dark';
  /** World scale class for `?mode=clay&scale=1` grid overlay ('tabletop' = 1m/10cm/1cm, 'world' = 10m/1m). */
  readonly scaleMode?: 'tabletop' | 'world';
  warm(): Promise<void> | void;
  /** Releases scene-owned medium RTs while preserving geometry & materials (`resident` state, §3.3.4). */
  parkResident?(): void;
  onTierChange?(budget: TierBudget): void;
  updatePayload?(data: import('../../../shared/contract').PublicPayload): void;
  resize(width: number, height: number, aspect: number): void;
  onEnter?(): void;
  onPointerMove?(pointer: PointerState): void;
  onPointerDown?(pointer: PointerState): boolean;
  onPointerUp?(): void;
  onHorizontalSwipe?(direction: 'prev' | 'next'): void;
  triggerAction?(action: string, payload?: unknown): void;
  getLandingAnchor?(): OrigamiAnchorRect;
  getProjectedAnchors?(): ProjectedAnchor[];
  getHoveredSiteId?(): number | null;
  setHoveredSiteId?(id: number | null): void;
  getCamera?(): THREE.Camera;
  render(outTarget: THREE.WebGLRenderTarget, state: SceneRenderState): void;
  dispose(): void;
}

export interface TransitionRenderParams {
  A: THREE.WebGLRenderTarget;
  B: THREE.WebGLRenderTarget;
  p: number;
  out: THREE.WebGLRenderTarget | null;
  aspect: number;
  time: number;
  tier?: Active3DTier;
  anchor?: OrigamiAnchorRect;
}

export interface TransitionPlugin {
  readonly name: string;
  readonly dur: number;
  warm(fboA: THREE.WebGLRenderTarget, fboB: THREE.WebGLRenderTarget): void;
  render(params: TransitionRenderParams): void;
  dispose(): void;
}

export type { Active3DTier, RenderTier, TierBudget };

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function quintic(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * x * (x * (x * 6 - 15) + 10);
}

export function quinticOut(t: number): number {
  const u = 1 - clamp(t, 0, 1);
  return 1 - u * u * u * u * u;
}

export function stepSpring(
  pos: number,
  vel: number,
  target: number,
  omega: number,
  dt: number
): [number, number] {
  if (dt <= 0) return [pos, vel];
  const safeDt = Math.min(dt, 0.05);
  const diff = pos - target;
  const exp = Math.exp(-omega * safeDt);
  const nextPos = target + (diff + (vel + omega * diff) * safeDt) * exp;
  const nextVel = (vel - omega * (vel + omega * diff) * safeDt) * exp;
  return [nextPos, nextVel];
}
