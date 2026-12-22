import * as THREE from 'three';
import { CharacterProportions } from '../types/studio';
import { cloneCharacterProportions } from './characterProportions';
import type { InspectedRig } from './rigInspector';

/**
 * Open Cartoon Studio — V0.9 Stage A: Balance & Grounding Mathematical Core.
 *
 * Conventions (matching V0.7.6 / V0.8):
 *   +Y = up
 *   +Z = character front
 *   -Z = character back
 *   +X = character anatomical LEFT
 *   -X = character anatomical RIGHT
 *
 * Stage A scope:
 *   - Proportion-aware Center of Mass (CoM) estimation
 *   - Cached foot-sole contact points in Foot-bone local space (zero per-frame skinning)
 *   - Support-foot identification and smooth left/right support weighting
 *   - Analytical ground-plane clearance & safe airborne pose detection
 *   - Non-destructive balance & grounding correction calculations
 *   - Per-character WeakMap profiles & reusable zero-alloc scratch workspaces
 *
 * Not yet integrated into SceneController (Stage C).
 * Gravity bias, inertia, and damped secondary-motion springs belong to Stage B.
 */

export type SupportFootId = 'left' | 'right' | 'both' | 'none';

export interface SecondaryMotionConfig {
  /** Master enable switch */
  enabled: boolean;
  /** Lateral/sagittal weight-shift balance calculation toggle */
  balanceEnabled: boolean;
  /** Strength [0..1] for balance weight transfer */
  balanceStrength: number;
  /** Analytical foot-to-ground clearance lock toggle */
  groundingEnabled: boolean;
  /** Strength [0..1] for vertical ground correction */
  groundingStrength: number;
  /** Maximum horizontal lateral hips shift (meters at scale 1.0) */
  maxHipsShiftX: number;
  /** Maximum forward/back hips shift (meters at scale 1.0) */
  maxHipsShiftZ: number;
  /** Maximum upward correction to pull a sunken foot back to groundY (meters at scale 1.0) */
  maxGroundingLift: number;
  /** Maximum downward correction to settle a slightly hovering grounded foot (meters at scale 1.0) */
  maxGroundingDrop: number;
  /** Height above groundY at which both feet clearly indicate an airborne pose (meters at scale 1.0) */
  airborneThreshold: number;
  /** Vertical band (meters at scale 1.0) over which a foot transitions from grounded to lifted */
  contactBand: number;
}

export const DEFAULT_SECONDARY_MOTION_CONFIG: Readonly<SecondaryMotionConfig> = Object.freeze({
  enabled: true,
  balanceEnabled: true,
  balanceStrength: 0.65,
  groundingEnabled: true,
  groundingStrength: 1.0,
  maxHipsShiftX: 0.065,
  maxHipsShiftZ: 0.045,
  maxGroundingLift: 0.18,
  maxGroundingDrop: 0.10,
  airborneThreshold: 0.095,
  contactBand: 0.045,
});

/** Normalized anatomical mass fractions across body segments (sum === 1.0). */
export interface SegmentMassWeights {
  pelvis: number;
  spine: number;
  chest: number;
  head: number;
  upperArm: number; // per side
  forearm: number; // per side
  hand: number; // per side
  thigh: number; // per side
  lowerLeg: number; // per side
  foot: number; // per side
}

/**
 * Foot-sole contact points cached in Foot-bone local space at profile creation time.
 * Transforming these ~6 extreme sole points per frame tracks heel-strike, flat-foot,
 * and toe-off accurately with ZERO per-frame mesh skinning overhead.
 */
export interface FootSoleCache {
  boneName: 'LeftFoot' | 'RightFoot';
  /** Contact sample points in Foot bone local space (heel, ball, edges, toe) */
  localContactPoints: THREE.Vector3[];
  /** Bounding sole min Y in rest character-root space (expected ~0.000) */
  restWorldMinY: number;
  /** Approximate sole length along local Z (meters) */
  soleLength: number;
  /** Approximate sole width along local X (meters) */
  soleWidth: number;
}

