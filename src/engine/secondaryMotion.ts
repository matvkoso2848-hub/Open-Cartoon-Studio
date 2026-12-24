import * as THREE from 'three';
import {
  CharacterProportions,
  SecondaryMotionPresetId,
  SecondaryMotionSettings,
} from '../types/studio';
import { cloneCharacterProportions } from './characterProportions';
import type { InspectedRig } from './rigInspector';

import type { PhysicsSolverState } from './characterPhysics';

/**
 * Open Cartoon Studio — V0.9 Stage A & Stage B:
 * Balance, Grounding, Gravity, Inertia & Secondary Motion Solver.
 *
 * Conventions (matching V0.7.6 / V0.8):
 *   +Y = up
 *   +Z = character front
 *   -Z = character back
 *   +X = character anatomical LEFT
 *   -X = character anatomical RIGHT
 *
 * Stage A:
 *   - Proportion-aware Center of Mass (CoM) estimation
 *   - Cached foot-sole contact points in Foot-bone local space (zero per-frame skinning)
 *   - Support-foot identification and smooth left/right support weighting
 *   - Analytical ground-plane clearance & safe airborne pose detection
 *   - Non-destructive balance & grounding correction calculations
 *
 * Stage B:
 *   - Fixed-timestep, unconditionally stable implicit-Euler spring solver
 *   - Hierarchical parent-to-child velocity/acceleration lag & follow-through
 *   - Elevation-attenuated controlled gravity bias (never pulls down raised/waving arms)
 *   - Subtle gesture-aware finger relaxation lag
 *   - Reuses PhysicsSolverState architecture (zero edits to characterPhysics.ts)
 *   - Deterministic forward playback + idempotent same-time eval + bounded scrub pre-roll
 *   - Zero per-frame heap allocations in the hot loop
 *
 * Not yet integrated into SceneController (Stage C).
 */

export type SupportFootId = 'left' | 'right' | 'both' | 'none';

export type SecondaryMotionMode = 'play' | 'scrub' | 'reset' | 'step';

export type SecondaryRegionKey = 'torso' | 'head' | 'shoulders' | 'arms' | 'hands';

export interface SecondaryRegionWeights {
  /** Spine & Chest lag/follow-through scale [0..1] */
  torso: number;
  /** Neck & Head lag/follow-through scale [0..1] */
  head: number;
  /** Left/Right Shoulder shrug lag scale [0..1] */
  shoulders: number;
  /** Left/Right UpperArm & Forearm lag/gravity scale [0..1] */
  arms: number;
  /** Left/Right Hand wrist lag/gravity scale [0..1] */
  hands: number;
}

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

  // --- Stage B dynamics controls ---
  /** Enable subtle elevation-attenuated gravity droop on hanging limbs/head */
  gravityEnabled: boolean;
  /** Gravity bias strength [0..1] */
  gravityStrength: number;
  /** Enable root/hips linear acceleration inertial lag */
  inertiaEnabled: boolean;
  /** Inertia strength [0..1] */
  inertiaStrength: number;
  /** Enable hierarchical rotational follow-through & secondary spring motion */
  secondaryEnabled: boolean;
  /** Secondary motion strength [0..1] */
  secondaryStrength: number;
  /** Enable subtle gesture-aware proximal finger relaxation */
  fingerRelaxEnabled: boolean;
  /** Finger relaxation strength [0..1] */
  fingerRelaxStrength: number;
  /** Per-region intensity multipliers [0..1] */
  regionWeights: SecondaryRegionWeights;
  /** Fixed simulation substep in seconds (default 1/60s) */
  fixedStepSec: number;
  /** Maximum accepted frame delta before treating as a jump/reset (seconds) */
  maxDeltaTimeSec: number;
  /** Safety cap on fixed substeps executed per call */
  maxSubsteps: number;
  /** Deterministic pre-roll substeps executed on scrub/reverse/jump when poseEvaluator is supplied */
  scrubPrerollSteps: number;
  /** Maximum accepted linear acceleration magnitude (m/s²) to guard against teleports */
  maxAccelMagnitude: number;
  /** Maximum angular speed of any secondary spring (rad/s) */
  maxAngularSpeedRad: number;
}

export const DEFAULT_SECONDARY_REGION_WEIGHTS: Readonly<SecondaryRegionWeights> = Object.freeze({
  torso: 0.55,
  head: 0.75,
  shoulders: 0.50,
  arms: 0.75,
  hands: 0.85,
});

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

  // Stage B subtle natural defaults
  gravityEnabled: true,
  gravityStrength: 0.30,
  inertiaEnabled: true,
  inertiaStrength: 0.45,
  secondaryEnabled: true,
  secondaryStrength: 0.55,
  fingerRelaxEnabled: true,
  fingerRelaxStrength: 0.25,
  regionWeights: DEFAULT_SECONDARY_REGION_WEIGHTS,
  fixedStepSec: 1 / 60,
  maxDeltaTimeSec: 0.1,
  maxSubsteps: 8,
  scrubPrerollSteps: 24,
  maxAccelMagnitude: 18,
  maxAngularSpeedRad: 14,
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

// ============================================================================
// Stage B — Deterministic Gravity, Inertia & Hierarchical Secondary Motion
// ============================================================================

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const WORLD_DOWN_X = 0;
const WORLD_DOWN_Y = -1;
const WORLD_DOWN_Z = 0;
const WORLD_UP_Y = 1;

export interface SecondaryBoneSpec {
  readonly boneName: string;
  readonly region: SecondaryRegionKey;
  readonly parentName: string | null;
  readonly side: -1 | 0 | 1;
  /** Longitudinal bone axis in bone-local space (matches humanoidRig.ts rest hierarchy) */
  readonly restAxisX: number;
  readonly restAxisY: number;
  readonly restAxisZ: number;
  /** Spring natural angular frequency (rad/s). Lower values trail further behind parent. */
  readonly omega: number;
  /** Spring damping ratio. 0.80–1.0 = organic settle without rubbery oscillation. */
  readonly zeta: number;
  /** Hard maximum angular offset magnitude (degrees) */
  readonly maxAngleDeg: number;
  /** Gain for linear hips-acceleration inertial torque */
  readonly inertiaGain: number;
  /** Gain for authored rotational velocity follow-through lag */
  readonly secondaryGain: number;
  /** Fraction of parent bone's local rotational impulse cascaded into this bone */
  readonly parentCascade: number;
  /** Maximum subtle gravity droop bias (degrees) at gravityStrength = 1.0 */
  readonly gravityDeg: number;
  /** Gravity axis mode: 'hang' for downward limbs, 'shoulder' for horizontal clavicles, 'upright' for head */
  readonly gravityMode: 'none' | 'hang' | 'shoulder' | 'upright';
}

/**
 * Strictly symmetric V0.7.6 secondary-motion chain covering torso, head, shoulders,
 * upper arms, forearms, and hands.
 * Staggered natural frequencies produce natural parent-to-child wave lag:
 *   Spine (14) -> Chest (11.5) -> Neck (13) -> Head (9.5)
 *   Shoulder (15) -> UpperArm (12) -> Forearm (9.8) -> Hand (8.2)
 */
