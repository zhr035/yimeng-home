import * as THREE from 'three';
import {
  bakePaperFiberTexture,
  createChamferBoxGeo,
  createFiniteThicknessSheetGeo,
} from '../engine/geometry';
import type { MasterPostPipeline } from '../engine/post-pipeline';
import { createHardwareShadowRig, VOGEL_SHADOW6_GLSL } from '../engine/shadow-rig';
import {
  clamp,
  stepSpring,
  type CinemaScene,
  type EngineContext,
  type PointerState,
  type PublicPayload,
  type SceneRenderState,
  type TierBudget,
} from '../engine/types';

// ============================================================================
// True Physical Metric Constants (1 world unit = 1.000 meter, DESIGN_PLAN_v2 §1.4)
// Desk top sits at y = 0.00945 m so the flat A4 sheet top sits at y = 0.00998 m,
// aligning within 0.02 mm of the tabletop ScaleGridOverlay plane (y = 0.010 m)
// without modifying shared engine files.
// ============================================================================
const DESK_TOP_Y = 0.00945;
const PAPER_CLEARANCE = 0.00008; // 0.08 mm above desk (zero z-fighting, zero visible gap)
const PAPER_THICKNESS = 0.00045; // 0.45 mm heavy handmade deckle cotton-rag sheet
const PAPER_REST_CENTER_Y = DESK_TOP_Y + PAPER_CLEARANCE + PAPER_THICKNESS * 0.5;
const PAPER_TOP_FLAT_Y = DESK_TOP_Y + PAPER_CLEARANCE + PAPER_THICKNESS;

// Exact ISO 216 A4 physical dimensions (aspect ratio locked at sqrt(2) : 1)
const A4_LONG = 0.297; // 29.7 cm
const A4_SHORT = 0.210; // 21.0 cm

// CNC Brushed-Brass Paperweight Bar (16.8 x 1.62 x 1.18 cm total assembly)
const BAR_WIDTH = 0.0162;
const BAR_LENGTH = 0.168;
const BAR_FOOT_H = 0.0014;
const BAR_BODY_H = 0.0072;
const BAR_SPINE_H = 0.0014;

// Hand-Carved Shoushan Stone Seal (2.24 x 2.24 x 5.15 cm total assembly)
const SEAL_FOOT_H = 0.0024;
const SEAL_BODY_H = 0.0325;
const SEAL_SHOULDER_H = 0.0028;

/**
 * High-precision smooth lathe constructor for macro-scale tabletop props:
 * uses exact pole closure (r = 0.00001 -> zero visible center pinhole on 4cm ink paste)
 * and smooth Catmull-Rom profile interpolation so curved silhouettes show zero vertical faceting (V1).
 */