export interface SecondaryMotionProfile {
  /** Cache invalidation signature matching proportions + rig bone offsets */
  signature: string;
  proportions: CharacterProportions;
  /** Rest local position of `Hips` bone inside `Root` */
  restHipsLocalPos: THREE.Vector3;
  /** Approximate rest character height (meters) */
  characterHeight: number;
  /** Effective leg length (meters) used for scale-aware thresholds */
  legLength: number;
  /** Scale factor relative to stylized baseline (1.0) */
  scaleFactor: number;
  /** Normalized proportion-aware segment mass fractions (sum === 1.0) */
  massWeights: SegmentMassWeights;
  /** Cached local-space sole contact points for both feet */
  footSoles: {
    left: FootSoleCache;
    right: FootSoleCache;
  };
  /** Minimum world-space Y of both feet at rest */
  restFootSoleY: number;
}

export interface CenterOfMassResult {
  worldPos: THREE.Vector3;
  rootLocalPos: THREE.Vector3;
  totalMass: number;
  segmentCount: number;
  /** Horizontal X offset relative to root origin in local space (+X = Left, -X = Right) */
  lateralOffsetX: number;
  /** Forward/back Z offset relative to root origin in local space (+Z = Front, -Z = Back) */
  sagittalOffsetZ: number;
}

export interface FootGroundingInfo {
  groundY: number;
  leftSoleMinY: number;
  rightSoleMinY: number;
  lowestSoleY: number;
  leftClearance: number;
  rightClearance: number;
  leftGrounded: boolean;
  rightGrounded: boolean;
  isAirborne: boolean;
  supportFoot: SupportFootId;
  supportWeightLeft: number;
  supportWeightRight: number;
  supportCenterWorld: THREE.Vector3;
  supportCenterLocal: THREE.Vector3;
  /** Recommended vertical root-space adjustment (meters) to keep grounded foot flush with groundY */
  recommendedDeltaY: number;
  /** True when a foot is actively penetrating below groundY */
  hasPenetration: boolean;
  penetrationDepth: number;
}

export interface BalanceCorrectionResult {
  com: CenterOfMassResult;
  grounding: FootGroundingInfo;
  /** Horizontal offset (CoM - supportCenter) in character root local space */
  supportErrorX: number;
  supportErrorZ: number;
  /** Recommended non-destructive local-space delta for `Hips` position (meters) */
  hipsOffsetDelta: THREE.Vector3;
  /** Subtle counter-tilt around local +Z toward support foot (radians) */
  pelvisRollRad: number;
  /** True if any horizontal or vertical correction was clamped to configured max */
  clamped: boolean;
  /** False when disabled, airborne (for grounding/balance), or rig lacks required bones */
  applied: boolean;
}

/**
 * Reusable zero-allocation scratch workspace per character instance.
 */
export interface SecondaryMotionWorkspace {
  tmpA: THREE.Vector3;
  tmpB: THREE.Vector3;
  tmpMid: THREE.Vector3;
  tmpWorld: THREE.Vector3;
  tmpLocal: THREE.Vector3;
  tmpLeftContact: THREE.Vector3;
  tmpRightContact: THREE.Vector3;
  invRootWorld: THREE.Matrix4;
  com: CenterOfMassResult;
  grounding: FootGroundingInfo;
  balance: BalanceCorrectionResult;
}

const profileCache = new WeakMap<THREE.Object3D, SecondaryMotionProfile>();
const workspaceCache = new WeakMap<THREE.Object3D, SecondaryMotionWorkspace>();

function createWorkspace(): SecondaryMotionWorkspace {
  const com: CenterOfMassResult = {
    worldPos: new THREE.Vector3(),
    rootLocalPos: new THREE.Vector3(),
    totalMass: 1,
    segmentCount: 0,
    lateralOffsetX: 0,
    sagittalOffsetZ: 0,
  };
  const grounding: FootGroundingInfo = {
    groundY: 0,
    leftSoleMinY: 0,
    rightSoleMinY: 0,
    lowestSoleY: 0,
    leftClearance: 0,
    rightClearance: 0,
    leftGrounded: true,
    rightGrounded: true,
    isAirborne: false,
    supportFoot: 'both',
    supportWeightLeft: 0.5,
    supportWeightRight: 0.5,
    supportCenterWorld: new THREE.Vector3(),
    supportCenterLocal: new THREE.Vector3(),
    recommendedDeltaY: 0,
    hasPenetration: false,
    penetrationDepth: 0,
  };
  const balance: BalanceCorrectionResult = {
    com,
    grounding,
    supportErrorX: 0,
    supportErrorZ: 0,
    hipsOffsetDelta: new THREE.Vector3(),
    pelvisRollRad: 0,
    clamped: false,
    applied: false,
  };
  return {
    tmpA: new THREE.Vector3(),
    tmpB: new THREE.Vector3(),
    tmpMid: new THREE.Vector3(),
    tmpWorld: new THREE.Vector3(),
    tmpLocal: new THREE.Vector3(),
    tmpLeftContact: new THREE.Vector3(),
    tmpRightContact: new THREE.Vector3(),
    invRootWorld: new THREE.Matrix4(),
    com,
    grounding,
    balance,
  };
}

