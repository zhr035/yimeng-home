import * as THREE from 'three';
import { TRANSITION_GLSL_COMMON, TransitionGfxRunner } from '../engine/transition-core';
import type { OrigamiAnchorRect, TransitionPlugin, TransitionRenderParams } from '../engine/types';

const SQRT1_2 = Math.SQRT1_2;
const FOLD_DUR = 3.4;
const PLY_GAP = 0.0016;

interface FoldPolygon {
  s: Array<[number, number]>;
  c: Array<[number, number]>;
  z: number;
  par: number;
  ops: number[];
  front: boolean;
  flap?: number;
  tri?: [number, number, number];
  zo?: number;
  or?: number;
}

function reflect2D(pt: [number, number], normal: [number, number], offset: number): [number, number] {
  const d = pt[0] * normal[0] + pt[1] * normal[1] - offset;
  return [pt[0] - 2 * d * normal[0], pt[1] - 2 * d * normal[1]];
}

function splitPolygonByLine(
  poly: FoldPolygon,
  normal: [number, number],
  offset: number
): [FoldPolygon | null, FoldPolygon | null] {
  const dists = poly.c.map((p) => p[0] * normal[0] + p[1] * normal[1] - offset);
  const n = dists.length;
  const cloneEmpty = (): FoldPolygon => ({ ...poly, s: [], c: [], ops: poly.ops.slice() });
  const neg = cloneEmpty();
  const pos = cloneEmpty();
  const eps = 1e-7;

  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const di = dists[i];
    const dj = dists[j];
    if (di <= eps) {
      neg.s.push(poly.s[i]);
      neg.c.push(poly.c[i]);
    }
    if (di >= -eps) {
      pos.s.push(poly.s[i]);
      pos.c.push(poly.c[i]);
    }
    if ((di < -eps && dj > eps) || (di > eps && dj < -eps)) {
      const t = di / (di - dj);
      const sp: [number, number] = [
        poly.s[i][0] + (poly.s[j][0] - poly.s[i][0]) * t,
        poly.s[i][1] + (poly.s[j][1] - poly.s[i][1]) * t,
      ];
      const cp: [number, number] = [
        poly.c[i][0] + (poly.c[j][0] - poly.c[i][0]) * t,
        poly.c[i][1] + (poly.c[j][1] - poly.c[i][1]) * t,
      ];
      neg.s.push(sp);
      neg.c.push(cp);
      pos.s.push(sp);
      pos.c.push(cp);
    }
  }

  const area2 = (pts: Array<[number, number]>): number => {
    let a = 0;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const q = pts[(i + 1) % pts.length];
      a += p[0] * q[1] - p[1] * q[0];
    }
    return Math.abs(a);
  };

  return [
    neg.c.length > 2 && area2(neg.c) > 1e-6 ? neg : null,
    pos.c.length > 2 && area2(pos.c) > 1e-6 ? pos : null,
  ];
}

const HINGE_SPECS = {
  cr:  { n: [ SQRT1_2,  SQRT1_2] as [number, number], off: 0,           zh:  3, s:  1 },
  cl:  { n: [-SQRT1_2,  SQRT1_2] as [number, number], off: 0,           zh:  3, s:  1 },
  tfr: { n: [ SQRT1_2, -SQRT1_2] as [number, number], off: 2 * SQRT1_2, zh:  3, s:  1 },
  tfl: { n: [-SQRT1_2, -SQRT1_2] as [number, number], off: 2 * SQRT1_2, zh:  3, s:  1 },
  tbr: { n: [ SQRT1_2, -SQRT1_2] as [number, number], off: 2 * SQRT1_2, zh: -1, s: -1 },
  tbl: { n: [-SQRT1_2, -SQRT1_2] as [number, number], off: 2 * SQRT1_2, zh: -1, s: -1 },
  bf:  { n: [0, -1] as [number, number],              off: 1,           zh:  7, s:  1 },
  bb:  { n: [0, -1] as [number, number],              off: 1,           zh: -2, s: -1 },
} as const;

type HingeKey = keyof typeof HINGE_SPECS;
const HINGE_KEYS = Object.keys(HINGE_SPECS) as HingeKey[];

function applyHingeReflection(poly: FoldPolygon, key: HingeKey): FoldPolygon {
  const h = HINGE_SPECS[key];
  poly.c = poly.c.map((pt) => reflect2D(pt, h.n, h.off));
  poly.z = 2 * h.zh - poly.z;
  poly.par *= -1;
  poly.ops.push(HINGE_KEYS.indexOf(key));
  return poly;
}

const PULLOUT_REF_PTS: Array<[number, number]> = [
  [0, 0], [0, -0.5], [0, -0.5], [0, -1], [0, -1],
  [0.5, -0.5], [-0.5, -0.5], [1, -1], [-1, -1], [0.5, -0.5], [-0.5, -0.5],
];