export const SECONDARY_BONE_SPECS: readonly SecondaryBoneSpec[] = Object.freeze([
  {
    boneName: 'Spine',
    region: 'torso',
    parentName: null,
    side: 0,
    restAxisX: 0,
    restAxisY: 1,
    restAxisZ: 0,
    omega: 14.0,
    zeta: 0.98,
    maxAngleDeg: 5.0,
    inertiaGain: 0.022,
    secondaryGain: 0.14,
    parentCascade: 0.0,
    gravityDeg: 0.0,
    gravityMode: 'none',
  },
  {
    boneName: 'Chest',
    region: 'torso',
    parentName: 'Spine',
    side: 0,
    restAxisX: 0,
    restAxisY: 1,
    restAxisZ: 0,
    omega: 11.5,
    zeta: 0.92,
    maxAngleDeg: 6.0,
    inertiaGain: 0.030,
    secondaryGain: 0.18,
    parentCascade: 0.30,
    gravityDeg: 0.0,
    gravityMode: 'none',
  },
  {
    boneName: 'Neck',
    region: 'head',
    parentName: 'Chest',
    side: 0,
    restAxisX: 0,
    restAxisY: 1,
    restAxisZ: 0,
    omega: 13.0,
    zeta: 0.94,
    maxAngleDeg: 5.5,
    inertiaGain: 0.028,
    secondaryGain: 0.18,
    parentCascade: 0.42,
    gravityDeg: 0.0,
    gravityMode: 'none',
  },
  {
    boneName: 'Head',
    region: 'head',
    parentName: 'Neck',
    side: 0,
    restAxisX: 0,
    restAxisY: 1,
    restAxisZ: 0,
    omega: 9.5,
    zeta: 0.84,
    maxAngleDeg: 8.5,
    inertiaGain: 0.042,
    secondaryGain: 0.30,
    parentCascade: 0.55,
    gravityDeg: 2.0,
    gravityMode: 'upright',
  },
  {
    boneName: 'LeftShoulder',
    region: 'shoulders',
    parentName: 'Chest',
    side: 1,
    restAxisX: 1,
    restAxisY: 0,
    restAxisZ: 0,
    omega: 15.0,
    zeta: 0.95,
    maxAngleDeg: 4.5,
    inertiaGain: 0.026,
    secondaryGain: 0.15,
    parentCascade: 0.26,
    gravityDeg: 2.2,
    gravityMode: 'shoulder',
  },
  {
    boneName: 'RightShoulder',
    region: 'shoulders',
    parentName: 'Chest',
    side: -1,
    restAxisX: -1,
    restAxisY: 0,
    restAxisZ: 0,
    omega: 15.0,
    zeta: 0.95,
    maxAngleDeg: 4.5,
    inertiaGain: 0.026,
    secondaryGain: 0.15,
    parentCascade: 0.26,
    gravityDeg: 2.2,
    gravityMode: 'shoulder',
  },
  {
    boneName: 'LeftUpperArm',
    region: 'arms',
    parentName: 'LeftShoulder',
    side: 1,
    restAxisX: 0,
    restAxisY: -1,
    restAxisZ: 0,
    omega: 12.0,
    zeta: 0.90,
    maxAngleDeg: 7.5,
    inertiaGain: 0.036,
    secondaryGain: 0.20,
    parentCascade: 0.28,
    gravityDeg: 4.2,
    gravityMode: 'hang',
  },
  {
    boneName: 'RightUpperArm',
    region: 'arms',
    parentName: 'RightShoulder',
    side: -1,
    restAxisX: 0,
    restAxisY: -1,
    restAxisZ: 0,
    omega: 12.0,
    zeta: 0.90,
    maxAngleDeg: 7.5,
    inertiaGain: 0.036,
    secondaryGain: 0.20,
    parentCascade: 0.28,
    gravityDeg: 4.2,
    gravityMode: 'hang',
  },
  {
    boneName: 'LeftForearm',
    region: 'arms',
    parentName: 'LeftUpperArm',
    side: 1,
    restAxisX: 0,
    restAxisY: -1,
    restAxisZ: 0,
    omega: 9.8,
    zeta: 0.85,
    maxAngleDeg: 9.5,
    inertiaGain: 0.046,
    secondaryGain: 0.25,
    parentCascade: 0.34,
    gravityDeg: 5.0,
    gravityMode: 'hang',
  },
  {
    boneName: 'RightForearm',
    region: 'arms',
    parentName: 'RightUpperArm',
    side: -1,
    restAxisX: 0,
    restAxisY: -1,
    restAxisZ: 0,
    omega: 9.8,
    zeta: 0.85,
    maxAngleDeg: 9.5,
    inertiaGain: 0.046,
    secondaryGain: 0.25,
    parentCascade: 0.34,
    gravityDeg: 5.0,
    gravityMode: 'hang',
  },
  {
    boneName: 'LeftHand',
    region: 'hands',
    parentName: 'LeftForearm',
    side: 1,
    restAxisX: 0,
    restAxisY: -1,
    restAxisZ: 0,
    omega: 8.2,
    zeta: 0.80,
    maxAngleDeg: 11.5,
    inertiaGain: 0.056,
    secondaryGain: 0.30,
    parentCascade: 0.38,
    gravityDeg: 5.5,
    gravityMode: 'hang',
  },
  {
    boneName: 'RightHand',
    region: 'hands',
    parentName: 'RightForearm',
    side: -1,
    restAxisX: 0,
    restAxisY: -1,
    restAxisZ: 0,
    omega: 8.2,
    zeta: 0.80,
    maxAngleDeg: 11.5,
    inertiaGain: 0.056,
    secondaryGain: 0.30,
    parentCascade: 0.38,
    gravityDeg: 5.5,
    gravityMode: 'hang',
  },
]);

interface SecondaryFingerSpec {
  readonly boneName: string;
  readonly handBoneName: 'LeftHand' | 'RightHand';
  readonly side: -1 | 1;
  /** Subtle relaxed curl (rad) inward toward palm (-side around local +Z) */
  readonly relaxedCurlRad: number;
  readonly restRotZ: number;
}

const SECONDARY_FINGER_SPECS: readonly SecondaryFingerSpec[] = Object.freeze([
  { boneName: 'LeftIndex1', handBoneName: 'LeftHand', side: 1, relaxedCurlRad: 0.075, restRotZ: 0.04 },
  { boneName: 'LeftMiddle1', handBoneName: 'LeftHand', side: 1, relaxedCurlRad: 0.095, restRotZ: 0.0 },
  { boneName: 'LeftRing1', handBoneName: 'LeftHand', side: 1, relaxedCurlRad: 0.115, restRotZ: -0.03 },
  { boneName: 'LeftPinky1', handBoneName: 'LeftHand', side: 1, relaxedCurlRad: 0.135, restRotZ: -0.06 },
  { boneName: 'RightIndex1', handBoneName: 'RightHand', side: -1, relaxedCurlRad: 0.075, restRotZ: -0.04 },
  { boneName: 'RightMiddle1', handBoneName: 'RightHand', side: -1, relaxedCurlRad: 0.095, restRotZ: 0.0 },
  { boneName: 'RightRing1', handBoneName: 'RightHand', side: -1, relaxedCurlRad: 0.115, restRotZ: 0.03 },
  { boneName: 'RightPinky1', handBoneName: 'RightHand', side: -1, relaxedCurlRad: 0.135, restRotZ: 0.06 },
]);

export interface SecondaryBoneSpringState {
  readonly boneName: string;
  /** Current rotational offset vector (axis * angle radians) in bone-local space */
  offset: THREE.Vector3;
  /** Angular velocity of the spring offset (rad/s) in bone-local space */
  velocity: THREE.Vector3;
  /** Authored (pre-secondary) local quaternion from previous substep */
  prevAuthoredQuat: THREE.Quaternion;
  /** Authored (pre-secondary) local quaternion captured for current frame */
  authoredQuat: THREE.Quaternion;
  /** Last quaternion written to bone after applying offset (for idempotency) */
  lastAppliedQuat: THREE.Quaternion;
  /** Last local rotational impulse vector (axis * angle rad) passed to children */
  lastImpulseLocal: THREE.Vector3;
  /** Resulting offset quaternion stored in physics.previousCorrections */
  offsetQuat: THREE.Quaternion;
  /** Whether prevAuthoredQuat holds a valid sample */
  initialized: boolean;
}

/**
 * Per-character temporal state for Stage B secondary motion.
 * Reuses the V0.8 `PhysicsSolverState` interface directly without modifying characterPhysics.ts.
 */
export interface SecondaryMotionState {
  /** V0.8-compatible PhysicsSolverState updated in-place (zero per-frame Map allocs) */
  physics: PhysicsSolverState;
  prevHipsWorldPos: THREE.Vector3;
  prevHipsWorldVel: THREE.Vector3;
  hipsAccelWorld: THREE.Vector3;
  accumulatorSec: number;
  initialized: boolean;
  totalSubsteps: number;
  hasAppliedAtCurrentTime: boolean;
  readonly bones: SecondaryBoneSpringState[];
  readonly boneIndexByName: Map<string, number>;
  /** Proximal finger curl offsets (radians around local Z, inward = -side * angle) */
  readonly fingerOffsets: Float64Array;
  readonly fingerVelocities: Float64Array;
  readonly fingerLastAppliedZ: Float64Array;
  readonly fingerAuthoredZ: Float64Array;
  /** Cached elevation attenuation [0..1] for each bone (diagnostic & finger gating) */
  readonly gravityAttenuations: Float64Array;
  /** Last max spring angle (degrees) across all active bones */
  lastMaxOffsetDeg: number;
  /** Last executed substeps count */
  lastSubstepCount: number;
  /** True when the last call executed a deterministic scrub/seek pre-roll */
  lastUsedPreroll: boolean;
}

export interface SecondaryMotionOptions {
  /** Current timeline/simulation timestamp in seconds */
  timeSec: number;
  /** Execution mode: 'play' (default), 'scrub' (deterministic reset + pre-roll), 'reset' */
  mode?: SecondaryMotionMode;
  /**
   * Optional callback that poses the character at an arbitrary sample timestamp.
   * When provided during 'scrub', reverse playback, loop wrap, or large jumps,
   * the solver executes a bounded deterministic fixed-step pre-roll so arriving at
   * any timestamp yields the exact same pose regardless of seek history.
   */
  poseEvaluator?: (sampleTimeSec: number) => void;
  /** If true (default), writes computed non-destructive offsets onto live THREE.Bones */
  applyToBones?: boolean;
  /** Optional explicit grounded flags mirrored into PhysicsSolverState */
  groundedLeft?: boolean;
  groundedRight?: boolean;
}

