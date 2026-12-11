import * as THREE from 'three';
import { getTierBudget, type Active3DTier, type TierBudget } from './device-tier';
import type { DebugViewMode, FullResTargetPool } from './types';
import { GpuMemoryLedger } from './vram-ledger';

export type ToneMode = 'agx' | 'aces' | 'neutral' | 'none';

export interface MasterPostParams {
  exposure?: number;
  bloom?: number;
  threshold?: number;
  knee?: number;
  radius?: number;
  halation?: number;
  tone?: ToneMode;
  contrast?: number;
  saturation?: number;
  vignette?: number;
  grain?: number;
  ca?: number;
  lift?: [number, number, number];
  gain?: [number, number, number];
  fade?: number;
  fadeColor?: [number, number, number];
  time?: number;
  debugMode?: DebugViewMode;
  diagTexture?: THREE.Texture | null;
  /** Optional scene-space / screen-space overlay callback rendered into `hdrSource` right before bloom/tonemap. */
  beforePostHook?: () => void;
}

const MAX_BLOOM_MIPS = 6;
export const QUALITY_LADDER = [1.0, 0.84, 0.70, 0.58] as const;
const SNAPSHOT_W = 256;
const SNAPSHOT_H = 144;

const FULLSCREEN_VERT = /* glsl */ `
precision highp float;
in vec3 position;
out vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

// 6-Mip CoD:AW 13-Tap Downsample (Jimenez 2014): per-tap [0,400] clamp + Mip-0 threshold & 0.12 luma compression
const DOWNSAMPLE_FRAG = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D tSource;
uniform vec2 uTexel;
uniform float uThreshold;
uniform float uFirst;

vec3 sampleTap(vec2 d) {
  vec2 uv = clamp(vUv + d * uTexel, vec2(0.0005), vec2(0.9995));
  vec3 c = min(max(texture(tSource, uv).rgb, vec3(0.0)), vec3(400.0));
  if (uFirst > 0.5) {
    float l = max(c.r, max(c.g, c.b));
    float k = max(0.0, l - uThreshold) / max(l, 1e-4);
    c *= k;
    c /= 1.0 + dot(c, vec3(0.2126, 0.7152, 0.0722)) * 0.12;
  }
  return c;
}

void main() {
  vec3 c = sampleTap(vec2(0.0, 0.0)) * 0.125;
  c += (sampleTap(vec2(-1.0, -1.0)) + sampleTap(vec2(1.0, -1.0)) + sampleTap(vec2(-1.0, 1.0)) + sampleTap(vec2(1.0, 1.0))) * 0.125;
  c += (sampleTap(vec2(-2.0,  0.0)) + sampleTap(vec2(2.0,  0.0)) + sampleTap(vec2( 0.0,-2.0)) + sampleTap(vec2(0.0, 2.0))) * 0.0625;
  c += (sampleTap(vec2(-2.0, -2.0)) + sampleTap(vec2(2.0, -2.0)) + sampleTap(vec2(-2.0, 2.0)) + sampleTap(vec2(2.0, 2.0))) * 0.03125;
  fragColor = vec4(c, 1.0);
}
`;

const UPSAMPLE_FRAG = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D tLowMip;
uniform sampler2D tHighMip;
uniform vec2 uLowTexel;
uniform float uRadius;

