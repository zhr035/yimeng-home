import * as THREE from 'three';
import type { GpuMemoryLedger } from '../../engine/vram-ledger';

const TAU = Math.PI * 2;
const GRAVITY = 9.81;

interface WaveComponent {
  kx: number;
  kz: number;
  k: number;
  amp: number;
  omega: number;
  phase0: number;
}

function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) | 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function buildPeriodicWaveTrain(
  seed: number,
  count: number,
  domainMeters: number,
  minHarmonic: number,
  maxHarmonic: number,
  windAngleRad: number,
  dirSpread: number,
  baseAmp: number,
  phillipsTilt: number
): WaveComponent[] {
  const rand = mulberry32(seed);
  const waves: WaveComponent[] = [];
  for (let i = 0; i < count; i++) {
    const f = (i + 0.5) / count;
    const harmonic = minHarmonic * Math.pow(maxHarmonic / minHarmonic, f);
    const spread = (rand() + rand() + rand() - 1.5) * dirSpread * (0.7 + 0.9 * f);
    const theta = windAngleRad + spread;

    let nx = Math.round(Math.cos(theta) * harmonic);
    let nz = Math.round(Math.sin(theta) * harmonic);
    if (nx === 0 && nz === 0) nx = 1;

    const k = (TAU * Math.hypot(nx, nz)) / domainMeters;
    const amp = ((baseAmp * Math.pow(harmonic / minHarmonic, phillipsTilt)) / k) * (0.7 + 0.6 * rand());
    const omega = Math.sqrt(GRAVITY * k);
    waves.push({
      kx: (TAU * nx) / domainMeters,
      kz: (TAU * nz) / domainMeters,
      k,
      amp,
      omega,
      phase0: rand() * TAU,
    });
  }
  return waves;
}

const FS_VERT = /* glsl */ `
precision highp float;
in vec3 position;
out vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

// 1. Primary 46.0m gravity-wave spectrum with 3-iter Lagrangian-to-Eulerian Gerstner inversion + Jacobian det
const WAVE_A_FRAG = /* glsl */ `
precision highp float;
precision highp int;

in vec2 vUv;
out vec4 fragColor;

uniform vec4 uW[28];
const float DOMAIN_A = 46.0;
const float CHOPPINESS = 0.82;

void main() {
  vec2 x = vUv * DOMAIN_A;
  vec2 x0 = x;
  float h = 0.0;
  vec2 disp = vec2(0.0);
  vec2 grad = vec2(0.0);
  float j11 = 0.0, j12 = 0.0, j22 = 0.0;

  for (int it = 0; it < 3; it++) {
    h = 0.0;
    disp = vec2(0.0);
    grad = vec2(0.0);
    j11 = 0.0; j12 = 0.0; j22 = 0.0;

    for (int i = 0; i < 28; i++) {
      vec4 w = uW[i];
      float k = max(length(w.xy), 1e-5);
      float th = dot(w.xy, x0) + w.w;
      float s = sin(th), c = cos(th);
      vec2 dir = w.xy / k;

      h += w.z * c;
      disp -= CHOPPINESS * dir * w.z * s;
      grad -= w.xy * w.z * s;

      float q = -CHOPPINESS * w.z * c / k;
      j11 += q * w.x * w.x;
      j12 += q * w.x * w.y;
      j22 += q * w.y * w.y;
    }
    if (it < 2) x0 = x - disp;
  }

  float a = 1.0 + j11, b = j12, e = 1.0 + j22;
  float det = a * e - b * b;
  vec2 eulerSlope = vec2(e * grad.x - b * grad.y, a * grad.y - b * grad.x) / max(det, 0.22);
  fragColor = vec4(h, eulerSlope, det);
}
`;

// 2. Capillary-gravity 5.7m chop spectrum with 2-iter inversion
const WAVE_B_FRAG = /* glsl */ `
precision highp float;
precision highp int;

in vec2 vUv;
out vec4 fragColor;

uniform vec4 uW[34];
const float DOMAIN_B = 5.7;