export interface SecondaryMotionResult {
  applied: boolean;
  substeps: number;
  usedPreroll: boolean;
  maxOffsetDeg: number;
  hipsAccelMagnitude: number;
  activeBoneCount: number;
  fingerRelaxApplied: boolean;
  /** Reused zero-alloc diagnostics snapshot of per-bone offset angles (degrees) */
  boneOffsetDeg: Float64Array;
}

interface SecondaryDynamicsScratch {
  tmpQ1: THREE.Quaternion;
  tmpQ2: THREE.Quaternion;
  tmpInvParentW: THREE.Quaternion;
  tmpInvBoneW: THREE.Quaternion;
  tmpDeltaQ: THREE.Quaternion;
  tmpAxis: THREE.Vector3;
  tmpDirW: THREE.Vector3;
  tmpCrossW: THREE.Vector3;
  tmpCrossL: THREE.Vector3;
  tmpTarget: THREE.Vector3;
  tmpCascade: THREE.Vector3;
  tmpKick: THREE.Vector3;
  tmpHipsW: THREE.Vector3;
  tmpVelW: THREE.Vector3;
  tmpAccelW: THREE.Vector3;
  tmpFingerQ: THREE.Quaternion;
  boneWorldQuats: THREE.Quaternion[];
  boneAuthoredWorldQuats: THREE.Quaternion[];
  boneParents: Array<THREE.Object3D | null>;
  resolvedBones: Array<THREE.Bone | null>;
  resolvedFingers: Array<THREE.Bone | null>;
  resolvedHands: Array<THREE.Bone | null>;
  boneOffsetDeg: Float64Array;
  result: SecondaryMotionResult;
}

const dynamicsScratchCache = new WeakMap<THREE.Object3D, SecondaryDynamicsScratch>();

function createDynamicsScratch(): SecondaryDynamicsScratch {
  const n = SECONDARY_BONE_SPECS.length;
  const boneWorldQuats: THREE.Quaternion[] = [];
  const boneAuthoredWorldQuats: THREE.Quaternion[] = [];
  for (let i = 0; i < n; i++) {
    boneWorldQuats.push(new THREE.Quaternion());
    boneAuthoredWorldQuats.push(new THREE.Quaternion());
  }
  const boneOffsetDeg = new Float64Array(n);
  return {
    tmpQ1: new THREE.Quaternion(),
    tmpQ2: new THREE.Quaternion(),
    tmpInvParentW: new THREE.Quaternion(),
    tmpInvBoneW: new THREE.Quaternion(),
    tmpDeltaQ: new THREE.Quaternion(),
    tmpAxis: new THREE.Vector3(),
    tmpDirW: new THREE.Vector3(),
    tmpCrossW: new THREE.Vector3(),
    tmpCrossL: new THREE.Vector3(),
    tmpTarget: new THREE.Vector3(),
    tmpCascade: new THREE.Vector3(),
    tmpKick: new THREE.Vector3(),
    tmpHipsW: new THREE.Vector3(),
    tmpVelW: new THREE.Vector3(),
    tmpAccelW: new THREE.Vector3(),
    tmpFingerQ: new THREE.Quaternion(),
    boneWorldQuats,
    boneAuthoredWorldQuats,
    boneParents: new Array(n).fill(null),
    resolvedBones: new Array(n).fill(null),
    resolvedFingers: new Array(SECONDARY_FINGER_SPECS.length).fill(null),
    resolvedHands: new Array(SECONDARY_FINGER_SPECS.length).fill(null),
    boneOffsetDeg,
    result: {
      applied: false,
      substeps: 0,
      usedPreroll: false,
      maxOffsetDeg: 0,
      hipsAccelMagnitude: 0,
      activeBoneCount: 0,
      fingerRelaxApplied: false,
      boneOffsetDeg,
    },
  };
}

function getDynamicsScratch(objectRoot: THREE.Object3D): SecondaryDynamicsScratch {
  let sc = dynamicsScratchCache.get(objectRoot);
  if (!sc) {
    sc = createDynamicsScratch();
    dynamicsScratchCache.set(objectRoot, sc);
  }
  return sc;
}

/**
 * Allocates a reusable per-character SecondaryMotionState wrapping a V0.8-compatible
 * PhysicsSolverState. All Maps and typed arrays are pre-populated once for zero per-frame allocations.
 */
export function createSecondaryMotionState(): SecondaryMotionState {
  const previousCorrections = new Map<string, THREE.Quaternion>();
  const angularVelocities = new Map<string, THREE.Vector3>();
  const boneIndexByName = new Map<string, number>();
  const bones: SecondaryBoneSpringState[] = [];

  for (let i = 0; i < SECONDARY_BONE_SPECS.length; i++) {
    const spec = SECONDARY_BONE_SPECS[i];
    const offset = new THREE.Vector3();
    const velocity = new THREE.Vector3();
    const offsetQuat = new THREE.Quaternion();
    previousCorrections.set(spec.boneName, offsetQuat);
    angularVelocities.set(spec.boneName, velocity);
    boneIndexByName.set(spec.boneName, i);
    bones.push({
      boneName: spec.boneName,
      offset,
      velocity,
      prevAuthoredQuat: new THREE.Quaternion(),
      authoredQuat: new THREE.Quaternion(),
      lastAppliedQuat: new THREE.Quaternion(),
      lastImpulseLocal: new THREE.Vector3(),
      offsetQuat,
      initialized: false,
    });
  }

  return {
    physics: {
      previousCorrections,
      angularVelocities,
      linearVelocity: new THREE.Vector3(),
      groundedLeft: true,
      groundedRight: true,
      lastTimestampSec: Number.NaN,
    },
    prevHipsWorldPos: new THREE.Vector3(),
    prevHipsWorldVel: new THREE.Vector3(),
    hipsAccelWorld: new THREE.Vector3(),
    accumulatorSec: 0,
    initialized: false,
    totalSubsteps: 0,
    hasAppliedAtCurrentTime: false,
    bones,
    boneIndexByName,
    fingerOffsets: new Float64Array(SECONDARY_FINGER_SPECS.length),
    fingerVelocities: new Float64Array(SECONDARY_FINGER_SPECS.length),
    fingerLastAppliedZ: new Float64Array(SECONDARY_FINGER_SPECS.length),
    fingerAuthoredZ: new Float64Array(SECONDARY_FINGER_SPECS.length),
    gravityAttenuations: new Float64Array(SECONDARY_BONE_SPECS.length),
    lastMaxOffsetDeg: 0,
    lastSubstepCount: 0,
    lastUsedPreroll: false,
  };
}

/**
 * Zero-allocation copy of a SecondaryMotionState into a pre-allocated checkpoint slot
 * (or back out of a checkpoint slot) for exact deterministic timeline seeking.
 */
export function copySecondaryMotionState(
  dst: SecondaryMotionState,
  src: SecondaryMotionState,
): void {
  dst.physics.linearVelocity.copy(src.physics.linearVelocity);
  dst.physics.groundedLeft = src.physics.groundedLeft;
  dst.physics.groundedRight = src.physics.groundedRight;
  dst.physics.lastTimestampSec = src.physics.lastTimestampSec;
  dst.prevHipsWorldPos.copy(src.prevHipsWorldPos);
  dst.prevHipsWorldVel.copy(src.prevHipsWorldVel);
  dst.hipsAccelWorld.copy(src.hipsAccelWorld);
  dst.accumulatorSec = src.accumulatorSec;
  dst.initialized = src.initialized;
  dst.totalSubsteps = src.totalSubsteps;
  dst.hasAppliedAtCurrentTime = src.hasAppliedAtCurrentTime;
  dst.lastMaxOffsetDeg = src.lastMaxOffsetDeg;
  dst.lastSubstepCount = src.lastSubstepCount;
  dst.lastUsedPreroll = src.lastUsedPreroll;
  dst.fingerOffsets.set(src.fingerOffsets);
  dst.fingerVelocities.set(src.fingerVelocities);
  dst.fingerLastAppliedZ.set(src.fingerLastAppliedZ);
  dst.fingerAuthoredZ.set(src.fingerAuthoredZ);
  dst.gravityAttenuations.set(src.gravityAttenuations);

  for (let i = 0; i < src.bones.length; i++) {
    const sb = src.bones[i];
    const db = dst.bones[i];
    db.offset.copy(sb.offset);
    db.velocity.copy(sb.velocity);
    db.prevAuthoredQuat.copy(sb.prevAuthoredQuat);
    db.authoredQuat.copy(sb.authoredQuat);
    db.lastAppliedQuat.copy(sb.lastAppliedQuat);
    db.lastImpulseLocal.copy(sb.lastImpulseLocal);
    db.offsetQuat.copy(sb.offsetQuat);
    db.initialized = sb.initialized;
  }
}

/**
 * Resets all dynamic offsets, velocities, and history to clean deterministic rest.
 */
