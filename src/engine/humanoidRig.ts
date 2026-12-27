import * as THREE from 'three';
import { CharacterAppearance, CharacterProportions, IKChainId, Vec3 } from '../types/studio';
import { cloneCharacterProportions } from './characterProportions';
import {
  DEFAULT_CHARACTER_APPEARANCE,
  hexToRgbBytes,
  resolveCharacterAppearance,
  sanitizeHexColor,
} from './characterAppearance';
import {
  CharacterFace,
  DEFAULT_FACE_CONSTANTS,
  ResolvedFaceLayout,
  resolveFaceLayout,
  sanitizeCharacterFace,
} from './characterFace';
import {
  createOrganicSculptedHeadGeometry,
  createUnifiedBodyOrganicMesh,
  createUnifiedFootOrganicMesh,
  createUnifiedHandOrganicMesh,
  FingerChainDef,
} from './organicHumanoidBuilder';
import {
  DEFAULT_HYBRID_DQS_BLEND,
  applyHybridDqsToMaterial,
  createHybridDqsDepthMaterial,
} from './dqsSkinning';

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
  /** Side sign for anatomical side (+1 left at +X, -1 right at -X) */
  side: -1 | 1;
}

export const HUMANOID_IK_CHAINS: Record<IKChainId, IKChainDefinition> = {
  leftArm: {
    id: 'leftArm',
    label: 'Left Arm',
    upperBone: 'LeftUpperArm',
    lowerBone: 'LeftForearm',
    endBone: 'LeftHand',
    defaultPole: { x: 0.75, y: 1.1, z: -0.45 },
    defaultTarget: { x: 0.52, y: 0.78, z: 0.12 },
    side: 1,
  },
  rightArm: {
    id: 'rightArm',
    label: 'Right Arm',
    upperBone: 'RightUpperArm',
    lowerBone: 'RightForearm',
    endBone: 'RightHand',
    defaultPole: { x: -0.75, y: 1.1, z: -0.45 },
    defaultTarget: { x: -0.52, y: 0.78, z: 0.12 },
    side: -1,
  },
  leftLeg: {
    id: 'leftLeg',
    label: 'Left Leg',
    upperBone: 'LeftUpperLeg',
    lowerBone: 'LeftLowerLeg',
    endBone: 'LeftFoot',
    defaultPole: { x: 0.17, y: 0.45, z: 0.9 },
    defaultTarget: { x: 0.17, y: 0.08, z: 0.0 },
    side: 1,
  },
  rightLeg: {
    id: 'rightLeg',
    label: 'Right Leg',
    upperBone: 'RightUpperLeg',
    lowerBone: 'RightLowerLeg',
    endBone: 'RightFoot',
    defaultPole: { x: -0.17, y: 0.45, z: 0.9 },
    defaultTarget: { x: -0.17, y: 0.08, z: 0.0 },
    side: -1,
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
  const span = edge1 - edge0;
  if (Math.abs(span) < 1e-6) return x >= edge0 ? 1 : 0;
  const t = Math.max(0, Math.min(1, (x - edge0) / span));
  return t * t * (3 - 2 * t);
}


/**
 * Shared analytical sculpted cartoon head surface in `Head` local coordinates.
 * Guarantees ears, eyes, eyelids, brows, nose, lips, cheeks, hair cap, and jaw
 * all seat onto the exact same continuous surface with zero gaps or overhangs.
 */
function evalHeadPoint(
  nx: number,
  ny: number,
  nz: number,
  headRoundness = 1.0,
): [number, number, number] {
  // Subtle silhouette shaping around cheek/temple/cranium while keeping orbital zone stable
  const roundFactor = 0.88 + 0.12 * headRoundness;
  const rx = 0.228 * roundFactor;
  const ry = 0.242 * (1 / Math.sqrt(0.92 + 0.08 * headRoundness));
  const rz = 0.226;

  // Soft youthful taper toward chin & temples with fuller sculpted cheekbones
  const jawTaper = ny < 0 ? 1 - 0.27 * Math.pow(-ny, 1.5) : 1 - 0.03 * Math.pow(ny, 1.8);
  const cheekFull =
    Math.exp(-Math.pow((ny + 0.14) / 0.32, 2)) * (0.018 * Math.max(0, nz + 0.25));
  const x = nx * (rx * jawTaper + cheekFull * 0.7);

  let y = 0.155 + ny * ry;
  if (ny < -0.5) {
    y += 0.012 * Math.pow((-ny - 0.5) / 0.5, 2);
  }

  let z = -0.008 + nz * rz;
  const frontMask = smoothstep(0.05, 0.75, nz);
  // Subtle rounded forehead & brow ridge balance
  z += frontMask * Math.exp(-Math.pow((ny - 0.42) / 0.32, 2)) * 0.01;
  z += frontMask * Math.exp(-Math.pow((ny - 0.29) / 0.11, 2)) * 0.005 * (1 - Math.min(1, Math.abs(nx) * 1.4));
  // Soft rounded chin & gentle muzzle plane for seamless lips
  z += frontMask * Math.exp(-Math.pow((ny + 0.72) / 0.24, 2)) * 0.016 * (1 - Math.min(1, Math.abs(nx) * 1.6));
  z += frontMask * Math.exp(-Math.pow((ny + 0.40) / 0.16, 2)) * 0.004 * (1 - Math.min(1, Math.abs(nx) * 2.2));
  // Softly tucked nape transitioning into neck
  if (nz < 0 && ny < -0.25) {
    z += Math.min(1, (-ny - 0.25) / 0.75) * (-nz) * 0.04;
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

const EYEBALL_TEX_WIDTH = 512;
const EYEBALL_TEX_HEIGHT = 256;

export interface EyeballIrisParams {
  irisRadius: number;
  limbalInnerRadius: number;
  pupilRadius: number;
}

const DEFAULT_IRIS_PARAMS: EyeballIrisParams = {
  irisRadius: DEFAULT_FACE_CONSTANTS.irisRadius,
  limbalInnerRadius: DEFAULT_FACE_CONSTANTS.limbalInnerRadius,
  pupilRadius: DEFAULT_FACE_CONSTANTS.pupilRadius,
};

function irisParamsEqual(a?: EyeballIrisParams | null, b?: EyeballIrisParams | null): boolean {
  if (!a || !b) return false;
  return (
    Math.abs(a.irisRadius - b.irisRadius) < 1e-6 &&
    Math.abs(a.limbalInnerRadius - b.limbalInnerRadius) < 1e-6 &&
    Math.abs(a.pupilRadius - b.pupilRadius) < 1e-6
  );
}

export interface HumanoidHeadLocalMaterials {
  headSkinMat: THREE.MeshStandardMaterial;
  skinMat: THREE.MeshStandardMaterial;
  hairMat: THREE.MeshStandardMaterial;
  eyebrowMat: THREE.MeshStandardMaterial;
  eyeMat: THREE.MeshPhysicalMaterial;
  eyeballTexture: THREE.DataTexture;
  lipMat: THREE.MeshStandardMaterial;
  mouthCavityMat: THREE.MeshStandardMaterial;
  teethMat: THREE.MeshStandardMaterial;
  tongueMat: THREE.MeshStandardMaterial;
  cheekMat: THREE.MeshStandardMaterial;
  lashMat: THREE.MeshStandardMaterial;
}

export interface HumanoidMaterialRefs {
  skinMat: THREE.MeshStandardMaterial;
  headSkinMat: THREE.MeshStandardMaterial;
  hairMat: THREE.MeshStandardMaterial;
  eyebrowMat: THREE.MeshStandardMaterial;
  eyeMat: THREE.MeshPhysicalMaterial;
  eyeballTexture: THREE.DataTexture;
  lipMat: THREE.MeshStandardMaterial;
  jacketMat: THREE.MeshStandardMaterial;
  pantsMat: THREE.MeshStandardMaterial;
  beltMat: THREE.MeshStandardMaterial;
  shoeUpperMat: THREE.MeshStandardMaterial;
  shoeSoleMat: THREE.MeshStandardMaterial;
}

/**
 * Paints the 512×256 spherical cartoon eyeball RGBA buffer for the given iris hex colour.
 * Preserves sclera, limbal ring, radial iris fibers, lower bounce glow, upper shadow,
 * pupil halo, crisp dark pupil, and dual white specular catchlights.
 * When `irisHex` matches the default `#2284ba`, outputs the exact pre-V1.2 RGB pixels.
 */
export function paintEyeballTextureData(
  data: Uint8Array,
  w: number,
  h: number,
  irisHex: string = DEFAULT_CHARACTER_APPEARANCE.irisColor,
  irisParams?: Partial<EyeballIrisParams>,
): void {
  const normalizedIris = sanitizeHexColor(irisHex, DEFAULT_CHARACTER_APPEARANCE.irisColor);
  const isDefaultIris = normalizedIris === DEFAULT_CHARACTER_APPEARANCE.irisColor;
  const base = hexToRgbBytes(normalizedIris);

  const fiberR = isDefaultIris ? 8 : Math.max(6, Math.round(6 + base.r * 0.08));
  const fiberG = isDefaultIris ? 16 : Math.max(6, Math.round(6 + base.g * 0.08));
  const fiberB = isDefaultIris ? 18 : Math.max(6, Math.round(6 + base.b * 0.08));

  const glowR = isDefaultIris ? 72 : Math.round(52 + (255 - base.r) * 0.24);
  const glowG = isDefaultIris ? 82 : Math.round(52 + (255 - base.g) * 0.24);
  const glowB = isDefaultIris ? 54 : Math.round(44 + (255 - base.b) * 0.2);

  const shadeR = isDefaultIris ? 24 : Math.round(base.r * 0.28 + 10);
  const shadeG = isDefaultIris ? 44 : Math.round(base.g * 0.28 + 10);
  const shadeB = isDefaultIris ? 38 : Math.round(base.b * 0.28 + 10);

  const limbR = isDefaultIris ? 14 : Math.round(base.r * 0.32 + 4);
  const limbG = isDefaultIris ? 38 : Math.round(base.g * 0.30 + 6);
  const limbB = isDefaultIris ? 64 : Math.round(base.b * 0.34 + 10);

  // Angular radii (radians from front gaze axis)
  const irisR = irisParams?.irisRadius ?? DEFAULT_IRIS_PARAMS.irisRadius;
  const limbalInner = irisParams?.limbalInnerRadius ?? DEFAULT_IRIS_PARAMS.limbalInnerRadius;
  const pupilR = irisParams?.pupilRadius ?? DEFAULT_IRIS_PARAMS.pupilRadius;

  // Catchlight centers in local eye-tangent plane (upper-left & subtle lower-right)
  const c1x = 0.14;
  const c1y = 0.15;
  const c1r = 0.082;
  const c2x = -0.11;
  const c2y = -0.14;
  const c2r = 0.038;

  for (let py = 0; py < h; py++) {
    // DataTexture row 0 corresponds to UV v=0 (bottom pole, dirY=-1); row h-1 is v=1 (top pole, dirY=+1)
    const v = (py + 0.5) / h;
    const theta = (1 - v) * Math.PI;
    const sinT = Math.sin(theta);
    const dirY = Math.cos(theta);

    for (let px = 0; px < w; px++) {
      const u = (px + 0.5) / w;
      const phi = (u - 0.5) * Math.PI * 2; // 0 at u=0.5 -> +X in SphereGeometry -> +Z after rotY(-π/2)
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

      // Rich cartoon iris gradient with brighter lower arc and soft upper lid shade
      const lowerGlow = smoothstep(0.05, -0.35, dirY) * smoothstep(0.35, 0.85, normR) * 0.48;
      const upperShade = smoothstep(0.0, 0.45, dirY) * 0.26;

      let rr = base.r + fiber * fiberR + lowerGlow * glowR - upperShade * shadeR;
      let gg = base.g + fiber * fiberG + lowerGlow * glowG - upperShade * shadeG;
      let bb = base.b + fiber * fiberB + lowerGlow * glowB - upperShade * shadeB;

      // Dark limbal border framing the iris naturally
      if (normR > limbalInner / irisR) {
        const lt = smoothstep(limbalInner / irisR, 0.96, normR);
        rr = rr * (1 - lt) + limbR * lt;
        gg = gg * (1 - lt) + limbG * lt;
        bb = bb * (1 - lt) + limbB * lt;
      }

      // Soft inner shadow around pupil
      const pupilHalo = smoothstep(pupilR + 0.08, pupilR, ang);
      rr *= 1 - pupilHalo * 0.5;
      gg *= 1 - pupilHalo * 0.4;
      bb *= 1 - pupilHalo * 0.3;

      // Crisp dark pupil
      const pBlend = smoothstep(pupilR + 0.014, pupilR - 0.012, ang);
      rr = rr * (1 - pBlend) + 10 * pBlend;
      gg = gg * (1 - pBlend) + 14 * pBlend;
      bb = bb * (1 - pBlend) + 22 * pBlend;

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
}

/**
 * Generates a high-resolution spherical cartoon eyeball texture (512×256) with
 * exact angular-distance drawing centered at (u=0.5, v=0.5) so iris, limbal ring,
 * pupil, and dual catchlights stay crisp & perfectly circular with zero z-fighting.
 * Mount on a SphereGeometry rotated `rotation.y = -Math.PI / 2` so +X faces +Z.
 */
export function createEyeballTexture(
  irisHex: string = DEFAULT_CHARACTER_APPEARANCE.irisColor,
  irisParams?: Partial<EyeballIrisParams>,
): THREE.DataTexture {
  const data = new Uint8Array(EYEBALL_TEX_WIDTH * EYEBALL_TEX_HEIGHT * 4);
  paintEyeballTextureData(data, EYEBALL_TEX_WIDTH, EYEBALL_TEX_HEIGHT, irisHex, irisParams);

  const tex = new THREE.DataTexture(data, EYEBALL_TEX_WIDTH, EYEBALL_TEX_HEIGHT, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.flipY = false;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Updates an existing eyeball `DataTexture` in-place with a new iris colour and/or radii.
 * Zero texture reallocation or GPU churn during live colour-picker drags or head rebuilds.
 */
export function updateEyeballTexture(
  tex: THREE.DataTexture,
  irisHex: string,
  irisParams?: Partial<EyeballIrisParams>,
): void {
  const img = tex.image as { data?: Uint8Array; width?: number; height?: number };
  if (!(img?.data instanceof Uint8Array) || !img.width || !img.height) {
    return;
  }
  paintEyeballTextureData(img.data, img.width, img.height, irisHex, irisParams);
  tex.needsUpdate = true;
}

/**
 * Applies a `CharacterAppearance` to an already-built procedural humanoid rig
 * strictly via material colour & in-place iris texture updates.
 * Never rebuilds geometry, skeleton, skin weights, DQS shader patches, or shadow materials.
 * Returns `true` if at least one material or texture was changed.
 */
export function applyHumanoidAppearance(
  root: THREE.Object3D,
  appearance?: CharacterAppearance | null,
  fallbackJacketColor?: string,
): boolean {
  const refs = root.userData.appearanceMaterials as HumanoidMaterialRefs | undefined;
  if (!refs) return false;

  const safe = resolveCharacterAppearance(appearance, fallbackJacketColor);
  const prev = root.userData.appliedAppearance as CharacterAppearance | undefined;
  const activeIrisParams = root.userData.appliedIrisParams as EyeballIrisParams | undefined;
  let changed = false;

  if (!prev || prev.skinColor !== safe.skinColor) {
    refs.skinMat.color.set(safe.skinColor);
    refs.headSkinMat.color.set(safe.skinColor);
    changed = true;
  }
  if (!prev || prev.hairColor !== safe.hairColor) {
    refs.hairMat.color.set(safe.hairColor);
    changed = true;
  }
  if (!prev || prev.eyebrowColor !== safe.eyebrowColor) {
    refs.eyebrowMat.color.set(safe.eyebrowColor);
    changed = true;
  }
  if (!prev || prev.irisColor !== safe.irisColor) {
    updateEyeballTexture(refs.eyeballTexture, safe.irisColor, activeIrisParams);
    changed = true;
  }
  if (!prev || prev.lipColor !== safe.lipColor) {
    refs.lipMat.color.set(safe.lipColor);
    changed = true;
  }
  if (!prev || prev.jacketColor !== safe.jacketColor) {
    refs.jacketMat.color.set(safe.jacketColor);
    changed = true;
  }
  if (!prev || prev.pantsColor !== safe.pantsColor) {
    refs.pantsMat.color.set(safe.pantsColor);
    changed = true;
  }
  if (!prev || prev.beltColor !== safe.beltColor) {
    refs.beltMat.color.set(safe.beltColor);
    changed = true;
  }
  if (!prev || prev.shoeUpperColor !== safe.shoeUpperColor) {
    refs.shoeUpperMat.color.set(safe.shoeUpperColor);
    changed = true;
  }
  if (!prev || prev.shoeSoleColor !== safe.shoeSoleColor) {
    refs.shoeSoleMat.color.set(safe.shoeSoleColor);
    changed = true;
  }

  root.userData.appliedAppearance = { ...safe };
  return changed;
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
function createFittedHairCapGeometry(headRoundness = 1.0): THREE.BufferGeometry {
  const phiSegs = 36;
  const thetaSegs = 22;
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
    const [hx, hy, hz] = evalHeadPoint(sx, sy, sz, headRoundness);
    const len = Math.hypot(sx, sy, sz) || 1;
    // Slight crown & rear occipital volume so the sculpted skull is 100% covered with zero bald spots
    const rimTaper = Math.min(1, (1 - thetaFrac) * 4.5);
    const backClearance = smoothstep(0.0, -0.65, nz) * 0.024 * (0.4 + 0.6 * rimTaper);
    const thick = offset * (0.35 + 0.65 * rimTaper) + backClearance;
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

// --- V0.5 SCULPTED PROCEDURAL BODY, HAND, FOOT & FACE GEOMETRY BUILDERS ---

/**
 * Helper to create a smooth closed lofted non-skinned BufferGeometry from profile rings.
 * Keeps triangle counts lean for Android while producing organic connected silhouettes.
 */
function buildStaticLoftGeometry(
  rings: Array<{
    cx: number;
    cy: number;
    cz: number;
    rx: number;
    ry?: number;
    rz: number;
    squircle?: number;
    frontBias?: number;
    backBias?: number;
    rotX?: number;
  }>,
  radialSegments: number,
  capBottom = true,
  capTop = true,
  domeFactor = 0.2,
  colorsFn?: (x: number, y: number, z: number, v: number) => [number, number, number],
): THREE.BufferGeometry {
  const positions: number[] = [];
  const colors: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const stride = radialSegments + 1;

  for (let r = 0; r < rings.length; r++) {
    const spec = rings[r];
    const v = r / Math.max(1, rings.length - 1);
    const sq = spec.squircle ?? 0;
    const fB = spec.frontBias ?? 0;
    const bB = spec.backBias ?? 0;
    const cosR = Math.cos(spec.rotX ?? 0);
    const sinR = Math.sin(spec.rotX ?? 0);

    for (let s = 0; s <= radialSegments; s++) {
      const u = s / radialSegments;
      const a = u * Math.PI * 2;
      let ca = Math.cos(a);
      let sa = Math.sin(a);
      if (sq > 0) {
        const exp = Math.max(0.55, 1 - sq * 0.6);
        ca = Math.sign(ca) * Math.pow(Math.abs(ca), exp);
        sa = Math.sign(sa) * Math.pow(Math.abs(sa), exp);
      }
      let rzS = 1;
      if (fB !== 0 && sa > 0) rzS += fB * sa;
      if (bB !== 0 && sa < 0) rzS += bB * (-sa);

      const lx = ca * spec.rx;
      const lz = sa * spec.rz * rzS;
      const py = spec.cy - lz * sinR;
      const pz = spec.cz + lz * cosR;
      const px = spec.cx + lx;
      positions.push(px, py, pz);
      uvs.push(u, v);
      if (colorsFn) {
        const [cr, cg, cb] = colorsFn(px, py, pz, v);
        colors.push(cr, cg, cb);
      }
    }
  }

  for (let r = 0; r < rings.length - 1; r++) {
    for (let s = 0; s < radialSegments; s++) {
      const a = r * stride + s;
      const b = a + 1;
      const c = (r + 1) * stride + s;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  if (capBottom && rings.length > 0) {
    const sp = rings[0];
    const ci = positions.length / 3;
    const py = sp.cy - Math.min(sp.rx, sp.rz) * domeFactor;
    positions.push(sp.cx, py, sp.cz);
    uvs.push(0.5, 0);
    if (colorsFn) {
      const [cr, cg, cb] = colorsFn(sp.cx, py, sp.cz, 0);
      colors.push(cr, cg, cb);
    }
    for (let s = 0; s < radialSegments; s++) indices.push(ci, s, s + 1);
  }
  if (capTop && rings.length > 0) {
    const sp = rings[rings.length - 1];
    const ci = positions.length / 3;
    const start = (rings.length - 1) * stride;
    const py = sp.cy + Math.min(sp.rx, sp.rz) * domeFactor;
    positions.push(sp.cx, py, sp.cz);
    uvs.push(0.5, 1);
    if (colorsFn) {
      const [cr, cg, cb] = colorsFn(sp.cx, py, sp.cz, 1);
      colors.push(cr, cg, cb);
    }
    for (let s = 0; s < radialSegments; s++) indices.push(ci, start + s + 1, start + s);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  if (colorsFn) {
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  }
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}


/**
 * Contoured lower jaw + chin mesh seated cleanly inside `Jaw Pivot` with zero step seam.
 */
function createSculptedJawGeometry(): THREE.BufferGeometry {
  const rings = [
    { cx: 0, cy: -0.084, cz: 0.088, rx: 0.044, rz: 0.036, frontBias: 0.14 },
    { cx: 0, cy: -0.068, cz: 0.08, rx: 0.082, rz: 0.064, squircle: 0.15, frontBias: 0.12 },
    { cx: 0, cy: -0.044, cz: 0.064, rx: 0.118, rz: 0.088, squircle: 0.2, frontBias: 0.06 },
    { cx: 0, cy: -0.018, cz: 0.046, rx: 0.132, rz: 0.095, squircle: 0.2 },
    { cx: 0, cy: 0.006, cz: 0.034, rx: 0.122, rz: 0.088 },
  ];
  return buildStaticLoftGeometry(rings, 18, true, true, 0.18);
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
    const leftMask = x > 0 ? Math.min(1, (x / 0.056) * 1.15) : 0;
    const rightMask = x < 0 ? Math.min(1, (-x / 0.056) * 1.15) : 0;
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

    cornerLeftArr[i * 3] = x + leftMask * 0.006;
    cornerLeftArr[i * 3 + 1] = y + leftMask * leftMask * 0.024;
    cornerLeftArr[i * 3 + 2] = z - leftMask * 0.005;

    cornerRightArr[i * 3] = x - rightMask * 0.006;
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
 * - True V0.6 **Unified Organic SDF `SkinnedMesh` + `THREE.Skeleton`** built with
 *   analytical Signed Distance Fields, polynomial smooth-min blending, Surface Nets,
 *   Taubin smoothing, and Newton zero-isosurface projection (zero overlapping body tubes!)
 * - Unified organic sculpted head integrating cranium, cheeks, brow, jawline, nose, ears,
 *   and carved orbital eye sockets + preserved V0.4.1 facial animation rig
 * - Articulated organic hands with 5 distinct separated fingers × 2 phalanx bones per hand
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
/**
 * Populates a `Head Visual Root` group solely from the resolved facial layout and
 * existing shared character materials (zero material or texture allocation).
 */
export function populateHeadVisual(
  headVisual: THREE.Group,
  layout: ResolvedFaceLayout,
  mats: HumanoidHeadLocalMaterials,
  objectId: string,
): void {
  const hdR = layout.headRoundness;

  // --- UNIFIED V0.6 SDF ORGANIC SCULPTED HEAD (Integrated Cranium, Cheekbones, Nose, Ears & Eye Sockets) ---
  addMesh(
    headVisual,
    createOrganicSculptedHeadGeometry(hdR, layout),
    mats.headSkinMat,
    'Cranium',
    [0, 0, 0],
  );

  // Articulated sculpted Jaw & Chin Pivot — nested cleanly inside jawline at rest (zero seam!)
  const jawPivot = new THREE.Group();
  jawPivot.name = 'Jaw Pivot';
  jawPivot.position.set(layout.jaw.pivot.x, layout.jaw.pivot.y, layout.jaw.pivot.z);
  headVisual.add(jawPivot);

  addMesh(
    jawPivot,
    createSculptedJawGeometry(),
    mats.skinMat,
    'Lower Jaw',
    [0, 0, 0],
    undefined,
    [layout.jaw.widthScale, 1, 1],
  );
  // Subtle rounded chin tip anchor preserved under `Chin` node name
  addMesh(
    jawPivot,
    new THREE.SphereGeometry(0.056, 14, 10),
    mats.skinMat,
    'Chin',
    [layout.jaw.chinAnchor.x, layout.jaw.chinAnchor.y, layout.jaw.chinAnchor.z],
    undefined,
    [layout.jaw.chinScale.x, layout.jaw.chinScale.y, layout.jaw.chinScale.z],
  );

  // Teeth & Tongue tucked neatly behind lips (only revealed when mouth/jaw opens)
  const upperTeeth = addMesh(
    headVisual,
    new THREE.CylinderGeometry(0.046, 0.044, 0.016, 14, 1, false, -Math.PI * 0.4, Math.PI * 0.8),
    mats.teethMat,
    'Upper Teeth',
    [layout.mouth.upperTeethAnchor.x, layout.mouth.upperTeethAnchor.y, layout.mouth.upperTeethAnchor.z],
  );
  upperTeeth.visible = false;

  const lowerTeeth = addMesh(
    jawPivot,
    new THREE.CylinderGeometry(0.043, 0.041, 0.015, 14, 1, false, -Math.PI * 0.38, Math.PI * 0.76),
    mats.teethMat,
    'Lower Teeth',
    [layout.mouth.lowerTeethAnchor.x, layout.mouth.lowerTeethAnchor.y, layout.mouth.lowerTeethAnchor.z],
  );
  lowerTeeth.visible = false;

  const tongue = addMesh(
    jawPivot,
    new THREE.SphereGeometry(0.03, 12, 10),
    mats.tongueMat,
    'Tongue',
    [layout.mouth.tongueAnchor.x, layout.mouth.tongueAnchor.y, layout.mouth.tongueAnchor.z],
    undefined,
    [1.05, 0.38, 1.1],
  );
  tongue.visible = false;

  // --- SEAMLESS EYES, SOLID CURVED EYELIDS, TAPERED LASHES, BROWS & CHEEKS ---
  const upperLidGeo = createSolidEyelidGeometry(
    layout.eyes.upperLidInnerR,
    layout.eyes.upperLidOuterR,
    true,
  );
  const lowerLidGeo = createSolidEyelidGeometry(
    layout.eyes.lowerLidInnerR,
    layout.eyes.lowerLidOuterR,
    false,
  );
  const upperLashGeo = createTaperedLashArcGeometry(layout.eyes.upperLashR);

  for (const side of [-1, 1] as const) {
    const label = side > 0 ? 'Left' : 'Right';
    const eyeCenter = side > 0 ? layout.eyes.leftCenter : layout.eyes.rightCenter;
    const browAnchor = side > 0 ? layout.eyebrows.leftAnchor : layout.eyebrows.rightAnchor;
    const cheekAnchor = side > 0 ? layout.cheeks.leftAnchor : layout.cheeks.rightAnchor;

    const eyePivot = new THREE.Group();
    eyePivot.name = `${label} EyePivot`;
    eyePivot.position.set(eyeCenter.x, eyeCenter.y, eyeCenter.z);
    headVisual.add(eyePivot);

    // Spherical eyeball textured with crisp iris, pupil & catchlights (zero floating discs!)
    const eyeball = addMesh(
      eyePivot,
      new THREE.SphereGeometry(layout.eyes.radius, 30, 22),
      mats.eyeMat,
      `${label} Eyeball`,
      [0, 0, 0],
      [0, -Math.PI / 2, 0],
    );
    eyeball.receiveShadow = false;

    const upperLidPivot = new THREE.Group();
    upperLidPivot.name = `${label} UpperEyelid`;
    upperLidPivot.position.set(eyeCenter.x, eyeCenter.y, eyeCenter.z);
    upperLidPivot.rotation.x = layout.eyes.upperLidRestRotX;
    headVisual.add(upperLidPivot);

    addMesh(upperLidPivot, upperLidGeo, mats.skinMat, `${label} UpperEyelidShell`, [0, 0, 0]);
    addMesh(upperLidPivot, upperLashGeo, mats.lashMat, `${label} UpperLash`, [0, 0, 0]);

    const lowerLidPivot = new THREE.Group();
    lowerLidPivot.name = `${label} LowerEyelid`;
    lowerLidPivot.position.set(eyeCenter.x, eyeCenter.y, eyeCenter.z);
    lowerLidPivot.rotation.x = layout.eyes.lowerLidRestRotX;
    headVisual.add(lowerLidPivot);

    addMesh(lowerLidPivot, lowerLidGeo, mats.skinMat, `${label} LowerEyelidShell`, [0, 0, 0]);

    const browMesh = addMesh(
      headVisual,
      createEyebrowGeometry(side),
      mats.eyebrowMat,
      `${label} Eyebrow`,
      [browAnchor.x, browAnchor.y, browAnchor.z],
    );
    browMesh.rotation.order = 'ZYX';

    // Subtle opaque cheek cushion tucked flush inside cheekbone contour (lifts gently on smile)
    const cheek = addMesh(
      headVisual,
      new THREE.SphereGeometry(0.044, 14, 12),
      mats.cheekMat,
      `${label} Cheek`,
      [cheekAnchor.x, cheekAnchor.y, cheekAnchor.z],
      [0, side * layout.cheeks.rotY, 0],
      [layout.cheeks.baseScale.x, layout.cheeks.baseScale.y, layout.cheeks.baseScale.z],
    );
    cheek.castShadow = false;
  }

  // Dark mouth cavity (only visible when mouth or jaw opens)
  const cavity = addMesh(
    headVisual,
    new THREE.SphereGeometry(0.048, 14, 10),
    mats.mouthCavityMat,
    'Mouth Cavity',
    [layout.mouth.cavityAnchor.x, layout.mouth.cavityAnchor.y, layout.mouth.cavityAnchor.z],
    undefined,
    [layout.mouth.cavityRestScale.x, layout.mouth.cavityRestScale.y, layout.mouth.cavityRestScale.z],
  );
  cavity.visible = false;

  // Tapered morphable Upper Lip (Head Visual) & Lower Lip (Jaw Pivot)
  const lipDict: Record<string, number> = {};
  LIP_MORPH_NAMES.forEach((n, idx) => {
    lipDict[n] = idx;
  });

  const upperLipMesh = addMesh(
    headVisual,
    createMorphableLipGeometry(true),
    mats.lipMat,
    'Upper Lip',
    [layout.mouth.upperLipAnchor.x, layout.mouth.upperLipAnchor.y, layout.mouth.upperLipAnchor.z],
    undefined,
    [layout.mouth.widthScale, layout.mouth.upperLipThicknessScale, layout.mouth.upperLipThicknessScale],
  );
  upperLipMesh.morphTargetDictionary = { ...lipDict };
  upperLipMesh.morphTargetInfluences = new Array(LIP_MORPH_NAMES.length).fill(0);

  const lowerLipMesh = addMesh(
    jawPivot,
    createMorphableLipGeometry(false),
    mats.lipMat,
    'Lower Lip',
    [layout.mouth.lowerLipAnchor.x, layout.mouth.lowerLipAnchor.y, layout.mouth.lowerLipAnchor.z],
    undefined,
    [layout.mouth.widthScale, layout.mouth.lowerLipThicknessScale, layout.mouth.lowerLipThicknessScale],
  );
  lowerLipMesh.morphTargetDictionary = { ...lipDict };
  lowerLipMesh.morphTargetInfluences = new Array(LIP_MORPH_NAMES.length).fill(0);

  for (const side of [-1, 1] as const) {
    const label = side > 0 ? 'Left' : 'Right';
    const cornerAnchor = side > 0 ? layout.mouth.cornerLeftAnchor : layout.mouth.cornerRightAnchor;
    addMesh(
      headVisual,
      new THREE.SphereGeometry(0.0065, 10, 8),
      mats.lipMat,
      `${label} MouthCorner`,
      [cornerAnchor.x, cornerAnchor.y, cornerAnchor.z],
    );
  }

  // --- COHESIVE FITTED CARTOON HAIR (MOLDED TO `headRoundness`) ---
  // Keep exact pre-V1.2 transforms at default head width/height (scale=1, offset=0).
  const hairScaleX = layout.head.widthScale;
  const hairScaleY = layout.head.heightScale;
  const hairOffsetY = 0.155 * (1 - hairScaleY);

  addMesh(
    headVisual,
    createFittedHairCapGeometry(hdR),
    mats.hairMat,
    'Hair Cap',
    [0, hairOffsetY, 0],
    undefined,
    [hairScaleX, hairScaleY, 1],
  );

  const hairTuftGroup = new THREE.Group();
  hairTuftGroup.name = 'Hair Tuft';
  hairTuftGroup.position.set(0, hairOffsetY, 0);
  hairTuftGroup.scale.set(hairScaleX, hairScaleY, 1);
  headVisual.add(hairTuftGroup);

  const hrS = 0.88 + 0.12 * hdR;
  addMesh(
    hairTuftGroup,
    createHairLockGeometry(
      [
        new THREE.Vector3(-0.075 * hrS, 0.34, 0.135),
        new THREE.Vector3(-0.015 * hrS, 0.345, 0.195),
        new THREE.Vector3(0.058 * hrS, 0.308, 0.214),
        new THREE.Vector3(0.095 * hrS, 0.278, 0.205),
      ],
      0.042,
      0.012,
    ),
    mats.hairMat,
    'Hair Bang Center',
    [0, 0, 0],
  );
  addMesh(
    hairTuftGroup,
    createHairLockGeometry(
      [
        new THREE.Vector3(-0.095 * hrS, 0.33, 0.115),
        new THREE.Vector3(-0.125 * hrS, 0.308, 0.175),
        new THREE.Vector3(-0.115 * hrS, 0.27, 0.196),
      ],
      0.036,
      0.012,
    ),
    mats.hairMat,
    'Hair Bang Right',
    [0, 0, 0],
  );
  addMesh(
    hairTuftGroup,
    createHairLockGeometry(
      [
        new THREE.Vector3(0.045 * hrS, 0.355, 0.12),
        new THREE.Vector3(0.115 * hrS, 0.325, 0.175),
        new THREE.Vector3(0.138 * hrS, 0.276, 0.184),
      ],
      0.034,
      0.012,
    ),
    mats.hairMat,
    'Hair Bang Left',
    [0, 0, 0],
  );
  addMesh(
    hairTuftGroup,
    createHairLockGeometry(
      [
        new THREE.Vector3(-0.015 * hrS, 0.395, 0.04),
        new THREE.Vector3(0.02 * hrS, 0.432, 0.085),
        new THREE.Vector3(0.068 * hrS, 0.405, 0.125),
      ],
      0.034,
      0.008,
    ),
    mats.hairMat,
    'Hair Crown Wave',
    [0, 0, 0],
  );
  for (const side of [-1, 1] as const) {
    const label = side > 0 ? 'Left' : 'Right';
    addMesh(
      hairTuftGroup,
      createHairLockGeometry(
        [
          new THREE.Vector3(side * 0.202 * hrS, 0.215, 0.056),
          new THREE.Vector3(side * 0.208 * hrS, 0.168, 0.044),
          new THREE.Vector3(side * 0.198 * hrS, 0.122, 0.036),
        ],
        0.02,
        0.008,
      ),
      mats.hairMat,
      `${label} Sideburn`,
      [0, 0, 0],
    );
  }

  if (objectId) {
    tagRecursive(headVisual, objectId);
  }
}

export interface RebuildHumanoidHeadResult {
  rebuilt: boolean;
  disposedGeometries: number;
  layout: ResolvedFaceLayout | null;
}

/**
 * Safely rebuilds ONLY the contents under `Head Visual Root` for an existing
 * procedural humanoid rig. Never touches body, hands, feet, skeleton, bone
 * transforms, materials, HDQS shader patches, or depth materials.
 * Disposes only replaced head geometries (deduplicated) and updates the
 * shared eyeball texture in-place when iris radii change.
 */
export function rebuildHumanoidHead(
  root: THREE.Object3D,
  options?: { face?: CharacterFace | null; objectId?: string },
): RebuildHumanoidHeadResult {
  const headVisual = root.userData.headVisual as THREE.Group | undefined;
  const mats = root.userData.headLocalMaterials as HumanoidHeadLocalMaterials | undefined;
  const props = root.userData.proportions as CharacterProportions | undefined;
  if (!headVisual || !mats || !props) {
    return { rebuilt: false, disposedGeometries: 0, layout: null };
  }

  const sanitizedFace = sanitizeCharacterFace(options?.face);
  const nextLayout = resolveFaceLayout(sanitizedFace, props.headRoundness);

  // Deduplicate and dispose ONLY geometries owned by the previous head visual subtree
  const seenGeometries = new Set<THREE.BufferGeometry>();
  headVisual.traverse((node) => {
    if ((node as THREE.Mesh).isMesh || (node as THREE.LineSegments).isLineSegments) {
      const geo = (node as THREE.Mesh).geometry;
      if (geo && !seenGeometries.has(geo)) {
        seenGeometries.add(geo);
        geo.dispose();
      }
    }
  });
  headVisual.clear();

  // Update eyeball texture in-place ONLY when iris angular radii actually changed
  const nextIrisParams: EyeballIrisParams = {
    irisRadius: nextLayout.eyes.irisRadius,
    limbalInnerRadius: nextLayout.eyes.limbalInnerRadius,
    pupilRadius: nextLayout.eyes.pupilRadius,
  };
  const prevIrisParams = root.userData.appliedIrisParams as EyeballIrisParams | undefined;
  if (!irisParamsEqual(prevIrisParams, nextIrisParams)) {
    const appliedApp = root.userData.appliedAppearance as CharacterAppearance | undefined;
    updateEyeballTexture(
      mats.eyeballTexture,
      appliedApp?.irisColor ?? DEFAULT_CHARACTER_APPEARANCE.irisColor,
      nextIrisParams,
    );
  }

  const objectId = options?.objectId ?? (root.userData.studioObjectId as string | undefined) ?? '';
  populateHeadVisual(headVisual, nextLayout, mats, objectId);

  root.userData.faceLayout = nextLayout;
  root.userData.face = sanitizedFace;
  root.userData.appliedIrisParams = nextIrisParams;
  root.updateMatrixWorld(true);

  return {
    rebuilt: true,
    disposedGeometries: seenGeometries.size,
    layout: nextLayout,
  };
}

export function createRiggedSampleHumanoid(
  objectId: string,
  jacketColor = DEFAULT_CHARACTER_APPEARANCE.jacketColor,
  proportions?: CharacterProportions,
  appearance?: CharacterAppearance,
  face?: CharacterFace,
): THREE.Group {
  const p = cloneCharacterProportions(proportions);
  const app = resolveCharacterAppearance(appearance, jacketColor);
  const sanitizedFace = sanitizeCharacterFace(face);
  const faceLayout = resolveFaceLayout(sanitizedFace, p.headRoundness);
  const initialIrisParams: EyeballIrisParams = {
    irisRadius: faceLayout.eyes.irisRadius,
    limbalInnerRadius: faceLayout.eyes.limbalInnerRadius,
    pupilRadius: faceLayout.eyes.pupilRadius,
  };
  const h = p.bodyHeight;
  const legL = p.legLength * h;
  const armL = p.armLength * h;
  const torsoH = 0.72 + 0.28 * h;
  const shW = p.shoulderWidth;
  const chS = p.chestSize;
  const hiW = p.hipWidth;
  const hdS = p.headScale;
  const haS = p.handSize;
  const ftS = p.footSize;

  const root = new THREE.Group();
  root.name = 'Sample Humanoid';
  root.userData.proportions = p;

  // Calibrated PBR material palette with consistent skin across head, neck, ears, hands
  // Each character instance owns its own independent materials & eyeball texture.
  const jacketMat = new THREE.MeshStandardMaterial({
    color: app.jacketColor,
    roughness: 0.72,
    metalness: 0.04,
  });
  jacketMat.name = 'ocs_primary_tint';

  const skinMat = new THREE.MeshStandardMaterial({
    color: app.skinColor,
    roughness: 0.62,
    metalness: 0.0,
  });
  skinMat.name = 'ocs_mat_skin';

  const headSkinMat = new THREE.MeshStandardMaterial({
    color: app.skinColor,
    roughness: 0.62,
    metalness: 0.0,
    vertexColors: true,
  });
  headSkinMat.name = 'ocs_mat_head_skin';

  const pantsMat = new THREE.MeshStandardMaterial({
    color: app.pantsColor,
    roughness: 0.82,
    metalness: 0.02,
  });
  pantsMat.name = 'ocs_mat_pants';

  const beltMat = new THREE.MeshStandardMaterial({
    color: app.beltColor,
    roughness: 0.45,
    metalness: 0.15,
  });
  beltMat.name = 'ocs_mat_belt';

  const hairMat = new THREE.MeshStandardMaterial({
    color: app.hairColor,
    roughness: 0.76,
    metalness: 0.04,
  });
  hairMat.name = 'ocs_mat_hair';

  // Independent eyebrow material (split from hairMat in V1.2 Phase 1)
  const eyebrowMat = new THREE.MeshStandardMaterial({
    color: app.eyebrowColor,
    roughness: 0.76,
    metalness: 0.04,
  });
  eyebrowMat.name = 'ocs_mat_eyebrow';

  const mouthCavityMat = new THREE.MeshStandardMaterial({
    color: '#3b161b',
    roughness: 0.92,
    metalness: 0.0,
  });

  const shoeUpperMat = new THREE.MeshStandardMaterial({
    color: app.shoeUpperColor,
    roughness: 0.48,
    metalness: 0.08,
  });
  shoeUpperMat.name = 'ocs_mat_shoe_upper';

  const shoeSoleMat = new THREE.MeshStandardMaterial({
    color: app.shoeSoleColor,
    roughness: 0.85,
    metalness: 0.0,
  });
  shoeSoleMat.name = 'ocs_mat_shoe_sole';

  // V1.1 Phase 2: Hybrid Dual Quaternion Skinning for smooth, volume-preserving joint deformation
  // on procedural organic SkinnedMeshes (safe on shared non-skinned eyelids via #ifdef USE_SKINNING).
  const dqsDepthMat = createHybridDqsDepthMaterial(DEFAULT_HYBRID_DQS_BLEND);
  for (const m of [jacketMat, skinMat, pantsMat, beltMat, shoeUpperMat, shoeSoleMat]) {
    applyHybridDqsToMaterial(m, DEFAULT_HYBRID_DQS_BLEND);
  }

  const eyeballTex = createEyeballTexture(app.irisColor, initialIrisParams);
  const eyeMat = new THREE.MeshPhysicalMaterial({
    color: '#ffffff',
    map: eyeballTex,
    roughness: 0.18,
    metalness: 0.0,
    clearcoat: 0.45,
    clearcoatRoughness: 0.14,
  });
  eyeMat.name = 'ocs_mat_iris';

  const lipMat = new THREE.MeshStandardMaterial({
    color: app.lipColor,
    roughness: 0.48,
    metalness: 0.0,
  });
  lipMat.name = 'ocs_mat_lip';

  const appearanceMaterials: HumanoidMaterialRefs = {
    skinMat,
    headSkinMat,
    hairMat,
    eyebrowMat,
    eyeMat,
    eyeballTexture: eyeballTex,
    lipMat,
    jacketMat,
    pantsMat,
    beltMat,
    shoeUpperMat,
    shoeSoleMat,
  };
  root.userData.appearanceMaterials = appearanceMaterials;
  root.userData.appliedAppearance = { ...app };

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

  const hips = registerBone(makeBone('Hips', 0, 0.86 * legL, 0));
  rootBone.add(hips);

  const spine = registerBone(makeBone('Spine', 0, 0.16 * torsoH, 0));
  hips.add(spine);

  const chest = registerBone(makeBone('Chest', 0, 0.24 * torsoH, 0));
  spine.add(chest);

  const neck = registerBone(makeBone('Neck', 0, 0.295 * torsoH, 0));
  chest.add(neck);

  const head = registerBone(makeBone('Head', 0, 0.155 * (0.85 + 0.15 * torsoH), 0));
  neck.add(head);

  // Uniformly scaled container inside `Head` bone so eyeballs stay perfectly spherical
  // and `applyFacePoseToHumanoid` local rest coordinates remain 100% unchanged at any headScale.
  const headVisual = new THREE.Group();
  headVisual.name = 'Head Visual Root';
  headVisual.scale.setScalar(hdS);
  head.add(headVisual);

  const headLocalMaterials: HumanoidHeadLocalMaterials = {
    headSkinMat,
    skinMat,
    hairMat,
    eyebrowMat,
    eyeMat,
    eyeballTexture: eyeballTex,
    lipMat,
    mouthCavityMat,
    teethMat,
    tongueMat,
    cheekMat,
    lashMat,
  };
  root.userData.headVisual = headVisual;
  root.userData.headLocalMaterials = headLocalMaterials;
  root.userData.faceLayout = faceLayout;
  root.userData.face = sanitizedFace;
  root.userData.appliedIrisParams = initialIrisParams;

  populateHeadVisual(headVisual, faceLayout, headLocalMaterials, objectId);

  // --- BUILD ARMS + ARTICULATED FINGER BONES (20 finger bones, NO primitive phalanx/palm/wrist meshes) ---
  const buildFinger = (
    handBone: THREE.Bone,
    label: 'Left' | 'Right',
    side: -1 | 1,
    finger: 'Thumb' | 'Index' | 'Middle' | 'Ring' | 'Pinky',
    basePos: [number, number, number],
    rotEuler: [number, number, number],
    len1: number,
    len2: number,
    rBase: number,
    rTip: number,
  ): FingerChainDef => {
    const s = haS;
    const b1 = registerBone(
      makeBone(`${label}${finger}1`, basePos[0] * s, basePos[1] * s, basePos[2] * s),
    );
    b1.rotation.set(rotEuler[0], rotEuler[1], rotEuler[2]);
    handBone.add(b1);

    const b2 = registerBone(makeBone(`${label}${finger}2`, 0, -len1 * s, 0));
    b1.add(b2);

    // Derive exact rest-pose base/mid/tip points in `handBone` local space so SDF fingers hug bone pivots
    b1.updateMatrix();
    b2.updateMatrix();
    const base = b1.position.clone();
    const mid = new THREE.Vector3(0, -len1 * s, 0).applyMatrix4(b1.matrix);
    const tip = new THREE.Vector3(0, -len2 * s, 0).applyMatrix4(b2.matrix).applyMatrix4(b1.matrix);

    return {
      name: finger,
      bone1: b1,
      bone2: b2,
      base,
      mid,
      tip,
      rBase: rBase * s,
      rTip: rTip * s,
    };
  };

  const armBoneData: Array<{
    side: -1 | 1;
    label: 'Left' | 'Right';
    shoulder: THREE.Bone;
    upperArm: THREE.Bone;
    forearm: THREE.Bone;
    hand: THREE.Bone;
    fingers: FingerChainDef[];
  }> = [];

  for (const side of [-1, 1] as const) {
    const label = side > 0 ? 'Left' : 'Right';
    const shoulder = registerBone(makeBone(`${label}Shoulder`, side * 0.185 * shW, 0.172 * torsoH, 0));
    chest.add(shoulder);

    const upperArm = registerBone(
      makeBone(`${label}UpperArm`, side * (0.118 + 0.052 * shW) * (0.86 + 0.14 * chS), -0.038 * torsoH, 0),
    );
    const armClearance = Math.max(
      0,
      (p.limbThickness - 0.96) * 0.18 + (p.waistWidth - shW) * 0.22 + (0.95 - armL) * 0.25,
    );
    upperArm.rotation.z = side * (0.2 + Math.min(0.24, armClearance)); // Graceful relaxed A-pose with guaranteed elbow-to-torso clearance
    shoulder.add(upperArm);

    const forearm = registerBone(makeBone(`${label}Forearm`, 0, -0.34 * armL, 0));
    upperArm.add(forearm);

    const hand = registerBone(makeBone(`${label}Hand`, 0, -0.36 * armL, 0));
    forearm.add(hand);

    // 5 clearly separated fingers × 2 bones per hand (SDF-sculpted into ONE continuous hand mesh)
    // Note: in Three.js RHS coordinates rotating (0, -len, 0) around +X yields z' = -len*sin(rotX),
    // so negative rotX fans forward (+Z) and positive rotX fans backward (-Z).
    const fingers: FingerChainDef[] = [
      buildFinger(hand, label, side, 'Thumb', [side * -0.01, -0.034, 0.052], [-0.42, side * -0.28, side * 0.24], 0.038, 0.031, 0.0112, 0.0086),
      buildFinger(hand, label, side, 'Index', [side * -0.004, -0.092, 0.039], [-0.10, 0, side * 0.04], 0.044, 0.033, 0.0094, 0.0072),
      buildFinger(hand, label, side, 'Middle', [side * -0.004, -0.095, 0.012], [0.0, 0, 0], 0.048, 0.036, 0.0096, 0.0074),
      buildFinger(hand, label, side, 'Ring', [side * -0.004, -0.092, -0.015], [0.09, 0, side * -0.03], 0.044, 0.033, 0.0092, 0.0071),
      buildFinger(hand, label, side, 'Pinky', [side * -0.004, -0.086, -0.041], [0.16, 0, side * -0.06], 0.036, 0.028, 0.0084, 0.0066),
    ];

    armBoneData.push({ side, label, shoulder, upperArm, forearm, hand, fingers });
  }

  // --- BUILD LEGS (NO primitive sole/shoe/collar meshes) ---
  const legBoneData: Array<{
    side: -1 | 1;
    label: 'Left' | 'Right';
    upperLeg: THREE.Bone;
    lowerLeg: THREE.Bone;
    foot: THREE.Bone;
  }> = [];

  for (const side of [-1, 1] as const) {
    const label = side > 0 ? 'Left' : 'Right';
    const upperLeg = registerBone(makeBone(`${label}UpperLeg`, side * 0.16 * hiW, -0.04, 0));
    hips.add(upperLeg);

    const lowerLeg = registerBone(makeBone(`${label}LowerLeg`, 0, -0.41 * legL, 0));
    upperLeg.add(lowerLeg);

    const foot = registerBone(makeBone(`${label}Foot`, 0, -0.33 * legL, 0));
    lowerLeg.add(foot);

    legBoneData.push({ side, label, upperLeg, lowerLeg, foot });
  }

  // Initial grounding estimate before SDF foot extraction
  hips.position.y = 0.78 * legL + 0.08 * ftS;
  root.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(allBones);

  // 1) Build unified organic Foot/Shoe SkinnedMeshes first to measure exact SDF sole bottom
  const footMeshes: THREE.SkinnedMesh[] = legBoneData.map((leg) =>
    createUnifiedFootOrganicMesh(
      leg.label,
      skeleton,
      boneIndex,
      leg.lowerLeg,
      leg.foot,
      ftS,
      { shoeUpperMat, shoeSoleMat, collarMat: beltMat },
      leg.side,
    ),
  );

  let minFootY = Infinity;
  for (const fm of footMeshes) {
    const fpos = fm.geometry.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < fpos.count; i++) {
      const vy = fpos.getY(i);
      if (vy < minFootY) minFootY = vy;
    }
  }
  if (Number.isFinite(minFootY) && Math.abs(minFootY) > 0.0001) {
    hips.position.y -= minFootY;
    root.updateMatrixWorld(true);
    skeleton.calculateInverses();
    for (const fm of footMeshes) {
      const fpos = fm.geometry.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < fpos.count; i++) {
        fpos.setY(i, fpos.getY(i) - minFootY);
      }
      fpos.needsUpdate = true;
      fm.geometry.computeBoundingBox();
      fm.geometry.computeBoundingSphere();
      fm.bind(skeleton);
    }
  }
  for (const fm of footMeshes) {
    fm.customDepthMaterial = dqsDepthMat;
    root.add(fm);
  }

  // 2) Build ONE SINGLE unified watertight organic Body SkinnedMesh against exact grounded skeleton
  const bodyMesh = createUnifiedBodyOrganicMesh(
    skeleton,
    boneIndex,
    { hips, spine, chest, neck, head },
    armBoneData,
    legBoneData,
    p,
    { jacketMat, pantsMat, skinMat, beltMat },
  );
  bodyMesh.customDepthMaterial = dqsDepthMat;
  root.add(bodyMesh);

  // 3) Build unified organic Hand SkinnedMeshes (wrist ↔ palm ↔ webbed knuckles ↔ 5 distinct fingers)
  for (const arm of armBoneData) {
    const handMesh = createUnifiedHandOrganicMesh(
      arm.side,
      arm.label,
      skeleton,
      boneIndex,
      arm.forearm,
      arm.hand,
      arm.fingers,
      haS,
      skinMat,
    );
    handMesh.customDepthMaterial = dqsDepthMat;
    root.add(handMesh);
  }

  root.updateMatrixWorld(true);
  tagRecursive(root, objectId);
  return root;
}
