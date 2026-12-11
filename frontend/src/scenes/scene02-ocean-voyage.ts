import * as THREE from 'three';
import {
  bakePaperFiberTexture,
  createBoatRayTriUniform,
  createChamferBoxGeo,
  createHalfSpaceClippedRockGeometry,
  createLatheProfileGeo,
  createOrigamiBoatGeometry,
  updateBoatWorldTriangles,
} from '../engine/geometry';
import type { MasterPostPipeline } from '../engine/post-pipeline';
import {
  clamp,
  stepSpring,
  type CinemaScene,
  type EngineContext,
  type OrigamiAnchorRect,
  type PointerState,
  type ProjectedAnchor,
  type PublicPayload,
  type PublicSite,
  type SceneRenderState,
  type SiteItem,
} from '../engine/types';
import { OceanSpectrumBaker } from './ocean/ocean-baker';

const FULLSCREEN_VERT = /* glsl */ `
precision highp float;
in vec3 position;
out vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

// Fullscreen heightfield raymarched coastal ocean + sky hemisphere + exact perspective gl_FragDepth
// so 3D origami boat, 9-plane basalt islets & CNC brass space beacons integrate with 100% real waterline occlusion.
const COASTAL_OCEAN_FRAG = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D tWaveA;
uniform sampler2D tWaveB;
uniform sampler2D tCaustics;
uniform sampler2D tNoise;
uniform sampler2D tSky;

uniform vec4 uSw0, uSw1, uSw2;
uniform vec4 uRipples[4];   // (worldX, worldZ, startTime, strength)
uniform vec3 uIslets[4];    // (worldX, worldZ, radius) for natural shoreline foam collars
uniform int uIsletCount;
uniform vec3 uBoatPos;
uniform float uSeaLevel;
uniform float uWaveTop;
uniform float uTime;
uniform float uQuality;
uniform float uChopAmp;
uniform float uFoamThreshold;
uniform vec3 uSunDir;
uniform vec3 uSunUnderDir;
uniform vec3 uSunColor;
uniform vec3 uCamPos, uCamFwd, uCamRight, uCamUp;
uniform mat4 uViewProj;
uniform int uDebugMode;

const vec3 WATER_SIGMA = vec3(0.30, 0.085, 0.10);

float fresnelDielectric(float cosIncident, float etaIncident, float etaTransmitted) {
  float ci = clamp(abs(cosIncident), 0.0, 1.0);
  float sinT2 = (etaIncident * etaIncident) / (etaTransmitted * etaTransmitted) * max(0.0, 1.0 - ci * ci);
  if (sinT2 >= 1.0) return 1.0;
  float ct = sqrt(max(0.0, 1.0 - sinT2));
  float rs = (etaIncident * ci - etaTransmitted * ct) / max(etaIncident * ci + etaTransmitted * ct, 1e-6);
  float rp = (etaTransmitted * ci - etaIncident * ct) / max(etaTransmitted * ci + etaIncident * ct, 1e-6);
  return clamp(0.5 * (rs * rs + rp * rp), 0.0, 1.0);
}

float evalSwell(vec2 xz, out vec2 slope) {
  float a0 = dot(uSw0.xy, xz) + uSw0.w;
  float a1 = dot(uSw1.xy, xz) + uSw1.w;
  float a2 = dot(uSw2.xy, xz) + uSw2.w;
  float h = uSw0.z * (cos(a0) + 0.16 * cos(2.0 * a0))
          + uSw1.z * (cos(a1) + 0.16 * cos(2.0 * a1))
          + uSw2.z * (cos(a2) + 0.16 * cos(2.0 * a2));
  slope = -uSw0.xy * uSw0.z * (sin(a0) + 0.32 * sin(2.0 * a0))
          -uSw1.xy * uSw1.z * (sin(a1) + 0.32 * sin(2.0 * a1))
          -uSw2.xy * uSw2.z * (sin(a2) + 0.32 * sin(2.0 * a2));
  return h;
}

float evalInteractiveRipples(vec2 xz, out vec2 rSlope) {
  float h = 0.0;
  rSlope = vec2(0.0);
  for (int i = 0; i < 4; i++) {
    vec4 rp = uRipples[i];
    float age = uTime - rp.z;
    if (rp.w > 0.001 && age > 0.0 && age < 4.5) {
      vec2 dv = xz - rp.xy;
      float d = length(dv);
      float front = age * 4.2;
      float env = exp(-age * 0.95) * exp(-pow((d - front) * 0.55, 2.0)) * rp.w;
      float phase = (d - front) * 4.8;
      h += sin(phase) * env * 0.095;
      vec2 dir = dv / max(d, 1e-4);
      rSlope += dir * (cos(phase) * 4.8) * env * 0.095;
    }
  }
  return h;
}

float evalOceanHeight(vec2 xz) {
  vec2 dummy;
  vec2 rDummy;
  float calm = mix(0.28, 1.0, smoothstep(0.6, 4.2, length(xz - uBoatPos.xz)));
  return uSeaLevel
       + evalSwell(xz, dummy)
       + textureLod(tWaveA, xz / 46.0, 0.0).x * calm
       + evalInteractiveRipples(xz, rDummy);
}

float traceOceanSurface(vec3 ro, vec3 rd, float tMax) {
  float topY = uSeaLevel + uWaveTop;
  float t = 0.0;
  if (ro.y > topY) {
    if (rd.y >= -1e-4) return -1.0;
    t = (topY - ro.y) / rd.y;
  }
  float horiz = length(rd.xz);
  float slopeBound = 0.48;
  float prevT = t;
  int maxSteps = int(84.0 * clamp(uQuality, 0.6, 1.0));

  for (int i = 0; i < 92; i++) {
    if (i >= maxSteps) break;
    vec3 p = ro + rd * t;
    if (rd.y > 0.0 && p.y > topY) return -1.0;
    float d = p.y - evalOceanHeight(p.xz);
    if (d < 0.0006 * t + 0.0009) {
      float a = prevT, b = t;
      for (int k = 0; k < 7; k++) {
        float m = 0.5 * (a + b);
        if ((ro + rd * m).y < evalOceanHeight((ro + rd * m).xz)) b = m;
        else a = m;
      }
      return b;
    }
    prevT = t;
    t += max(d / (slopeBound * horiz - rd.y + 0.025) * 0.95, 0.015 + 0.022 * t);
    if (t > tMax) break;
  }
  return -1.0;
}

vec3 evalWaterNormal(vec3 p, float dist, out float rough, out float crestFoam) {
  float px = dist * 0.0011;
  float lodA = max(log2(max(px * 256.0 / 46.0, 1e-3)), 0.0);
  float lodB = max(log2(max(px * 512.0 / 5.7 * 2.2, 1e-3)), 0.0);

  vec4 wA  = textureLod(tWaveA, p.xz / 46.0, lodA);
  vec4 wB1 = textureLod(tWaveB, p.xz / 5.7, lodB);
  vec4 wB2 = textureLod(tWaveB, (mat2(0.8, 0.6, -0.6, 0.8) * p.xz) / (5.7 * 2.63) + uTime * 0.01, max(lodB - 1.3, 0.0));

  float gust = mix(0.68, 1.32, smoothstep(0.35, 0.65, textureLod(tNoise, p.xz * 0.0075 + uTime * 0.004, 1.0).w));
  vec2 swellSlope;
  evalSwell(p.xz, swellSlope);
  vec2 rSlope;
  evalInteractiveRipples(p.xz, rSlope);

  float calm = mix(0.32, 1.0, smoothstep(0.6, 4.2, length(p.xz - uBoatPos.xz)));
  vec2 slope = swellSlope + wA.yz * calm + (wB1.yz + wB2.yz * 0.68) * uChopAmp * gust * calm + rSlope;
  crestFoam = 1.0 - smoothstep(uFoamThreshold - 0.22, uFoamThreshold, wA.w);
  rough = clamp(0.03 + 0.055 * log2(1.0 + dist * 0.25) * (0.50 + uChopAmp * 0.55), 0.03, 0.36);
  return normalize(vec3(-slope.x, 1.0, -slope.y));
}

vec3 sampleSkyHemisphere(vec3 d, float lod) {
  float y = max(d.y, 0.0);
  return textureLod(tSky, vec2(atan(d.x, -d.z) / 6.2831853 + 0.5, sqrt(y)), lod).rgb;
}

float evalSeabedY(vec2 xz) {
  float ripple = (textureLod(tNoise, xz * 0.035, 1.0).w - 0.5) * 0.42
               + (textureLod(tNoise, xz * 0.09 + 0.3, 1.0).x - 0.5) * 0.18;
  float shoal = 0.0;
  for (int i = 0; i < 4; i++) {
    if (i < uIsletCount) {
      float di = length(xz - uIslets[i].xy);
      shoal = max(shoal, exp(-di * di / (uIslets[i].z * uIslets[i].z * 3.2)) * 2.0);
    }
  }
  return (uSeaLevel - 2.65) + ripple + shoal - smoothstep(12.0, 72.0, length(xz)) * 5.8;
}

float sampleProjectedCaustics(vec3 worldPos, float waterDepth) {
  vec2 q = worldPos.xz - (uSunUnderDir.xz / max(uSunUnderDir.y, 0.2)) * (worldPos.y - uSeaLevel);
  float lod = clamp(1.2 + waterDepth * 0.22, 0.0, 4.0);
  float c1 = textureLod(tCaustics, q / 5.7, lod).x;
  float c2 = textureLod(tCaustics, (mat2(0.8, 0.6, -0.6, 0.8) * q) / (5.7 * 1.73) + 0.37, lod).x;
  return pow(max(0.55 * (c1 + c2), 0.0), 1.5);
}

float evalFoamLace(vec2 xz, float coverage, float lod) {
  float f1 = textureLod(tNoise, xz * 0.31 + uTime * vec2(0.006, -0.004), lod).y;
  float f2 = textureLod(tNoise, xz * 0.83 - uTime * vec2(0.010,  0.006), lod + 1.4).y;
  float cl = textureLod(tNoise, xz * 0.055, 0.0).x;
  float lace = (f1 * 0.62 + f2 * 0.50) * (0.60 + 0.80 * cl) + coverage * 0.15;
  return smoothstep(1.0 - coverage, 1.25 - coverage * 0.75, lace);
}

void main() {
  vec2 ndc = vUv * 2.0 - 1.0;
  vec3 rd = normalize(uCamFwd + ndc.x * uCamRight + ndc.y * uCamUp);

  float tHit = traceOceanSurface(uCamPos, rd, 380.0);
  if (tHit < 0.0) {
    gl_FragDepth = 0.99999;
    if (uDebugMode == 2) {
      fragColor = vec4(normalize(rd) * 0.5 + 0.5, 1.0);
    } else if (uDebugMode == 1) {
      float h = pow(1.0 - max(rd.y, 0.0), 2.0);
      fragColor = vec4(mix(vec3(0.74, 0.75, 0.77), vec3(0.90, 0.89, 0.86), h), 1.0);
    } else {
      fragColor = vec4(sampleSkyHemisphere(rd, 0.0), 1.0);
    }
    return;
  }

  vec3 p = uCamPos + rd * tHit;
  vec4 clip = uViewProj * vec4(p, 1.0);
  gl_FragDepth = clamp((clip.z / max(clip.w, 1e-6)) * 0.5 + 0.5, 0.0, 0.99995);

  float rough, crestFoam;
  vec3 N = evalWaterNormal(p, tHit, rough, crestFoam);
  vec3 V = -rd;

  if (uDebugMode == 2) {
    fragColor = vec4(N * 0.5 + 0.5, 1.0);
    return;
  }
  if (uDebugMode == 1) {
    float ndl = max(dot(N, uSunDir), 0.0);
    vec3 clay = vec3(0.68, 0.70, 0.72) * (vec3(1.0, 0.96, 0.90) * ndl + vec3(0.32, 0.34, 0.38));
    fragColor = vec4(clay, 1.0);
    return;
  }

  float cosI = max(dot(N, V), 0.02);
  float F = fresnelDielectric(cosI, 1.0, 1.333) * (1.0 - rough * 0.55);

  // 1. Sky reflection + 2600-power pinpoint diamond sun glints
  vec3 R = reflect(rd, N);
  R = normalize(vec3(R.x, abs(R.y) + 0.01, R.z));
  vec3 refl = sampleSkyHemisphere(R, clamp(log2(1.0 + rough * 28.0), 0.0, 6.0));
  float sunDot = max(dot(R, uSunDir), 0.0);
  float glintPower = mix(2600.0, 90.0, smoothstep(0.03, 0.36, rough));
  refl += uSunColor * (glintPower * 0.011) * pow(sunDot, glintPower);

  // 2. Snell seabed refraction + dual-layer caustics + Beer-Lambert extinction
  vec3 refrDir = refract(rd, N, 0.75);
  float tBottom = 35.0;
  if (refrDir.y < -0.02) {
    tBottom = clamp((evalSeabedY(p.xz + refrDir.xz * 2.5) - p.y) / refrDir.y, 0.0, 40.0);
  }
  vec3 bedPos = p + refrDir * tBottom;
  float depth = max(uSeaLevel - bedPos.y, 0.0);
  float caust = sampleProjectedCaustics(bedPos, depth);

  vec3 sandAlbedo = mix(vec3(0.32, 0.29, 0.21), vec3(0.49, 0.45, 0.34), textureLod(tNoise, bedPos.xz * 1.9, 0.0).z);
  vec3 sunDepthAtten = exp(-vec3(0.34, 0.17, 0.155) * depth);
  vec3 seabedLit = sandAlbedo * (
    vec3(0.95, 1.12, 0.92) * sunDepthAtten * mix(0.28, caust, 0.92) +
    vec3(0.020, 0.072, 0.076) * exp(-depth * vec3(0.22, 0.10, 0.09))
  );

  vec3 pathTrans = exp(-WATER_SIGMA * tBottom * 1.12);
  vec3 scatterFog = vec3(0.0032, 0.0185, 0.0240);
  vec3 body = seabedLit * pathTrans * vec3(0.30, 0.26, 0.28) + scatterFog * (1.0 - exp(-tBottom * vec3(0.55, 0.30, 0.30)));

  // Soft boat hull ambient shadow on water immediately underneath the origami boat
  float boatDist = length(p.xz - uBoatPos.xz);
  float boatAo = mix(0.52, 1.0, smoothstep(0.65, 2.25, boatDist));
  body *= boatAo;

  // 3. Backlit thin-crest emerald subsurface scattering (SSS)
  float crestH = smoothstep(-0.05, 0.85, p.y - uSeaLevel);
  vec3 horizSun = normalize(vec3(uSunDir.x, 0.0, uSunDir.z));
  float sss = pow(max(dot(rd, horizSun), 0.0), 3.0) * (0.20 + crestH) * pow(max(1.0 - F, 0.0), 2.0);
  body += sss * vec3(0.04, 0.23, 0.17);

  vec3 col = mix(body, refl, F);

  // 4. Worley-lace Jacobian breaking foam + natural shoreline collars around islets & boat bow
  float shoreFoam = 0.0;
  for (int i = 0; i < 4; i++) {
    if (i < uIsletCount) {
      float di = length(p.xz - uIslets[i].xy) - uIslets[i].z;
      float ring = exp(-max(di, 0.0) * 1.35) * smoothstep(-0.35, 0.15, di);
      float pulse = 0.72 + 0.28 * sin(uTime * 1.7 - di * 4.5 + float(i) * 1.7);
      shoreFoam = max(shoreFoam, ring * pulse * 0.88);
    }
  }
  float bowRing = exp(-abs(boatDist - 1.12) * 3.8) * 0.42;
  float totalFoamCov = clamp(max(crestFoam * 0.85, max(shoreFoam, bowRing)), 0.0, 1.0);
  if (totalFoamCov > 0.02) {
    float foamLod = clamp(log2(tHit * 0.0011 * 870.0), 0.0, 6.0);
    float lace = evalFoamLace(p.xz * 2.5, totalFoamCov, foamLod) * smoothstep(0.0, 0.25, totalFoamCov);
    lace *= mix(1.0, 0.55, smoothstep(22.0, 150.0, tHit));
    vec3 foamLit = (uSunColor * (0.18 + 0.52 * max(dot(N, uSunDir), 0.0)) + vec3(0.32, 0.38, 0.42)) * 0.74;
    col = mix(col, foamLit, lace * 0.84);
  }

  // 5. Horizon aerial haze matching hemisphere sky
  float haze = 1.0 - exp(-max(tHit - 20.0, 0.0) * 0.0046);
  vec3 horizonCol = sampleSkyHemisphere(normalize(vec3(rd.x, 0.018, rd.z)), 2.5);
  col = mix(col, horizonCol, haze * haze * 0.92);

  fragColor = vec4(max(col, vec3(0.0)), 1.0);
}
`;