void main() {
  vec2 x = vUv * DOMAIN_B;
  vec2 x0 = x;
  float h = 0.0;
  vec2 disp = vec2(0.0), grad = vec2(0.0);

  for (int it = 0; it < 2; it++) {
    h = 0.0; disp = vec2(0.0); grad = vec2(0.0);
    for (int i = 0; i < 34; i++) {
      vec4 w = uW[i];
      float k = max(length(w.xy), 1e-5);
      float th = dot(w.xy, x0) + w.w;
      float s = sin(th);
      h += w.z * cos(th);
      disp -= 0.68 * (w.xy / k) * w.z * s;
      grad -= w.xy * w.z * s;
    }
    if (it < 1) x0 = x - disp;
  }
  fragColor = vec4(h, grad, 1.0);
}
`;

// 3. Refracted 190x190 derivative-area caustics baker (3-component position avoids computeBoundingSphere NaN)
const CAUSTICS_VERT = /* glsl */ `
precision highp float;

in vec3 position;
uniform sampler2D tWaveB;
uniform float uFocus;

out vec2 vOrigUv;
out vec2 vRefractedUv;

void main() {
  vec2 uv0 = position.xy;
  vec2 slope = textureLod(tWaveB, uv0, 2.2).yz;
  vec2 refracted = uv0 + slope * uFocus;
  vOrigUv = uv0;
  vRefractedUv = refracted;
  gl_Position = vec4(refracted * 2.0 - 1.0, 0.0, 1.0);
}
`;

const CAUSTICS_FRAG = /* glsl */ `
precision highp float;

in vec2 vOrigUv;
in vec2 vRefractedUv;
out vec4 fragColor;

void main() {
  float areaOrig = length(dFdx(vOrigUv)) * length(dFdy(vOrigUv));
  float areaRefr = length(dFdx(vRefractedUv)) * length(dFdy(vRefractedUv));
  fragColor = vec4(min(areaOrig / max(areaRefr, 1e-9), 9.0));
}
`;

// 4. Periodic 1024x1024 RGBA Coastal Noise Atlas (R=FBM, G=Worley lace foam, B=sand grain, A=gust)
const NOISE_ATLAS_FRAG = /* glsl */ `
precision highp float;
precision highp int;

in vec2 vUv;
out vec4 fragColor;

float hashP12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec2 hashP22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

float pNoise(vec2 uv, float period) {
  vec2 p = uv * period;
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hashP12(mod(i, period)), hashP12(mod(i + vec2(1.0, 0.0), period)), f.x),
    mix(hashP12(mod(i + vec2(0.0, 1.0), period)), hashP12(mod(i + vec2(1.0, 1.0), period)), f.x),
    f.y
  );
}

float pFbm(vec2 uv, float basePeriod) {
  float s = 0.0;
  float a = 0.5;
  float per = basePeriod;
  for (int i = 0; i < 5; i++) {
    s += a * pNoise(uv, per);
    per *= 2.0;
    a *= 0.5;
  }
  return s;
}

float pWorleyLace(vec2 uv, float cells) {
  vec2 p = uv * cells;
  vec2 i = floor(p);
  vec2 f = fract(p);
  float d1 = 8.0;
  float d2 = 8.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 g = vec2(float(x), float(y));
      vec2 o = hashP22(mod(i + g, cells));
      vec2 r = g + o - f;
      float d = dot(r, r);
      if (d < d1) {
        d2 = d1;
        d1 = d;
      } else if (d < d2) {
        d2 = d;
      }
    }
  }
  // Cellular foam filaments peak along Voronoi edges (sqrt(d2) - sqrt(d1) -> 0)
  float edge = sqrt(d2) - sqrt(d1);
  return 1.0 - smoothstep(0.0, 0.24, edge);
}

void main() {
  float fbmVal = pFbm(vUv, 8.0);
  float lace = pWorleyLace(vUv, 14.0) * 0.65 + pWorleyLace(vUv + 0.37, 28.0) * 0.35;
  float grain = pNoise(vUv, 128.0) * 0.6 + pNoise(vUv + 0.19, 256.0) * 0.4;
  float gust = pFbm(vUv + 0.53, 4.0);
  fragColor = vec4(fbmVal, lace, grain, gust);
}
`;

// 5. Golden-Morning Maritime Hemisphere Sky Map (1024x384 mipmapped)
// Parameterized matching sampleSkyHemisphere: u = atan(d.x, -d.z)/TAU + 0.5, v = sqrt(max(d.y, 0))
const SKY_HEMISPHERE_FRAG = /* glsl */ `
precision highp float;
precision highp int;

