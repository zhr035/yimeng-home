import * as THREE from 'three';
import type { MasterPostPipeline } from './post-pipeline';
import type { TransitionPlugin } from './types';

export const TRANSITION_GLSL_COMMON = /* glsl */ `
vec3 toLinear(vec3 c) {
  vec3 lo = c / 12.92;
  vec3 hi = pow((max(c, vec3(0.0)) + 0.055) / 1.055, vec3(2.4));
  return mix(lo, hi, step(vec3(0.04045), c));
}

vec3 toSrgb(vec3 c) {
  vec3 cl = max(c, vec3(0.0));
  vec3 lo = cl * 12.92;
  vec3 hi = 1.055 * pow(cl, vec3(1.0 / 2.4)) - 0.055;
  return mix(lo, hi, step(vec3(0.0031308), cl));
}

float luma(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

float ss(float a, float b, float x) {
  float t = clamp((x - a) / (b - a), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

float hashH12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec2 hashH22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(
    mix(hashH12(i), hashH12(i + vec2(1.0, 0.0)), f.x),
    mix(hashH12(i + vec2(0.0, 1.0)), hashH12(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}
`;

export const FULLSCREEN_TRI_VERT = /* glsl */ `
precision highp float;
in vec3 position;
out vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const LINEAR_MIP_FRAG = /* glsl */ `
precision highp float;
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D uSrc;
${TRANSITION_GLSL_COMMON}
void main() {
  fragColor = vec4(toLinear(clamp(textureLod(uSrc, vUv, 0.0).rgb, 0.0, 1.0)), 1.0);
}
`;

const GAUSS_MASK_FRAG = /* glsl */ `
precision highp float;
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D tSrc;
uniform vec2 uStep;
uniform float uReadAlpha;
void main() {
  float s = 0.0;
  float w = 0.0;
  for (int i = -7; i <= 7; i++) {
    float k = exp(-float(i * i) / 22.0);
    vec4 t = textureLod(tSrc, vUv + uStep * float(i), 0.0);
    s += k * (uReadAlpha > 0.5 ? t.a : t.r);
    w += k;
  }
  fragColor = vec4(s / w, 0.0, 0.0, 1.0);
}
`;

const COPY_FRAG = /* glsl */ `
precision highp float;
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D tSrc;
void main() {
  fragColor = textureLod(tSrc, vUv, 0.0);
}
`;

/**
 * Shared transition runner wired directly to `MasterPostPipeline.pool` (`capA` / `capB`)
 * so transitions NEVER duplicate full-resolution capture FBOs (§3.3.3).
 */
export class TransitionGfxRunner {
  readonly pipeline: MasterPostPipeline;
  readonly renderer: THREE.WebGLRenderer;
  readonly gl: WebGL2RenderingContext;
  readonly fboType: THREE.TextureDataType;

  physWidth = 1280;
  physHeight = 720;

  private readonly triGeo: THREE.BufferGeometry;
  private readonly triCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly copyPass: ReturnType<TransitionGfxRunner['createPass']>;
  private sharedMipA: ReturnType<TransitionGfxRunner['createLinearMipChain']> | null = null;
  private sharedMipB: ReturnType<TransitionGfxRunner['createLinearMipChain']> | null = null;

  constructor(pipeline: MasterPostPipeline) {
    this.pipeline = pipeline;
    this.renderer = pipeline.renderer;
    this.gl = pipeline.gl;
    this.fboType = pipeline.fboType;
    this.physWidth = Math.max(2, pipeline.width);
    this.physHeight = Math.max(2, pipeline.height);

    this.triGeo = pipeline.ledger.trackGeometry(new THREE.BufferGeometry(), 'trans:fullscreen-tri');
    this.triGeo.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3)
    );
    pipeline.ledger.refreshGeometry(this.triGeo);

    this.copyPass = this.createPass(COPY_FRAG, { tSrc: { value: null as THREE.Texture | null } });
  }

  get fboA(): THREE.WebGLRenderTarget {
    return this.pipeline.pool.capA;
  }

  get fboB(): THREE.WebGLRenderTarget {
    return this.pipeline.pool.capB;
  }

  /** Borrows `pool.hdrMain` during transition rendering (when scenes A/B have already rendered to capA/capB). */
  borrowHdrLayerTarget(): THREE.WebGLRenderTarget {
    return this.pipeline.pool.hdrMain;
  }

  /** Shared half-resolution linear mipmap chain A across all transition plugins. */
  getSharedMipA() {
    if (!this.sharedMipA) {
      this.sharedMipA = this.createLinearMipChain(0.5, 'trans:shared-mipA');
    }
    return this.sharedMipA;
  }

  /** Shared half-resolution linear mipmap chain B across all transition plugins. */
  getSharedMipB() {
    if (!this.sharedMipB) {
      this.sharedMipB = this.createLinearMipChain(0.5, 'trans:shared-mipB');
    }
    return this.sharedMipB;
  }

  resize(w: number, h: number): void {
    this.physWidth = Math.max(2, w);
    this.physHeight = Math.max(2, h);
  }

  createPass<U extends Record<string, THREE.IUniform>>(fragmentShader: string, uniforms: U) {
    const fullUniforms = {
      uRes: { value: new THREE.Vector2(this.physWidth, this.physHeight) },
      ...uniforms,
    } as U & { uRes: THREE.IUniform<THREE.Vector2> };

    const material = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: FULLSCREEN_TRI_VERT,
      fragmentShader,
      uniforms: fullUniforms,
      depthTest: false,
      depthWrite: false,
      side: THREE.FrontSide,
    });
    const mesh = new THREE.Mesh(this.triGeo, material);
    mesh.frustumCulled = false;
    const scene = new THREE.Scene();
    scene.matrixWorldAutoUpdate = false;
    scene.add(mesh);

    return {
      u: fullUniforms,
      material,
      render: (target: THREE.WebGLRenderTarget | null, clear = false) => {
        const w = target ? target.width : this.physWidth;
        const h = target ? target.height : this.physHeight;
        fullUniforms.uRes.value.set(w, h);
        this.renderer.setRenderTarget(target);
        if (clear) this.renderer.clear(true, false, false);
        this.renderer.render(scene, this.triCam);
      },
      dispose: () => material.dispose(),
    };
  }

  blit(src: THREE.WebGLRenderTarget, dst: THREE.WebGLRenderTarget | null): void {
    this.copyPass.u.tSrc.value = src.texture;
    this.copyPass.render(dst, false);
  }

  /**
   * Half-res (or sub-res, capped <= 0.5) linear mipmap chain for anti-aliased minification & bokeh sampling.
   * Enforces §3.3.3: transitions never allocate full-resolution auxiliary RTs.
   */
  createLinearMipChain(scale = 0.5, label = 'trans:linear-mip') {
    const safeScale = Math.min(0.5, Math.max(0.125, scale));
    const rt = this.pipeline.ledger.trackRenderTarget(
      new THREE.WebGLRenderTarget(
        Math.max(2, Math.round(this.physWidth * safeScale)),
        Math.max(2, Math.round(this.physHeight * safeScale)),
        {
          type: this.fboType,
          format: THREE.RGBAFormat,
          minFilter: THREE.LinearMipmapLinearFilter,
          magFilter: THREE.LinearFilter,
          wrapS: THREE.ClampToEdgeWrapping,
          wrapT: THREE.ClampToEdgeWrapping,
          generateMipmaps: true,
          depthBuffer: false,
        }
      ),
      label
    );
    rt.texture.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    const pass = this.createPass(LINEAR_MIP_FRAG, { uSrc: { value: null as THREE.Texture | null } });

    return {
      rt,
      get texture() {
        return rt.texture;
      },
      update: (src: THREE.WebGLRenderTarget) => {
        const w = Math.max(2, Math.round(src.width * safeScale));
        const h = Math.max(2, Math.round(src.height * safeScale));
        if (rt.width !== w || rt.height !== h) rt.setSize(w, h);
        pass.u.uSrc.value = src.texture;
        pass.render(rt, false);
        return rt.texture;
      },
      dispose: () => {
        pass.dispose();
        rt.dispose();
      },
    };
  }

  createDualSoftShadowMask(baseScale = 0.25) {
    const safeBase = Math.min(0.5, baseScale);
    const mk = (s: number, name: string) =>
      this.pipeline.ledger.trackRenderTarget(
        new THREE.WebGLRenderTarget(
          Math.max(2, Math.round(this.physWidth * s)),
          Math.max(2, Math.round(this.physHeight * s)),
          {
            type: this.fboType,
            format: THREE.RGBAFormat,
            minFilter: THREE.LinearFilter,
            magFilter: THREE.LinearFilter,
            depthBuffer: false,
          }
        ),
        `trans:shadow-${name}`
      );
    const tmpNear = mk(safeBase, 'tmpNear');
    const near = mk(safeBase, 'near');
    const tmpFar = mk(safeBase * 0.5, 'tmpFar');
    const far = mk(safeBase * 0.5, 'far');
    const blur = this.createPass(GAUSS_MASK_FRAG, {
      tSrc: { value: null as THREE.Texture | null },
      uStep: { value: new THREE.Vector2() },
      uReadAlpha: { value: 1 },
    });

    const run = (src: THREE.Texture, dst: THREE.WebGLRenderTarget, dx: number, dy: number, alpha: number) => {
      blur.u.tSrc.value = src;
      blur.u.uStep.value.set(dx, dy);
      blur.u.uReadAlpha.value = alpha;
      blur.render(dst, false);
    };

    return {
      near,
      far,
      resize: (w: number, h: number) => {
        const nw = Math.max(2, Math.round(w * safeBase));
        const nh = Math.max(2, Math.round(h * safeBase));
        const fw = Math.max(2, Math.round(w * safeBase * 0.5));
        const fh = Math.max(2, Math.round(h * safeBase * 0.5));
        if (near.width !== nw || near.height !== nh) {
          tmpNear.setSize(nw, nh);
          near.setSize(nw, nh);
          tmpFar.setSize(fw, fh);
          far.setSize(fw, fh);
        }
      },
      update: (rgbaLayerTex: THREE.Texture, radius = 0.006, aspect = 16 / 9) => {
        run(rgbaLayerTex, tmpNear, (radius / aspect) * 0.35, 0, 1);
        run(tmpNear.texture, near, 0, radius * 0.35, 0);
        run(near.texture, tmpFar, (radius / aspect) * 1.1, 0, 0);
        run(tmpFar.texture, far, 0, radius * 1.1, 0);
      },
      dispose: () => {
        blur.dispose();
        tmpNear.dispose();
        near.dispose();
        tmpFar.dispose();
        far.dispose();
      },
    };
  }

  warmTransition(plugin: TransitionPlugin): void {
    const aspect = this.fboA.width / Math.max(1, this.fboA.height);
    plugin.warm(this.fboA, this.fboB);
    plugin.render({
      A: this.fboA,
      B: this.fboB,
      p: 0.45,
      out: this.pipeline.pool.ldrOut,
      aspect,
      time: 1.2,
      tier: this.pipeline.budget.tier,
    });
    this.gl.finish();
  }

  warmAllTransitions(plugins: TransitionPlugin[]): void {
    for (const plugin of plugins) {
      this.warmTransition(plugin);
    }
  }

  dispose(): void {
    this.sharedMipA?.dispose();
    this.sharedMipB?.dispose();
    this.sharedMipA = null;
    this.sharedMipB = null;
    this.copyPass.dispose();
    this.triGeo.dispose();
  }
}