void main() {
  vec3 c = vec3(0.0);
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      float w = (x == 0 ? 2.0 : 1.0) * (y == 0 ? 2.0 : 1.0);
      vec2 uv = clamp(vUv + vec2(float(x), float(y)) * uLowTexel, vec2(0.0005), vec2(0.9995));
      c += w * texture(tLowMip, uv).rgb;
    }
  }
  fragColor = vec4(texture(tHighMip, vUv).rgb + (c / 16.0) * uRadius, 1.0);
}
`;

const COMPOSITE_FRAG = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D tHdr;
uniform sampler2D tBloom;
uniform sampler2D tDiag;
uniform vec2 uRes;
uniform float uTime;
uniform float uExposure;
uniform float uBloomScale;
uniform float uToneMode;
uniform float uContrast;
uniform float uSaturation;
uniform float uVignette;
uniform float uGrain;
uniform float uCA;
uniform float uHalation;
uniform float uFade;
uniform vec3 uLift;
uniform vec3 uGain;
uniform vec3 uFadeColor;
uniform int uDebugMode;

float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

vec3 srgbToLinear(vec3 c) {
  c = max(c, vec3(0.0));
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c));
}

vec3 toSrgb(vec3 c) {
  c = max(c, vec3(0.0));
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
}

float hashH13(vec3 p3) {
  p3 = fract(p3 * 0.1031);
  p3 += dot(p3, p3.zyx + 31.32);
  return fract((p3.x + p3.y) * p3.z);
}

// Troy Sobotka / Wrensch AgX 6th-Order Log-Polynomial
vec3 tonemapAgX(vec3 v) {
  const mat3 M = mat3(
    0.842479062253094,  0.0423282422610123, 0.0423756549057051,
    0.0784335999999992, 0.878468636469772,  0.0784336,
    0.0792237451477643, 0.0791661274605434, 0.879142973793104
  );
  const mat3 I = mat3(
     1.19687900512017,  -0.0528968517574562, -0.0529716355144438,
    -0.0980208811401368, 1.15190312990417,   -0.0980434501171241,
    -0.0990297440797205, -0.0989611768448433,  1.15107367264116
  );
  v = M * max(v, vec3(0.0));
  v = clamp(log2(max(v, vec3(1e-10))), -12.47393, 4.026069);
  v = (v + 12.47393) / (4.026069 + 12.47393);
  vec3 x2 = v * v;
  vec3 x4 = x2 * x2;
  v = 15.5 * x4 * x2 - 40.14 * x4 * v + 31.96 * x4 - 6.868 * x2 * v + 0.4298 * x2 + 0.1191 * v - 0.00232;
  return srgbToLinear(max(I * v, vec3(0.0)));
}

vec3 tonemapACES(vec3 c) {
  c = max(c, vec3(0.0)) * mat3(
    0.59719, 0.35458, 0.04823,
    0.07600, 0.90834, 0.01566,
    0.02840, 0.13383, 0.83777
  );
  c = (c * (c + 0.0245786) - 0.000090537) / (c * (0.983729 * c + 0.4329510) + 0.238081);
  c = c * mat3(
     1.60475, -0.53108, -0.07367,
    -0.10208,  1.10813, -0.00605,
    -0.00327, -0.07276,  1.07602
  );
  return clamp(c, 0.0, 1.0);
}

vec3 tonemapNeutral(vec3 c) {
  c = max(c, vec3(0.0));
  float x = min(c.r, min(c.g, c.b));
  c -= (x < 0.08) ? (x - 6.25 * x * x) : 0.04;
  float peak = max(c.r, max(c.g, c.b));
  if (peak < 0.76) return c;
  const float d = 0.24;
  float newPeak = 1.0 - d * d / (peak + d - 0.76);
  c *= newPeak / peak;
  float g = 1.0 - 1.0 / (0.15 * (peak - newPeak) + 1.0);
  return mix(c, vec3(newPeak), g);
}

vec3 debugHeat(float t) {
  t = clamp(t, 0.0, 1.0);
  return clamp(vec3(1.5 * t, 1.5 * (1.0 - abs(2.0 * t - 1.0)), 1.5 * (1.0 - t)), 0.0, 1.0);
}

void main() {
  vec2 d = vUv - 0.5;
  vec3 c;
  if (uCA > 0.0 && uDebugMode == 0) {
    vec2 k = d * dot(d, d) * uCA;
    c = vec3(texture(tHdr, vUv - k).r, texture(tHdr, vUv).g, texture(tHdr, vUv + k).b);
  } else {
    c = texture(tHdr, vUv).rgb;
  }
  c = max(c, vec3(0.0));

  if (uDebugMode == 2) {
    // Raw World Normals bypass bloom, AgX, grade, vignette, grain, sRGB
    vec3 nrm = texture(tDiag, vUv).rgb;
    vec3 outN = dot(nrm, nrm) > 1e-5 ? nrm : c;
    fragColor = vec4(clamp(outN, 0.0, 1.0), 1.0);
    return;
  }

  if (uDebugMode == 3) {
    float a = texture(tDiag, vUv).a;
    float m = a > 0.0001 ? a : clamp(log2(1.0 + luma(c) * uExposure) / 4.0, 0.0, 1.0);
    fragColor = vec4(debugHeat(m), 1.0);
    return;
  }

  if (uDebugMode == 1) {
    // Pure linear clay lighting & shadow audit (AgX + sRGB only, zero bloom/grade/grain)
    fragColor = vec4(clamp(toSrgb(tonemapAgX(c * uExposure)), 0.0, 1.0), 1.0);
    return;
  }

  vec3 b = texture(tBloom, vUv).rgb;
  c += b * uBloomScale * vec3(1.0 + uHalation * 0.35, 1.0, 1.0 - uHalation * 0.35);
  c *= uExposure;

  if (uToneMode > 2.5) c = tonemapNeutral(c);
  else if (uToneMode > 1.5) c = tonemapACES(c);
  else if (uToneMode > 0.5) c = tonemapAgX(c);

  c = toSrgb(c);
  c = (c - 0.5) * uContrast + 0.5;
  c = mix(vec3(luma(c)), c, uSaturation);
  c = c * uGain + uLift * (1.0 - c);
  c *= 1.0 - uVignette * smoothstep(0.25, 1.05, length(d * vec2(uRes.x / max(uRes.y, 1.0), 1.0) * 1.1));
  c = mix(c, uFadeColor, uFade);

  if (uGrain > 0.0) {
    float n = hashH13(vec3(gl_FragCoord.xy, fract(uTime * 7.3) * 97.0));
    c += (n - 0.5) * uGrain * (1.0 - abs(luma(c) - 0.5));
  }
  fragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}
`;

