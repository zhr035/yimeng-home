import * as THREE from 'three';
import type { GpuMemoryLedger } from './vram-ledger';

export interface HardwareShadowRig {
  shadowTarget: THREE.WebGLRenderTarget;
  lightCamera: THREE.OrthographicCamera;
  lightViewProj: THREE.Matrix4;
  casterOverrideMaterial: THREE.ShaderMaterial;
  near: number;
  far: number;
  updateLight(lightDir: THREE.Vector3, distance?: number, target?: THREE.Vector3): void;
  renderShadowMap(renderer: THREE.WebGLRenderer, shadowScene: THREE.Scene): void;
  resizeTarget(width: number, height: number): void;
  parkResident(): void;
  ensureTarget(): THREE.WebGLRenderTarget;
  dispose(): void;
}

/**
 * Hardware 2x2 PCF sampler2DShadow depth rig (`RedFormat` slimmed color attachment).
 * Uses a single world-unit bias in fragment receivers (`polygonOffset: false`).
 * Supports `parkResident()` (§3.3.4) to release medium shadow FBOs while parked,
 * and `resizeTarget()` (§3.3.2) to switch seamlessly between HIGH (2048x1448) and LOW (1024x1024).
 */
export function createHardwareShadowRig(
  width = 2048,
  height = 1448,
  frustumHalfWidth = 5.5,
  frustumHalfHeight = 3.9,
  near = 1.0,
  far = 28.0,
  ledger?: GpuMemoryLedger,
  label = 'shadow-rig'
): HardwareShadowRig {
  let curW = width;
  let curH = height;
  let parked = false;

  const allocTarget = (w: number, h: number): THREE.WebGLRenderTarget => {
    const rt = new THREE.WebGLRenderTarget(w, h, {
      format: THREE.RedFormat,
      type: THREE.UnsignedByteType,
      depthBuffer: true,
      stencilBuffer: false,
    });
    const depthTex = new THREE.DepthTexture(w, h, THREE.UnsignedIntType);
    depthTex.format = THREE.DepthFormat;
    depthTex.compareFunction = THREE.LessEqualCompare;
    depthTex.minFilter = THREE.LinearFilter;
    depthTex.magFilter = THREE.LinearFilter;
    depthTex.wrapS = THREE.ClampToEdgeWrapping;
    depthTex.wrapT = THREE.ClampToEdgeWrapping;
    rt.depthTexture = depthTex;
    return ledger ? ledger.trackRenderTarget(rt, `${label}:${w}x${h}`) : rt;
  };

  let shadowTarget = allocTarget(curW, curH);

  const lightCamera = new THREE.OrthographicCamera(
    -frustumHalfWidth,
    frustumHalfWidth,
    frustumHalfHeight,
    -frustumHalfHeight,
    near,
    far
  );
  const lightViewProj = new THREE.Matrix4();

  const casterOverrideMaterial = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: /* glsl */ `
      #include <common>
      #include <batching_pars_vertex>
      void main() {
        #include <batching_vertex>
        vec4 localPos = vec4(position, 1.0);
        #ifdef USE_BATCHING
          localPos = batchingMatrix * localPos;
        #endif
        #ifdef USE_INSTANCING
          localPos = instanceMatrix * localPos;
        #endif
        gl_Position = projectionMatrix * modelViewMatrix * localPos;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      out vec4 fragColor;
      void main() { fragColor = vec4(1.0); }
    `,
    colorWrite: false,
    side: THREE.DoubleSide,
    polygonOffset: false,
  });

  const rig: HardwareShadowRig = {
    get shadowTarget() {
      return shadowTarget;
    },
    lightCamera,
    lightViewProj,
    casterOverrideMaterial,
    near,
    far,
    updateLight(lightDir: THREE.Vector3, distance = 14.0, target = new THREE.Vector3(0, 0, 0)) {
      lightCamera.position.copy(lightDir).normalize().multiplyScalar(distance).add(target);
      lightCamera.lookAt(target);
      lightCamera.updateMatrixWorld();
      lightCamera.updateProjectionMatrix();
      lightViewProj.multiplyMatrices(lightCamera.projectionMatrix, lightCamera.matrixWorldInverse);
    },
    ensureTarget() {
      if (parked) {
        shadowTarget = allocTarget(curW, curH);
        parked = false;
      }
      return shadowTarget;
    },
    parkResident() {
      if (!parked) {
        shadowTarget.depthTexture?.dispose();
        shadowTarget.dispose();
        parked = true;
      }
    },
    resizeTarget(nextW: number, nextH: number) {
      if (curW === nextW && curH === nextH) return;
      curW = nextW;
      curH = nextH;
      if (!parked) {
        shadowTarget.depthTexture?.dispose();
        shadowTarget.dispose();
        shadowTarget = allocTarget(curW, curH);
      }
    },
    renderShadowMap(renderer: THREE.WebGLRenderer, shadowScene: THREE.Scene) {
      rig.ensureTarget();
      const prevOverride = shadowScene.overrideMaterial;
      shadowScene.overrideMaterial = casterOverrideMaterial;
      try {
        renderer.setRenderTarget(shadowTarget);
        renderer.clear(false, true, false);
        renderer.render(shadowScene, lightCamera);
      } finally {
        shadowScene.overrideMaterial = prevOverride;
      }
    },
    dispose() {
      if (!parked) {
        shadowTarget.depthTexture?.dispose();
        shadowTarget.dispose();
        parked = true;
      }
      casterOverrideMaterial.dispose();
    },
  };

  return rig;
}

/** Shared 100% branchless 6-tap IGN-rotated Vogel disk hardware PCF shadow sampler. */
export const VOGEL_SHADOW6_GLSL = /* glsl */ `
const float GOLDEN_ANGLE = 2.39996323;

float ignNoise(vec2 p) {
  return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}

float sampleVogelShadow6(
  sampler2DShadow shadowMap,
  mat4 lvp,
  vec3 biasedWorldPos,
  float softness,
  float worldDepthBias,
  float shadowNear,
  float shadowFar,
  vec2 shadowAspect
) {
  vec4 c = lvp * vec4(biasedWorldPos, 1.0);
  vec3 s = (c.xyz / max(c.w, 1e-6)) * 0.5 + 0.5;
  vec2 border = min(s.xy, 1.0 - s.xy);
  float inFrustum = smoothstep(0.0, 0.025, min(border.x, border.y)) * (1.0 - step(1.0, s.z));
  float outMask = 1.0 - inFrustum;

  float depthBias = worldDepthBias / max(shadowFar - shadowNear, 1e-4);
  float refZ = clamp(s.z - depthBias, 0.0, 1.0);
  float baseAngle = ignNoise(gl_FragCoord.xy) * 6.2831853;
  float acc = 0.0;

  for (int i = 0; i < 6; i++) {
    float f = (float(i) + 0.5) / 6.0;
    float t = baseAngle + float(i) * GOLDEN_ANGLE;
    vec2 d = vec2(cos(t), sin(t)) * sqrt(f) * softness;
    vec2 tapUv = clamp(s.xy + d * shadowAspect, vec2(0.001), vec2(0.999));
    acc += texture(shadowMap, vec3(tapUv, refZ));
  }
  return mix(acc * 0.1666667, 1.0, outMask);
}
`;
