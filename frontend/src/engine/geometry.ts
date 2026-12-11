import * as THREE from 'three';
import type { GpuMemoryLedger } from './vram-ledger';

function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) | 0;
    let e = Math.imul(t ^ (t >>> 15), 1 | t);
    e = (e + Math.imul(e ^ (e >>> 7), 61 | e)) ^ e;
    return ((e ^ (e >>> 14)) >>> 0) / 4294967296;
  };
}

// ============================================================================
// 1. 5,200-Bezier Toroidal Paper-Fiber Height / Gradient / Blotch Texture Baker
// ============================================================================

const PAPER_FIBER_BAKE_VERT = /* glsl */ `
precision highp float;
in vec3 position;
out vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const PAPER_FIBER_BAKE_FRAG = /* glsl */ `
precision highp float;
in vec2 vUv;
out vec4 fragColor;

uniform sampler2D tCanvas;
uniform float uTexSize;

float hashH12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float periodicValueNoise(vec2 p, float period) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hashH12(mod(i, period)), hashH12(mod(i + vec2(1.0, 0.0), period)), f.x),
    mix(hashH12(mod(i + vec2(0.0, 1.0), period)), hashH12(mod(i + vec2(1.0, 1.0), period)), f.x),
    f.y
  );
}

float evalHeight(vec2 u) {
  return textureLod(tCanvas, u, 0.0).r * 0.75
       + 0.16 * periodicValueNoise(u * 256.0, 256.0)
       + 0.09 * periodicValueNoise(u * 512.0 + 7.0, 512.0);
}