export function resetSecondaryMotionState(
  state: SecondaryMotionState,
  preserveAuthored = false,
): void {
  state.physics.linearVelocity.set(0, 0, 0);
  state.physics.lastTimestampSec = Number.NaN;
  state.prevHipsWorldPos.set(0, 0, 0);
  state.prevHipsWorldVel.set(0, 0, 0);
  state.hipsAccelWorld.set(0, 0, 0);
  state.accumulatorSec = 0;
  state.initialized = false;
  state.totalSubsteps = 0;
  state.hasAppliedAtCurrentTime = false;
  state.lastMaxOffsetDeg = 0;
  state.lastSubstepCount = 0;
  state.lastUsedPreroll = false;
  state.fingerOffsets.fill(0);
  state.fingerVelocities.fill(0);
  state.fingerLastAppliedZ.fill(0);
  if (!preserveAuthored) state.fingerAuthoredZ.fill(0);
  state.gravityAttenuations.fill(0);

  for (let i = 0; i < state.bones.length; i++) {
    const b = state.bones[i];
    b.offset.set(0, 0, 0);
    b.velocity.set(0, 0, 0);
    b.prevAuthoredQuat.identity();
    if (!preserveAuthored) b.authoredQuat.identity();
    b.lastAppliedQuat.identity();
    b.lastImpulseLocal.set(0, 0, 0);
    b.offsetQuat.identity();
    b.initialized = false;
  }
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const denom = edge1 - edge0;
  if (Math.abs(denom) < 1e-8) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / denom, 0, 1);
  return t * t * (3 - 2 * t);
}

function resolveRegionWeight(weights: SecondaryRegionWeights, region: SecondaryRegionKey): number {
  switch (region) {
    case 'torso':
      return clamp(weights.torso, 0, 1);
    case 'head':
      return clamp(weights.head, 0, 1);
    case 'shoulders':
      return clamp(weights.shoulders, 0, 1);
    case 'arms':
      return clamp(weights.arms, 0, 1);
    case 'hands':
      return clamp(weights.hands, 0, 1);
  }
}

function mergeConfig(config?: Partial<SecondaryMotionConfig>): SecondaryMotionConfig {
  if (!config) return DEFAULT_SECONDARY_MOTION_CONFIG as SecondaryMotionConfig;
  return {
    ...DEFAULT_SECONDARY_MOTION_CONFIG,
    ...config,
    regionWeights: config.regionWeights
      ? { ...DEFAULT_SECONDARY_REGION_WEIGHTS, ...config.regionWeights }
      : DEFAULT_SECONDARY_REGION_WEIGHTS,
  };
}

/**
 * Converts a small/moderate delta quaternion (shortest arc) into a rotation vector (axis * angle rad).
 * Zero allocations; numerically safe near angle === 0.
 */
function quatDeltaToRotVec(q: THREE.Quaternion, out: THREE.Vector3): void {
  let x = q.x;
  let y = q.y;
  let z = q.z;
  let w = q.w;
  if (w < 0) {
    x = -x;
    y = -y;
    z = -z;
    w = -w;
  }
  const sinHalfSq = x * x + y * y + z * z;
  if (sinHalfSq < 1e-12) {
    out.set(0, 0, 0);
    return;
  }
  const sinHalf = Math.sqrt(sinHalfSq);
  const halfAngle = Math.atan2(sinHalf, clamp(w, -1, 1));
  const scale = (2 * halfAngle) / sinHalf;
  out.set(x * scale, y * scale, z * scale);
}

/**
 * Converts a rotation vector (axis * angle rad) to a unit quaternion.
 * Zero allocations; numerically safe near angle === 0.
 */
function rotVecToQuat(v: THREE.Vector3, out: THREE.Quaternion): void {
  const angleSq = v.x * v.x + v.y * v.y + v.z * v.z;
  if (angleSq < 1e-12) {
    out.identity();
    return;
  }
  const angle = Math.sqrt(angleSq);
  const half = angle * 0.5;
  const s = Math.sin(half) / angle;
  out.set(v.x * s, v.y * s, v.z * s, Math.cos(half));
}

function clampVectorMagnitude(v: THREE.Vector3, maxMag: number): boolean {
  const sq = v.lengthSq();
  if (sq > maxMag * maxMag && sq > 1e-12) {
    v.multiplyScalar(maxMag / Math.sqrt(sq));
    return true;
  }
  return false;
}

function quatsNearlyEqual(a: THREE.Quaternion, b: THREE.Quaternion, eps = 1e-6): boolean {
  const dot = Math.abs(a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w);
  return 1 - dot <= eps;
}

function resolveRigBones(rig: InspectedRig, sc: SecondaryDynamicsScratch): number {
  let count = 0;
  for (let i = 0; i < SECONDARY_BONE_SPECS.length; i++) {
    const bone = rig.boneMap.get(SECONDARY_BONE_SPECS[i].boneName) ?? null;
    sc.resolvedBones[i] = bone;
    sc.boneParents[i] = bone ? bone.parent : null;
    if (bone) count++;
  }
  for (let i = 0; i < SECONDARY_FINGER_SPECS.length; i++) {
    const spec = SECONDARY_FINGER_SPECS[i];
    sc.resolvedFingers[i] = rig.boneMap.get(spec.boneName) ?? null;
    sc.resolvedHands[i] = rig.boneMap.get(spec.handBoneName) ?? null;
  }
  return count;
}

/**
 * Captures the authored (pre-secondary) local quaternion for every tracked bone and finger.
 * If a bone still holds `lastAppliedQuat` (caller did not re-evaluate the pose between calls),
 * preserves the previously captured `authoredQuat` so offsets never compound or drift.
 */
function captureAuthoredPose(
  state: SecondaryMotionState,
  sc: SecondaryDynamicsScratch,
  ignoreLastApplied: boolean,
): void {
  for (let i = 0; i < SECONDARY_BONE_SPECS.length; i++) {
    const bone = sc.resolvedBones[i];
    if (!bone) continue;
    const bs = state.bones[i];
    if (
      !ignoreLastApplied &&
      state.hasAppliedAtCurrentTime &&
      quatsNearlyEqual(bone.quaternion, bs.lastAppliedQuat)
    ) {
      continue;
    }
    bs.authoredQuat.copy(bone.quaternion);
  }
  for (let i = 0; i < SECONDARY_FINGER_SPECS.length; i++) {
    const f = sc.resolvedFingers[i];
    if (!f) continue;
    if (
      !ignoreLastApplied &&
      state.hasAppliedAtCurrentTime &&
      Math.abs(f.rotation.z - state.fingerLastAppliedZ[i]) <= 1e-6
    ) {
      continue;
    }
    state.fingerAuthoredZ[i] = f.rotation.z;
  }
}

/**
 * Builds authored world-space quaternions along the tracked bone hierarchy from `root`
 * without mutating live bone transforms (guarantees gravity/inertia always read the
 * pure authored pose rather than feeding back on our own spring offsets).
 */
function computeAuthoredWorldQuats(
  state: SecondaryMotionState,
  sc: SecondaryDynamicsScratch,
  boneIndexByName: Map<string, number>,
): void {
  for (let i = 0; i < SECONDARY_BONE_SPECS.length; i++) {
    const bone = sc.resolvedBones[i];
    if (!bone) {
      sc.boneAuthoredWorldQuats[i].identity();
      continue;
    }
    const spec = SECONDARY_BONE_SPECS[i];
    const bs = state.bones[i];
    if (spec.parentName !== null) {
      const pIdx = boneIndexByName.get(spec.parentName);
      if (pIdx !== undefined && sc.resolvedBones[pIdx]) {
        sc.boneAuthoredWorldQuats[i]
          .multiplyQuaternions(sc.boneAuthoredWorldQuats[pIdx], bs.authoredQuat)
          .normalize();
        continue;
      }
    }
    if (bone.parent) {
      bone.parent.getWorldQuaternion(sc.tmpQ1);
      sc.boneAuthoredWorldQuats[i].multiplyQuaternions(sc.tmpQ1, bs.authoredQuat).normalize();
    } else {
      sc.boneAuthoredWorldQuats[i].copy(bs.authoredQuat).normalize();
    }
  }
}

/**
 * Executes ONE deterministic fixed-timestep substep of gravity, inertia,
 * hierarchical follow-through springs, and gesture-aware finger relaxation.
 */