function buildOrigamiCreasePolygons(aspect: number): FoldPolygon[] {
  const makeHalf = (y0: number, y1: number, front: boolean): FoldPolygon => {
    const quad: Array<[number, number]> = [[-1, y0], [1, y0], [1, y1], [-1, y1]];
    return { s: quad, c: quad.map((p) => [p[0], p[1]]), z: 0, par: 1, ops: [], front };
  };

  let polys: FoldPolygon[] = [makeHalf(0, aspect, true), makeHalf(-aspect, 0, false)];

  for (let i = 1; i < 12; i++) {
    const cutY = (aspect * i) / 12;
    const next: FoldPolygon[] = [];
    for (const p of polys) {
      for (const sub of splitPolygonByLine(p, [0, 1], p.front ? cutY : -cutY)) {
        if (sub) next.push(sub);
      }
    }
    polys = next;
  }

  for (const p of polys) {
    if (p.front) {
      p.c = p.c.map(([x, y]) => [x, -y]);
      p.z = 2;
      p.par = -1;
    }
  }

  for (const key of ['cr', 'cl'] as const) {
    const next: FoldPolygon[] = [];
    for (const p of polys) {
      const [stay, fold] = splitPolygonByLine(p, HINGE_SPECS[key].n, 0);
      if (stay) next.push(stay);
      if (fold) next.push(applyHingeReflection(fold, key));
    }
    polys = next;
  }

  {
    const next: FoldPolygon[] = [];
    for (const p of polys) {
      const [stay, brim] = splitPolygonByLine(p, [0, -1], 1);
      if (stay) next.push(stay);
      if (!brim) continue;
      let subBrim: FoldPolygon[] = [brim];
      for (const side of ['r', 'l'] as const) {
        const tuckKey = ((p.front ? 'tf' : 'tb') + side) as HingeKey;
        const tucked: FoldPolygon[] = [];
        for (const sb of subBrim) {
          const [s0, s1] = splitPolygonByLine(sb, HINGE_SPECS[tuckKey].n, HINGE_SPECS[tuckKey].off);
          if (s0) tucked.push(s0);
          if (s1) tucked.push(applyHingeReflection(s1, tuckKey));
        }
        subBrim = tucked;
      }
      for (const sb of subBrim) {
        next.push(applyHingeReflection(sb, p.front ? 'bf' : 'bb'));
      }
    }
    polys = next;
  }

  for (const [nrm, off] of [
    [[1, 0], 0],
    [[SQRT1_2, -SQRT1_2], SQRT1_2],
    [[-SQRT1_2, -SQRT1_2], SQRT1_2],
    [[0, -1], 0.5],
  ] as Array<[[number, number], number]>) {
    const next: FoldPolygon[] = [];
    for (const p of polys) {
      for (const sub of splitPolygonByLine(p, nrm, off)) {
        if (sub) next.push(sub);
      }
    }
    polys = next;
  }

  for (const p of polys) {
    let cx = 0;
    let cy = 0;
    for (const pt of p.c) {
      cx += pt[0];
      cy += pt[1];
    }
    cx /= p.c.length;
    cy = -cy / p.c.length;
    const isFront = p.z >= 1.5;
    const isRight = cx > 0;
    const cIdx = isRight ? 5 : 6;
    const uIdx = isRight ? 7 : 8;
    const fIdx = isFront ? 1 : 2;
    const hIdx = isFront ? 3 : 4;

    p.flap = 0;
    if (Math.abs(cx) + cy > 1) {
      p.tri = [hIdx, uIdx, cIdx];
      p.flap = isRight ? 1 : -1;
    } else if (cy < 0.5) {
      p.tri = [0, fIdx, isRight ? 9 : 10];
    } else {
      p.tri = [fIdx, hIdx, cIdx];
    }
    p.zo = p.z - 1;
  }

  return polys;
}

const FOLD_VERT = /* glsl */ `
precision highp float;
in vec3 position;
in vec3 normal;
in vec2 aS;

uniform mat4 modelMatrix, viewMatrix, projectionMatrix, uLight;
out vec3 vN, vW;
out vec2 vS;
out vec4 vL;

void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vW = w.xyz;
  vN = mat3(modelMatrix) * normal;
  vS = aS;
  vL = uLight * w;
  gl_Position = projectionMatrix * viewMatrix * w;
}
`;

const FOLD_SHADOW_VERT = /* glsl */ `
precision highp float;
in vec3 position;
uniform mat4 modelMatrix, uLight;
void main() {
  gl_Position = uLight * modelMatrix * vec4(position, 1.0);
}
`;

const FOLD_SHADOW_FRAG = /* glsl */ `
precision highp float;
out vec4 fragColor;
void main() {
  fragColor = vec4(1.0);
}
`;

