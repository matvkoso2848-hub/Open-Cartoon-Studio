import * as THREE from 'three';
import { IKChainId, Vec3 } from '../types/studio';

export interface IKChainDefinition {
  id: IKChainId;
  label: string;
  upperBone: string;
  lowerBone: string;
  endBone: string;
  /** Default pole offset relative to character root local space */
  defaultPole: Vec3;
  /** Default resting target in character root local space (computed or seeded at rest) */
  defaultTarget: Vec3;
  /** Side sign for slight anatomical hints (-1 left, +1 right) */
  side: -1 | 1;
}

export const HUMANOID_IK_CHAINS: Record<IKChainId, IKChainDefinition> = {
  leftArm: {
    id: 'leftArm',
    label: 'Left Arm',
    upperBone: 'LeftUpperArm',
    lowerBone: 'LeftForearm',
    endBone: 'LeftHand',
    defaultPole: { x: -0.75, y: 1.1, z: -0.45 },
    defaultTarget: { x: -0.52, y: 0.78, z: 0.12 },
    side: -1,
  },
  rightArm: {
    id: 'rightArm',
    label: 'Right Arm',
    upperBone: 'RightUpperArm',
    lowerBone: 'RightForearm',
    endBone: 'RightHand',
    defaultPole: { x: 0.75, y: 1.1, z: -0.45 },
    defaultTarget: { x: 0.52, y: 0.78, z: 0.12 },
    side: 1,
  },
  leftLeg: {
    id: 'leftLeg',
    label: 'Left Leg',
    upperBone: 'LeftUpperLeg',
    lowerBone: 'LeftLowerLeg',
    endBone: 'LeftFoot',
    defaultPole: { x: -0.17, y: 0.45, z: 0.9 },
    defaultTarget: { x: -0.17, y: 0.08, z: 0.0 },
    side: -1,
  },
  rightLeg: {
    id: 'rightLeg',
    label: 'Right Leg',
    upperBone: 'RightUpperLeg',
    lowerBone: 'RightLowerLeg',
    endBone: 'RightFoot',
    defaultPole: { x: 0.17, y: 0.45, z: 0.9 },
    defaultTarget: { x: 0.17, y: 0.08, z: 0.0 },
    side: 1,
  },
};

function tagRecursive(node: THREE.Object3D, objectId: string): void {
  node.userData.studioObjectId = objectId;
  node.traverse((child) => {
    child.userData.studioObjectId = objectId;
  });
}