function executeFixedSubstep(
  objectRoot: THREE.Object3D,
  rig: InspectedRig,
  state: SecondaryMotionState,
  cfg: SecondaryMotionConfig,
  sc: SecondaryDynamicsScratch,
  h: number,
  sampleScale = 1,
): void {
  const hipsBone = rig.boneMap.get('Hips') ?? objectRoot;
  objectRoot.updateMatrixWorld(true);
  hipsBone.getWorldPosition(sc.tmpHipsW);

  // 1) Update hips/root linear velocity and clamped acceleration
  if (!state.initialized) {
    state.prevHipsWorldPos.copy(sc.tmpHipsW);
    state.prevHipsWorldVel.set(0, 0, 0);
    state.hipsAccelWorld.set(0, 0, 0);
    state.physics.linearVelocity.set(0, 0, 0);
    for (let i = 0; i < SECONDARY_BONE_SPECS.length; i++) {
      const bs = state.bones[i];
      bs.prevAuthoredQuat.copy(bs.authoredQuat);
      bs.lastImpulseLocal.set(0, 0, 0);
    }
    state.initialized = true;
    // Still compute static elevation-attenuated gravity bias below on first sample if desired
  } else {
    const invH = 1 / h;
    sc.tmpVelW.subVectors(sc.tmpHipsW, state.prevHipsWorldPos).multiplyScalar(invH);
    // Reject absurd single-frame teleport spikes before computing acceleration
    if (sc.tmpVelW.lengthSq() > 144) {
      sc.tmpVelW.normalize().multiplyScalar(12);
    }
    sc.tmpAccelW.subVectors(sc.tmpVelW, state.prevHipsWorldVel).multiplyScalar(invH);
    clampVectorMagnitude(sc.tmpAccelW, Math.max(0, cfg.maxAccelMagnitude));
    // Gentle exponential smoothing reduces discrete keyframe quantization jitter
    state.hipsAccelWorld.lerp(sc.tmpAccelW, 0.45);
    state.prevHipsWorldPos.copy(sc.tmpHipsW);
    state.prevHipsWorldVel.copy(sc.tmpVelW);
    state.physics.linearVelocity.copy(sc.tmpVelW);
  }

  computeAuthoredWorldQuats(state, sc, state.boneIndexByName);

  const gStrength = cfg.gravityEnabled ? clamp(cfg.gravityStrength, 0, 1) * sampleScale : 0;
  const iStrength = cfg.inertiaEnabled ? clamp(cfg.inertiaStrength, 0, 1) * sampleScale : 0;
  const sStrength = cfg.secondaryEnabled ? clamp(cfg.secondaryStrength, 0, 1) * sampleScale : 0;
  const maxAngSpeed = Math.max(0.5, cfg.maxAngularSpeedRad);

  let maxOffsetDeg = 0;

  // 2) Step bones in strict topological parent-to-child order
  for (let i = 0; i < SECONDARY_BONE_SPECS.length; i++) {
    const bone = sc.resolvedBones[i];
    if (!bone) {
      sc.boneOffsetDeg[i] = 0;
      state.gravityAttenuations[i] = 0;
      continue;
    }

    const spec = SECONDARY_BONE_SPECS[i];
    const bs = state.bones[i];
    const rWeight = resolveRegionWeight(cfg.regionWeights, spec.region);
    const maxAngleRad = spec.maxAngleDeg * DEG_TO_RAD * Math.max(0.05, rWeight);
    const boneWorldQ = sc.boneAuthoredWorldQuats[i];
    sc.tmpInvBoneW.copy(boneWorldQ).invert();

    // --- 2A) Target offset in bone-local space ---
    sc.tmpTarget.set(0, 0, 0);

    // Rest longitudinal axis in world space
    sc.tmpDirW
      .set(spec.restAxisX, spec.restAxisY, spec.restAxisZ)
      .applyQuaternion(boneWorldQ)
      .normalize();

    // Controlled elevation-attenuated gravity bias
    let gravAtten = 0;
    if (gStrength > 1e-5 && rWeight > 1e-5 && spec.gravityMode !== 'none' && spec.gravityDeg > 0) {
      if (spec.gravityMode === 'hang') {
        // 1.0 when limb hangs downward (y <= -0.55), smoothly 0.0 once horizontal/raised (y >= 0.08).
        // Guarantees raised waving arms and jump-apex reaches are NEVER pulled downward.
        gravAtten = smoothstep(0.08, -0.55, sc.tmpDirW.y);
        if (gravAtten > 1e-4) {
          sc.tmpCrossW.set(
            sc.tmpDirW.y * WORLD_DOWN_Z - sc.tmpDirW.z * WORLD_DOWN_Y,
            sc.tmpDirW.z * WORLD_DOWN_X - sc.tmpDirW.x * WORLD_DOWN_Z,
            sc.tmpDirW.x * WORLD_DOWN_Y - sc.tmpDirW.y * WORLD_DOWN_X,
          );
          const sinA = sc.tmpCrossW.length();
          if (sinA > 1e-4) {
            sc.tmpCrossW.multiplyScalar(1 / sinA);
            sc.tmpCrossL.copy(sc.tmpCrossW).applyQuaternion(sc.tmpInvBoneW);
            const angleFactor = clamp(sinA / 0.30, 0, 1);
            const gMag = spec.gravityDeg * DEG_TO_RAD * gStrength * rWeight * gravAtten * angleFactor;
            sc.tmpTarget.addScaledVector(sc.tmpCrossL, gMag);
          }
        }
      } else if (spec.gravityMode === 'shoulder') {
        // Attenuate when shoulder is shrugged upward (y >= 0.35)
        gravAtten = smoothstep(0.35, 0.0, sc.tmpDirW.y);
        if (gravAtten > 1e-4) {
          sc.tmpCrossW.set(
            sc.tmpDirW.y * WORLD_DOWN_Z - sc.tmpDirW.z * WORLD_DOWN_Y,
            sc.tmpDirW.z * WORLD_DOWN_X - sc.tmpDirW.x * WORLD_DOWN_Z,
            sc.tmpDirW.x * WORLD_DOWN_Y - sc.tmpDirW.y * WORLD_DOWN_X,
          );
          const sinA = sc.tmpCrossW.length();
          if (sinA > 1e-4) {
            sc.tmpCrossW.multiplyScalar(1 / sinA);
            sc.tmpCrossL.copy(sc.tmpCrossW).applyQuaternion(sc.tmpInvBoneW);
            const gMag = spec.gravityDeg * DEG_TO_RAD * gStrength * rWeight * gravAtten * clamp(sinA, 0, 1);
            sc.tmpTarget.addScaledVector(sc.tmpCrossL, gMag);
          }
        }
      } else if (spec.gravityMode === 'upright') {
        // Very subtle gravity tilt only when head leans away from vertical upright (zero drift when neutral!)
        const tilt = 1 - Math.abs(sc.tmpDirW.y);
        gravAtten = smoothstep(0.02, 0.25, tilt);
        if (gravAtten > 1e-4 && sc.tmpDirW.y > 0) {
          // Cross(up, dirWorld) rotates further in the tilt direction (weight of head)
          sc.tmpCrossW.set(
            WORLD_UP_Y * sc.tmpDirW.z,
            0,
            -WORLD_UP_Y * sc.tmpDirW.x,
          );
          const sinA = sc.tmpCrossW.length();
          if (sinA > 1e-4) {
            sc.tmpCrossW.multiplyScalar(1 / sinA);
            sc.tmpCrossL.copy(sc.tmpCrossW).applyQuaternion(sc.tmpInvBoneW);
            const gMag = spec.gravityDeg * DEG_TO_RAD * gStrength * rWeight * gravAtten * clamp(sinA / 0.35, 0, 1);
            sc.tmpTarget.addScaledVector(sc.tmpCrossL, gMag);
          }
        }
      }
    }
    state.gravityAttenuations[i] = gravAtten;

    // Linear acceleration inertial lag: torque = dirWorld x (-hipsAccelWorld)
    // Verified under RHS:
    //   Forward accel (+Z) -> Spine (+Y) tilts back (-Z); hanging arm (-Y) swings back (-Z).
    //   Upward launch (+Y) -> LeftShoulder (+X) & RightShoulder (-X) droop symmetrically downward (-Y).
    if (iStrength > 1e-5 && rWeight > 1e-5 && state.hipsAccelWorld.lengthSq() > 1e-6) {
      const ax = -state.hipsAccelWorld.x;
      const ay = -state.hipsAccelWorld.y;
      const az = -state.hipsAccelWorld.z;
      sc.tmpCrossW.set(
        sc.tmpDirW.y * az - sc.tmpDirW.z * ay,
        sc.tmpDirW.z * ax - sc.tmpDirW.x * az,
        sc.tmpDirW.x * ay - sc.tmpDirW.y * ax,
      );
      sc.tmpCrossL.copy(sc.tmpCrossW).applyQuaternion(sc.tmpInvBoneW);
      const inertiaScale = spec.inertiaGain * iStrength * rWeight;
      sc.tmpTarget.addScaledVector(sc.tmpCrossL, inertiaScale);
    }

    // --- 2B) Authored rotational follow-through lag & parent cascade ---
    sc.tmpKick.set(0, 0, 0);
    sc.tmpDeltaQ.copy(bs.prevAuthoredQuat).invert().multiply(bs.authoredQuat);
    quatDeltaToRotVec(sc.tmpDeltaQ, sc.tmpAxis);
    // Clamp per-substep authored delta to guard against teleports / hard cuts
    clampVectorMagnitude(sc.tmpAxis, 0.45);
    bs.prevAuthoredQuat.copy(bs.authoredQuat);

    // Build combined local impulse to pass downward to children
    sc.tmpCascade.copy(sc.tmpAxis);
    if (spec.parentName !== null && spec.parentCascade > 0) {
      const pIdx = state.boneIndexByName.get(spec.parentName);
      if (pIdx !== undefined) {
        const parentImp = state.bones[pIdx].lastImpulseLocal;
        if (parentImp.lengthSq() > 1e-10) {
          // Rotate parent-local impulse into child-local space via inv(childAuthoredQuat)
          sc.tmpQ2.copy(bs.authoredQuat).invert();
          sc.tmpCrossL.copy(parentImp).applyQuaternion(sc.tmpQ2);
          sc.tmpCascade.addScaledVector(sc.tmpCrossL, spec.parentCascade);
        }
      }
    }
    bs.lastImpulseLocal.copy(sc.tmpCascade);

    if (sStrength > 1e-5 && rWeight > 1e-5 && sc.tmpCascade.lengthSq() > 1e-10) {
      // Negative kick makes bone trail smoothly behind sudden authored movement,
      // producing natural delayed follow-through and subtle settle overshoot.
      const kickScale = spec.secondaryGain * sStrength * rWeight;
      sc.tmpKick.copy(sc.tmpCascade).multiplyScalar(-kickScale);
    }

    // Clamp total target offset within per-bone hard angle limit
    clampVectorMagnitude(sc.tmpTarget, maxAngleRad);

    // --- 2C) Unconditionally stable semi-implicit Euler harmonic spring step ---
    const omega = spec.omega;
    const zeta = spec.zeta;
    const k = omega * omega;
    const c = 2 * zeta * omega;
    const denom = 1 + h * c + h * h * k;

    const dx = bs.offset.x - sc.tmpTarget.x;
    const dy = bs.offset.y - sc.tmpTarget.y;
    const dz = bs.offset.z - sc.tmpTarget.z;

    // Kick directly shifts offset slightly behind target while imparting bounded velocity
    if (sc.tmpKick.lengthSq() > 1e-12) {
      bs.offset.addScaledVector(sc.tmpKick, 0.35);
      bs.velocity.addScaledVector(sc.tmpKick, 0.65 / h);
    }

    bs.velocity.x = (bs.velocity.x - h * k * dx) / denom;
    bs.velocity.y = (bs.velocity.y - h * k * dy) / denom;
    bs.velocity.z = (bs.velocity.z - h * k * dz) / denom;

    clampVectorMagnitude(bs.velocity, maxAngSpeed);

    bs.offset.x += h * bs.velocity.x;
    bs.offset.y += h * bs.velocity.y;
    bs.offset.z += h * bs.velocity.z;

    // Hard angle cap with radial velocity projection (zero buzzing at limit)
    const lenSq = bs.offset.lengthSq();
    if (lenSq > maxAngleRad * maxAngleRad && lenSq > 1e-12) {
      const len = Math.sqrt(lenSq);
      const nx = bs.offset.x / len;
      const ny = bs.offset.y / len;
      const nz = bs.offset.z / len;
      bs.offset.set(nx * maxAngleRad, ny * maxAngleRad, nz * maxAngleRad);
      const vDotN = bs.velocity.x * nx + bs.velocity.y * ny + bs.velocity.z * nz;
      if (vDotN > 0) {
        bs.velocity.x -= vDotN * nx;
        bs.velocity.y -= vDotN * ny;
        bs.velocity.z -= vDotN * nz;
      }
    }

    // If dynamics are all disabled for this region, decay cleanly to exact zero
    if (rWeight <= 1e-5 || (gStrength <= 1e-5 && iStrength <= 1e-5 && sStrength <= 1e-5)) {
      if (bs.offset.lengthSq() < 1e-8 && bs.velocity.lengthSq() < 1e-6) {
        bs.offset.set(0, 0, 0);
        bs.velocity.set(0, 0, 0);
      }
    }

    rotVecToQuat(bs.offset, bs.offsetQuat);
    const deg = bs.offset.length() * RAD_TO_DEG;
    sc.boneOffsetDeg[i] = deg;
    if (deg > maxOffsetDeg) maxOffsetDeg = deg;
  }

  // 3) Subtle gesture-aware proximal finger relaxation
  const fStrength = cfg.fingerRelaxEnabled ? clamp(cfg.fingerRelaxStrength, 0, 1) * sampleScale : 0;
  const fOmega = 9.0;
  const fK = fOmega * fOmega;
  const fC = 2 * 0.92 * fOmega;
  const fDenom = 1 + h * fC + h * h * fK;

  for (let i = 0; i < SECONDARY_FINGER_SPECS.length; i++) {
    const fSpec = SECONDARY_FINGER_SPECS[i];
    let targetCurl = 0;
    if (fStrength > 1e-5 && sc.resolvedFingers[i]) {
      const handIdx = state.boneIndexByName.get(fSpec.handBoneName);
      // Gate by hand hang elevation so raised waves & jump apex open hands stay crisp!
      const hangAtten = handIdx !== undefined ? state.gravityAttenuations[handIdx] : 0;
      const authoredDelta = Math.abs(state.fingerAuthoredZ[i] - fSpec.restRotZ);
      // Gate out when fingers are already strongly curled (fist) or widely splayed (open gesture)
      const gestureAtten = 1 - smoothstep(0.18, 0.55, authoredDelta);
      targetCurl = fSpec.relaxedCurlRad * fStrength * hangAtten * gestureAtten;
    }
    const d = state.fingerOffsets[i] - targetCurl;
    const vNext = (state.fingerVelocities[i] - h * fK * d) / fDenom;
    state.fingerVelocities[i] = clamp(vNext, -6, 6);
    state.fingerOffsets[i] = clamp(state.fingerOffsets[i] + h * state.fingerVelocities[i], -0.05, 0.22);
    if (fStrength <= 1e-5 && Math.abs(state.fingerOffsets[i]) < 1e-5 && Math.abs(state.fingerVelocities[i]) < 1e-4) {
      state.fingerOffsets[i] = 0;
      state.fingerVelocities[i] = 0;
    }
  }

  state.lastMaxOffsetDeg = maxOffsetDeg;
  state.totalSubsteps++;
}