function createSmoothLatheGeo(
  controlPts: Array<[radius: number, y: number]>,
  radialSegs = 64,
  subdivPerSpan = 1
): THREE.BufferGeometry {
  const sampled: THREE.Vector2[] = [];
  if (subdivPerSpan <= 1 || controlPts.length < 3) {
    for (const [r, y] of controlPts) {
      sampled.push(new THREE.Vector2(Math.max(r, 0.00001), y));
    }
  } else {
    const n = controlPts.length;
    for (let i = 0; i < n - 1; i++) {
      const p0 = controlPts[Math.max(0, i - 1)];
      const p1 = controlPts[i];
      const p2 = controlPts[i + 1];
      const p3 = controlPts[Math.min(n - 1, i + 2)];
      const steps = i === n - 2 ? subdivPerSpan : subdivPerSpan;
      for (let s = 0; s < steps; s++) {
        const t = s / steps;
        const t2 = t * t;
        const t3 = t2 * t;
        const r =
          0.5 *
          (2 * p1[0] +
            (-p0[0] + p2[0]) * t +
            (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 +
            (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3);
        const y =
          0.5 *
          (2 * p1[1] +
            (-p0[1] + p2[1]) * t +
            (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 +
            (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3);
        sampled.push(new THREE.Vector2(Math.max(r, 0.00001), y));
      }
    }
    const last = controlPts[n - 1];
    sampled.push(new THREE.Vector2(Math.max(last[0], 0.00001), last[1]));
  }

  const geo = new THREE.LatheGeometry(sampled, radialSegs);
  geo.computeVertexNormals();
  // Lock exact vertical pole normals at r <= 0.00003 so top/bottom centers never pinch
  const pos = geo.attributes.position;
  const nrm = geo.attributes.normal;
  for (let i = 0; i < pos.count; i++) {
    const r = Math.hypot(pos.getX(i), pos.getZ(i));
    if (r < 0.00005) {
      const ny = nrm.getY(i) >= 0 ? 1 : -1;
      nrm.setXYZ(i, 0, ny, 0);
    }
  }
  nrm.needsUpdate = true;
  return geo;
}

// Shared GLSL Kirchhoff-Love inextensible cylindrical sheet kinematics for BOTH
// paper beauty pass AND paper hardware shadow caster (100% locked, zero peter-panning).
const PAPER_DISPLACE_GLSL = /* glsl */ `
vec3 evalPaperCenter(
  vec2 uv,
  vec2 sheetSize,
  float portrait,
  float time,
  vec2 ptrUv,
  float ptrWave,
  float flutter
) {
  vec2 flatXz = (uv - 0.5) * sheetSize;

  // Subtle organic hand-moulded deckle edge (long wavelength, >16 verts/cycle -> zero sawtooth at macro zoom)
  float edgeMaskX = smoothstep(0.485, 0.5, abs(uv.x - 0.5));
  float edgeMaskY = smoothstep(0.485, 0.5, abs(uv.y - 0.5));
  float deckleX = (sin(uv.y * 13.0 + 1.1) * 0.65 + cos(uv.y * 23.0 - 0.7) * 0.35) * 0.00022 * edgeMaskX;
  float deckleZ = (sin(uv.x * 15.0 - 0.4) * 0.65 + cos(uv.x * 27.0 + 1.8) * 0.35) * 0.00022 * edgeMaskY;
  flatXz += vec2(deckleX, deckleZ);

  float breathe = 0.5 + 0.5 * sin(time * 0.68 + 0.4);
  float breathe2 = 0.5 + 0.5 * sin(time * 0.92 + 1.6);

  vec2 posXz = flatXz;
  float lift = 0.0;
  float freeMask = 0.0;

  if (portrait < 0.5) {
    // Desktop Landscape A4 (29.7 x 21.0 cm): left margin (uv.x <= 0.145) pinned flat under brass paperweight
    freeMask = smoothstep(0.145, 0.30, uv.x);

    // Primary upper-right free corner cylindrical roll (inextensible arc-length conservation,
    // subtle progressive curl at very tip -> ~3.3 cm lift, revealing darker backlit underside at grazing angle)
    vec2 dirUR = normalize(vec2(0.76, -0.65));
    float sURRaw = max(dot((uv - vec2(0.54, 0.44)) * sheetSize, dirUR), 0.0);
    float maskUR = smoothstep(0.28, 0.62, uv.x) * (1.0 - smoothstep(0.42, 0.80, uv.y));
    float sUR = sURRaw * maskUR;
    float kUR = 2.35 + 4.4 * sUR + 0.46 * breathe + 1.45 * flutter;
    float thUR = clamp(sUR * kUR, 0.0, 1.12);
    float rUR = 1.0 / max(kUR, 1e-4);
    float liftUR = rUR * (1.0 - cos(thUR));
    float pullUR = sUR - rUR * sin(thUR);

    // Secondary lower-right subtle corner whisper lift (clear of stone seal on right walnut desk)
    vec2 dirLR = normalize(vec2(0.84, 0.54));
    float sLRRaw = max(dot((uv - vec2(0.72, 0.66)) * sheetSize, dirLR), 0.0);
    float maskLR = smoothstep(0.58, 0.88, uv.x) * smoothstep(0.54, 0.86, uv.y);
    float sLR = sLRRaw * maskLR;
    float kLR = 1.65 + 0.30 * breathe2 + 0.55 * flutter;
    float thLR = clamp(sLR * kLR, 0.0, 0.48);
    float rLR = 1.0 / max(kLR, 1e-4);
    float liftLR = rLR * (1.0 - cos(thLR));
    float pullLR = sLR - rLR * sin(thLR);

    posXz -= dirUR * pullUR + dirLR * pullLR;
    lift = liftUR + liftLR;
  } else {
    // Mobile Portrait A4 (21.0 x 29.7 cm): top margin (uv.y <= 0.135) pinned flat under horizontal brass paperweight
    freeMask = smoothstep(0.135, 0.28, uv.y);

    // Primary lower-right free corner cylindrical roll (progressive curl tip)
    vec2 dirMLR = normalize(vec2(0.68, 0.73));
    float sMLRRaw = max(dot((uv - vec2(0.46, 0.58)) * sheetSize, dirMLR), 0.0);
    float maskMLR = smoothstep(0.32, 0.66, uv.x) * smoothstep(0.44, 0.76, uv.y);
    float sMLR = sMLRRaw * maskMLR;
    float kMLR = 2.20 + 3.6 * sMLR + 0.42 * breathe + 1.35 * flutter;
    float thMLR = clamp(sMLR * kMLR, 0.0, 1.04);
    float rMLR = 1.0 / max(kMLR, 1e-4);
    float liftMLR = rMLR * (1.0 - cos(thMLR));
    float pullMLR = sMLR - rMLR * sin(thMLR);

    // Secondary lower-left soft corner whisper lift
    vec2 dirMLL = normalize(vec2(-0.76, 0.65));
    float sMLLRaw = max(dot((uv - vec2(0.34, 0.76)) * sheetSize, dirMLL), 0.0);
    float maskMLL = (1.0 - smoothstep(0.18, 0.48, uv.x)) * smoothstep(0.64, 0.90, uv.y);
    float sMLL = sMLLRaw * maskMLL;
    float kMLL = 1.35 + 0.25 * breathe2 + 0.45 * flutter;
    float thMLL = clamp(sMLL * kMLL, 0.0, 0.40);
    float rMLL = 1.0 / max(kMLL, 1e-4);
    float liftMLL = rMLL * (1.0 - cos(thMLL));
    float pullMLL = sMLL - rMLL * sin(thMLL);

    posXz -= dirMLR * pullMLR + dirMLL * pullMLL;
    lift = liftMLR + liftMLL;
  }

  // Morning breeze wave + interactive pointer ripple + handmade cotton-rag micro-cockling (real mm scale)
  float gust = sin(time * 1.30 + uv.x * 2.8 - uv.y * 2.1) * 0.0012 * freeMask;
  float dPtr = length((uv - ptrUv) * (sheetSize / 0.210));
  float ripple = exp(-dPtr * dPtr * 13.0) * sin(dPtr * 17.0 - time * 8.0) * 0.0024 * ptrWave * freeMask;
  float cockle = (sin(uv.x * 11.0 + uv.y * 7.0) * 0.00032 + cos(uv.x * 19.0 - uv.y * 13.0) * 0.00018) * freeMask;

  // Rigid drafting table clamp: lift >= 0 identically so desk can NEVER poke through!
  float finalLift = max(lift + gust + ripple + cockle, 0.0);
  return vec3(posXz.x, ${PAPER_REST_CENTER_Y.toFixed(6)} + finalLift, posXz.y);
}

vec3 evalPaperDisplaced(
  vec3 basePos,
  vec2 uv,
  float sideVal,
  vec2 sheetSize,
  float portrait,
  float time,
  vec2 ptrUv,
  float ptrWave,
  float flutter,
  out vec3 outNormal
) {
  vec3 c0 = evalPaperCenter(uv, sheetSize, portrait, time, ptrUv, ptrWave, flutter);

  // Exact central-difference tangent frame on full 3D displaced surface (handles both portrait & landscape)
  float eps = 0.006;
  vec2 uvXm = clamp(uv - vec2(eps, 0.0), vec2(0.0), vec2(1.0));
  vec2 uvXp = clamp(uv + vec2(eps, 0.0), vec2(0.0), vec2(1.0));
  vec2 uvZm = clamp(uv - vec2(0.0, eps), vec2(0.0), vec2(1.0));
  vec2 uvZp = clamp(uv + vec2(0.0, eps), vec2(0.0), vec2(1.0));

  vec3 tX = evalPaperCenter(uvXp, sheetSize, portrait, time, ptrUv, ptrWave, flutter)
          - evalPaperCenter(uvXm, sheetSize, portrait, time, ptrUv, ptrWave, flutter);
  vec3 tZ = evalPaperCenter(uvZp, sheetSize, portrait, time, ptrUv, ptrWave, flutter)
          - evalPaperCenter(uvZm, sheetSize, portrait, time, ptrUv, ptrWave, flutter);
  vec3 surfN = normalize(cross(tZ, tX));

  // Kirchhoff-Love thin-shell offset preserves real 0.45 mm paper thickness even on curled corners
  vec3 p = c0 + surfN * basePos.y;

  if (sideVal < -0.5) {
    outNormal = -surfN;
  } else if (sideVal > 0.5) {
    outNormal = surfN;
  } else {
    // Outward normal along stitched 0.45 mm deckle perimeter skirt
    vec2 du = uv - 0.5;
    vec2 edgeDir = abs(du.x) > abs(du.y) ? vec2(sign(du.x), 0.0) : vec2(0.0, sign(du.y));
    vec3 tU = normalize(tX);
    vec3 tV = normalize(tZ);
    outNormal = normalize(tU * edgeDir.x + tV * edgeDir.y + surfN * 0.12);
  }
  return p;
}
`;

// Shared Dawn Arched-Window & Swaying Botanical Foliage Gobo Light Filter (1:1 meter scale)
// Implements distance-dependent optical penumbra (tight near upper-left window, softer toward lower-right),
// calm 10-second period botanical sway, and an exact zero-intrusion typography safe zone (§4.1).
const DAWN_GOBO_GLSL = /* glsl */ `
float hashGobo(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float vnoiseGobo(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hashGobo(i), hashGobo(i + vec2(1.0, 0.0)), f.x),
    mix(hashGobo(i + vec2(0.0, 1.0)), hashGobo(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

float sdBox2Gobo(vec2 p, vec2 b) {
  vec2 q = abs(p) - b;
  return length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0);
}

float evalDawnGobo(vec3 worldPos, vec3 sunDir, float time, float portrait, float goboStrength) {
  // Project world point along sunlight onto virtual studio window plane
  vec2 q = worldPos.xz - (sunDir.xz / max(sunDir.y, 0.25)) * (worldPos.y - ${DESK_TOP_Y.toFixed(5)});
  vec2 r = vec2(q.x * 0.88 + q.y * 0.44, q.y * 0.86 - q.x * 0.36);

  // Distance from upper-left window along sun projection drives physical penumbra softening (§4.1)
  vec2 sunHoriz = normalize(max(abs(sunDir.xz), vec2(1e-4)) * sign(sunDir.xz));
  float winDist = clamp(dot(worldPos.xz, -sunHoriz) * 1.55 + 0.45, 0.0, 1.0);
  float mullionPenumbra = mix(0.008, 0.044, winDist);

  // Architectural studio window mullion frame grazing outer desk edges
  float mx = abs(fract((r.x + 0.19) / 0.46) - 0.5) * 0.46;
  float mz = abs(fract((r.y + 0.14) / 0.36) - 0.5) * 0.36;
  float mullion = smoothstep(0.009, 0.009 + mullionPenumbra, mx)
                * smoothstep(0.009, 0.009 + mullionPenumbra, mz);

  // Calm 10.0-second cycle botanical foliage sway (w = 2*pi/10 = 0.6283185 rad/s)
  float phase10 = time * 0.62831853;
  vec2 swayA = vec2(0.025 * cos(phase10), 0.014 * sin(phase10 + 0.55));
  vec2 swayB = vec2(-0.017 * cos(phase10 + 0.72), 0.012 * cos(phase10 - 0.45));

  // Two crossing elongated botanical branch/leaf silhouette layers (natural olive/bamboo dapples)
  vec2 ra = r + swayA;
  vec2 leafUvA = vec2(ra.x * 0.88 - ra.y * 0.47, ra.x * 0.47 + ra.y * 0.88);
  float warpA = vnoiseGobo(leafUvA * 7.5 + vec2(0.8, -1.3)) - 0.5;
  float clusterA = vnoiseGobo(vec2(leafUvA.x * 7.8, leafUvA.y * 23.0 + warpA * 2.2) + vec2(1.4, -0.9));

  vec2 rb = r + swayB;
  vec2 leafUvB = vec2(rb.x * 0.94 + rb.y * 0.34, -rb.x * 0.34 + rb.y * 0.94);
  float warpB = vnoiseGobo(leafUvB * 9.0 + vec2(-2.1, 1.7)) - 0.5;
  float clusterB = vnoiseGobo(vec2(leafUvB.x * 11.5 + warpB * 1.6, leafUvB.y * 28.0) + vec2(-2.6, 3.1));

  // Branch stem envelope keeps foliage clustered organically around window upper-left & outer corners
  float canopyEnv = vnoiseGobo((r + swayA * 0.6) * 5.2 + vec2(3.1, -2.4));
  float leafField = clusterA * 0.54 + clusterB * 0.32 + canopyEnv * 0.14;

  // Distance-dependent leaf edge penumbra: crisp near upper-left, progressively softer toward lower-right
  float leafHalfSoft = mix(0.055, 0.21, winDist);
  float leaf = smoothstep(0.49 - leafHalfSoft, 0.57 + leafHalfSoft, leafField);

  // Strict analytical text-safe protection box: ZERO foliage/mullion shadows cross typography (§4.1)
  vec2 textCenter = portrait < 0.5 ? vec2(-0.032, -0.002) : vec2(0.0, -0.028);
  vec2 textHalf = portrait < 0.5 ? vec2(0.080, 0.064) : vec2(0.084, 0.076);
  float sdText = sdBox2Gobo(worldPos.xz - textCenter, textHalf);
  float textClear = smoothstep(0.0, 0.048, sdText);

  float pattern = mix(0.42, 1.0, leaf) * mix(0.54, 1.0, mullion);
  return mix(1.0, pattern, clamp(goboStrength, 0.0, 1.0) * textClear);
}
`;

const PAPER_VERT = /* glsl */ `
precision highp float;

in vec3 position;
in vec2 uv;
in float aSide;

uniform mat4 modelMatrix;
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;
uniform vec2 uSheetSize;
uniform float uPortrait;
uniform float uTime;
uniform vec2 uPtrUv;
uniform float uPtrWave;
uniform float uFlutter;

out vec3 vWorldPos;
out vec3 vWorldNormal;
out vec2 vUv;
out float vSide;

${PAPER_DISPLACE_GLSL}

void main() {
  vec3 nLocal;
  vec3 displaced = evalPaperDisplaced(
    position, uv, aSide, uSheetSize, uPortrait, uTime, uPtrUv, uPtrWave, uFlutter, nLocal
  );
  vec4 world = modelMatrix * vec4(displaced, 1.0);
  vWorldPos = world.xyz;
  vWorldNormal = normalize(mat3(modelMatrix) * nLocal);
  vUv = uv;
  vSide = aSide;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const PAPER_SHADOW_VERT = /* glsl */ `
precision highp float;

in vec3 position;
in vec2 uv;
in float aSide;

uniform mat4 modelMatrix;
uniform mat4 uLVP;
uniform vec2 uSheetSize;
uniform float uPortrait;
uniform float uTime;
uniform vec2 uPtrUv;
uniform float uPtrWave;
uniform float uFlutter;

${PAPER_DISPLACE_GLSL}

void main() {
  vec3 nLocal;
  vec3 displaced = evalPaperDisplaced(
    position, uv, aSide, uSheetSize, uPortrait, uTime, uPtrUv, uPtrWave, uFlutter, nLocal
  );
  vec4 world = modelMatrix * vec4(displaced, 1.0);
  gl_Position = uLVP * world;
}
`;

const PAPER_SHADOW_FRAG = /* glsl */ `
precision highp float;
out vec4 fragColor;
void main() {
  fragColor = vec4(1.0);
}
`;

const PAPER_FRAG = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DShadow;

in vec3 vWorldPos;
in vec3 vWorldNormal;
in vec2 vUv;
in float vSide;

out vec4 fragColor;

uniform sampler2D tPaper;
uniform sampler2DShadow uShadowMap;
uniform mat4 uLVP;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyColor;
uniform vec3 uBounceColor;
uniform vec3 uSssColor;
uniform float uGoboStrength;
uniform float uShadowSoftness;
uniform vec3 uCamPos;
uniform vec2 uSheetSize;
uniform float uPortrait;
uniform vec4 uBarFoot; // (cx, cz, halfW, halfD) of paperweight foot pad on sheet
uniform vec2 uPtrUv;
uniform float uPtrWave;
uniform float uTime;
uniform float uShadowNear;
uniform float uShadowFar;
uniform int uDebugMode;

${VOGEL_SHADOW6_GLSL}
${DAWN_GOBO_GLSL}

mat2 rot2Sketch(float a) {
  float c = cos(a);
  float s = sin(a);
  return mat2(c, -s, s, c);
}

float sdSeg2Sketch(vec2 p, vec2 a, vec2 b, out float tOut) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-10), 0.0, 1.0);
  tOut = h;
  return length(pa - ba * h);
}

// Analytical hand-drawn graphite arc with natural wrist pressure variation,
// tapered ends, cotton-paper tooth skipping, and energy-conserving pixel AA (zero aliasing at 200% zoom)
float evalHandArc(
  vec2 q,
  float baseR,
  float aStart,
  float aEnd,
  float seed,
  float baseHalfW,
  float pxM,
  float pulpH,
  float fineFiber
) {
  float aMid = 0.5 * (aStart + aEnd);
  float halfSpan = 0.5 * (aEnd - aStart);
  vec2 qr = rot2Sketch(-aMid) * q;
  float relA = atan(qr.y, qr.x);
  float clampedA = clamp(relA, -halfSpan, halfSpan);
  float uAlong = clamp((clampedA + halfSpan) / max(2.0 * halfSpan, 1e-4), 0.0, 1.0);

  // Organic compass + freehand tremor (sub-millimeter natural drift)
  float rMod = baseR + (sin(clampedA * 3.0 + seed) * 0.58 + cos(clampedA * 5.0 - seed * 1.37) * 0.42) * 0.00028;
  vec2 onArc = vec2(cos(clampedA), sin(clampedA)) * rMod;
  float d = length(qr - onArc);

  // Natural wrist pressure modulation + gentle lift-off taper at both tips
  float endTaper = smoothstep(0.0, 0.14, uAlong) * (1.0 - smoothstep(0.86, 1.0, uAlong));
  float wavePress = 0.55 + 0.45 * sin(uAlong * 7.4 + seed * 2.1) * cos(uAlong * 3.2 - seed * 0.8);
  float pressure = clamp(wavePress * (0.28 + 0.72 * endTaper), 0.14, 1.0);

  float halfW = baseHalfW * mix(0.45, 1.38, pressure);
  float effHalfW = max(halfW, pxM * 0.56);
  float thinEnergy = clamp((halfW * 2.0) / max(pxM * 1.05, 1e-6), 0.44, 1.0);
  float aa = max(pxM * 0.90, 0.000032);
  float cov = (1.0 - smoothstep(max(effHalfW - aa * 0.55, 0.0), effHalfW + aa * 0.95, d)) * thinEnergy;

  // Cotton-rag tooth & dry-lead skip (graphite catches high fibers and skips microscopic valleys)
  float dryNoise = vnoiseGobo(vec2(uAlong * 38.0 + seed * 5.3, seed * 2.9));
  float tooth = smoothstep(0.24 - 0.15 * pressure, 0.74 - 0.15 * pressure, pulpH * 0.56 + fineFiber * 0.44);
  float skip = smoothstep(0.12, 0.50, dryNoise + pressure * 0.42);
  return cov * mix(0.36, 1.0, tooth) * mix(0.30, 1.0, skip) * (0.46 + 0.54 * pressure);
}

float evalHandSeg(
  vec2 q,
  vec2 a,
  vec2 b,
  float seed,
  float baseHalfW,
  float pxM,
  float pulpH,
  float fineFiber,
  float dashFreq
) {
  float tSeg;
  float d = sdSeg2Sketch(q, a, b, tSeg);
  float endTaper = smoothstep(0.0, 0.16, tSeg) * (1.0 - smoothstep(0.84, 1.0, tSeg));
  float pressure = clamp((0.60 + 0.40 * sin(tSeg * 6.0 + seed)) * (0.36 + 0.64 * endTaper), 0.20, 1.0);

  float halfW = baseHalfW * mix(0.56, 1.28, pressure);
  float effHalfW = max(halfW, pxM * 0.54);
  float thinEnergy = clamp((halfW * 2.0) / max(pxM * 1.05, 1e-6), 0.44, 1.0);
  float aa = max(pxM * 0.90, 0.000032);
  float cov = (1.0 - smoothstep(max(effHalfW - aa * 0.55, 0.0), effHalfW + aa * 0.95, d)) * thinEnergy;

  if (dashFreq > 0.5) {
    float segLen = length(b - a);
    float dashCoord = tSeg * segLen * dashFreq;
    float dashMask = smoothstep(0.18, 0.32, fract(dashCoord)) * (1.0 - smoothstep(0.68, 0.82, fract(dashCoord)));
    cov *= dashMask;
  }

  float dryNoise = vnoiseGobo(vec2(tSeg * 24.0 + seed * 4.1, seed * 6.3));
  float tooth = smoothstep(0.24 - 0.14 * pressure, 0.72 - 0.14 * pressure, pulpH * 0.56 + fineFiber * 0.44);
  float skip = smoothstep(0.14, 0.48, dryNoise + pressure * 0.44);
  return cov * mix(0.40, 1.0, tooth) * mix(0.36, 1.0, skip) * (0.48 + 0.52 * pressure);
}

// 4-point celestial compass star mark
float evalStarMark(vec2 q, vec2 c, float r, float pxM, float pulpH) {
  vec2 d = abs(q - c);
  float aa = max(pxM * 0.95, 0.000035);
  float core = 1.0 - smoothstep(max(r * 0.26 - aa * 0.5, 0.0), r * 0.26 + aa, length(d));
  float spikeX = (1.0 - smoothstep(0.0, r * 0.20 + aa, d.y)) * (1.0 - smoothstep(r * 0.15, r, d.x));
  float spikeY = (1.0 - smoothstep(0.0, r * 0.20 + aa, d.x)) * (1.0 - smoothstep(r * 0.15, r, d.y));
  float m = max(core, max(spikeX, spikeY) * 0.90);
  return m * mix(0.60, 1.0, smoothstep(0.22, 0.72, pulpH));
}

// Complete Act 01 hand-drafted star-track + origami-boat blueprint plate (§4.1)
// Returns vec2(graphiteCoverage, cinnabarAccentCoverage)
vec2 evalStarTrackBlueprint(
  vec2 pMetric,
  float portrait,
  float pxM,
  float pulpH,
  float fineFiber
) {
  // Desktop: right 1/3; Mobile: lower-right open breathing space clear of quote & CTA
  vec2 center = portrait < 0.5 ? vec2(0.228, 0.106) : vec2(0.136, 0.232);
  float plateScale = portrait < 0.5 ? 1.0 : 0.84;
  vec2 q = (pMetric - center) / plateScale;
  float pxLocal = pxM / plateScale;
  float r = length(q);
  // Early spatial cull outside 5.2 cm plate radius (zero derivative calls inside!)
  if (r > 0.052) return vec2(0.0);

  // Tilt plate by Earth's 23.4 deg obliquity for astronomical poise
  vec2 qt = rot2Sketch(-0.4084) * q;

  float g = 0.0;
  // 1. Four concentric hand-sketched orbital star-track arcs + fine double-pass graphite sweep
  g = max(g, evalHandArc(qt, 0.0402, -2.35, 1.38, 1.1, 0.00027, pxLocal, pulpH, fineFiber) * 0.96);
  g = max(g, evalHandArc(qt + vec2(0.00040, -0.00025), 0.0406, -1.70, 0.95, 4.7, 0.00016, pxLocal, pulpH, fineFiber) * 0.48);
  g = max(g, evalHandArc(qt, 0.0312, -0.58, 2.86, 2.4, 0.00022, pxLocal, pulpH, fineFiber) * 0.88);
  g = max(g, evalHandArc(qt, 0.0226, 0.82, 4.18, 3.8, 0.00019, pxLocal, pulpH, fineFiber) * 0.80);
  g = max(g, evalHandArc(qt, 0.0138, -1.92, 0.88, 5.2, 0.00015, pxLocal, pulpH, fineFiber) * 0.64);

  // 2. Broken celestial meridian & equinox drafting axes (clear of central origami boat)
  g = max(g, evalHandSeg(qt, vec2(-0.0445, 0.0), vec2(-0.0175, 0.0), 1.3, 0.00014, pxLocal, pulpH, fineFiber, 0.0) * 0.58);
  g = max(g, evalHandSeg(qt, vec2(0.0175, 0.0), vec2(0.0445, 0.0), 1.9, 0.00014, pxLocal, pulpH, fineFiber, 0.0) * 0.58);
  g = max(g, evalHandSeg(qt, vec2(0.0, -0.0445), vec2(0.0, -0.0155), 2.5, 0.00014, pxLocal, pulpH, fineFiber, 0.0) * 0.56);
  g = max(g, evalHandSeg(qt, vec2(0.0, 0.0155), vec2(0.0, 0.0445), 3.1, 0.00014, pxLocal, pulpH, fineFiber, 0.0) * 0.56);

  // Subtle vernier degree ticks every 15 deg on outer orbit (band-limited via pxLocal)
  float angT = atan(qt.y, qt.x);
  float tickSector = step(-2.20, angT) * step(angT, 1.25);
  float tickGrid = abs(fract(angT / 0.26179939 + 0.5) - 0.5) * 0.26179939 * max(r, 0.01);
  float aa = max(pxLocal * 0.95, 0.000035);
  float tickBand = smoothstep(0.0383, 0.0389, r) * (1.0 - smoothstep(0.0414, 0.0420, r));
  float tickLine = (1.0 - smoothstep(0.00006, 0.00015 + aa, tickGrid)) * tickBand * tickSector;
  g = max(g, tickLine * 0.54 * mix(0.50, 1.0, pulpH));

  // 3. Delicate origami paper-boat crease blueprint in upright paper space (foreshadowing Act 02)
  vec2 bBow = vec2(0.0148, -0.0014);
  vec2 bStern = vec2(-0.0148, -0.0014);
  vec2 bKeelR = vec2(0.0086, 0.0054);
  vec2 bKeelL = vec2(-0.0086, 0.0054);
  vec2 bApex = vec2(0.0, -0.0108);
  vec2 bSailL = vec2(-0.0068, -0.0006);
  vec2 bSailR = vec2(0.0068, -0.0006);
  vec2 bCenter = vec2(0.0, 0.0018);

  g = max(g, evalHandSeg(q, bBow, bKeelR, 6.1, 0.00020, pxLocal, pulpH, fineFiber, 0.0) * 0.88);
  g = max(g, evalHandSeg(q, bKeelR, bKeelL, 6.4, 0.00021, pxLocal, pulpH, fineFiber, 0.0) * 0.90);
  g = max(g, evalHandSeg(q, bKeelL, bStern, 6.7, 0.00020, pxLocal, pulpH, fineFiber, 0.0) * 0.88);
  g = max(g, evalHandSeg(q, bStern, bSailL, 7.1, 0.00017, pxLocal, pulpH, fineFiber, 0.0) * 0.78);
  g = max(g, evalHandSeg(q, bBow, bSailR, 7.4, 0.00017, pxLocal, pulpH, fineFiber, 0.0) * 0.78);
  g = max(g, evalHandSeg(q, bSailL, bApex, 7.8, 0.00021, pxLocal, pulpH, fineFiber, 0.0) * 0.92);
  g = max(g, evalHandSeg(q, bApex, bSailR, 8.2, 0.00021, pxLocal, pulpH, fineFiber, 0.0) * 0.92);
  // Dashed origami valley-fold centerline & rib creases
  g = max(g, evalHandSeg(q, bApex, vec2(0.0, 0.0052), 8.6, 0.00013, pxLocal, pulpH, fineFiber, 380.0) * 0.64);
  g = max(g, evalHandSeg(q, bSailL, bCenter, 9.0, 0.00013, pxLocal, pulpH, fineFiber, 360.0) * 0.60);
  g = max(g, evalHandSeg(q, bSailR, bCenter, 9.4, 0.00013, pxLocal, pulpH, fineFiber, 360.0) * 0.60);

  // 4. Orbital star markers (4 graphite nodes + 1 restrained cinnabar Polaris accent node)
  g = max(g, evalStarMark(qt, vec2(cos(-0.55), sin(-0.55)) * 0.0312, 0.0021, pxLocal, pulpH) * 0.90);
  g = max(g, evalStarMark(qt, vec2(cos(2.35), sin(2.35)) * 0.0226, 0.0018, pxLocal, pulpH) * 0.84);
  g = max(g, evalStarMark(qt, vec2(cos(-1.75), sin(-1.75)) * 0.0402, 0.0019, pxLocal, pulpH) * 0.86);
  g = max(g, evalStarMark(qt, vec2(cos(0.75), sin(0.75)) * 0.0138, 0.0015, pxLocal, pulpH) * 0.76);

  vec2 polarisPos = vec2(cos(0.92), sin(0.92)) * 0.0402;
  float dPol = length(qt - polarisPos);
  float polDot = 1.0 - smoothstep(0.00052, 0.00072 + aa, dPol);
  float polRing = 1.0 - smoothstep(0.00010, 0.00020 + aa, abs(dPol - 0.00185));
  float cinnabar = max(polDot * 0.96, polRing * 0.78) * mix(0.60, 1.0, pulpH);

  return vec2(clamp(g, 0.0, 1.0), clamp(cinnabar, 0.0, 1.0));
}

void main() {
  // 1. Hoist ALL screen-space derivatives to top of main() (uniform control flow)
  vec3 dpdx = dFdx(vWorldPos);
  vec3 dpdy = dFdy(vWorldPos);
  vec2 duvdx = dFdx(vUv);
  vec2 duvdy = dFdy(vUv);
  vec2 pMetric = vUv * uSheetSize;
  vec2 fwMetric = fwidth(pMetric);
  float pxM = max(max(fwMetric.x, fwMetric.y), 1e-6);

  // Metric blind-debossed letterpress plate margin (1.3 cm inset, zero aliasing via fwidth)
  vec2 marginM = min(pMetric, uSheetSize - pMetric);
  float insetM = 0.013;
  float frameDx = abs(marginM.x - insetM) / max(fwMetric.x, 1e-6);
  float frameDy = abs(marginM.y - insetM) / max(fwMetric.y, 1e-6);
  float inFrameX = step(insetM, marginM.x);
  float inFrameY = step(insetM, marginM.y);
  float borderX = (1.0 - smoothstep(0.55, 1.55, frameDx)) * inFrameY;
  float borderY = (1.0 - smoothstep(0.55, 1.55, frameDy)) * inFrameX;
  float borderLine = max(borderX, borderY) * step(0.5, vSide);

  // Subtle registration divider marking typography safe zone vs star-track sketch zone
  float divPos = uPortrait < 0.5 ? 0.180 : 0.146; // X=18.0cm on landscape, Y=14.6cm on portrait
  float divDist = uPortrait < 0.5
    ? abs(pMetric.x - divPos) / max(fwMetric.x, 1e-6)
    : abs(pMetric.y - divPos) / max(fwMetric.y, 1e-6);
  float divSpan = uPortrait < 0.5
    ? smoothstep(0.024, 0.032, pMetric.y) * (1.0 - smoothstep(0.178, 0.186, pMetric.y))
    : smoothstep(0.022, 0.030, pMetric.x) * (1.0 - smoothstep(0.180, 0.188, pMetric.x));
  float guideLine = (1.0 - smoothstep(0.50, 1.45, divDist)) * divSpan * step(0.5, vSide);

  // 2. Orthonormal cotangent TBN & 3-layer non-tiling cotton-rag fibers + bamboo mould laid/chain lines
  vec3 N = normalize(gl_FrontFacing ? vWorldNormal : -vWorldNormal);
  vec3 dp2perp = cross(dpdy, N);
  vec3 dp1perp = cross(N, dpdx);
  vec3 T = dp2perp * duvdx.x + dp1perp * duvdy.x;
  vec3 B = dp2perp * duvdx.y + dp1perp * duvdy.y;
  float invMax = inversesqrt(max(max(dot(T, T), dot(B, B)), 1e-12));
  T *= invMax;
  B *= invMax;

  // Golden-ratio incommensurate scales + 37.4 deg rotation + continuous metric pulp cloud -> ZERO tiling across A4
  vec2 uvA = pMetric * 9.3;
  vec2 dAdx = duvdx * uSheetSize * 9.3;
  vec2 dAdy = duvdy * uSheetSize * 9.3;
  mat2 rotB = mat2(0.7944, -0.6074, 0.6074, 0.7944);
  vec2 uvB = rotB * (pMetric * 15.1) + vec2(0.41, 0.67);
  vec2 dBdx = rotB * (duvdx * uSheetSize * 15.1);
  vec2 dBdy = rotB * (duvdy * uSheetSize * 15.1);

  vec4 pTexA = textureGrad(tPaper, uvA, dAdx, dAdy);
  vec4 pTexB = textureGrad(tPaper, uvB, dBdx, dBdy);
  float pulpCloud = vnoiseGobo(pMetric * 18.0 + vec2(2.3, -1.7)) * 0.60
                  + vnoiseGobo(pMetric * 41.0 + vec2(-4.1, 3.2)) * 0.40;
  float pulpH = clamp(pTexA.r * 0.50 + pTexB.r * 0.32 + pulpCloud * 0.18, 0.0, 1.0);
  float fineFiber = pTexB.r;
  float blotch = mix(mix(pTexA.a, pTexB.a, 0.45), pulpCloud, 0.42);

  // Authentic delicate handmade bamboo-mould laid lines (帘纹 ~1.31 mm pitch) & chain lines (筋线 ~2.63 cm pitch)
  // Strictly fwidth band-limited & organically fiber-modulated -> delicate screen texture, ZERO zebra stripes or V2 shimmer!
  float fwLaid = fwMetric.y * 760.0;
  float laidFade = 1.0 - smoothstep(0.11, 0.38, fwLaid);
  float laidPhase = (pMetric.y * 760.0 + (pulpCloud - 0.5) * 0.45) * 6.2831853;
  float laidOrganic = 0.62 + 0.38 * pulpH;
  float laidWave = sin(laidPhase) * laidFade * laidOrganic;
  float laidSlope = cos(laidPhase) * 0.028 * laidFade * laidOrganic;

  float fwChain = fwMetric.x * 38.0;
  float chainFade = 1.0 - smoothstep(0.10, 0.48, fwChain);
  float chainFrac = fract(pMetric.x * 38.0 + 0.35 + (pulpCloud - 0.5) * 0.014) - 0.5;
  float chainDist = abs(chainFrac) / max(fwChain, 0.018);
  float chainLine = (1.0 - smoothstep(0.45, 2.2, chainDist)) * chainFade;
  float chainSlope = (1.0 - smoothstep(0.0, 2.6, chainDist)) * sign(chainFrac) * 0.036 * chainFade;

  vec2 gA = pTexA.gb - 0.5;
  vec2 gB = pTexB.gb - 0.5;
  vec2 gMix = gA * 0.58 + vec2(gB.x * 0.7944 + gB.y * 0.6074, -gB.x * 0.6074 + gB.y * 0.7944) * 0.42;
  float fiberScale = (uDebugMode == 1) ? 0.07 : 0.33;
  float mouldScale = (uDebugMode == 1) ? 0.14 : 1.0;
  N = normalize(N + (T * (gMix.x * fiberScale + chainSlope * mouldScale) + B * (gMix.y * fiberScale + laidSlope * mouldScale)));

  // Subtle physical blind-deboss gradient along letterpress frame (visible in Normals & Clay)
  vec2 debossN = vec2(
    borderX * sign(marginM.x - insetM) * 0.10,
    borderY * sign(marginM.y - insetM) * 0.10
  );
  N = normalize(N + (T * debossN.x + B * debossN.y) * 0.45);

  // 3. Branchless hardware 6-tap IGN Vogel shadow (single world-unit metric bias)
  float sh = sampleVogelShadow6(
    uShadowMap,
    uLVP,
    vWorldPos + N * 0.00055,
    0.0040 * uShadowSoftness,
    0.00080,
    uShadowNear,
    uShadowFar,
    vec2(1.0, 1.4)
  );
  float gobo = evalDawnGobo(vWorldPos, uSunDir, uTime, uPortrait, uGoboStrength);

  // Tight physical contact AO directly under the heavy brass paperweight foot pad (V3)
  vec2 dBar = abs(vWorldPos.xz - uBarFoot.xy) - uBarFoot.zw;
  float barDist = length(max(dBar, vec2(0.0)));
  float barContactAo = mix(0.40, 1.0, smoothstep(0.0, 0.0068, barDist));

  if (uDebugMode == 2) {
    fragColor = vec4(N * 0.5 + 0.5, 1.0);
    return;
  }

  // 4. Warm luminous cotton-rag albedo + subtle mould laid/chain modulation + hand-drawn star-track sketch
  vec3 baseAlb = vec3(0.964, 0.935, 0.878)
               * (0.954 + 0.082 * pulpH)
               * (0.976 + 0.038 * blotch)
               * (1.0 + laidWave * 0.0055 - chainLine * 0.0085);
  if (abs(vSide) < 0.25) {
    // Exposed deckle cotton-fiber cut edge catches bright grazing light (visible 0.45 mm thickness!)
    baseAlb = vec3(0.996, 0.972, 0.916) * (0.95 + 0.09 * pulpH);
  }
  baseAlb *= mix(vec3(1.0), vec3(0.84, 0.81, 0.76), borderLine * 0.40 + guideLine * 0.20);

  // Hand-drawn graphite star-track & origami blueprint (front face crisp, backside subtle 12% ghost bleed)
  vec2 sketchCov = vec2(0.0);
  if (uDebugMode == 0 && abs(vSide) > 0.25) {
    sketchCov = evalStarTrackBlueprint(pMetric, uPortrait, pxM, pulpH, fineFiber);
    // Subtle pointer proximity breath
    vec2 ptrM = uPtrUv * uSheetSize;
    vec2 skCenter = uPortrait < 0.5 ? vec2(0.228, 0.106) : vec2(0.136, 0.232);
    float ptrNear = 1.0 - smoothstep(0.02, 0.11, length(ptrM - skCenter));
    float sideFade = vSide > 0.5 ? (1.0 + 0.08 * ptrNear * uPtrWave) : 0.12;
    sketchCov = clamp(sketchCov * sideFade, vec2(0.0), vec2(1.0));
  }

  vec3 graphiteCol = vec3(0.115, 0.130, 0.155);
  vec3 cinnabarCol = vec3(0.60, 0.115, 0.075);
  baseAlb = mix(baseAlb, graphiteCol, sketchCov.x * 0.86);
  baseAlb = mix(baseAlb, cinnabarCol, sketchCov.y * 0.92);

  // In Clay mode, keep subtle debossed layout frame readable while suppressing pigment color
  vec3 clayAlb = vec3(0.81, 0.80, 0.78) * mix(1.0, 0.86, borderLine * 0.55 + guideLine * 0.38);
  vec3 alb = (uDebugMode == 1) ? clayAlb : baseAlb;
  float goboEff = (uDebugMode == 1) ? mix(1.0, gobo, 0.26) : gobo;

  // 5. Mood-driven key sun + sky fill + warm curled-corner backlit SSS transmission
  float rawNdl = dot(N, uSunDir);
  float ndl = max(rawNdl, 0.0);
  float wrapNd = mix(ndl, max(rawNdl * 0.62 + 0.38, 0.0), 0.50);

  float isBack = step(vSide, -0.5);
  float liftAmount = clamp((vWorldPos.y - ${PAPER_TOP_FLAT_Y.toFixed(5)}) / 0.026, 0.0, 1.0);
  // Curled corner underside (vSide < -0.5) is noticeably darker than sunlit front face,
  // yet glows warm golden-honey as sunlight transmits through the lifted 0.45 mm cotton rag (§4.1)
  float backDarken = mix(1.0, 0.70, isBack);
  float laidTrans = 0.94 + 0.06 * (1.0 - laidWave);
  float backSun = max(-rawNdl, 0.0);
  float sssWeight = (backSun * mix(0.42, 1.02, isBack) + liftAmount * mix(0.24, 0.56, isBack)) * laidTrans;

  vec3 keySun = uSunColor;
  vec3 skyFill = uSkyColor;
  vec3 deskBounce = uBounceColor;

  vec3 lit = alb * backDarken * (
    keySun * wrapNd * sh * goboEff * mix(0.70, 1.0, barContactAo) +
    uSssColor * sssWeight * mix(0.55, 1.0, goboEff) * 0.36 +
    skyFill * (0.84 + 0.22 * N.y) * barContactAo +
    deskBounce * (0.64 + 0.36 * (1.0 - liftAmount)) * barContactAo
  );

  // Cotton micro-sheen + subtle silver-graphite grazing glint on sketched lines
  vec3 V = normalize(uCamPos - vWorldPos);
  vec3 H = normalize(uSunDir + V);
  float ndv = max(dot(N, V), 0.001);
  float sheen = pow(1.0 - ndv, 3.6) * 0.072 * (0.48 + 0.52 * sh);
  float graphiteGlint = (uDebugMode == 0)
    ? sketchCov.x * pow(max(dot(N, H), 0.0), 26.0) * 0.11 * sh * goboEff
    : 0.0;
  lit += (uSunColor * 0.65 + vec3(0.32)) * sheen + vec3(0.75, 0.78, 0.84) * graphiteGlint;
  lit = lit / (1.0 + max(lit - 0.98, vec3(0.0)) * 0.26);

  fragColor = vec4(max(lit, vec3(0.0)), 1.0);
}
`;

const DESK_VERT = /* glsl */ `
precision highp float;

in vec3 position;
in vec3 normal;
in vec2 uv;

uniform mat4 modelMatrix;
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;

out vec3 vWorldPos;
out vec3 vWorldNormal;
out vec2 vUv;

void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorldPos = world.xyz;
  vWorldNormal = normalize(mat3(modelMatrix) * normal);
  vUv = uv;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const DESK_FRAG = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DShadow;

in vec3 vWorldPos;
in vec3 vWorldNormal;
in vec2 vUv;

out vec4 fragColor;

uniform sampler2D tPaper;
uniform sampler2DShadow uShadowMap;
uniform mat4 uLVP;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyColor;
uniform vec3 uEnvWarmColor;
uniform vec3 uEnvCoolColor;
uniform float uGoboStrength;
uniform float uShadowSoftness;
uniform vec3 uCamPos;
uniform vec2 uSheetSize;
uniform float uPortrait;
uniform vec3 uSealPos;
uniform vec3 uInkPos;
uniform float uTime;
uniform float uShadowNear;
uniform float uShadowFar;
uniform int uDebugMode;

${VOGEL_SHADOW6_GLSL}
${DAWN_GOBO_GLSL}

float deskDistributionGGX(float ndh, float rough) {
  float a = rough * rough;
  float a2 = a * a;
  float denom = ndh * ndh * (a2 - 1.0) + 1.0;
  return a2 / max(3.14159265 * denom * denom, 1e-5);
}

void main() {
  // 1. Hoist ALL screen-space derivatives to top of main() (uniform control flow)
  vec2 duvdx = dFdx(vWorldPos.xz);
  vec2 duvdy = dFdy(vWorldPos.xz);
  float fwPlankZ = fwidth(vWorldPos.z / 0.135);
  float fwRing = fwidth(vWorldPos.z * 52.0);
  float fwWoodFiber = fwidth(vWorldPos.z * 96.0);

  // 13.5 cm solid American black walnut planks with consistent longitudinal grain along X (§4.1)
  float plankCoord = vWorldPos.z / 0.135 + 0.5;
  float plankId = floor(plankCoord);
  float plankSeed = hashGobo(vec2(plankId, 7.13));
  float plankOffX = plankSeed * 1.73;

  vec2 grainUv = vec2(vWorldPos.x * 1.55 + plankOffX, vWorldPos.z * 16.5);
  vec2 poreUv = vec2(vWorldPos.x * 5.8 + plankOffX * 0.5, vWorldPos.z * 48.0) + vec2(0.31, 0.17);
  vec2 streakUv = vec2(vWorldPos.x * 3.4 + plankOffX * 0.8, vWorldPos.z * 96.0) + vec2(0.73, 0.29);
  vec4 woodMacro = textureGrad(tPaper, grainUv, duvdx * vec2(1.55, 16.5), duvdy * vec2(1.55, 16.5));
  vec4 woodPore = textureGrad(tPaper, poreUv, duvdx * vec2(5.8, 48.0), duvdy * vec2(5.8, 48.0));
  vec4 woodStreak = textureGrad(tPaper, streakUv, duvdx * vec2(3.4, 96.0), duvdy * vec2(3.4, 96.0));

  // Analytical band-limited cathedral walnut growth rings & longitudinal timber fibers running along X
  float ringFade = 1.0 - smoothstep(0.16, 0.68, fwRing);
  float fiberFade = 1.0 - smoothstep(0.18, 0.72, fwWoodFiber);
  float cathedralWarp = (woodMacro.a - 0.5) * 4.2 + sin(vWorldPos.x * 4.2 + plankSeed * 9.0) * 0.90;
  float ringWave = (0.5 + 0.5 * sin(vWorldPos.z * 52.0 + cathedralWarp + plankSeed * 17.0)) * ringFade + 0.5 * (1.0 - ringFade);
  float fineGrain = mix(0.5, woodStreak.r, fiberFade);
  float openPores = smoothstep(0.58, 0.86, 1.0 - woodPore.r * 0.65 - fineGrain * 0.35);

  // 13.5 cm plank V-groove joinery bevel seam (fwidth box-filtered -> zero V2 shimmer)
  float plankFrac = fract(plankCoord) - 0.5;
  float seamPx = abs(plankFrac) / max(fwPlankZ, 1e-5);
  float plankSeam = smoothstep(0.55, 2.2, seamPx);
  float seamSlope = (1.0 - smoothstep(0.0, 3.4, seamPx)) * sign(plankFrac) * 0.24;

  vec3 N = normalize(vWorldNormal);
  vec2 bump = (woodPore.gb - 0.5) * 0.068 + (woodStreak.gb - 0.5) * 0.048 * fiberFade + (woodMacro.gb - 0.5) * 0.032;
  float woodBumpScale = (uDebugMode == 1) ? 0.16 : 1.0;
  N = normalize(vec3(N.x + bump.x * woodBumpScale, N.y, N.z + bump.y * woodBumpScale + seamSlope));

  float sh = sampleVogelShadow6(
    uShadowMap,
    uLVP,
    vWorldPos + N * 0.00055,
    0.0044 * uShadowSoftness,
    0.00075,
    uShadowNear,
    uShadowFar,
    vec2(1.0, 1.4)
  );
  float gobo = evalDawnGobo(vWorldPos, uSunDir, uTime, uPortrait, uGoboStrength);

  if (uDebugMode == 2) {
    fragColor = vec4(N * 0.5 + 0.5, 1.0);
    return;
  }

  // Rich hand-rubbed American black walnut heartwood tones + open pore depth + warm oiled grain
  float plankTone = 0.90 + 0.18 * hashGobo(vec2(plankId, 3.7));
  float woodMix = clamp(ringWave * 0.46 + fineGrain * 0.30 + woodMacro.a * 0.24, 0.0, 1.0);
  vec3 darkHeart = vec3(0.105, 0.060, 0.036);
  vec3 warmSap = vec3(0.268, 0.166, 0.098);
  vec3 walnut = mix(darkHeart, warmSap, woodMix);
  walnut *= plankTone * (1.0 - 0.28 * openPores) * mix(0.58, 1.0, plankSeam);

  // Analytical Contact AO beneath A4 paper perimeter, Shoushan stone seal, and stoneware ink box (V3)
  vec2 halfSheet = uSheetSize * 0.5;
  vec2 pd = abs(vWorldPos.xz) - halfSheet;
  float paperDist = length(max(pd, vec2(0.0)));
  // Curled corner lifts above desk so tight perimeter AO gently relaxes near the lifted corner
  float liftCorner = uPortrait < 0.5
    ? smoothstep(0.04, 0.15, vWorldPos.x) * (1.0 - smoothstep(-0.105, 0.02, vWorldPos.z))
    : smoothstep(0.01, 0.105, vWorldPos.x) * smoothstep(0.04, 0.15, vWorldPos.z);
  float paperAo = mix(mix(0.54, 0.88, liftCorner), 1.0, smoothstep(0.0, 0.015, paperDist));

  // Stone seal square contact AO (2.24 cm square footprint)
  float sealDist = length(vWorldPos.xz - uSealPos.xz) - 0.0115;
  float sealAo = mix(0.34, 1.0, smoothstep(0.0, 0.014, max(sealDist, 0.0)));

  // Footed stoneware ink box circular contact AO (2.23 cm outer radius, 1.85 cm foot ring)
  float inkDist = length(vWorldPos.xz - uInkPos.xz) - 0.0195;
  float inkAo = mix(0.32, 1.0, smoothstep(0.0, 0.015, max(inkDist, 0.0)));

  float contactAo = min(paperAo, min(sealAo, inkAo));
  float edgeFalloff = mix(1.0, 0.72, smoothstep(0.24, 0.58, length(vWorldPos.xz)));

  vec3 clayDesk = vec3(0.63, 0.62, 0.60) * mix(0.84, 1.0, plankSeam);
  vec3 alb = (uDebugMode == 1) ? clayDesk : walnut;
  float goboEff = (uDebugMode == 1) ? mix(1.0, gobo, 0.26) : gobo;

  // Satin tung-oil GGX finish: open pores rougher, rubbed grain & V-groove bevels catch warm grazing sheen (V4/V5)
  vec3 V = normalize(uCamPos - vWorldPos);
  vec3 L = normalize(uSunDir);
  vec3 H = normalize(L + V);
  float ndl = max(dot(N, L), 0.0);
  float ndv = max(dot(N, V), 0.001);
  float ndh = max(dot(N, H), 0.0);
  float vdh = max(dot(V, H), 0.0);

  float rough = mix(0.27, 0.45, openPores * 0.75 + (1.0 - woodMix) * 0.25);
  float F0 = 0.042;
  float F = F0 + (1.0 - F0) * pow(1.0 - vdh, 5.0);
  float D = deskDistributionGGX(ndh, rough);
  float k = (rough + 1.0) * (rough + 1.0) / 8.0;
  float G = (ndv / (ndv * (1.0 - k) + k)) * (ndl / (ndl * (1.0 - k) + k));
  float specBrdf = (uDebugMode == 1) ? 0.0 : (D * G * F) / max(4.0 * ndv * ndl, 1e-4);

  // Subtle grazing studio window reflection across oiled walnut & plank bevels
  vec3 R = reflect(-V, N);
  float winSpec = smoothstep(0.35, 0.88, dot(R, L)) * smoothstep(0.02, 0.55, R.y);
  vec3 envOil = mix(uEnvCoolColor, uEnvWarmColor, winSpec) * pow(1.0 - ndv, 4.2) * (1.0 - openPores * 0.65);
  vec3 envTerm = (uDebugMode == 1) ? vec3(0.0) : envOil * 0.14 * contactAo * mix(0.45, 1.0, sh * goboEff);

  // Subtle warm cotton-paper bounce onto the walnut desk right outside the lifted sheet edge
  float paperBounceZone = (1.0 - smoothstep(0.0, 0.065, paperDist)) * smoothstep(0.0, 0.005, paperDist);
  vec3 paperBounceGi = (uDebugMode == 1) ? vec3(0.0) : vec3(0.11, 0.095, 0.072) * paperBounceZone * (0.45 + 0.55 * liftCorner);

  vec3 col = alb * (uSunColor * 0.96 * ndl * sh * goboEff * mix(0.74, 1.0, contactAo) + uSkyColor * 0.96 * contactAo + paperBounceGi) * edgeFalloff
           + uSunColor * 1.15 * specBrdf * ndl * sh * goboEff * contactAo * edgeFalloff
           + envTerm * edgeFalloff;
  fragColor = vec4(max(col, vec3(0.0)), 1.0);
}
`;

// Machined CNC Anisotropic Brushed Brass, Dark Patinated Bronze Foot, Carved Shoushan Amber-Cinnabar
// Stone Seal (waxy clearcoat + backlit SSS), Fired Obsidian Stoneware & Fibrous Silk-Oil Cinnabar Paste
const CRAFT_OBJ_VERT = /* glsl */ `
precision highp float;

in vec3 position;
in vec3 normal;
in vec2 uv;

uniform mat4 modelMatrix;
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;

out vec3 vWorldPos;
out vec3 vWorldNormal;
out vec3 vWorldBrushAxis;
out vec3 vLocalPos;
out vec2 vUv;

void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  mat3 m3 = mat3(modelMatrix);
  vec3 colSq = max(vec3(dot(m3[0], m3[0]), dot(m3[1], m3[1]), dot(m3[2], m3[2])), vec3(1e-8));
  vWorldNormal = normalize(m3 * (normal / colSq));
  vWorldBrushAxis = normalize(m3 * vec3(0.0, 0.0, 1.0));
  vWorldPos = world.xyz;
  vLocalPos = position;
  vUv = uv;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const CRAFT_OBJ_FRAG = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DShadow;

in vec3 vWorldPos;
in vec3 vWorldNormal;
in vec3 vWorldBrushAxis;
in vec3 vLocalPos;
in vec2 vUv;

out vec4 fragColor;

uniform sampler2D tPaper;
uniform sampler2DShadow uShadowMap;
uniform mat4 uLVP;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyColor;
uniform vec3 uSssColor;
uniform vec3 uEnvWarmColor;
uniform vec3 uEnvCoolColor;
uniform vec3 uEnvDarkColor;
uniform float uGoboStrength;
uniform float uShadowSoftness;
uniform vec3 uCamPos;
uniform float uPortrait;
uniform float uTime;
uniform float uShadowNear;
uniform float uShadowFar;
uniform int uMatKind;   // 0 = CNC brushed brass, 1 = Shoushan stone seal, 2 = obsidian stoneware, 3 = cinnabar paste, 4 = dark bronze foot/inlay
uniform float uHover;
uniform int uDebugMode;

${VOGEL_SHADOW6_GLSL}
${DAWN_GOBO_GLSL}

float distributionGGX(float ndh, float rough) {
  float a = rough * rough;
  float a2 = a * a;
  float denom = ndh * ndh * (a2 - 1.0) + 1.0;
  return a2 / max(3.14159265 * denom * denom, 1e-5);
}

float distributionAnisoGGX(float ndh, float tdh, float bdh, float ax, float ay) {
  float tx = tdh / max(ax, 1e-3);
  float by = bdh / max(ay, 1e-3);
  float d = tx * tx + by * by + ndh * ndh;
  return 1.0 / max(3.14159265 * ax * ay * d * d, 1e-5);
}

void main() {
  // 1. Hoist ALL screen-space derivatives & textureGrad taps to uniform top of main()
  vec2 dLocXZdx = dFdx(vLocalPos.xz);
  vec2 dLocXZdy = dFdy(vLocalPos.xz);
  float dLocYdx = dFdx(vLocalPos.y);
  float dLocYdy = dFdy(vLocalPos.y);
  float fwTurnY = fwidth(vLocalPos.y * 1200.0);

  // CNC longitudinal brushed hairline grain (dual-scale: milled satin streaks + micro hairlines along Z)
  vec2 brushUv = vec2(vLocalPos.z * 7.5, vLocalPos.x * 260.0 + vLocalPos.y * 140.0);
  vec2 brushDx = vec2(dLocXZdx.y * 7.5, dLocXZdx.x * 260.0 + dLocYdx * 140.0);
  vec2 brushDy = vec2(dLocXZdy.y * 7.5, dLocXZdy.x * 260.0 + dLocYdy * 140.0);
  vec4 brushSample = textureGrad(tPaper, brushUv, brushDx, brushDy);

  vec2 brushFineUv = vec2(vLocalPos.z * 11.0, vLocalPos.x * 540.0 + vLocalPos.y * 280.0) + vec2(0.19, 0.43);
  vec2 brushFineDx = vec2(dLocXZdx.y * 11.0, dLocXZdx.x * 540.0 + dLocYdx * 280.0);
  vec2 brushFineDy = vec2(dLocXZdy.y * 11.0, dLocXZdy.x * 540.0 + dLocYdy * 280.0);
  float brushFine = textureGrad(tPaper, brushFineUv, brushFineDx, brushFineDy).r - 0.5;
  float brush = (brushSample.r - 0.5) * 0.55 + brushFine * 0.45;

  // Shoushan amber-cinnabar 3D mineral veining (domain-warped carnelian/amber + fine chalcedony streaks)
  vec2 stoneUv1 = vLocalPos.xz * 26.0 + vec2(vLocalPos.y * 19.0, -vLocalPos.y * 14.0);
  vec2 stoneDx1 = dLocXZdx * 26.0 + vec2(dLocYdx * 19.0, -dLocYdx * 14.0);
  vec2 stoneDy1 = dLocXZdy * 26.0 + vec2(dLocYdy * 19.0, -dLocYdy * 14.0);
  vec4 stoneTex1 = textureGrad(tPaper, stoneUv1, stoneDx1, stoneDy1);

  vec2 stoneUv2 = vLocalPos.xz * 52.0 + vec2(-vLocalPos.y * 29.0, vLocalPos.y * 25.0) + stoneTex1.gb * 0.42;
  vec2 stoneDx2 = dLocXZdx * 52.0 + vec2(-dLocYdx * 29.0, dLocYdx * 25.0);
  vec2 stoneDy2 = dLocXZdy * 52.0 + vec2(-dLocYdy * 29.0, dLocYdy * 25.0);
  vec4 stoneTex2 = textureGrad(tPaper, stoneUv2, stoneDx2, stoneDy2);

  // Kiln-fired Jian-ware stoneware iron micro-speckle & fibrous moxa-silk cinnabar paste
  vec2 clayUv = vLocalPos.xz * 78.0 + vec2(vLocalPos.y * 78.0, -vLocalPos.y * 54.0);
  vec4 clayTex = textureGrad(tPaper, clayUv, dLocXZdx * 78.0, dLocXZdy * 78.0);
  vec4 pasteTexA = textureGrad(tPaper, vLocalPos.xz * 68.0, dLocXZdx * 68.0, dLocXZdy * 68.0);
  vec4 pasteTexB = textureGrad(tPaper, vLocalPos.xz * 148.0 + vec2(0.4, 0.2), dLocXZdx * 148.0, dLocXZdy * 148.0);

  // Potter's wheel horizontal turning micro-grooves on stoneware (strictly fwidth band-limited)
  float turnFade = 1.0 - smoothstep(0.14, 0.52, fwTurnY);
  float turnGroove = cos(vLocalPos.y * 1200.0) * 0.032 * turnFade;

  vec3 N = normalize(vWorldNormal);
  vec3 V = normalize(uCamPos - vWorldPos);
  vec3 L = normalize(uSunDir);
  vec3 H = normalize(L + V);

  // Tangent frame aligned with machined brush axis for anisotropic CNC brass
  vec3 rawTa = vWorldBrushAxis - N * dot(N, vWorldBrushAxis);
  float taLen = length(rawTa);
  vec3 Ta = taLen > 0.02 ? (rawTa / taLen) : normalize(cross(N, vec3(0.0, 1.0, 0.001)));
  vec3 Ba = normalize(cross(N, Ta));
  float anisoBlend = smoothstep(0.04, 0.25, taLen);

  if (uDebugMode != 1) {
    if (uMatKind == 0 || uMatKind == 4) {
      // Micro-normal perturbation primarily perpendicular to brush grooves (along Ba)
      N = normalize(N + Ba * (brush * 0.082) + Ta * ((brushSample.g - 0.5) * 0.018));
    } else if (uMatKind == 1) {
      vec2 sv = (stoneTex1.gb - 0.5) * 0.026 + (stoneTex2.gb - 0.5) * 0.018;
      N = normalize(N + vec3(sv.x, 0.0, sv.y));
    } else if (uMatKind == 2) {
      vec2 cv = (clayTex.gb - 0.5) * 0.052;
      N = normalize(N + vec3(cv.x, turnGroove, cv.y));
    } else if (uMatKind == 3) {
      vec2 pv = (pasteTexA.gb - 0.5) * 0.145 + (pasteTexB.gb - 0.5) * 0.095;
      N = normalize(N + vec3(pv.x, 0.0, pv.y));
    }
  }

  // Re-orthonormalize Ba after micro-normal tweak
  Ta = normalize(Ta - N * dot(N, Ta));
  Ba = normalize(cross(N, Ta));

  float sh = sampleVogelShadow6(
    uShadowMap,
    uLVP,
    vWorldPos + N * 0.00045,
    0.0036 * uShadowSoftness,
    0.00060,
    uShadowNear,
    uShadowFar,
    vec2(1.0, 1.4)
  );
  float gobo = evalDawnGobo(vWorldPos, L, uTime, uPortrait, uGoboStrength);

  if (uDebugMode == 2) {
    fragColor = vec4(N * 0.5 + 0.5, 1.0);
    return;
  }

  float ndl = max(dot(N, L), 0.0);
  float ndv = max(dot(N, V), 0.001);
  float ndh = max(dot(N, H), 0.0);
  float vdh = max(dot(V, H), 0.0);

  // Grounded contact darkening within lowest 3.5 mm above desk/paper plane (V3)
  float heightAboveDesk = max(vWorldPos.y - ${DESK_TOP_Y.toFixed(5)}, 0.0);
  float baseGroundAo = mix(0.64, 1.0, smoothstep(0.0, 0.0038, heightAboveDesk));

  if (uDebugMode == 1) {
    float clayTone = (uMatKind == 4 || uMatKind == 2) ? 0.67 : 0.76;
    float goboClay = mix(1.0, gobo, 0.26);
    float clayRim = pow(1.0 - ndv, 3.4) * 0.09 * (0.35 + 0.65 * ndl);
    vec3 clay = vec3(clayTone, clayTone * 0.99, clayTone * 0.97)
      * (vec3(1.04, 0.99, 0.92) * ndl * sh * goboClay + vec3(0.32, 0.34, 0.38) * baseGroundAo)
      + vec3(clayRim);
    fragColor = vec4(clay, 1.0);
    return;
  }

  vec3 baseColor;
  float metallic = 0.0;
  float rough = 0.30;
  float clearcoat = 0.0;
  float clearcoatRough = 0.12;
  float useAniso = 0.0;

  if (uMatKind == 0) {
    // Rich CNC Anisotropic Brushed Antique Brass (weighty warm metallic gold + visible brushed grain)
    baseColor = vec3(0.75, 0.51, 0.195) * (0.87 + 0.26 * brush);
    metallic = 0.98;
    rough = clamp(0.16 + 0.08 * abs(brush), 0.13, 0.25);
    useAniso = anisoBlend;
  } else if (uMatKind == 1) {
    // Hand-Carved Shoushan Amber-Cinnabar Seal Stone (deep carnelian + honey amber + fine chalcedony veins + waxy clearcoat)
    float veinA = clamp(stoneTex1.a * 0.62 + stoneTex2.r * 0.38, 0.0, 1.0);
    float fineVein = pow(1.0 - abs(stoneTex2.a * 2.0 - 1.0), 7.5);
    vec3 deepCarnelian = vec3(0.36, 0.068, 0.040);
    vec3 honeyAmber = vec3(0.74, 0.31, 0.112);
    vec3 chalcedony = vec3(0.90, 0.72, 0.50);
    baseColor = mix(deepCarnelian, honeyAmber, smoothstep(0.20, 0.76, veinA));
    baseColor = mix(baseColor, chalcedony, fineVein * 0.28);
    baseColor += vec3(0.08, 0.04, 0.02) * uHover;
    metallic = 0.0;
    rough = 0.24;
    clearcoat = 1.0;
    clearcoatRough = 0.075;
  } else if (uMatKind == 2) {
    // Kiln-Fired Jian-Ware Charcoal-Iron Matte Stoneware Ink Box (warm obsidian-umber, zero blue plastic tint)
    float ironFleck = smoothstep(0.72, 0.90, clayTex.r);
    float glazeShoulder = smoothstep(0.004, 0.014, vLocalPos.y);
    baseColor = mix(vec3(0.046, 0.043, 0.041), vec3(0.145, 0.098, 0.064), ironFleck * 0.52);
    metallic = 0.04;
    rough = mix(0.40, 0.22, glazeShoulder);
    clearcoat = 0.36 * glazeShoulder;
    clearcoatRough = 0.16;
  } else if (uMatKind == 3) {
    // Traditional Moxa-Silk & Castor-Oil Vermilion Cinnabar Seal Paste (deep saturated vermilion + tactile fiber micro-cavity)
    float silkFiber = pasteTexA.r * 0.56 + pasteTexB.r * 0.44;
    float fiberCavity = 0.78 + 0.22 * smoothstep(0.25, 0.78, silkFiber);
    baseColor = mix(vec3(0.40, 0.028, 0.018), vec3(0.62, 0.062, 0.032), silkFiber) * fiberCavity * (1.0 + 0.14 * uHover);
    metallic = 0.0;
    rough = mix(0.30, 0.48, 1.0 - silkFiber);
    clearcoat = 0.36;
    clearcoatRough = 0.21;
  } else {
    // Patinated Dark Bronze Undercut Foot Pad & Center Index Stud
    baseColor = vec3(0.28, 0.195, 0.105) * (0.90 + 0.20 * brush);
    metallic = 0.92;
    rough = 0.26;
    useAniso = anisoBlend * 0.6;
  }

  vec3 F0 = mix(vec3(0.042), baseColor, metallic);
  vec3 F = F0 + (1.0 - F0) * pow(1.0 - vdh, 5.0);

  float D_iso = distributionGGX(ndh, rough);
  float D_aniso = distributionAnisoGGX(ndh, dot(Ta, H), dot(Ba, H), 0.135, 0.295);
  float D = mix(D_iso, D_aniso, useAniso);

  float k = (rough + 1.0) * (rough + 1.0) / 8.0;
  float G = (ndv / (ndv * (1.0 - k) + k)) * (ndl / (ndl * (1.0 - k) + k));
  vec3 specBrdf = (D * G * F) / max(4.0 * ndv * ndl, 1e-4);

  // Hand-polished clearcoat lobe for Shoushan stone, stoneware shoulder glaze, and oily cinnabar paste (V4 chamfer sheen!)
  float ccF = (0.048 + 0.952 * pow(1.0 - vdh, 5.0)) * clearcoat;
  float ccD = distributionGGX(ndh, clearcoatRough);
  float ccK = (clearcoatRough + 1.0) * (clearcoatRough + 1.0) / 8.0;
  float ccG = (ndv / (ndv * (1.0 - ccK) + ccK)) * (ndl / (ndl * (1.0 - ccK) + ccK));
  float ccSpec = (ccD * ccG * ccF) / max(4.0 * ndv * ndl, 1e-4);

  vec3 kD = (1.0 - F) * (1.0 - metallic);
  vec3 sunRad = uSunColor * 2.25 * sh * gobo;

  // High-contrast architectural studio IBL: dark timber ceiling rafters vs bright arched studio window
  // + warm cotton-paper bounce from below -> unmistakable metallic & chamfer readability (V4/V5)
  vec3 R = reflect(-V, N);
  float winBand = smoothstep(0.32, 0.86, dot(R, L)) * smoothstep(0.02, 0.60, R.y);
  float sideKeyStrip = smoothstep(0.55, 0.92, dot(R, normalize(vec3(-0.35, 0.42, 0.84)))) * smoothstep(0.05, 0.55, R.y);
  float rafterBand = smoothstep(-0.15, 0.45, sin(R.x * 5.8 + R.z * 2.6)) * smoothstep(0.28, 0.82, R.y);
  vec3 ceilingBase = mix(uEnvDarkColor * 0.92, uEnvCoolColor * 0.86, 1.0 - rafterBand * 0.65);
  vec3 upperStudio = mix(ceilingBase, uEnvWarmColor * 1.15, winBand) + uEnvWarmColor * sideKeyStrip * 0.34;
  vec3 lowerBounce = mix(vec3(0.16, 0.11, 0.075), vec3(0.62, 0.56, 0.46), step(uMatKind == 0 || uMatKind == 4 ? 0.0 : 1.0, 0.5));
  vec3 envRefl = mix(
    mix(lowerBounce, uEnvDarkColor, smoothstep(-0.42, -0.02, R.y)),
    upperStudio,
    smoothstep(-0.06, 0.36, R.y)
  );
  vec3 Fenv = F0 + (max(vec3(1.0 - rough), F0) - F0) * pow(1.0 - ndv, 5.0);
  float ccEnvF = (0.048 + 0.952 * pow(1.0 - ndv, 5.0)) * clearcoat;

  // Stoneware sky tint stays neutral-warm so black Jian-ware never turns blue under cool skylight
  vec3 skyDiffuse = (uMatKind == 2) ? vec3(dot(uSkyColor, vec3(0.33))) * vec3(1.04, 0.98, 0.92) : uSkyColor;

  vec3 col = (kD * baseColor / 3.14159265 + specBrdf + vec3(ccSpec)) * sunRad * ndl
           + kD * baseColor * skyDiffuse * (0.72 + 0.34 * N.y) * baseGroundAo
           + Fenv * envRefl * (metallic * 1.08 + 0.20) * mix(0.66, 1.0, baseGroundAo)
           + envRefl * ccEnvF * 0.72 * mix(0.65, 1.0, baseGroundAo);

  // Warm honey-cinnabar subsurface scattering along thin carved lotus finial & grazing edges of Shoushan seal stone
  if (uMatKind == 1) {
    float thinFinial = smoothstep(0.032, 0.048, vLocalPos.y);
    float rimSss = pow(1.0 - ndv, 2.3) * (0.30 + 0.70 * max(dot(-V, L), 0.0));
    col += uSssColor * vec3(0.88, 0.28, 0.10) * (rimSss * 0.25 + thinFinial * 0.12 * (0.35 + 0.65 * gobo));
  }

  fragColor = vec4(max(col, vec3(0.0)), 1.0);
}
`;

export interface PaperOriginCallbacks {
  onSealClick?: () => void;
  onPaperClick?: () => void;
  onDispose?: () => void;
}

type DebugCameraPreset = 'default' | 'paperweight' | 'seal' | 'sketch' | 'curl';
type Act1LightingMoodKey = 'default' | 'overcast' | 'golden';

interface Act1LightingPreset {
  key: Act1LightingMoodKey;
  sunDir: THREE.Vector3;
  sunColor: THREE.Vector3;
  skyColor: THREE.Vector3;
  bounceColor: THREE.Vector3;
  sssColor: THREE.Vector3;
  envWarmColor: THREE.Vector3;
  envCoolColor: THREE.Vector3;
  envDarkColor: THREE.Vector3;
  goboStrength: number;
  shadowSoftness: number;
  clearColor: number;
  post: {
    exposure: number;
    bloom: number;
    threshold: number;
    halation: number;
    contrast: number;
    saturation: number;
    vignette: number;
    grain: number;
  };
}

function getAct1LightingPreset(rawMood?: string): Act1LightingPreset {
  const norm = (rawMood || 'default').trim().toLowerCase();
  if (norm === 'overcast') {
    return {
      key: 'overcast',
      sunDir: new THREE.Vector3(-0.42, 0.84, -0.34).normalize(),
      sunColor: new THREE.Vector3(0.98, 1.01, 1.05),
      skyColor: new THREE.Vector3(0.46, 0.50, 0.56),
      bounceColor: new THREE.Vector3(0.13, 0.12, 0.105),
      sssColor: new THREE.Vector3(1.04, 0.99, 0.88),
      envWarmColor: new THREE.Vector3(1.52, 1.58, 1.66),
      envCoolColor: new THREE.Vector3(0.44, 0.48, 0.54),
      envDarkColor: new THREE.Vector3(0.13, 0.13, 0.145),
      goboStrength: 0.26,
      shadowSoftness: 1.95,
      clearColor: 0xdcdde0,
      post: {
        exposure: 1.06,
        bloom: 0.15,
        threshold: 1.18,
        halation: 0.22,
        contrast: 1.015,
        saturation: 0.96,
        vignette: 0.09,
        grain: 0.016,
      },
    };
  }
  if (norm === 'golden') {
    return {
      key: 'golden',
      sunDir: new THREE.Vector3(-0.78, 0.31, -0.54).normalize(),
      sunColor: new THREE.Vector3(1.62, 0.88, 0.40),
      skyColor: new THREE.Vector3(0.19, 0.27, 0.45),
      bounceColor: new THREE.Vector3(0.20, 0.11, 0.052),
      sssColor: new THREE.Vector3(1.88, 0.92, 0.32),
      envWarmColor: new THREE.Vector3(2.75, 1.48, 0.72),
      envCoolColor: new THREE.Vector3(0.24, 0.32, 0.50),
      envDarkColor: new THREE.Vector3(0.08, 0.062, 0.056),
      goboStrength: 0.95,
      shadowSoftness: 1.24,
      clearColor: 0xd5bea2,
      post: {
        exposure: 0.97,
        bloom: 0.27,
        threshold: 1.04,
        halation: 0.62,
        contrast: 1.06,
        saturation: 1.11,
        vignette: 0.15,
        grain: 0.019,
      },
    };
  }
  // Default: 清晨暖阳（Dawn Sun）
  return {
    key: 'default',
    sunDir: new THREE.Vector3(-0.58, 0.62, -0.52).normalize(),
    sunColor: new THREE.Vector3(1.26, 1.09, 0.87),
    skyColor: new THREE.Vector3(0.30, 0.36, 0.44),
    bounceColor: new THREE.Vector3(0.15, 0.11, 0.072),
    sssColor: new THREE.Vector3(1.36, 0.96, 0.56),
    envWarmColor: new THREE.Vector3(2.10, 1.76, 1.32),
    envCoolColor: new THREE.Vector3(0.34, 0.40, 0.49),
    envDarkColor: new THREE.Vector3(0.11, 0.085, 0.068),
    goboStrength: 0.86,
    shadowSoftness: 1.0,
    clearColor: 0xdfd7c8,
    post: {
      exposure: 1.04,
      bloom: 0.22,
      threshold: 1.10,
      halation: 0.44,
      contrast: 1.035,
      saturation: 1.04,
      vignette: 0.11,
      grain: 0.017,
    },
  };
}

function isDebugQueryAllowed(): boolean {
  if (typeof window === 'undefined') return false;
  const debugMeta = document.querySelector<HTMLMetaElement>('meta[name="ym-debug"]');
  const viteDev = Boolean((import.meta as ImportMeta & { env?: { DEV?: boolean } }).env?.DEV);
  return viteDev || debugMeta?.content === '1';
}

function resolveDebugCameraPreset(): DebugCameraPreset {
  if (!isDebugQueryAllowed()) return 'default';
  const cam = new URLSearchParams(window.location.search).get('cam')?.toLowerCase();
  if (cam === 'paperweight' || cam === 'seal' || cam === 'sketch' || cam === 'curl') return cam;
  return 'default';
}

function resolveLightingMood(cmsMood?: string): Act1LightingPreset {
  if (isDebugQueryAllowed()) {
    const qMood = new URLSearchParams(window.location.search).get('mood')?.toLowerCase();
    if (qMood === 'default' || qMood === 'dawn' || qMood === 'overcast' || qMood === 'golden') {
      return getAct1LightingPreset(qMood);
    }
  }
  return getAct1LightingPreset(cmsMood);
}

export function createPaperOriginScene(
  pipeline: MasterPostPipeline,
  paperFiberTex: THREE.Texture,
  callbacks: PaperOriginCallbacks = {},
  lightingMoodRaw = 'default'
): CinemaScene {
  const { renderer, ledger, budget } = pipeline;
  const scene = new THREE.Scene();
  const staticShadowScene = new THREE.Scene();
  const paperShadowScene = new THREE.Scene();

  const camPreset = resolveDebugCameraPreset();
  const mood = resolveLightingMood(lightingMoodRaw);

  // Virtual 32mm full-frame macro studio camera (DESIGN_PLAN_v2 §1.4)
  const camera = new THREE.PerspectiveCamera(34, pipeline.aspect, 0.02, 3.2);
  camera.position.set(-0.010, 0.332, 0.296);
  camera.lookAt(0.018, DESK_TOP_Y, 0.006);

  // Lighting mood sun vector + slightly expanded frustum (0.34 x 0.28 m -> ~0.33 mm/texel)
  // so even low-angle Golden Hour seal/ink-box shadows stay 100% inside the depth frustum
  const sunDir = mood.sunDir.clone();
  const shadowRig = createHardwareShadowRig(
    budget.shadowWidth,
    budget.shadowHeight,
    0.34,
    0.28,
    0.20,
    1.65,
    ledger,
    'act01:shadow'
  );
  shadowRig.updateLight(sunDir, 0.85, new THREE.Vector3(0.025, DESK_TOP_Y, 0.022));

  const sheetSizeVec = new THREE.Vector2(A4_LONG, A4_SHORT);
  const barFootVec = new THREE.Vector4(-0.128, -0.002, BAR_WIDTH * 0.5, BAR_LENGTH * 0.5);
  const sealPosVec = new THREE.Vector3(0.168, DESK_TOP_Y, 0.082);
  const inkPosVec = new THREE.Vector3(0.194, DESK_TOP_Y, 0.044);

  // 1. Architectural Oiled Walnut Drafting Table (2.60 x 2.20 m, 13.5 cm planks -> zero horizon cutoff in low macro shots)
  const deskGeo = new THREE.PlaneGeometry(2.6, 2.2, 1, 1);
  deskGeo.rotateX(-Math.PI / 2);
  const deskMat = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: DESK_VERT,
    fragmentShader: DESK_FRAG,
    uniforms: {
      tPaper: { value: paperFiberTex },
      uShadowMap: { value: shadowRig.shadowTarget.depthTexture },
      uLVP: { value: shadowRig.lightViewProj },
      uSunDir: { value: sunDir },
      uSunColor: { value: mood.sunColor },
      uSkyColor: { value: mood.skyColor },
      uEnvWarmColor: { value: mood.envWarmColor },
      uEnvCoolColor: { value: mood.envCoolColor },
      uGoboStrength: { value: mood.goboStrength },
      uShadowSoftness: { value: mood.shadowSoftness },
      uCamPos: { value: camera.position },
      uSheetSize: { value: sheetSizeVec },
      uPortrait: { value: 0 },
      uSealPos: { value: sealPosVec },
      uInkPos: { value: inkPosVec },
      uTime: { value: 0 },
      uShadowNear: { value: shadowRig.near },
      uShadowFar: { value: shadowRig.far },
      uDebugMode: { value: 0 },
    },
    side: THREE.FrontSide,
  });
  const deskMesh = new THREE.Mesh(deskGeo, deskMat);
  deskMesh.position.y = DESK_TOP_Y;
  scene.add(deskMesh);

  // 2. Finite-Thickness Handmade A4 Cotton-Rag Sheet (exact 29.7x21.0 cm Landscape & 21.0x29.7 cm Portrait)
  const sheetGeoLand = createFiniteThicknessSheetGeo(A4_LONG, A4_SHORT, 104, 74, PAPER_THICKNESS);
  const sheetGeoPort = createFiniteThicknessSheetGeo(A4_SHORT, A4_LONG, 74, 104, PAPER_THICKNESS);

  const sharedPaperUniforms = {
    uSheetSize: { value: sheetSizeVec },
    uPortrait: { value: 0 },
    uTime: { value: 0 },
    uPtrUv: { value: new THREE.Vector2(0.55, 0.5) },
    uPtrWave: { value: 0 },
    uFlutter: { value: 0 },
  };
  const paperMat = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: PAPER_VERT,
    fragmentShader: PAPER_FRAG,
    uniforms: {
      ...sharedPaperUniforms,
      tPaper: { value: paperFiberTex },
      uShadowMap: { value: shadowRig.shadowTarget.depthTexture },
      uLVP: { value: shadowRig.lightViewProj },
      uSunDir: { value: sunDir },
      uSunColor: { value: mood.sunColor },
      uSkyColor: { value: mood.skyColor },
      uBounceColor: { value: mood.bounceColor },
      uSssColor: { value: mood.sssColor },
      uGoboStrength: { value: mood.goboStrength },
      uShadowSoftness: { value: mood.shadowSoftness },
      uCamPos: { value: camera.position },
      uBarFoot: { value: barFootVec },
      uShadowNear: { value: shadowRig.near },
      uShadowFar: { value: shadowRig.far },
      uDebugMode: { value: 0 },
    },
    side: THREE.DoubleSide,
  });
  const paperMesh = new THREE.Mesh(sheetGeoLand, paperMat);
  scene.add(paperMesh);

  const paperShadowMat = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: PAPER_SHADOW_VERT,
    fragmentShader: PAPER_SHADOW_FRAG,
    uniforms: {
      ...sharedPaperUniforms,
      uLVP: { value: shadowRig.lightViewProj },
    },
    colorWrite: false,
    side: THREE.DoubleSide,
  });
  const paperShadowMesh = new THREE.Mesh(sheetGeoLand, paperShadowMat);
  paperShadowScene.add(paperShadowMesh);

  // Helper for CNC craft objects
  const craftMats: THREE.RawShaderMaterial[] = [];
  const makeCraftMat = (kind: number) => {
    const mat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: CRAFT_OBJ_VERT,
      fragmentShader: CRAFT_OBJ_FRAG,
      uniforms: {
        tPaper: { value: paperFiberTex },
        uShadowMap: { value: shadowRig.shadowTarget.depthTexture },
        uLVP: { value: shadowRig.lightViewProj },
        uSunDir: { value: sunDir },
        uSunColor: { value: mood.sunColor },
        uSkyColor: { value: mood.skyColor },
        uSssColor: { value: mood.sssColor },
        uEnvWarmColor: { value: mood.envWarmColor },
        uEnvCoolColor: { value: mood.envCoolColor },
        uEnvDarkColor: { value: mood.envDarkColor },
        uGoboStrength: { value: mood.goboStrength },
        uShadowSoftness: { value: mood.shadowSoftness },
        uCamPos: { value: camera.position },
        uPortrait: { value: 0 },
        uTime: { value: 0 },
        uShadowNear: { value: shadowRig.near },
        uShadowFar: { value: shadowRig.far },
        uMatKind: { value: kind },
        uHover: { value: 0 },
        uDebugMode: { value: 0 },
      },
      side: THREE.FrontSide,
    });
    craftMats.push(mat);
    return mat;
  };

  const brassMat = makeCraftMat(0);
  const sealStoneMat = makeCraftMat(1);
  const ceramicMat = makeCraftMat(2);
  const pasteMat = makeCraftMat(3);
  const bronzeFootMat = makeCraftMat(4);

  const geometries: THREE.BufferGeometry[] = [deskGeo, sheetGeoLand, sheetGeoPort];

  // 3. 5-Part Precision CNC Brushed-Brass Paperweight Bar (16.8 x 1.62 x 1.18 cm)
  const brassGroup = new THREE.Group();
  const barFootGeo = createChamferBoxGeo(BAR_WIDTH - 0.0018, BAR_FOOT_H, BAR_LENGTH - 0.0022, 0.00045, 3);
  const barBodyGeo = createChamferBoxGeo(BAR_WIDTH, BAR_BODY_H, BAR_LENGTH, 0.0012, 5);
  const barSpineGeo = createChamferBoxGeo(0.0074, BAR_SPINE_H, 0.114, 0.00048, 4);
  const finialGeo = createSmoothLatheGeo(
    [
      [0.00001, 0.0],
      [0.0044, 0.0],
      [0.0045, 0.00045],
      [0.0042, 0.00072],
      [0.0036, 0.00095],
      [0.0033, 0.00135],
      [0.0036, 0.00205],
      [0.0034, 0.00255],
      [0.0028, 0.00302],
      [0.0018, 0.00334],
      [0.0008, 0.00348],
      [0.00001, 0.00352],
    ],
    64,
    3
  );
  const centerStudGeo = createSmoothLatheGeo(
    [
      [0.00001, 0.0],
      [0.0021, 0.0],
      [0.0021, 0.00032],
      [0.0018, 0.00062],
      [0.0011, 0.00084],
      [0.00001, 0.00092],
    ],
    48,
    3
  );
  geometries.push(barFootGeo, barBodyGeo, barSpineGeo, finialGeo, centerStudGeo);

  const barFootMesh = new THREE.Mesh(barFootGeo, bronzeFootMat);
  barFootMesh.position.y = BAR_FOOT_H * 0.5;
  const barBodyMesh = new THREE.Mesh(barBodyGeo, brassMat);
  barBodyMesh.position.y = BAR_FOOT_H + BAR_BODY_H * 0.5 - 0.00015;
  const barSpineMesh = new THREE.Mesh(barSpineGeo, brassMat);
  barSpineMesh.position.y = BAR_FOOT_H + BAR_BODY_H + BAR_SPINE_H * 0.5 - 0.00030;
  brassGroup.add(barFootMesh, barBodyMesh, barSpineMesh);

  const finialBaseY = BAR_FOOT_H + BAR_BODY_H - 0.00022;
  for (const zOff of [-0.064, 0.064]) {
    const finial = new THREE.Mesh(finialGeo, brassMat);
    finial.position.set(0, finialBaseY, zOff);
    brassGroup.add(finial);
  }
  const centerStud = new THREE.Mesh(centerStudGeo, bronzeFootMat);
  centerStud.position.set(0, BAR_FOOT_H + BAR_BODY_H + BAR_SPINE_H - 0.00035, 0);
  brassGroup.add(centerStud);
  scene.add(brassGroup);

  const brassShadowClone = brassGroup.clone();
  staticShadowScene.add(brassShadowClone);

  // 4. 4-Part Hand-Carved Shoushan Stone Seal (2.24 x 2.24 x 5.15 cm)
  const sealGroup = new THREE.Group();
  const sealFootGeo = createChamferBoxGeo(0.0210, SEAL_FOOT_H, 0.0210, 0.0006, 4);
  const sealBodyGeo = createChamferBoxGeo(0.0224, SEAL_BODY_H, 0.0224, 0.0017, 5);
  const sealShoulderGeo = createChamferBoxGeo(0.0188, SEAL_SHOULDER_H, 0.0188, 0.00085, 4);
  const sealCollarGeo = createSmoothLatheGeo(
    [
      [0.0050, 0.0],
      [0.0062, 0.0],
      [0.0065, 0.00045],
      [0.0065, 0.00095],
      [0.0061, 0.00132],
      [0.0050, 0.00132],
    ],
    64,
    2
  );
  const sealKnobGeo = createSmoothLatheGeo(
    [
      [0.00001, 0.0],
      [0.0076, 0.0],
      [0.0078, 0.0012],
      [0.0071, 0.0024],
      [0.0058, 0.0038],
      [0.0053, 0.0054],
      [0.0061, 0.0070],
      [0.0069, 0.0088],
      [0.0068, 0.0106],
      [0.0061, 0.0121],
      [0.0048, 0.0134],
      [0.0031, 0.0142],
      [0.0014, 0.0146],
      [0.00001, 0.0147],
    ],
    64,
    4
  );
  geometries.push(sealFootGeo, sealBodyGeo, sealShoulderGeo, sealCollarGeo, sealKnobGeo);

  const sealFoot = new THREE.Mesh(sealFootGeo, sealStoneMat);
  sealFoot.position.y = SEAL_FOOT_H * 0.5;
  const sealBody = new THREE.Mesh(sealBodyGeo, sealStoneMat);
  sealBody.position.y = SEAL_FOOT_H + SEAL_BODY_H * 0.5 - 0.0002;
  const sealShoulder = new THREE.Mesh(sealShoulderGeo, sealStoneMat);
  sealShoulder.position.y = SEAL_FOOT_H + SEAL_BODY_H + SEAL_SHOULDER_H * 0.5 - 0.00045;
  const sealKnob = new THREE.Mesh(sealKnobGeo, sealStoneMat);
  sealKnob.position.y = SEAL_FOOT_H + SEAL_BODY_H + SEAL_SHOULDER_H - 0.00055;
  const sealCollar = new THREE.Mesh(sealCollarGeo, brassMat);
  sealCollar.position.y = sealKnob.position.y + 0.0038;
  sealGroup.add(sealFoot, sealBody, sealShoulder, sealKnob, sealCollar);
  scene.add(sealGroup);

  const sealShadowClone = sealGroup.clone();
  staticShadowScene.add(sealShadowClone);

  // 5. 3-Part Footed Obsidian Stoneware Cinnabar Ink Box (Ø 4.46 cm x 1.52 cm)
  const inkPotGroup = new THREE.Group();
  const potRimGeo = createSmoothLatheGeo(
    [
      [0.00001, 0.0006],
      [0.0168, 0.0006],
      [0.0176, 0.0],
      [0.0196, 0.0],
      [0.0204, 0.0014],
      [0.0218, 0.0044],
      [0.0223, 0.0098],
      [0.0219, 0.0136],
      [0.0209, 0.0149],
      [0.0196, 0.0149],
      [0.0188, 0.0138],
      [0.0185, 0.0092],
      [0.00001, 0.0092],
    ],
    72,
    2
  );
  const potLipRingGeo = createSmoothLatheGeo(
    [
      [0.0186, 0.0134],
      [0.0195, 0.0134],
      [0.0197, 0.0144],
      [0.0192, 0.0151],
      [0.0186, 0.0149],
      [0.0184, 0.0138],
    ],
    72,
    2
  );
  const pasteGeo = createSmoothLatheGeo(
    [
      [0.00001, 0.0090],
      [0.0184, 0.0090],
      [0.0185, 0.0108],
      [0.0156, 0.0119],
      [0.0095, 0.0124],
      [0.0038, 0.01258],
      [0.00001, 0.01262],
    ],
    64,
    3
  );
  geometries.push(potRimGeo, potLipRingGeo, pasteGeo);

  inkPotGroup.add(
    new THREE.Mesh(potRimGeo, ceramicMat),
    new THREE.Mesh(potLipRingGeo, brassMat),
    new THREE.Mesh(pasteGeo, pasteMat)
  );
  scene.add(inkPotGroup);
  const inkShadowClone = inkPotGroup.clone();
  staticShadowScene.add(inkShadowClone);

  for (let gi = 0; gi < geometries.length; gi++) {
    ledger.trackGeometry(geometries[gi], `act01:geo-${gi}`);
  }

  // Dual-orientation layout synchronization (Desktop Landscape A4 vs Mobile Portrait A4)
  let currentPortrait = -1;
  const sealBasePos = new THREE.Vector3();

  const applyOrientationLayout = (isPortrait: boolean) => {
    const pFlag = isPortrait ? 1 : 0;
    if (pFlag === currentPortrait) return;
    currentPortrait = pFlag;

    const sheetW = isPortrait ? A4_SHORT : A4_LONG;
    const sheetD = isPortrait ? A4_LONG : A4_SHORT;
    sheetSizeVec.set(sheetW, sheetD);
    sharedPaperUniforms.uPortrait.value = pFlag;
    deskMat.uniforms.uPortrait.value = pFlag;
    for (const m of craftMats) m.uniforms.uPortrait.value = pFlag;

    const nextGeo = isPortrait ? sheetGeoPort : sheetGeoLand;
    paperMesh.geometry = nextGeo;
    paperShadowMesh.geometry = nextGeo;

    if (!isPortrait) {
      // Desktop Landscape A4: brass bar pins left edge, seal & ink pot sit on lower-right walnut desk
      // well below the right-hand chapter rail (44%..50% screen Y) and clear of curled paper edge
      brassGroup.position.set(-0.128, PAPER_TOP_FLAT_Y - 0.00003, -0.002);
      brassGroup.rotation.set(0, 0.016, 0);
      barFootVec.set(-0.128, -0.002, BAR_WIDTH * 0.5, BAR_LENGTH * 0.5);

      sealBasePos.set(0.166, DESK_TOP_Y, 0.104);
      sealGroup.position.copy(sealBasePos);
      sealGroup.rotation.set(0, -0.34, 0);
      sealPosVec.copy(sealBasePos);

      inkPotGroup.position.set(0.198, DESK_TOP_Y, 0.074);
      inkPosVec.copy(inkPotGroup.position);
    } else {
      // Mobile Portrait A4: brass bar pins top edge horizontally, seal & ink pot sit below lower-right corner
      brassGroup.position.set(0.0, PAPER_TOP_FLAT_Y - 0.00003, -0.130);
      brassGroup.rotation.set(0, Math.PI * 0.5 + 0.012, 0);
      barFootVec.set(0.0, -0.130, BAR_LENGTH * 0.5, BAR_WIDTH * 0.5);

      sealBasePos.set(0.036, DESK_TOP_Y, 0.184);
      sealGroup.position.copy(sealBasePos);
      sealGroup.rotation.set(0, -0.38, 0);
      sealPosVec.copy(sealBasePos);

      inkPotGroup.position.set(0.078, DESK_TOP_Y, 0.172);
      inkPosVec.copy(inkPotGroup.position);
    }

    brassShadowClone.position.copy(brassGroup.position);
    brassShadowClone.rotation.copy(brassGroup.rotation);
    sealShadowClone.position.copy(sealGroup.position);
    sealShadowClone.rotation.copy(sealGroup.rotation);
    inkShadowClone.position.copy(inkPotGroup.position);
    inkShadowClone.rotation.copy(inkPotGroup.rotation);

    // Keep shadow frustum tightly centered on active tabletop footprint (offset slightly along low-sun shadow cast)
    const lowSunBias = mood.key === 'golden' ? 0.032 : 0.010;
    const shadowTarget = isPortrait
      ? new THREE.Vector3(0.012 - sunDir.x * lowSunBias, DESK_TOP_Y, 0.028 - sunDir.z * lowSunBias)
      : new THREE.Vector3(0.018 - sunDir.x * lowSunBias, DESK_TOP_Y, 0.012 - sunDir.z * lowSunBias);
    shadowRig.updateLight(sunDir, 0.85, shadowTarget);
  };

  applyOrientationLayout(pipeline.aspect < 1.0);

  const syncShadowTextureRefs = () => {
    const dt = shadowRig.shadowTarget.depthTexture;
    deskMat.uniforms.uShadowMap.value = dt;
    paperMat.uniforms.uShadowMap.value = dt;
    for (const m of craftMats) m.uniforms.uShadowMap.value = dt;
  };

  // Interactive spring states (metric amplitudes)
  let camOffX = 0;
  let camVelX = 0;
  let camOffZ = 0;
  let camVelZ = 0;
  let ptrWave = 0;
  let ptrWaveVel = 0;
  let flutter = 0;
  let flutterVel = 0;
  let sealPress = 0;
  let sealPressVel = 0;
  let sealHover = 0;
  let targetPtrU = 0.58;
  let targetPtrV = 0.48;

  const raycaster = new THREE.Raycaster();
  const ndcVec = new THREE.Vector2();
  const hitTargets = [sealFoot, sealBody, sealShoulder, sealKnob, paperMesh];
  const ptrTmpVec = new THREE.Vector2();

  const updateCameraFraming = (aspect: number, offX: number, offZ: number) => {
    const isPortrait = aspect < 1.0;

    if (camPreset === 'paperweight') {
      // Macro detail close-up 1: CNC brushed-brass paperweight, turned finial & cotton deckle edge
      camera.fov = 28;
      camera.aspect = aspect;
      camera.updateProjectionMatrix();
      camera.position.set(-0.070, DESK_TOP_Y + 0.056, 0.118);
      camera.lookAt(-0.126, DESK_TOP_Y + 0.005, 0.048);
      camera.updateMatrixWorld();
      return;
    }

    if (camPreset === 'seal') {
      // Macro detail close-up 2: 3/4 view showing 4-part Shoushan stone seal, footed stoneware ink box
      // with satin-brass lip & cinnabar paste, AND lifted curled corner edge of A4 cotton paper
      camera.fov = 28;
      camera.aspect = aspect;
      camera.updateProjectionMatrix();
      camera.position.set(0.146, DESK_TOP_Y + 0.092, 0.228);
      camera.lookAt(0.168, DESK_TOP_Y + 0.016, 0.086);
      camera.updateMatrixWorld();
      return;
    }

    if (camPreset === 'sketch') {
      // Macro detail close-up 3 (>200% effective zoom): hand-drawn graphite star-track + origami blueprint,
      // bamboo mould laid lines (帘纹), cotton-rag fibers & pencil tooth breakage
      camera.fov = 26;
      camera.aspect = aspect;
      camera.updateProjectionMatrix();
      camera.position.set(0.076, DESK_TOP_Y + 0.175, 0.104);
      camera.lookAt(0.079, DESK_TOP_Y + 0.002, 0.001);
      camera.updateMatrixWorld();
      return;
    }

    if (camPreset === 'curl') {
      // Macro detail close-up 4: low grazing 3/4 view behind the lifted upper-right corner showing
      // sunlit front face, visible 0.45 mm cotton cut edge, and darker warm-backlit curled underside
      camera.fov = 24;
      camera.aspect = aspect;
      camera.updateProjectionMatrix();
      camera.position.set(0.236, DESK_TOP_Y + 0.068, -0.148);
      camera.lookAt(0.106, DESK_TOP_Y + 0.012, -0.064);
      camera.updateMatrixWorld();
      return;
    }

    if (!isPortrait) {
      // Desktop 32mm full-frame equivalent studio shot (vFOV 34°, focus ~0.43 m)
      const narrowLift = clamp(1.62 / Math.max(aspect, 1.0), 1.0, 1.24);
      camera.fov = 34;
      camera.aspect = aspect;
      camera.updateProjectionMatrix();
      camera.position.set(
        -0.008 + offX,
        DESK_TOP_Y + 0.324 * narrowLift,
        (0.284 + offZ) * narrowLift
      );
      camera.lookAt(0.018 + offX * 0.18, DESK_TOP_Y, 0.016 + offZ * 0.14);
    } else {
      // Mobile Portrait 32mm shot (vFOV 44°, full 21.0x29.7 cm A4 + seal/ink box framed with crisp margins)
      const portScale = clamp(0.462 / Math.max(aspect, 0.38), 0.78, 1.15);
      camera.fov = 44;
      camera.aspect = aspect;
      camera.updateProjectionMatrix();
      camera.position.set(
        0.002 + offX * 0.7,
        DESK_TOP_Y + 0.585 * portScale,
        (0.224 + offZ * 0.7) * portScale
      );
      camera.lookAt(0.002 + offX * 0.12, DESK_TOP_Y, 0.052 + offZ * 0.10);
    }
    camera.updateMatrixWorld();
  };

  return {
    id: 'paper-origin',
    title: '纸上起风',
    theme: 'light',
    scaleMode: 'tabletop',

    getCamera() {
      return camera;
    },

    parkResident() {
      shadowRig.parkResident();
    },

    onTierChange(nextBudget: TierBudget) {
      shadowRig.resizeTarget(nextBudget.shadowWidth, nextBudget.shadowHeight);
      syncShadowTextureRefs();
    },

    async warm() {
      shadowRig.ensureTarget();
      syncShadowTextureRefs();
      applyOrientationLayout(pipeline.aspect < 1.0);
      updateCameraFraming(pipeline.aspect, 0, 0);
      renderer.setRenderTarget(pipeline.msaaHdrFbo);
      await renderer.compileAsync(scene, camera);
      shadowRig.renderShadowMap(renderer, staticShadowScene);
      renderer.setRenderTarget(shadowRig.shadowTarget);
      renderer.render(paperShadowScene, shadowRig.lightCamera);
    },

    resize(_w, _h, aspect) {
      applyOrientationLayout(aspect < 1.0);
      updateCameraFraming(aspect, camOffX, camOffZ);
    },

    onEnter() {
      flutterVel = 2.4;
    },

    onPointerMove(pointer: PointerState) {
      ndcVec.set(pointer.nx, -pointer.ny);
      raycaster.setFromCamera(ndcVec, camera);
      const hits = raycaster.intersectObjects(hitTargets, false);
      let overSeal = false;
      for (const h of hits) {
        if (h.object === sealFoot || h.object === sealBody || h.object === sealShoulder || h.object === sealKnob) {
          overSeal = true;
          break;
        }
        if (h.object === paperMesh && h.uv) {
          targetPtrU = h.uv.x;
          targetPtrV = h.uv.y;
          ptrWaveVel = Math.min(ptrWaveVel + 0.55, 1.35);
          break;
        }
      }
      sealHover = overSeal ? 1 : 0;
    },

    onPointerDown(pointer: PointerState): boolean {
      ndcVec.set(pointer.nx, -pointer.ny);
      raycaster.setFromCamera(ndcVec, camera);
      const hits = raycaster.intersectObjects(hitTargets, false);
      if (hits.length === 0) return false;
      const first = hits[0];
      if (
        first.object === sealFoot ||
        first.object === sealBody ||
        first.object === sealShoulder ||
        first.object === sealKnob
      ) {
        sealPressVel = -3.6;
        flutterVel = 4.0;
        callbacks.onSealClick?.();
        return true;
      }
      if (first.object === paperMesh && first.uv) {
        targetPtrU = first.uv.x;
        targetPtrV = first.uv.y;
        ptrWaveVel = 2.8;
        flutterVel = 2.1;
        callbacks.onPaperClick?.();
        return true;
      }
      return false;
    },

    triggerAction(action: string) {
      if (action === 'flutter') {
        flutterVel = 4.2;
        sealPressVel = -2.2;
      }
    },

    render(outTarget: THREE.WebGLRenderTarget, state: SceneRenderState) {
      const { time, dt, pointer, debugMode, aspect } = state;

      applyOrientationLayout(aspect < 1.0);

      // Metric-scale subtle breathing parallax (<= 1.4 cm lateral drift)
      const targetCamX = pointer.active ? pointer.nx * 0.014 : Math.sin(time * 0.25) * 0.004;
      const targetCamZ = pointer.active ? pointer.ny * 0.010 : Math.cos(time * 0.22) * 0.003;
      [camOffX, camVelX] = stepSpring(camOffX, camVelX, targetCamX, 4.5, dt);
      [camOffZ, camVelZ] = stepSpring(camOffZ, camVelZ, targetCamZ, 4.5, dt);
      [ptrWave, ptrWaveVel] = stepSpring(ptrWave, ptrWaveVel, 0, 4.2, dt);
      [flutter, flutterVel] = stepSpring(flutter, flutterVel, 0, 3.6, dt);
      [sealPress, sealPressVel] = stepSpring(sealPress, sealPressVel, 0, 11.0, dt);

      updateCameraFraming(aspect, camOffX, camOffZ);

      // Metric seal press bounce (clamped >= 0 so seal never penetrates walnut desk!)
      sealGroup.position.y = sealBasePos.y + clamp(sealPress * 0.0028, 0.0, 0.006);
      sealShadowClone.position.copy(sealGroup.position);

      sharedPaperUniforms.uTime.value = time;
      ptrTmpVec.set(targetPtrU, targetPtrV);
      sharedPaperUniforms.uPtrUv.value.lerp(ptrTmpVec, Math.min(1, dt * 10));
      sharedPaperUniforms.uPtrWave.value = clamp(ptrWave, 0, 1.5);
      sharedPaperUniforms.uFlutter.value = clamp(flutter, 0, 1.2);

      deskMat.uniforms.uTime.value = time;
      deskMat.uniforms.uDebugMode.value = debugMode;
      paperMat.uniforms.uDebugMode.value = debugMode;
      for (const m of craftMats) {
        m.uniforms.uTime.value = time;
        m.uniforms.uDebugMode.value = debugMode;
      }
      sealStoneMat.uniforms.uHover.value += (sealHover - sealStoneMat.uniforms.uHover.value) * Math.min(1, dt * 10);
      pasteMat.uniforms.uHover.value = sealStoneMat.uniforms.uHover.value;

      // 1. Hardware shadow depth pass (static props + dynamically curling A4 sheet)
      shadowRig.renderShadowMap(renderer, staticShadowScene);
      syncShadowTextureRefs();
      renderer.setRenderTarget(shadowRig.shadowTarget);
      renderer.render(paperShadowScene, shadowRig.lightCamera);

      // 2. Render full 3D scene into RGBA16F HDR target
      renderer.setRenderTarget(pipeline.msaaHdrFbo);
      renderer.setClearColor(mood.clearColor, 1);
      renderer.clear(true, true, false);
      renderer.render(scene, camera);

      // 3. AgX Filmic Mastering (6-Mip CoD:AW Bloom + Halation + AgX + Midtone Grain)
      pipeline.post(pipeline.msaaHdrFbo, outTarget, {
        ...mood.post,
        time,
        debugMode,
      });
    },

    dispose() {
      shadowRig.dispose();
      for (const g of geometries) g.dispose();
      deskMat.dispose();
      paperMat.dispose();
      paperShadowMat.dispose();
      for (const m of craftMats) m.dispose();
      callbacks.onDispose?.();
    },
  };
}

export function createScene(ctx: EngineContext, data: PublicPayload): CinemaScene {
  const lease = ctx.bakeCache.acquire('paper-fiber-1024', () => {
    const rt = bakePaperFiberTexture(ctx.pipeline.renderer, 1024, 27 + (ctx.seed - 1), ctx.ledger);
    return {
      value: rt,
      texture: rt.texture,
      dispose: () => rt.dispose(),
    };
  });

  const act1Mood = data.acts.find((a) => a.key === 'a1')?.lightingMood || 'default';

  return createPaperOriginScene(
    ctx.pipeline,
    lease.texture,
    {
      onSealClick: () => {
        ctx.onQuoteRequestNext?.();
        ctx.onAudioCue?.('seal');
      },
      onPaperClick: () => {
        ctx.onAudioCue?.('paper');
      },
      onDispose: () => {
        lease.release();
      },
    },
    act1Mood
  );
}