// Multi-ply transmissive 14-face origami paper boat shader (02-procedural-mesh-craft.md §1.3)
const BOAT_VERT = /* glsl */ `
precision highp float;
precision highp int;

in vec3 position;
in vec3 normal;
in vec2 uv;
in vec3 aB;
in vec2 aK;

uniform mat4 modelMatrix;
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;
uniform float uTime;
uniform float uFlutter;

out vec3 vP;
out vec3 vN;
out vec2 vUv;
out vec3 vB;
flat out vec2 vK;
out vec3 vL;

void main() {
  vec3 p = position;
  vUv = uv;
  vB = aB;
  vK = aK;
  vL = position;

  float up = smoothstep(0.20, 1.04, p.y);
  p.z += up * up * (
    sin(uTime * 2.2 + p.x * 2.0) * 0.015 +
    sin(uTime * 4.8 + p.y * 5.8) * 0.006
  ) * uFlutter;

  vec4 world = modelMatrix * vec4(p, 1.0);
  vP = world.xyz;
  vN = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const BOAT_FRAG = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;

in vec3 vP;
in vec3 vN;
in vec2 vUv;
in vec3 vB;
flat in vec2 vK;
in vec3 vL;

out vec4 fragColor;

uniform vec3 uCamPos;
uniform vec3 uSunDir;
uniform vec3 uSunUnder;
uniform vec3 uSunColor;
uniform float uSeaLevel;
uniform vec4 uSw0, uSw1, uSw2;
uniform float uSoak;
uniform sampler2D tPaper;
uniform sampler2D tInk;
uniform sampler2D tWaveA;
uniform sampler2D tCaustic;
uniform vec3 uTri[42];
uniform int uDebugMode;

float evalSwell(vec2 p) {
  float a0 = dot(uSw0.xy, p) + uSw0.w;
  float a1 = dot(uSw1.xy, p) + uSw1.w;
  float a2 = dot(uSw2.xy, p) + uSw2.w;
  return uSw0.z * (cos(a0) + 0.16 * cos(2.0 * a0))
       + uSw1.z * (cos(a1) + 0.16 * cos(2.0 * a1))
       + uSw2.z * (cos(a2) + 0.16 * cos(2.0 * a2));
}

float evalWaveHeight(vec2 xz) {
  return uSeaLevel + evalSwell(xz) + textureLod(tWaveA, xz / 46.0, 0.0).x * 0.35;
}

float evalCaustic(vec3 p, float dep) {
  vec2 q = p.xz - (uSunUnder.xz / max(uSunUnder.y, 0.15)) * (p.y - uSeaLevel);
  float lod = clamp(1.2 + max(dep, 0.0) * 0.22, 0.0, 4.0);
  float a = textureLod(tCaustic, q / 5.7, lod).x;
  float b = textureLod(tCaustic, (mat2(0.8, 0.6, -0.6, 0.8) * q) / (5.7 * 1.73) + 0.37, lod).x;
  return pow(max(a * 0.55 + b * 0.55, 0.0), 1.5);
}

float countPaperSheets(vec3 ro, vec3 rd) {
  float count = 0.0;
  for (int i = 0; i < 14; i++) {
    vec3 a = uTri[i * 3];
    vec3 e1 = uTri[i * 3 + 1] - a;
    vec3 e2 = uTri[i * 3 + 2] - a;
    vec3 p = cross(rd, e2);
    float det = dot(e1, p);
    if (abs(det) < 1e-6) continue;
    float inv = 1.0 / det;
    vec3 tv = ro - a;
    float u = dot(tv, p) * inv;
    if (u < 0.0 || u > 1.0) continue;
    vec3 q = cross(tv, e1);
    float v = dot(rd, q) * inv;
    if (v < 0.0 || u + v > 1.0) continue;
    float t = dot(e2, q) * inv;
    if (t > 0.06) {
      count += smoothstep(0.06, 0.16, t);
    }
  }
  return count;
}

void main() {
  // 1. Hoist ALL derivatives to top of main()
  vec3 dpdx = dFdx(vP);
  vec3 dpdy = dFdy(vP);
  vec2 duvdx = dFdx(vUv);
  vec2 duvdy = dFdy(vUv);
  vec3 db = fwidth(vB);

  vec3 V = normalize(uCamPos - vP);
  vec3 N = normalize(vN);
  bool face = dot(N, V) > 0.0;
  if (!face) N = -N;

  // 2. Cotangent TBN frame & tangent-space 5,200-Bezier fiber normal bump
  vec3 dp2perp = cross(dpdy, N);
  vec3 dp1perp = cross(N, dpdx);
  vec3 T = dp2perp * duvdx.x + dp1perp * duvdy.x;
  vec3 B = dp2perp * duvdx.y + dp1perp * duvdy.y;
  float invMax = inversesqrt(max(max(dot(T, T), dot(B, B)), 1e-12));
  T *= invMax;
  B *= invMax;

  vec4 pTex = textureGrad(tPaper, vUv * 2.4, duvdx * 2.4, duvdy * 2.4);
  vec2 g = pTex.gb - 0.5;
  N = normalize(N + (T * g.x + B * g.y) * 0.18);

  if (uDebugMode == 2) {
    fragColor = vec4(N * 0.5 + 0.5, 1.0);
    return;
  }

  float sea = evalWaveHeight(vP.xz);
  float dep = sea - vP.y;
  float under = smoothstep(-0.01, 0.02, dep);
  bool ins = vK.x < 0.5 ? face : (vK.x > 1.5 ? V.y > 0.0 : true);
  if (ins) under *= 0.0;

  if (uDebugMode == 1) {
    float ndl = max(dot(N, uSunDir), 0.0);
    vec3 clay = vec3(0.80, 0.79, 0.77) * (vec3(1.05, 0.99, 0.90) * ndl + vec3(0.32, 0.35, 0.39));
    fragColor = vec4(clay, 1.0);
    return;
  }

  float fib = textureLod(tPaper, vUv * vec2(3.1, 2.3), 0.0).r * 0.5
            + textureLod(tPaper, vUv * 9.0, 0.0).a * 0.5;
  vec3 paper = vec3(0.91, 0.895, 0.862) * (0.95 + 0.08 * fib);

  float ink = textureGrad(tInk, vUv, duvdx, duvdy).r;
  float inkWeight = (vK.x > 0.5 && vK.x < 1.5) ? 0.72 : 0.18;
  paper *= mix(vec3(1.0), vec3(0.68, 0.74, 0.83), ink * inkWeight);

  vec3 edgePx = vB / max(db, vec3(1e-5));
  float minBary = min(vB.x, min(vB.y, vB.z));
  float minEdgePx = min(edgePx.x, min(edgePx.y, edgePx.z));
  paper *= 1.0 - 0.11 * (1.0 - smoothstep(0.0, 0.030, minBary));
  float creaseRidge = 1.0 - smoothstep(0.6, 1.7, minEdgePx);

  // Capillary waterline soak climbing up cotton paper hull
  float wickNoise = textureLod(tPaper, vP.xz * 0.21 + vP.y * 0.17, 0.0).a;
  float wl = dep + uSoak * (0.55 + 0.90 * wickNoise) + (pTex.r - 0.5) * 0.14;
  float wet = smoothstep(-0.12, 0.04, wl);
  if (vK.x < 0.5 ? face : vK.x < 1.5) wet *= 0.35;
  paper = mix(paper, paper * vec3(0.58, 0.62, 0.65), wet * 0.78);

  // Above-water multi-ply sheet transmission pow(0.70, sh)
  float sh = countPaperSheets(vP, uSunDir);
  if (vK.x < 0.5) sh = min(sh, 1.0);
  float through = pow(0.70, sh);
  float nl = dot(N, uSunDir);
  vec3 sunA = uSunColor * 0.68 * through;
  vec3 ambA = mix(vec3(0.11, 0.15, 0.17), vec3(0.24, 0.30, 0.38), N.y * 0.5 + 0.5);

  vec3 airc = paper * (
    sunA * max(nl, 0.0) * 0.88 +
    sunA * max(-nl, 0.0) * mix(0.36, 0.52, wet) * vec3(1.06, 0.88, 0.68) * 1.15
  );
  float cav = (vK.x > 0.5 && vK.x < 1.5)
    ? smoothstep(-0.05, 0.42, vL.y)
    : mix(0.64, 1.0, smoothstep(-0.30, 0.25, vL.y));
  airc += paper * ambA * cav;
  airc += paper * vec3(0.035, 0.075, 0.082) * (1.0 - N.y) * 0.9;
  airc += creaseRidge * vec3(0.10) * dot(airc, vec3(0.33)) * 1.8;

  // Underwater refracted Beer-Lambert + caustics path
  vec3 ab = exp(-vec3(0.34, 0.15, 0.14) * max(dep, 0.0) * 1.1);
  float cau = dep > 0.0 ? evalCaustic(vP, dep) : 1.0;
  float nw = dot(N, uSunUnder);
  float shw = pow(0.5, countPaperSheets(vP, uSunUnder));
  vec3 wc = paper * 1.1 * (
    vec3(0.88, 1.04, 0.86) * ab * shw * (max(nw, 0.0) * 0.75 + max(-nw, 0.0) * 0.55 + 0.12) * mix(0.65, cau, 0.72) +
    vec3(0.025, 0.095, 0.105) * 1.3
  );

  vec3 col = mix(airc, wc, under);
  fragColor = vec4(min(max(col, vec3(0.0)), vec3(32.0)), 1.0);
}
`;

