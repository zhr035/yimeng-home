import * as THREE from 'three';
import type { GpuMemoryLedger } from './vram-ledger';

const SCALE_GRID_VERT = /* glsl */ `
precision highp float;

in vec3 position;
uniform mat4 modelMatrix;
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;

out vec2 vWorldXz;
out vec3 vViewPos;

void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vec4 vp = viewMatrix * wp;
  vWorldXz = wp.xz;
  vViewPos = vp.xyz;
  gl_Position = projectionMatrix * vp;
}
`;

const SCALE_GRID_FRAG = /* glsl */ `
precision highp float;

in vec2 vWorldXz;
in vec3 vViewPos;
out vec4 fragColor;

uniform int uTabletopMode;
uniform float uAlphaScale;

float filteredGridLevel(vec2 coord, vec2 fw, float thicknessPx) {
  vec2 d = abs(fract(coord - 0.5) - 0.5) / max(fw, vec2(1e-5));
  float line = min(d.x, d.y);
  return 1.0 - smoothstep(thicknessPx * 0.5, thicknessPx * 0.5 + 1.0, line);
}

void main() {
  // Hoist screen-space derivatives to top of main() (uniform control flow)
  vec2 fw1m = fwidth(vWorldXz);
  vec2 fw10m = fw1m * 0.1;
  vec2 fw10cm = fw1m * 10.0;
  vec2 fw1cm = fw1m * 100.0;

  float viewDist = length(vViewPos);
  float g1m = filteredGridLevel(vWorldXz, fw1m, 1.7);
  float alpha = 0.0;
  // Deep linear ink colors so lines have high luminance contrast against mid-grey 0.25 linear Clay!
  vec3 col = vec3(0.008, 0.014, 0.028);

  if (uTabletopMode == 1) {
    // Tabletop scale: 1m luminous cobalt, 10cm zero-linear black drafting ink, 1cm rust ink
    float fade1cm = 1.0 - smoothstep(0.24, 0.72, max(fw1cm.x, fw1cm.y));
    float fade10cm = 1.0 - smoothstep(0.35, 0.90, max(fw10cm.x, fw10cm.y));
    float g1cm = filteredGridLevel(vWorldXz * 100.0, fw1cm, 1.2) * fade1cm;
    float g10cm = filteredGridLevel(vWorldXz * 10.0, fw10cm, 1.7) * fade10cm;
    float g1mBold = filteredGridLevel(vWorldXz, fw1m, 2.5);

    alpha = max(g1mBold * 0.94, max(g10cm * 0.78, g1cm * 0.45));
    col = mix(vec3(0.45, 0.04, 0.01), vec3(0.0, 0.004, 0.014), clamp(g10cm + g1mBold, 0.0, 1.0));
    col = mix(col, vec3(0.02, 0.36, 1.85), g1mBold);
    alpha *= 1.0 - smoothstep(9.0, 20.0, viewDist);
  } else {
    // Maritime / architectural world scale: 10m luminous vermilion + 1m zero-linear black slate
    float fade1m = 1.0 - smoothstep(0.28, 0.85, max(fw1m.x, fw1m.y));
    float g10m = filteredGridLevel(vWorldXz * 0.1, fw10m, 2.5);
    float g1mFiltered = filteredGridLevel(vWorldXz, fw1m, 1.8) * fade1m;

    alpha = max(g10m * 0.94, g1mFiltered * 0.76);
    col = mix(vec3(0.0, 0.004, 0.014), vec3(1.85, 0.08, 0.02), g10m);
    alpha *= 1.0 - smoothstep(95.0, 270.0, viewDist);
  }

  // Highlight world origin axes (X=0, Z=0)
  vec2 axisD = abs(vWorldXz) / max(fw1m, vec2(1e-5));
  float axisMask = 1.0 - smoothstep(0.9, 2.1, min(axisD.x, axisD.y));
  col = mix(col, vec3(1.10, 0.05, 0.02), axisMask);
  alpha = max(alpha, axisMask * 0.92);

  alpha *= uAlphaScale;
  if (alpha < 0.004) discard;
  fragColor = vec4(col, alpha);
}
`;

/**
 * Derivative-filtered world-unit scale grid overlay for `?mode=clay&scale=1` (§1.3 V8, §3.3.5).
 */
export class ScaleGridOverlay {
  private readonly scene = new THREE.Scene();
  private readonly geo: THREE.BufferGeometry;
  private readonly mat: THREE.RawShaderMaterial;
  private readonly mesh: THREE.Mesh;

  constructor(ledger: GpuMemoryLedger) {
    const plane = new THREE.PlaneGeometry(600, 600, 1, 1);
    plane.rotateX(-Math.PI / 2);
    this.geo = ledger.trackGeometry(plane, 'debug:scale-grid-plane');

    this.mat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: SCALE_GRID_VERT,
      fragmentShader: SCALE_GRID_FRAG,
      uniforms: {
        uTabletopMode: { value: 1 },
        uAlphaScale: { value: 1.0 },
      },
      transparent: true,
      depthTest: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    this.mesh = new THREE.Mesh(this.geo, this.mat);
    this.mesh.position.y = 0.011;
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
  }

  render(renderer: THREE.WebGLRenderer, camera: THREE.Camera, scaleMode: 'tabletop' | 'world'): void {
    this.mat.uniforms.uTabletopMode.value = scaleMode === 'tabletop' ? 1 : 0;
    this.mesh.position.y = scaleMode === 'tabletop' ? 0.010 : 0.06;

    // Pass 1: Depth-tested crisp reference grid on ground/water plane
    this.mat.depthTest = true;
    this.mat.uniforms.uAlphaScale.value = 1.0;
    renderer.render(this.scene, camera);

    // Pass 2: Subtle ghosted reference ruler (28%) through raised objects/waves for direct V8 dimension audit
    this.mat.depthTest = false;
    this.mat.uniforms.uAlphaScale.value = 0.28;
    renderer.render(this.scene, camera);
  }

  dispose(): void {
    this.geo.dispose();
    this.mat.dispose();
  }
}