const FOLD_FRAG = /* glsl */ `
precision highp float;
precision highp int;

in vec3 vN, vW;
in vec2 vS;
in vec4 vL;
out vec4 fragColor;

uniform sampler2D tA, tMip;
uniform highp sampler2D tSh;
uniform float uL, uLit, uPx, uBrim;
uniform vec4 uCr;
uniform vec3 uKey, uEye;
${TRANSITION_GLSL_COMMON}

float evalLit(vec3 n, float sh) {
  return 0.50 + 0.20 * n.y + 0.10 * n.z + 0.62 * max(dot(n, uKey), 0.0) * sh;
}

float evalShadow(vec3 n) {
  vec3 q = vL.xyz / max(vL.w, 1e-6) * 0.5 + 0.5;
  float b = 0.0024 + 0.0030 * (1.0 - abs(dot(n, uKey)));
  float a = hashH12(gl_FragCoord.xy) * 6.2831853;
  float s = 0.0;
  mat2 m = mat2(cos(a), -sin(a), sin(a), cos(a));
  for (int i = 0; i < 10; i++) {
    float f = (float(i) + 0.5) / 10.0;
    float t = float(i) * 2.399963;
    vec2 d = m * vec2(cos(t), sin(t)) * sqrt(f) * 0.011;
    vec2 tapUv = clamp(q.xy + d, vec2(0.001), vec2(0.999));
    s += step(q.z - b - f * 0.0012, textureLod(tSh, tapUv, 0.0).r);
  }
  return s * 0.1;
}

float creaseLine(float d, float fw, float w) {
  return exp(-d * d / (w * w + fw * fw * 0.6));
}

void main() {
  // Hoist ALL screen-space derivatives to top of main()
  vec2 uv = vec2(vS.y / uL + 0.5, 0.5 - vS.x * 0.5);
  vec2 gx = dFdx(uv);
  vec2 gy = dFdy(uv);
  vec2 q = abs(vS);
  float fwY = fwidth(q.y);
  float fwDiag1 = fwidth((q.x - q.y) * 0.7071);
  float fwDiag2 = fwidth((q.x + q.y - 2.0) * 0.7071);
  float fwX = fwidth(q.x);
  float fwDiag3 = fwidth((q.x + q.y - 1.0) * 0.7071);

  bool fr = gl_FrontFacing;
  vec3 n = normalize(vN) * (fr ? 1.0 : -1.0);

  float sh = evalShadow(n);
  float e0 = evalLit(vec3(0.0, 0.0, 1.0), 1.0);
  float back = max(dot(-n, uKey), 0.0);
  float e = (evalLit(n, sh) + 0.07 * back) / e0;
  e = e > 1.0 ? 1.0 + (e - 1.0) * 0.45 / (1.0 + (e - 1.0) * 2.0) : e;

  vec2 rs = vec2(textureSize(tA, 0));
  float m = max(length(gx * rs), length(gy * rs));
  vec3 ink = toLinear(clamp(textureLod(tA, uv, 0.0).rgb, 0.0, 1.0));
  float f = smoothstep(1.015, 1.40, m);
  if (f > 0.0) ink = mix(ink, textureGrad(tMip, uv, gx * 0.8, gy * 0.8).rgb, f);

  float fib = fr ? 0.0 : 0.6 * vnoise(vS * vec2(70.0, 110.0)) + 0.4 * vnoise(vS * vec2(190.0, 240.0)) - 0.5;
  float fine = vnoise(vS * 420.0) - 0.5;
  vec3 paper = vec3(0.92, 0.91, 0.89) * (1.0 + fib * 0.035 + fine * 0.02);
  paper = mix(paper, paper * ink, 0.035);
  ink = mix(ink, paper, uBrim);
  vec3 c = fr ? ink : paper;

  vec2 ed = vec2(1.0 - abs(vS.x), uL * 0.5 - abs(vS.y));
  float de = min(ed.x, ed.y);
  if (fr) c = mix(c, vec3(0.86), (1.0 - smoothstep(0.004, 0.006 + uPx, de)) * uLit);

  float cw = 0.0045;
  float k1 = creaseLine(q.y, fwY, cw) * uCr.x;
  float k2 = creaseLine((q.x - q.y) * 0.7071, fwDiag1, cw) * uCr.y * step(q.y, 1.02);
  float k3 = creaseLine(q.y - 1.0, fwY, cw) * uCr.z;
  float k4 = creaseLine((q.x + q.y - 2.0) * 0.7071, fwDiag2, cw) * uCr.z * step(1.0, q.y);
  float k5 = creaseLine(q.x, fwX, cw) * uCr.w;
  float k6 = creaseLine((q.x + q.y - 1.0) * 0.7071, fwDiag3, cw) * uCr.w;
  float k = clamp(k1 + k2 + k3 + k4 + k5 + k6, 0.0, 1.0);
  c = mix(c, fr ? mix(c, vec3(0.85), 0.55 * (1.0 - uBrim)) : c * 0.86, k * (0.5 + 0.5 * vnoise(vS * 90.0)));

  vec3 v = normalize(uEye - vW);
  vec3 hv = normalize(v + uKey);
  float sp = pow(max(dot(n, hv), 0.0), 28.0) * 0.05 * sh;
  vec3 tint = mix(vec3(0.93, 0.965, 1.04), vec3(1.0), clamp(e, 0.0, 1.0));
  vec3 lc = mix(c, c * e * tint + sp, uLit);
  fragColor = vec4(lc, 1.0);
}
`;