/**
 * Applies computed secondary-motion offsets non-destructively onto live THREE.Bones
 * (always relative to `bs.authoredQuat`, never mutating authored keyframes).
 */
function applySecondaryMotionToBones(
  state: SecondaryMotionState,
  sc: SecondaryDynamicsScratch,
): boolean {
  let fingerApplied = false;
  for (let i = 0; i < SECONDARY_BONE_SPECS.length; i++) {
    const bone = sc.resolvedBones[i];
    if (!bone) continue;
    const bs = state.bones[i];
    bone.quaternion.multiplyQuaternions(bs.authoredQuat, bs.offsetQuat);
    bs.lastAppliedQuat.copy(bone.quaternion);
  }
  for (let i = 0; i < SECONDARY_FINGER_SPECS.length; i++) {
    const f = sc.resolvedFingers[i];
    if (!f) continue;
    const spec = SECONDARY_FINGER_SPECS[i];
    const curl = state.fingerOffsets[i];
    const nextZ = state.fingerAuthoredZ[i] - spec.side * curl;
    f.rotation.z = nextZ;
    state.fingerLastAppliedZ[i] = nextZ;
    if (Math.abs(curl) > 1e-4) fingerApplied = true;
  }
  state.hasAppliedAtCurrentTime = true;
  return fingerApplied;
}

/**
 * Restores live THREE.Bones back to the captured authored quaternions (useful for
 * round-trip inspection or clean pose restoration without touching keyframes).
 */
export function restoreAuthoredSecondaryPose(
  objectRoot: THREE.Object3D,
  rig: InspectedRig,
  state: SecondaryMotionState,
): void {
  const sc = getDynamicsScratch(objectRoot);
  resolveRigBones(rig, sc);
  for (let i = 0; i < SECONDARY_BONE_SPECS.length; i++) {
    const bone = sc.resolvedBones[i];
    if (!bone) continue;
    bone.quaternion.copy(state.bones[i].authoredQuat);
  }
  for (let i = 0; i < SECONDARY_FINGER_SPECS.length; i++) {
    const f = sc.resolvedFingers[i];
    if (!f) continue;
    f.rotation.z = state.fingerAuthoredZ[i];
  }
  state.hasAppliedAtCurrentTime = false;
  objectRoot.updateMatrixWorld(true);
}

/**
 * Captures the current live authored pose and applies the already-computed spring
 * offsets from `state` without advancing the simulation (used when rendering exact
 * intermediate frames between deterministic fixed-step lattice ticks).
 */
export function applySecondaryMotionOffsets(
  objectRoot: THREE.Object3D,
  rig: InspectedRig,
  state: SecondaryMotionState,
): void {
  const sc = getDynamicsScratch(objectRoot);
  resolveRigBones(rig, sc);
  captureAuthoredPose(state, sc, true);
  applySecondaryMotionToBones(state, sc);
  objectRoot.updateMatrixWorld(true);
}

/**
 * Main Stage B entry point: deterministic, frame-rate independent, zero-allocation
 * secondary-motion solver supporting:
 *   - Forward monotonic playback with fixed-timestep accumulation (default 1/60s)
 *   - Idempotent repeated evaluation at the exact same timestamp
 *   - Deterministic scrub / reverse / loop-wrap / large-jump handling with bounded
 *     fixed-step pre-roll when `poseEvaluator(sampleTimeSec)` is supplied
 *   - Safe instant reset when `mode === 'reset'` or disabled
 */