function addMesh(
  parent: THREE.Object3D,
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  name: string,
  position: [number, number, number],
  rotation?: [number, number, number],
  scale?: [number, number, number],
): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = name;
  mesh.position.set(position[0], position[1], position[2]);
  if (rotation) mesh.rotation.set(rotation[0], rotation[1], rotation[2]);
  if (scale) mesh.scale.set(scale[0], scale[1], scale[2]);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function makeBone(name: string, x: number, y: number, z: number): THREE.Bone {
  const bone = new THREE.Bone();
  bone.name = name;
  bone.position.set(x, y, z);
  return bone;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(1e-6, edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/** Normalizes up to 4 bone influences so skin weights strictly sum to 1.0 */
function normalizeFourWeights(
  entries: Array<{ index: number; weight: number }>,
): { indices: [number, number, number, number]; weights: [number, number, number, number] } {
  const filtered = entries
    .filter((e) => e.index >= 0 && e.weight > 1e-4)
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 4);

  if (filtered.length === 0) {
    return { indices: [0, 0, 0, 0], weights: [1, 0, 0, 0] };
  }

  let sum = 0;
  for (const e of filtered) sum += e.weight;
  const inv = sum > 0 ? 1 / sum : 1;

  const indices: [number, number, number, number] = [0, 0, 0, 0];
  const weights: [number, number, number, number] = [0, 0, 0, 0];
  for (let i = 0; i < filtered.length; i++) {
    indices[i] = filtered[i].index;
    weights[i] = filtered[i].weight * inv;
  }
  return { indices, weights };
}

interface TubeRingSpec {
  center: THREE.Vector3;
  radiusX: number;
  radiusZ: number;
  /** Direction vector representing the tube tangent (+Y = straight up/down) */
  weights: Array<{ index: number; weight: number }>;
  /** Optional axial cap normal tilt when building non-vertical limbs (arms in A-pose) */
  basisX?: THREE.Vector3;
  basisZ?: THREE.Vector3;
}

/**
 * Generates a closed, smoothly weighted cylindrical/organic tube BufferGeometry in
 * character-root local space with explicit `skinIndex` and `skinWeight` attributes.
 * Works cleanly for torso, arms, and legs with dense rings across joints.
 */
function buildSkinnedTubeGeometry(
  rings: TubeRingSpec[],
  radialSegments: number,
  capBottom = true,
  capTop = true,
): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const skinIndices: number[] = [];
  const skinWeights: number[] = [];
  const indices: number[] = [];

  const ringCount = rings.length;
  const stride = radialSegments + 1;

  for (let r = 0; r < ringCount; r++) {
    const spec = rings[r];
    const vCoord = r / Math.max(1, ringCount - 1);
    const bx = spec.basisX ?? new THREE.Vector3(1, 0, 0);
    const bz = spec.basisZ ?? new THREE.Vector3(0, 0, 1);
    const nw = normalizeFourWeights(spec.weights);

    for (let s = 0; s <= radialSegments; s++) {
      const u = s / radialSegments;
      const angle = u * Math.PI * 2;
      const cx = Math.cos(angle) * spec.radiusX;
      const cz = Math.sin(angle) * spec.radiusZ;

      const px = spec.center.x + bx.x * cx + bz.x * cz;
      const py = spec.center.y + bx.y * cx + bz.y * cz;
      const pz = spec.center.z + bx.z * cx + bz.z * cz;

      positions.push(px, py, pz);
      uvs.push(u, vCoord);
      skinIndices.push(nw.indices[0], nw.indices[1], nw.indices[2], nw.indices[3]);
      skinWeights.push(nw.weights[0], nw.weights[1], nw.weights[2], nw.weights[3]);
    }
  }

  for (let r = 0; r < ringCount - 1; r++) {
    for (let s = 0; s < radialSegments; s++) {
      const a = r * stride + s;
      const b = a + 1;
      const c = (r + 1) * stride + s;
      const d = c + 1;
      indices.push(a, c, b);
      indices.push(b, c, d);
    }
  }

  if (capBottom && ringCount > 0) {
    const spec = rings[0];
    const nw = normalizeFourWeights(spec.weights);
    const centerIdx = positions.length / 3;
    positions.push(spec.center.x, spec.center.y, spec.center.z);
    uvs.push(0.5, 0);
    skinIndices.push(nw.indices[0], nw.indices[1], nw.indices[2], nw.indices[3]);
    skinWeights.push(nw.weights[0], nw.weights[1], nw.weights[2], nw.weights[3]);
    for (let s = 0; s < radialSegments; s++) {
      indices.push(centerIdx, s, s + 1);
    }
  }

  if (capTop && ringCount > 0) {
    const spec = rings[ringCount - 1];
    const nw = normalizeFourWeights(spec.weights);
    const centerIdx = positions.length / 3;
    const baseRingStart = (ringCount - 1) * stride;
    positions.push(spec.center.x, spec.center.y, spec.center.z);
    uvs.push(0.5, 1);
    skinIndices.push(nw.indices[0], nw.indices[1], nw.indices[2], nw.indices[3]);
    skinWeights.push(nw.weights[0], nw.weights[1], nw.weights[2], nw.weights[3]);
    for (let s = 0; s < radialSegments; s++) {
      indices.push(centerIdx, baseRingStart + s + 1, baseRingStart + s);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Ensures outward-facing triangle winding for a closed tube given the direction from rings[0] to rings[last].
 */
function ensureOutwardWinding(geo: THREE.BufferGeometry, rings: TubeRingSpec[]): THREE.BufferGeometry {
  if (rings.length < 2) return geo;
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const norm = geo.getAttribute('normal') as THREE.BufferAttribute;
  const midRing = rings[Math.floor(rings.length / 2)].center;

  let dotSum = 0;
  const count = Math.min(pos.count, 32);
  const step = Math.max(1, Math.floor(pos.count / count));
  for (let i = 0; i < pos.count; i += step) {
    const dx = pos.getX(i) - midRing.x;
    const dy = pos.getY(i) - midRing.y;
    const dz = pos.getZ(i) - midRing.z;
    dotSum += dx * norm.getX(i) + dy * norm.getY(i) + dz * norm.getZ(i);
  }

  if (dotSum < 0 && geo.index) {
    const idx = geo.index.array as Uint16Array | Uint32Array;
    for (let i = 0; i < idx.length; i += 3) {
      const tmp = idx[i + 1];
      idx[i + 1] = idx[i + 2];
      idx[i + 2] = tmp;
    }
    geo.index.needsUpdate = true;
    geo.computeVertexNormals();
  }
  return geo;
}

/**
 * Shared analytical sculpted cartoon head surface in `Head` local coordinates.
 * Guarantees ears, eyes, eyelids, brows, nose, lips, cheeks, hair cap, and jaw
 * all seat onto the exact same continuous surface with zero gaps or overhangs.
 */
function evalHeadPoint(nx: number, ny: number, nz: number): [number, number, number] {
  const rx = 0.228;
  const ry = 0.242;
  const rz = 0.226;

  // Soft youthful taper toward chin & temples with gentle cheek fullness
  const jawTaper = ny < 0 ? 1 - 0.26 * Math.pow(-ny, 1.55) : 1 - 0.03 * Math.pow(ny, 1.8);
  const cheekFull = Math.exp(-Math.pow((ny + 0.12) / 0.34, 2)) * (0.016 * Math.max(0, nz + 0.25));
  const x = nx * (rx * jawTaper + cheekFull * 0.65);

  let y = 0.155 + ny * ry;
  if (ny < -0.5) {
    y += 0.012 * Math.pow((-ny - 0.5) / 0.5, 2);
  }

  let z = -0.008 + nz * rz;
  const frontMask = smoothstep(0.05, 0.75, nz);
  // Subtle rounded forehead
  z += frontMask * Math.exp(-Math.pow((ny - 0.42) / 0.32, 2)) * 0.01;
  // Soft rounded chin forward balance
  z += frontMask * Math.exp(-Math.pow((ny + 0.72) / 0.24, 2)) * 0.016 * (1 - Math.min(1, Math.abs(nx) * 1.6));
  // Softly tucked nape transitioning into neck
  if (nz < 0 && ny < -0.25) {
    z += Math.min(1, (-ny - 0.25) / 0.75) * (-nz) * 0.038;
  }

  // Smooth orbital eye socket recesses so eyeballs rest naturally inside the face
  if (nz > 0.2) {
    const absX = Math.abs(nx);
    const dEyeX = (absX - 0.36) / 0.22;
    const dEyeY = (ny - 0.04) / 0.22;
    const socket = Math.exp(-(dEyeX * dEyeX + dEyeY * dEyeY)) * smoothstep(0.25, 0.75, nz);
    z -= socket * 0.024;
  }

  return [x, y, z];
}

// Calibrated facial anchor constants (shared across geometry & rest pose)
const EYE_RADIUS = 0.049;
const EYE_POS_X = 0.084;
const EYE_POS_Y = 0.165;
const EYE_POS_Z = 0.162;
const UPPER_LID_REST_ROT_X = -0.58;
const LOWER_LID_REST_ROT_X = 0.52;

/**
 * Builds the unified sculpted cartoon head geometry with smooth vertex normals
 * and subtle warm vertex-color blush / socket shading (zero transparent decals).
 */
function createSculptedHeadGeometry(): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(1, 48, 36);
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const count = pos.count;
  const colors = new Float32Array(count * 3);

  for (let i = 0; i < count; i++) {
    const nx = pos.getX(i);
    const ny = pos.getY(i);
    const nz = pos.getZ(i);
    const [x, y, z] = evalHeadPoint(nx, ny, nz);
    pos.setXYZ(i, x, y, z);

    // Subtle painterly skin warmth multiplied over uniform skin base color
    let r = 1.0;
    let g = 1.0;
    let b = 1.0;

    if (nz > 0.15) {
      const fMask = smoothstep(0.15, 0.7, nz);
      // Soft rosy warmth on cheeks
      const absX = Math.abs(nx);
      const cheekDist =
        Math.pow((absX - 0.5) / 0.24, 2) + Math.pow((ny + 0.18) / 0.18, 2);
      const blush = Math.exp(-cheekDist) * fMask * 0.65;
      r += blush * 0.04;
      g -= blush * 0.11;
      b -= blush * 0.09;

      // Subtle nose-bridge warmth
      const noseDist = Math.pow(nx / 0.14, 2) + Math.pow((ny + 0.12) / 0.14, 2);
      const noseWarm = Math.exp(-noseDist) * fMask * 0.35;
      r += noseWarm * 0.03;
      g -= noseWarm * 0.06;
      b -= noseWarm * 0.05;

      // Gentle ambient shadow deep inside eye sockets
      const eyeDist =
        Math.pow((absX - 0.36) / 0.22, 2) + Math.pow((ny - 0.04) / 0.21, 2);
      const socketAO = Math.exp(-eyeDist) * fMask * 0.12;
      r -= socketAO * 0.7;
      g -= socketAO * 1.0;
      b -= socketAO * 0.9;
    }

    // Soft under-chin shadow grounding head onto neck
    if (ny < -0.58) {
      const chinAO = smoothstep(-0.58, -0.98, ny) * 0.12;
      r -= chinAO * 0.75;
      g -= chinAO * 0.95;
      b -= chinAO * 0.9;
    }

    colors[i * 3] = Math.min(1.05, Math.max(0.6, r));
    colors[i * 3 + 1] = Math.min(1.05, Math.max(0.55, g));
    colors[i * 3 + 2] = Math.min(1.05, Math.max(0.55, b));
  }

  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  return geo;
}

/**
 * Generates a high-resolution spherical cartoon eyeball texture (512×256) with
 * exact angular-distance drawing centered at (u=0.5, v=0.5) so iris, limbal ring,
 * pupil, and dual catchlights stay crisp & perfectly circular with zero z-fighting.
 * Mount on a SphereGeometry rotated `rotation.y = -Math.PI / 2` so +X faces +Z.
 */
function createEyeballTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const w = 512;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const img = ctx.createImageData(w, h);
  const data = img.data;

  // Angular radii (radians from front gaze axis)
  const irisR = 0.50;
  const limbalInner = 0.43;
  const pupilR = 0.22;

  // Catchlight centers in local eye-tangent plane (top-left primary, bottom-right subtle)
  const c1x = 0.14;
  const c1y = 0.15;
  const c1r = 0.088;
  const c2x = -0.11;
  const c2y = -0.14;
  const c2r = 0.04;

  for (let py = 0; py < h; py++) {
    const v = 1 - (py + 0.5) / h; // 0 = bottom pole, 1 = top pole
    const theta = (1 - v) * Math.PI;
    const sinT = Math.sin(theta);
    const dirY = Math.cos(theta);

    for (let px = 0; px < w; px++) {
      const u = (px + 0.5) / w;
      const phi = (u - 0.5) * Math.PI * 2; // 0 at u=0.5 -> +X in SphereGeometry
      const cosPhi = Math.cos(phi);
      const dirX = Math.sin(phi) * sinT;
      const dirZ = cosPhi * sinT; // +1 at exact center (u=0.5, v=0.5)

      const ang = Math.acos(Math.max(-1, Math.min(1, dirZ)));
      const idx = (py * w + px) * 4;

      if (ang > irisR + 0.03) {
        // Warm natural sclera with subtle orbital rim ambient shading
        const edgeShade = smoothstep(0.58, 1.55, ang) * 0.11;
        data[idx] = Math.round(248 * (1 - edgeShade * 0.6));
        data[idx + 1] = Math.round(245 * (1 - edgeShade * 0.75));
        data[idx + 2] = Math.round(241 * (1 - edgeShade * 0.65));
        data[idx + 3] = 255;
        continue;
      }

      // Compute clean iris color + fibrous radial bands + lower bounce glow
      const radialAngle = Math.atan2(dirY, dirX);
      const fiber =
        Math.sin(radialAngle * 24) * 0.5 +
        Math.sin(radialAngle * 42 + 1.3) * 0.3 +
        Math.cos(radialAngle * 14 - 0.7) * 0.2;
      const normR = ang / irisR;

      // Rich cartoon cerulean-teal gradient with brighter lower arc
      const lowerGlow = smoothstep(0.05, -0.35, dirY) * smoothstep(0.35, 0.85, normR) * 0.42;
      const upperShade = smoothstep(0.0, 0.45, dirY) * 0.28;

      let rr = 48 + fiber * 8 + lowerGlow * 75 - upperShade * 28;
      let gg = 136 + fiber * 14 + lowerGlow * 78 - upperShade * 48;
      let bb = 178 + fiber * 16 + lowerGlow * 56 - upperShade * 42;

      // Dark limbal border framing the iris naturally
      if (normR > limbalInner / irisR) {
        const lt = smoothstep(limbalInner / irisR, 0.96, normR);
        rr = rr * (1 - lt) + 18 * lt;
        gg = gg * (1 - lt) + 46 * lt;
        bb = bb * (1 - lt) + 72 * lt;
      }

      // Soft inner shadow around pupil
      const pupilHalo = smoothstep(pupilR + 0.08, pupilR, ang);
      rr *= 1 - pupilHalo * 0.5;
      gg *= 1 - pupilHalo * 0.4;
      bb *= 1 - pupilHalo * 0.3;

      // Crisp dark pupil
      const pBlend = smoothstep(pupilR + 0.014, pupilR - 0.012, ang);
      rr = rr * (1 - pBlend) + 14 * pBlend;
      gg = gg * (1 - pBlend) + 19 * pBlend;
      bb = bb * (1 - pBlend) + 27 * pBlend;

      // Anti-aliased soft transition from iris outer ring into sclera
      const sclBlend = smoothstep(irisR - 0.016, irisR + 0.016, ang);
      if (sclBlend > 0) {
        rr = rr * (1 - sclBlend) + 236 * sclBlend;
        gg = gg * (1 - sclBlend) + 232 * sclBlend;
        bb = bb * (1 - sclBlend) + 228 * sclBlend;
      }

      // Crisp spherical specular catchlights (zero floating geometry!)
      const d1 = Math.hypot(dirX - c1x, dirY - c1y);
      const d2 = Math.hypot(dirX - c2x, dirY - c2y);
      const catch1 = dirZ > 0.5 ? smoothstep(c1r + 0.012, c1r - 0.012, d1) : 0;
      const catch2 = dirZ > 0.5 ? smoothstep(c2r + 0.01, c2r - 0.01, d2) * 0.72 : 0;
      const catchAmt = Math.min(1, catch1 + catch2);
      if (catchAmt > 0) {
        rr = rr * (1 - catchAmt) + 255 * catchAmt;
        gg = gg * (1 - catchAmt) + 255 * catchAmt;
        bb = bb * (1 - catchAmt) + 255 * catchAmt;
      }

      data[idx] = Math.max(0, Math.min(255, Math.round(rr)));
      data[idx + 1] = Math.max(0, Math.min(255, Math.round(gg)));
      data[idx + 2] = Math.max(0, Math.min(255, Math.round(bb)));
      data[idx + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Builds a closed, watertight solid curved spherical eyelid shell with real skin
 * thickness so close-up/side/3-4 views never show paper-thin edges or hollow insides.
 * Wraps the front hemisphere facing +Z (phi ∈ [-0.14, π+0.14]) so back never pokes out.
 */
function createSolidEyelidGeometry(
  rIn: number,
  rOut: number,
  isUpper: boolean,
): THREE.BufferGeometry {
  const phiSegs = 28;
  const thetaSegs = 14;
  const phiStart = -0.14;
  const phiEnd = Math.PI + 0.14;
  // Slight overlap past equator ensures a watertight closed seam at blink = 1
  const thetaStart = isUpper ? 0.0 : Math.PI * 0.485;
  const thetaEnd = isUpper ? Math.PI * 0.515 : Math.PI;

  const positions: number[] = [];
  const indices: number[] = [];

  const pushSph = (r: number, theta: number, phi: number) => {
    const st = Math.sin(theta);
    positions.push(-r * Math.cos(phi) * st, r * Math.cos(theta), r * Math.sin(phi) * st);
  };

  const stride = phiSegs + 1;
  const outerOffset = 0;
  for (let ti = 0; ti <= thetaSegs; ti++) {
    const th = thetaStart + (thetaEnd - thetaStart) * (ti / thetaSegs);
    for (let pi = 0; pi <= phiSegs; pi++) {
      const ph = phiStart + (phiEnd - phiStart) * (pi / phiSegs);
      pushSph(rOut, th, ph);
    }
  }

  const innerOffset = positions.length / 3;
  for (let ti = 0; ti <= thetaSegs; ti++) {
    const th = thetaStart + (thetaEnd - thetaStart) * (ti / thetaSegs);
    for (let pi = 0; pi <= phiSegs; pi++) {
      const ph = phiStart + (phiEnd - phiStart) * (pi / phiSegs);
      pushSph(rIn, th, ph);
    }
  }

  // Outer surface faces outward
  for (let ti = 0; ti < thetaSegs; ti++) {
    for (let pi = 0; pi < phiSegs; pi++) {
      const a = outerOffset + ti * stride + pi;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  // Inner surface faces inward toward eyeball
  for (let ti = 0; ti < thetaSegs; ti++) {
    for (let pi = 0; pi < phiSegs; pi++) {
      const a = innerOffset + ti * stride + pi;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }

  // Stitch the visible front eyelid rim (bottom row for upper lid, top row for lower lid)
  const rimRow = isUpper ? thetaSegs : 0;
  for (let pi = 0; pi < phiSegs; pi++) {
    const o0 = outerOffset + rimRow * stride + pi;
    const o1 = o0 + 1;
    const i0 = innerOffset + rimRow * stride + pi;
    const i1 = i0 + 1;
    if (isUpper) {
      indices.push(o0, i0, o1, o1, i0, i1);
    } else {
      indices.push(o0, o1, i0, o1, i1, i0);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds a slender, smoothly tapered curved upper eyelash rim glued directly onto
 * the outer front lip of the upper eyelid (replaces bulky floating torus rings).
 */
function createTaperedLashArcGeometry(radius: number): THREE.BufferGeometry {
  const segs = 22;
  const radSegs = 8;
  const phiStart = Math.PI * 0.14;
  const phiEnd = Math.PI * 0.86;
  const theta = Math.PI * 0.51;

  const curvePts: THREE.Vector3[] = [];
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const ph = phiStart + (phiEnd - phiStart) * t;
    const st = Math.sin(theta);
    curvePts.push(
      new THREE.Vector3(-radius * Math.cos(ph) * st, radius * Math.cos(theta), radius * Math.sin(ph) * st),
    );
  }
  const curve = new THREE.CatmullRomCurve3(curvePts);
  const geo = new THREE.TubeGeometry(curve, segs, 0.0036, radSegs, false);

  // Taper tips smoothly down to delicate corners
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const vPerRing = radSegs + 1;
  const center = new THREE.Vector3();
  const tmp = new THREE.Vector3();
  for (let r = 0; r <= segs; r++) {
    const t = r / segs;
    const taper = 0.25 + 0.75 * Math.pow(Math.sin(t * Math.PI), 0.75);
    curve.getPointAt(t, center);
    for (let k = 0; k < vPerRing; k++) {
      const idx = r * vPerRing + k;
      tmp.fromBufferAttribute(pos, idx).sub(center).multiplyScalar(taper).add(center);
      pos.setXYZ(idx, tmp.x, tmp.y, tmp.z);
    }
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds a fitted solid cartoon hair cap molded directly onto `evalHeadPoint` so
 * there are ZERO floating forehead gaps or bald side cuts. Sweeps softly across
 * the upper forehead hairline and wraps around the back nape behind the ears.
 */
function createFittedHairCapGeometry(): THREE.BufferGeometry {
  const phiSegs = 40;
  const thetaSegs = 24;
  const positions: number[] = [];
  const indices: number[] = [];

  const getHairShellPoint = (thetaFrac: number, phi: number, offset: number): [number, number, number] => {
    const nx = -Math.cos(phi);
    const nz = Math.sin(phi);
    const frontFactor = smoothstep(-0.15, 0.65, nz);
    const sideFactor = smoothstep(0.1, 0.75, Math.abs(nx));
    // Forehead hairline sits higher (above raised brows), sweeping lower behind ears & nape
    let maxTheta = Math.PI * (0.76 - frontFactor * 0.45 + sideFactor * 0.03 * (1 - frontFactor));
    // Soft gentle temple curves framing face cleanly
    if (nz > 0.2) {
      maxTheta -= Math.exp(-Math.pow((Math.abs(nx) - 0.56) / 0.2, 2)) * frontFactor * 0.04;
    }
    const theta = thetaFrac * maxTheta;
    const st = Math.sin(theta);
    const sx = -Math.cos(phi) * st;
    const sy = Math.cos(theta);
    const sz = Math.sin(phi) * st;
    const [hx, hy, hz] = evalHeadPoint(sx, sy, sz);
    const len = Math.hypot(sx, sy, sz) || 1;
    // Slight crown volume tapering softly at the hairline rim for natural silhouette
    const rimTaper = Math.min(1, (1 - thetaFrac) * 4.5);
    const thick = offset * (0.35 + 0.65 * rimTaper);
    return [hx + (sx / len) * thick, hy + (sy / len) * thick, hz + (sz / len) * thick];
  };

  const stride = phiSegs + 1;
  const outerOffset = 0;
  for (let ti = 0; ti <= thetaSegs; ti++) {
    const tf = ti / thetaSegs;
    for (let pi = 0; pi <= phiSegs; pi++) {
      const ph = (pi / phiSegs) * Math.PI * 2;
      const [x, y, z] = getHairShellPoint(tf, ph, 0.022);
      positions.push(x, y, z);
    }
  }

  const innerOffset = positions.length / 3;
  for (let ti = 0; ti <= thetaSegs; ti++) {
    const tf = ti / thetaSegs;
    for (let pi = 0; pi <= phiSegs; pi++) {
      const ph = (pi / phiSegs) * Math.PI * 2;
      const [x, y, z] = getHairShellPoint(tf, ph, -0.004);
      positions.push(x, y, z);
    }
  }

  for (let ti = 0; ti < thetaSegs; ti++) {
    for (let pi = 0; pi < phiSegs; pi++) {
      const a = outerOffset + ti * stride + pi;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }
  for (let ti = 0; ti < thetaSegs; ti++) {
    for (let pi = 0; pi < phiSegs; pi++) {
      const a = innerOffset + ti * stride + pi;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }
  const rimRow = thetaSegs;
  for (let pi = 0; pi < phiSegs; pi++) {
    const o0 = outerOffset + rimRow * stride + pi;
    const o1 = o0 + 1;
    const i0 = innerOffset + rimRow * stride + pi;
    const i1 = i0 + 1;
    indices.push(o0, i0, o1, o1, i0, i1);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Builds a smooth tapered curved hair lock (for bangs/tuft/sideburns). */
function createHairLockGeometry(
  points: THREE.Vector3[],
  baseRadius: number,
  tipRadius: number,
): THREE.BufferGeometry {
  const segs = 16;
  const radSegs = 8;
  const curve = new THREE.CatmullRomCurve3(points);
  const geo = new THREE.TubeGeometry(curve, segs, baseRadius, radSegs, false);
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const vPerRing = radSegs + 1;
  const center = new THREE.Vector3();
  const tmp = new THREE.Vector3();
  for (let r = 0; r <= segs; r++) {
    const t = r / segs;
    const scale =
      (1 - t) * (1 - 0.1 * t) + t * (tipRadius / Math.max(0.001, baseRadius));
    curve.getPointAt(t, center);
    for (let k = 0; k < vPerRing; k++) {
      const idx = r * vPerRing + k;
      tmp.fromBufferAttribute(pos, idx).sub(center).multiplyScalar(scale).add(center);
      pos.setXYZ(idx, tmp.x, tmp.y, tmp.z);
    }
  }
  geo.computeVertexNormals();
  return geo;
}

export const LIP_MORPH_NAMES = [
  'Smile',
  'Frown',
  'Open',
  'Stretch',
  'Pucker',
  'CornerLeft',
  'CornerRight',
  'Press',
] as const;

/**
 * Builds a tapered morphable curved lip geometry (upper or lower) hugging the
 * sculpted face curvature with 8 real morph targets:
 *  - `Smile`, `Frown`, `Open`, `Stretch`, `Pucker`, `CornerLeft`, `CornerRight`, `Press`
 * Ends taper smoothly into cheek skin so the mouth reads cleanly without blunt tubes.
 */
function createMorphableLipGeometry(isUpper: boolean): THREE.BufferGeometry {
  const baseY = isUpper ? 0.0055 : -0.0055;
  const centerArch = isUpper ? 0.003 : -0.0025;
  const maxRadius = isUpper ? 0.0085 : 0.0092;
  const segs = 22;
  const radSegs = 10;

  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.056, 0.0, -0.015),
    new THREE.Vector3(-0.028, baseY + centerArch * 0.45, -0.002),
    new THREE.Vector3(0, baseY + centerArch, 0.004),
    new THREE.Vector3(0.028, baseY + centerArch * 0.45, -0.002),
    new THREE.Vector3(0.056, 0.0, -0.015),
  ]);

  const geo = new THREE.TubeGeometry(curve, segs, maxRadius, radSegs, false);

  // Smoothly taper lip ends down toward mouth corners so lips blend organically
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const vPerRing = radSegs + 1;
  const center = new THREE.Vector3();
  const tmp = new THREE.Vector3();
  for (let r = 0; r <= segs; r++) {
    const t = r / segs;
    const taper = 0.28 + 0.72 * Math.pow(Math.sin(t * Math.PI), 0.6);
    curve.getPointAt(t, center);
    for (let k = 0; k < vPerRing; k++) {
      const idx = r * vPerRing + k;
      tmp.fromBufferAttribute(pos, idx).sub(center);
      tmp.set(tmp.x * taper, tmp.y * taper * 0.85, tmp.z * taper * 0.72);
      tmp.add(center);
      pos.setXYZ(idx, tmp.x, tmp.y, tmp.z);
    }
  }
  geo.computeVertexNormals();

  const count = pos.count;
  const makeBuf = () => new Float32Array(count * 3);
  const smileArr = makeBuf();
  const frownArr = makeBuf();
  const openArr = makeBuf();
  const stretchArr = makeBuf();
  const puckerArr = makeBuf();
  const cornerLeftArr = makeBuf();
  const cornerRightArr = makeBuf();
  const pressArr = makeBuf();

  for (let i = 0; i < count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const nx = Math.min(1, Math.abs(x) / 0.058);
    const centerMask = 1 - nx * nx;
    const cornerMask = nx * nx;
    const leftMask = x < 0 ? Math.min(1, (-x / 0.056) * 1.15) : 0;
    const rightMask = x > 0 ? Math.min(1, (x / 0.056) * 1.15) : 0;
    const sign = isUpper ? 1 : -1;

    smileArr[i * 3] = x * 1.18;
    smileArr[i * 3 + 1] = y + cornerMask * 0.022 + (isUpper ? centerMask * 0.005 : -centerMask * 0.006);
    smileArr[i * 3 + 2] = z - cornerMask * 0.011;

    frownArr[i * 3] = x * 0.94;
    frownArr[i * 3 + 1] = y - cornerMask * 0.022 + centerMask * 0.005;
    frownArr[i * 3 + 2] = z + cornerMask * 0.002;

    openArr[i * 3] = x * 0.9;
    openArr[i * 3 + 1] = y + sign * (0.01 + centerMask * 0.018);
    openArr[i * 3 + 2] = z + centerMask * 0.004;

    stretchArr[i * 3] = x * 1.24;
    stretchArr[i * 3 + 1] = y + sign * centerMask * 0.004;
    stretchArr[i * 3 + 2] = z - cornerMask * 0.013;

    puckerArr[i * 3] = x * 0.56;
    puckerArr[i * 3 + 1] = y + sign * centerMask * 0.009;
    puckerArr[i * 3 + 2] = z + centerMask * 0.02;

    cornerLeftArr[i * 3] = x - leftMask * 0.006;
    cornerLeftArr[i * 3 + 1] = y + leftMask * leftMask * 0.024;
    cornerLeftArr[i * 3 + 2] = z - leftMask * 0.005;

    cornerRightArr[i * 3] = x + rightMask * 0.006;
    cornerRightArr[i * 3 + 1] = y + rightMask * rightMask * 0.024;
    cornerRightArr[i * 3 + 2] = z - rightMask * 0.005;

    pressArr[i * 3] = x * 0.92;
    pressArr[i * 3 + 1] = y * 0.3;
    pressArr[i * 3 + 2] = z - centerMask * 0.005;
  }

  geo.morphAttributes.position = [
    new THREE.Float32BufferAttribute(smileArr, 3),
    new THREE.Float32BufferAttribute(frownArr, 3),
    new THREE.Float32BufferAttribute(openArr, 3),
    new THREE.Float32BufferAttribute(stretchArr, 3),
    new THREE.Float32BufferAttribute(puckerArr, 3),
    new THREE.Float32BufferAttribute(cornerLeftArr, 3),
    new THREE.Float32BufferAttribute(cornerRightArr, 3),
    new THREE.Float32BufferAttribute(pressArr, 3),
  ];
  geo.userData.morphTargetNames = [...LIP_MORPH_NAMES];
  return geo;
}

/**
 * Builds a slightly curved tapered cartoon eyebrow arch centered at origin so tilting
 * and furrowing feel expressive rather than stiff straight bars.
 */
function createEyebrowGeometry(side: -1 | 1): THREE.BufferGeometry {
  const segs = 14;
  const radSegs = 8;
  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-side * 0.038, -0.003, 0.006),
    new THREE.Vector3(0, 0.009, 0.011),
    new THREE.Vector3(side * 0.04, -0.006, -0.003),
  ]);
  const geo = new THREE.TubeGeometry(curve, segs, 0.0105, radSegs, false);
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const vPerRing = radSegs + 1;
  const center = new THREE.Vector3();
  const tmp = new THREE.Vector3();
  for (let r = 0; r <= segs; r++) {
    const t = r / segs;
    // Slightly fuller inner brow tapering gracefully toward temple
    const taper = 0.55 + 0.55 * Math.pow(Math.sin(t * Math.PI), 0.55) * (1 - t * 0.25);
    curve.getPointAt(t, center);
    for (let k = 0; k < vPerRing; k++) {
      const idx = r * vPerRing + k;
      tmp.fromBufferAttribute(pos, idx).sub(center).multiplyScalar(taper).add(center);
      pos.setXYZ(idx, tmp.x, tmp.y, tmp.z);
    }
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds the Sample Humanoid character with:
 * - Real **40-bone** hierarchical `THREE.Bone` rig (20 core body bones + 20 finger bones)
 * - Real **`THREE.SkinnedMesh` + `THREE.Skeleton`** with normalized smooth skin weights
 *   across shoulders, elbows, hips, waist, and knees (no gaps when bending!)
 * - Cohesive sculpted cartoon head, spherical UV-mapped eyes, solid curved eyelids,
 *   tapered lash line, morphable lips, sculpted nose/ears, and fitted hair
 * - Articulated hands with 5 fingers × 2 phalanx bones per hand for gestures
 *
 * Hierarchy:
 * Root
 *  └─ Hips
 *      ├─ Spine
 *      │   └─ Chest
 *      │       ├─ Neck -> Head
 *      │       ├─ LeftShoulder -> LeftUpperArm -> LeftForearm -> LeftHand -> 5×2 Finger bones
 *      │       └─ RightShoulder -> RightUpperArm -> RightForearm -> RightHand -> 5×2 Finger bones
 *      ├─ LeftUpperLeg -> LeftLowerLeg -> LeftFoot
 *      └─ RightUpperLeg -> RightLowerLeg -> RightFoot
 */
export function createRiggedSampleHumanoid(
  objectId: string,
  jacketColor = '#e07a3f',
): THREE.Group {
  const root = new THREE.Group();
  root.name = 'Sample Humanoid';

  // Calibrated PBR material palette with consistent skin across head, neck, ears, hands
  const jacketMat = new THREE.MeshStandardMaterial({
    color: jacketColor,
    roughness: 0.72,
    metalness: 0.04,
  });
  jacketMat.name = 'ocs_primary_tint';

  const skinMat = new THREE.MeshStandardMaterial({
    color: '#f2c39e',
    roughness: 0.62,
    metalness: 0.0,
  });

  const headSkinMat = new THREE.MeshStandardMaterial({
    color: '#f2c39e',
    roughness: 0.62,
    metalness: 0.0,
    vertexColors: true,
  });

  const earInnerMat = new THREE.MeshStandardMaterial({
    color: '#de9d81',
    roughness: 0.74,
    metalness: 0.0,
  });

  const pantsMat = new THREE.MeshStandardMaterial({
    color: '#2e3a4e',
    roughness: 0.82,
    metalness: 0.02,
  });

  const beltMat = new THREE.MeshStandardMaterial({
    color: '#1e222b',
    roughness: 0.45,
    metalness: 0.15,
  });

  const buckleMat = new THREE.MeshStandardMaterial({
    color: '#e5b85c',
    roughness: 0.22,
    metalness: 0.9,
  });

  const hairMat = new THREE.MeshStandardMaterial({
    color: '#3a2d26',
    roughness: 0.76,
    metalness: 0.04,
  });

  const mouthCavityMat = new THREE.MeshStandardMaterial({
    color: '#3b161b',
    roughness: 0.92,
    metalness: 0.0,
  });

  const shoeUpperMat = new THREE.MeshStandardMaterial({
    color: '#d9dfe9',
    roughness: 0.48,
    metalness: 0.08,
  });

  const shoeSoleMat = new THREE.MeshStandardMaterial({
    color: '#262b36',
    roughness: 0.85,
    metalness: 0.0,
  });

  const eyeballTex = createEyeballTexture();
  const eyeMat = new THREE.MeshPhysicalMaterial({
    color: eyeballTex ? '#ffffff' : '#f8f5f1',
    ...(eyeballTex ? { map: eyeballTex } : {}),
    roughness: 0.12,
    metalness: 0.0,
    clearcoat: 0.85,
    clearcoatRoughness: 0.1,
  });

  const lipMat = new THREE.MeshStandardMaterial({
    color: '#c97b6d',
    roughness: 0.48,
    metalness: 0.0,
  });

  const teethMat = new THREE.MeshStandardMaterial({
    color: '#f3efe6',
    roughness: 0.3,
    metalness: 0.0,
  });

  const tongueMat = new THREE.MeshStandardMaterial({
    color: '#d46a6e',
    roughness: 0.56,
    metalness: 0.0,
  });

  // Opaque matte skin-tinted cheek cushion (zero transparency artifacts or harsh rings)
  const cheekMat = new THREE.MeshStandardMaterial({
    color: '#f0b69d',
    roughness: 0.64,
    metalness: 0.0,
  });

  const lashMat = new THREE.MeshStandardMaterial({
    color: '#241b17',
    roughness: 0.7,
    metalness: 0.0,
  });

  // --- REAL HUMANOID BONE HIERARCHY (20 core + 20 finger = 40 bones) ---
  const allBones: THREE.Bone[] = [];
  const boneIndex = new Map<string, number>();
  const registerBone = (bone: THREE.Bone): THREE.Bone => {
    boneIndex.set(bone.name, allBones.length);
    allBones.push(bone);
    return bone;
  };

  const rootBone = registerBone(makeBone('Root', 0, 0, 0));
  root.add(rootBone);

  const hips = registerBone(makeBone('Hips', 0, 0.86, 0));
  rootBone.add(hips);

  const spine = registerBone(makeBone('Spine', 0, 0.16, 0));
  hips.add(spine);

  const chest = registerBone(makeBone('Chest', 0, 0.24, 0));
  spine.add(chest);

  const neck = registerBone(makeBone('Neck', 0, 0.3, 0));
  chest.add(neck);

  const head = registerBone(makeBone('Head', 0, 0.16, 0));
  neck.add(head);

  // Rigid accessories attached cleanly to Hips, Chest, Head
  addMesh(
    hips,
    new THREE.CylinderGeometry(0.245, 0.245, 0.055, 22),
    beltMat,
    'Belt',
    [0, 0.065, 0],
    undefined,
    [1.12, 1, 0.79],
  );
  addMesh(
    hips,
    new THREE.BoxGeometry(0.09, 0.065, 0.04),
    buckleMat,
    'Belt Buckle',
    [0, 0.065, 0.195],
  );
  addMesh(
    chest,
    new THREE.TorusGeometry(0.135, 0.034, 10, 24),
    beltMat,
    'Collar',
    [0, 0.275, 0],
    [Math.PI / 2, 0, 0],
  );

  // Neck mesh (smooth tapered cylinder tucked cleanly beneath jawline)
  addMesh(
    neck,
    new THREE.CylinderGeometry(0.072, 0.088, 0.18, 20),
    skinMat,
    'Neck Mesh',
    [0, 0.055, -0.008],
  );

  // --- UNIFIED SCULPTED HEAD & FACE ---
  addMesh(
    head,
    createSculptedHeadGeometry(),
    headSkinMat,
    'Cranium',
    [0, 0, 0],
  );

  // Properly positioned sculpted Ears (outer rounded helix + recessed soft inner ear)
  for (const side of [-1, 1] as const) {
    const label = side < 0 ? 'Left' : 'Right';
    const earGroup = new THREE.Group();
    earGroup.name = `${label} Ear`;
    earGroup.position.set(side * 0.219, 0.135, -0.012);
    earGroup.rotation.set(0.05, side * -0.18, side * -0.08);
    head.add(earGroup);

    addMesh(
      earGroup,
      new THREE.SphereGeometry(0.048, 16, 14),
      skinMat,
      `${label} Ear Outer`,
      [0, 0, 0],
      undefined,
      [0.44, 1.0, 0.72],
    );
    addMesh(
      earGroup,
      new THREE.SphereGeometry(0.028, 12, 10),
      earInnerMat,
      `${label} Ear Inner`,
      [side * 0.009, -0.002, 0.009],
      undefined,
      [0.36, 0.85, 0.62],
    );
  }

  // Soft sculpted cartoon Nose seated smoothly between eyes and upper lip
  const noseGroup = new THREE.Group();
  noseGroup.name = 'Nose';
  noseGroup.position.set(0, 0.114, 0.208);
  head.add(noseGroup);
  addMesh(
    noseGroup,
    new THREE.SphereGeometry(0.026, 16, 12),
    skinMat,
    'Nose Tip',
    [0, -0.002, 0.024],
    undefined,
    [1.06, 0.82, 1.15],
  );
  addMesh(
    noseGroup,
    new THREE.CapsuleGeometry(0.014, 0.032, 6, 12),
    skinMat,
    'Nose Bridge',
    [0, 0.022, 0.007],
    [0.38, 0, 0],
    [0.95, 1, 0.85],
  );

  // Articulated Jaw & Chin Pivot — neatly NESTED inside sculpted jawline at rest (no step seam!)
  // Hinges downward cleanly ONLY when jawOpen > 0.
  const jawPivot = new THREE.Group();
  jawPivot.name = 'Jaw Pivot';
  jawPivot.position.set(0, 0.068, 0.02);
  head.add(jawPivot);

  addMesh(
    jawPivot,
    new THREE.SphereGeometry(0.145, 22, 16),
    skinMat,
    'Lower Jaw',
    [0, -0.044, 0.056],
    undefined,
    [0.96, 0.56, 0.78],
  );
  addMesh(
    jawPivot,
    new THREE.SphereGeometry(0.072, 16, 12),
    skinMat,
    'Chin',
    [0, -0.072, 0.088],
    undefined,
    [1.12, 0.74, 0.76],
  );

  // Teeth & Tongue tucked neatly behind lips (only revealed when mouth/jaw opens)
  const upperTeeth = addMesh(
    head,
    new THREE.CylinderGeometry(0.046, 0.044, 0.016, 14, 1, false, -Math.PI * 0.4, Math.PI * 0.8),
    teethMat,
    'Upper Teeth',
    [0, 0.061, 0.156],
  );
  upperTeeth.visible = false;

  const lowerTeeth = addMesh(
    jawPivot,
    new THREE.CylinderGeometry(0.043, 0.041, 0.015, 14, 1, false, -Math.PI * 0.38, Math.PI * 0.76),
    teethMat,
    'Lower Teeth',
    [0, -0.016, 0.132],
  );
  lowerTeeth.visible = false;

  const tongue = addMesh(
    jawPivot,
    new THREE.SphereGeometry(0.03, 12, 10),
    tongueMat,
    'Tongue',
    [0, -0.018, 0.136],
    undefined,
    [1.05, 0.38, 1.1],
  );
  tongue.visible = false;

  // --- SEAMLESS EYES, SOLID CURVED EYELIDS, TAPERED LASHES, BROWS & CHEEKS ---
  const upperLidGeo = createSolidEyelidGeometry(EYE_RADIUS + 0.001, EYE_RADIUS + 0.0038, true);
  const lowerLidGeo = createSolidEyelidGeometry(EYE_RADIUS + 0.0008, EYE_RADIUS + 0.0031, false);
  const upperLashGeo = createTaperedLashArcGeometry(EYE_RADIUS + 0.0044);

  for (const side of [-1, 1] as const) {
    const label = side < 0 ? 'Left' : 'Right';
    const eyeCenter: [number, number, number] = [side * EYE_POS_X, EYE_POS_Y, EYE_POS_Z];

    const eyePivot = new THREE.Group();
    eyePivot.name = `${label} EyePivot`;
    eyePivot.position.set(eyeCenter[0], eyeCenter[1], eyeCenter[2]);
    head.add(eyePivot);

    // Spherical eyeball textured with crisp iris, pupil & catchlights (zero floating discs!)
    // Rotating -PI/2 around Y maps texture center (u=0.5, v=0.5) cleanly onto +Z.
    const eyeball = addMesh(
      eyePivot,
      new THREE.SphereGeometry(EYE_RADIUS, 32, 24),
      eyeMat,
      `${label} Eyeball`,
      [0, 0, 0],
      [0, -Math.PI / 2, 0],
    );
    eyeball.receiveShadow = false;

    // Upper eyelid solid spherical shell initialized to natural OPEN rest pose
    const upperLidPivot = new THREE.Group();
    upperLidPivot.name = `${label} UpperEyelid`;
    upperLidPivot.position.set(eyeCenter[0], eyeCenter[1], eyeCenter[2]);
    upperLidPivot.rotation.x = UPPER_LID_REST_ROT_X;
    head.add(upperLidPivot);

    addMesh(
      upperLidPivot,
      upperLidGeo,
      skinMat,
      `${label} UpperEyelidShell`,
      [0, 0, 0],
    );
    addMesh(
      upperLidPivot,
      upperLashGeo,
      lashMat,
      `${label} UpperLash`,
      [0, 0, 0],
    );

    // Lower eyelid solid spherical shell initialized to natural OPEN rest pose
    const lowerLidPivot = new THREE.Group();
    lowerLidPivot.name = `${label} LowerEyelid`;
    lowerLidPivot.position.set(eyeCenter[0], eyeCenter[1], eyeCenter[2]);
    lowerLidPivot.rotation.x = LOWER_LID_REST_ROT_X;
    head.add(lowerLidPivot);

    addMesh(
      lowerLidPivot,
      lowerLidGeo,
      skinMat,
      `${label} LowerEyelidShell`,
      [0, 0, 0],
    );

    // Sculpted arched eyebrow tucked cleanly above orbital brow ridge
    const browMesh = addMesh(
      head,
      createEyebrowGeometry(side),
      hairMat,
      `${label} Eyebrow`,
      [side * 0.086, 0.236, 0.194],
    );
    browMesh.rotation.order = 'ZYX';

    // Subtle opaque cheek cushion tucked flush with cheekbone contour (lifts gently on smile)
    const cheek = addMesh(
      head,
      new THREE.SphereGeometry(0.044, 14, 12),
      cheekMat,
      `${label} Cheek`,
      [side * 0.122, 0.105, 0.156],
      [0, side * 0.45, 0],
      [1.06, 0.72, 0.42],
    );
    cheek.castShadow = false;
  }

  // Dark mouth cavity (only visible when mouth or jaw opens)
  const cavity = addMesh(
    head,
    new THREE.SphereGeometry(0.048, 16, 12),
    mouthCavityMat,
    'Mouth Cavity',
    [0, 0.056, 0.172],
    undefined,
    [1.1, 0.08, 0.56],
  );
  cavity.visible = false;

  // Tapered morphable Upper Lip (Head) & Lower Lip (Jaw Pivot)
  const lipDict: Record<string, number> = {};
  LIP_MORPH_NAMES.forEach((n, idx) => {
    lipDict[n] = idx;
  });

  const upperLipMesh = addMesh(
    head,
    createMorphableLipGeometry(true),
    lipMat,
    'Upper Lip',
    [0, 0.059, 0.205],
  );
  upperLipMesh.morphTargetDictionary = { ...lipDict };
  upperLipMesh.morphTargetInfluences = new Array(LIP_MORPH_NAMES.length).fill(0);

  const lowerLipMesh = addMesh(
    jawPivot,
    createMorphableLipGeometry(false),
    lipMat,
    'Lower Lip',
    [0, -0.011, 0.184],
  );
  lowerLipMesh.morphTargetDictionary = { ...lipDict };
  lowerLipMesh.morphTargetInfluences = new Array(LIP_MORPH_NAMES.length).fill(0);

  // Subtle corner anchors join upper & lower lips seamlessly during smiles & smirks
  for (const side of [-1, 1] as const) {
    const label = side < 0 ? 'Left' : 'Right';
    addMesh(
      head,
      new THREE.SphereGeometry(0.0065, 10, 8),
      lipMat,
      `${label} MouthCorner`,
      [side * 0.056, 0.058, 0.19],
    );
  }

  // --- COHESIVE FITTED CARTOON HAIR (CAP + SWEPT BANGS + SIDEBURNS) ---
  addMesh(
    head,
    createFittedHairCapGeometry(),
    hairMat,
    'Hair Cap',
    [0, 0, 0],
  );

  const hairTuftGroup = new THREE.Group();
  hairTuftGroup.name = 'Hair Tuft';
  head.add(hairTuftGroup);

  // Three curved swept front bang locks framing the forehead naturally above brows
  addMesh(
    hairTuftGroup,
    createHairLockGeometry(
      [
        new THREE.Vector3(-0.075, 0.34, 0.135),
        new THREE.Vector3(-0.015, 0.345, 0.195),
        new THREE.Vector3(0.058, 0.308, 0.214),
        new THREE.Vector3(0.095, 0.278, 0.205),
      ],
      0.042,
      0.012,
    ),
    hairMat,
    'Hair Bang Center',
    [0, 0, 0],
  );
  addMesh(
    hairTuftGroup,
    createHairLockGeometry(
      [
        new THREE.Vector3(-0.095, 0.33, 0.115),
        new THREE.Vector3(-0.125, 0.308, 0.175),
        new THREE.Vector3(-0.115, 0.27, 0.196),
      ],
      0.036,
      0.012,
    ),
    hairMat,
    'Hair Bang Left',
    [0, 0, 0],
  );
  addMesh(
    hairTuftGroup,
    createHairLockGeometry(
      [
        new THREE.Vector3(0.045, 0.355, 0.12),
        new THREE.Vector3(0.115, 0.325, 0.175),
        new THREE.Vector3(0.138, 0.276, 0.184),
      ],
      0.034,
      0.012,
    ),
    hairMat,
    'Hair Bang Right',
    [0, 0, 0],
  );
  // Subtle top cowlick crown wave (replaces primitive cone spike!)
  addMesh(
    hairTuftGroup,
    createHairLockGeometry(
      [
        new THREE.Vector3(-0.015, 0.395, 0.04),
        new THREE.Vector3(0.02, 0.432, 0.085),
        new THREE.Vector3(0.068, 0.405, 0.125),
      ],
      0.034,
      0.008,
    ),
    hairMat,
    'Hair Crown Wave',
    [0, 0, 0],
  );

  // Tapered sideburns tucking smoothly right in front of each ear
  for (const side of [-1, 1] as const) {
    const label = side < 0 ? 'Left' : 'Right';
    addMesh(
      hairTuftGroup,
      createHairLockGeometry(
        [
          new THREE.Vector3(side * 0.205, 0.215, 0.058),
          new THREE.Vector3(side * 0.216, 0.165, 0.044),
          new THREE.Vector3(side * 0.21, 0.115, 0.036),
        ],
        0.022,
        0.008,
      ),
      hairMat,
      `${label} Sideburn`,
      [0, 0, 0],
    );
  }

  // --- BUILD ARMS + ARTICULATED HANDS & FINGER BONES (20 finger bones) ---
  const buildFinger = (
    handBone: THREE.Bone,
    label: 'Left' | 'Right',
    side: -1 | 1,
    finger: 'Thumb' | 'Index' | 'Middle' | 'Ring' | 'Pinky',
    basePos: [number, number, number],
    dirRotZ: number,
    len1: number,
    len2: number,
    radius: number,
  ) => {
    const b1 = registerBone(makeBone(`${label}${finger}1`, basePos[0], basePos[1], basePos[2]));
    b1.rotation.z = dirRotZ;
    if (finger === 'Thumb') {
      b1.rotation.y = side * -0.4;
      b1.rotation.x = 0.25;
    }
    handBone.add(b1);

    addMesh(
      b1,
      new THREE.CapsuleGeometry(radius, Math.max(0.008, len1 - radius * 1.4), 4, 8),
      skinMat,
      `${label}${finger}1 Mesh`,
      [0, -len1 * 0.5, 0],
    );

    const b2 = registerBone(makeBone(`${label}${finger}2`, 0, -len1, 0));
    b1.add(b2);

    addMesh(
      b2,
      new THREE.CapsuleGeometry(radius * 0.88, Math.max(0.006, len2 - radius * 1.2), 4, 8),
      skinMat,
      `${label}${finger}2 Mesh`,
      [0, -len2 * 0.48, 0],
    );
  };

  const armBoneData: Array<{
    side: -1 | 1;
    label: 'Left' | 'Right';
    shoulder: THREE.Bone;
    upperArm: THREE.Bone;
    forearm: THREE.Bone;
    hand: THREE.Bone;
  }> = [];

  for (const side of [-1, 1] as const) {
    const label = side < 0 ? 'Left' : 'Right';
    const shoulder = registerBone(makeBone(`${label}Shoulder`, side * 0.2, 0.18, 0));
    chest.add(shoulder);

    const upperArm = registerBone(makeBone(`${label}UpperArm`, side * 0.18, -0.01, 0));
    upperArm.rotation.z = side * 0.14; // Relaxed A-pose
    shoulder.add(upperArm);

    const forearm = registerBone(makeBone(`${label}Forearm`, 0, -0.34, 0));
    upperArm.add(forearm);

    // Wrist cuff ring
    addMesh(
      forearm,
      new THREE.CylinderGeometry(0.068, 0.062, 0.048, 16),
      shoeUpperMat,
      `${label} Cuff`,
      [0, -0.295, 0],
    );

    const hand = registerBone(makeBone(`${label}Hand`, 0, -0.36, 0));
    forearm.add(hand);

    // Palm geometry slightly flattened so palm direction reads clearly
    addMesh(
      hand,
      new THREE.BoxGeometry(0.056, 0.095, 0.094),
      skinMat,
      `${label} Palm`,
      [side * -0.004, -0.048, 0.004],
    );
    addMesh(
      hand,
      new THREE.SphereGeometry(0.046, 12, 10),
      skinMat,
      `${label} Wrist`,
      [0, -0.01, 0],
      undefined,
      [0.72, 0.9, 0.95],
    );

    // 5 fingers × 2 phalanx bones per hand
    buildFinger(hand, label, side, 'Thumb', [side * -0.008, -0.036, 0.052], side * 0.28, 0.036, 0.03, 0.014);
    buildFinger(hand, label, side, 'Index', [side * -0.004, -0.095, 0.034], side * 0.05, 0.042, 0.032, 0.012);
    buildFinger(hand, label, side, 'Middle', [side * -0.004, -0.098, 0.011], 0, 0.046, 0.034, 0.012);
    buildFinger(hand, label, side, 'Ring', [side * -0.004, -0.095, -0.012], side * -0.04, 0.042, 0.032, 0.0115);
    buildFinger(hand, label, side, 'Pinky', [side * -0.004, -0.088, -0.034], side * -0.09, 0.034, 0.026, 0.0105);

    armBoneData.push({ side, label, shoulder, upperArm, forearm, hand });
  }

  // --- BUILD LEGS ---
  const legBoneData: Array<{
    side: -1 | 1;
    label: 'Left' | 'Right';
    upperLeg: THREE.Bone;
    lowerLeg: THREE.Bone;
    foot: THREE.Bone;
  }> = [];

  for (const side of [-1, 1] as const) {
    const label = side < 0 ? 'Left' : 'Right';
    const upperLeg = registerBone(makeBone(`${label}UpperLeg`, side * 0.17, -0.04, 0));
    hips.add(upperLeg);

    const lowerLeg = registerBone(makeBone(`${label}LowerLeg`, 0, -0.41, 0));
    upperLeg.add(lowerLeg);

    const foot = registerBone(makeBone(`${label}Foot`, 0, -0.33, 0));
    lowerLeg.add(foot);

    // Sneaker sole sits flush at world y = 0 (0.86 - 0.04 - 0.41 - 0.33 - 0.05 - 0.03 = 0.00)
    addMesh(
      foot,
      new THREE.BoxGeometry(0.19, 0.06, 0.34),
      shoeSoleMat,
      `${label} Sole`,
      [0, -0.05, 0.055],
    );
    addMesh(
      foot,
      new THREE.CapsuleGeometry(0.092, 0.14, 8, 16),
      shoeUpperMat,
      `${label} Shoe`,
      [0, 0.025, 0.045],
      [Math.PI / 2, 0, 0],
      [1, 1, 0.72],
    );

    legBoneData.push({ side, label, upperLeg, lowerLeg, foot });
  }

  // Seat character precisely at y = 0 before binding SkinnedMeshes
  root.updateMatrixWorld(true);
  const preBindBox = new THREE.Box3().setFromObject(root);
  if (!preBindBox.isEmpty() && Math.abs(preBindBox.min.y) > 0.0005) {
    hips.position.y -= preBindBox.min.y;
    root.updateMatrixWorld(true);
  }

  // Helper to get a bone's rest position in root-local coordinates
  const getBonePos = (bone: THREE.Bone): THREE.Vector3 => {
    const p = new THREE.Vector3();
    bone.getWorldPosition(p);
    return p;
  };

  const skeleton = new THREE.Skeleton(allBones);

  const hipsP = getBonePos(hips);
  const spineP = getBonePos(spine);
  const chestP = getBonePos(chest);
  const neckP = getBonePos(neck);

  const iHips = boneIndex.get('Hips')!;
  const iSpine = boneIndex.get('Spine')!;
  const iChest = boneIndex.get('Chest')!;
  const iNeck = boneIndex.get('Neck')!;

  // 1) SKINNED TORSO / JACKET (smooth weights Hips -> Spine -> Chest -> Neck)
  const torsoSlices: Array<{ y: number; rx: number; rz: number }> = [
    { y: hipsP.y - 0.08, rx: 0.23, rz: 0.165 },
    { y: hipsP.y + 0.0, rx: 0.262, rz: 0.184 },
    { y: hipsP.y + 0.08, rx: 0.256, rz: 0.18 },
    { y: spineP.y - 0.02, rx: 0.244, rz: 0.175 },
    { y: spineP.y + 0.06, rx: 0.252, rz: 0.18 },
    { y: spineP.y + 0.15, rx: 0.268, rz: 0.188 },
    { y: chestP.y + 0.0, rx: 0.292, rz: 0.198 },
    { y: chestP.y + 0.11, rx: 0.308, rz: 0.2 },
    { y: chestP.y + 0.2, rx: 0.278, rz: 0.182 },
    { y: chestP.y + 0.255, rx: 0.2, rz: 0.145 },
    { y: neckP.y - 0.015, rx: 0.125, rz: 0.11 },
  ];

  const torsoRings: TubeRingSpec[] = torsoSlices.map((sl) => {
    const wSpineIn = smoothstep(hipsP.y - 0.02, spineP.y + 0.02, sl.y);
    const wChestIn = smoothstep(spineP.y + 0.04, chestP.y + 0.06, sl.y);
    const wNeckIn = smoothstep(chestP.y + 0.2, neckP.y, sl.y);

    const wHips = Math.max(0, 1 - wSpineIn);
    const wSpine = Math.max(0, wSpineIn * (1 - wChestIn));
    const wChest = Math.max(0, wChestIn * (1 - wNeckIn));
    const wNeck = Math.max(0, wNeckIn);

    return {
      center: new THREE.Vector3(0, sl.y, 0),
      radiusX: sl.rx,
      radiusZ: sl.rz,
      weights: [
        { index: iHips, weight: wHips },
        { index: iSpine, weight: wSpine },
        { index: iChest, weight: wChest },
        { index: iNeck, weight: wNeck },
      ],
    };
  });

  const torsoGeo = ensureOutwardWinding(buildSkinnedTubeGeometry(torsoRings, 22, true, true), torsoRings);
  const torsoSkinned = new THREE.SkinnedMesh(torsoGeo, jacketMat);
  torsoSkinned.name = 'Torso SkinnedMesh';
  torsoSkinned.castShadow = true;
  torsoSkinned.receiveShadow = true;
  torsoSkinned.frustumCulled = false;
  root.add(torsoSkinned);
  torsoSkinned.bind(skeleton);

  // 2) SKINNED ARMS (smooth shoulder + elbow bend weights)
  for (const arm of armBoneData) {
    const pShoulder = getBonePos(arm.shoulder);
    const pUpper = getBonePos(arm.upperArm);
    const pElbow = getBonePos(arm.forearm);
    const pHand = getBonePos(arm.hand);

    const iSh = boneIndex.get(arm.shoulder.name)!;
    const iUp = boneIndex.get(arm.upperArm.name)!;
    const iLo = boneIndex.get(arm.forearm.name)!;
    const iHa = boneIndex.get(arm.hand.name)!;

    // Frame perpendicular to the upper->lower arm vector in rest pose
    const armAxis = new THREE.Vector3().subVectors(pElbow, pUpper).normalize();
    const refZ = new THREE.Vector3(0, 0, 1);
    const armBasisX = new THREE.Vector3().crossVectors(refZ, armAxis).normalize();
    const armBasisZ = new THREE.Vector3().crossVectors(armAxis, armBasisX).normalize();

    const lerpPt = (a: THREE.Vector3, b: THREE.Vector3, t: number) =>
      new THREE.Vector3().lerpVectors(a, b, t);

    const armRings: TubeRingSpec[] = [
      // Smooth rounded shoulder bridge anchored partially to Chest/Shoulder
      {
        center: lerpPt(pShoulder, pUpper, 0.2),
        radiusX: 0.095,
        radiusZ: 0.095,
        basisX: armBasisX,
        basisZ: armBasisZ,
        weights: [
          { index: iChest, weight: 0.45 },
          { index: iSh, weight: 0.45 },
          { index: iUp, weight: 0.1 },
        ],
      },
      {
        center: lerpPt(pShoulder, pUpper, 0.72),
        radiusX: 0.105,
        radiusZ: 0.105,
        basisX: armBasisX,
        basisZ: armBasisZ,
        weights: [
          { index: iSh, weight: 0.5 },
          { index: iUp, weight: 0.5 },
        ],
      },
      {
        center: pUpper.clone(),
        radiusX: 0.098,
        radiusZ: 0.098,
        basisX: armBasisX,
        basisZ: armBasisZ,
        weights: [
          { index: iSh, weight: 0.2 },
          { index: iUp, weight: 0.8 },
        ],
      },
      {
        center: lerpPt(pUpper, pElbow, 0.35),
        radiusX: 0.085,
        radiusZ: 0.085,
        basisX: armBasisX,
        basisZ: armBasisZ,
        weights: [{ index: iUp, weight: 1 }],
      },
      {
        center: lerpPt(pUpper, pElbow, 0.72),
        radiusX: 0.079,
        radiusZ: 0.079,
        basisX: armBasisX,
        basisZ: armBasisZ,
        weights: [
          { index: iUp, weight: 0.82 },
          { index: iLo, weight: 0.18 },
        ],
      },
      // Dense rings around the elbow joint for organic bend deformation
      {
        center: lerpPt(pUpper, pElbow, 0.9),
        radiusX: 0.076,
        radiusZ: 0.076,
        basisX: armBasisX,
        basisZ: armBasisZ,
        weights: [
          { index: iUp, weight: 0.62 },
          { index: iLo, weight: 0.38 },
        ],
      },
      {
        center: pElbow.clone(),
        radiusX: 0.074,
        radiusZ: 0.074,
        basisX: armBasisX,
        basisZ: armBasisZ,
        weights: [
          { index: iUp, weight: 0.48 },
          { index: iLo, weight: 0.52 },
        ],
      },
      {
        center: lerpPt(pElbow, pHand, 0.14),
        radiusX: 0.074,
        radiusZ: 0.074,
        basisX: armBasisX,
        basisZ: armBasisZ,
        weights: [
          { index: iUp, weight: 0.24 },
          { index: iLo, weight: 0.76 },
        ],
      },
      {
        center: lerpPt(pElbow, pHand, 0.42),
        radiusX: 0.071,
        radiusZ: 0.071,
        basisX: armBasisX,
        basisZ: armBasisZ,
        weights: [{ index: iLo, weight: 1 }],
      },
      {
        center: lerpPt(pElbow, pHand, 0.8),
        radiusX: 0.064,
        radiusZ: 0.064,
        basisX: armBasisX,
        basisZ: armBasisZ,
        weights: [
          { index: iLo, weight: 0.88 },
          { index: iHa, weight: 0.12 },
        ],
      },
      {
        center: lerpPt(pElbow, pHand, 0.93),
        radiusX: 0.056,
        radiusZ: 0.056,
        basisX: armBasisX,
        basisZ: armBasisZ,
        weights: [
          { index: iLo, weight: 0.55 },
          { index: iHa, weight: 0.45 },
        ],
      },
    ];

    const armGeo = ensureOutwardWinding(buildSkinnedTubeGeometry(armRings, 16, true, true), armRings);
    const armSkinned = new THREE.SkinnedMesh(armGeo, jacketMat);
    armSkinned.name = `${arm.label} Arm SkinnedMesh`;
    armSkinned.castShadow = true;
    armSkinned.receiveShadow = true;
    armSkinned.frustumCulled = false;
    root.add(armSkinned);
    armSkinned.bind(skeleton);
  }

  // 3) SKINNED LEGS (smooth hip + knee bend weights)
  for (const leg of legBoneData) {
    const pHip = getBonePos(leg.upperLeg);
    const pKnee = getBonePos(leg.lowerLeg);
    const pFoot = getBonePos(leg.foot);

    const iUL = boneIndex.get(leg.upperLeg.name)!;
    const iLL = boneIndex.get(leg.lowerLeg.name)!;
    const iFt = boneIndex.get(leg.foot.name)!;

    const lerpPt = (a: THREE.Vector3, b: THREE.Vector3, t: number) =>
      new THREE.Vector3().lerpVectors(a, b, t);

    const legRings: TubeRingSpec[] = [
      {
        center: new THREE.Vector3(pHip.x, pHip.y + 0.06, pHip.z),
        radiusX: 0.122,
        radiusZ: 0.122,
        weights: [
          { index: iHips, weight: 0.6 },
          { index: iUL, weight: 0.4 },
        ],
      },
      {
        center: pHip.clone(),
        radiusX: 0.118,
        radiusZ: 0.118,
        weights: [
          { index: iHips, weight: 0.25 },
          { index: iUL, weight: 0.75 },
        ],
      },
      {
        center: lerpPt(pHip, pKnee, 0.35),
        radiusX: 0.109,
        radiusZ: 0.109,
        weights: [{ index: iUL, weight: 1 }],
      },
      {
        center: lerpPt(pHip, pKnee, 0.72),
        radiusX: 0.1,
        radiusZ: 0.1,
        weights: [
          { index: iUL, weight: 0.85 },
          { index: iLL, weight: 0.15 },
        ],
      },
      // Dense knee blend zone
      {
        center: lerpPt(pHip, pKnee, 0.9),
        radiusX: 0.098,
        radiusZ: 0.098,
        weights: [
          { index: iUL, weight: 0.65 },
          { index: iLL, weight: 0.35 },
        ],
      },
      {
        center: pKnee.clone(),
        radiusX: 0.097,
        radiusZ: 0.097,
        weights: [
          { index: iUL, weight: 0.48 },
          { index: iLL, weight: 0.52 },
        ],
      },
      {
        center: lerpPt(pKnee, pFoot, 0.15),
        radiusX: 0.094,
        radiusZ: 0.094,
        weights: [
          { index: iUL, weight: 0.24 },
          { index: iLL, weight: 0.76 },
        ],
      },
      {
        center: lerpPt(pKnee, pFoot, 0.5),
        radiusX: 0.088,
        radiusZ: 0.088,
        weights: [{ index: iLL, weight: 1 }],
      },
      {
        center: lerpPt(pKnee, pFoot, 0.84),
        radiusX: 0.079,
        radiusZ: 0.079,
        weights: [
          { index: iLL, weight: 0.82 },
          { index: iFt, weight: 0.18 },
        ],
      },
      {
        center: pFoot.clone(),
        radiusX: 0.074,
        radiusZ: 0.074,
        weights: [
          { index: iLL, weight: 0.42 },
          { index: iFt, weight: 0.58 },
        ],
      },
    ];

    const legGeo = ensureOutwardWinding(buildSkinnedTubeGeometry(legRings, 18, true, true), legRings);
    const legSkinned = new THREE.SkinnedMesh(legGeo, pantsMat);
    legSkinned.name = `${leg.label} Leg SkinnedMesh`;
    legSkinned.castShadow = true;
    legSkinned.receiveShadow = true;
    legSkinned.frustumCulled = false;
    root.add(legSkinned);
    legSkinned.bind(skeleton);
  }

  root.updateMatrixWorld(true);
  tagRecursive(root, objectId);
  return root;
}