void main() {
  vec2 eps = vec2(1.0 / uTexSize, 0.0);
  float h = evalHeight(vUv);
  float dx = evalHeight(vUv + eps) - evalHeight(vUv - eps);
  float dy = evalHeight(vUv + eps.yx) - evalHeight(vUv - eps.yx);
  float blotch = 0.5 * periodicValueNoise(vUv * 8.0, 8.0)
               + 0.3 * periodicValueNoise(vUv * 16.0 + 3.0, 16.0)
               + 0.2 * periodicValueNoise(vUv * 32.0 + 9.0, 32.0);
  fragColor = vec4(h, 0.5 + dx * 1.6, 0.5 + dy * 1.6, blotch);
}
`;

export function bakePaperFiberTexture(
  renderer: THREE.WebGLRenderer,
  size = 1024,
  seed = 27,
  ledger?: GpuMemoryLedger
): THREE.WebGLRenderTarget {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, size, size);
  ctx.lineCap = 'round';

  const rng = mulberry32(seed);
  for (let i = 0; i < 5200; i++) {
    const cx = rng() * size;
    const cy = rng() * size;
    const ang = rng() * Math.PI * 2;
    const len = 8 + rng() * rng() * 60;
    const bend = (rng() - 0.5) * 1.6;
    const width = 0.5 + rng() * 1.3;
    const shade = rng() > 0.5 ? 255 : 0;

    ctx.strokeStyle = `rgba(${shade},${shade},${shade},${(0.05 + rng() * 0.13).toFixed(4)})`;
    ctx.lineWidth = width;

    const ex = Math.cos(ang) * len;
    const ey = Math.sin(ang) * len;
    const qx = Math.cos(ang + bend) * len * 0.5;
    const qy = Math.sin(ang + bend) * len * 0.5;

    for (let ox = -1; ox <= 1; ox++) {
      for (let oy = -1; oy <= 1; oy++) {
        const sx = cx + ox * size;
        const sy = cy + oy * size;
        if (sx < -80 || sy < -80 || sx > size + 80 || sy > size + 80) continue;
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.quadraticCurveTo(sx + qx, sy + qy, sx + ex, sy + ey);
        ctx.stroke();
      }
    }
  }

  const canvasTex = new THREE.CanvasTexture(canvas);
  canvasTex.wrapS = THREE.RepeatWrapping;
  canvasTex.wrapT = THREE.RepeatWrapping;
  canvasTex.colorSpace = THREE.NoColorSpace;

  const rt = new THREE.WebGLRenderTarget(size, size, {
    type: THREE.UnsignedByteType,
    format: THREE.RGBAFormat,
    wrapS: THREE.RepeatWrapping,
    wrapT: THREE.RepeatWrapping,
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
    generateMipmaps: true,
    depthBuffer: false,
    stencilBuffer: false,
  });
  rt.texture.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());

  const triGeo = new THREE.BufferGeometry();
  triGeo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  const mat = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: PAPER_FIBER_BAKE_VERT,
    fragmentShader: PAPER_FIBER_BAKE_FRAG,
    uniforms: {
      tCanvas: { value: canvasTex },
      uTexSize: { value: size },
    },
    side: THREE.FrontSide,
    depthTest: false,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(triGeo, mat);
  mesh.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(mesh);
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  const prevTarget = renderer.getRenderTarget();
  renderer.setRenderTarget(rt);
  renderer.render(scene, cam);
  renderer.setRenderTarget(prevTarget);

  triGeo.dispose();
  mat.dispose();
  canvasTex.dispose();
  return ledger ? ledger.trackRenderTarget(rt, `bake:paper-fiber-${size}`) : rt;
}

// ============================================================================
// 2. Barycentric-Subdivided 14-Triangle Origami Boat Geometry
// ============================================================================

export const ORIGAMI_BOAT_VERTS: Record<string, [number, number, number]> = {
  B:  [ 1.04,  0.47,  0.00],
  S:  [-1.04,  0.47,  0.00],
  K1: [ 0.50, -0.26,  0.00],
  K2: [-0.50, -0.26,  0.00],
  Mp: [ 0.00, -0.29,  0.17],
  Mn: [ 0.00, -0.29, -0.17],
  Rp: [ 0.00,  0.27,  0.42],
  Rn: [ 0.00,  0.27, -0.42],
  A:  [ 0.00,  1.02,  0.00],
  E1: [ 0.52,  0.20,  0.00],
  E2: [-0.52,  0.20,  0.00],
  Gp: [ 0.00,  0.02,  0.20],
  Gn: [ 0.00,  0.02, -0.20],
};

type Vec2Tuple = [number, number];
type OrigamiFaceDef = [string, string, string, number, Vec2Tuple, Vec2Tuple, Vec2Tuple];

export const ORIGAMI_BOAT_FACES: OrigamiFaceDef[] = [
  ['B',  'K1', 'Rp', 0, [0.00, 0.00], [0.25, 0.50], [0.50, 0.00]],
  ['K1', 'Mp', 'Rp', 0, [0.25, 0.50], [0.50, 0.55], [0.50, 0.00]],
  ['Mp', 'K2', 'Rp', 0, [0.50, 0.55], [0.75, 0.50], [0.50, 0.00]],
  ['K2', 'S',  'Rp', 0, [0.75, 0.50], [1.00, 0.00], [0.50, 0.00]],
  ['B',  'Rn', 'K1', 0, [1.00, 1.00], [0.50, 1.00], [0.75, 0.50]],
  ['K1', 'Rn', 'Mn', 0, [0.75, 0.50], [0.50, 1.00], [0.50, 0.45]],
  ['Mn', 'Rn', 'K2', 0, [0.50, 0.45], [0.50, 1.00], [0.25, 0.50]],
  ['K2', 'Rn', 'S',  0, [0.25, 0.50], [0.50, 1.00], [0.00, 1.00]],
  ['K1', 'Mn', 'Mp', 2, [0.20, 0.20], [0.30, 0.40], [0.40, 0.20]],
  ['K2', 'Mp', 'Mn', 2, [0.20, 0.20], [0.30, 0.40], [0.40, 0.20]],
  ['A',  'E1', 'Gp', 1, [0.50, 1.00], [0.98, 0.06], [0.50, 0.02]],
  ['A',  'Gp', 'E2', 1, [0.50, 1.00], [0.50, 0.02], [0.02, 0.06]],
  ['A',  'Gn', 'E1', 1, [0.50, 1.00], [0.50, 0.02], [0.98, 0.06]],
  ['A',  'E2', 'Gn', 1, [0.50, 1.00], [0.02, 0.06], [0.50, 0.02]],
];

export function createOrigamiBoatGeometry(subdiv = 9): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const barys: number[] = [];
  const kinds: number[] = [];

  const faceNormal = new THREE.Vector3();
  const edge1 = new THREE.Vector3();
  const edge2 = new THREE.Vector3();

  ORIGAMI_BOAT_FACES.forEach((face, faceIdx) => {
    const f = new THREE.Vector3(...ORIGAMI_BOAT_VERTS[face[0]]);
    const h = new THREE.Vector3(...ORIGAMI_BOAT_VERTS[face[1]]);
    const d = new THREE.Vector3(...ORIGAMI_BOAT_VERTS[face[2]]);

    edge1.copy(h).sub(f);
    edge2.copy(d).sub(f);
    faceNormal.copy(edge1).cross(edge2).normalize();

    const partKind = face[3];
    const archSign = partKind === 1 ? 0.10 : partKind === 0 ? -0.06 : 0.0;
    const ripplePhase = faceIdx * 1.7;

    const evalDisplaced = (u: number, v: number, w: number): THREE.Vector3 => {
      const p = new THREE.Vector3()
        .addScaledVector(f, u)
        .addScaledVector(h, v)
        .addScaledVector(d, w);
      const E = u * v * w * 27.0;
      const ripple =
        Math.sin(u * 5.0 + ripplePhase) *
        Math.cos(v * 7.0 - ripplePhase) *
        0.012 *
        Math.min(1.0, E * 2.0);
      return p.addScaledVector(faceNormal, archSign * E * 0.55 + ripple);
    };

    const gridBary = (iy: number, is: number): [number, number, number] => {
      const u = iy / subdiv;
      const v = is / subdiv;
      return [u, v, 1.0 - u - v];
    };

    const pushVertex = (bary: [number, number, number]): void => {
      const [u, v, w] = bary;
      const p0 = evalDisplaced(u, v, w);
      const p1 = evalDisplaced(u + 0.004, v - 0.004, w);
      const p2 = evalDisplaced(u, v + 0.004, w - 0.004);
      const n = p1.sub(p0).cross(p2.sub(p0)).normalize();
      if (n.dot(faceNormal) < 0) n.negate();

      positions.push(p0.x, p0.y, p0.z);
      normals.push(n.x, n.y, n.z);
      uvs.push(
        face[4][0] * u + face[5][0] * v + face[6][0] * w,
        face[4][1] * u + face[5][1] * v + face[6][1] * w
      );
      barys.push(u, v, w);
      kinds.push(partKind, faceIdx);
    };

    for (let iy = 0; iy < subdiv; iy++) {
      for (let is = 0; is < subdiv - iy; is++) {
        pushVertex(gridBary(iy, is));
        pushVertex(gridBary(iy + 1, is));
        pushVertex(gridBary(iy, is + 1));
        if (iy + is < subdiv - 1) {
          pushVertex(gridBary(iy + 1, is));
          pushVertex(gridBary(iy + 1, is + 1));
          pushVertex(gridBary(iy, is + 1));
        }
      }
    }
  });

  for (let i = 0; i < uvs.length / 2; i++) {
    const x = positions[i * 3 + 0];
    const y = positions[i * 3 + 1];
    const sideSign = positions[i * 3 + 2] < 0 ? -1 : 1;
    if (kinds[i * 2] === 1) {
      uvs[i * 2 + 0] = 0.5 + x * 0.62 * sideSign;
      uvs[i * 2 + 1] = 0.02 + y * 0.90;
    } else {
      uvs[i * 2 + 0] = 0.5 - x * 0.46 * sideSign;
      uvs[i * 2 + 1] = 0.62 - y * 0.95;
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('aB', new THREE.Float32BufferAttribute(barys, 3));
  geo.setAttribute('aK', new THREE.Float32BufferAttribute(kinds, 2));
  return geo;
}

export function createBoatRayTriUniform(): THREE.Vector3[] {
  return Array.from({ length: 42 }, () => new THREE.Vector3());
}

export function updateBoatWorldTriangles(uTri: THREE.Vector3[], boatMatrixWorld: THREE.Matrix4): void {
  for (let i = 0; i < 14; i++) {
    const face = ORIGAMI_BOAT_FACES[i];
    const verts: [string, string, string] = [face[0], face[1], face[2]];
    for (let c = 0; c < 3; c++) {
      const v = ORIGAMI_BOAT_VERTS[verts[c]];
      uTri[i * 3 + c].set(v[0], v[1], v[2]).applyMatrix4(boatMatrixWorld);
    }
  }
}

// ============================================================================
// 3. Analytical CNC Chamfered Box & Turned Lathe Constructors
// ============================================================================

export function createChamferBoxGeo(
  wx = 1,
  wy = 1,
  wz = 1,
  bevel = 0.08,
  segs = 3
): THREE.BufferGeometry {
  const hx = wx * 0.5;
  const hy = wy * 0.5;
  const hz = wz * 0.5;
  const b = Math.min(bevel, hx * 0.45, hy * 0.45, hz * 0.45);
  const ix = hx - b;
  const iy = hy - b;
  const iz = hz - b;

  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const res = segs * 2 + 3;

  const faces: Array<[number[], number[], number[]]> = [
    [[ 0,  0,  1], [ 1,  0,  0], [ 0,  1,  0]],
    [[ 0,  0, -1], [-1,  0,  0], [ 0,  1,  0]],
    [[ 0,  1,  0], [ 1,  0,  0], [ 0,  0, -1]],
    [[ 0, -1,  0], [ 1,  0,  0], [ 0,  0,  1]],
    [[ 1,  0,  0], [ 0,  0, -1], [ 0,  1,  0]],
    [[-1,  0,  0], [ 0,  0,  1], [ 0,  1,  0]],
  ];

  const axisCoord = (t: number, inner: number, bev: number): [number, number] => {
    if (Math.abs(t) <= 0.5) return [(t / 0.5) * inner, 0];
    const s = Math.sign(t);
    const a = ((Math.abs(t) - 0.5) / 0.5) * (Math.PI * 0.5);
    return [s * (inner + Math.sin(a) * bev), s * Math.sin(a)];
  };

  for (let f = 0; f < 6; f++) {
    const [fn, fu, fv] = faces[f];
    const baseVert = positions.length / 3;
    for (let j = 0; j <= res; j++) {
      const tv = (j / res) * 2 - 1;
      for (let i = 0; i <= res; i++) {
        const tu = (i / res) * 2 - 1;
        const cx = fn[0] !== 0 ? fn[0] : fu[0] !== 0 ? fu[0] * tu : fv[0] * tv;
        const cy = fn[1] !== 0 ? fn[1] : fu[1] !== 0 ? fu[1] * tu : fv[1] * tv;
        const cz = fn[2] !== 0 ? fn[2] : fu[2] !== 0 ? fu[2] * tu : fv[2] * tv;

        const [px, nx] = fn[0] !== 0 ? [fn[0] * (ix + b), fn[0]] : axisCoord(cx, ix, b);
        const [py, ny] = fn[1] !== 0 ? [fn[1] * (iy + b), fn[1]] : axisCoord(cy, iy, b);
        const [pz, nz] = fn[2] !== 0 ? [fn[2] * (iz + b), fn[2]] : axisCoord(cz, iz, b);

        const qx = Math.max(Math.abs(px) - ix, 0) * Math.sign(px);
        const qy = Math.max(Math.abs(py) - iy, 0) * Math.sign(py);
        const qz = Math.max(Math.abs(pz) - iz, 0) * Math.sign(pz);
        const qLen = Math.hypot(qx, qy, qz);

        let fxPos = Math.min(Math.max(px, -ix), ix);
        let fyPos = Math.min(Math.max(py, -iy), iy);
        let fzPos = Math.min(Math.max(pz, -iz), iz);
        let nnx = fn[0];
        let nny = fn[1];
        let nnz = fn[2];

        if (qLen > 1e-6) {
          nnx = qx / qLen;
          nny = qy / qLen;
          nnz = qz / qLen;
          fxPos += nnx * b;
          fyPos += nny * b;
          fzPos += nnz * b;
        } else {
          const nLen = Math.hypot(nx, ny, nz) || 1;
          nnx = nx / nLen;
          nny = ny / nLen;
          nnz = nz / nLen;
        }

        positions.push(fxPos, fyPos, fzPos);
        normals.push(nnx, nny, nnz);
        uvs.push(i / res, j / res);
      }
    }
    const row = res + 1;
    for (let j = 0; j < res; j++) {
      for (let i = 0; i < res; i++) {
        const a = baseVert + j * row + i;
        const bIdx = a + 1;
        const c = a + row;
        const d = c + 1;
        indices.push(a, bIdx, d, a, d, c);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

export function createLatheProfileGeo(
  profile: Array<[radius: number, y: number]>,
  radialSegs = 56
): THREE.BufferGeometry {
  const pts = profile.map(([r, y]) => new THREE.Vector2(Math.max(r, 0.0004), y));
  const geo = new THREE.LatheGeometry(pts, radialSegs);
  geo.computeVertexNormals();
  return geo;
}

// ============================================================================
// 4. 9-Plane Half-Space Cleaved Coastal Rock Generator
// ============================================================================

export function createHalfSpaceClippedRockGeometry(
  seed = 3,
  detail = 4,
  planeCount = 9
): THREE.BufferGeometry {
  const geo = new THREE.IcosahedronGeometry(1, detail);
  const pos = geo.attributes.position;
  const dir = new THREE.Vector3();
  const rng = mulberry32(seed);

  const planeNormals = Array.from({ length: planeCount }, () =>
    new THREE.Vector3(rng() - 0.5, rng() - 0.5, rng() - 0.5).normalize()
  );
  const planeOffsets = planeNormals.map(() => THREE.MathUtils.lerp(0.56, 0.95, rng()));

  for (let i = 0; i < pos.count; i++) {
    dir.fromBufferAttribute(pos, i).normalize();
    let r = 1.0;
    for (let k = 0; k < planeCount; k++) {
      const ndot = dir.dot(planeNormals[k]);
      if (ndot > 0) {
        r = Math.min(r, planeOffsets[k] / ndot);
      }
    }
    r *= 1.0 + 0.04 * Math.sin(dir.x * 9.0 + dir.y * 7.0) * Math.sin(dir.z * 8.0);
    pos.setXYZ(i, dir.x * r, dir.y * r * 0.68, dir.z * r);
  }

  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

// ============================================================================
// 5. Finite-Thickness Stitched Handmade Sheet Mesh (top + bottom + perimeter skirt)
// ============================================================================

/**
 * High-density sheet geometry in local XY (lying on XZ when rotated, or native XZ plane with Y up).
 * Stores `aSide`: +1 top face, -1 bottom face, 0 perimeter deckle edge skirt (thickness ~3.2mm).
 */
export function createFiniteThicknessSheetGeo(
  width = 4.8,
  depth = 3.1,
  segsX = 88,
  segsZ = 60,
  thickness = 0.0055
): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const sides: number[] = [];
  const indices: number[] = [];

  const halfT = thickness * 0.5;
  const row = segsX + 1;

  // Top face (y = +halfT)
  const topBase = 0;
  for (let j = 0; j <= segsZ; j++) {
    const v = j / segsZ;
    const z = (v - 0.5) * depth;
    for (let i = 0; i <= segsX; i++) {
      const u = i / segsX;
      const x = (u - 0.5) * width;
      positions.push(x, halfT, z);
      uvs.push(u, v);
      sides.push(1.0);
    }
  }
  for (let j = 0; j < segsZ; j++) {
    for (let i = 0; i < segsX; i++) {
      const a = topBase + j * row + i;
      const b = a + 1;
      const c = a + row;
      const d = c + 1;
      // CCW winding when viewed from +Y
      indices.push(a, c, b, b, c, d);
    }
  }

  // Bottom face (y = -halfT)
  const botBase = positions.length / 3;
  for (let j = 0; j <= segsZ; j++) {
    const v = j / segsZ;
    const z = (v - 0.5) * depth;
    for (let i = 0; i <= segsX; i++) {
      const u = i / segsX;
      const x = (u - 0.5) * width;
      positions.push(x, -halfT, z);
      uvs.push(u, v);
      sides.push(-1.0);
    }
  }
  for (let j = 0; j < segsZ; j++) {
    for (let i = 0; i < segsX; i++) {
      const a = botBase + j * row + i;
      const b = a + 1;
      const c = a + row;
      const d = c + 1;
      // Reversed winding for -Y face
      indices.push(a, b, c, b, d, c);
    }
  }

  // Stitched perimeter skirt connecting top and bottom edges cleanly
  const addSkirtQuad = (t0: number, t1: number, b0: number, b1: number) => {
    const base = positions.length / 3;
    const copyVert = (srcIdx: number) => {
      positions.push(positions[srcIdx * 3], positions[srcIdx * 3 + 1], positions[srcIdx * 3 + 2]);
      uvs.push(uvs[srcIdx * 2], uvs[srcIdx * 2 + 1]);
      sides.push(0.0);
    };
    copyVert(t0);
    copyVert(t1);
    copyVert(b0);
    copyVert(b1);
    indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
  };

  for (let i = 0; i < segsX; i++) {
    // Front edge (j = segsZ, +Z)
    const tf0 = topBase + segsZ * row + i;
    const tf1 = tf0 + 1;
    const bf0 = botBase + segsZ * row + i;
    const bf1 = bf0 + 1;
    addSkirtQuad(tf0, tf1, bf0, bf1);

    // Back edge (j = 0, -Z)
    const tb0 = topBase + i;
    const tb1 = tb0 + 1;
    const bb0 = botBase + i;
    const bb1 = bb0 + 1;
    addSkirtQuad(tb1, tb0, bb1, bb0);
  }
  for (let j = 0; j < segsZ; j++) {
    // Right edge (i = segsX, +X)
    const tr0 = topBase + j * row + segsX;
    const tr1 = tr0 + row;
    const br0 = botBase + j * row + segsX;
    const br1 = br0 + row;
    addSkirtQuad(tr1, tr0, br1, br0);

    // Left edge (i = 0, -X)
    const tl0 = topBase + j * row;
    const tl1 = tl0 + row;
    const bl0 = botBase + j * row;
    const bl1 = bl0 + row;
    addSkirtQuad(tl0, tl1, bl0, bl1);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('aSide', new THREE.Float32BufferAttribute(sides, 1));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}