// 9-Plane Half-Space Cleaved Coastal Basalt Islet Shader
const ROCK_VERT = /* glsl */ `
precision highp float;

in vec3 position;
in vec3 normal;

uniform mat4 modelMatrix;
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;

out vec3 vWorldPos;
out vec3 vWorldNormal;
out vec3 vLocalPos;

void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  mat3 m3 = mat3(modelMatrix);
  vec3 colSq = max(vec3(dot(m3[0], m3[0]), dot(m3[1], m3[1]), dot(m3[2], m3[2])), vec3(1e-8));
  vWorldNormal = normalize(m3 * (normal / colSq));
  vWorldPos = world.xyz;
  vLocalPos = position;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const ROCK_FRAG = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;

in vec3 vWorldPos;
in vec3 vWorldNormal;
in vec3 vLocalPos;
out vec4 fragColor;

uniform sampler2D tNoise;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uCamPos;
uniform float uSeaLevel;
uniform int uDebugMode;

void main() {
  vec3 N = normalize(vWorldNormal);
  float n1 = textureLod(tNoise, vLocalPos.xz * 0.55 + vLocalPos.y * 0.35, 0.0).r;
  float n2 = textureLod(tNoise, vLocalPos.xy * 1.65, 0.0).b;
  vec3 bumpedN = normalize(N + (vec3(n2, n1, n2 * n1 * 2.0) - 0.5) * 0.45);

  if (uDebugMode == 2) {
    fragColor = vec4(bumpedN * 0.5 + 0.5, 1.0);
    return;
  }

  float ndl = max(dot(bumpedN, uSunDir), 0.0);
  if (uDebugMode == 1) {
    fragColor = vec4(vec3(0.65, 0.64, 0.62) * (vec3(1.0, 0.96, 0.90) * ndl + vec3(0.30, 0.33, 0.38)), 1.0);
    return;
  }

  // 3. Geological-grade sunlit stratified coastal limestone/basalt + wet tidal base + aerial horizon haze
  float tidalWet = 1.0 - smoothstep(-0.08, 0.58, vWorldPos.y - uSeaLevel);
  float strata = 0.5 + 0.5 * sin(vWorldPos.y * 6.5 + n1 * 4.2);
  vec3 warmLimestone = mix(vec3(0.24, 0.23, 0.20), vec3(0.42, 0.39, 0.32), strata * 0.6 + n1 * 0.4);
  vec3 mossyTop = mix(warmLimestone, vec3(0.28, 0.33, 0.21), smoothstep(0.32, 0.85, bumpedN.y) * n1 * 0.85);
  vec3 albedo = mix(mossyTop, vec3(0.085, 0.095, 0.10), tidalWet * 0.85);

  vec3 V = normalize(uCamPos - vWorldPos);
  vec3 H = normalize(uSunDir + V);
  float wetSpec = pow(max(dot(bumpedN, H), 0.0), mix(18.0, 72.0, tidalWet)) * mix(0.08, 0.42, tidalWet);

  vec3 amb = mix(vec3(0.09, 0.18, 0.21), vec3(0.34, 0.44, 0.56), bumpedN.y * 0.5 + 0.5);
  vec3 col = albedo * (uSunColor * 0.78 * ndl + amb) + uSunColor * 0.38 * wetSpec;
  float dist = length(uCamPos - vWorldPos);
  float haze = 1.0 - exp(-max(dist - 14.0, 0.0) * 0.016);
  col = mix(col, vec3(0.86, 0.86, 0.82), haze * 0.72);
  fragColor = vec4(max(col, vec3(0.0)), 1.0);
}
`;