const FOLD_COMP_FRAG = /* glsl */ `
precision highp float;
in vec2 vUv;
out vec4 fragColor;

uniform sampler2D tB, tLayer, tNear, tFar;
uniform vec2 uOff, uOff2;
uniform float uS, uFade;
${TRANSITION_GLSL_COMMON}

void main() {
  vec4 b = textureLod(tB, vUv, 0.0);
  vec4 l = textureLod(tLayer, vUv, 0.0);
  float s = 1.0 - (1.0 - uS * 0.85 * textureLod(tNear, vUv + uOff * 0.35, 0.0).r)
                * (1.0 - uS * 0.80 * textureLod(tFar, vUv + uOff2, 0.0).r);
  l *= uFade;
  s *= 1.0 - l.a;
  if (l.a <= 0.0 && s < 0.0008) {
    fragColor = b;
    return;
  }
  vec3 c = toLinear(clamp(b.rgb, 0.0, 1.0));
  c *= mix(vec3(1.0), vec3(0.36, 0.40, 0.48), s);
  c = c * (1.0 - l.a) + l.rgb;
  fragColor = vec4(toSrgb(c), 1.0);
}
`;

export function createFoldTransition(gfx: TransitionGfxRunner): TransitionPlugin {
  const mipA = gfx.getSharedMipA();
  const shadowMasks = gfx.createDualSoftShadowMask(0.25);

  const camDist = 3.1;
  const cam = new THREE.PerspectiveCamera((2 * Math.atan(1 / camDist) * 180) / Math.PI, 16 / 9, 0.6, 14);
  cam.position.set(0, 0, camDist);

  const shadowRt = gfx.pipeline.ledger.trackRenderTarget(
    new THREE.WebGLRenderTarget(1024, 1024, {
      format: THREE.RedFormat,
      type: THREE.UnsignedByteType,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: true,
      depthTexture: new THREE.DepthTexture(1024, 1024, THREE.UnsignedIntType),
    }),
    'fold:shadow-1024'
  );

  const mainScene = new THREE.Scene();
  const shadowScene = new THREE.Scene();
  const mainGroup = new THREE.Group();
  const shadowGroup = new THREE.Group();
  mainGroup.matrixAutoUpdate = false;
  shadowGroup.matrixAutoUpdate = false;
  mainScene.add(mainGroup);
  shadowScene.add(shadowGroup);

  const uniforms = {
    tA: { value: null as THREE.Texture | null },
    tMip: { value: null as THREE.Texture | null },
    tSh: { value: shadowRt.depthTexture as THREE.Texture },
    uL: { value: 2.0 },
    uLit: { value: 0 },
    uPx: { value: 0.001 },
    uBrim: { value: 0 },
    uCr: { value: new THREE.Vector4() },
    uKey: { value: new THREE.Vector3(-0.45, 0.62, 0.64).normalize() },
    uEye: { value: cam.position },
    uLight: { value: new THREE.Matrix4() },
  };

  const paperMat = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: FOLD_VERT,
    fragmentShader: FOLD_FRAG,
    uniforms,
    side: THREE.DoubleSide,
  });
  const shadowMat = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: FOLD_SHADOW_VERT,
    fragmentShader: FOLD_SHADOW_FRAG,
    uniforms,
    colorWrite: false,
    side: THREE.DoubleSide,
  });

  interface VertBinding {
    P: FoldPolygon;
    x: number;
    y: number;
    u: number;
    v: number;
  }

  let builtAspect = 0;
  let bindings: VertBinding[] = [];
  let posAttr!: THREE.BufferAttribute;
  let nrmAttr!: THREE.BufferAttribute;
  let geo: THREE.BufferGeometry | null = null;
  let mainMesh: THREE.Mesh | null = null;
  let shadowMesh: THREE.Mesh | null = null;

  const rebuildSheetTopology = (clampedAsp: number): void => {
    builtAspect = clampedAsp;
    const polys = buildOrigamiCreasePolygons(clampedAsp);
    bindings = [];
    const indices: number[] = [];
    const sheetCoords: number[] = [];

    for (const P of polys) {
      const base = bindings.length;
      const [p0, p1, p2] = P.tri!.map((idx) => PULLOUT_REF_PTS[idx]);
      const det = (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p1[1] - p0[1]) * (p2[0] - p0[0]);
      P.or = Math.sign(det);
      P.s.forEach((sv, idx) => {
        const cv = P.c[idx];
        const dx = cv[0] - p0[0];
        const dy = cv[1] - p0[1];
        bindings.push({
          P,
          x: sv[0],
          y: sv[1],
          u: (dx * (p2[1] - p0[1]) - dy * (p2[0] - p0[0])) / det,
          v: ((p1[0] - p0[0]) * dy - (p1[1] - p0[1]) * dx) / det,
        });
        sheetCoords.push(sv[0], sv[1]);
      });
      for (let k = 1; k < P.s.length - 1; k++) {
        indices.push(base, base + k, base + k + 1);
      }
    }

    geo?.dispose();
    geo = new THREE.BufferGeometry();
    posAttr = new THREE.BufferAttribute(new Float32Array(bindings.length * 3), 3).setUsage(THREE.DynamicDrawUsage);
    nrmAttr = new THREE.BufferAttribute(new Float32Array(bindings.length * 3), 3).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', posAttr);
    geo.setAttribute('normal', nrmAttr);
    geo.setAttribute('aS', new THREE.BufferAttribute(new Float32Array(sheetCoords), 2));
    geo.setIndex(indices);
    gfx.pipeline.ledger.trackGeometry(geo, 'fold:origami-sheet');

    if (mainMesh && shadowMesh) {
      mainMesh.geometry = geo;
      shadowMesh.geometry = geo;
    } else {
      mainMesh = new THREE.Mesh(geo, paperMat);
      shadowMesh = new THREE.Mesh(geo, shadowMat);
      mainMesh.frustumCulled = false;
      shadowMesh.frustumCulled = false;
      mainGroup.add(mainMesh);
      shadowGroup.add(shadowMesh);
    }
  };

  const hingeMats = HINGE_KEYS.map(() => new THREE.Matrix4());
  const tmpAxis = new THREE.Vector3();
  const tmpMat = new THREE.Matrix4();
  const groupMat = new THREE.Matrix4();
  const tmpQuat = new THREE.Quaternion();
  const tmpEuler = new THREE.Euler();
  const tmpPos = new THREE.Vector3();
  const tmpScale = new THREE.Vector3();
  const lightCam = new THREE.OrthographicCamera(-2.3, 2.3, 2.3, -2.3, 0.1, 9);
  const ctrlPts = PULLOUT_REF_PTS.map(() => [0, 0, 0] as [number, number, number]);

  const setHingeMatrix = (idx: number, angle: number): void => {
    const spec = HINGE_SPECS[HINGE_KEYS[idx]];
    const M = hingeMats[idx];
    tmpAxis.set(spec.n[1], -spec.n[0], 0);
    M.makeRotationAxis(tmpAxis, angle * spec.s);
    const ox = spec.n[0] * spec.off;
    const oy = spec.n[1] * spec.off;
    const oz = spec.zh * PLY_GAP;
    const e = M.elements;
    e[12] = ox - (e[0] * ox + e[4] * oy + e[8] * oz);
    e[13] = oy - (e[1] * ox + e[5] * oy + e[9] * oz);
    e[14] = oz - (e[2] * ox + e[6] * oy + e[10] * oz);
  };

  const compPass = gfx.createPass(FOLD_COMP_FRAG, {
    tB: { value: null as THREE.Texture | null },
    tLayer: { value: null as THREE.Texture | null },
    tNear: { value: shadowMasks.near.texture },
    tFar: { value: shadowMasks.far.texture },
    uOff: { value: new THREE.Vector2() },
    uOff2: { value: new THREE.Vector2() },
    uS: { value: 0 },
    uFade: { value: 1 },
  });

  const sat = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
  const remap = (x: number, a: number, b: number) => sat((x - a) / (b - a));
  const smooth3 = (t: number) => t * t * (3 - 2 * t);
  const quintic = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  const foldBounce = (q: number) => {
    const t = sat(q);
    return t < 0.72
      ? smooth3(t / 0.72)
      : 1.0 - 0.05 * Math.sin(((t - 0.72) / 0.28) * Math.PI) * (1.0 - (t - 0.72) / 0.28);
  };

  const updatePose = (p: number, aspect: number, anchor: OrigamiAnchorRect, viewH: number): void => {
    const V = p * FOLD_DUR;
    const rollAng = quintic(remap(V, 0.10, 0.80)) * Math.PI;
    const curl = Math.sin(rollAng) * 0.62 * (1.0 - 0.4 * remap(V, 0.50, 0.80)) + 0.10 * Math.sin(Math.PI * remap(V, 0.02, 0.30));
    const relax = 0.10 * (1.0 - remap(V, 1.46, 1.62));

    const angles: Record<HingeKey, number> = {
      cr: foldBounce(remap(V, 0.80, 1.16)),
      cl: foldBounce(remap(V, 0.90, 1.26)),
      tfr: smooth3(remap(V, 1.16, 1.36)),
      tfl: smooth3(remap(V, 1.20, 1.40)),
      tbr: smooth3(remap(V, 1.16, 1.36)),
      tbl: smooth3(remap(V, 1.20, 1.40)),
      bf: foldBounce(remap(V, 1.32, 1.64)),
      bb: foldBounce(remap(V, 1.32, 1.62)),
    };
    HINGE_KEYS.forEach((k, idx) => setHingeMatrix(idx, angles[k] * (Math.PI - relax)));

    const rt = smooth3(remap(V, 1.64, 2.02));
    const U = foldBounce(remap(V, 1.97, 2.27));
    const j = smooth3(remap(V, 2.25, 2.57));
    const J = remap(V, 2.50, 3.00);
    const Pt = J >= 1 ? 1 : 1.0 - Math.exp(-6.2 * J) * Math.cos(J * 8.5) * (1.0 - J);

    const posArr = posAttr.array as Float32Array;
    const nrmArr = nrmAttr.array as Float32Array;

    if (V >= 1.64) {
      let mt: number, Dt: number, it: number, Rt: number, xt: number, Wt: number;
      const qPi = Math.PI / 4;
      if (j <= 0) {
        const ee = qPi * Math.sin((rt * Math.PI) / 2);
        const me = Math.acos(Math.min(1, SQRT1_2 / Math.cos(ee)));
        it = -Math.cos(ee);
        Rt = Math.sin(ee);
        mt = SQRT1_2 * Math.sin(me);
        Dt = -SQRT1_2 * Math.cos(me);
        xt = 2 * mt;
        Wt = 2 * Dt;
        if (U > 0) {
          const be = U * Math.PI;
          xt = SQRT1_2 * Math.sin(be);
          Wt = -SQRT1_2 - SQRT1_2 * Math.cos(be);
        }
      } else {
        const ee = qPi * Math.sin((j * Math.PI) / 2);
        const me = Math.acos(Math.min(1, SQRT1_2 / Math.cos(ee)));
        mt = SQRT1_2 * Math.sin(ee);
        Dt = -SQRT1_2 * Math.cos(ee);
        it = -Math.cos(me);
        Rt = Math.sin(me);
        xt = 0;
        Wt = 0;
      }

      let Xt = mt;
      let Vt = Dt;
      let Q = 0;
      let Lt = it * 0.5;
      let yt = Rt * 0.5;
      if (Pt > 0) {
        const me = ((135 - 81.5 * Math.min(1.06, Pt)) / 180) * Math.PI;
        const be = lerp(SQRT1_2, 0.778, Pt);
        Xt = lerp(mt, 0.447, Pt);
        Vt = lerp(Dt, -0.307, Pt);
        mt = lerp(mt, 0.43, Pt);
        Dt = lerp(Dt, -0.70, Pt);
        xt = mt + be * Math.cos(me);
        Wt = Dt + be * Math.sin(me);
        const Ae = 1.0 - Pt;
        it = Ae * Ae * it + 2 * Ae * Pt * -0.75 + Pt * Pt * -0.247;
        Rt = Ae * Ae * Rt + 2 * Ae * Pt * 0.62 + Pt * Pt * 0.36;
        Q = 0.397 * Pt;
        Lt = lerp(Lt, -0.715, Pt);
        yt = lerp(yt, 0.13, Pt);
      }

      const setC = (idx: number, x: number, y: number, z: number) => {
        ctrlPts[idx][0] = x;
        ctrlPts[idx][1] = y;
        ctrlPts[idx][2] = z;
      };
      setC(0, 0, Q, 0);
      setC(1, 0, Lt, yt);
      setC(2, 0, Lt, -yt);
      setC(3, 0, it, Rt);
      setC(4, 0, it, -Rt);
      setC(5, mt, Dt, 0);
      setC(6, -mt, Dt, 0);
      setC(7, xt, Wt, 0);
      setC(8, -xt, Wt, 0);
      setC(9, Xt, Vt, 0);
      setC(10, -Xt, Vt, 0);

      const plyScale = lerp(1.0, 0.42, smooth3(remap(V, 1.64, 1.90)));
      const flapSpread = 22.0 * smooth3(sat(U)) * (1.0 - 0.55 * sat(Pt));
      let curPoly: FoldPolygon | null = null;
      let nx = 0, ny = 0, nz = 0, zOff = 0;
      let A0!: [number, number, number], A1!: [number, number, number], A2!: [number, number, number];

      for (let i = 0; i < bindings.length; i++) {
        const b = bindings[i];
        const P = b.P;
        if (P !== curPoly) {
          curPoly = P;
          A0 = ctrlPts[P.tri![0]];
          A1 = ctrlPts[P.tri![1]];
          A2 = ctrlPts[P.tri![2]];
          const e1x = A1[0] - A0[0], e1y = A1[1] - A0[1], e1z = A1[2] - A0[2];
          const e2x = A2[0] - A0[0], e2y = A2[1] - A0[1], e2z = A2[2] - A0[2];
          nx = e1y * e2z - e1z * e2y;
          ny = e1z * e2x - e1x * e2z;
          nz = e1x * e2y - e1y * e2x;
          const invLen = P.or! / (Math.hypot(nx, ny, nz) + 1e-9);
          nx *= invLen;
          ny *= invLen;
          nz *= invLen;
          zOff = P.zo! * PLY_GAP * plyScale;
          if (P.flap) zOff -= Math.sign(P.zo!) * flapSpread * PLY_GAP * plyScale;
        }
        posArr[i * 3 + 0] = A0[0] + (A1[0] - A0[0]) * b.u + (A2[0] - A0[0]) * b.v + nx * zOff;
        posArr[i * 3 + 1] = A0[1] + (A1[1] - A0[1]) * b.u + (A2[1] - A0[1]) * b.v + ny * zOff;
        posArr[i * 3 + 2] = A0[2] + (A1[2] - A0[2]) * b.u + (A2[2] - A0[2]) * b.v + nz * zOff;
        nrmArr[i * 3 + 0] = nx * P.par;
        nrmArr[i * 3 + 1] = ny * P.par;
        nrmArr[i * 3 + 2] = nz * P.par;
      }
    } else {
      const cr = Math.cos(rollAng);
      const sr = Math.sin(rollAng);
      const backBend = 0.16 * Math.sin(Math.PI * remap(V, 0, 0.60));

      for (let i = 0; i < bindings.length; i++) {
        const b = bindings[i];
        const P = b.P;
        let px = b.x;
        let py: number, pz: number, nx = 0, ny: number, nz: number;
        const ay = Math.abs(b.y);

        if (P.front) {
          const ang = rollAng - curl * ay;
          if (Math.abs(curl) < 1e-4) {
            py = cr * ay;
            pz = sr * ay;
          } else {
            py = (sr - Math.sin(ang)) / curl;
            pz = (Math.cos(ang) - cr) / curl;
          }
          pz += PLY_GAP * (1.0 - cr);
          ny = -Math.sin(ang);
          nz = Math.cos(ang);
        } else {
          if (backBend < 1e-4) {
            py = -ay;
            pz = 0;
          } else {
            py = -Math.sin(backBend * ay) / backBend;
            pz = (1.0 - Math.cos(backBend * ay)) / backBend;
          }
          ny = Math.sin(backBend * ay);
          nz = Math.cos(backBend * ay);
        }

        for (let opIdx = 0; opIdx < P.ops.length; opIdx++) {
          const e = hingeMats[P.ops[opIdx]].elements;
          const tx = e[0] * px + e[4] * py + e[8] * pz + e[12];
          const ty = e[1] * px + e[5] * py + e[9] * pz + e[13];
          const tz = e[2] * px + e[6] * py + e[10] * pz + e[14];
          const tnx = e[0] * nx + e[4] * ny + e[8] * nz;
          const tny = e[1] * nx + e[5] * ny + e[9] * nz;
          const tnz = e[2] * nx + e[6] * ny + e[10] * nz;
          px = tx; py = ty; pz = tz;
          nx = tnx; ny = tny; nz = tnz;
        }
        posArr[i * 3 + 0] = px;
        posArr[i * 3 + 1] = py;
        posArr[i * 3 + 2] = pz;
        nrmArr[i * 3 + 0] = nx;
        nrmArr[i * 3 + 1] = ny;
        nrmArr[i * 3 + 2] = nz;
      }
    }
    posAttr.needsUpdate = true;
    nrmAttr.needsUpdate = true;

    const z = quintic(remap(V, 0.0, 0.55));
    const pt = quintic(remap(V, 0.30, 0.98));
    const ht = remap(V, 2.72, 3.20);
    let gt = lerp(0, -builtAspect * 0.5, smooth3(remap(V, 0.12, 0.80)));
    gt = lerp(gt, -0.62, smooth3(remap(V, 1.20, 1.64)));
    gt = lerp(gt, -0.70, smooth3(remap(V, 1.64, 2.00)));
    gt = lerp(gt, -0.38, smooth3(remap(V, 2.00, 2.30)));
    gt = lerp(gt, -0.50, smooth3(remap(V, 2.28, 2.55)));
    gt = lerp(gt, -0.195, smooth3(remap(V, 2.55, 2.90)));

    const rotY =
      -(Math.PI / 2) * smooth3(remap(V, 1.58, 2.02)) -
      (Math.PI / 2) * smooth3(remap(V, 2.20, 2.60)) -
      0.34 * smooth3(remap(V, 2.50, 3.00)) +
      0.12 * Math.sin(V * 2.1) * z * (1.0 - ht);
    const rotX =
      0.30 * smooth3(remap(V, 0.0, 0.50)) * (1.0 - remap(V, 0.90, 1.50)) +
      0.16 * smooth3(remap(V, 1.50, 2.20)) +
      0.12 * Math.sin(V * 1.7 + 1.0) * z * (1.0 - ht);
    const rotZ =
      -(Math.PI / 2) * (1.0 - pt) +
      0.07 * Math.sin(V * 2.6) * z * (1.0 - ht) +
      (1.0 - Math.pow(2 * sat(ht) - 1, 2)) * 0.16;

    let sc = lerp(1.0, 0.74, z);
    sc = lerp(sc, 0.94, smooth3(remap(V, 0.90, 1.60)));
    sc = lerp(sc, 0.80, smooth3(remap(V, 1.60, 2.30)));
    sc = lerp(sc, 0.78, smooth3(remap(V, 2.40, 2.80)));

    let ox = 0.06 * Math.sin(V * 1.3) * z;
    let oy = 0.05 * Math.sin(V * 1.9 + 0.6) * z;
    let oz = -0.10 * z;
    let landRotZ = 0;

    if (ht > 0) {
      const clipX = (anchor.x / 1920) * 2 - 1;
      const clipY = 1 - (anchor.y / 1080) * 2;
      const targetScale = ((anchor.size / 1080) * 2) / 1.79;
      const easeY = ht * ht * (1.15 - 0.15 * ht);
      const easeR = smooth3(ht);
      ox = lerp(ox, clipX * aspect, easeR);
      oy = lerp(oy, clipY, easeY) + 0.22 * Math.sin(Math.PI * Math.pow(ht, 0.7)) * (1.0 - ht);
      oz = lerp(oz, 0, easeR);
      sc = lerp(sc, targetScale, smooth3(Math.pow(ht, 1.15)));
      landRotZ = -anchor.angle * easeR;
    }

    tmpEuler.set(rotX, rotY, 0, 'XYZ');
    tmpQuat.setFromEuler(tmpEuler);
    tmpPos.set(ox, oy, oz);
    tmpScale.set(sc, sc, sc);
    groupMat.compose(tmpPos, tmpQuat, tmpScale);
    tmpMat.makeRotationZ(landRotZ);
    groupMat.multiply(tmpMat);
    tmpMat.makeRotationZ(rotZ);
    groupMat.multiply(tmpMat);
    tmpMat.makeScale(1, lerp(aspect / builtAspect, 1, z), 1);
    groupMat.multiply(tmpMat);
    tmpMat.makeTranslation(0, -gt, 0);
    groupMat.multiply(tmpMat);

    mainGroup.matrix.copy(groupMat);
    shadowGroup.matrix.copy(groupMat);
    mainGroup.matrixWorldNeedsUpdate = true;
    shadowGroup.matrixWorldNeedsUpdate = true;

    tmpPos.set(ox, oy, oz);
    lightCam.position.copy(tmpPos).addScaledVector(uniforms.uKey.value, 4.0);
    lightCam.up.set(0, 1, 0);
    lightCam.lookAt(tmpPos);
    const frust = Math.max(0.35, sc * 2.2);
    lightCam.left = -frust;
    lightCam.right = frust;
    lightCam.top = frust;
    lightCam.bottom = -frust;
    lightCam.updateProjectionMatrix();
    lightCam.updateMatrixWorld();
    uniforms.uLight.value.multiplyMatrices(lightCam.projectionMatrix, lightCam.matrixWorldInverse);

    uniforms.uLit.value = smooth3(remap(V, 0.0, 0.30));
    uniforms.uCr.value.set(
      remap(V, 0.50, 0.80),
      remap(V, 1.00, 1.20),
      remap(V, 1.45, 1.60),
      remap(V, 1.80, 2.30)
    );
    uniforms.uPx.value = 2.0 / Math.max(1, viewH) / sc;
    uniforms.uBrim.value = smooth3(remap(V, 2.55, 3.16));

    const shLift = z * (1.0 - 0.6 * ht);
    compPass.u.uOff.value.set((0.012 * shLift) / aspect, 0.02 * shLift);
    compPass.u.uOff2.value.set((0.030 * shLift) / aspect, 0.055 * shLift);
    compPass.u.uS.value =
      remap(V, 0.02, 0.35) *
      (1.0 - 0.7 * smooth3(remap(V, 1.60, 3.00))) *
      (1.0 - smooth3(remap(V, 3.15, 3.36)));
    compPass.u.uFade.value = 1.0 - smooth3(remap(V, 3.20, 3.34));
  };

  return {
    name: 'fold',
    dur: FOLD_DUR,
    warm(fboA, fboB) {
      this.render({
        A: fboA,
        B: fboB,
        p: 0.48,
        out: gfx.pipeline.pool.ldrOut,
        aspect: fboA.width / Math.max(1, fboA.height),
        time: 0,
      });
    },
    render({ A, B, p, out, aspect, anchor }: TransitionRenderParams) {
      if (p <= 0.001) return gfx.blit(A, out);
      if (p >= 0.999) return gfx.blit(B, out);

      // Borrow `pool.hdrMain` from unified pipeline pool instead of allocating a duplicate full-res 4xMSAA FBO (§3.3.3)
      const layerRt = gfx.borrowHdrLayerTarget();
      const w = layerRt.width;
      const h = layerRt.height;
      shadowMasks.resize(w, h);

      const clampedAsp = Math.min(1.9, Math.max(1.18, aspect));
      if (Math.abs(clampedAsp - builtAspect) > 1e-4) rebuildSheetTopology(clampedAsp);

      cam.aspect = aspect;
      cam.updateProjectionMatrix();

      const targetAnchor = anchor ?? { x: 960, y: 660, size: 320, angle: 0 };
      uniforms.tMip.value = mipA.update(A);
      uniforms.tA.value = A.texture;
      uniforms.uL.value = builtAspect * 2.0;

      updatePose(p, aspect, targetAnchor, h);

      gfx.renderer.setRenderTarget(shadowRt);
      gfx.renderer.setClearColor(0xffffff, 1);
      gfx.renderer.clear(true, true, false);
      gfx.renderer.render(shadowScene, lightCam);

      gfx.renderer.setRenderTarget(layerRt);
      gfx.renderer.setClearColor(0x000000, 0);
      gfx.renderer.clear(true, true, false);
      gfx.renderer.render(mainScene, cam);

      shadowMasks.update(layerRt.texture, 0.006, aspect);
      compPass.u.tLayer.value = layerRt.texture;
      compPass.u.tB.value = B.texture;
      compPass.render(out, false);
    },
    dispose() {
      geo?.dispose();
      paperMat.dispose();
      shadowMat.dispose();
      shadowRt.depthTexture?.dispose();
      shadowRt.dispose();
      shadowMasks.dispose();
      compPass.dispose();
    },
  };
}

export const createTransition = createFoldTransition;