export function solveSecondaryMotionAtTime(
  objectRoot: THREE.Object3D,
  rig: InspectedRig,
  _profile: SecondaryMotionProfile,
  config: Partial<SecondaryMotionConfig> | undefined,
  state: SecondaryMotionState,
  options: SecondaryMotionOptions,
): SecondaryMotionResult {
  const cfg = mergeConfig(config);
  const sc = getDynamicsScratch(objectRoot);
  const res = sc.result;
  const activeBones = resolveRigBones(rig, sc);

  if (options.groundedLeft !== undefined) state.physics.groundedLeft = options.groundedLeft;
  if (options.groundedRight !== undefined) state.physics.groundedRight = options.groundedRight;

  const timeSec = Number.isFinite(options.timeSec) ? options.timeSec : 0;
  const mode: SecondaryMotionMode = options.mode ?? 'play';
  const fixedH = clamp(cfg.fixedStepSec, 1 / 240, 1 / 20);
  const maxDt = Math.max(fixedH, cfg.maxDeltaTimeSec);
  const maxSubsteps = Math.max(1, Math.min(16, Math.round(cfg.maxSubsteps)));
  const applyToBones = options.applyToBones !== false;

  const anyDynamicsEnabled =
    cfg.enabled &&
    (cfg.gravityEnabled || cfg.inertiaEnabled || cfg.secondaryEnabled || cfg.fingerRelaxEnabled);

  if (!anyDynamicsEnabled || activeBones === 0) {
    captureAuthoredPose(state, sc, false);
    const wasApplied = state.hasAppliedAtCurrentTime;
    if (applyToBones && wasApplied) {
      restoreAuthoredSecondaryPose(objectRoot, rig, state);
    }
    resetSecondaryMotionState(state);
    state.physics.lastTimestampSec = timeSec;
    sc.boneOffsetDeg.fill(0);
    res.applied = false;
    res.substeps = 0;
    res.usedPreroll = false;
    res.maxOffsetDeg = 0;
    res.hipsAccelMagnitude = 0;
    res.activeBoneCount = activeBones;
    res.fingerRelaxApplied = false;
    return res;
  }

  const prevTime = state.physics.lastTimestampSec;
  const hasPrevTime = Number.isFinite(prevTime);
  const rawDt = hasPrevTime ? timeSec - prevTime : Number.NaN;

  // Idempotent same-timestamp evaluation: never double-step!
  if (mode === 'play' && hasPrevTime && Math.abs(rawDt) <= 1e-6 && state.initialized) {
    captureAuthoredPose(state, sc, false);
    let fingerApplied = false;
    if (applyToBones) {
      fingerApplied = applySecondaryMotionToBones(state, sc);
      objectRoot.updateMatrixWorld(true);
    }
    res.applied = true;
    res.substeps = 0;
    res.usedPreroll = false;
    res.maxOffsetDeg = state.lastMaxOffsetDeg;
    res.hipsAccelMagnitude = state.hipsAccelWorld.length();
    res.activeBoneCount = activeBones;
    res.fingerRelaxApplied = fingerApplied;
    return res;
  }

  const isDiscontinuity =
    mode === 'scrub' ||
    mode === 'reset' ||
    !hasPrevTime ||
    rawDt < -1e-6 ||
    rawDt > maxDt;

  let substeps = 0;
  let usedPreroll = false;

  if (mode === 'step') {
    // Exact single fixed-step advance on the deterministic simulation lattice (zero accumulator drift)
    captureAuthoredPose(state, sc, true);
    state.accumulatorSec = 0;
    if (!applyToBones) {
      state.hasAppliedAtCurrentTime = false;
    }
    executeFixedSubstep(objectRoot, rig, state, cfg, sc, fixedH, 1);
    substeps = 1;
  } else if (mode === 'reset') {
    captureAuthoredPose(state, sc, false);
    resetSecondaryMotionState(state, true);
    executeFixedSubstep(objectRoot, rig, state, cfg, sc, fixedH, 1);
    substeps = 1;
  } else if (isDiscontinuity && options.poseEvaluator && cfg.scrubPrerollSteps > 0) {
    // Deterministic bounded pre-roll from [timeSec - preroll * fixedH, timeSec]
    resetSecondaryMotionState(state);
    const preroll = Math.max(1, Math.min(32, Math.round(cfg.scrubPrerollSteps)));
    const startT = timeSec - preroll * fixedH;
    for (let s = 0; s <= preroll; s++) {
      const sampleT = s === preroll ? timeSec : startT + s * fixedH;
      options.poseEvaluator(sampleT);
      captureAuthoredPose(state, sc, true);
      executeFixedSubstep(objectRoot, rig, state, cfg, sc, fixedH, 1);
      substeps++;
    }
    usedPreroll = true;
  } else if (isDiscontinuity) {
    // No poseEvaluator supplied: cleanly reset to deterministic current-pose state (zero stale drift)
    captureAuthoredPose(state, sc, false);
    resetSecondaryMotionState(state, true);
    executeFixedSubstep(objectRoot, rig, state, cfg, sc, fixedH, 1);
    substeps = 1;
  } else {
    // Normal monotonic forward playback with fixed-timestep accumulator
    captureAuthoredPose(state, sc, false);
    state.accumulatorSec = Math.min(state.accumulatorSec + rawDt, fixedH * maxSubsteps);
    while (state.accumulatorSec >= fixedH - 1e-9 && substeps < maxSubsteps) {
      executeFixedSubstep(objectRoot, rig, state, cfg, sc, fixedH, 1);
      state.accumulatorSec -= fixedH;
      if (state.accumulatorSec < 0) state.accumulatorSec = 0;
      substeps++;
    }
  }

  state.physics.lastTimestampSec = timeSec;
  state.lastSubstepCount = substeps;
  state.lastUsedPreroll = usedPreroll;

  let fingerApplied = false;
  if (applyToBones) {
    fingerApplied = applySecondaryMotionToBones(state, sc);
    objectRoot.updateMatrixWorld(true);
  }

  res.applied = true;
  res.substeps = substeps;
  res.usedPreroll = usedPreroll;
  res.maxOffsetDeg = state.lastMaxOffsetDeg;
  res.hipsAccelMagnitude = state.hipsAccelWorld.length();
  res.activeBoneCount = activeBones;
  res.fingerRelaxApplied = fingerApplied;
  return res;
}

// ============================================================================
// Stage C — Presets, Opt-In Settings & Non-Destructive Balance/Grounding Apply
// ============================================================================

/**
 * Default opt-in settings for legacy/existing characters (disabled until user enables).
 */
export const DEFAULT_SECONDARY_MOTION_SETTINGS: Readonly<SecondaryMotionSettings> = Object.freeze({
  enabled: false,
  balanceEnabled: true,
  balanceStrength: 0.65,
  groundingEnabled: true,
  groundingStrength: 1.0,
  gravityEnabled: true,
  gravityStrength: 0.30,
  inertiaEnabled: true,
  inertiaStrength: 0.45,
  secondaryEnabled: true,
  secondaryStrength: 0.55,
  fingerRelaxEnabled: true,
  fingerRelaxStrength: 0.25,
  regionWeights: Object.freeze({
    torso: 0.55,
    head: 0.75,
    shoulders: 0.50,
    arms: 0.75,
    hands: 0.85,
  }),
});

/**
 * Curated user-facing Secondary Motion presets for the character Inspector.
 */
export const SECONDARY_MOTION_PRESETS: Readonly<Record<SecondaryMotionPresetId, SecondaryMotionSettings>> =
  Object.freeze({
    off: Object.freeze({
      enabled: false,
      balanceEnabled: true,
      balanceStrength: 0.65,
      groundingEnabled: true,
      groundingStrength: 1.0,
      gravityEnabled: true,
      gravityStrength: 0.30,
      inertiaEnabled: true,
      inertiaStrength: 0.45,
      secondaryEnabled: true,
      secondaryStrength: 0.55,
      fingerRelaxEnabled: true,
      fingerRelaxStrength: 0.25,
      regionWeights: Object.freeze({
        torso: 0.55,
        head: 0.75,
        shoulders: 0.50,
        arms: 0.75,
        hands: 0.85,
      }),
    }),
    subtle: Object.freeze({
      enabled: true,
      balanceEnabled: true,
      balanceStrength: 0.35,
      groundingEnabled: true,
      groundingStrength: 0.85,
      gravityEnabled: true,
      gravityStrength: 0.18,
      inertiaEnabled: true,
      inertiaStrength: 0.25,
      secondaryEnabled: true,
      secondaryStrength: 0.30,
      fingerRelaxEnabled: true,
      fingerRelaxStrength: 0.18,
      regionWeights: Object.freeze({
        torso: 0.35,
        head: 0.50,
        shoulders: 0.35,
        arms: 0.50,
        hands: 0.60,
      }),
    }),
    natural: Object.freeze({
      enabled: true,
      balanceEnabled: true,
      balanceStrength: 0.65,
      groundingEnabled: true,
      groundingStrength: 1.0,
      gravityEnabled: true,
      gravityStrength: 0.30,
      inertiaEnabled: true,
      inertiaStrength: 0.45,
      secondaryEnabled: true,
      secondaryStrength: 0.55,
      fingerRelaxEnabled: true,
      fingerRelaxStrength: 0.25,
      regionWeights: Object.freeze({
        torso: 0.55,
        head: 0.75,
        shoulders: 0.50,
        arms: 0.75,
        hands: 0.85,
      }),
    }),
    cartoony: Object.freeze({
      enabled: true,
      balanceEnabled: true,
      balanceStrength: 0.90,
      groundingEnabled: true,
      groundingStrength: 1.0,
      gravityEnabled: true,
      gravityStrength: 0.45,
      inertiaEnabled: true,
      inertiaStrength: 0.85,
      secondaryEnabled: true,
      secondaryStrength: 0.95,
      fingerRelaxEnabled: true,
      fingerRelaxStrength: 0.40,
      regionWeights: Object.freeze({
        torso: 0.85,
        head: 1.0,
        shoulders: 0.80,
        arms: 1.0,
        hands: 1.0,
      }),
    }),
  });