export function getSecondaryMotionWorkspace(objectRoot: THREE.Object3D): SecondaryMotionWorkspace {
  let ws = workspaceCache.get(objectRoot);
  if (!ws) {
    ws = createWorkspace();
    workspaceCache.set(objectRoot, ws);
  }
  return ws;
}

export function invalidateSecondaryMotionProfile(objectRoot: THREE.Object3D): void {
  profileCache.delete(objectRoot);
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function readProportions(objectRoot: THREE.Object3D): CharacterProportions {
  const raw = objectRoot.userData?.proportions as CharacterProportions | undefined;
  return cloneCharacterProportions(raw);
}

function buildProportionSignature(p: CharacterProportions, hips: THREE.Bone | undefined): string {
  const hy = hips ? hips.position.y.toFixed(4) : '0';
  return [
    p.bodyHeight.toFixed(3),
    p.legLength.toFixed(3),
    p.armLength.toFixed(3),
    p.shoulderWidth.toFixed(3),
    p.chestSize.toFixed(3),
    p.waistWidth.toFixed(3),
    p.hipWidth.toFixed(3),
    p.headScale.toFixed(3),
    p.headRoundness.toFixed(3),
    p.limbThickness.toFixed(3),
    p.handSize.toFixed(3),
    p.footSize.toFixed(3),
    hy,
  ].join('|');
}

/**
 * Computes normalized proportion-aware segment mass fractions (sum === 1.0).
 * Keeps left and right segments strictly symmetric under V0.7.6.
 */
export function computeSegmentMassWeights(p: CharacterProportions): SegmentMassWeights {
  const limbArea = p.limbThickness * p.limbThickness;
  const pelvis = 0.14 * p.hipWidth * p.waistWidth;
  const spine = 0.12 * p.waistWidth * (0.7 + 0.3 * p.chestSize);
  const chest = 0.18 * p.chestSize * (0.65 + 0.35 * p.shoulderWidth);
  const head = 0.095 * p.headScale * p.headScale * (0.85 + 0.15 * p.headRoundness);
  const upperArm = 0.028 * p.armLength * limbArea;
  const forearm = 0.017 * p.armLength * limbArea;
  const hand = 0.006 * p.handSize * p.handSize;
  const thigh = 0.105 * p.legLength * limbArea * (0.8 + 0.2 * p.hipWidth);
  const lowerLeg = 0.048 * p.legLength * limbArea;
  const foot = 0.015 * p.footSize * p.footSize;

  const total =
    pelvis +
    spine +
    chest +
    head +
    2 * (upperArm + forearm + hand + thigh + lowerLeg + foot);
  const inv = total > 1e-6 ? 1 / total : 1;

  return {
    pelvis: pelvis * inv,
    spine: spine * inv,
    chest: chest * inv,
    head: head * inv,
    upperArm: upperArm * inv,
    forearm: forearm * inv,
    hand: hand * inv,
    thigh: thigh * inv,
    lowerLeg: lowerLeg * inv,
    foot: foot * inv,
  };
}

/**
 * Extracts ~6 extreme sole contact points (heel, edges, ball, toe) from the skinned
 * foot mesh in `Foot` bone-local space. Called only when building/rebuilding the profile.
 */
function buildFootSoleCache(
  objectRoot: THREE.Object3D,
  footBone: THREE.Bone | undefined,
  boneName: 'LeftFoot' | 'RightFoot',
  footSize: number,
): FootSoleCache {
  if (!footBone) {
    return {
      boneName,
      localContactPoints: [
        new THREE.Vector3(0, -0.075 * footSize, -0.055 * footSize),
        new THREE.Vector3(0, -0.075 * footSize, 0.12 * footSize),
      ],
      restWorldMinY: 0,
      soleLength: 0.175 * footSize,
      soleWidth: 0.08 * footSize,
    };
  }

  let footMesh: THREE.SkinnedMesh | null = null;
  const sideLower = boneName === 'LeftFoot' ? 'left' : 'right';
  objectRoot.traverse((obj) => {
    if (footMesh) return;
    const sm = obj as THREE.SkinnedMesh;
    if (!sm.isSkinnedMesh) return;
    const n = sm.name.toLowerCase();
    if (n.includes(sideLower) && (n.includes('foot') || n.includes('shoe'))) {
      footMesh = sm;
    }
  });

  if (!footMesh) {
    return {
      boneName,
      localContactPoints: [
        new THREE.Vector3(-0.03 * footSize, -0.075 * footSize, -0.05 * footSize),
        new THREE.Vector3(0.03 * footSize, -0.075 * footSize, -0.05 * footSize),
        new THREE.Vector3(-0.035 * footSize, -0.075 * footSize, 0.11 * footSize),
        new THREE.Vector3(0.035 * footSize, -0.075 * footSize, 0.11 * footSize),
      ],
      restWorldMinY: 0,
      soleLength: 0.16 * footSize,
      soleWidth: 0.07 * footSize,
    };
  }

  const sm = footMesh as THREE.SkinnedMesh;
  sm.skeleton.update();
  const posAttr = sm.geometry.getAttribute('position') as THREE.BufferAttribute;
  const invRoot = new THREE.Matrix4().copy(objectRoot.matrixWorld).invert();
  const invFoot = new THREE.Matrix4().copy(footBone.matrixWorld).invert();
  const worldPos = new THREE.Vector3();
  const rootPos = new THREE.Vector3();

  let minY = Infinity;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  // First pass: find rest sole floor Y and footprint extents in root-local space
  for (let i = 0; i < posAttr.count; i++) {
    worldPos.fromBufferAttribute(posAttr, i).applyMatrix4(sm.matrixWorld);
    rootPos.copy(worldPos).applyMatrix4(invRoot);
    if (rootPos.y < minY) minY = rootPos.y;
    if (rootPos.x < minX) minX = rootPos.x;
    if (rootPos.x > maxX) maxX = rootPos.x;
    if (rootPos.z < minZ) minZ = rootPos.z;
    if (rootPos.z > maxZ) maxZ = rootPos.z;
  }

  const bandY = minY + 0.018 * Math.max(0.6, footSize);
  const footWorldCenter = new THREE.Vector3();
  footBone.getWorldPosition(footWorldCenter);
  const footRootZ = footWorldCenter.clone().applyMatrix4(invRoot).z;
  const footRootX = footWorldCenter.clone().applyMatrix4(invRoot).x;

  // Pick 6 extreme sole samples in root-local space: heel, toe, mid-left/right, ball-left/right
  const slots: Array<{ best: THREE.Vector3 | null; score: number }> = [
    { best: null, score: Infinity }, // 0: heel (lowest Z)
    { best: null, score: -Infinity }, // 1: toe (highest Z)
    { best: null, score: Infinity }, // 2: inner/outer rear -X
    { best: null, score: -Infinity }, // 3: inner/outer rear +X
    { best: null, score: Infinity }, // 4: ball -X
    { best: null, score: -Infinity }, // 5: ball +X
  ];

  for (let i = 0; i < posAttr.count; i++) {
    worldPos.fromBufferAttribute(posAttr, i).applyMatrix4(sm.matrixWorld);
    rootPos.copy(worldPos).applyMatrix4(invRoot);
    if (rootPos.y > bandY) continue;
    const dz = rootPos.z - footRootZ;
    const dx = rootPos.x - footRootX;

    if (dz < slots[0].score) {
      slots[0].score = dz;
      slots[0].best = rootPos.clone();
    }
    if (dz > slots[1].score) {
      slots[1].score = dz;
      slots[1].best = rootPos.clone();
    }
    if (dz <= 0.02) {
      if (dx < slots[2].score) {
        slots[2].score = dx;
        slots[2].best = rootPos.clone();
      }
      if (dx > slots[3].score) {
        slots[3].score = dx;
        slots[3].best = rootPos.clone();
      }
    } else {
      if (dx < slots[4].score) {
        slots[4].score = dx;
        slots[4].best = rootPos.clone();
      }
      if (dx > slots[5].score) {
        slots[5].score = dx;
        slots[5].best = rootPos.clone();
      }
    }
  }

  // Convert extreme sole points into Foot-bone local coordinates
  const localContactPoints: THREE.Vector3[] = [];
  for (let i = 0; i < slots.length; i++) {
    const pt = slots[i].best;
    if (!pt) continue;
    // Clamp vertical coordinate to true sole minY so all 6 points sit on the flat contact plane
    pt.y = minY;
    pt.applyMatrix4(objectRoot.matrixWorld).applyMatrix4(invFoot);
    // Avoid near-duplicate samples
    let duplicate = false;
    for (let j = 0; j < localContactPoints.length; j++) {
      if (localContactPoints[j].distanceToSquared(pt) < 1e-6) {
        duplicate = true;
        break;
      }
    }
    if (!duplicate) localContactPoints.push(pt);
  }

  if (localContactPoints.length === 0) {
    const fallback = new THREE.Vector3(footRootX, minY, footRootZ)
      .applyMatrix4(objectRoot.matrixWorld)
      .applyMatrix4(invFoot);
    localContactPoints.push(fallback);
  }

  return {
    boneName,
    localContactPoints,
    restWorldMinY: minY,
    soleLength: Math.max(0.05, maxZ - minZ),
    soleWidth: Math.max(0.03, maxX - minX),
  };
}

/**
 * Retrieves or builds the cached `SecondaryMotionProfile` for a procedural humanoid.
 * Call when the character is near rest pose (or after proportion rebuild).
 */
export function getSecondaryMotionProfile(
  objectRoot: THREE.Object3D,
  rig: InspectedRig,
  forceRebuild = false,
): SecondaryMotionProfile {
  const proportions = readProportions(objectRoot);
  const hips = rig.boneMap.get('Hips');
  const sig = buildProportionSignature(proportions, hips);
  const existing = profileCache.get(objectRoot);
  if (!forceRebuild && existing && existing.signature === sig) {
    return existing;
  }

  objectRoot.updateMatrixWorld(true);
  const leftFootBone = rig.boneMap.get('LeftFoot');
  const rightFootBone = rig.boneMap.get('RightFoot');
  const headBone = rig.boneMap.get('Head');

  const restHipsLocalPos = hips ? hips.position.clone() : new THREE.Vector3(0, 0.86, 0);
  const legLength = proportions.legLength * proportions.bodyHeight;
  const scaleFactor = clamp(legLength, 0.6, 1.5);

  let characterHeight = 1.65 * proportions.bodyHeight;
  if (headBone) {
    const headWorld = new THREE.Vector3();
    headBone.getWorldPosition(headWorld);
    const invRoot = new THREE.Matrix4().copy(objectRoot.matrixWorld).invert();
    const headLocal = headWorld.applyMatrix4(invRoot);
    characterHeight = Math.max(0.9, headLocal.y + 0.36 * proportions.headScale);
  }

  const leftSole = buildFootSoleCache(objectRoot, leftFootBone, 'LeftFoot', proportions.footSize);
  const rightSole = buildFootSoleCache(objectRoot, rightFootBone, 'RightFoot', proportions.footSize);

  const profile: SecondaryMotionProfile = {
    signature: sig,
    proportions,
    restHipsLocalPos,
    characterHeight,
    legLength,
    scaleFactor,
    massWeights: computeSegmentMassWeights(proportions),
    footSoles: { left: leftSole, right: rightSole },
    restFootSoleY: Math.min(leftSole.restWorldMinY, rightSole.restWorldMinY),
  };
  profileCache.set(objectRoot, profile);
  return profile;
}

function addWeightedSegment(
  rig: InspectedRig,
  boneAName: string,
  boneBName: string | null,
  weight: number,
  accum: THREE.Vector3,
  ws: SecondaryMotionWorkspace,
  yOffset = 0,
): number {
  const bA = rig.boneMap.get(boneAName);
  if (!bA || weight <= 0) return 0;
  bA.getWorldPosition(ws.tmpA);
  if (boneBName) {
    const bB = rig.boneMap.get(boneBName);
    if (bB) {
      bB.getWorldPosition(ws.tmpB);
      ws.tmpMid.addVectors(ws.tmpA, ws.tmpB).multiplyScalar(0.5);
    } else {
      ws.tmpMid.copy(ws.tmpA);
    }
  } else {
    ws.tmpMid.copy(ws.tmpA);
  }
  if (yOffset !== 0) {
    ws.tmpMid.y += yOffset;
  }
  accum.addScaledVector(ws.tmpMid, weight);
  return weight;
}

/**
 * Estimates proportion-aware Center of Mass (CoM) from live bone world transforms.
 * Writes directly into `ws.com` (zero heap allocations).
 */
export function computeCenterOfMass(
  objectRoot: THREE.Object3D,
  rig: InspectedRig,
  profile: SecondaryMotionProfile,
  ws: SecondaryMotionWorkspace = getSecondaryMotionWorkspace(objectRoot),
): CenterOfMassResult {
  const out = ws.com;
  const w = profile.massWeights;
  const accum = out.worldPos.set(0, 0, 0);
  let totalW = 0;
  let segments = 0;

  const push = (a: string, b: string | null, mass: number, yOff = 0) => {
    const added = addWeightedSegment(rig, a, b, mass, accum, ws, yOff);
    if (added > 0) {
      totalW += added;
      segments++;
    }
  };

  push('Hips', 'Spine', w.pelvis);
  push('Spine', 'Chest', w.spine);
  push('Chest', 'Neck', w.chest);
  push('Head', null, w.head, 0.155 * profile.proportions.headScale);

  push('LeftUpperArm', 'LeftForearm', w.upperArm);
  push('LeftForearm', 'LeftHand', w.forearm);
  push('LeftHand', null, w.hand);
  push('RightUpperArm', 'RightForearm', w.upperArm);
  push('RightForearm', 'RightHand', w.forearm);
  push('RightHand', null, w.hand);

  push('LeftUpperLeg', 'LeftLowerLeg', w.thigh);
  push('LeftLowerLeg', 'LeftFoot', w.lowerLeg);
  push('LeftFoot', null, w.foot);
  push('RightUpperLeg', 'RightLowerLeg', w.thigh);
  push('RightLowerLeg', 'RightFoot', w.lowerLeg);
  push('RightFoot', null, w.foot);

  if (totalW > 1e-6) {
    accum.divideScalar(totalW);
  } else {
    objectRoot.getWorldPosition(accum);
  }

  ws.invRootWorld.copy(objectRoot.matrixWorld).invert();
  out.rootLocalPos.copy(accum).applyMatrix4(ws.invRootWorld);
  out.totalMass = totalW;
  out.segmentCount = segments;
  out.lateralOffsetX = out.rootLocalPos.x;
  out.sagittalOffsetZ = out.rootLocalPos.z;
  return out;
}

/**
 * Computes the lowest world-space sole point & weighted contact center for one foot
 * using its cached Foot-bone local contact points (zero per-frame mesh skinning).
 */
function evaluateFootWorldSole(
  footBone: THREE.Bone | undefined,
  cache: FootSoleCache,
  outContactWorld: THREE.Vector3,
  tmpWorld: THREE.Vector3,
): number {
  if (!footBone || cache.localContactPoints.length === 0) {
    if (footBone) {
      footBone.getWorldPosition(outContactWorld);
      return outContactWorld.y;
    }
    outContactWorld.set(0, 0, 0);
    return 0;
  }

  const pts = cache.localContactPoints;
  const mat = footBone.matrixWorld;
  let minY = Infinity;
  let weightedX = 0;
  let weightedY = 0;
  let weightedZ = 0;
  let wSum = 0;

  for (let i = 0; i < pts.length; i++) {
    tmpWorld.copy(pts[i]).applyMatrix4(mat);
    if (tmpWorld.y < minY) minY = tmpWorld.y;
  }

  // Average points within 2.5 cm of lowest sole point to track flat-foot vs heel/toe center
  const band = minY + 0.025;
  for (let i = 0; i < pts.length; i++) {
    tmpWorld.copy(pts[i]).applyMatrix4(mat);
    if (tmpWorld.y <= band) {
      const w = 1 - Math.max(0, (tmpWorld.y - minY) / 0.025);
      const ww = w * w + 0.05;
      weightedX += tmpWorld.x * ww;
      weightedY += tmpWorld.y * ww;
      weightedZ += tmpWorld.z * ww;
      wSum += ww;
    }
  }

  if (wSum > 1e-6) {
    outContactWorld.set(weightedX / wSum, weightedY / wSum, weightedZ / wSum);
  } else {
    tmpWorld.copy(pts[0]).applyMatrix4(mat);
    outContactWorld.copy(tmpWorld);
  }
  return minY;
}

/**
 * Evaluates world-space foot clearance, active support foot, smooth support weights,
 * safe airborne state, and vertical grounding correction relative to `groundY`.
 */
export function evaluateFootGrounding(
  objectRoot: THREE.Object3D,
  rig: InspectedRig,
  profile: SecondaryMotionProfile,
  config: Partial<SecondaryMotionConfig> = {},
  groundY = 0,
  isAirborneHint?: boolean,
  ws: SecondaryMotionWorkspace = getSecondaryMotionWorkspace(objectRoot),
): FootGroundingInfo {
  const cfg = { ...DEFAULT_SECONDARY_MOTION_CONFIG, ...config };
  const out = ws.grounding;
  const s = profile.scaleFactor;
  const contactBand = Math.max(0.008, cfg.contactBand * s);
  const airborneThresh = Math.max(contactBand, cfg.airborneThreshold * s);
  const maxLift = Math.max(0, cfg.maxGroundingLift * s);
  const maxDrop = Math.max(0, cfg.maxGroundingDrop * s);

  const leftFootBone = rig.boneMap.get('LeftFoot');
  const rightFootBone = rig.boneMap.get('RightFoot');

  const leftSoleMinY = evaluateFootWorldSole(
    leftFootBone,
    profile.footSoles.left,
    ws.tmpLeftContact,
    ws.tmpWorld,
  );
  const rightSoleMinY = evaluateFootWorldSole(
    rightFootBone,
    profile.footSoles.right,
    ws.tmpRightContact,
    ws.tmpWorld,
  );

  const lowestSoleY = Math.min(leftSoleMinY, rightSoleMinY);
  const leftClearance = leftSoleMinY - groundY;
  const rightClearance = rightSoleMinY - groundY;
  const minClearance = lowestSoleY - groundY;

  const hasPenetration = minClearance < -0.001;
  const penetrationDepth = hasPenetration ? -minClearance : 0;

  const isAirborne =
    isAirborneHint === true ||
    (!hasPenetration && isAirborneHint !== false && minClearance > airborneThresh);

  // Smooth ground contact weights in [0..1]
  const rawLeft = isAirborne ? 0 : clamp(1 - Math.max(0, leftClearance) / contactBand, 0, 1);
  const rawRight = isAirborne ? 0 : clamp(1 - Math.max(0, rightClearance) / contactBand, 0, 1);
  const leftGrounded = !isAirborne && leftClearance <= contactBand * 0.7;
  const rightGrounded = !isAirborne && rightClearance <= contactBand * 0.7;

  let weightL = 0.5;
  let weightR = 0.5;
  let supportFoot: SupportFootId = 'both';

  if (isAirborne) {
    weightL = 0;
    weightR = 0;
    supportFoot = 'none';
    out.supportCenterWorld
      .addVectors(ws.tmpLeftContact, ws.tmpRightContact)
      .multiplyScalar(0.5);
  } else {
    const sum = rawLeft + rawRight;
    if (sum > 1e-4) {
      weightL = rawLeft / sum;
      weightR = rawRight / sum;
    } else {
      // Both feet slightly above contactBand but below airborneThresh: favor lower foot smoothly
      const diff = rightSoleMinY - leftSoleMinY; // > 0 means left is lower
      weightL = clamp(0.5 + diff / (contactBand * 1.5), 0, 1);
      weightR = 1 - weightL;
    }

    if (weightL >= 0.78) supportFoot = 'left';
    else if (weightR >= 0.78) supportFoot = 'right';
    else supportFoot = 'both';

    out.supportCenterWorld
      .set(0, 0, 0)
      .addScaledVector(ws.tmpLeftContact, weightL)
      .addScaledVector(ws.tmpRightContact, weightR);
  }

  ws.invRootWorld.copy(objectRoot.matrixWorld).invert();
  out.supportCenterLocal.copy(out.supportCenterWorld).applyMatrix4(ws.invRootWorld);

  // Recommended vertical root-space adjustment
  let deltaY = 0;
  if (cfg.enabled && cfg.groundingEnabled) {
    if (hasPenetration) {
      // Always protect against ground penetration — even if caller thought pose was airborne
      deltaY = clamp(penetrationDepth, 0, maxLift) * cfg.groundingStrength;
    } else if (!isAirborne && minClearance > 0.001) {
      // Settle slightly hovering grounded stances cleanly onto floor without affecting jumps
      deltaY = -clamp(minClearance, 0, maxDrop) * cfg.groundingStrength;
    }
  }

  out.groundY = groundY;
  out.leftSoleMinY = leftSoleMinY;
  out.rightSoleMinY = rightSoleMinY;
  out.lowestSoleY = lowestSoleY;
  out.leftClearance = leftClearance;
  out.rightClearance = rightClearance;
  out.leftGrounded = leftGrounded;
  out.rightGrounded = rightGrounded;
  out.isAirborne = isAirborne;
  out.supportFoot = supportFoot;
  out.supportWeightLeft = weightL;
  out.supportWeightRight = weightR;
  out.recommendedDeltaY = deltaY;
  out.hasPenetration = hasPenetration;
  out.penetrationDepth = penetrationDepth;
  return out;
}

/**
 * Computes full non-destructive balance and grounding recommendations for the current pose.
 * Does NOT mutate any bones or transforms (read-only analysis for Stage A).
 */
export function computeBalanceCorrection(
  objectRoot: THREE.Object3D,
  rig: InspectedRig,
  profile: SecondaryMotionProfile,
  config: Partial<SecondaryMotionConfig> = {},
  groundY = 0,
  isAirborneHint?: boolean,
  ws: SecondaryMotionWorkspace = getSecondaryMotionWorkspace(objectRoot),
): BalanceCorrectionResult {
  const cfg = { ...DEFAULT_SECONDARY_MOTION_CONFIG, ...config };
  objectRoot.updateMatrixWorld(true);

  const com = computeCenterOfMass(objectRoot, rig, profile, ws);
  const grounding = evaluateFootGrounding(objectRoot, rig, profile, cfg, groundY, isAirborneHint, ws);
  const out = ws.balance;

  const errorX = com.rootLocalPos.x - grounding.supportCenterLocal.x;
  const errorZ = com.rootLocalPos.z - grounding.supportCenterLocal.z;
  out.supportErrorX = errorX;
  out.supportErrorZ = errorZ;
  out.hipsOffsetDelta.set(0, 0, 0);
  out.pelvisRollRad = 0;
  out.clamped = false;

  if (!cfg.enabled) {
    out.applied = false;
    return out;
  }

  let applied = false;
  const s = profile.scaleFactor;

  if (cfg.groundingEnabled && Math.abs(grounding.recommendedDeltaY) > 1e-5) {
    out.hipsOffsetDelta.y = grounding.recommendedDeltaY;
    if (
      Math.abs(grounding.recommendedDeltaY) >=
      (grounding.recommendedDeltaY > 0 ? cfg.maxGroundingLift * s : cfg.maxGroundingDrop * s) - 1e-5
    ) {
      out.clamped = true;
    }
    applied = true;
  }

  if (cfg.balanceEnabled && !grounding.isAirborne && cfg.balanceStrength > 1e-4) {
    const maxX = Math.max(0, cfg.maxHipsShiftX * s);
    const maxZ = Math.max(0, cfg.maxHipsShiftZ * s);

    // Shift hips subtly toward support foot center (positive X = Left, negative X = Right)
    const desiredX = -errorX * 0.45 * cfg.balanceStrength;
    const desiredZ = -errorZ * 0.25 * cfg.balanceStrength;
    const clampedX = clamp(desiredX, -maxX, maxX);
    const clampedZ = clamp(desiredZ, -maxZ, maxZ);

    if (Math.abs(clampedX - desiredX) > 1e-6 || Math.abs(clampedZ - desiredZ) > 1e-6) {
      out.clamped = true;
    }

    out.hipsOffsetDelta.x = clampedX;
    out.hipsOffsetDelta.z = clampedZ;

    // Gentle pelvis counter-roll toward stance leg (around local +Z)
    const supportBias = grounding.supportWeightLeft - grounding.supportWeightRight; // +1 Left, -1 Right
    out.pelvisRollRad = supportBias * 0.045 * cfg.balanceStrength;
    applied = true;
  }

  out.applied = applied;
  return out;
}