const PRESENT_FRAG = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D tLdr;
uniform float uTime;
uniform float uBlack;

float hashH13(vec3 p3) {
  p3 = fract(p3 * 0.1031);
  p3 += dot(p3, p3.zyx + 31.32);
  return fract((p3.x + p3.y) * p3.z);
}

void main() {
  vec3 c = texture(tLdr, vUv).rgb * (1.0 - uBlack);
  float phase = fract(uTime) * 61.0;
  float n = hashH13(vec3(gl_FragCoord.xy, phase))
          + hashH13(vec3(gl_FragCoord.xy, phase + 7.0))
          - 1.0;
  vec3 d = c + n * (1.0 / 255.0);
  fragColor = vec4(all(greaterThan(c, vec3(0.9985))) ? vec3(1.0) : clamp(d, 0.0, 1.0), 1.0);
}
`;

const SNAPSHOT_BLIT_FRAG = /* glsl */ `
precision highp float;
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D tSrc;
void main() {
  fragColor = vec4(clamp(texture(tSrc, vUv).rgb, 0.0, 1.0), 1.0);
}
`;

export interface MasterPostPipelineOptions {
  preserveDrawingBuffer?: boolean;
  tier?: Active3DTier;
  tierForced?: boolean;
  isMobile?: boolean;
  ledger?: GpuMemoryLedger;
}

export class MasterPostPipeline {
  readonly renderer: THREE.WebGLRenderer;
  readonly gl: WebGL2RenderingContext;
  readonly fboType: THREE.TextureDataType;
  readonly ledger: GpuMemoryLedger;
  readonly pool: FullResTargetPool;

  budget: TierBudget;
  tierForced: boolean;
  width = 2;
  height = 2;
  backWidth = 2;
  backHeight = 2;
  aspect = 16 / 9;
  qualityScale = 1.0;
  beforePostHook: (() => void) | null = null;
  afterPostHook: ((outTarget: THREE.WebGLRenderTarget | null) => void) | null = null;

  private readonly downMips: THREE.WebGLRenderTarget[] = [];
  private readonly upMips: THREE.WebGLRenderTarget[] = [];
  private readonly thumbFbo: THREE.WebGLRenderTarget;
  private readonly thumbPixels = new Uint8Array(SNAPSHOT_W * SNAPSHOT_H * 4);
  private thumbCanvas: HTMLCanvasElement | null = null;
  private readonly triGeo: THREE.BufferGeometry;
  private readonly orthoCam: THREE.OrthographicCamera;
  private readonly downPass: { scene: THREE.Scene; mat: THREE.RawShaderMaterial };
  private readonly upPass: { scene: THREE.Scene; mat: THREE.RawShaderMaterial };
  private readonly compPass: { scene: THREE.Scene; mat: THREE.RawShaderMaterial };
  private readonly presentPass: { scene: THREE.Scene; mat: THREE.RawShaderMaterial };
  private readonly snapshotPass: { scene: THREE.Scene; mat: THREE.RawShaderMaterial };
  private readonly fallbackBlackTex: THREE.DataTexture;

  private emaFrameMs = 16.0;
  private accumWindowMs = 0;
  private goodFrameMs = 0;
  private downshiftStrikes = [0, 0, 0, 0];
  private lowestStepFailureStrikes = 0;

  constructor(canvas: HTMLCanvasElement, options: MasterPostPipelineOptions = {}) {
    this.ledger = options.ledger ?? new GpuMemoryLedger();
    this.tierForced = Boolean(options.tierForced);
    this.budget = getTierBudget(options.tier ?? 'high', Boolean(options.isMobile));

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      alpha: false,
      stencil: false,
      depth: true,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: options.preserveDrawingBuffer ?? false,
    });
    this.renderer.autoClear = false;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.debug.checkShaderErrors = true;
    this.renderer.info.autoReset = false;

    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    this.gl = gl;
    const hasFloat = Boolean(
      gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float')
    );
    gl.getExtension('OES_texture_float_linear');
    this.fboType = hasFloat ? THREE.HalfFloatType : THREE.UnsignedByteType;

    this.triGeo = this.ledger.trackGeometry(new THREE.BufferGeometry(), 'post:fullscreen-tri');
    this.triGeo.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3)
    );
    this.ledger.refreshGeometry(this.triGeo);
    this.orthoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    this.fallbackBlackTex = this.ledger.trackTexture(
      new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, THREE.RGBAFormat),
      'post:fallback-black'
    );
    this.fallbackBlackTex.needsUpdate = true;

    this.pool = {
      hdrMain: this.createHdrMainTarget(2, 2),
      hdrResolve: this.makeColorTarget(2, 2, 'pool:hdrResolve'),
      ldrOut: this.makeColorTarget(2, 2, 'pool:ldrOut'),
      capA: this.makeColorTarget(2, 2, 'pool:capA'),
      capB: this.makeColorTarget(2, 2, 'pool:capB'),
    };

    this.rebuildBloomMips();

    this.thumbFbo = this.ledger.trackRenderTarget(
      new THREE.WebGLRenderTarget(SNAPSHOT_W, SNAPSHOT_H, {
        type: THREE.UnsignedByteType,
        format: THREE.RGBAFormat,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: false,
        stencilBuffer: false,
      }),
      'post:overview-thumb-256x144'
    );

    this.downPass = this.makePass(DOWNSAMPLE_FRAG, {
      tSource: { value: null },
      uTexel: { value: new THREE.Vector2() },
      uThreshold: { value: 1.0 },
      uFirst: { value: 1.0 },
    });

    this.upPass = this.makePass(UPSAMPLE_FRAG, {
      tLowMip: { value: null },
      tHighMip: { value: null },
      uLowTexel: { value: new THREE.Vector2() },
      uRadius: { value: 0.85 },
    });

    this.compPass = this.makePass(COMPOSITE_FRAG, {
      tHdr: { value: null },
      tBloom: { value: this.fallbackBlackTex },
      tDiag: { value: this.fallbackBlackTex },
      uRes: { value: new THREE.Vector2(2, 2) },
      uTime: { value: 0 },
      uExposure: { value: 1.0 },
      uBloomScale: { value: 0 },
      uToneMode: { value: 1.0 },
      uContrast: { value: 1.0 },
      uSaturation: { value: 1.0 },
      uVignette: { value: 0.0 },
      uGrain: { value: 0.0 },
      uCA: { value: 0.0 },
      uHalation: { value: 0.0 },
      uFade: { value: 0.0 },
      uLift: { value: new THREE.Vector3(0, 0, 0) },
      uGain: { value: new THREE.Vector3(1, 1, 1) },
      uFadeColor: { value: new THREE.Vector3(0, 0, 0) },
      uDebugMode: { value: 0 },
    });

    this.presentPass = this.makePass(PRESENT_FRAG, {
      tLdr: { value: null },
      uTime: { value: 0 },
      uBlack: { value: 0 },
    });

    this.snapshotPass = this.makePass(SNAPSHOT_BLIT_FRAG, {
      tSrc: { value: null },
    });

    this.resize(canvas.clientWidth || window.innerWidth, canvas.clientHeight || window.innerHeight);
  }

  /** Backward-compatible aliases pointing directly into the unified 5-target pool. */
  get msaaHdrFbo(): THREE.WebGLRenderTarget {
    return this.pool.hdrMain;
  }
  get singleHdrFbo(): THREE.WebGLRenderTarget {
    return this.pool.hdrResolve;
  }
  get postLdrFbo(): THREE.WebGLRenderTarget {
    return this.pool.ldrOut;
  }

  private createHdrMainTarget(w: number, h: number): THREE.WebGLRenderTarget {
    const capSamples = Math.min(4, this.renderer.capabilities.maxSamples || 0);
    const samples = this.budget.msaaSamples > 0 ? Math.min(this.budget.msaaSamples, capSamples) : 0;
    return this.ledger.trackRenderTarget(
      new THREE.WebGLRenderTarget(w, h, {
        samples,
        type: this.fboType,
        format: THREE.RGBAFormat,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        wrapS: THREE.ClampToEdgeWrapping,
        wrapT: THREE.ClampToEdgeWrapping,
        depthBuffer: true,
        stencilBuffer: false,
      }),
      `pool:hdrMain(msaa=${samples})`
    );
  }

  private makeColorTarget(w: number, h: number, label: string): THREE.WebGLRenderTarget {
    return this.ledger.trackRenderTarget(
      new THREE.WebGLRenderTarget(w, h, {
        type: this.fboType,
        format: THREE.RGBAFormat,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        wrapS: THREE.ClampToEdgeWrapping,
        wrapT: THREE.ClampToEdgeWrapping,
        depthBuffer: false,
        stencilBuffer: false,
      }),
      label
    );
  }

  private rebuildBloomMips(): void {
    for (const rt of this.downMips) rt.dispose();
    for (const rt of this.upMips) rt.dispose();
    this.downMips.length = 0;
    this.upMips.length = 0;
    const mipCount = Math.min(MAX_BLOOM_MIPS, Math.max(2, this.budget.bloomMips));
    for (let i = 0; i < mipCount; i++) {
      this.downMips.push(this.makeColorTarget(2, 2, `post:bloom-down-${i}`));
      this.upMips.push(this.makeColorTarget(2, 2, `post:bloom-up-${i}`));
    }
  }

  private makePass(fragmentShader: string, uniforms: Record<string, THREE.IUniform>) {
    const mat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: FULLSCREEN_VERT,
      fragmentShader,
      uniforms,
      side: THREE.FrontSide,
      depthTest: false,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(this.triGeo, mat);
    mesh.frustumCulled = false;
    const scene = new THREE.Scene();
    scene.matrixWorldAutoUpdate = false;
    scene.add(mesh);
    return { scene, mat };
  }

  /**
   * Switches between HIGH and LOW render tiers at runtime without reloading the page (§3.3.2).
   */
  setTier(nextTier: Active3DTier, isMobile = this.budget.isMobile): void {
    const nextBudget = getTierBudget(nextTier, isMobile);
    const msaaChanged = nextBudget.msaaSamples !== this.budget.msaaSamples;
    const mipsChanged = nextBudget.bloomMips !== this.budget.bloomMips;
    this.budget = nextBudget;
    this.qualityScale = 1.0;
    this.downshiftStrikes = [0, 0, 0, 0];
    this.lowestStepFailureStrikes = 0;
    this.accumWindowMs = 0;
    this.goodFrameMs = 0;
    this.emaFrameMs = 16.0;

    if (msaaChanged) {
      this.pool.hdrMain.dispose();
      this.pool.hdrMain = this.createHdrMainTarget(this.width, this.height);
    }
    if (mipsChanged) {
      this.rebuildBloomMips();
    }

    const canvas = this.renderer.domElement;
    this.resize(
      canvas.clientWidth || window.innerWidth,
      canvas.clientHeight || window.innerHeight,
      window.devicePixelRatio || 1
    );
  }

  resize(cssWidth: number, cssHeight: number, dpr = window.devicePixelRatio || 1): void {
    const maxDpr = this.budget.isMobile ? 3 : 2;
    const clampedDpr = Math.min(dpr, maxDpr);
    let backW = Math.max(2, cssWidth * clampedDpr);
    let backH = Math.max(2, cssHeight * clampedDpr);
    const areaScale = Math.min(1, Math.sqrt(this.budget.maxPixels / Math.max(1, backW * backH)));
    backW = Math.max(2, Math.round(backW * areaScale));
    backH = Math.max(2, Math.round(backH * areaScale));

    this.backWidth = backW;
    this.backHeight = backH;
    this.width = Math.max(2, Math.round(backW * this.qualityScale));
    this.height = Math.max(2, Math.round(backH * this.qualityScale));
    this.aspect = this.width / this.height;

    this.renderer.setPixelRatio(1);
    this.renderer.setSize(backW, backH, false);

    this.pool.hdrMain.setSize(this.width, this.height);
    this.pool.hdrResolve.setSize(this.width, this.height);
    this.pool.ldrOut.setSize(this.width, this.height);
    this.pool.capA.setSize(this.width, this.height);
    this.pool.capB.setSize(this.width, this.height);

    for (let i = 0; i < this.downMips.length; i++) {
      const scale = 1 / (2 << i);
      const mw = Math.max(1, Math.round(this.width * scale));
      const mh = Math.max(1, Math.round(this.height * scale));
      this.downMips[i].setSize(mw, mh);
      this.upMips[i].setSize(mw, mh);
    }
  }

  updateAdaptiveQuality(
    rawFrameMs: number,
    inTransition = false
  ): { resized: boolean; downgradedToLow: boolean } {
    if (document.hidden || rawFrameMs <= 0 || rawFrameMs > 200) {
      return { resized: false, downgradedToLow: false };
    }
    this.emaFrameMs = this.emaFrameMs * 0.94 + rawFrameMs * 0.06;
    this.accumWindowMs += rawFrameMs;
    this.goodFrameMs =
      rawFrameMs < 18.5
        ? this.goodFrameMs + rawFrameMs
        : Math.max(0, this.goodFrameMs - rawFrameMs * 12);

    const idx = QUALITY_LADDER.indexOf(this.qualityScale as (typeof QUALITY_LADDER)[number]);
    if (this.emaFrameMs > 22 && this.accumWindowMs > 1200 && idx >= 0) {
      if (idx < QUALITY_LADDER.length - 1) {
        this.downshiftStrikes[idx]++;
        this.qualityScale = QUALITY_LADDER[idx + 1];
        this.lowestStepFailureStrikes = 0;
        this.accumWindowMs = 0;
        this.goodFrameMs = 0;
        this.emaFrameMs = 14;
        const canvas = this.renderer.domElement;
        this.resize(canvas.clientWidth || window.innerWidth, canvas.clientHeight || window.innerHeight);
        return { resized: true, downgradedToLow: false };
      }

      // Already at lowest QUALITY_LADDER step: 3 consecutive failures -> runtime HIGH -> LOW downgrade (§3.3.2)
      if (this.budget.tier === 'high' && !this.tierForced) {
        this.lowestStepFailureStrikes += 1;
        this.accumWindowMs = 0;
        this.goodFrameMs = 0;
        if (this.lowestStepFailureStrikes >= 3) {
          this.setTier('low', this.budget.isMobile);
          return { resized: true, downgradedToLow: true };
        }
      }
    }

    if (
      idx > 0 &&
      this.goodFrameMs > 5000 &&
      this.accumWindowMs > 6000 &&
      this.downshiftStrikes[idx - 1] < 3 &&
      !inTransition
    ) {
      this.qualityScale = QUALITY_LADDER[idx - 1];
      this.lowestStepFailureStrikes = 0;
      this.accumWindowMs = 0;
      this.goodFrameMs = 0;
      const canvas = this.renderer.domElement;
      this.resize(canvas.clientWidth || window.innerWidth, canvas.clientHeight || window.innerHeight);
      return { resized: true, downgradedToLow: false };
    }
    return { resized: false, downgradedToLow: false };
  }

  post(
    hdrSource: THREE.WebGLRenderTarget,
    outTarget: THREE.WebGLRenderTarget | null = this.pool.ldrOut,
    params: MasterPostParams = {}
  ): void {
    const hook = params.beforePostHook ?? this.beforePostHook;
    if (hook) {
      this.renderer.setRenderTarget(hdrSource);
      hook();
    }

    const {
      exposure = 1.0,
      bloom = 0.24,
      threshold = 1.0,
      radius = 0.85,
      halation = 0.42,
      tone = 'agx',
      contrast = 1.04,
      saturation = 1.04,
      vignette = 0.14,
      grain = 0.020,
      ca = 0.0,
      lift = [0, 0, 0],
      gain = [1, 1, 1],
      fade = 0.0,
      fadeColor = [0, 0, 0],
      time = 0.0,
      debugMode = 0,
      diagTexture = null,
    } = params;

    const mipCount = this.downMips.length;
    const useBloom = bloom > 0.0 && debugMode === 0 && mipCount >= 2;
    if (useBloom) {
      let src = hdrSource;
      const du = this.downPass.mat.uniforms;
      for (let i = 0; i < mipCount; i++) {
        du.tSource.value = src.texture;
        du.uTexel.value.set(1 / src.width, 1 / src.height);
        du.uFirst.value = i === 0 ? 1.0 : 0.0;
        du.uThreshold.value = threshold;
        this.renderer.setRenderTarget(this.downMips[i]);
        this.renderer.render(this.downPass.scene, this.orthoCam);
        src = this.downMips[i];
      }

      let low = this.downMips[mipCount - 1];
      const uu = this.upPass.mat.uniforms;
      for (let i = mipCount - 2; i >= 0; i--) {
        uu.tLowMip.value = low.texture;
        uu.tHighMip.value = this.downMips[i].texture;
        uu.uLowTexel.value.set(1 / low.width, 1 / low.height);
        uu.uRadius.value = radius;
        this.renderer.setRenderTarget(this.upMips[i]);
        this.renderer.render(this.upPass.scene, this.orthoCam);
        low = this.upMips[i];
      }
    }

    const cu = this.compPass.mat.uniforms;
    cu.tHdr.value = hdrSource.texture;
    cu.tBloom.value = useBloom ? this.upMips[0].texture : this.fallbackBlackTex;
    cu.tDiag.value = diagTexture ?? this.fallbackBlackTex;
    cu.uRes.value.set(outTarget ? outTarget.width : this.width, outTarget ? outTarget.height : this.height);
    cu.uTime.value = time;
    cu.uExposure.value = exposure;
    cu.uBloomScale.value = useBloom ? (bloom / mipCount) * 1.6 : 0.0;
    cu.uToneMode.value = tone === 'neutral' ? 3.0 : tone === 'aces' ? 2.0 : tone === 'agx' ? 1.0 : 0.0;
    cu.uContrast.value = contrast;
    cu.uSaturation.value = saturation;
    cu.uVignette.value = vignette;
    cu.uGrain.value = grain;
    cu.uCA.value = ca;
    cu.uHalation.value = halation;
    cu.uFade.value = fade;
    cu.uLift.value.set(lift[0], lift[1], lift[2]);
    cu.uGain.value.set(gain[0], gain[1], gain[2]);
    cu.uFadeColor.value.set(fadeColor[0], fadeColor[1], fadeColor[2]);
    cu.uDebugMode.value = debugMode;

    this.renderer.setRenderTarget(outTarget);
    this.renderer.render(this.compPass.scene, this.orthoCam);

    if (this.afterPostHook) {
      this.renderer.setRenderTarget(outTarget);
      this.afterPostHook(outTarget);
    }
  }

  present(ldrSource: THREE.WebGLRenderTarget = this.pool.ldrOut, time = 0.0, blackFade = 0.0): void {
    const pu = this.presentPass.mat.uniforms;
    pu.tLdr.value = ldrSource.texture;
    pu.uTime.value = time;
    pu.uBlack.value = blackFade;
    this.renderer.setRenderTarget(null);
    this.renderer.render(this.presentPass.scene, this.orthoCam);
  }

  /**
   * Captures a lightweight 256x144 static snapshot of an LDR target for the `O` key Act Overview (§5.3).
   */
  captureActSnapshot(ldrSource: THREE.WebGLRenderTarget = this.pool.ldrOut): string {
    const prevTarget = this.renderer.getRenderTarget();
    this.snapshotPass.mat.uniforms.tSrc.value = ldrSource.texture;
    this.renderer.setRenderTarget(this.thumbFbo);
    this.renderer.render(this.snapshotPass.scene, this.orthoCam);
    this.renderer.readRenderTargetPixels(this.thumbFbo, 0, 0, SNAPSHOT_W, SNAPSHOT_H, this.thumbPixels);
    this.renderer.setRenderTarget(prevTarget);

    if (!this.thumbCanvas) {
      this.thumbCanvas = document.createElement('canvas');
      this.thumbCanvas.width = SNAPSHOT_W;
      this.thumbCanvas.height = SNAPSHOT_H;
    }
    const ctx = this.thumbCanvas.getContext('2d');
    if (!ctx) return '';
    const imgData = ctx.createImageData(SNAPSHOT_W, SNAPSHOT_H);
    const dst = imgData.data;
    const rowBytes = SNAPSHOT_W * 4;
    for (let y = 0; y < SNAPSHOT_H; y++) {
      const srcOff = (SNAPSHOT_H - 1 - y) * rowBytes;
      const dstOff = y * rowBytes;
      dst.set(this.thumbPixels.subarray(srcOff, srcOff + rowBytes), dstOff);
    }
    ctx.putImageData(imgData, 0, 0);
    return this.thumbCanvas.toDataURL('image/jpeg', 0.86);
  }

  async warm(
    scene?: THREE.Scene,
    camera?: THREE.Camera,
    target: THREE.WebGLRenderTarget = this.pool.hdrMain
  ): Promise<void> {
    if (scene && camera) {
      this.renderer.setRenderTarget(target);
      await this.renderer.compileAsync(scene, camera);
    }
    this.renderer.setRenderTarget(this.pool.hdrMain);
    this.renderer.clear(true, true, false);
    this.post(this.pool.hdrMain, this.pool.ldrOut, { bloom: 0.25, time: 0, beforePostHook: () => {} });
    this.post(this.pool.hdrResolve, this.pool.ldrOut, { bloom: 0.25, time: 0, beforePostHook: () => {} });
    this.present(this.pool.ldrOut, 0, 0);
    this.gl.finish();
  }

  dispose(): void {
    this.pool.hdrMain.dispose();
    this.pool.hdrResolve.dispose();
    this.pool.ldrOut.dispose();
    this.pool.capA.dispose();
    this.pool.capB.dispose();
    this.thumbFbo.dispose();
    for (const rt of this.downMips) rt.dispose();
    for (const rt of this.upMips) rt.dispose();
    this.downPass.mat.dispose();
    this.upPass.mat.dispose();
    this.compPass.mat.dispose();
    this.presentPass.mat.dispose();
    this.snapshotPass.mat.dispose();
    this.triGeo.dispose();
    this.fallbackBlackTex.dispose();
    this.renderer.dispose();
  }
}