in vec2 vUv;
out vec4 fragColor;

uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform sampler2D tNoise;

void main() {
  float az = (vUv.x - 0.5) * 6.2831853;
  float y = vUv.y * vUv.y;
  float r = sqrt(max(1.0 - y * y, 0.0));
  vec3 d = normalize(vec3(sin(az) * r, y, -cos(az) * r));

  // Luminous sunlit Mediterranean-coastal morning sky:
  // Map azure gradient down into visible coastal band d.y in [0.0..0.28] so sky is crisp cerulean-ivory, never grey!
  vec3 zenithCol = vec3(0.16, 0.42, 0.80);
  vec3 midSkyCol = vec3(0.46, 0.72, 0.94);
  vec3 horizonCol = vec3(1.02, 0.93, 0.80);

  float hBand = smoothstep(0.0, 0.24, d.y);
  vec3 sky = mix(horizonCol, midSkyCol, pow(hBand, 0.65));
  sky = mix(sky, zenithCol, smoothstep(0.14, 0.58, d.y));

  // Golden morning Rayleigh/Mie solar glow & crisp sun disc
  float sunCos = max(dot(d, normalize(uSunDir)), 0.0);
  float mieWide = pow(sunCos, 5.0) * 0.36;
  float mieCore = pow(sunCos, 44.0) * 0.95;
  float sunDisc = smoothstep(0.99920, 0.99972, sunCos) * 16.0;
  sky += uSunColor * (mieWide * vec3(1.0, 0.92, 0.76) + mieCore * 0.58 + sunDisc);

  // Soft sunlit coastal cumulus puffs along the low horizon + delicate high cirrus wisps
  if (d.y > 0.015) {
    vec2 cloudUv = d.xz / (d.y + 0.18) * 0.11;
    float c1 = textureLod(tNoise, cloudUv + vec2(0.14, 0.26), 0.0).r;
    float c2 = textureLod(tNoise, cloudUv * 2.4 + vec2(0.41, -0.17), 0.0).r;
    float cloudMask = smoothstep(0.44, 0.74, c1 * 0.64 + c2 * 0.36)
                    * smoothstep(0.015, 0.09, d.y)
                    * (1.0 - smoothstep(0.18, 0.52, d.y));
    vec3 cloudLit = mix(vec3(0.95, 0.97, 1.02), vec3(1.28, 1.12, 0.90), pow(sunCos, 1.8));
    sky = mix(sky, cloudLit, cloudMask * 0.52);
  }

  fragColor = vec4(max(sky, vec3(0.0)), 1.0);
}
`;

export class OceanSpectrumBaker {
  static readonly DOMAIN_A = 46.0;
  static readonly DOMAIN_B = 5.7;

  readonly waveAFbo: THREE.WebGLRenderTarget;
  readonly waveBFbo: THREE.WebGLRenderTarget;
  readonly causticsFbo: THREE.WebGLRenderTarget;
  readonly noiseFbo: THREE.WebGLRenderTarget;
  readonly skyFbo: THREE.WebGLRenderTarget;
  readonly swellVecs = [new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4()];

  private readonly trainA = buildPeriodicWaveTrain(5, 28, 46.0, 1, 17, 1.95, 0.95, 0.044, 0.04);
  private readonly trainB = buildPeriodicWaveTrain(11, 34, 5.7, 2, 38, 1.80, 1.50, 0.042, 0.05);
  private readonly swells = [
    { kx: (Math.cos(1.12) * TAU) / 118, kz: (Math.sin(1.12) * TAU) / 118, amp: 0.36, omega: 0.36, ph: 2.5 },
    { kx: (Math.cos(1.66) * TAU) / 82,  kz: (Math.sin(1.66) * TAU) / 82,  amp: 0.24, omega: 0.46, ph: 1.1 },
    { kx: (Math.cos(0.86) * TAU) / 176, kz: (Math.sin(0.86) * TAU) / 176, amp: 0.16, omega: 0.27, ph: 0.5 },
  ];

  private readonly uWaveA = Array.from({ length: 28 }, () => new THREE.Vector4());
  private readonly uWaveB = Array.from({ length: 34 }, () => new THREE.Vector4());
  private readonly orthoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly waveAScene = new THREE.Scene();
  private readonly waveBScene = new THREE.Scene();
  private readonly causticsScene = new THREE.Scene();
  private readonly noiseScene = new THREE.Scene();
  private readonly skyScene = new THREE.Scene();
  private readonly skyMat: THREE.RawShaderMaterial;
  private readonly disposableGeos: THREE.BufferGeometry[] = [];
  private readonly disposableMats: THREE.Material[] = [];
  private staticBaked = false;
  private parked = false;

  constructor(
    fboType: THREE.TextureDataType,
    sunDir: THREE.Vector3,
    sunColor: THREE.Vector3,
    ledger?: GpuMemoryLedger
  ) {
    const trackRt = <T extends THREE.WebGLRenderTarget>(rt: T, label: string): T =>
      ledger ? ledger.trackRenderTarget(rt, label) : rt;
    const makeTileFbo = (w: number, h: number, label: string, type: THREE.TextureDataType = fboType) =>
      trackRt(
        new THREE.WebGLRenderTarget(w, h, {
          type,
          format: THREE.RGBAFormat,
          wrapS: THREE.RepeatWrapping,
          wrapT: THREE.RepeatWrapping,
          minFilter: THREE.LinearMipmapLinearFilter,
          magFilter: THREE.LinearFilter,
          generateMipmaps: true,
          depthBuffer: false,
        }),
        label
      );

    this.waveAFbo = makeTileFbo(256, 256, 'ocean:waveA-256');
    this.waveBFbo = makeTileFbo(512, 512, 'ocean:waveB-512');
    this.causticsFbo = makeTileFbo(512, 512, 'ocean:caustics-512');
    this.noiseFbo = makeTileFbo(1024, 1024, 'ocean:noise-1024', THREE.UnsignedByteType);
    this.skyFbo = trackRt(
      new THREE.WebGLRenderTarget(1024, 384, {
        type: fboType,
        format: THREE.RGBAFormat,
        wrapS: THREE.RepeatWrapping,
        wrapT: THREE.ClampToEdgeWrapping,
        minFilter: THREE.LinearMipmapLinearFilter,
        magFilter: THREE.LinearFilter,
        generateMipmaps: true,
        depthBuffer: false,
      }),
      'ocean:sky-1024x384'
    );

    const triGeo = new THREE.BufferGeometry();
    triGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    if (ledger) ledger.trackGeometry(triGeo, 'ocean:fs-tri');
    this.disposableGeos.push(triGeo);

    const addFs = (scene: THREE.Scene, frag: string, uniforms: Record<string, THREE.IUniform>) => {
      const mat = new THREE.RawShaderMaterial({
        glslVersion: THREE.GLSL3,
        vertexShader: FS_VERT,
        fragmentShader: frag,
        uniforms,
        side: THREE.FrontSide,
        depthTest: false,
        depthWrite: false,
      });
      this.disposableMats.push(mat);
      const m = new THREE.Mesh(triGeo, mat);
      m.frustumCulled = false;
      scene.add(m);
      return mat;
    };

    addFs(this.waveAScene, WAVE_A_FRAG, { uW: { value: this.uWaveA } });
    addFs(this.waveBScene, WAVE_B_FRAG, { uW: { value: this.uWaveB } });
    addFs(this.noiseScene, NOISE_ATLAS_FRAG, {});
    this.skyMat = addFs(this.skyScene, SKY_HEMISPHERE_FRAG, {
      uSunDir: { value: sunDir.clone() },
      uSunColor: { value: sunColor.clone() },
      tNoise: { value: this.noiseFbo.texture },
    });

    const N = 190;
    const pos: number[] = [];
    const idx: number[] = [];
    for (let y = 0; y <= N; y++) {
      for (let x = 0; x <= N; x++) {
        pos.push(-0.16 + (1.32 * x) / N, -0.16 + (1.32 * y) / N, 0.0);
      }
    }
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const i = y * (N + 1) + x;
        idx.push(i, i + 1, i + N + 1, i + 1, i + N + 2, i + N + 1);
      }
    }
    const cauGeo = new THREE.BufferGeometry();
    cauGeo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    cauGeo.setIndex(idx);
    if (ledger) ledger.trackGeometry(cauGeo, 'ocean:caustics-grid-190');
    this.disposableGeos.push(cauGeo);

    const cauMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: CAUSTICS_VERT,
      fragmentShader: CAUSTICS_FRAG,
      uniforms: { tWaveB: { value: this.waveBFbo.texture }, uFocus: { value: 0.30 } },
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.disposableMats.push(cauMat);
    const cauMesh = new THREE.Mesh(cauGeo, cauMat);
    cauMesh.frustumCulled = false;
    this.causticsScene.add(cauMesh);
  }

  bakeStaticMaps(renderer: THREE.WebGLRenderer): void {
    if (this.staticBaked) return;
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(this.noiseFbo);
    renderer.render(this.noiseScene, this.orthoCam);
    renderer.setRenderTarget(this.skyFbo);
    renderer.render(this.skyScene, this.orthoCam);
    renderer.setRenderTarget(prev);
    this.staticBaked = true;
  }

  /** Analytical CPU swell elevation & slope matching GPU `evalSwell` for boat buoyancy. */
  evalCpuSwell(x: number, z: number, time: number, swellScale = 1.0): { y: number; sx: number; sz: number } {
    let y = 0;
    let sx = 0;
    let sz = 0;
    for (let i = 0; i < 3; i++) {
      const s = this.swells[i];
      const amp = s.amp * swellScale;
      const ph = (s.ph - s.omega * time) % TAU;
      const a = s.kx * x + s.kz * z + ph;
      y += amp * (Math.cos(a) + 0.16 * Math.cos(2 * a));
      const d = amp * (Math.sin(a) + 0.32 * Math.sin(2 * a));
      sx -= s.kx * d;
      sz -= s.kz * d;
    }
    return { y, sx, sz };
  }

  parkResident(): void {
    if (this.parked) return;
    this.waveAFbo.setSize(4, 4);
    this.waveBFbo.setSize(4, 4);
    this.causticsFbo.setSize(4, 4);
    this.parked = true;
  }

  ensureDynamicTargets(): void {
    if (!this.parked) return;
    this.waveAFbo.setSize(256, 256);
    this.waveBFbo.setSize(512, 512);
    this.causticsFbo.setSize(512, 512);
    this.parked = false;
  }

  update(renderer: THREE.WebGLRenderer, time: number, ampA = 0.80, ampB = 0.85, swellScale = 1.0): void {
    this.ensureDynamicTargets();
    if (!this.staticBaked) this.bakeStaticMaps(renderer);

    for (let i = 0; i < 28; i++) {
      const w = this.trainA[i];
      this.uWaveA[i].set(w.kx, w.kz, w.amp * ampA, (w.phase0 - w.omega * time) % TAU);
    }
    for (let i = 0; i < 34; i++) {
      const w = this.trainB[i];
      this.uWaveB[i].set(w.kx, w.kz, w.amp * ampB, (w.phase0 - w.omega * time) % TAU);
    }
    for (let i = 0; i < 3; i++) {
      const s = this.swells[i];
      this.swellVecs[i].set(s.kx, s.kz, s.amp * swellScale, (s.ph - s.omega * time) % TAU);
    }

    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(this.waveAFbo);
    renderer.render(this.waveAScene, this.orthoCam);

    renderer.setRenderTarget(this.waveBFbo);
    renderer.render(this.waveBScene, this.orthoCam);

    renderer.setRenderTarget(this.causticsFbo);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, false, false);
    renderer.render(this.causticsScene, this.orthoCam);
    renderer.setRenderTarget(prev);
  }

  dispose(): void {
    this.waveAFbo.dispose();
    this.waveBFbo.dispose();
    this.causticsFbo.dispose();
    this.noiseFbo.dispose();
    this.skyFbo.dispose();
    for (const g of this.disposableGeos) g.dispose();
    for (const m of this.disposableMats) m.dispose();
    void this.skyMat;
  }
}
