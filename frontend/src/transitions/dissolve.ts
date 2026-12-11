import { TRANSITION_GLSL_COMMON, TransitionGfxRunner } from '../engine/transition-core';
import { clamp, quintic, type TransitionPlugin, type TransitionRenderParams } from '../engine/types';

const DISSOLVE_DUR = 1.65;

const DISSOLVE_FRAG = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D tA;
uniform sampler2D tB;
uniform sampler2D tMipA;
uniform sampler2D tMipB;
uniform float uRA;
uniform float uRB;
uniform float uMix;
uniform float uAsp;
uniform float uHi;
uniform int uTapCount;

${TRANSITION_GLSL_COMMON}

vec3 sampleLensBokeh(sampler2D sharpTex, sampler2D mipTex, vec2 uv0, float radius, float jitterAngle) {
  vec3 result = toLinear(clamp(textureLod(sharpTex, uv0, 0.0).rgb, 0.0, 1.0));
  if (radius >= 0.00045) {
    float mipH = float(textureSize(mipTex, 0).y);
    float lod = max(0.0, log2(max(1.0, radius * mipH * 0.42)));

    // Optical mechanical vignetting: cat's-eye compression toward frame corners
    vec2 fc = uv0 - 0.5;
    float cat = clamp(length(fc * vec2(1.0, 0.82)) * 1.12, 0.0, 0.72);
    vec2 cd = normalize(fc + vec2(1e-5));
    vec2 aspectScale = vec2(1.0 / max(uAsp, 0.25), 1.0);

    vec3 acc = vec3(0.0);
    float wSum = 0.0;
    float invTaps = 1.0 / float(uTapCount);

    for (int i = 0; i < 32; i++) {
      if (i >= uTapCount) break;
      float f = (float(i) + 0.5) * invTaps;
      float ang = float(i) * 2.39996323 + jitterAngle;
      vec2 d = vec2(cos(ang), sin(ang)) * sqrt(f);
      d -= cd * dot(d, cd) * cat * 0.44;

      vec2 tapUv = clamp(uv0 + d * radius * aspectScale, vec2(0.001), vec2(0.999));
      vec3 c = textureLod(mipTex, tapUv, lod).rgb;
      float l = luma(c);
      // Highlight aperture disc energy emphasis (real spherical lens bokeh bloom)
      float w = 1.0 + uHi * l * l;
      acc += c * w;
      wSum += w;
    }

    vec3 bokeh = acc / max(wSum, 1e-4);
    result = (radius < 0.0035)
      ? mix(result, bokeh, clamp(radius / 0.0035, 0.0, 1.0))
      : bokeh;
  }
  return result;
}

void main() {
  float jitter = hashH12(gl_FragCoord.xy) * 6.2831853;

  vec3 colA = (uMix < 0.999)
    ? sampleLensBokeh(tA, tMipA, vUv, uRA, jitter)
    : vec3(0.0);
  vec3 colB = (uMix > 0.001)
    ? sampleLensBokeh(tB, tMipB, vUv, uRB, jitter + 1.570796)
    : vec3(0.0);

  vec3 lin = mix(colA, colB, uMix);
  fragColor = vec4(clamp(toSrgb(lin), 0.0, 1.0), 1.0);
}
`;

/**
 * Universal rack-focus optical bokeh dissolve (`dissolve`, §3.4.1–§3.4.4).
 * Racks outgoing frame A out of focus into cat's-eye aperture bokeh discs while
 * incoming frame B emerges from bokeh into sharp focus in linear light.
 */
export function createDissolveTransition(gfx: TransitionGfxRunner): TransitionPlugin {
  const mipA = gfx.getSharedMipA();
  const mipB = gfx.getSharedMipB();

  const pass = gfx.createPass(DISSOLVE_FRAG, {
    tA: { value: null as import('three').Texture | null },
    tB: { value: null as import('three').Texture | null },
    tMipA: { value: null as import('three').Texture | null },
    tMipB: { value: null as import('three').Texture | null },
    uRA: { value: 0 },
    uRB: { value: 0 },
    uMix: { value: 0 },
    uAsp: { value: 16 / 9 },
    uHi: { value: 3.2 },
    uTapCount: { value: 32 },
  });

  const remap = (x: number, a: number, b: number) => clamp((x - a) / (b - a), 0, 1);

  return {
    name: 'dissolve',
    dur: DISSOLVE_DUR,
    warm(fboA, fboB) {
      this.render({
        A: fboA,
        B: fboB,
        p: 0.5,
        out: gfx.pipeline.pool.ldrOut,
        aspect: fboA.width / Math.max(1, fboA.height),
        time: 0,
      });
    },
    render({ A, B, p, out, aspect, tier }: TransitionRenderParams) {
      if (p <= 0.001) return gfx.blit(A, out);
      if (p >= 0.999) return gfx.blit(B, out);

      const maxCoC = 0.048;
      const rA = maxCoC * quintic(remap(p, 0.0, 0.68));
      const rB = maxCoC * (1.0 - quintic(remap(p, 0.30, 1.0)));
      const mixW = quintic(remap(p, 0.16, 0.84));
      const bell = Math.sin(Math.PI * clamp(p, 0, 1));

      pass.u.tA.value = A.texture;
      pass.u.tB.value = B.texture;
      pass.u.tMipA.value = mipA.update(A);
      pass.u.tMipB.value = mipB.update(B);
      pass.u.uRA.value = rA;
      pass.u.uRB.value = rB;
      pass.u.uMix.value = mixW;
      pass.u.uAsp.value = aspect;
      pass.u.uHi.value = 1.8 + 2.8 * bell;
      pass.u.uTapCount.value = tier === 'low' ? 16 : 32;

      pass.render(out, false);
    },
    dispose() {
      pass.dispose();
    },
  };
}

export const createTransition = createDissolveTransition;