export function cloneSecondaryMotionSettings(
  settings: SecondaryMotionSettings,
): SecondaryMotionSettings {
  return {
    ...settings,
    regionWeights: { ...settings.regionWeights },
  };
}

export function resolveSecondaryMotionSettings(
  raw?: Partial<SecondaryMotionSettings> | null,
): SecondaryMotionSettings {
  if (!raw) return cloneSecondaryMotionSettings(DEFAULT_SECONDARY_MOTION_SETTINGS);
  const d = DEFAULT_SECONDARY_MOTION_SETTINGS;
  const r = raw.regionWeights;
  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : d.enabled,
    balanceEnabled: typeof raw.balanceEnabled === 'boolean' ? raw.balanceEnabled : d.balanceEnabled,
    balanceStrength: clamp(Number.isFinite(raw.balanceStrength) ? Number(raw.balanceStrength) : d.balanceStrength, 0, 1),
    groundingEnabled: typeof raw.groundingEnabled === 'boolean' ? raw.groundingEnabled : d.groundingEnabled,
    groundingStrength: clamp(Number.isFinite(raw.groundingStrength) ? Number(raw.groundingStrength) : d.groundingStrength, 0, 1),
    gravityEnabled: typeof raw.gravityEnabled === 'boolean' ? raw.gravityEnabled : d.gravityEnabled,
    gravityStrength: clamp(Number.isFinite(raw.gravityStrength) ? Number(raw.gravityStrength) : d.gravityStrength, 0, 1),
    inertiaEnabled: typeof raw.inertiaEnabled === 'boolean' ? raw.inertiaEnabled : d.inertiaEnabled,
    inertiaStrength: clamp(Number.isFinite(raw.inertiaStrength) ? Number(raw.inertiaStrength) : d.inertiaStrength, 0, 1),
    secondaryEnabled: typeof raw.secondaryEnabled === 'boolean' ? raw.secondaryEnabled : d.secondaryEnabled,
    secondaryStrength: clamp(Number.isFinite(raw.secondaryStrength) ? Number(raw.secondaryStrength) : d.secondaryStrength, 0, 1),
    fingerRelaxEnabled: typeof raw.fingerRelaxEnabled === 'boolean' ? raw.fingerRelaxEnabled : d.fingerRelaxEnabled,
    fingerRelaxStrength: clamp(Number.isFinite(raw.fingerRelaxStrength) ? Number(raw.fingerRelaxStrength) : d.fingerRelaxStrength, 0, 1),
    regionWeights: {
      torso: clamp(Number.isFinite(r?.torso) ? Number(r!.torso) : d.regionWeights.torso, 0, 1),
      head: clamp(Number.isFinite(r?.head) ? Number(r!.head) : d.regionWeights.head, 0, 1),
      shoulders: clamp(Number.isFinite(r?.shoulders) ? Number(r!.shoulders) : d.regionWeights.shoulders, 0, 1),
      arms: clamp(Number.isFinite(r?.arms) ? Number(r!.arms) : d.regionWeights.arms, 0, 1),
      hands: clamp(Number.isFinite(r?.hands) ? Number(r!.hands) : d.regionWeights.hands, 0, 1),
    },
  };
}

export function detectSecondaryMotionPreset(
  settings: SecondaryMotionSettings,
): SecondaryMotionPresetId | 'custom' {
  if (!settings.enabled) return 'off';
  const ids: SecondaryMotionPresetId[] = ['subtle', 'natural', 'cartoony'];
  const eps = 0.015;
  for (const id of ids) {
    const p = SECONDARY_MOTION_PRESETS[id];
    if (
      settings.balanceEnabled === p.balanceEnabled &&
      settings.groundingEnabled === p.groundingEnabled &&
      settings.gravityEnabled === p.gravityEnabled &&
      settings.inertiaEnabled === p.inertiaEnabled &&
      settings.secondaryEnabled === p.secondaryEnabled &&
      settings.fingerRelaxEnabled === p.fingerRelaxEnabled &&
      Math.abs(settings.balanceStrength - p.balanceStrength) <= eps &&
      Math.abs(settings.groundingStrength - p.groundingStrength) <= eps &&
      Math.abs(settings.gravityStrength - p.gravityStrength) <= eps &&
      Math.abs(settings.inertiaStrength - p.inertiaStrength) <= eps &&
      Math.abs(settings.secondaryStrength - p.secondaryStrength) <= eps &&
      Math.abs(settings.fingerRelaxStrength - p.fingerRelaxStrength) <= eps &&
      Math.abs(settings.regionWeights.torso - p.regionWeights.torso) <= eps &&
      Math.abs(settings.regionWeights.head - p.regionWeights.head) <= eps &&
      Math.abs(settings.regionWeights.shoulders - p.regionWeights.shoulders) <= eps &&
      Math.abs(settings.regionWeights.arms - p.regionWeights.arms) <= eps &&
      Math.abs(settings.regionWeights.hands - p.regionWeights.hands) <= eps
    ) {
      return id;
    }
  }
  return 'custom';
}

const _rollQ = new THREE.Quaternion();
const _zAxis = new THREE.Vector3(0, 0, 1);

/**
 * Applies Stage A balance weight-shift & analytical foot grounding non-destructively
 * to the character's `Hips` bone without ever modifying `objectRoot.position` or authored keyframes.
 *
 * Airborne Jump Protection:
 *   - Never pulls a jumping character down to the floor (`grounding.isAirborne && !hasPenetration`).
 *   - Always lifts penetrating feet back to `groundY` (scaled by `groundingStrength`).
 *   - Smoothly blends horizontal weight-shift and subtle pelvis counter-roll only when grounded.
 */
export function applyBalanceAndGrounding(
  objectRoot: THREE.Object3D,
  rig: InspectedRig,
  profile: SecondaryMotionProfile,
  config: Partial<SecondaryMotionConfig> | undefined,
  state?: SecondaryMotionState | null,
  blendScale = 1.0,
  groundY?: number,
): BalanceCorrectionResult {
  const effectiveGroundY = groundY ?? objectRoot.position.y;
  const result = computeBalanceCorrection(objectRoot, rig, profile, config, effectiveGroundY);
  if (state) {
    state.physics.groundedLeft = result.grounding.leftGrounded;
    state.physics.groundedRight = result.grounding.rightGrounded;
  }

  const s = clamp(blendScale, 0, 1);
  if (!result.applied || s <= 1e-4) {
    return result;
  }

  const hips = rig.boneMap.get('Hips');
  if (!hips) return result;

  // Apply vertical grounding correction (never clamps airborne jumps downward!)
  const dy =
    result.grounding.isAirborne && !result.grounding.hasPenetration
      ? 0
      : result.hipsOffsetDelta.y * s;

  // Apply horizontal balance shift only when grounded (preserves jump arc purity)
  const dx = result.grounding.isAirborne ? 0 : result.hipsOffsetDelta.x * s;
  const dz = result.grounding.isAirborne ? 0 : result.hipsOffsetDelta.z * s;

  if (Math.abs(dx) > 1e-6 || Math.abs(dy) > 1e-6 || Math.abs(dz) > 1e-6) {
    // Convert root-local vertical/horizontal delta into Hips parent space (usually Root = identity)
    hips.position.x += dx;
    hips.position.y += dy;
    hips.position.z += dz;
  }

  // Subtle pelvis counter-roll toward stance leg (grounded only)
  if (!result.grounding.isAirborne && Math.abs(result.pelvisRollRad * s) > 1e-5) {
    _rollQ.setFromAxisAngle(_zAxis, result.pelvisRollRad * s);
    hips.quaternion.multiply(_rollQ);
  }

  objectRoot.updateMatrixWorld(true);
  return result;
}