// Architectural CNC Limestone / Brushed Brass / Optical Prism Beacon Shader
const BEACON_VERT = /* glsl */ `
precision highp float;

in vec3 position;
in vec3 normal;

uniform mat4 modelMatrix;
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;

out vec3 vWorldPos;
out vec3 vWorldNormal;
out vec3 vLocalPos;

void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  mat3 m3 = mat3(modelMatrix);
  vec3 colSq = max(vec3(dot(m3[0], m3[0]), dot(m3[1], m3[1]), dot(m3[2], m3[2])), vec3(1e-8));
  vWorldNormal = normalize(m3 * (normal / colSq));
  vWorldPos = world.xyz;
  vLocalPos = position;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const BEACON_FRAG = /* glsl */ `
precision highp float;
precision highp int;

in vec3 vWorldPos;
in vec3 vWorldNormal;
in vec3 vLocalPos;
out vec4 fragColor;

uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uCamPos;
uniform int uPartKind; // 0 = chamfered marble plinth, 1 = brushed brass lantern frame, 2 = optical prism core
uniform float uHover;
uniform float uTime;
uniform int uDebugMode;

void main() {
  vec3 N = normalize(vWorldNormal);
  vec3 V = normalize(uCamPos - vWorldPos);
  vec3 L = normalize(uSunDir);
  vec3 H = normalize(L + V);

  if (uDebugMode == 2) {
    fragColor = vec4(N * 0.5 + 0.5, 1.0);
    return;
  }

  float ndl = max(dot(N, L), 0.0);
  float ndv = max(dot(N, V), 0.001);
  if (uDebugMode == 1) {
    fragColor = vec4(vec3(0.76, 0.75, 0.73) * (vec3(1.0, 0.96, 0.90) * ndl + vec3(0.32, 0.35, 0.39)), 1.0);
    return;
  }

  if (uPartKind == 2) {
    // Glowing sunlit optical amber-ivory lantern core with fine vertical brass mullion cage
    float pulse = 0.88 + 0.12 * sin(uTime * 2.4 + vWorldPos.x);
    float fres = pow(1.0 - ndv, 2.2);
    float ang = atan(vLocalPos.z, vLocalPos.x);
    float mullion = smoothstep(0.84, 0.96, abs(cos(ang * 4.0)));
    vec3 coreCol = mix(vec3(1.85, 1.35, 0.74), vec3(2.95, 2.18, 1.15), uHover) * pulse;
    coreCol += vec3(0.55, 0.78, 1.15) * fres * (0.45 + 0.55 * uHover);
    vec3 brassCage = vec3(0.26, 0.21, 0.14) * (0.5 + 0.8 * ndl);
    fragColor = vec4(mix(coreCol, brassCage, mullion * 0.88), 1.0);
    return;
  }

  // 0 = warm coastal limestone terrace, 1 = deep patinated architectural bronze-brass
  vec3 baseCol = (uPartKind == 0) ? vec3(0.84, 0.79, 0.71) : vec3(0.36, 0.29, 0.19);
  float specPow = (uPartKind == 0) ? 24.0 : 88.0;
  float specStr = (uPartKind == 0) ? 0.14 : 1.45;
  float spec = pow(max(dot(N, H), 0.0), specPow) * specStr;
  float rim = pow(1.0 - ndv, 2.8) * (0.16 + 0.42 * uHover);

  vec3 amb = mix(vec3(0.14, 0.22, 0.26), vec3(0.38, 0.46, 0.56), N.y * 0.5 + 0.5);
  vec3 col = baseCol * (uSunColor * 0.74 * ndl + amb) + uSunColor * spec + vec3(1.15, 0.94, 0.62) * rim;
  float dist = length(uCamPos - vWorldPos);
  float haze = 1.0 - exp(-max(dist - 16.0, 0.0) * 0.015);
  col = mix(col, vec3(0.88, 0.88, 0.84), haze * 0.65);
  fragColor = vec4(max(col, vec3(0.0)), 1.0);
}
`;

function createNauticalInkTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 512;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, 512, 512);
  ctx.strokeStyle = 'rgba(255,255,255,0.55)';
  ctx.lineWidth = 1.25;
  for (let y = 32; y < 512; y += 32) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(512, y);
    ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(255,255,255,0.32)';
  for (let x = 64; x < 512; x += 64) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, 512);
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.NoColorSpace;
  return tex;
}

interface BeaconRig {
  site: SiteItem;
  host: string;
  group: THREE.Group;
  anchorWorldPos: THREE.Vector3;
  isletPos: THREE.Vector3;
  radius: number;
  hitMeshes: THREE.Object3D[];
  beaconMats: THREE.RawShaderMaterial[];
  hoverLevel: number;
}

export interface OceanVoyageCallbacks {
  onRipple?: () => void;
  onBeaconHover?: (site: SiteItem | null) => void;
  onBeaconClick?: (site: SiteItem) => void;
  onDispose?: () => void;
}

export function createOceanVoyageScene(
  pipeline: MasterPostPipeline,
  paperFiberTex: THREE.Texture,
  sites: SiteItem[],
  callbacks: OceanVoyageCallbacks = {}
): CinemaScene {
  const { renderer, fboType, ledger } = pipeline;

  // Warm sunlit golden-morning direction matching sky map & diamond ocean glints
  const sunDir = new THREE.Vector3(-0.34, 0.27, -0.90).normalize();
  const sunUnderDir = new THREE.Vector3(sunDir.x * 0.75, Math.max(sunDir.y, 0.38), sunDir.z * 0.75).normalize();
  const sunColor = new THREE.Vector3(2.35, 1.88, 1.32);

  const baker = new OceanSpectrumBaker(fboType, sunDir, sunColor, ledger);
  const inkTex = ledger.trackTexture(createNauticalInkTexture(), 'act02:nautical-ink-512', 512 * 512 * 4);

  const camera = new THREE.PerspectiveCamera(37, pipeline.aspect, 0.1, 450);
  camera.position.set(0.0, 2.55, 7.6);
  camera.lookAt(0.0, 0.65, -4.5);

  const viewProjMat = new THREE.Matrix4();
  const camFwd = new THREE.Vector3();
  const camRight = new THREE.Vector3();
  const camUp = new THREE.Vector3();

  // Ripple ring pool (4 concurrent interactive cursor/click water ripples)
  const rippleVecs = Array.from({ length: 4 }, () => new THREE.Vector4(0, 0, -99, 0));
  let rippleCursor = 0;

  // Compose dynamic public sites (default: 忆梦博客 on port islet, 忆梦 SHOW on starboard islet)
  const activeSites = (sites.length > 0
    ? sites
    : [
        { id: 1, name: '忆梦博客', subtitle: '技术随笔与个人记录', url: 'https://blog.zhr035.com' },
        { id: 2, name: '忆梦 SHOW', subtitle: '开源作品与数字实验展厅', url: 'https://show.zhr035.com' },
      ]
  ).slice(0, 4);

  // Asymmetrical rule-of-thirds coastal cove composition (keeps beacon pins cleanly clear of upper HUD & title!)
  const isletLayout: Array<[number, number, number]> =
    activeSites.length === 1
      ? [[2.2, -10.4, 2.15]]
      : activeSites.length === 2
      ? [
          [-5.9, -10.8, 2.25],
          [6.8, -13.6, 2.45],
        ]
      : activeSites.length === 3
      ? [
          [-6.8, -10.8, 2.15],
          [0.8, -14.2, 2.35],
          [7.4, -12.6, 2.25],
        ]
      : [
          [-7.4, -10.6, 2.1],
          [-2.4, -14.4, 2.2],
          [3.1, -14.8, 2.2],
          [7.8, -11.8, 2.15],
        ];

  const isletUniforms = Array.from({ length: 4 }, (_, i) => {
    const p = isletLayout[i];
    return p ? new THREE.Vector3(p[0], p[1], p[2]) : new THREE.Vector3(999, 999, 1);
  });

  // 1. Fullscreen Ocean + Sky Pass (writes exact hardware gl_FragDepth!)
  const triGeo = new THREE.BufferGeometry();
  triGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  const boatPosWorld = new THREE.Vector3(0, 0, 0.35);

  const oceanMat = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: COASTAL_OCEAN_FRAG,
    uniforms: {
      tWaveA: { value: baker.waveAFbo.texture },
      tWaveB: { value: baker.waveBFbo.texture },
      tCaustics: { value: baker.causticsFbo.texture },
      tNoise: { value: baker.noiseFbo.texture },
      tSky: { value: baker.skyFbo.texture },
      uSw0: { value: baker.swellVecs[0] },
      uSw1: { value: baker.swellVecs[1] },
      uSw2: { value: baker.swellVecs[2] },
      uRipples: { value: rippleVecs },
      uIslets: { value: isletUniforms },
      uIsletCount: { value: activeSites.length },
      uBoatPos: { value: boatPosWorld },
      uSeaLevel: { value: 0.0 },
      uWaveTop: { value: 1.85 },
      uTime: { value: 0 },
      uQuality: { value: 1.0 },
      uChopAmp: { value: 0.85 },
      uFoamThreshold: { value: 0.54 },
      uSunDir: { value: sunDir },
      uSunUnderDir: { value: sunUnderDir },
      uSunColor: { value: sunColor },
      uCamPos: { value: camera.position },
      uCamFwd: { value: camFwd },
      uCamRight: { value: camRight },
      uCamUp: { value: camUp },
      uViewProj: { value: viewProjMat },
      uDebugMode: { value: 0 },
    },
    side: THREE.FrontSide,
    depthTest: false,
    depthWrite: true,
  });
  const oceanScene = new THREE.Scene();
  const oceanQuad = new THREE.Mesh(triGeo, oceanMat);
  oceanQuad.frustumCulled = false;
  oceanScene.add(oceanQuad);
  const orthoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  // 2. 3D Scene (Origami Boat + 9-Plane Cleaved Coastal Islets + CNC Space Beacons)
  const worldScene = new THREE.Scene();
  const disposableGeos: THREE.BufferGeometry[] = [triGeo];
  const disposableMats: THREE.Material[] = [oceanMat];

  // Hero Origami Paper Boat
  const boatGeo = createOrigamiBoatGeometry(9);
  disposableGeos.push(boatGeo);
  const uTri = createBoatRayTriUniform();

  const boatMat = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: BOAT_VERT,
    fragmentShader: BOAT_FRAG,
    uniforms: {
      uTime: { value: 0 },
      uFlutter: { value: 0.85 },
      uCamPos: { value: camera.position },
      uSunDir: { value: sunDir },
      uSunUnder: { value: sunUnderDir },
      uSunColor: { value: sunColor },
      uSeaLevel: { value: 0.0 },
      uSw0: { value: baker.swellVecs[0] },
      uSw1: { value: baker.swellVecs[1] },
      uSw2: { value: baker.swellVecs[2] },
      uSoak: { value: 0.24 },
      tPaper: { value: paperFiberTex },
      tInk: { value: inkTex },
      tWaveA: { value: baker.waveAFbo.texture },
      tCaustic: { value: baker.causticsFbo.texture },
      uTri: { value: uTri },
      uDebugMode: { value: 0 },
    },
    side: THREE.DoubleSide,
  });
  disposableMats.push(boatMat);

  const boatMesh = new THREE.Mesh(boatGeo, boatMat);
  boatMesh.scale.setScalar(1.38);
  boatMesh.position.set(0, 0.22, 0.4);
  boatMesh.rotation.y = 0.24;
  worldScene.add(boatMesh);

  // Shared rock material
  const rockMat = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: ROCK_VERT,
    fragmentShader: ROCK_FRAG,
    uniforms: {
      tNoise: { value: baker.noiseFbo.texture },
      uSunDir: { value: sunDir },
      uSunColor: { value: sunColor },
      uCamPos: { value: camera.position },
      uSeaLevel: { value: 0.0 },
      uDebugMode: { value: 0 },
    },
    side: THREE.FrontSide,
  });
  disposableMats.push(rockMat);

  // Shared CNC Beacon Geometries (refined sculptural coastal lantern proportions)
  const plinthGeo = createChamferBoxGeo(1.06, 0.34, 1.06, 0.055, 3);
  const columnGeo = createLatheProfileGeo(
    [
      [0.001, 0.0],
      [0.34, 0.0],
      [0.36, 0.08],
      [0.24, 0.15],
      [0.18, 0.98],
      [0.29, 1.08],
      [0.31, 1.18],
      [0.24, 1.24],
      [0.001, 1.24],
    ],
    48
  );
  const lanternCoreGeo = createLatheProfileGeo(
    [
      [0.001, 0.0],
      [0.19, 0.0],
      [0.22, 0.14],
      [0.19, 0.44],
      [0.001, 0.48],
    ],
    32
  );
  const capGeo = createLatheProfileGeo(
    [
      [0.001, 0.0],
      [0.33, 0.0],
      [0.28, 0.07],
      [0.12, 0.22],
      [0.032, 0.32],
      [0.014, 0.50],
      [0.001, 0.54],
    ],
    44
  );
  disposableGeos.push(plinthGeo, columnGeo, lanternCoreGeo, capGeo);

  const beaconRigs: BeaconRig[] = [];
  const allBeaconHitMeshes: THREE.Object3D[] = [];
  const meshToRig = new Map<THREE.Object3D, BeaconRig>();

  activeSites.forEach((site, idx) => {
    const [ix, iz, ir] = isletLayout[idx];
    const group = new THREE.Group();
    group.position.set(ix, 0, iz);

    // 9-plane fractured stratified coastal islet (asymmetrical varied silhouettes)
    const rockMainGeo = createHalfSpaceClippedRockGeometry(17 + idx * 13, 5, 10);
    const rockSideGeo = createHalfSpaceClippedRockGeometry(41 + idx * 19, 4, 9);
    disposableGeos.push(rockMainGeo, rockSideGeo);

    const hScale = idx % 2 === 0 ? 0.84 : 0.72;
    const rockMain = new THREE.Mesh(rockMainGeo, rockMat);
    rockMain.scale.set(ir * 1.26, ir * hScale, ir * 1.08);
    rockMain.position.set(0, -0.32, 0);
    rockMain.rotation.y = idx * 1.65 + 0.4;
    group.add(rockMain);

    const rockSide = new THREE.Mesh(rockSideGeo, rockMat);
    rockSide.scale.set(ir * 0.76, ir * 0.48, ir * 0.66);
    rockSide.position.set(idx % 2 === 0 ? -ir * 0.78 : ir * 0.76, -0.44, ir * 0.42);
    rockSide.rotation.y = idx * 2.1;
    group.add(rockSide);

    const makeBeaconMat = (partKind: number) => {
      const m = new THREE.RawShaderMaterial({
        glslVersion: THREE.GLSL3,
        vertexShader: BEACON_VERT,
        fragmentShader: BEACON_FRAG,
        uniforms: {
          uSunDir: { value: sunDir },
          uSunColor: { value: sunColor },
          uCamPos: { value: camera.position },
          uPartKind: { value: partKind },
          uHover: { value: 0 },
          uTime: { value: 0 },
          uDebugMode: { value: 0 },
        },
        side: THREE.FrontSide,
      });
      disposableMats.push(m);
      return m;
    };

    const plinthMat = makeBeaconMat(0);
    const brassMat = makeBeaconMat(1);
    const coreMat = makeBeaconMat(2);

    const beaconTopY = ir * (idx % 2 === 0 ? 0.34 : 0.28);
    const plinth = new THREE.Mesh(plinthGeo, plinthMat);
    plinth.position.set(0, beaconTopY, 0);
    plinth.rotation.y = 0.32 * (idx % 2 === 0 ? 1 : -1);

    const col = new THREE.Mesh(columnGeo, brassMat);
    col.position.set(0, beaconTopY + 0.16, 0);

    const core = new THREE.Mesh(lanternCoreGeo, coreMat);
    core.position.set(0, beaconTopY + 1.38, 0);

    const cap = new THREE.Mesh(capGeo, brassMat);
    cap.position.set(0, beaconTopY + 1.84, 0);

    group.add(plinth, col, core, cap);
    worldScene.add(group);

    let host = site.domainLabel || site.url;
    try {
      host = new URL(site.url).host;
    } catch {
      // keep raw
    }

    const rig: BeaconRig = {
      site,
      host,
      group,
      anchorWorldPos: new THREE.Vector3(ix, beaconTopY + 2.55, iz),
      isletPos: new THREE.Vector3(ix, 0, iz),
      radius: ir,
      hitMeshes: [rockMain, plinth, col, core, cap],
      beaconMats: [plinthMat, brassMat, coreMat],
      hoverLevel: 0,
    };
    beaconRigs.push(rig);
    for (const hm of rig.hitMeshes) {
      allBeaconHitMeshes.push(hm);
      meshToRig.set(hm, rig);
    }
  });

  for (let gi = 0; gi < disposableGeos.length; gi++) {
    ledger.trackGeometry(disposableGeos[gi], `act02:geo-${gi}`);
  }

  // Spring-damped camera & boat steering state
  let camOffX = 0;
  let camVelX = 0;
  let camOffY = 0;
  let camVelY = 0;
  let lookFocusX = 0;
  let lookFocusVelX = 0;
  let boatYaw = 0.24;
  let boatYawVel = 0;
  let hoveredSiteId: number | null = null;
  let lastRippleTime = -10;
  let simTime = 0;

  const raycaster = new THREE.Raycaster();
  const ndcVec = new THREE.Vector2();
  const waterPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const hitPt = new THREE.Vector3();
  const tmpProj = new THREE.Vector3();

  const spawnRipple = (worldX: number, worldZ: number, strength: number) => {
    rippleVecs[rippleCursor].set(worldX, worldZ, simTime, strength);
    rippleCursor = (rippleCursor + 1) % 4;
  };

  const setHover = (nextId: number | null) => {
    if (hoveredSiteId === nextId) return;
    hoveredSiteId = nextId;
    const found = beaconRigs.find((r) => r.site.id === nextId)?.site ?? null;
    callbacks.onBeaconHover?.(found);
  };

  return {
    id: 'ocean-voyage',
    title: '星梦航线',
    theme: 'light',
    scaleMode: 'world',

    getCamera() {
      return camera;
    },

    parkResident() {
      baker.parkResident();
    },

    onHorizontalSwipe(direction: 'prev' | 'next') {
      if (beaconRigs.length === 0) return;
      const curIdx = beaconRigs.findIndex((r) => r.site.id === hoveredSiteId);
      const delta = direction === 'next' ? 1 : -1;
      const nextIdx =
        curIdx < 0
          ? direction === 'next'
            ? 0
            : beaconRigs.length - 1
          : (curIdx + delta + beaconRigs.length) % beaconRigs.length;
      setHover(beaconRigs[nextIdx].site.id);
    },

    async warm() {
      baker.ensureDynamicTargets();
      baker.bakeStaticMaps(renderer);
      baker.update(renderer, 0.5);
      renderer.setRenderTarget(pipeline.msaaHdrFbo);
      await renderer.compileAsync(oceanScene, orthoCam);
      await renderer.compileAsync(worldScene, camera);
    },

    resize(_w, _h, aspect) {
      camera.aspect = aspect;
      camera.fov = aspect < 1.0 ? 52 : 37;
      camera.updateProjectionMatrix();
    },

    onEnter() {
      // Gentle welcoming splash ripple right under the landing origami boat!
      spawnRipple(boatMesh.position.x, boatMesh.position.z, 1.05);
    },

    onPointerMove(pointer: PointerState) {
      ndcVec.set(pointer.nx, -pointer.ny);
      raycaster.setFromCamera(ndcVec, camera);
      const beaconHits = raycaster.intersectObjects(allBeaconHitMeshes, false);
      if (beaconHits.length > 0) {
        const rig = meshToRig.get(beaconHits[0].object);
        setHover(rig ? rig.site.id : null);
      } else {
        setHover(null);
      }

      // Gentle cursor wake ripples across the water surface
      if (simTime - lastRippleTime > 0.24 && raycaster.ray.intersectPlane(waterPlane, hitPt)) {
        if (hitPt.z < 5.5 && hitPt.z > -28 && Math.abs(hitPt.x) < 20) {
          spawnRipple(hitPt.x, hitPt.z, pointer.down ? 0.95 : 0.42);
          lastRippleTime = simTime;
        }
      }
    },

    onPointerDown(pointer: PointerState): boolean {
      ndcVec.set(pointer.nx, -pointer.ny);
      raycaster.setFromCamera(ndcVec, camera);
      const beaconHits = raycaster.intersectObjects(allBeaconHitMeshes, false);
      if (beaconHits.length > 0) {
        const rig = meshToRig.get(beaconHits[0].object);
        if (rig) {
          spawnRipple(rig.isletPos.x, rig.isletPos.z + rig.radius, 1.15);
          callbacks.onBeaconClick?.(rig.site);
          return true;
        }
      }
      if (raycaster.ray.intersectPlane(waterPlane, hitPt)) {
        if (hitPt.z < 6.0 && hitPt.z > -32 && Math.abs(hitPt.x) < 24) {
          spawnRipple(hitPt.x, hitPt.z, 1.25);
          callbacks.onRipple?.();
          return true;
        }
      }
      return false;
    },

    triggerAction(action: string, payload?: unknown) {
      if (action === 'setBoatVisible') {
        boatMesh.visible = Boolean(payload);
      }
    },

    getHoveredSiteId() {
      return hoveredSiteId;
    },

    setHoveredSiteId(id: number | null) {
      setHover(id);
    },

    getLandingAnchor(): OrigamiAnchorRect {
      // Project the live 3D origami boat into 1920x1080 logical screen coordinates for seamless `fold` landing!
      tmpProj.copy(boatMesh.position).add(new THREE.Vector3(0, 0.32, 0)).project(camera);
      const sx = (tmpProj.x * 0.5 + 0.5) * 1920;
      const sy = (0.5 - tmpProj.y * 0.5) * 1080;
      return {
        x: clamp(sx, 260, 1660),
        y: clamp(sy, 260, 860),
        size: 310,
        angle: boatMesh.rotation.z * 0.65,
      };
    },

    getProjectedAnchors(): ProjectedAnchor[] {
      return beaconRigs.map((rig) => {
        tmpProj.copy(rig.anchorWorldPos).project(camera);
        const visible = tmpProj.z > -1 && tmpProj.z < 1;
        return {
          id: rig.site.id,
          name: rig.site.name,
          subtitle: rig.site.subtitle,
          url: rig.site.url,
          host: rig.host,
          sx: tmpProj.x * 0.5 + 0.5,
          sy: 0.5 - tmpProj.y * 0.5,
          visible,
          hovered: hoveredSiteId === rig.site.id,
        };
      });
    },

    render(outTarget: THREE.WebGLRenderTarget, state: SceneRenderState) {
      const { time, dt, pointer, quality, debugMode } = state;
      simTime = time;

      // 1. Bake live dispersive wave spectrum + derivative caustics
      baker.update(renderer, time, 0.80, 0.85, 1.0);

      // 2. Spring-damped cinematic maritime camera & focus steering toward hovered space beacon
      const hoveredRig = beaconRigs.find((r) => r.site.id === hoveredSiteId) ?? null;
      const targetFocusX = hoveredRig ? hoveredRig.isletPos.x * 0.24 : 0;
      const targetCamX = (pointer.active ? pointer.nx * 0.65 : Math.sin(time * 0.22) * 0.22) + targetFocusX * 0.55;
      const targetCamY = pointer.active ? -pointer.ny * 0.26 : Math.cos(time * 0.19) * 0.08;

      [camOffX, camVelX] = stepSpring(camOffX, camVelX, targetCamX, 3.6, dt);
      [camOffY, camVelY] = stepSpring(camOffY, camVelY, targetCamY, 3.6, dt);
      [lookFocusX, lookFocusVelX] = stepSpring(lookFocusX, lookFocusVelX, targetFocusX, 3.2, dt);

      const mobilePull = state.aspect < 1.0 ? 2.4 : 0.0;
      camera.position.set(camOffX, 2.52 + camOffY + mobilePull * 0.35, 7.55 + mobilePull);
      camera.lookAt(lookFocusX, 0.58, -5.2);
      camera.updateMatrixWorld();
      viewProjMat.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);

      // Compute camera basis vectors matching PerspectiveCamera exact FOV & aspect
      const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));
      camFwd.set(0, 0, -1).applyQuaternion(camera.quaternion).normalize();
      camRight.set(1, 0, 0).applyQuaternion(camera.quaternion).normalize().multiplyScalar(tanHalfFov * camera.aspect);
      camUp.set(0, 1, 0).applyQuaternion(camera.quaternion).normalize().multiplyScalar(tanHalfFov);

      // 3. Buoyancy-locked Origami Paper Boat physics on the live Stokes swells
      const bx = Math.sin(time * 0.28) * 0.22;
      const bz = 0.55 + Math.cos(time * 0.21) * 0.16;
      const swell = baker.evalCpuSwell(bx, bz, time, 1.0);
      const desiredYaw = hoveredRig
        ? Math.atan2(-(hoveredRig.isletPos.z - bz), hoveredRig.isletPos.x - bx) * 0.45
        : 0.24 + Math.sin(time * 0.32) * 0.14;
      [boatYaw, boatYawVel] = stepSpring(boatYaw, boatYawVel, desiredYaw, 2.8, dt);

      boatMesh.position.set(bx, swell.y + 0.24, bz);
      boatMesh.rotation.set(
        clamp(swell.sz * 1.15 + Math.sin(time * 1.1) * 0.025, -0.26, 0.26),
        boatYaw,
        clamp(-swell.sx * 1.15 + Math.cos(time * 0.9) * 0.02, -0.24, 0.24)
      );
      boatMesh.updateMatrixWorld();
      boatPosWorld.copy(boatMesh.position);
      updateBoatWorldTriangles(uTri, boatMesh.matrixWorld);

      // Update uniforms across ocean, boat, rocks & space beacons
      oceanMat.uniforms.uTime.value = time;
      oceanMat.uniforms.uQuality.value = state.tier === 'low' ? Math.min(quality, 0.65) : quality;
      oceanMat.uniforms.uDebugMode.value = debugMode;

      boatMat.uniforms.uTime.value = time;
      boatMat.uniforms.uDebugMode.value = debugMode;
      rockMat.uniforms.uDebugMode.value = debugMode;

      for (const rig of beaconRigs) {
        const targetH = hoveredSiteId === rig.site.id ? 1 : 0;
        rig.hoverLevel += (targetH - rig.hoverLevel) * Math.min(1, dt * 8.5);
        for (const m of rig.beaconMats) {
          m.uniforms.uHover.value = rig.hoverLevel;
          m.uniforms.uTime.value = time;
          m.uniforms.uDebugMode.value = debugMode;
        }
      }

      // 4. Render fullscreen ocean + exact gl_FragDepth, then depth-tested 4x MSAA 3D world
      renderer.setRenderTarget(pipeline.msaaHdrFbo);
      renderer.setClearColor(0x9dc0dc, 1);
      renderer.clear(true, true, false);
      renderer.render(oceanScene, orthoCam);
      renderer.render(worldScene, camera);

      // 5. Unified AgX Filmic Mastering (6-Mip CoD:AW Bloom + Halation + AgX + Grain)
      pipeline.post(pipeline.msaaHdrFbo, outTarget, {
        exposure: 1.04,
        bloom: 0.28,
        threshold: 1.05,
        halation: 0.44,
        contrast: 1.04,
        saturation: 1.06,
        vignette: 0.12,
        grain: 0.018,
        time,
        debugMode,
      });
    },

    dispose() {
      baker.dispose();
      inkTex.dispose();
      for (const g of disposableGeos) g.dispose();
      for (const m of disposableMats) m.dispose();
      callbacks.onDispose?.();
    },
  };
}

function toLegacySceneSite(site: PublicSite): SiteItem {
  return {
    id: site.id,
    name: site.name,
    subtitle: site.description || site.host,
    url: site.url,
    domainLabel: site.host,
    description: site.description,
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

  const legacySites = (data.sites || []).map(toLegacySceneSite);
  return createOceanVoyageScene(ctx.pipeline, lease.texture, legacySites, {
    onRipple: () => ctx.onAudioCue?.('ripple'),
    onBeaconHover: (site) => {
      ctx.onBeaconHover?.(site);
      if (site) ctx.onAudioCue?.('beaconHover');
    },
    onBeaconClick: (site) => {
      ctx.onAudioCue?.('beaconClick');
      ctx.onBeaconClick?.(site);
    },
    onDispose: () => {
      lease.release();
    },
  });
}
