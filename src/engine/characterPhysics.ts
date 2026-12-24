import * as THREE from 'three';
import { CharacterProportions, Vec3, roundNum } from '../types/studio';
import { InspectedRig } from './rigInspector';

/**
 * Open Cartoon Studio — V0.8 Stage A: Character Physics Core
 *
 * Pure analytical collision primitives, exact distance/normal math,
 * proportion-aware rig-bound collision profiles, swing-twist joint limit
 * definitions, and read-only collision diagnostics.
 *
 * Coordinate convention (strict V0.7.6 RHS):
 *   +Y = up
 *   +Z = character forward
 *   -Z = character backward
 *   +X = anatomical Left  (viewer's right when facing +Z)
 *   -X = anatomical Right (viewer's left when facing +Z)
 *
 * Stage A intentionally does NOT modify or hook into live animation playback,
 * ikSolver.ts, sceneController.ts, or saved project schemas.
 */

export const ANATOMY_CONVENTION = {
  up: Object.freeze([0, 1, 0] as const),
  forward: Object.freeze([0, 0, 1] as const),
  backward: Object.freeze([0, 0, -1] as const),
  anatomicalLeft: Object.freeze([1, 0, 0] as const),
  anatomicalRight: Object.freeze([-1, 0, 0] as const),
} as const;

export type BodySide = -1 | 0 | 1; // -1 = Right (-X), 0 = Center, +1 = Left (+X)

export type CollisionRegion =
  | 'head'
  | 'neck'
  | 'chest'
  | 'spine'
  | 'pelvis'
  | 'shoulder'
  | 'upperArm'
  | 'forearm'
  | 'palm'
  | 'finger'
  | 'thigh'
  | 'lowerLeg'
  | 'foot';

export interface BaseCollider {
  id: string;
  region: CollisionRegion;
  boneName: string;
  side: BodySide;
  /** Safe conservative bounding sphere radius in bone-local units (unscaled) */
  boundingRadius: number;
}

export interface CapsuleCollider extends BaseCollider {
  kind: 'capsule' | 'tapered_capsule';
  /** Optional distal bone whose live world origin defines endpoint B (joint-bound segment) */
  endBoneName?: string;
  /** Start endpoint in `boneName` local space */
  localA: THREE.Vector3;
  /** End endpoint in `boneName` local space (fallback when `endBoneName` is omitted) */
  localB: THREE.Vector3;
  /** Radius at endpoint A */
  radiusA: number;
  /** Radius at endpoint B (equals `radiusA` for uniform capsules) */
  radiusB: number;
  /** Local midpoint for broadphase sphere center */
  boundingCenterLocal: THREE.Vector3;
}

export interface EllipsoidCollider extends BaseCollider {
  kind: 'ellipsoid';
  /** Center in `boneName` local space */
  localCenter: THREE.Vector3;
  /** Semi-axes (rx, ry, rz) in `boneName` local space */
  radii: THREE.Vector3;
}

export interface OrientedBoxCollider extends BaseCollider {
  kind: 'oriented_box';
  /** Center in `boneName` local space */
  localCenter: THREE.Vector3;
  /** Inner half-extents (hx, hy, hz) in `boneName` local space */
  halfExtents: THREE.Vector3;
  /** Uniform spherical bevel radius added around inner box for smooth normals */
  rounding: number;
}

export type ColliderShape = CapsuleCollider | EllipsoidCollider | OrientedBoxCollider;

export interface WorldShapeFrame {
  collider: ColliderShape;
  worldCenter: THREE.Vector3;
  worldRadius: number;
  /** Valid for capsules/tapered capsules */
  worldA: THREE.Vector3;
  worldB: THREE.Vector3;
  worldRadiusA: number;
  worldRadiusB: number;
  /** Valid for ellipsoids / oriented boxes */
  worldQuat: THREE.Quaternion;
  worldScale: THREE.Vector3;
}

export interface CharacterPhysicsProfile {
  /** Cache invalidation signature combining proportions, mesh vertex counts & bone hashes */
  signature: string;
  /** Overall character height (root-local meters) */
  characterHeight: number;
  /** Average limb scale reference used for soft margins and validation */
  referenceScale: number;
  /** All colliders indexed by ID */
  colliderMap: Map<string, ColliderShape>;
  /** All colliders in deterministic order */
  colliders: ColliderShape[];
  /** Grouped convenience references */
  regions: {
    head: EllipsoidCollider | null;
    neck: CapsuleCollider | null;
    chest: EllipsoidCollider | null;
    spine: EllipsoidCollider | null;
    pelvis: EllipsoidCollider | null;
    shoulders: { left: EllipsoidCollider | null; right: EllipsoidCollider | null };
    upperArms: { left: CapsuleCollider | null; right: CapsuleCollider | null };
    forearms: { left: CapsuleCollider | null; right: CapsuleCollider | null };
    palms: { left: OrientedBoxCollider | null; right: OrientedBoxCollider | null };
    fingers: { left: CapsuleCollider[]; right: CapsuleCollider[] };
    thighs: { left: CapsuleCollider | null; right: CapsuleCollider | null };
    lowerLegs: { left: CapsuleCollider | null; right: CapsuleCollider | null };
    feet: { left: CapsuleCollider | null; right: CapsuleCollider | null };
  };
  /** Pre-filtered collision pair list for this character */
  pairs: CollisionPairDef[];
}

export interface CollisionPairDef {
  id: string;
  colliderAId: string;
  colliderBId: string;
  regionA: CollisionRegion;
  regionB: CollisionRegion;
  /** Relative priority hint for future Stage B resolution (higher = resolved stronger) */
  priority: number;
  /** True for bilateral mirror pairs (e.g., leftArm vs rightArm) */
  isMirrorPair: boolean;
  /** If true, pair only runs when hand/limb bounding spheres are already close */
  broadphaseDetail: boolean;
}

export interface CollisionContact {
  pairId: string;
  colliderAId: string;
  colliderBId: string;
  regionA: CollisionRegion;
  regionB: CollisionRegion;
  /** Positive when penetrating (meters in world space) */
  depth: number;
  /** Signed surface separation (negative = overlapping) */
  distance: number;
  /** Unit normal pointing from B outward toward A (direction to push A to clear B) */
  normal: Vec3;
  /** Deepest surface/centerline point on shape A in world space */
  pointA: Vec3;
  /** Corresponding closest surface/centerline point on shape B in world space */
  pointB: Vec3;
}

export interface ShapeValidationIssue {
  colliderId: string;
  region: CollisionRegion;
  code:
    | 'non_finite'
    | 'non_positive_radius'
    | 'degenerate_segment'
    | 'missing_bone'
    | 'oversized_volume'
    | 'asymmetry_warning';
  message: string;
}

export interface CharacterPhysicsDiagnostics {
  valid: boolean;
  shapeCount: number;
  pairCount: number;
  broadphaseRejected: number;
  narrowphaseTested: number;
  collisions: CollisionContact[];
  issues: ShapeValidationIssue[];
}

/**
 * Raw math result struct filled in-place by collision functions to avoid GC allocations.
 */
export interface RawContactResult {
  colliding: boolean;
  /** Positive penetration depth (> 0 when overlapping, <= 0 otherwise) */
  depth: number;
  /** Signed distance between surfaces (negative when overlapping) */
  distance: number;
  /** Unit normal pointing from B outward toward A */
  normal: THREE.Vector3;
  /** Closest / deepest point on shape A */
  pointA: THREE.Vector3;
  /** Closest / deepest point on shape B */
  pointB: THREE.Vector3;
  /** Segment parameter along A (when applicable, [0..1]) */
  paramA: number;
  /** Segment parameter along B (when applicable, [0..1]) */
  paramB: number;
}

export function createRawContactResult(): RawContactResult {
  return {
    colliding: false,
    depth: 0,
    distance: Infinity,
    normal: new THREE.Vector3(0, 1, 0),
    pointA: new THREE.Vector3(),
    pointB: new THREE.Vector3(),
    paramA: 0,
    paramB: 0,
  };
}

/**
 * Independently configurable physics & collision settings (for Stage B+ enforcement).
 */
export interface CharacterPhysicsConfig {
  /** Master enable switch */
  enabled: boolean;
  /** Collision separation constraint toggle (independent of joint limits) */
  collisionEnabled: boolean;
  /** Swing-twist anatomical joint limit toggle (independent of collisions) */
  jointLimitsEnabled: boolean;
  /** Arm-vs-arm, leg-vs-leg, and hand-vs-thigh self-collision toggle */
  selfCollisionEnabled: boolean;
  /** Articulated finger capsule checks when palms are close to another volume */
  fingerCollisionEnabled: boolean;
  /** Soft blending strength [0..1] for future Stage B resolution */
  strength: number;
  /** Soft contact cushion band in meters before full stiffness engages */
  softMargin: number;
  /** Maximum Gauss-Seidel solver iterations for Stage B */
  solverIterations: number;
}

export const DEFAULT_CHARACTER_PHYSICS_CONFIG: Readonly<CharacterPhysicsConfig> = Object.freeze({
  enabled: true,
  collisionEnabled: true,
  jointLimitsEnabled: true,
  selfCollisionEnabled: true,
  fingerCollisionEnabled: true,
  strength: 1.0,
  softMargin: 0.012,
  solverIterations: 4,
});

/**
 * Extensible per-character state container for future temporal damping,
 * gravity, inertia, balance, and secondary spring motion.
 * Unused in Stage A's stateless math/diagnostics.
 */
export interface PhysicsSolverState {
  previousCorrections: Map<string, THREE.Quaternion>;
  angularVelocities: Map<string, THREE.Vector3>;
  linearVelocity: THREE.Vector3;
  groundedLeft: boolean;
  groundedRight: boolean;
  lastTimestampSec: number;
}

/**
 * Quaternion swing-twist joint constraint definition (relative to rest pose).
 * Swing limits describe an elliptical cone perpendicular to `twistAxis`;
 * twist limits restrict rotation around `twistAxis`.
 * Hinge joints (elbows & knees) additionally restrict flex to one primary axis.
 */
export interface SwingTwistLimit {
  boneName: string;
  /** Bone longitudinal axis in local bone space (normalized) */
  twistAxis: [number, number, number];
  /** Primary orthogonal swing cone half-angle (degrees) around first perpendicular axis */
  swingMaxADeg: number;
  /** Secondary orthogonal swing cone half-angle (degrees) around second perpendicular axis */
  swingMaxBDeg: number;
  /** Minimum axial twist around `twistAxis` (degrees, <= 0) */
  twistMinDeg: number;
  /** Maximum axial twist around `twistAxis` (degrees, >= 0) */
  twistMaxDeg: number;
  /** Optional strict hinge axis constraint for elbows & knees */
  hingeAxis?: 'x' | 'y' | 'z';
  hingeMinDeg?: number;
  hingeMaxDeg?: number;
  /** Optional human-readable anatomical note */
  note?: string;
}

/**
 * Generous, cartoon-friendly anatomical joint limits for all 40 bones of the
 * procedural humanoid rig (strictly symmetric across V0.7.6 +X Left / -X Right).
 * Defined here as data only — NOT enforced in live animation during Stage A.
 */
function buildDefaultHumanoidJointLimits(): Record<string, SwingTwistLimit> {
  const limits: Record<string, SwingTwistLimit> = {
    Spine: {
      boneName: 'Spine',
      twistAxis: [0, 1, 0],
      swingMaxADeg: 48,
      swingMaxBDeg: 38,
      twistMinDeg: -45,
      twistMaxDeg: 45,
      note: 'Generous torso bend for cartoon squash/lean',
    },
    Chest: {
      boneName: 'Chest',
      twistAxis: [0, 1, 0],
      swingMaxADeg: 42,
      swingMaxBDeg: 35,
      twistMinDeg: -50,
      twistMaxDeg: 50,
    },
    Neck: {
      boneName: 'Neck',
      twistAxis: [0, 1, 0],
      swingMaxADeg: 45,
      swingMaxBDeg: 40,
      twistMinDeg: -55,
      twistMaxDeg: 55,
    },
    Head: {
      boneName: 'Head',
      twistAxis: [0, 1, 0],
      swingMaxADeg: 55,
      swingMaxBDeg: 45,
      twistMinDeg: -75,
      twistMaxDeg: 75,
    },
  };

  for (const side of ['Left', 'Right'] as const) {
    const isLeft = side === 'Left';
    // Shoulder clavicle shrug / protraction
    limits[`${side}Shoulder`] = {
      boneName: `${side}Shoulder`,
      twistAxis: [isLeft ? 1 : -1, 0, 0],
      swingMaxADeg: 35,
      swingMaxBDeg: 35,
      twistMinDeg: -25,
      twistMaxDeg: 25,
    };
    // Upper arm ball-and-socket (wide cartoon arc)
    limits[`${side}UpperArm`] = {
      boneName: `${side}UpperArm`,
      twistAxis: [0, -1, 0],
      swingMaxADeg: 150,
      swingMaxBDeg: 145,
      twistMinDeg: -105,
      twistMaxDeg: 105,
    };
    // Elbow hinge: bends forward around -X (0° straight to -142° bent), allows forearm pronation/supination
    limits[`${side}Forearm`] = {
      boneName: `${side}Forearm`,
      twistAxis: [0, -1, 0],
      swingMaxADeg: 8,
      swingMaxBDeg: 8,
      twistMinDeg: -95,
      twistMaxDeg: 95,
      hingeAxis: 'x',
      hingeMinDeg: -142,
      hingeMaxDeg: 4,
      note: 'Elbow hinge bends forward (-X) without hyper-extension',
    };
    // Wrist
    limits[`${side}Hand`] = {
      boneName: `${side}Hand`,
      twistAxis: [0, -1, 0],
      swingMaxADeg: 80,
      swingMaxBDeg: 55,
      twistMinDeg: -40,
      twistMaxDeg: 40,
    };
    // Hip / thigh ball-and-socket (perpA = ±Z abduction/split, perpB = ±X flexion/extension)
    limits[`${side}UpperLeg`] = {
      boneName: `${side}UpperLeg`,
      twistAxis: [0, -1, 0],
      swingMaxADeg: 95,
      swingMaxBDeg: 130,
      twistMinDeg: -55,
      twistMaxDeg: 55,
    };
    // Knee hinge: bends backward around +X (0° straight to +140° bent)
    limits[`${side}LowerLeg`] = {
      boneName: `${side}LowerLeg`,
      twistAxis: [0, -1, 0],
      swingMaxADeg: 6,
      swingMaxBDeg: 6,
      twistMinDeg: -15,
      twistMaxDeg: 15,
      hingeAxis: 'x',
      hingeMinDeg: -4,
      hingeMaxDeg: 140,
      note: 'Knee hinge bends backward (+X) without hyper-extension',
    };
    // Ankle / foot
    limits[`${side}Foot`] = {
      boneName: `${side}Foot`,
      twistAxis: [0, 0, 1],
      swingMaxADeg: 55,
      swingMaxBDeg: 35,
      twistMinDeg: -28,
      twistMaxDeg: 28,
    };

    // Fingers (curl around Z: Left curls -Z, Right curls +Z)
    const curlMin = isLeft ? -110 : -28;
    const curlMax = isLeft ? 28 : 110;
    for (const finger of ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'] as const) {
      limits[`${side}${finger}1`] = {
        boneName: `${side}${finger}1`,
        twistAxis: [0, -1, 0],
        swingMaxADeg: finger === 'Thumb' ? 68 : 34,
        swingMaxBDeg: finger === 'Thumb' ? 68 : 108,
        twistMinDeg: finger === 'Thumb' ? -35 : -12,
        twistMaxDeg: finger === 'Thumb' ? 35 : 12,
        hingeAxis: 'z',
        hingeMinDeg: finger === 'Thumb' ? (isLeft ? -75 : -45) : curlMin,
        hingeMaxDeg: finger === 'Thumb' ? (isLeft ? 45 : 75) : curlMax,
      };
      limits[`${side}${finger}2`] = {
        boneName: `${side}${finger}2`,
        twistAxis: [0, -1, 0],
        swingMaxADeg: finger === 'Thumb' ? 38 : 10,
        swingMaxBDeg: finger === 'Thumb' ? 38 : 102,
        twistMinDeg: finger === 'Thumb' ? -20 : -8,
        twistMaxDeg: finger === 'Thumb' ? 20 : 8,
        hingeAxis: 'z',
        hingeMinDeg: isLeft ? -105 : -12,
        hingeMaxDeg: isLeft ? 12 : 105,
      };
    }
  }

  return limits;
}

export const DEFAULT_HUMANOID_JOINT_LIMITS: Readonly<Record<string, SwingTwistLimit>> =
  buildDefaultHumanoidJointLimits();

// ---------------------------------------------------------------------------
// Constants & Safe Internal Scratch Objects (Never returned to callers!)
// ---------------------------------------------------------------------------

const EPS = 1e-8;
const PARALLEL_EPS = 1e-10;
const GOLDEN_INV_PHI = 0.6180339887498949;

// Module-private scratch math objects used strictly within synchronous leaf calls.
// Every exported function writes outputs into caller-supplied objects or fresh structs,
// so concurrent characters / sequential calls never corrupt each other.
const _qSwingAxis = new THREE.Vector3();
const _qProj = new THREE.Vector3();
const _tmpA = new THREE.Vector3();
const _tmpB = new THREE.Vector3();
const _tmpC = new THREE.Vector3();
const _tmpD = new THREE.Vector3();
const _tmpE = new THREE.Vector3();
const _tmpN = new THREE.Vector3();
const _tmpN2 = new THREE.Vector3();
const _tmpMid = new THREE.Vector3();
const _tmpSegA = new THREE.Vector3();
const _tmpSegB = new THREE.Vector3();
const _tmpPtLocal = new THREE.Vector3();
const _tmpCloseLocal = new THREE.Vector3();
const _tmpNormLocal = new THREE.Vector3();
const _tmpInvQuat = new THREE.Quaternion();
const _tmpWorldPos = new THREE.Vector3();
const _tmpWorldQuat = new THREE.Quaternion();
const _tmpWorldScale = new THREE.Vector3();
const _tmpEndPos = new THREE.Vector3();
const _tmpCross = new THREE.Vector3();
const _tmpHint = new THREE.Vector3();
const _tmpSamplePos = new THREE.Vector3();
const _tmpBestPtA = new THREE.Vector3();
const _tmpBestPtB = new THREE.Vector3();
const _tmpBestNorm = new THREE.Vector3();

// Profile cache keyed by Object3D root + invalidation signature
const _profileCache = new WeakMap<THREE.Object3D, CharacterPhysicsProfile>();

// ---------------------------------------------------------------------------
// Utility Helpers
// ---------------------------------------------------------------------------

export function isFiniteNumber(x: number): boolean {
  return typeof x === 'number' && Number.isFinite(x);
}

export function isFiniteVec3(v: { x: number; y: number; z: number }): boolean {
  return isFiniteNumber(v.x) && isFiniteNumber(v.y) && isFiniteNumber(v.z);
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function safeNormalize(
  v: THREE.Vector3,
  fallbackX = 0,
  fallbackY = 1,
  fallbackZ = 0,
): THREE.Vector3 {
  const lenSq = v.lengthSq();
  if (!Number.isFinite(lenSq) || lenSq < 1e-16) {
    v.set(fallbackX, fallbackY, fallbackZ);
    const fl = v.length();
    if (fl > EPS) v.divideScalar(fl);
    else v.set(0, 1, 0);
    return v;
  }
  return v.divideScalar(Math.sqrt(lenSq));
}

function toPlainVec3(v: THREE.Vector3, decimals = 4): Vec3 {
  return {
    x: roundNum(Number.isFinite(v.x) ? v.x : 0, decimals),
    y: roundNum(Number.isFinite(v.y) ? v.y : 0, decimals),
    z: roundNum(Number.isFinite(v.z) ? v.z : 0, decimals),
  };
}

/**
 * Picks a deterministic unit vector perpendicular to `dir` (never zero-length or NaN).
 */
function pickPerpendicularUnit(dir: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
  if (Math.abs(dir.y) < 0.9) {
    out.set(0, 1, 0);
  } else {
    out.set(1, 0, 0);
  }
  out.cross(dir);
  return safeNormalize(out, 1, 0, 0);
}

// ---------------------------------------------------------------------------
// 1. Swing-Twist Decomposition (Pure Math Utility for Stage B)
// ---------------------------------------------------------------------------

/**
 * Decomposes a relative bone rotation quaternion `qRel` into swing and twist
 * around `twistAxis` (must be non-zero). Satisfies `qRel ≈ outSwing * outTwist`.
 * Safe for 180° flips and zero rotations (no NaN/Infinity).
 */
export function decomposeSwingTwist(
  qRel: THREE.Quaternion,
  twistAxis: THREE.Vector3,
  outSwing: THREE.Quaternion,
  outTwist: THREE.Quaternion,
): { twistAngleRad: number; swingAngleRad: number } {
  _qSwingAxis.copy(twistAxis);
  safeNormalize(_qSwingAxis, 0, 1, 0);

  // Project vector part of qRel onto twist axis
  _qProj.set(qRel.x, qRel.y, qRel.z);
  const dot = _qProj.dot(_qSwingAxis);
  outTwist.set(
    _qSwingAxis.x * dot,
    _qSwingAxis.y * dot,
    _qSwingAxis.z * dot,
    qRel.w,
  );

  const twistLenSq = outTwist.lengthSq();
  if (twistLenSq < 1e-12) {
    // Pure 180° swing perpendicular to twist axis
    outTwist.set(0, 0, 0, 1);
    outSwing.copy(qRel).normalize();
  } else {
    const invLen = 1 / Math.sqrt(twistLenSq);
    outTwist.set(
      outTwist.x * invLen,
      outTwist.y * invLen,
      outTwist.z * invLen,
      outTwist.w * invLen,
    );
    if (outTwist.w < 0) {
      outTwist.set(-outTwist.x, -outTwist.y, -outTwist.z, -outTwist.w);
    }
    // outSwing = qRel * inv(outTwist)
    _tmpInvQuat.copy(outTwist).invert();
    outSwing.multiplyQuaternions(qRel, _tmpInvQuat).normalize();
    if (outSwing.w < 0) {
      outSwing.set(-outSwing.x, -outSwing.y, -outSwing.z, -outSwing.w);
    }
  }

  const twistSin = Math.hypot(outTwist.x, outTwist.y, outTwist.z);
  const twistSign =
    outTwist.x * _qSwingAxis.x + outTwist.y * _qSwingAxis.y + outTwist.z * _qSwingAxis.z >= 0
      ? 1
      : -1;
  const twistAngleRad = 2 * Math.atan2(twistSin, outTwist.w) * twistSign;
  const swingSin = Math.hypot(outSwing.x, outSwing.y, outSwing.z);
  const swingAngleRad = 2 * Math.atan2(swingSin, outSwing.w);

  return { twistAngleRad, swingAngleRad };
}

// ---------------------------------------------------------------------------
// 2. Core Analytical Collision Mathematics
// ---------------------------------------------------------------------------

/**
 * Fast broadphase bounding-sphere overlap check (zero allocations).
 */
export function boundingSpheresOverlap(
  centerA: THREE.Vector3,
  radiusA: number,
  centerB: THREE.Vector3,
  radiusB: number,
  margin = 0,
): boolean {
  const dx = centerA.x - centerB.x;
  const dy = centerA.y - centerB.y;
  const dz = centerA.z - centerB.z;
  const rSum = Math.max(0, radiusA) + Math.max(0, radiusB) + Math.max(0, margin);
  return dx * dx + dy * dy + dz * dz <= rSum * rSum;
}

/**
 * Robust closest points between line segments [a0, a1] and [b0, b1].
 * Based on Christer Ericson's Real-Time Collision Detection §5.1.9.
 * Safely handles:
 *  - zero-length segments (point-point, point-segment)
 *  - parallel / collinear segments
 *  - endpoint clamping in [0, 1]
 */
export function closestPointsOnSegments(
  a0: THREE.Vector3,
  a1: THREE.Vector3,
  b0: THREE.Vector3,
  b1: THREE.Vector3,
  outA: THREE.Vector3,
  outB: THREE.Vector3,
): { s: number; t: number; distSq: number } {
  const d1x = a1.x - a0.x;
  const d1y = a1.y - a0.y;
  const d1z = a1.z - a0.z;
  const d2x = b1.x - b0.x;
  const d2y = b1.y - b0.y;
  const d2z = b1.z - b0.z;
  const rx = a0.x - b0.x;
  const ry = a0.y - b0.y;
  const rz = a0.z - b0.z;

  const a = d1x * d1x + d1y * d1y + d1z * d1z;
  const e = d2x * d2x + d2y * d2y + d2z * d2z;
  const f = d2x * rx + d2y * ry + d2z * rz;

  let s = 0;
  let t = 0;

  if (a <= PARALLEL_EPS && e <= PARALLEL_EPS) {
    // Both segments degenerate to points
    s = 0;
    t = 0;
  } else if (a <= PARALLEL_EPS) {
    // Segment A degenerates to point
    s = 0;
    t = clamp(f / e, 0, 1);
  } else {
    const c = d1x * rx + d1y * ry + d1z * rz;
    if (e <= PARALLEL_EPS) {
      // Segment B degenerates to point
      t = 0;
      s = clamp(-c / a, 0, 1);
    } else {
      // General non-degenerate case
      const b = d1x * d2x + d1y * d2y + d1z * d2z;
      const denom = a * e - b * b;

      if (denom > PARALLEL_EPS * (a * e)) {
        // Non-parallel segments: solve unconstrained closest s, clamp to [0, 1]
        s = clamp((b * f - c * e) / denom, 0, 1);
      } else {
        // Nearly parallel / collinear: pick midpoint of overlap interval for smooth normal stability
        const projB0 = -c / a;
        const projB1 = (b - c) / a;
        const lo = Math.max(0, Math.min(projB0, projB1));
        const hi = Math.min(1, Math.max(projB0, projB1));
        s = lo <= hi ? 0.5 * (lo + hi) : clamp(0.5 * (projB0 + projB1), 0, 1);
      }

      // Compute closest t on segment B for chosen s
      const tNom = b * s + f;
      if (tNom < 0) {
        t = 0;
        s = clamp(-c / a, 0, 1);
      } else if (tNom > e) {
        t = 1;
        s = clamp((b - c) / a, 0, 1);
      } else {
        t = tNom / e;
      }
    }
  }

  outA.set(a0.x + d1x * s, a0.y + d1y * s, a0.z + d1z * s);
  outB.set(b0.x + d2x * t, b0.y + d2y * t, b0.z + d2z * t);

  const dx = outA.x - outB.x;
  const dy = outA.y - outB.y;
  const dz = outA.z - outB.z;
  return { s, t, distSq: dx * dx + dy * dy + dz * dz };
}

/**
 * Exact Euclidean distance between two line segments.
 */
export function segmentToSegmentDistance(
  a0: THREE.Vector3,
  a1: THREE.Vector3,
  b0: THREE.Vector3,
  b1: THREE.Vector3,
): number {
  const { distSq } = closestPointsOnSegments(a0, a1, b0, b1, _tmpA, _tmpB);
  return Math.sqrt(Math.max(0, distSq));
}

/**
 * Computes exact (uniform) or refined (tapered) capsule-to-capsule collision.
 * Output `normal` points from capsule B outward toward capsule A.
 * Safe for zero-length capsules (spheres), parallel capsules, and intersecting centerlines.
 */
export function capsuleToCapsuleCollision(
  a0: THREE.Vector3,
  a1: THREE.Vector3,
  rA0: number,
  rA1: number,
  b0: THREE.Vector3,
  b1: THREE.Vector3,
  rB0: number,
  rB1: number,
  out: RawContactResult,
  fallbackNormal?: THREE.Vector3,
): boolean {
  const safeRA0 = Math.max(0, rA0);
  const safeRA1 = Math.max(0, rA1);
  const safeRB0 = Math.max(0, rB0);
  const safeRB1 = Math.max(0, rB1);

  const segRes = closestPointsOnSegments(a0, a1, b0, b1, _tmpA, _tmpB);
  let s = segRes.s;
  let t = segRes.t;

  const isTapered = Math.abs(safeRA1 - safeRA0) > 1e-5 || Math.abs(safeRB1 - safeRB0) > 1e-5;
  if (isTapered) {
    // Refine (s, t) to minimize signed surface distance: dist(A(s), B(t)) - rA(s) - rB(t).
    // Uses bounded golden/coordinate refinement so strong tapers (thighs, forearms, feet) stay exact.
    const evalSigned = (su: number, tv: number): number => {
      _tmpC.lerpVectors(a0, a1, su);
      _tmpD.lerpVectors(b0, b1, tv);
      const rA = safeRA0 + (safeRA1 - safeRA0) * su;
      const rB = safeRB0 + (safeRB1 - safeRB0) * tv;
      return _tmpC.distanceTo(_tmpD) - (rA + rB);
    };

    let bestVal = evalSigned(s, t);
    // Test all 4 endpoint corners + projections as seeds so strongly tapered parallel
    // capsules always find the true deepest contact at the wide end.
    const seeds: Array<[number, number]> = [
      [0, 0],
      [1, 1],
      [0, t],
      [1, t],
      [s, 0],
      [s, 1],
    ];
    for (const [ss, tt] of seeds) {
      const v = evalSigned(ss, tt);
      if (v < bestVal) {
        bestVal = v;
        s = ss;
        t = tt;
      }
    }

    let step = 0.2;
    for (let iter = 0; iter < 5; iter++) {
      for (const ds of [-step, step]) {
        const sn = clamp(s + ds, 0, 1);
        const v = evalSigned(sn, t);
        if (v < bestVal) {
          bestVal = v;
          s = sn;
        }
      }
      for (const dt of [-step, step]) {
        const tn = clamp(t + dt, 0, 1);
        const v = evalSigned(s, tn);
        if (v < bestVal) {
          bestVal = v;
          t = tn;
        }
      }
      step *= 0.5;
    }

    _tmpA.lerpVectors(a0, a1, s);
    _tmpB.lerpVectors(b0, b1, t);
  }

  const rA = safeRA0 + (safeRA1 - safeRA0) * s;
  const rB = safeRB0 + (safeRB1 - safeRB0) * t;

  _tmpN.subVectors(_tmpA, _tmpB);
  const centerDist = _tmpN.length();

  if (centerDist > EPS) {
    _tmpN.divideScalar(centerDist);
  } else {
    // Centerlines intersect exactly: build stable perpendicular normal from segment directions
    _tmpC.subVectors(a1, a0);
    _tmpD.subVectors(b1, b0);
    _tmpCross.crossVectors(_tmpC, _tmpD);
    if (_tmpCross.lengthSq() > PARALLEL_EPS) {
      _tmpN.copy(_tmpCross);
      safeNormalize(_tmpN, 1, 0, 0);
    } else if (fallbackNormal && fallbackNormal.lengthSq() > EPS) {
      _tmpN.copy(fallbackNormal);
      safeNormalize(_tmpN, 1, 0, 0);
    } else if (_tmpC.lengthSq() > PARALLEL_EPS) {
      pickPerpendicularUnit(safeNormalize(_tmpC, 0, 1, 0), _tmpN);
    } else if (_tmpD.lengthSq() > PARALLEL_EPS) {
      pickPerpendicularUnit(safeNormalize(_tmpD, 0, 1, 0), _tmpN);
    } else {
      _tmpN.set(1, 0, 0);
    }
  }

  const signedDistance = centerDist - (rA + rB);
  const depth = -signedDistance;

  out.colliding = depth > 0;
  out.depth = depth > 0 ? depth : 0;
  out.distance = signedDistance;
  out.normal.copy(_tmpN);
  // Surface points: move from center along normal toward the opposing capsule
  out.pointA.copy(_tmpA).addScaledVector(_tmpN, -rA);
  out.pointB.copy(_tmpB).addScaledVector(_tmpN, rB);
  out.paramA = s;
  out.paramB = t;

  return out.colliding;
}

/**
 * Exact closest point, outward unit surface normal, and signed distance from
 * a point `pLocal` to an axis-aligned ellipsoid centered at `center` with semi-axes `radii`.
 *
 * Uses David Eberly's robust safeguarded 1D root-finder in the positive octant:
 *   F(t) = (e0*y0 / (t + e0^2))^2 + (e1*y1 / (t + e1^2))^2 + (e2*y2 / (t + e2^2))^2 - 1 = 0
 *
 * Guaranteed convergent with zero NaN/Infinity at exact center, surface, and poles.
 */
export function pointToEllipsoid(
  pLocal: THREE.Vector3,
  center: THREE.Vector3,
  radii: THREE.Vector3,
  outClosest: THREE.Vector3,
  outNormal: THREE.Vector3,
): { signedDistance: number; ratio: number } {
  const e0 = Math.max(1e-4, radii.x);
  const e1 = Math.max(1e-4, radii.y);
  const e2 = Math.max(1e-4, radii.z);

  const px = pLocal.x - center.x;
  const py = pLocal.y - center.y;
  const pz = pLocal.z - center.z;

  // Normalized elliptical ratio (< 1 inside, = 1 surface, > 1 outside)
  const nx = px / e0;
  const ny = py / e1;
  const nz = pz / e2;
  const ratioSq = nx * nx + ny * ny + nz * nz;
  const ratio = Math.sqrt(ratioSq);

  // Exact center degenerate case: exit along shortest semi-axis
  if (px * px + py * py + pz * pz < 1e-14) {
    if (e0 <= e1 && e0 <= e2) {
      outClosest.set(center.x + e0, center.y, center.z);
      outNormal.set(1, 0, 0);
      return { signedDistance: -e0, ratio: 0 };
    }
    if (e2 <= e1) {
      outClosest.set(center.x, center.y, center.z + e2);
      outNormal.set(0, 0, 1);
      return { signedDistance: -e2, ratio: 0 };
    }
    outClosest.set(center.x, center.y + e1, center.z);
    outNormal.set(0, 1, 0);
    return { signedDistance: -e1, ratio: 0 };
  }

  // Reflect into first octant for numerical symmetry
  const sx = px < 0 ? -1 : 1;
  const sy = py < 0 ? -1 : 1;
  const sz = pz < 0 ? -1 : 1;
  const y0 = Math.abs(px);
  const y1 = Math.abs(py);
  const y2 = Math.abs(pz);

  const e0sq = e0 * e0;
  const e1sq = e1 * e1;
  const e2sq = e2 * e2;

  const z0 = y0 / e0;
  const z1 = y1 / e1;
  const z2 = y2 / e2;

  // Order semi-axes indirectly to handle poles / exact axis planes safely
  const g = ratioSq - 1;
  let cx = 0;
  let cy = 0;
  let cz = 0;

  // Check if point lies on or extremely close to any principal plane
  const epsPlane = 1e-12;
  if (Math.abs(g) < 1e-10) {
    // Already on ellipsoid surface
    cx = y0;
    cy = y1;
    cz = y2;
  } else {
    // Handle exact pole / axis cases where one or more coordinates are 0
    // Eberly's lower bound t0 guarantees t + e_i^2 > 0 for every non-zero axis
    let t0 = -Math.min(e0sq, e1sq, e2sq);
    let maxAxis = 0;
    let maxEsq = e0sq;
    if (e1sq > maxEsq) {
      maxEsq = e1sq;
      maxAxis = 1;
    }
    if (e2sq > maxEsq) {
      maxEsq = e2sq;
      maxAxis = 2;
    }

    // Tight safe lower/upper bracket on t (Eberly 2013)
    const minNonZeroEsq = Math.min(
      y0 > epsPlane ? e0sq : Infinity,
      y1 > epsPlane ? e1sq : Infinity,
      y2 > epsPlane ? e2sq : Infinity,
    );
    const minNonZeroE = Number.isFinite(minNonZeroEsq) ? Math.sqrt(minNonZeroEsq) : 0;

    if (g > 0) {
      t0 = 0;
    } else {
      t0 = Number.isFinite(minNonZeroEsq) ? -minNonZeroEsq + minNonZeroE * 0 : -e0sq;
      // For interior points on a principal plane (say y_i = 0), test whether closest point lies on the plane
      const minEsqAll = Math.min(e0sq, e1sq, e2sq);
      const tPlaneTest = -minEsqAll;
      // Compute safe lower bound from smallest non-zero axis
      t0 = -(minNonZeroEsq > 0 && Number.isFinite(minNonZeroEsq) ? minNonZeroEsq : minEsqAll);

      // Special exact interior pole / plane projection (when point lies strictly inside near a symmetry plane)
      const checkAxisZero = (
        yi: number,
        ei: number,
        ya: number,
        ea: number,
        yb: number,
        eb: number,
      ): { hit: boolean; xi: number; xa: number; xb: number } => {
        if (yi > epsPlane) return { hit: false, xi: 0, xa: 0, xb: 0 };
        const eDiffA = ea * ea - ei * ei;
        const eDiffB = eb * eb - ei * ei;
        const ra = eDiffA > 0 ? (ea * ya) / eDiffA : Infinity;
        const rb = eDiffB > 0 ? (eb * yb) / eDiffB : Infinity;
        const disc = ra * ra + rb * rb;
        if (disc < 1 - 1e-12 && eDiffA >= 0 && eDiffB >= 0) {
          // Closest point lies strictly off the plane with non-zero xi
          const xi = ei * Math.sqrt(Math.max(0, 1 - disc));
          const xa = eDiffA > 0 ? ea * ra : 0;
          const xb = eDiffB > 0 ? eb * rb : 0;
          return { hit: true, xi, xa, xb };
        }
        return { hit: false, xi: 0, xa: 0, xb: 0 };
      };

      // Check shortest axis first (exact Eberly interior disk case for poles!)
      let solvedInterior = false;
      const minIs0 = e0 <= e1 && e0 <= e2;
      const minIs1 = !minIs0 && e1 <= e2;
      if (minIs0) {
        const res = checkAxisZero(y0, e0, y1, e1, y2, e2);
        if (res.hit) {
          cx = res.xi;
          cy = res.xa;
          cz = res.xb;
          solvedInterior = true;
        }
      } else if (minIs1) {
        const res = checkAxisZero(y1, e1, y0, e0, y2, e2);
        if (res.hit) {
          cx = res.xa;
          cy = res.xi;
          cz = res.xb;
          solvedInterior = true;
        }
      } else {
        const res = checkAxisZero(y2, e2, y0, e0, y1, e1);
        if (res.hit) {
          cx = res.xa;
          cy = res.xb;
          cz = res.xi;
          solvedInterior = true;
        }
      }

      if (solvedInterior) {
        outClosest.set(center.x + sx * cx, center.y + sy * cy, center.z + sz * cz);
        outNormal.set(
          (sx * cx) / e0sq,
          (sy * cy) / e1sq,
          (sz * cz) / e2sq,
        );
        safeNormalize(outNormal, sx, sy, sz);
        const dx = pLocal.x - outClosest.x;
        const dy = pLocal.y - outClosest.y;
        const dz = pLocal.z - outClosest.z;
        const dist = Math.hypot(dx, dy, dz);
        return { signedDistance: -dist, ratio };
      }
      void tPlaneTest;
    }

    // Safe strictly-increasing bracket [lo, hi] where F(lo) > 0 and F(hi) < 0
    const r0 = e0sq;
    const r1 = e1sq;
    const r2 = e2sq;
    const n0 = e0 * y0;
    const n1 = e1 * y1;
    const n2 = e2 * y2;

    const evalF = (tVal: number): number => {
      let sum = 0;
      if (y0 > epsPlane) {
        const v = n0 / (tVal + r0);
        sum += v * v;
      }
      if (y1 > epsPlane) {
        const v = n1 / (tVal + r1);
        sum += v * v;
      }
      if (y2 > epsPlane) {
        const v = n2 / (tVal + r2);
        sum += v * v;
      }
      return sum - 1;
    };

    const evalDF = (tVal: number): number => {
      let sum = 0;
      if (y0 > epsPlane) {
        const d = tVal + r0;
        sum -= (2 * n0 * n0) / (d * d * d);
      }
      if (y1 > epsPlane) {
        const d = tVal + r1;
        sum -= (2 * n1 * n1) / (d * d * d);
      }
      if (y2 > epsPlane) {
        const d = tVal + r2;
        sum -= (2 * n2 * n2) / (d * d * d);
      }
      return sum;
    };

    let lo = t0 + Math.max(1e-12, Math.abs(t0) * 1e-12);
    // For interior points, push lo slightly past the singularity until F(lo) > 0 or finite
    let hi = g > 0 ? Math.hypot(n0, n1, n2) - Math.min(r0, r1, r2) : 0;
    if (hi < lo) hi = lo + Math.max(e0, e1, e2);

    // Ensure valid F(lo) >= 0 and F(hi) <= 0
    if (g < 0) {
      // Shift lo closer to singularity while staying strictly greater than -minNonZeroEsq
      const sing = Number.isFinite(minNonZeroEsq) ? -minNonZeroEsq : -Math.min(r0, r1, r2);
      const minScale = Math.hypot(
        y0 > epsPlane ? n0 : 0,
        y1 > epsPlane ? n1 : 0,
        y2 > epsPlane ? n2 : 0,
      );
      lo = sing + Math.max(1e-12, minScale * 1e-6);
      if (evalF(lo) < 0) {
        lo = sing + 1e-12;
      }
      hi = 0;
    } else {
      lo = 0;
      hi = Math.max(1e-6, Math.hypot(n0, n1, n2) - Math.min(r0, r1, r2));
      while (evalF(hi) > 0) {
        hi = hi * 2 + 1e-4;
        if (hi > 1e8) break;
      }
    }

    // Safeguarded Newton-Raphson + bisection (converges to < 1e-9 in ~5-8 iterations)
    let t = 0.5 * (lo + hi);
    for (let iter = 0; iter < 32; iter++) {
      const fVal = evalF(t);
      if (Math.abs(fVal) < 1e-9 || Math.abs(hi - lo) < 1e-11) break;
      if (fVal > 0) lo = t;
      else hi = t;

      const dfVal = evalDF(t);
      if (Number.isFinite(dfVal) && Math.abs(dfVal) > 1e-14) {
        const next = t - fVal / dfVal;
        if (next > lo && next < hi && Number.isFinite(next)) {
          t = next;
          continue;
        }
      }
      t = 0.5 * (lo + hi);
    }

    cx = y0 > epsPlane ? (r0 * y0) / (t + r0) : 0;
    cy = y1 > epsPlane ? (r1 * y1) / (t + r1) : 0;
    cz = y2 > epsPlane ? (r2 * y2) / (t + r2) : 0;

    // Final safety projection onto surface for tiny numerical drift near extreme poles
    const cLen = Math.hypot(cx / e0, cy / e1, cz / e2);
    if (cLen > EPS) {
      cx /= cLen;
      cy /= cLen;
      cz /= cLen;
    } else {
      cx = maxAxis === 0 ? e0 : 0;
      cy = maxAxis === 1 ? e1 : 0;
      cz = maxAxis === 2 ? e2 : 0;
    }
    void z0;
    void z1;
    void z2;
  }

  outClosest.set(center.x + sx * cx, center.y + sy * cy, center.z + sz * cz);

  // Analytical outward ellipsoid surface normal = normalize( (x/rx^2, y/ry^2, z/rz^2) )
  outNormal.set(
    (sx * cx) / (e0 * e0),
    (sy * cy) / (e1 * e1),
    (sz * cz) / (e2 * e2),
  );
  safeNormalize(outNormal, sx * nx, sy * ny, sz * nz);

  const dx = pLocal.x - outClosest.x;
  const dy = pLocal.y - outClosest.y;
  const dz = pLocal.z - outClosest.z;
  const dist = Math.hypot(dx, dy, dz);
  const signedDistance = ratio < 1 ? -dist : dist;

  return { signedDistance, ratio };
}

/**
 * Exact point-to-rounded-oriented-box SDF in local box space (used for palms).
 */
export function pointToOrientedBox(
  pLocal: THREE.Vector3,
  center: THREE.Vector3,
  halfExtents: THREE.Vector3,
  rounding: number,
  outClosest: THREE.Vector3,
  outNormal: THREE.Vector3,
): { signedDistance: number } {
  const hx = Math.max(1e-4, halfExtents.x);
  const hy = Math.max(1e-4, halfExtents.y);
  const hz = Math.max(1e-4, halfExtents.z);
  const bevel = Math.max(0, rounding);

  const lx = pLocal.x - center.x;
  const ly = pLocal.y - center.y;
  const lz = pLocal.z - center.z;

  const qx = clamp(lx, -hx, hx);
  const qy = clamp(ly, -hy, hy);
  const qz = clamp(lz, -hz, hz);

  const dx = lx - qx;
  const dy = ly - qy;
  const dz = lz - qz;
  const outsideDistSq = dx * dx + dy * dy + dz * dz;

  if (outsideDistSq > 1e-14) {
    const outsideDist = Math.sqrt(outsideDistSq);
    outNormal.set(dx / outsideDist, dy / outsideDist, dz / outsideDist);
    outClosest.set(
      center.x + qx + outNormal.x * bevel,
      center.y + qy + outNormal.y * bevel,
      center.z + qz + outNormal.z * bevel,
    );
    return { signedDistance: outsideDist - bevel };
  }

  // Inside inner box: exit along closest face
  const distPosX = hx - lx;
  const distNegX = hx + lx;
  const distPosY = hy - ly;
  const distNegY = hy + ly;
  const distPosZ = hz - lz;
  const distNegZ = hz + lz;

  let minD = distPosX;
  let nx = 1;
  let ny = 0;
  let nz = 0;
  let sx = hx;
  let sy = ly;
  let sz = lz;

  if (distNegX < minD) {
    minD = distNegX;
    nx = -1;
    ny = 0;
    nz = 0;
    sx = -hx;
    sy = ly;
    sz = lz;
  }
  if (distPosY < minD) {
    minD = distPosY;
    nx = 0;
    ny = 1;
    nz = 0;
    sx = lx;
    sy = hy;
    sz = lz;
  }
  if (distNegY < minD) {
    minD = distNegY;
    nx = 0;
    ny = -1;
    nz = 0;
    sx = lx;
    sy = -hy;
    sz = lz;
  }
  if (distPosZ < minD) {
    minD = distPosZ;
    nx = 0;
    ny = 0;
    nz = 1;
    sx = lx;
    sy = ly;
    sz = hz;
  }
  if (distNegZ < minD) {
    minD = distNegZ;
    nx = 0;
    ny = 0;
    nz = -1;
    sx = lx;
    sy = ly;
    sz = -hz;
  }

  outNormal.set(nx, ny, nz);
  outClosest.set(
    center.x + sx + nx * bevel,
    center.y + sy + ny * bevel,
    center.z + sz + nz * bevel,
  );
  return { signedDistance: -(minD + bevel) };
}

/**
 * Segment (tapered capsule) vs Ellipsoid collision approximation.
 * Uses 5 stratified samples across t ∈ [0, 1] followed by golden-section search
 * refinement inside the best interval, eliminating discrete midpoint tunneling.
 * Properly handles bone world scale without distorting push normals.
 */
export function segmentToEllipsoidCollision(
  worldSegA: THREE.Vector3,
  worldSegB: THREE.Vector3,
  segRadiusA: number,
  segRadiusB: number,
  ellipLocalCenter: THREE.Vector3,
  ellipLocalRadii: THREE.Vector3,
  ellipWorldPos: THREE.Vector3,
  ellipWorldQuat: THREE.Quaternion,
  ellipWorldScale: THREE.Vector3,
  out: RawContactResult,
): boolean {
  const sx = Math.max(1e-4, Math.abs(ellipWorldScale.x));
  const sy = Math.max(1e-4, Math.abs(ellipWorldScale.y));
  const sz = Math.max(1e-4, Math.abs(ellipWorldScale.z));

  // Scale semi-axes and local center into world-unit orthonormal frame so distances & normals are metric-exact
  _tmpE.set(
    ellipLocalRadii.x * sx,
    ellipLocalRadii.y * sy,
    ellipLocalRadii.z * sz,
  );
  _tmpD.set(
    ellipLocalCenter.x * sx,
    ellipLocalCenter.y * sy,
    ellipLocalCenter.z * sz,
  );
  _tmpInvQuat.copy(ellipWorldQuat).invert();

  // Transform segment endpoints into ellipsoid's rotated-only (orthonormal, unscaled) frame
  _tmpSegA.subVectors(worldSegA, ellipWorldPos).applyQuaternion(_tmpInvQuat);
  _tmpSegB.subVectors(worldSegB, ellipWorldPos).applyQuaternion(_tmpInvQuat);

  const safeRA = Math.max(0, segRadiusA);
  const safeRB = Math.max(0, segRadiusB);

  const evalAt = (t: number): number => {
    _tmpPtLocal.lerpVectors(_tmpSegA, _tmpSegB, t);
    const r = safeRA + (safeRB - safeRA) * t;
    const res = pointToEllipsoid(_tmpPtLocal, _tmpD, _tmpE, _tmpCloseLocal, _tmpNormLocal);
    return res.signedDistance - r;
  };

  // Stratified coarse pass (handles degenerate zero-length segments naturally)
  const isDegenerate = _tmpSegA.distanceToSquared(_tmpSegB) < 1e-12;
  let bestT = 0;
  let bestVal = evalAt(0);

  if (!isDegenerate) {
    const samples = 4;
    for (let i = 1; i <= samples; i++) {
      const t = i / samples;
      const v = evalAt(t);
      if (v < bestVal) {
        bestVal = v;
        bestT = t;
      }
    }

    // Golden-section search inside [bestT - 0.25, bestT + 0.25] clamped to [0, 1]
    let lo = Math.max(0, bestT - 0.25);
    let hi = Math.min(1, bestT + 0.25);
    let c = hi - (hi - lo) * GOLDEN_INV_PHI;
    let d = lo + (hi - lo) * GOLDEN_INV_PHI;
    let fc = evalAt(c);
    let fd = evalAt(d);

    for (let iter = 0; iter < 6; iter++) {
      if (fc < fd) {
        hi = d;
        d = c;
        fd = fc;
        c = hi - (hi - lo) * GOLDEN_INV_PHI;
        fc = evalAt(c);
      } else {
        lo = c;
        c = d;
        fc = fd;
        d = lo + (hi - lo) * GOLDEN_INV_PHI;
        fd = evalAt(d);
      }
    }
    const candT = fc < fd ? c : d;
    const candVal = Math.min(fc, fd);
    if (candVal < bestVal) {
      bestVal = candVal;
      bestT = candT;
    }
  }

  // Final evaluation at bestT to populate exact contact normal & surface points
  _tmpPtLocal.lerpVectors(_tmpSegA, _tmpSegB, bestT);
  const segR = safeRA + (safeRB - safeRA) * bestT;
  const finalRes = pointToEllipsoid(_tmpPtLocal, _tmpD, _tmpE, _tmpCloseLocal, _tmpNormLocal);

  const signedDist = finalRes.signedDistance - segR;
  const depth = -signedDist;

  // Map normal and closest points back into world space (pure rotation — zero scale distortion!)
  _tmpBestNorm.copy(_tmpNormLocal).applyQuaternion(ellipWorldQuat);
  safeNormalize(_tmpBestNorm, 0, 1, 0);

  _tmpBestPtB.copy(_tmpCloseLocal).applyQuaternion(ellipWorldQuat).add(ellipWorldPos);
  _tmpBestPtA.lerpVectors(worldSegA, worldSegB, bestT).addScaledVector(_tmpBestNorm, -segR);

  out.colliding = depth > 0;
  out.depth = depth > 0 ? depth : 0;
  out.distance = signedDist;
  out.normal.copy(_tmpBestNorm);
  out.pointA.copy(_tmpBestPtA);
  out.pointB.copy(_tmpBestPtB);
  out.paramA = bestT;
  out.paramB = 0;

  return out.colliding;
}

/**
 * Segment (tapered capsule) vs Rounded Oriented Box collision approximation.
 */
export function segmentToOrientedBoxCollision(
  worldSegA: THREE.Vector3,
  worldSegB: THREE.Vector3,
  segRadiusA: number,
  segRadiusB: number,
  boxLocalCenter: THREE.Vector3,
  boxLocalHalfExtents: THREE.Vector3,
  boxRounding: number,
  boxWorldPos: THREE.Vector3,
  boxWorldQuat: THREE.Quaternion,
  boxWorldScale: THREE.Vector3,
  out: RawContactResult,
): boolean {
  const sx = Math.max(1e-4, Math.abs(boxWorldScale.x));
  const sy = Math.max(1e-4, Math.abs(boxWorldScale.y));
  const sz = Math.max(1e-4, Math.abs(boxWorldScale.z));
  const avgS = (sx + sy + sz) / 3;

  _tmpE.set(
    boxLocalHalfExtents.x * sx,
    boxLocalHalfExtents.y * sy,
    boxLocalHalfExtents.z * sz,
  );
  _tmpD.set(
    boxLocalCenter.x * sx,
    boxLocalCenter.y * sy,
    boxLocalCenter.z * sz,
  );
  const bevel = Math.max(0, boxRounding) * avgS;
  _tmpInvQuat.copy(boxWorldQuat).invert();

  _tmpSegA.subVectors(worldSegA, boxWorldPos).applyQuaternion(_tmpInvQuat);
  _tmpSegB.subVectors(worldSegB, boxWorldPos).applyQuaternion(_tmpInvQuat);

  const safeRA = Math.max(0, segRadiusA);
  const safeRB = Math.max(0, segRadiusB);

  const evalAt = (t: number): number => {
    _tmpPtLocal.lerpVectors(_tmpSegA, _tmpSegB, t);
    const r = safeRA + (safeRB - safeRA) * t;
    const res = pointToOrientedBox(_tmpPtLocal, _tmpD, _tmpE, bevel, _tmpCloseLocal, _tmpNormLocal);
    return res.signedDistance - r;
  };

  const isDegenerate = _tmpSegA.distanceToSquared(_tmpSegB) < 1e-12;
  let bestT = 0;
  let bestVal = evalAt(0);
  if (!isDegenerate) {
    for (let i = 1; i <= 4; i++) {
      const t = i / 4;
      const v = evalAt(t);
      if (v < bestVal) {
        bestVal = v;
        bestT = t;
      }
    }
    let lo = Math.max(0, bestT - 0.25);
    let hi = Math.min(1, bestT + 0.25);
    let c = hi - (hi - lo) * GOLDEN_INV_PHI;
    let d = lo + (hi - lo) * GOLDEN_INV_PHI;
    let fc = evalAt(c);
    let fd = evalAt(d);
    for (let iter = 0; iter < 6; iter++) {
      if (fc < fd) {
        hi = d;
        d = c;
        fd = fc;
        c = hi - (hi - lo) * GOLDEN_INV_PHI;
        fc = evalAt(c);
      } else {
        lo = c;
        c = d;
        fc = fd;
        d = lo + (hi - lo) * GOLDEN_INV_PHI;
        fd = evalAt(d);
      }
    }
    if (Math.min(fc, fd) < bestVal) {
      bestT = fc < fd ? c : d;
    }
  }

  _tmpPtLocal.lerpVectors(_tmpSegA, _tmpSegB, bestT);
  const segR = safeRA + (safeRB - safeRA) * bestT;
  const finalRes = pointToOrientedBox(_tmpPtLocal, _tmpD, _tmpE, bevel, _tmpCloseLocal, _tmpNormLocal);
  const signedDist = finalRes.signedDistance - segR;
  const depth = -signedDist;

  _tmpBestNorm.copy(_tmpNormLocal).applyQuaternion(boxWorldQuat);
  safeNormalize(_tmpBestNorm, 0, 1, 0);
  _tmpBestPtB.copy(_tmpCloseLocal).applyQuaternion(boxWorldQuat).add(boxWorldPos);
  _tmpBestPtA.lerpVectors(worldSegA, worldSegB, bestT).addScaledVector(_tmpBestNorm, -segR);

  out.colliding = depth > 0;
  out.depth = depth > 0 ? depth : 0;
  out.distance = signedDist;
  out.normal.copy(_tmpBestNorm);
  out.pointA.copy(_tmpBestPtA);
  out.pointB.copy(_tmpBestPtB);
  out.paramA = bestT;
  out.paramB = 0;

  return out.colliding;
}

/**
 * Evaluates live collision between any two collider shapes using their world frames.
 * Writes result into `out` and returns `true` when penetrating (`depth > 0`).
 * Normal always points from B outward toward A.
 */
export function testShapePairCollision(
  a: WorldShapeFrame,
  b: WorldShapeFrame,
  out: RawContactResult,
): boolean {
  const aIsCap = a.collider.kind === 'capsule' || a.collider.kind === 'tapered_capsule';
  const bIsCap = b.collider.kind === 'capsule' || b.collider.kind === 'tapered_capsule';

  if (aIsCap && bIsCap) {
    return capsuleToCapsuleCollision(
      a.worldA,
      a.worldB,
      a.worldRadiusA,
      a.worldRadiusB,
      b.worldA,
      b.worldB,
      b.worldRadiusA,
      b.worldRadiusB,
      out,
    );
  }

  if (aIsCap && b.collider.kind === 'ellipsoid') {
    return segmentToEllipsoidCollision(
      a.worldA,
      a.worldB,
      a.worldRadiusA,
      a.worldRadiusB,
      b.collider.localCenter,
      b.collider.radii,
      b.worldCenter,
      b.worldQuat,
      b.worldScale,
      out,
    );
  }

  if (bIsCap && a.collider.kind === 'ellipsoid') {
    const hit = segmentToEllipsoidCollision(
      b.worldA,
      b.worldB,
      b.worldRadiusA,
      b.worldRadiusB,
      a.collider.localCenter,
      a.collider.radii,
      a.worldCenter,
      a.worldQuat,
      a.worldScale,
      out,
    );
    // Flip A ↔ B so normal points from B toward A
    out.normal.negate();
    _tmpA.copy(out.pointA);
    out.pointA.copy(out.pointB);
    out.pointB.copy(_tmpA);
    const tp = out.paramA;
    out.paramA = out.paramB;
    out.paramB = tp;
    return hit;
  }

  if (aIsCap && b.collider.kind === 'oriented_box') {
    return segmentToOrientedBoxCollision(
      a.worldA,
      a.worldB,
      a.worldRadiusA,
      a.worldRadiusB,
      b.collider.localCenter,
      b.collider.halfExtents,
      b.collider.rounding,
      b.worldCenter,
      b.worldQuat,
      b.worldScale,
      out,
    );
  }

  if (bIsCap && a.collider.kind === 'oriented_box') {
    const hit = segmentToOrientedBoxCollision(
      b.worldA,
      b.worldB,
      b.worldRadiusA,
      b.worldRadiusB,
      a.collider.localCenter,
      a.collider.halfExtents,
      a.collider.rounding,
      a.worldCenter,
      a.worldQuat,
      a.worldScale,
      out,
    );
    out.normal.negate();
    _tmpA.copy(out.pointA);
    out.pointA.copy(out.pointB);
    out.pointB.copy(_tmpA);
    const tp = out.paramA;
    out.paramA = out.paramB;
    out.paramB = tp;
    return hit;
  }

  // Ellipsoid ↔ Ellipsoid / OrientedBox ↔ Ellipsoid / OrientedBox ↔ OrientedBox:
  // Use conservative oriented sphere/ellipsoid center-line query
  if (a.collider.kind === 'ellipsoid' && b.collider.kind === 'ellipsoid') {
    // Query A's center against B, then offset by A's effective radius along contact normal
    const bHit = segmentToEllipsoidCollision(
      a.worldCenter,
      a.worldCenter,
      0,
      0,
      b.collider.localCenter,
      b.collider.radii,
      b.worldCenter,
      b.worldQuat,
      b.worldScale,
      out,
    );
    void bHit;
    // Measure A's radius along (-normal)
    _tmpN2.copy(out.normal).negate().applyQuaternion(_tmpInvQuat.copy(a.worldQuat).invert());
    const rx = Math.max(1e-4, a.collider.radii.x * Math.abs(a.worldScale.x));
    const ry = Math.max(1e-4, a.collider.radii.y * Math.abs(a.worldScale.y));
    const rz = Math.max(1e-4, a.collider.radii.z * Math.abs(a.worldScale.z));
    const rA = Math.hypot(_tmpN2.x * rx, _tmpN2.y * ry, _tmpN2.z * rz);
    const signedDist = out.distance - rA;
    out.distance = signedDist;
    out.depth = signedDist < 0 ? -signedDist : 0;
    out.colliding = signedDist < 0;
    out.pointA.copy(a.worldCenter).addScaledVector(out.normal, -rA);
    return out.colliding;
  }

  if (a.collider.kind === 'oriented_box' && b.collider.kind === 'ellipsoid') {
    const aRadius = Math.max(a.collider.halfExtents.x, a.collider.halfExtents.z) * Math.max(Math.abs(a.worldScale.x), Math.abs(a.worldScale.z)) + a.collider.rounding;
    const hit = segmentToEllipsoidCollision(
      a.worldCenter,
      a.worldCenter,
      aRadius * 0.72,
      aRadius * 0.72,
      b.collider.localCenter,
      b.collider.radii,
      b.worldCenter,
      b.worldQuat,
      b.worldScale,
      out,
    );
    return hit;
  }

  if (b.collider.kind === 'oriented_box' && a.collider.kind === 'ellipsoid') {
    const bRadius = Math.max(b.collider.halfExtents.x, b.collider.halfExtents.z) * Math.max(Math.abs(b.worldScale.x), Math.abs(b.worldScale.z)) + b.collider.rounding;
    const hit = segmentToEllipsoidCollision(
      b.worldCenter,
      b.worldCenter,
      bRadius * 0.72,
      bRadius * 0.72,
      a.collider.localCenter,
      a.collider.radii,
      a.worldCenter,
      a.worldQuat,
      a.worldScale,
      out,
    );
    out.normal.negate();
    _tmpA.copy(out.pointA);
    out.pointA.copy(out.pointB);
    out.pointB.copy(_tmpA);
    return hit;
  }

  // OrientedBox ↔ OrientedBox (e.g., palm ↔ palm): rounded center distance check
  const ax = a.collider as OrientedBoxCollider;
  const bx = b.collider as OrientedBoxCollider;
  const rA = Math.min(ax.boundingRadius, (ax.halfExtents.y + ax.halfExtents.z) * 0.5 + ax.rounding) * ((Math.abs(a.worldScale.x) + Math.abs(a.worldScale.y) + Math.abs(a.worldScale.z)) / 3);
  const rB = Math.min(bx.boundingRadius, (bx.halfExtents.y + bx.halfExtents.z) * 0.5 + bx.rounding) * ((Math.abs(b.worldScale.x) + Math.abs(b.worldScale.y) + Math.abs(b.worldScale.z)) / 3);
  return capsuleToCapsuleCollision(
    a.worldCenter,
    a.worldCenter,
    rA,
    rA,
    b.worldCenter,
    b.worldCenter,
    rB,
    rB,
    out,
  );
}

// ---------------------------------------------------------------------------
// 3. World-Space Frame Updater
// ---------------------------------------------------------------------------

export function createWorldShapeFrame(collider: ColliderShape): WorldShapeFrame {
  return {
    collider,
    worldCenter: new THREE.Vector3(),
    worldRadius: collider.boundingRadius,
    worldA: new THREE.Vector3(),
    worldB: new THREE.Vector3(),
    worldRadiusA: collider.kind === 'capsule' || collider.kind === 'tapered_capsule' ? collider.radiusA : 0,
    worldRadiusB: collider.kind === 'capsule' || collider.kind === 'tapered_capsule' ? collider.radiusB : 0,
    worldQuat: new THREE.Quaternion(),
    worldScale: new THREE.Vector3(1, 1, 1),
  };
}

/**
 * Updates a single collider's world frame directly from the live `THREE.Bone` hierarchy.
 * Assumes `objectRoot.updateMatrixWorld(true)` has already been called.
 */
export function updateWorldShapeFrame(
  frame: WorldShapeFrame,
  rig: InspectedRig,
): boolean {
  const col = frame.collider;
  const bone = rig.boneMap.get(col.boneName);
  if (!bone) return false;

  bone.matrixWorld.decompose(_tmpWorldPos, _tmpWorldQuat, _tmpWorldScale);
  const avgScale =
    (Math.abs(_tmpWorldScale.x) + Math.abs(_tmpWorldScale.y) + Math.abs(_tmpWorldScale.z)) / 3;
  const safeAvg = avgScale > 1e-4 ? avgScale : 1;

  frame.worldQuat.copy(_tmpWorldQuat);
  frame.worldScale.copy(_tmpWorldScale);

  if (col.kind === 'capsule' || col.kind === 'tapered_capsule') {
    frame.worldA.copy(col.localA).applyMatrix4(bone.matrixWorld);
    const endBone = col.endBoneName ? rig.boneMap.get(col.endBoneName) : undefined;
    if (endBone) {
      endBone.getWorldPosition(_tmpEndPos);
      frame.worldB.copy(_tmpEndPos);
    } else {
      frame.worldB.copy(col.localB).applyMatrix4(bone.matrixWorld);
    }
    frame.worldRadiusA = col.radiusA * safeAvg;
    frame.worldRadiusB = col.radiusB * safeAvg;
    frame.worldCenter.addVectors(frame.worldA, frame.worldB).multiplyScalar(0.5);
    const halfLen = frame.worldA.distanceTo(frame.worldB) * 0.5;
    frame.worldRadius = halfLen + Math.max(frame.worldRadiusA, frame.worldRadiusB);
    return true;
  }

  if (col.kind === 'ellipsoid') {
    frame.worldCenter.copy(col.localCenter).multiply(_tmpWorldScale).applyQuaternion(_tmpWorldQuat).add(_tmpWorldPos);
    const maxS = Math.max(Math.abs(_tmpWorldScale.x), Math.abs(_tmpWorldScale.y), Math.abs(_tmpWorldScale.z));
    frame.worldRadius = Math.max(col.radii.x, col.radii.y, col.radii.z) * (maxS > 1e-4 ? maxS : 1);
    return true;
  }

  if (col.kind === 'oriented_box') {
    frame.worldCenter.copy(col.localCenter).multiply(_tmpWorldScale).applyQuaternion(_tmpWorldQuat).add(_tmpWorldPos);
    const maxS = Math.max(Math.abs(_tmpWorldScale.x), Math.abs(_tmpWorldScale.y), Math.abs(_tmpWorldScale.z));
    frame.worldRadius =
      (Math.hypot(col.halfExtents.x, col.halfExtents.y, col.halfExtents.z) + col.rounding) *
      (maxS > 1e-4 ? maxS : 1);
    return true;
  }

  return false;
}

// ---------------------------------------------------------------------------
// 4. Proportion-Aware Collision Profile Builder
// ---------------------------------------------------------------------------

function computeProfileSignature(objectRoot: THREE.Object3D, rig: InspectedRig): string {
  const props = objectRoot.userData?.proportions as Partial<CharacterProportions> | undefined;
  const pPart = props
    ? [
        props.bodyHeight,
        props.headScale,
        props.headRoundness,
        props.shoulderWidth,
        props.chestSize,
        props.waistWidth,
        props.hipWidth,
        props.armLength,
        props.legLength,
        props.limbThickness,
        props.handSize,
        props.footSize,
      ]
        .map((n) => (typeof n === 'number' ? n.toFixed(3) : '1'))
        .join(',')
    : 'default';

  let meshSig = 0;
  let meshCount = 0;
  objectRoot.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || !m.geometry) return;
    const pos = m.geometry.getAttribute('position');
    if (pos) {
      meshSig = (meshSig * 31 + pos.count) | 0;
      meshCount++;
    }
  });

  // Include root scale/bone rest hash so in-place bone tweaks invalidate cache
  const hipRest = rig.restPoseMap.get('Hips');
  const hipY = hipRest ? hipRest.position.y.toFixed(3) : '0';
  const lHandRest = rig.restPoseMap.get('LeftHand');
  const armY = lHandRest ? lHandRest.position.y.toFixed(3) : '0';
  return `${rig.info.boneCount}|${meshCount}|${meshSig}|${hipY}|${armY}|${pPart}`;
}

function makeTaperedLimbCapsule(
  id: string,
  region: CollisionRegion,
  boneName: string,
  endBoneName: string,
  side: BodySide,
  bodyMesh: THREE.SkinnedMesh | null,
  idxMap: Map<string, number>,
  rig: InspectedRig,
  fallbackRadiusA: number,
  fallbackRadiusB: number,
): CapsuleCollider | null {
  const bone = rig.boneMap.get(boneName);
  const endBone = rig.boneMap.get(endBoneName);
  if (!bone || !endBone) return null;

  const invBone = bone.matrixWorld.clone().invert();
  const localB = endBone.getWorldPosition(new THREE.Vector3()).applyMatrix4(invBone);
  const segLen = localB.length();
  if (segLen < 0.01) return null;

  const segDir = localB.clone().divideScalar(segLen);
  let rA = fallbackRadiusA;
  let rB = fallbackRadiusB;

  if (bodyMesh) {
    const pos = bodyMesh.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
    const si = bodyMesh.geometry.getAttribute('skinIndex') as THREE.BufferAttribute | undefined;
    const sw = bodyMesh.geometry.getAttribute('skinWeight') as THREE.BufferAttribute | undefined;
    const bIdx = idxMap.get(boneName) ?? -1;

    if (pos && si && sw && bIdx >= 0) {
      let proxSum = 0, proxCnt = 0;
      let distSum = 0, distCnt = 0;
      const vt = new THREE.Vector3();
      const perp = new THREE.Vector3();
      for (let i = 0; i < pos.count; i++) {
        let w = 0;
        for (let k = 0; k < 4; k++) {
          if (Math.round(si.getComponent(i, k)) === bIdx) w += sw.getComponent(i, k);
        }
        if (w < 0.6) continue;
        vt.fromBufferAttribute(pos, i).applyMatrix4(bodyMesh.matrixWorld).applyMatrix4(invBone);
        const along = vt.dot(segDir);
        if (along < segLen * 0.08 || along > segLen * 0.92) continue;
        perp.copy(vt).addScaledVector(segDir, -along);
        const rad = perp.length();
        if (rad < 0.01 || rad > 0.35) continue;
        if (along < segLen * 0.45) {
          proxSum += rad;
          proxCnt++;
        } else if (along > segLen * 0.55) {
          distSum += rad;
          distCnt++;
        }
      }
      if (proxCnt >= 6) rA = clamp((proxSum / proxCnt) * 0.92, 0.025, 0.22);
      if (distCnt >= 6) rB = clamp((distSum / distCnt) * 0.92, 0.022, 0.20);
    }
  }

  const center = localB.clone().multiplyScalar(0.5);
  return {
    kind: Math.abs(rA - rB) > 0.002 ? 'tapered_capsule' : 'capsule',
    id,
    region,
    boneName,
    endBoneName,
    side,
    localA: new THREE.Vector3(0, 0, 0),
    localB,
    radiusA: rA,
    radiusB: rB,
    boundingCenterLocal: center,
    boundingRadius: segLen * 0.5 + Math.max(rA, rB),
  };
}

function measureTorsoEllipsoid(
  id: string,
  region: CollisionRegion,
  boneName: 'Hips' | 'Spine' | 'Chest',
  bodyMesh: THREE.SkinnedMesh | null,
  idxMap: Map<string, number>,
  rig: InspectedRig,
  fallbackCenterY: number,
  fallbackRadii: [number, number, number],
): EllipsoidCollider | null {
  const bone = rig.boneMap.get(boneName);
  if (!bone) return null;

  let cx = 0;
  let cy = fallbackCenterY;
  let cz = 0;
  let rx = fallbackRadii[0];
  let ry = fallbackRadii[1];
  let rz = fallbackRadii[2];

  if (bodyMesh) {
    const pos = bodyMesh.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
    const si = bodyMesh.geometry.getAttribute('skinIndex') as THREE.BufferAttribute | undefined;
    const sw = bodyMesh.geometry.getAttribute('skinWeight') as THREE.BufferAttribute | undefined;
    const hipsIdx = idxMap.get('Hips') ?? -1;
    const spineIdx = idxMap.get('Spine') ?? -1;
    const chestIdx = idxMap.get('Chest') ?? -1;
    const ownIdx = idxMap.get(boneName) ?? -1;

    if (pos && si && sw && ownIdx >= 0) {
      const invBone = bone.matrixWorld.clone().invert();
      let minX = Infinity, maxX = -Infinity;
      let minY = Infinity, maxY = -Infinity;
      let minZ = Infinity, maxZ = -Infinity;
      let cnt = 0;
      const vt = new THREE.Vector3();

      for (let i = 0; i < pos.count; i++) {
        let wH = 0, wS = 0, wC = 0;
        for (let k = 0; k < 4; k++) {
          const bi = Math.round(si.getComponent(i, k));
          const w = sw.getComponent(i, k);
          if (bi === hipsIdx) wH += w;
          else if (bi === spineIdx) wS += w;
          else if (bi === chestIdx) wC += w;
        }
        const torsoSum = wH + wS + wC;
        const ownW = boneName === 'Hips' ? wH : boneName === 'Spine' ? wS : wC;
        if (torsoSum < 0.72 || ownW < 0.3) continue;
        vt.fromBufferAttribute(pos, i).applyMatrix4(bodyMesh.matrixWorld).applyMatrix4(invBone);
        if (vt.x < minX) minX = vt.x;
        if (vt.x > maxX) maxX = vt.x;
        if (vt.y < minY) minY = vt.y;
        if (vt.y > maxY) maxY = vt.y;
        if (vt.z < minZ) minZ = vt.z;
        if (vt.z > maxZ) maxZ = vt.z;
        cnt++;
      }

      if (cnt >= 18 && maxX > minX && maxY > minY && maxZ > minZ) {
        // Symmetrize X around anatomical midline (0) for exact L/R parity
        const symHalfX = Math.max(Math.abs(minX), Math.abs(maxX));
        cx = 0;
        cy = (minY + maxY) * 0.5;
        cz = (minZ + maxZ) * 0.5;
        // Keep full upper collar coverage on Chest (no -0.04 gap!)
        rx = clamp(symHalfX * 0.94, 0.1, 0.45);
        ry = clamp((maxY - minY) * 0.54, 0.08, 0.35);
        rz = clamp((maxZ - minZ) * 0.5 * 0.95, 0.08, 0.32);
      }
    }
  }

  return {
    kind: 'ellipsoid',
    id,
    region,
    boneName,
    side: 0,
    localCenter: new THREE.Vector3(cx, cy, cz),
    radii: new THREE.Vector3(rx, ry, rz),
    boundingRadius: Math.max(rx, ry, rz),
  };
}

function measureHeadEllipsoid(
  objectRoot: THREE.Object3D,
  rig: InspectedRig,
): EllipsoidCollider | null {
  const headBone = rig.boneMap.get('Head');
  if (!headBone) return null;

  const invHead = headBone.matrixWorld.clone().invert();
  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;
  let count = 0;
  const tmp = new THREE.Vector3();

  // Strictly measure actual skull/face/jaw geometry — EXCLUDE hair bangs/tufts/crown wave/sideburns/lashes/brows!
  objectRoot.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    if (!/^(Cranium|Lower Jaw|Chin)$/i.test(m.name)) return;
    const pos = m.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
    if (!pos) return;
    const step = Math.max(1, Math.floor(pos.count / 300));
    for (let i = 0; i < pos.count; i += step) {
      tmp.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld).applyMatrix4(invHead);
      if (tmp.x < minX) minX = tmp.x;
      if (tmp.x > maxX) maxX = tmp.x;
      if (tmp.y < minY) minY = tmp.y;
      if (tmp.y > maxY) maxY = tmp.y;
      if (tmp.z < minZ) minZ = tmp.z;
      if (tmp.z > maxZ) maxZ = tmp.z;
      count++;
    }
  });

  if (count < 12 || maxX <= minX || maxY <= minY || maxZ <= minZ) {
    // Safe proportion fallback
    const props = objectRoot.userData?.proportions as Partial<CharacterProportions> | undefined;
    const hs = props?.headScale ?? 1;
    const hr = props?.headRoundness ?? 1;
    const rF = 0.88 + 0.12 * hr;
    const rx = 0.228 * hs * rF;
    const ry = 0.242 * hs;
    const rz = 0.226 * hs;
    return {
      kind: 'ellipsoid',
      id: 'head',
      region: 'head',
      boneName: 'Head',
      side: 0,
      localCenter: new THREE.Vector3(0, 0.155 * hs, -0.008 * hs),
      radii: new THREE.Vector3(rx, ry, rz),
      boundingRadius: Math.max(rx, ry, rz),
    };
  }

  // Slight padding (2mm) for smooth fitted hair cap without inflating around bangs/tuft spikes
  const hairCapPad = 0.006;
  const symHalfX = Math.max(Math.abs(minX), Math.abs(maxX));
  const rx = clamp(symHalfX + hairCapPad, 0.12, 0.52);
  const ry = clamp((maxY - minY) * 0.5 + hairCapPad, 0.14, 0.55);
  const rz = clamp((maxZ - minZ) * 0.5 + hairCapPad, 0.12, 0.52);
  const cy = (minY + maxY) * 0.5;
  const cz = (minZ + maxZ) * 0.5;

  return {
    kind: 'ellipsoid',
    id: 'head',
    region: 'head',
    boneName: 'Head',
    side: 0,
    localCenter: new THREE.Vector3(0, cy, cz),
    radii: new THREE.Vector3(rx, ry, rz),
    boundingRadius: Math.max(rx, ry, rz),
  };
}

function measurePalmOrientedBox(
  side: BodySide,
  label: 'Left' | 'Right',
  handMesh: THREE.SkinnedMesh | null,
  rig: InspectedRig,
  handSize: number,
): OrientedBoxCollider | null {
  const handBone = rig.boneMap.get(`${label}Hand`);
  if (!handBone) return null;

  const invHand = handBone.matrixWorld.clone().invert();
  const mid1 = rig.boneMap.get(`${label}Middle1`);
  let palmLen = 0.095 * handSize;
  if (mid1) {
    palmLen = Math.max(0.06, Math.abs(mid1.getWorldPosition(new THREE.Vector3()).applyMatrix4(invHand).y));
  }

  let hx = 0.018 * handSize;
  let hy = palmLen * 0.44;
  let hz = 0.044 * handSize;
  let cx = 0;
  let cy = -palmLen * 0.5;
  let cz = 0.0;

  if (handMesh) {
    const pos = handMesh.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
    if (pos && pos.count > 0) {
      let minX = Infinity, maxX = -Infinity;
      let minY = Infinity, maxY = -Infinity;
      let minZ = Infinity, maxZ = -Infinity;
      let cnt = 0;
      const vt = new THREE.Vector3();

      for (let i = 0; i < pos.count; i++) {
        vt.fromBufferAttribute(pos, i).applyMatrix4(handMesh.matrixWorld).applyMatrix4(invHand);
        // Restrict strictly to the palm zone (above finger knuckles) so fingers aren't double-counted
        if (vt.y > -0.008 || vt.y < -palmLen * 1.06) continue;
        if (vt.x < minX) minX = vt.x;
        if (vt.x > maxX) maxX = vt.x;
        if (vt.y < minY) minY = vt.y;
        if (vt.y > maxY) maxY = vt.y;
        if (vt.z < minZ) minZ = vt.z;
        if (vt.z > maxZ) maxZ = vt.z;
        cnt++;
      }

      if (cnt >= 16 && maxX > minX && maxY > minY && maxZ > minZ) {
        const rounding = clamp(0.008 * handSize, 0.004, 0.016);
        cx = (minX + maxX) * 0.5;
        cy = (minY + maxY) * 0.5;
        cz = (minZ + maxZ) * 0.5;
        hx = clamp((maxX - minX) * 0.5 - rounding * 0.5, 0.008, 0.06);
        hy = clamp((maxY - minY) * 0.5 - rounding * 0.5, 0.022, 0.12);
        hz = clamp((maxZ - minZ) * 0.5 - rounding * 0.5, 0.02, 0.10);
        return {
          kind: 'oriented_box',
          id: `${label.toLowerCase()}Palm`,
          region: 'palm',
          boneName: `${label}Hand`,
          side,
          localCenter: new THREE.Vector3(cx, cy, cz),
          halfExtents: new THREE.Vector3(hx, hy, hz),
          rounding,
          boundingRadius: Math.hypot(hx, hy, hz) + rounding,
        };
      }
    }
  }

  const rounding = clamp(0.008 * handSize, 0.004, 0.016);
  return {
    kind: 'oriented_box',
    id: `${label.toLowerCase()}Palm`,
    region: 'palm',
    boneName: `${label}Hand`,
    side,
    localCenter: new THREE.Vector3(cx, cy, cz),
    halfExtents: new THREE.Vector3(hx, hy, hz),
    rounding,
    boundingRadius: Math.hypot(hx, hy, hz) + rounding,
  };
}

function measureFootCapsule(
  side: BodySide,
  label: 'Left' | 'Right',
  footMesh: THREE.SkinnedMesh | null,
  rig: InspectedRig,
  footSize: number,
): CapsuleCollider | null {
  const footBone = rig.boneMap.get(`${label}Foot`);
  if (!footBone) return null;

  let zBack = -0.055 * footSize;
  let zFront = 0.145 * footSize;
  let yMid = -0.036 * footSize;
  let xMid = 0;
  let rBack = 0.042 * footSize;
  let rFront = 0.046 * footSize;

  if (footMesh) {
    const pos = footMesh.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
    if (pos && pos.count > 0) {
      const invFoot = footBone.matrixWorld.clone().invert();
      let minX = Infinity, maxX = -Infinity;
      let minY = Infinity, maxY = -Infinity;
      let minZ = Infinity, maxZ = -Infinity;
      const vt = new THREE.Vector3();
      for (let i = 0; i < pos.count; i++) {
        vt.fromBufferAttribute(pos, i).applyMatrix4(footMesh.matrixWorld).applyMatrix4(invFoot);
        if (vt.y > 0.04) continue; // Ignore upper ankle cuff collar
        if (vt.x < minX) minX = vt.x;
        if (vt.x > maxX) maxX = vt.x;
        if (vt.y < minY) minY = vt.y;
        if (vt.y > maxY) maxY = vt.y;
        if (vt.z < minZ) minZ = vt.z;
        if (vt.z > maxZ) maxZ = vt.z;
      }
      if (maxZ > minZ + 0.04 && maxX > minX) {
        const radius = clamp((maxX - minX) * 0.48, 0.032, 0.11);
        rBack = radius * 0.92;
        rFront = radius;
        xMid = (minX + maxX) * 0.5;
        yMid = (minY + maxY) * 0.5;
        zBack = minZ + rBack * 0.6;
        zFront = maxZ - rFront * 0.6;
        if (zFront < zBack + 0.01) zFront = zBack + 0.01;
      }
    }
  }

  const localA = new THREE.Vector3(xMid, yMid, zBack);
  const localB = new THREE.Vector3(xMid, yMid, zFront);
  const halfLen = localA.distanceTo(localB) * 0.5;
  return {
    kind: Math.abs(rBack - rFront) > 0.002 ? 'tapered_capsule' : 'capsule',
    id: `${label.toLowerCase()}Foot`,
    region: 'foot',
    boneName: `${label}Foot`,
    side,
    localA,
    localB,
    radiusA: rBack,
    radiusB: rFront,
    boundingCenterLocal: new THREE.Vector3(xMid, yMid, (zBack + zFront) * 0.5),
    boundingRadius: halfLen + Math.max(rBack, rFront),
  };
}

function buildFingerCapsules(
  side: BodySide,
  label: 'Left' | 'Right',
  rig: InspectedRig,
  handSize: number,
): CapsuleCollider[] {
  const specs: Array<{ name: 'Thumb' | 'Index' | 'Middle' | 'Ring' | 'Pinky'; r1: number; r2: number; tipLen: number }> = [
    { name: 'Thumb', r1: 0.0112, r2: 0.0086, tipLen: 0.031 },
    { name: 'Index', r1: 0.0094, r2: 0.0072, tipLen: 0.033 },
    { name: 'Middle', r1: 0.0096, r2: 0.0074, tipLen: 0.036 },
    { name: 'Ring', r1: 0.0092, r2: 0.0071, tipLen: 0.033 },
    { name: 'Pinky', r1: 0.0084, r2: 0.0066, tipLen: 0.028 },
  ];

  const out: CapsuleCollider[] = [];
  for (const sp of specs) {
    const b1Name = `${label}${sp.name}1`;
    const b2Name = `${label}${sp.name}2`;
    const b1 = rig.boneMap.get(b1Name);
    const b2 = rig.boneMap.get(b2Name);
    if (!b1 || !b2) continue;

    // Proximal phalanx: bound live between finger1 and finger2 origins
    const pLen = Math.max(0.018, b2.position.length());
    const pLocalB = b2.position.clone();
    const rProx = sp.r1 * handSize;
    const rMid = ((sp.r1 + sp.r2) * 0.5) * handSize;
    out.push({
      kind: 'tapered_capsule',
      id: `${label.toLowerCase()}${sp.name}1`,
      region: 'finger',
      boneName: b1Name,
      endBoneName: b2Name,
      side,
      localA: new THREE.Vector3(0, 0, 0),
      localB: pLocalB,
      radiusA: rProx,
      radiusB: rMid,
      boundingCenterLocal: pLocalB.clone().multiplyScalar(0.5),
      boundingRadius: pLen * 0.5 + rProx,
    });

    // Distal phalanx: local -Y along b2 toward fingertip
    const dLen = Math.max(0.016, sp.tipLen * handSize);
    const dLocalB = new THREE.Vector3(0, -dLen, 0);
    const rTip = sp.r2 * handSize;
    out.push({
      kind: 'tapered_capsule',
      id: `${label.toLowerCase()}${sp.name}2`,
      region: 'finger',
      boneName: b2Name,
      side,
      localA: new THREE.Vector3(0, 0, 0),
      localB: dLocalB,
      radiusA: rMid,
      radiusB: rTip,
      boundingCenterLocal: new THREE.Vector3(0, -dLen * 0.5, 0),
      boundingRadius: dLen * 0.5 + rMid,
    });
  }
  return out;
}

/**
 * Generates the default anatomically-filtered self-collision pair matrix
 * for a procedural humanoid character profile.
 */
function buildCollisionPairs(profile: CharacterPhysicsProfile): CollisionPairDef[] {
  const has = (id: string) => profile.colliderMap.has(id);
  const pairs: CollisionPairDef[] = [];
  const add = (
    a: string,
    b: string,
    priority: number,
    isMirrorPair = false,
    broadphaseDetail = false,
  ) => {
    if (!has(a) || !has(b)) return;
    const cA = profile.colliderMap.get(a)!;
    const cB = profile.colliderMap.get(b)!;
    pairs.push({
      id: `${a}__${b}`,
      colliderAId: a,
      colliderBId: b,
      regionA: cA.region,
      regionB: cB.region,
      priority,
      isMirrorPair,
      broadphaseDetail,
    });
  };

  for (const side of ['left', 'right'] as const) {
    const opp = side === 'left' ? 'right' : 'left';
    // Arm & hand vs torso / head / neck / opposite shoulder
    add(`${side}Palm`, 'chest', 1.0);
    add(`${side}Palm`, 'spine', 1.0);
    add(`${side}Palm`, 'pelvis', 0.95);
    add(`${side}Palm`, 'head', 1.0);
    add(`${side}Palm`, 'neck', 0.95);
    add(`${side}Palm`, `${opp}Shoulder`, 0.9);
    add(`${side}Forearm`, 'chest', 0.95);
    add(`${side}Forearm`, 'spine', 0.95);
    add(`${side}Forearm`, 'pelvis', 0.9);
    add(`${side}Forearm`, 'head', 0.95);
    add(`${side}Forearm`, 'neck', 0.9);
    add(`${side}Forearm`, `${opp}Shoulder`, 0.85);
    add(`${side}UpperArm`, 'spine', 0.75);
    add(`${side}UpperArm`, 'pelvis', 0.75);
    add(`${side}UpperArm`, 'head', 0.85);

    // Hands & forearms vs thighs (so sitting rests naturally on lap)
    add(`${side}Palm`, `${side}Thigh`, 0.8);
    add(`${side}Palm`, `${opp}Thigh`, 0.75);
    add(`${side}Forearm`, `${side}Thigh`, 0.7);

    // Detailed live finger capsules vs core volumes (broadphase-gated)
    for (const f of profile.regions.fingers[side]) {
      // Only distal tips need primary torso/head broadphase-gated checks unless palm is very close
      if (f.id.endsWith('2')) {
        add(f.id, 'chest', 0.85, false, true);
        add(f.id, 'spine', 0.85, false, true);
        add(f.id, 'pelvis', 0.8, false, true);
        add(f.id, 'head', 0.9, false, true);
        add(f.id, 'neck', 0.85, false, true);
      }
    }
  }

  // Bilateral arm-vs-arm self-collision
  add('leftPalm', 'rightPalm', 0.9, true);
  add('leftPalm', 'rightForearm', 0.9, true);
  add('rightPalm', 'leftForearm', 0.9, true);
  add('leftForearm', 'rightForearm', 0.85, true);
  add('leftPalm', 'rightUpperArm', 0.85, true);
  add('rightPalm', 'leftUpperArm', 0.85, true);

  // Bilateral leg-vs-leg self-collision
  add('leftThigh', 'rightThigh', 0.85, true);
  add('leftLowerLeg', 'rightLowerLeg', 0.9, true);
  add('leftFoot', 'rightFoot', 0.9, true);
  add('leftFoot', 'rightLowerLeg', 0.8, true);
  add('rightFoot', 'leftLowerLeg', 0.8, true);

  return pairs;
}

/**
 * Lazily builds, caches, and invalidates a proportion-aware `CharacterPhysicsProfile`
 * strictly from the character's rest-pose meshes and 40-bone skeleton.
 *
 * Returns `null` safely for imported GLTF/GLB rigs (`rig.info.kind !== 'humanoid_procedural'`).
 * Restores live bone poses before returning so calling mid-animation never pops the scene.
 */
export function getCharacterPhysicsProfile(
  objectRoot: THREE.Object3D,
  rig: InspectedRig,
  forceRebuild = false,
): CharacterPhysicsProfile | null {
  if (rig.info.kind !== 'humanoid_procedural') return null;

  const signature = computeProfileSignature(objectRoot, rig);
  if (!forceRebuild) {
    const cached = _profileCache.get(objectRoot);
    if (cached && cached.signature === signature) {
      return cached;
    }
  }

  // Preserve current live poses so rest-pose measurement is 100% side-effect free
  const savedQuats = new Map<string, THREE.Quaternion>();
  const savedPos = new Map<string, THREE.Vector3>();
  for (const [bn, rest] of rig.restPoseMap) {
    const b = rig.boneMap.get(bn);
    if (!b) continue;
    savedQuats.set(bn, b.quaternion.clone());
    savedPos.set(bn, b.position.clone());
    b.quaternion.copy(rest.quaternion);
    b.position.copy(rest.position);
  }
  objectRoot.updateMatrixWorld(true);

  let bodyMesh: THREE.SkinnedMesh | null = null;
  let leftHandMesh: THREE.SkinnedMesh | null = null;
  let rightHandMesh: THREE.SkinnedMesh | null = null;
  let leftFootMesh: THREE.SkinnedMesh | null = null;
  let rightFootMesh: THREE.SkinnedMesh | null = null;

  objectRoot.traverse((o) => {
    const sm = o as THREE.SkinnedMesh;
    if (!sm.isSkinnedMesh) return;
    if (sm.name === 'Body Organic SkinnedMesh') bodyMesh = sm;
    else if (sm.name === 'Left Hand Organic SkinnedMesh') leftHandMesh = sm;
    else if (sm.name === 'Right Hand Organic SkinnedMesh') rightHandMesh = sm;
    else if (sm.name === 'Left Foot Organic SkinnedMesh') leftFootMesh = sm;
    else if (sm.name === 'Right Foot Organic SkinnedMesh') rightFootMesh = sm;
  });

  const idxMap = new Map<string, number>();
  if (bodyMesh && (bodyMesh as THREE.SkinnedMesh).skeleton) {
    (bodyMesh as THREE.SkinnedMesh).skeleton.bones.forEach((b, i) => idxMap.set(b.name, i));
  }

  const props = objectRoot.userData?.proportions as Partial<CharacterProportions> | undefined;
  const h = props?.bodyHeight ?? 1.0;
  const limbThick = props?.limbThickness ?? 1.0;
  const shW = props?.shoulderWidth ?? 1.0;
  const chS = props?.chestSize ?? 1.0;
  const waW = props?.waistWidth ?? 1.0;
  const hiW = props?.hipWidth ?? 1.0;
  const haS = props?.handSize ?? 1.0;
  const ftS = props?.footSize ?? 1.0;

  // Measure Head (strictly skull/face/jaw, excluding hair spikes/bangs/tuft!) & Neck
  const head = measureHeadEllipsoid(objectRoot, rig);
  let neck: CapsuleCollider | null = null;
  const neckBone = rig.boneMap.get('Neck');
  const headBone = rig.boneMap.get('Head');
  if (neckBone && headBone) {
    const nLen = Math.max(
      0.06,
      neckBone.getWorldPosition(new THREE.Vector3()).distanceTo(headBone.getWorldPosition(new THREE.Vector3())),
    );
    const nRad = head ? clamp(head.radii.x * 0.36, 0.052, 0.13) : 0.072;
    neck = {
      kind: 'capsule',
      id: 'neck',
      region: 'neck',
      boneName: 'Neck',
      endBoneName: 'Head',
      side: 0,
      localA: new THREE.Vector3(0, 0, 0),
      localB: new THREE.Vector3(0, nLen, 0),
      radiusA: nRad,
      radiusB: nRad * 0.96,
      boundingCenterLocal: new THREE.Vector3(0, nLen * 0.5, 0),
      boundingRadius: nLen * 0.5 + nRad,
    };
  }

  // Torso (Pelvis / Spine / Chest)
  const pelvis = measureTorsoEllipsoid(
    'pelvis',
    'pelvis',
    'Hips',
    bodyMesh,
    idxMap,
    rig,
    0.04,
    [0.21 * hiW, 0.13, 0.145 * hiW],
  );
  const spine = measureTorsoEllipsoid(
    'spine',
    'spine',
    'Spine',
    bodyMesh,
    idxMap,
    rig,
    0.11,
    [0.19 * waW, 0.14, 0.135 * waW],
  );
  const chest = measureTorsoEllipsoid(
    'chest',
    'chest',
    'Chest',
    bodyMesh,
    idxMap,
    rig,
    0.12,
    [0.245 * chS, 0.165, 0.155 * chS],
  );

  // Shoulders (deltoid spheres anchored on Left/Right Shoulder bones)
  const buildShoulder = (side: BodySide, label: 'Left' | 'Right'): EllipsoidCollider | null => {
    const shBone = rig.boneMap.get(`${label}Shoulder`);
    const uaBone = rig.boneMap.get(`${label}UpperArm`);
    if (!shBone || !uaBone) return null;
    const invSh = shBone.matrixWorld.clone().invert();
    const uaLocal = uaBone.getWorldPosition(new THREE.Vector3()).applyMatrix4(invSh);
    const r = clamp(0.088 * limbThick * (0.9 + 0.1 * shW), 0.055, 0.15);
    return {
      kind: 'ellipsoid',
      id: `${label.toLowerCase()}Shoulder`,
      region: 'shoulder',
      boneName: `${label}Shoulder`,
      side,
      localCenter: uaLocal.clone().multiplyScalar(0.62),
      radii: new THREE.Vector3(r * 1.05, r * 0.96, r * 0.96),
      boundingRadius: r * 1.05,
    };
  };

  const leftShoulder = buildShoulder(1, 'Left');
  const rightShoulder = buildShoulder(-1, 'Right');

  // Arms & Forearms (tapered capsules measured from weighted Body Organic SkinnedMesh)
  const leftUpperArm = makeTaperedLimbCapsule(
    'leftUpperArm',
    'upperArm',
    'LeftUpperArm',
    'LeftForearm',
    1,
    bodyMesh,
    idxMap,
    rig,
    0.072 * limbThick,
    0.058 * limbThick,
  );
  const rightUpperArm = makeTaperedLimbCapsule(
    'rightUpperArm',
    'upperArm',
    'RightUpperArm',
    'RightForearm',
    -1,
    bodyMesh,
    idxMap,
    rig,
    0.072 * limbThick,
    0.058 * limbThick,
  );
  const leftForearm = makeTaperedLimbCapsule(
    'leftForearm',
    'forearm',
    'LeftForearm',
    'LeftHand',
    1,
    bodyMesh,
    idxMap,
    rig,
    0.056 * limbThick,
    0.042 * limbThick,
  );
  const rightForearm = makeTaperedLimbCapsule(
    'rightForearm',
    'forearm',
    'RightForearm',
    'RightHand',
    -1,
    bodyMesh,
    idxMap,
    rig,
    0.056 * limbThick,
    0.042 * limbThick,
  );

  // Palms (oriented rounded boxes) & live bone-bound Fingers (5×2 phalanx tapered capsules per hand)
  const leftPalm = measurePalmOrientedBox(1, 'Left', leftHandMesh, rig, haS);
  const rightPalm = measurePalmOrientedBox(-1, 'Right', rightHandMesh, rig, haS);
  const leftFingers = buildFingerCapsules(1, 'Left', rig, haS);
  const rightFingers = buildFingerCapsules(-1, 'Right', rig, haS);

  // Legs (tapered thigh & lower leg capsules)
  const leftThigh = makeTaperedLimbCapsule(
    'leftThigh',
    'thigh',
    'LeftUpperLeg',
    'LeftLowerLeg',
    1,
    bodyMesh,
    idxMap,
    rig,
    0.105 * limbThick,
    0.078 * limbThick,
  );
  const rightThigh = makeTaperedLimbCapsule(
    'rightThigh',
    'thigh',
    'RightUpperLeg',
    'RightLowerLeg',
    -1,
    bodyMesh,
    idxMap,
    rig,
    0.105 * limbThick,
    0.078 * limbThick,
  );
  const leftLowerLeg = makeTaperedLimbCapsule(
    'leftLowerLeg',
    'lowerLeg',
    'LeftLowerLeg',
    'LeftFoot',
    1,
    bodyMesh,
    idxMap,
    rig,
    0.078 * limbThick,
    0.054 * limbThick,
  );
  const rightLowerLeg = makeTaperedLimbCapsule(
    'rightLowerLeg',
    'lowerLeg',
    'RightLowerLeg',
    'RightFoot',
    -1,
    bodyMesh,
    idxMap,
    rig,
    0.078 * limbThick,
    0.054 * limbThick,
  );

  // Feet (heel-to-toe tapered capsules from Foot Organic SkinnedMeshes)
  const leftFoot = measureFootCapsule(1, 'Left', leftFootMesh, rig, ftS);
  const rightFoot = measureFootCapsule(-1, 'Right', rightFootMesh, rig, ftS);

  // Restore saved live pose before computing final metadata
  for (const [bn, q] of savedQuats) {
    const b = rig.boneMap.get(bn);
    if (b) b.quaternion.copy(q);
  }
  for (const [bn, p] of savedPos) {
    const b = rig.boneMap.get(bn);
    if (b) b.position.copy(p);
  }
  objectRoot.updateMatrixWorld(true);

  const colliders: ColliderShape[] = [];
  const colliderMap = new Map<string, ColliderShape>();
  const register = (c: ColliderShape | null) => {
    if (!c) return;
    colliders.push(c);
    colliderMap.set(c.id, c);
  };

  register(head);
  register(neck);
  register(chest);
  register(spine);
  register(pelvis);
  register(leftShoulder);
  register(rightShoulder);
  register(leftUpperArm);
  register(rightUpperArm);
  register(leftForearm);
  register(rightForearm);
  register(leftPalm);
  register(rightPalm);
  for (const f of leftFingers) register(f);
  for (const f of rightFingers) register(f);
  register(leftThigh);
  register(rightThigh);
  register(leftLowerLeg);
  register(rightLowerLeg);
  register(leftFoot);
  register(rightFoot);

  const headTopY = headBone
    ? (headBone.position.y + (neckBone?.position.y ?? 0) + (chest ? chest.radii.y * 2 : 0.3) + (head ? head.localCenter.y + head.radii.y : 0.35))
    : 1.8 * h;
  const characterHeight = clamp(headTopY + (rig.restPoseMap.get('Hips')?.position.y ?? 0.86 * h), 0.8, 3.0);

  const profile: CharacterPhysicsProfile = {
    signature,
    characterHeight,
    referenceScale: h,
    colliderMap,
    colliders,
    regions: {
      head,
      neck,
      chest,
      spine,
      pelvis,
      shoulders: { left: leftShoulder, right: rightShoulder },
      upperArms: { left: leftUpperArm, right: rightUpperArm },
      forearms: { left: leftForearm, right: rightForearm },
      palms: { left: leftPalm, right: rightPalm },
      fingers: { left: leftFingers, right: rightFingers },
      thighs: { left: leftThigh, right: rightThigh },
      lowerLegs: { left: leftLowerLeg, right: rightLowerLeg },
      feet: { left: leftFoot, right: rightFoot },
    },
    pairs: [],
  };

  profile.pairs = buildCollisionPairs(profile);
  _profileCache.set(objectRoot, profile);
  return profile;
}

/**
 * Explicitly clears the cached collision profile for a character root.
 */
export function invalidateCharacterPhysicsProfile(objectRoot: THREE.Object3D): void {
  _profileCache.delete(objectRoot);
}

// ---------------------------------------------------------------------------
// 5. Validation & Read-Only Diagnostics
// ---------------------------------------------------------------------------

/**
 * Validates every collision shape in a profile for degenerate lengths,
 * non-positive radii, NaN/Infinity, missing bones, oversized shapes,
 * and bilateral Left/Right mirror asymmetry.
 */
export function validatePhysicsProfile(
  profile: CharacterPhysicsProfile,
  rig?: InspectedRig,
): ShapeValidationIssue[] {
  const issues: ShapeValidationIssue[] = [];

  for (const col of profile.colliders) {
    if (rig && !rig.boneMap.has(col.boneName)) {
      issues.push({
        colliderId: col.id,
        region: col.region,
        code: 'missing_bone',
        message: `Bone '${col.boneName}' not found in skeleton.`,
      });
    }

    if (!isFiniteNumber(col.boundingRadius) || col.boundingRadius <= 0) {
      issues.push({
        colliderId: col.id,
        region: col.region,
        code: 'non_positive_radius',
        message: `Invalid boundingRadius (${col.boundingRadius}).`,
      });
    }

    if (col.kind === 'capsule' || col.kind === 'tapered_capsule') {
      if (!isFiniteVec3(col.localA) || !isFiniteVec3(col.localB)) {
        issues.push({
          colliderId: col.id,
          region: col.region,
          code: 'non_finite',
          message: 'Capsule endpoints contain NaN/Infinity.',
        });
      }
      if (!isFiniteNumber(col.radiusA) || !isFiniteNumber(col.radiusB) || col.radiusA <= 0 || col.radiusB <= 0) {
        issues.push({
          colliderId: col.id,
          region: col.region,
          code: 'non_positive_radius',
          message: `Capsule radii must be > 0 (got ${col.radiusA}, ${col.radiusB}).`,
        });
      }
      const len = col.localA.distanceTo(col.localB);
      if (!isFiniteNumber(len) || len < 0.004) {
        issues.push({
          colliderId: col.id,
          region: col.region,
          code: 'degenerate_segment',
          message: `Capsule length too small (${len.toFixed(5)}).`,
        });
      }
      if (col.boundingRadius > 1.2) {
        issues.push({
          colliderId: col.id,
          region: col.region,
          code: 'oversized_volume',
          message: `Capsule boundingRadius unexpectedly large (${col.boundingRadius.toFixed(3)}).`,
        });
      }
    } else if (col.kind === 'ellipsoid') {
      if (!isFiniteVec3(col.localCenter) || !isFiniteVec3(col.radii)) {
        issues.push({
          colliderId: col.id,
          region: col.region,
          code: 'non_finite',
          message: 'Ellipsoid parameters contain NaN/Infinity.',
        });
      }
      if (col.radii.x <= 0 || col.radii.y <= 0 || col.radii.z <= 0) {
        issues.push({
          colliderId: col.id,
          region: col.region,
          code: 'non_positive_radius',
          message: `Ellipsoid radii must be > 0 (${col.radii.x}, ${col.radii.y}, ${col.radii.z}).`,
        });
      }
      if (col.boundingRadius > 0.9) {
        issues.push({
          colliderId: col.id,
          region: col.region,
          code: 'oversized_volume',
          message: `Ellipsoid boundingRadius unexpectedly large (${col.boundingRadius.toFixed(3)}).`,
        });
      }
    } else if (col.kind === 'oriented_box') {
      if (!isFiniteVec3(col.localCenter) || !isFiniteVec3(col.halfExtents) || !isFiniteNumber(col.rounding)) {
        issues.push({
          colliderId: col.id,
          region: col.region,
          code: 'non_finite',
          message: 'Oriented box parameters contain NaN/Infinity.',
        });
      }
      if (col.halfExtents.x <= 0 || col.halfExtents.y <= 0 || col.halfExtents.z <= 0 || col.rounding < 0) {
        issues.push({
          colliderId: col.id,
          region: col.region,
          code: 'non_positive_radius',
          message: 'Oriented box extents must be > 0 and rounding >= 0.',
        });
      }
    }
  }

  // Verify bilateral mirror symmetry within sensible tolerances
  const checkMirrorCapsules = (l: CapsuleCollider | null, r: CapsuleCollider | null, name: string) => {
    if (!l || !r) return;
    if (
      Math.abs(l.radiusA - r.radiusA) > 0.015 ||
      Math.abs(l.radiusB - r.radiusB) > 0.015 ||
      Math.abs(l.localA.distanceTo(l.localB) - r.localA.distanceTo(r.localB)) > 0.015
    ) {
      issues.push({
        colliderId: `${l.id}/${r.id}`,
        region: l.region,
        code: 'asymmetry_warning',
        message: `${name} Left/Right dimensions differ beyond tolerance.`,
      });
    }
  };

  checkMirrorCapsules(profile.regions.upperArms.left, profile.regions.upperArms.right, 'UpperArm');
  checkMirrorCapsules(profile.regions.forearms.left, profile.regions.forearms.right, 'Forearm');
  checkMirrorCapsules(profile.regions.thighs.left, profile.regions.thighs.right, 'Thigh');
  checkMirrorCapsules(profile.regions.lowerLegs.left, profile.regions.lowerLegs.right, 'LowerLeg');
  checkMirrorCapsules(profile.regions.feet.left, profile.regions.feet.right, 'Foot');

  return issues;
}

/**
 * Evaluates all filtered collision pairs against the character's current live bone pose.
 * Read-only: NEVER mutates any bone transform or animation state.
 */
export function diagnoseProfileCollisions(
  objectRoot: THREE.Object3D,
  rig: InspectedRig,
  profile: CharacterPhysicsProfile,
  config: Partial<CharacterPhysicsConfig> = {},
): CharacterPhysicsDiagnostics {
  const cfg = { ...DEFAULT_CHARACTER_PHYSICS_CONFIG, ...config };
  objectRoot.updateMatrixWorld(true);

  const issues = validatePhysicsProfile(profile, rig);
  const frames = new Map<string, WorldShapeFrame>();
  for (const col of profile.colliders) {
    const f = createWorldShapeFrame(col);
    if (updateWorldShapeFrame(f, rig)) {
      frames.set(col.id, f);
    }
  }

  const collisions: CollisionContact[] = [];
  const raw = createRawContactResult();
  let broadphaseRejected = 0;
  let narrowphaseTested = 0;

  for (const pair of profile.pairs) {
    if (!cfg.selfCollisionEnabled && pair.isMirrorPair) continue;
    if (!cfg.fingerCollisionEnabled && pair.broadphaseDetail) continue;

    const fA = frames.get(pair.colliderAId);
    const fB = frames.get(pair.colliderBId);
    if (!fA || !fB) continue;

    if (!boundingSpheresOverlap(fA.worldCenter, fA.worldRadius, fB.worldCenter, fB.worldRadius)) {
      broadphaseRejected++;
      continue;
    }

    narrowphaseTested++;
    const hit = testShapePairCollision(fA, fB, raw);
    if (hit && raw.depth > 1e-4) {
      collisions.push({
        pairId: pair.id,
        colliderAId: pair.colliderAId,
        colliderBId: pair.colliderBId,
        regionA: pair.regionA,
        regionB: pair.regionB,
        depth: roundNum(raw.depth, 5),
        distance: roundNum(raw.distance, 5),
        normal: toPlainVec3(raw.normal, 4),
        pointA: toPlainVec3(raw.pointA, 4),
        pointB: toPlainVec3(raw.pointB, 4),
      });
    }
  }

  void _tmpSamplePos;
  void _tmpHint;

  return {
    valid: issues.length === 0,
    shapeCount: profile.colliders.length,
    pairCount: profile.pairs.length,
    broadphaseRejected,
    narrowphaseTested,
    collisions,
    issues,
  };
}

// ===========================================================================
// Stage B: Multi-Joint Constraint Solver & Enhanced Collision Diagnostics
// (Standalone — NOT wired into sceneController.ts or ikSolver.ts yet!)
// ===========================================================================

export type ContactSeverity = 'near_contact' | 'minor' | 'moderate' | 'severe';

export interface DetailedCollisionReport extends CollisionContact {
  severity: ContactSeverity;
  /** True when contact is an acceptable gentle surface graze (e.g. sitting hand on thigh) */
  isIntentionalContact: boolean;
  /** Estimated angular correction applied across involved joints (degrees) */
  correctionAppliedDeg: number;
  /** Residual penetration depth after solving (meters) */
  unresolvedDepth: number;
}

export interface CharacterCollisionDiagnostics extends CharacterPhysicsDiagnostics {
  /** Acceptable near-contacts / gentle grazes below the penetration threshold */
  nearContacts: DetailedCollisionReport[];
  /** Detailed penetration entries distinguishing severity & residual depth */
  detailedCollisions: DetailedCollisionReport[];
  maxDepth: number;
  totalPenetration: number;
  unresolvedCount: number;
  /** Maximum angular correction applied during the solve (0 for read-only calls) */
  maxCorrectionDeg: number;
}

export interface SolveConstraintsResult {
  applied: boolean;
  collisionCorrections: number;
  jointLimitClamps: number;
  iterationsRun: number;
  broadphaseRejected: number;
  narrowphaseTested: number;
  maxInitialDepth: number;
  maxRemainingDepth: number;
  maxJointRotationDeg: number;
  diagnostics?: CharacterCollisionDiagnostics;
}

/**
 * Creates a fresh per-character state container for optional Stage B+ temporal smoothing
 * and future gravity/inertia/secondary motion extensions.
 */
export function createPhysicsSolverState(): PhysicsSolverState {
  return {
    previousCorrections: new Map(),
    angularVelocities: new Map(),
    linearVelocity: new THREE.Vector3(),
    groundedLeft: true,
    groundedRight: true,
    lastTimestampSec: 0,
  };
}

/**
 * Per-character reusable scratch buffers & world-shape frame pool.
 * Strictly isolated per `objectRoot` so multiple characters NEVER share mutable solver state.
 */
interface CharacterSolverWorkspace {
  profileSignature: string;
  frames: WorldShapeFrame[];
  frameIndexById: Map<string, number>;
  /** Integer-indexed pair endpoints (eliminates Map.get(string) in hot loops) */
  pairAIdx: Int16Array;
  pairBIdx: Int16Array;
  /** Per-pair tracking arrays for diagnostics */
  pairInitialDepth: Float32Array;
  pairFinalDepth: Float32Array;
  pairCorrDeg: Float32Array;
  raw: RawContactResult;
  /** Per-workspace math scratch objects (zero global sharing between characters) */
  pivot: THREE.Vector3;
  dirFrom: THREE.Vector3;
  dirTo: THREE.Vector3;
  pushVec: THREE.Vector3;
  contactPt: THREE.Vector3;
  axisVec: THREE.Vector3;
  perpA: THREE.Vector3;
  perpB: THREE.Vector3;
  hingeVec: THREE.Vector3;
  sideBias: THREE.Vector3;
  boneWorldQ: THREE.Quaternion;
  parentWorldQ: THREE.Quaternion;
  rootWorldQ: THREE.Quaternion;
  deltaQ: THREE.Quaternion;
  weightedQ: THREE.Quaternion;
  newWorldQ: THREE.Quaternion;
  relQ: THREE.Quaternion;
  restInvQ: THREE.Quaternion;
  swingQ: THREE.Quaternion;
  twistQ: THREE.Quaternion;
  clampedQ: THREE.Quaternion;
  identityQ: THREE.Quaternion;
  invBoneQ: THREE.Quaternion;
}

const _workspaceCache = new WeakMap<THREE.Object3D, CharacterSolverWorkspace>();

const PENETRATION_TOLERANCE = 0.002; // 2 mm — below this is near-contact, not pushed
const NEAR_CONTACT_BAND = 0.015; // 15 mm surface proximity window for diagnostics
const LAP_CONTACT_TOLERANCE = 0.010; // Gentle resting graze allowed for palms/forearms on thighs
const MAX_SINGLE_STEP_RAD = (32 * Math.PI) / 180; // Caps single-pass rotation to prevent snapping
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

function getOrCreateWorkspace(
  objectRoot: THREE.Object3D,
  profile: CharacterPhysicsProfile,
): CharacterSolverWorkspace {
  const existing = _workspaceCache.get(objectRoot);
  if (existing && existing.profileSignature === profile.signature) {
    return existing;
  }

  const frames: WorldShapeFrame[] = [];
  const frameIndexById = new Map<string, number>();
  for (let i = 0; i < profile.colliders.length; i++) {
    const col = profile.colliders[i];
    frames.push(createWorldShapeFrame(col));
    frameIndexById.set(col.id, i);
  }

  const pCount = profile.pairs.length;
  const pairAIdx = new Int16Array(pCount);
  const pairBIdx = new Int16Array(pCount);
  for (let i = 0; i < pCount; i++) {
    const p = profile.pairs[i];
    pairAIdx[i] = frameIndexById.get(p.colliderAId) ?? -1;
    pairBIdx[i] = frameIndexById.get(p.colliderBId) ?? -1;
  }

  const ws: CharacterSolverWorkspace = {
    profileSignature: profile.signature,
    frames,
    frameIndexById,
    pairAIdx,
    pairBIdx,
    pairInitialDepth: new Float32Array(pCount),
    pairFinalDepth: new Float32Array(pCount),
    pairCorrDeg: new Float32Array(pCount),
    raw: createRawContactResult(),
    pivot: new THREE.Vector3(),
    dirFrom: new THREE.Vector3(),
    dirTo: new THREE.Vector3(),
    pushVec: new THREE.Vector3(),
    contactPt: new THREE.Vector3(),
    axisVec: new THREE.Vector3(),
    perpA: new THREE.Vector3(),
    perpB: new THREE.Vector3(),
    hingeVec: new THREE.Vector3(),
    sideBias: new THREE.Vector3(),
    boneWorldQ: new THREE.Quaternion(),
    parentWorldQ: new THREE.Quaternion(),
    rootWorldQ: new THREE.Quaternion(),
    deltaQ: new THREE.Quaternion(),
    weightedQ: new THREE.Quaternion(),
    newWorldQ: new THREE.Quaternion(),
    relQ: new THREE.Quaternion(),
    restInvQ: new THREE.Quaternion(),
    swingQ: new THREE.Quaternion(),
    twistQ: new THREE.Quaternion(),
    clampedQ: new THREE.Quaternion(),
    identityQ: new THREE.Quaternion(),
    invBoneQ: new THREE.Quaternion(),
  };
  _workspaceCache.set(objectRoot, ws);
  return ws;
}

function classifySeverity(depth: number, distance: number, isIntentional: boolean): ContactSeverity {
  if (depth <= PENETRATION_TOLERANCE || (isIntentional && depth <= LAP_CONTACT_TOLERANCE)) {
    return 'near_contact';
  }
  if (depth < 0.018) return 'minor';
  if (depth < 0.055) return 'moderate';
  if (distance < -0.055 || depth >= 0.055) return 'severe';
  return 'moderate';
}

function isLapIntentionalPair(pair: CollisionPairDef): boolean {
  return (
    (pair.regionA === 'palm' || pair.regionA === 'forearm') &&
    pair.regionB === 'thigh'
  );
}

/**
 * Pure quaternion-space swing-twist + optional hinge clamp for a single bone relative to rest pose.
 * Avoids Euler gimbal lock and returns true if the bone's quaternion was clamped.
 */
function clampBoneQuaternionWithLimit(
  bone: THREE.Bone,
  restQuat: THREE.Quaternion,
  limit: SwingTwistLimit,
  ws: CharacterSolverWorkspace,
): number {
  if (
    !Number.isFinite(bone.quaternion.x) ||
    !Number.isFinite(bone.quaternion.y) ||
    !Number.isFinite(bone.quaternion.z) ||
    !Number.isFinite(bone.quaternion.w)
  ) {
    bone.quaternion.copy(restQuat);
    return 180;
  }

  // Relative rotation in bone-rest space: qRel = inv(restQuat) * currentQuat
  ws.restInvQ.copy(restQuat).invert();
  ws.relQ.multiplyQuaternions(ws.restInvQ, bone.quaternion).normalize();
  if (ws.relQ.w < 0) {
    ws.relQ.set(-ws.relQ.x, -ws.relQ.y, -ws.relQ.z, -ws.relQ.w);
  }

  ws.axisVec.set(limit.twistAxis[0], limit.twistAxis[1], limit.twistAxis[2]);
  const { twistAngleRad, swingAngleRad } = decomposeSwingTwist(
    ws.relQ,
    ws.axisVec,
    ws.swingQ,
    ws.twistQ,
  );

  let changed = false;

  // 1. Clamp axial twist
  const twMin = limit.twistMinDeg * DEG_TO_RAD;
  const twMax = limit.twistMaxDeg * DEG_TO_RAD;
  const clampedTwist = clamp(twistAngleRad, twMin, twMax);
  if (Math.abs(clampedTwist - twistAngleRad) > 1e-4) {
    ws.twistQ.setFromAxisAngle(ws.axisVec, clampedTwist);
    changed = true;
  }

  // 2. Clamp swing (hinge-strict joints vs elliptical ball-and-socket cone)
  if (limit.hingeAxis && limit.hingeMinDeg !== undefined && limit.hingeMaxDeg !== undefined) {
    // Hinge axis unit vector (e.g. +X for elbow/knee, +Z for finger curl)
    if (limit.hingeAxis === 'x') ws.hingeVec.set(1, 0, 0);
    else if (limit.hingeAxis === 'y') ws.hingeVec.set(0, 1, 0);
    else ws.hingeVec.set(0, 0, 1);

    // Decompose swing further around the hinge axis to preserve hinge flex cleanly
    const swingAxisLen = Math.hypot(ws.swingQ.x, ws.swingQ.y, ws.swingQ.z);
    if (swingAxisLen > 1e-6) {
      const hDot =
        (ws.swingQ.x * ws.hingeVec.x +
          ws.swingQ.y * ws.hingeVec.y +
          ws.swingQ.z * ws.hingeVec.z) /
        swingAxisLen;
      // Extract signed angle around hinge axis via swing-twist around hingeVec
      const { twistAngleRad: hingeAngle, swingAngleRad: offHingeAngle } = decomposeSwingTwist(
        ws.swingQ,
        ws.hingeVec,
        ws.clampedQ, // off-hinge wobble
        ws.deltaQ, // pure hinge rotation
      );
      const hMin = limit.hingeMinDeg * DEG_TO_RAD;
      const hMax = limit.hingeMaxDeg * DEG_TO_RAD;
      const clampedHinge = clamp(hingeAngle, hMin, hMax);
      const maxWobble = Math.min(limit.swingMaxADeg, limit.swingMaxBDeg) * DEG_TO_RAD;
      const hingeChanged = Math.abs(clampedHinge - hingeAngle) > 1e-4;
      const wobbleChanged = offHingeAngle > maxWobble + 1e-4;

      if (hingeChanged || wobbleChanged) {
        if (wobbleChanged && offHingeAngle > 1e-6) {
          const s = maxWobble / offHingeAngle;
          ws.clampedQ.slerpQuaternions(ws.identityQ, ws.clampedQ, s).normalize();
        }
        ws.deltaQ.setFromAxisAngle(ws.hingeVec, clampedHinge);
        ws.swingQ.multiplyQuaternions(ws.clampedQ, ws.deltaQ).normalize();
        changed = true;
      }
      void hDot;
    }
  } else if (swingAngleRad > 1e-6) {
    // Elliptical cone clamp perpendicular to twistAxis
    // Pick stable orthonormal tangent axes (perpA, perpB) perpendicular to axisVec
    if (Math.abs(ws.axisVec.x) < 0.85) {
      ws.perpA.set(1, 0, 0).cross(ws.axisVec);
    } else {
      ws.perpA.set(0, 1, 0).cross(ws.axisVec);
    }
    safeNormalize(ws.perpA, 1, 0, 0);
    ws.perpB.crossVectors(ws.axisVec, ws.perpA);
    safeNormalize(ws.perpB, 0, 0, 1);

    const swingSin = Math.hypot(ws.swingQ.x, ws.swingQ.y, ws.swingQ.z);
    const sx = (ws.swingQ.x * ws.perpA.x + ws.swingQ.y * ws.perpA.y + ws.swingQ.z * ws.perpA.z) / swingSin;
    const sy = (ws.swingQ.x * ws.perpB.x + ws.swingQ.y * ws.perpB.y + ws.swingQ.z * ws.perpB.z) / swingSin;

    const maxA = Math.max(0.01, limit.swingMaxADeg * DEG_TO_RAD);
    const maxB = Math.max(0.01, limit.swingMaxBDeg * DEG_TO_RAD);
    const effX = (swingAngleRad * sx) / maxA;
    const effY = (swingAngleRad * sy) / maxB;
    const ellipseMag = Math.hypot(effX, effY);
    if (ellipseMag > 1.0 + 1e-4) {
      const clampedSwingRad = swingAngleRad / ellipseMag;
      const ratio = clampedSwingRad / swingAngleRad;
      ws.swingQ.slerpQuaternions(ws.identityQ, ws.swingQ, ratio).normalize();
      changed = true;
    }
  }

  if (!changed) return 0;

  // Reconstruct final local quaternion: restQuat * (clampedSwing * clampedTwist)
  ws.clampedQ.multiplyQuaternions(ws.swingQ, ws.twistQ).normalize();
  ws.newWorldQ.multiplyQuaternions(restQuat, ws.clampedQ).normalize();
  const deltaDeg = bone.quaternion.angleTo(ws.newWorldQ) * RAD_TO_DEG;
  bone.quaternion.copy(ws.newWorldQ);
  return deltaDeg;
}

/**
 * Enforces joint-separation invariants (rest local positions on non-translatable bones)
 * and quaternion swing-twist limits for all constrained humanoid bones.
 */
function enforceJointConstraintsPass(
  rig: InspectedRig,
  limits: Readonly<Record<string, SwingTwistLimit>>,
  ws: CharacterSolverWorkspace,
  enforceLimits: boolean,
): { clampedCount: number; maxDeltaDeg: number } {
  let clampedCount = 0;
  let maxDeltaDeg = 0;

  for (const info of rig.info.bones) {
    const bone = rig.boneMap.get(info.name);
    const rest = rig.restPoseMap.get(info.name);
    if (!bone || !rest) continue;

    // 1. Always keep limbs/hands/feet welded to their parent joint sockets
    if (!info.canTranslate) {
      if (bone.position.distanceToSquared(rest.position) > 1e-10) {
        bone.position.copy(rest.position);
      }
    }

    if (!enforceLimits) continue;
    const limit = limits[info.name];
    if (!limit) continue;

    const deltaDeg = clampBoneQuaternionWithLimit(bone, rest.quaternion, limit, ws);
    if (deltaDeg > 0.01) {
      clampedCount++;
      if (deltaDeg > maxDeltaDeg) maxDeltaDeg = deltaDeg;
    }
  }

  return { clampedCount, maxDeltaDeg };
}

/**
 * Rotates `bone` minimally around its own world pivot so `contactPt` shifts along `pushVec`
 * by fractional `weight`, capped to `MAX_SINGLE_STEP_RAD` for smooth, non-snapping convergence.
 */
function applyWeightedBonePush(
  bone: THREE.Bone | undefined,
  contactPt: THREE.Vector3,
  pushVec: THREE.Vector3,
  weight: number,
  ws: CharacterSolverWorkspace,
): number {
  if (!bone || weight <= 1e-4) return 0;
  const pushLenSq = pushVec.lengthSq();
  if (!Number.isFinite(pushLenSq) || pushLenSq < 1e-10) return 0;

  bone.getWorldPosition(ws.pivot);
  ws.dirFrom.subVectors(contactPt, ws.pivot);
  const fromLenSq = ws.dirFrom.lengthSq();
  if (fromLenSq < 1e-6) return 0;

  ws.dirTo.copy(ws.dirFrom).add(pushVec);
  const toLenSq = ws.dirTo.lengthSq();
  if (toLenSq < 1e-6) return 0;

  ws.dirFrom.multiplyScalar(1 / Math.sqrt(fromLenSq));
  ws.dirTo.multiplyScalar(1 / Math.sqrt(toLenSq));

  ws.deltaQ.setFromUnitVectors(ws.dirFrom, ws.dirTo);
  if (!Number.isFinite(ws.deltaQ.w)) return 0;
  if (ws.deltaQ.w < 0) {
    ws.deltaQ.set(-ws.deltaQ.x, -ws.deltaQ.y, -ws.deltaQ.z, -ws.deltaQ.w);
  }

  const fullAngle = 2 * Math.acos(clamp(ws.deltaQ.w, -1, 1));
  if (fullAngle < 1e-5) return 0;

  const targetAngle = Math.min(MAX_SINGLE_STEP_RAD, fullAngle * clamp(weight, 0, 1));
  const slerpT = clamp(targetAngle / fullAngle, 0, 1);
  ws.weightedQ.slerpQuaternions(ws.identityQ, ws.deltaQ, slerpT).normalize();

  bone.getWorldQuaternion(ws.boneWorldQ);
  ws.newWorldQ.multiplyQuaternions(ws.weightedQ, ws.boneWorldQ).normalize();

  if (bone.parent) {
    bone.parent.getWorldQuaternion(ws.parentWorldQ);
    ws.invBoneQ.copy(ws.parentWorldQ).invert();
    bone.quaternion.multiplyQuaternions(ws.invBoneQ, ws.newWorldQ).normalize();
  } else {
    bone.quaternion.copy(ws.newWorldQ);
  }

  bone.updateMatrixWorld(true);
  return targetAngle * RAD_TO_DEG;
}

/**
 * Computes the soft margin-weighted effective correction magnitude from raw penetration depth.
 * Smoothly ramps inside `[tolerance, tolerance + softMargin]` to avoid robotic binary snapping.
 */
function computeSoftPushScale(depth: number, tolerance: number, softMargin: number, strength: number): number {
  const effective = depth - tolerance;
  if (effective <= 0) return 0;
  if (softMargin <= 1e-5 || effective >= softMargin) {
    return clamp(strength, 0, 1);
  }
  // Smooth cubic ramp inside softMargin band
  const u = effective / softMargin;
  const smooth = u * u * (3 - 2 * u);
  return clamp(strength * (0.45 + 0.55 * smooth), 0, 1);
}

/**
 * Updates all world-space frames in the character's pooled workspace (zero allocations).
 */
function refreshWorkspaceFrames(rig: InspectedRig, ws: CharacterSolverWorkspace): void {
  for (let i = 0; i < ws.frames.length; i++) {
    updateWorldShapeFrame(ws.frames[i], rig);
  }
}

/**
 * Refreshes only frames belonging to the moved limb side(s) (keeps child shapes like
 * palm/fingers exact while skipping untouched torso/head/opposite-limb frames).
 */
function refreshSideFrames(
  rig: InspectedRig,
  ws: CharacterSolverWorkspace,
  sideA: number,
  sideB: number,
  includeMirror: boolean,
): void {
  for (let i = 0; i < ws.frames.length; i++) {
    const s = ws.frames[i].collider.side;
    if (s === sideA || (includeMirror && s === sideB)) {
      updateWorldShapeFrame(ws.frames[i], rig);
    }
  }
}

/**
 * Distributes a single pair's separation push across the appropriate anatomical joint chain.
 * Returns total angular correction applied across joints (degrees).
 */
function resolveCollisionPair(
  objectRoot: THREE.Object3D,
  rig: InspectedRig,
  pair: CollisionPairDef,
  fA: WorldShapeFrame,
  fB: WorldShapeFrame,
  raw: RawContactResult,
  tolerance: number,
  softMargin: number,
  strength: number,
  ws: CharacterSolverWorkspace,
): number {
  const scale = computeSoftPushScale(raw.depth, tolerance, softMargin, strength);
  if (scale <= 1e-5) return 0;

  // Build stable outward push vector; for deep midline penetrations or vertical core pinches,
  // steer around the character's torso/head along the limb's own V0.7.6 side (+X Left, -X Right)
  // so limbs never deadlock vertically between Head(-Y)/Neck(+Y) or Chest(-Y)/Spine(+Y).
  ws.pushVec.copy(raw.normal);
  if (fA.collider.side !== 0 && !pair.isMirrorPair) {
    const isHeadNeck = pair.regionB === 'head' || pair.regionB === 'neck';
    const isTorsoCore = pair.regionB === 'chest' || pair.regionB === 'spine' || pair.regionB === 'pelvis';
    if (raw.depth > 0.075 || ((isHeadNeck || isTorsoCore) && raw.depth > 0.02)) {
      objectRoot.getWorldQuaternion(ws.rootWorldQ);
      ws.sideBias.set(fA.collider.side, 0, 0).applyQuaternion(ws.rootWorldQ);
      const outwardDot = ws.pushVec.dot(ws.sideBias);
      if (isHeadNeck && outwardDot < 0.45) {
        // Slide sideways around the cheek/ear instead of crushing down into the neck
        ws.sideBias.set(fA.collider.side * 0.88, 0.14, 0.25).applyQuaternion(ws.rootWorldQ);
        ws.pushVec.lerp(ws.sideBias, 0.65);
        safeNormalize(ws.pushVec, ws.sideBias.x, ws.sideBias.y, ws.sideBias.z);
      } else if (isTorsoCore && (Math.abs(ws.pushVec.y) > 0.62 || outwardDot < 0.2)) {
        // Determine whether the contact lies on the front (+Z) or back (-Z) of the torso
        ws.contactPt.copy(raw.pointA).sub(fB.worldCenter);
        ws.sideBias.set(0, 0, 1).applyQuaternion(ws.rootWorldQ);
        const zSign = ws.contactPt.dot(ws.sideBias) >= -0.02 ? 1 : -1;
        // Glide cleanly forward/back and outward around the ribcage/waist
        ws.sideBias.set(fA.collider.side * 0.62, 0.04, zSign * 0.78).applyQuaternion(ws.rootWorldQ);
        ws.pushVec.lerp(ws.sideBias, 0.68);
        safeNormalize(ws.pushVec, ws.sideBias.x, ws.sideBias.y, ws.sideBias.z);
      } else if (raw.depth > 0.075 && outwardDot < -0.25) {
        ws.sideBias.set(fA.collider.side * 0.65, 0.08, 0.28).applyQuaternion(ws.rootWorldQ);
        ws.pushVec.lerp(ws.sideBias, 0.55);
        safeNormalize(ws.pushVec, ws.sideBias.x, ws.sideBias.y, ws.sideBias.z);
      }
    }
  }

  const pushMag = (raw.depth - tolerance * 0.5) * scale;
  if (pushMag <= 1e-5) return 0;

  const sideA = fA.collider.side === 1 ? 'Left' : fA.collider.side === -1 ? 'Right' : '';
  const sideB = fB.collider.side === 1 ? 'Left' : fB.collider.side === -1 ? 'Right' : '';
  let totalDeg = 0;

  // 1. Symmetric mirror self-collisions (arm↔arm, leg↔leg): push BOTH sides equally (50/50)!
  if (pair.isMirrorPair && sideA && sideB) {
    const halfPush = pushMag * 0.54;
    const isLeg = pair.regionA === 'thigh' || pair.regionA === 'lowerLeg' || pair.regionA === 'foot';

    if (isLeg) {
      const upperA = rig.boneMap.get(`${sideA}UpperLeg`);
      const upperB = rig.boneMap.get(`${sideB}UpperLeg`);
      const lowerA = rig.boneMap.get(`${sideA}LowerLeg`);
      const lowerB = rig.boneMap.get(`${sideB}LowerLeg`);
      const wUpper = pair.regionA === 'thigh' ? 0.92 : 0.72;
      const wLower = pair.regionA === 'thigh' ? 0.0 : 0.26;

      ws.contactPt.copy(raw.pointA);
      ws.axisVec.copy(ws.pushVec).multiplyScalar(halfPush);
      totalDeg += applyWeightedBonePush(upperA, ws.contactPt, ws.axisVec, wUpper, ws);
      if (wLower > 0) totalDeg += applyWeightedBonePush(lowerA, ws.contactPt, ws.axisVec, wLower, ws);

      ws.contactPt.copy(raw.pointB);
      ws.axisVec.copy(ws.pushVec).multiplyScalar(-halfPush);
      totalDeg += applyWeightedBonePush(upperB, ws.contactPt, ws.axisVec, wUpper, ws);
      if (wLower > 0) totalDeg += applyWeightedBonePush(lowerB, ws.contactPt, ws.axisVec, wLower, ws);
      return totalDeg;
    }

    // Arm ↔ arm / palm ↔ palm / palm ↔ forearm
    const uA = rig.boneMap.get(`${sideA}UpperArm`);
    const uB = rig.boneMap.get(`${sideB}UpperArm`);
    const fBoneA = rig.boneMap.get(`${sideA}Forearm`);
    const fBoneB = rig.boneMap.get(`${sideB}Forearm`);

    ws.contactPt.copy(raw.pointA);
    ws.axisVec.copy(ws.pushVec).multiplyScalar(halfPush);
    totalDeg += applyWeightedBonePush(uA, ws.contactPt, ws.axisVec, pair.regionA === 'palm' ? 0.56 : 0.72, ws);
    if (pair.regionA === 'palm') {
      totalDeg += applyWeightedBonePush(fBoneA, ws.contactPt, ws.axisVec, 0.34, ws);
    }

    ws.contactPt.copy(raw.pointB);
    ws.axisVec.copy(ws.pushVec).multiplyScalar(-halfPush);
    totalDeg += applyWeightedBonePush(uB, ws.contactPt, ws.axisVec, pair.regionB === 'palm' ? 0.56 : 0.72, ws);
    if (pair.regionB === 'palm') {
      totalDeg += applyWeightedBonePush(fBoneB, ws.contactPt, ws.axisVec, 0.34, ws);
    }
    return totalDeg;
  }

  // 2. Intentional lap contact (palm/forearm vs thigh while sitting):
  //    Lift gently along upward/outward normal so hands rest cleanly ON thighs!
  if (isLapIntentionalPair(pair) && sideA) {
    ws.axisVec.copy(ws.pushVec).multiplyScalar(pushMag * 0.92);
    if (ws.axisVec.y < 0) ws.axisVec.y = Math.abs(ws.axisVec.y) * 0.35;
    ws.contactPt.copy(raw.pointA);
    const fBone = rig.boneMap.get(`${sideA}Forearm`);
    const uBone = rig.boneMap.get(`${sideA}UpperArm`);
    const hBone = rig.boneMap.get(`${sideA}Hand`);
    if (pair.regionA === 'palm') {
      totalDeg += applyWeightedBonePush(fBone, ws.contactPt, ws.axisVec, 0.45, ws);
      totalDeg += applyWeightedBonePush(uBone, ws.contactPt, ws.axisVec, 0.35, ws);
      totalDeg += applyWeightedBonePush(hBone, ws.contactPt, ws.axisVec, 0.2, ws);
    } else {
      totalDeg += applyWeightedBonePush(uBone, ws.contactPt, ws.axisVec, 0.72, ws);
    }
    return totalDeg;
  }

  // 3. Arm / palm / finger vs torso / head / neck / opposite shoulder
  if (!sideA) return 0;
  const shoulder = rig.boneMap.get(`${sideA}Shoulder`);
  const upperArm = rig.boneMap.get(`${sideA}UpperArm`);
  const forearm = rig.boneMap.get(`${sideA}Forearm`);
  const hand = rig.boneMap.get(`${sideA}Hand`);

  ws.contactPt.copy(raw.pointA);
  // Slight over-relaxation (1.06) helps Gauss-Seidel settle cleanly in 3-4 passes
  ws.axisVec.copy(ws.pushVec).multiplyScalar(pushMag * 1.06);

  if (pair.regionA === 'palm' || pair.regionA === 'finger') {
    const canShrug =
      pair.regionB === 'head' ||
      pair.regionB === 'neck' ||
      pair.regionB === 'chest' ||
      pair.regionB === 'shoulder';
    totalDeg += applyWeightedBonePush(upperArm, ws.contactPt, ws.axisVec, canShrug ? 0.54 : 0.62, ws);
    totalDeg += applyWeightedBonePush(forearm, ws.contactPt, ws.axisVec, 0.28, ws);
    if (canShrug) {
      totalDeg += applyWeightedBonePush(shoulder, ws.contactPt, ws.axisVec, 0.14, ws);
    }
    if (pair.regionA === 'finger') {
      totalDeg += applyWeightedBonePush(hand, ws.contactPt, ws.axisVec, 0.18, ws);
    }
    return totalDeg;
  }

  if (pair.regionA === 'forearm') {
    const canShrug =
      pair.regionB === 'head' ||
      pair.regionB === 'neck' ||
      pair.regionB === 'chest' ||
      pair.regionB === 'shoulder';
    totalDeg += applyWeightedBonePush(upperArm, ws.contactPt, ws.axisVec, canShrug ? 0.72 : 0.85, ws);
    if (canShrug) {
      totalDeg += applyWeightedBonePush(shoulder, ws.contactPt, ws.axisVec, 0.18, ws);
    }
    return totalDeg;
  }

  if (pair.regionA === 'upperArm') {
    totalDeg += applyWeightedBonePush(upperArm, ws.contactPt, ws.axisVec, 0.8, ws);
    totalDeg += applyWeightedBonePush(shoulder, ws.contactPt, ws.axisVec, 0.2, ws);
    return totalDeg;
  }

  return totalDeg;
}

function buildDiagnosticsFromWorkspace(
  profile: CharacterPhysicsProfile,
  rig: InspectedRig,
  ws: CharacterSolverWorkspace,
  cfg: CharacterPhysicsConfig,
  broadphaseRejected: number,
  narrowphaseTested: number,
  maxCorrectionDeg: number,
  issues: ShapeValidationIssue[],
  skipRefresh = false,
): CharacterCollisionDiagnostics {
  const collisions: CollisionContact[] = [];
  const detailedCollisions: DetailedCollisionReport[] = [];
  const nearContacts: DetailedCollisionReport[] = [];
  let maxDepth = 0;
  let totalPenetration = 0;
  let unresolvedCount = 0;

  if (!skipRefresh) {
    refreshWorkspaceFrames(rig, ws);
  }
  for (let i = 0; i < profile.pairs.length; i++) {
    const pair = profile.pairs[i];
    if (!cfg.selfCollisionEnabled && pair.isMirrorPair) continue;
    if (!cfg.fingerCollisionEnabled && pair.broadphaseDetail) continue;

    const iA = ws.pairAIdx[i];
    const iB = ws.pairBIdx[i];
    if (iA < 0 || iB < 0) continue;
    const fA = ws.frames[iA];
    const fB = ws.frames[iB];
    if (!boundingSpheresOverlap(fA.worldCenter, fA.worldRadius, fB.worldCenter, fB.worldRadius, NEAR_CONTACT_BAND)) {
      continue;
    }

    const hit = testShapePairCollision(fA, fB, ws.raw);
    const isIntentional = isLapIntentionalPair(pair);
    const corrDeg = roundNum(ws.pairCorrDeg[i], 2);
    const residual = hit ? Math.max(0, ws.raw.depth) : 0;

    if (ws.raw.distance > NEAR_CONTACT_BAND && corrDeg <= 0) continue;

    const severity = classifySeverity(residual, ws.raw.distance, isIntentional);
    const report: DetailedCollisionReport = {
      pairId: pair.id,
      colliderAId: pair.colliderAId,
      colliderBId: pair.colliderBId,
      regionA: pair.regionA,
      regionB: pair.regionB,
      depth: roundNum(residual, 5),
      distance: roundNum(ws.raw.distance, 5),
      normal: toPlainVec3(ws.raw.normal, 4),
      pointA: toPlainVec3(ws.raw.pointA, 4),
      pointB: toPlainVec3(ws.raw.pointB, 4),
      severity,
      isIntentionalContact: isIntentional,
      correctionAppliedDeg: corrDeg,
      unresolvedDepth: roundNum(residual, 5),
    };

    if (severity === 'near_contact') {
      nearContacts.push(report);
    } else {
      collisions.push({
        pairId: report.pairId,
        colliderAId: report.colliderAId,
        colliderBId: report.colliderBId,
        regionA: report.regionA,
        regionB: report.regionB,
        depth: report.depth,
        distance: report.distance,
        normal: report.normal,
        pointA: report.pointA,
        pointB: report.pointB,
      });
      detailedCollisions.push(report);
      unresolvedCount++;
      totalPenetration += residual;
      if (residual > maxDepth) maxDepth = residual;
    }
  }

  return {
    valid: issues.length === 0,
    shapeCount: profile.colliders.length,
    pairCount: profile.pairs.length,
    broadphaseRejected,
    narrowphaseTested,
    collisions,
    nearContacts,
    detailedCollisions,
    maxDepth: roundNum(maxDepth, 5),
    totalPenetration: roundNum(totalPenetration, 5),
    unresolvedCount,
    maxCorrectionDeg: roundNum(maxCorrectionDeg, 2),
    issues,
  };
}

/**
 * Deterministic, weighted, multi-pass quaternion-space constraint solver.
 *
 * - Uses per-character pre-allocated `CharacterSolverWorkspace` (no global shared mutable solver state).
 * - Keeps collision prevention and joint-limit enforcement independently configurable.
 * - Immediately returns a no-op for imported GLTF/GLB rigs (`rig.info.kind !== 'humanoid_procedural'`).
 * - Optional `state` parameter enables gentle temporal smoothing hooks without affecting stateless scrubbing.
 */
export function solveCharacterConstraints(
  objectRoot: THREE.Object3D,
  rig: InspectedRig,
  profile: CharacterPhysicsProfile | null,
  config: Partial<CharacterPhysicsConfig> = {},
  state?: PhysicsSolverState,
  options?: {
    jointLimits?: Readonly<Record<string, SwingTwistLimit>>;
    includeDiagnostics?: boolean;
    /** Optional deterministic timeline timestamp in seconds */
    timestampSec?: number;
  },
): SolveConstraintsResult {
  const cfg: CharacterPhysicsConfig = { ...DEFAULT_CHARACTER_PHYSICS_CONFIG, ...config };

  if (
    !profile ||
    rig.info.kind !== 'humanoid_procedural' ||
    !cfg.enabled ||
    (!cfg.collisionEnabled && !cfg.jointLimitsEnabled)
  ) {
    return {
      applied: false,
      collisionCorrections: 0,
      jointLimitClamps: 0,
      iterationsRun: 0,
      broadphaseRejected: 0,
      narrowphaseTested: 0,
      maxInitialDepth: 0,
      maxRemainingDepth: 0,
      maxJointRotationDeg: 0,
    };
  }

  const limits = options?.jointLimits ?? DEFAULT_HUMANOID_JOINT_LIMITS;
  const ws = getOrCreateWorkspace(objectRoot, profile);
  const wantDiag = Boolean(options?.includeDiagnostics);
  const strength = clamp(cfg.strength, 0, 1);
  const softMargin = Math.max(0.001, cfg.softMargin);
  const maxIter = clamp(Math.round(cfg.solverIterations), 1, 8);

  if (wantDiag) {
    ws.pairInitialDepth.fill(0);
    ws.pairFinalDepth.fill(0);
    ws.pairCorrDeg.fill(0);
  } else {
    ws.pairCorrDeg.fill(0);
  }

  objectRoot.updateMatrixWorld(true);

  // Save initial bone quats if caller wants net rotation / optional temporal damping
  let jointLimitClamps = 0;
  let maxJointRotationDeg = 0;

  // Stage 1: Joint-separation guard + initial swing-twist limit clamp (independent of collisions)
  const preClamp = enforceJointConstraintsPass(rig, limits, ws, cfg.jointLimitsEnabled);
  jointLimitClamps += preClamp.clampedCount;
  if (preClamp.maxDeltaDeg > maxJointRotationDeg) {
    maxJointRotationDeg = preClamp.maxDeltaDeg;
  }
  if (preClamp.clampedCount > 0) {
    objectRoot.updateMatrixWorld(true);
  }

  // Stage 2: Weighted multi-pass collision resolution
  let collisionCorrections = 0;
  let iterationsRun = 0;
  let broadphaseRejected = 0;
  let narrowphaseTested = 0;
  let maxInitialDepth = 0;
  let maxRemainingDepth = 0;

  if (cfg.collisionEnabled && strength > 1e-5) {
    const pCount = profile.pairs.length;
    let anyMovedEver = false;

    for (let iter = 0; iter < maxIter; iter++) {
      iterationsRun++;
      let anyMoved = false;
      refreshWorkspaceFrames(rig, ws);

      for (let i = 0; i < pCount; i++) {
        const pair = profile.pairs[i];
        if (!cfg.selfCollisionEnabled && pair.isMirrorPair) continue;
        if (!cfg.fingerCollisionEnabled && pair.broadphaseDetail) continue;

        const iA = ws.pairAIdx[i];
        const iB = ws.pairBIdx[i];
        if (iA < 0 || iB < 0) continue;

        const fA = ws.frames[iA];
        const fB = ws.frames[iB];

        if (!boundingSpheresOverlap(fA.worldCenter, fA.worldRadius, fB.worldCenter, fB.worldRadius)) {
          if (iter === 0) broadphaseRejected++;
          continue;
        }

        if (iter === 0) narrowphaseTested++;
        const hit = testShapePairCollision(fA, fB, ws.raw);
        if (!hit) continue;

        const tolerance = isLapIntentionalPair(pair) ? LAP_CONTACT_TOLERANCE : PENETRATION_TOLERANCE;
        const depth = ws.raw.depth;

        if (iter === 0) {
          if (depth > tolerance && depth > maxInitialDepth) maxInitialDepth = depth;
          if (wantDiag) ws.pairInitialDepth[i] = depth;
        }

        if (depth <= tolerance) continue;

        // Pass dampening eases deep penetrations smoothly without fighting across iterations
        const iterFactor = iter === 0 ? 0.78 : iter === 1 ? 0.85 : 0.92;
        const corrDeg = resolveCollisionPair(
          objectRoot,
          rig,
          pair,
          fA,
          fB,
          ws.raw,
          tolerance,
          softMargin,
          strength * iterFactor,
          ws,
        );

        if (corrDeg > 0.01) {
          collisionCorrections++;
          ws.pairCorrDeg[i] += corrDeg;
          if (corrDeg > maxJointRotationDeg) maxJointRotationDeg = corrDeg;
          // Refresh moved limb side(s) so child shapes stay exact in Gauss-Seidel without touching torso/head
          refreshSideFrames(rig, ws, fA.collider.side, fB.collider.side, pair.isMirrorPair);
          anyMoved = true;
          anyMovedEver = true;
        }
      }

      if (!anyMoved) break;

      // Re-clamp joint limits inside loop so collision pushes never hyper-extend elbows/knees
      if (cfg.jointLimitsEnabled) {
        const innerClamp = enforceJointConstraintsPass(rig, limits, ws, true);
        jointLimitClamps += innerClamp.clampedCount;
        if (innerClamp.maxDeltaDeg > maxJointRotationDeg) {
          maxJointRotationDeg = innerClamp.maxDeltaDeg;
        }
        if (innerClamp.clampedCount > 0) {
          objectRoot.updateMatrixWorld(true);
        }
      }
    }

    // Measure residual penetration across active pairs (skip redundant scan when nothing moved)
    if (!anyMovedEver) {
      maxRemainingDepth = maxInitialDepth;
    } else {
      refreshWorkspaceFrames(rig, ws);
      for (let i = 0; i < pCount; i++) {
        const pair = profile.pairs[i];
        if (!cfg.selfCollisionEnabled && pair.isMirrorPair) continue;
        if (!cfg.fingerCollisionEnabled && pair.broadphaseDetail) continue;
        const iA = ws.pairAIdx[i];
        const iB = ws.pairBIdx[i];
        if (iA < 0 || iB < 0) continue;
        const fA = ws.frames[iA];
        const fB = ws.frames[iB];
        if (!boundingSpheresOverlap(fA.worldCenter, fA.worldRadius, fB.worldCenter, fB.worldRadius)) continue;
        if (!testShapePairCollision(fA, fB, ws.raw)) continue;
        const tolerance = isLapIntentionalPair(pair) ? LAP_CONTACT_TOLERANCE : PENETRATION_TOLERANCE;
        if (ws.raw.depth > tolerance && ws.raw.depth > maxRemainingDepth) {
          maxRemainingDepth = ws.raw.depth;
        }
        if (wantDiag) ws.pairFinalDepth[i] = ws.raw.depth;
      }
    }
  }

  // Record optional solver state timestamp deterministically when provided
  if (state) {
    if (options?.timestampSec !== undefined && Number.isFinite(options.timestampSec)) {
      state.lastTimestampSec = options.timestampSec;
    } else {
      state.lastTimestampSec += 1 / 60;
    }
  }

  const applied = collisionCorrections > 0 || jointLimitClamps > 0;
  const result: SolveConstraintsResult = {
    applied,
    collisionCorrections,
    jointLimitClamps,
    iterationsRun,
    broadphaseRejected,
    narrowphaseTested,
    maxInitialDepth: roundNum(maxInitialDepth, 5),
    maxRemainingDepth: roundNum(maxRemainingDepth, 5),
    maxJointRotationDeg: roundNum(maxJointRotationDeg, 2),
  };

  if (wantDiag) {
    result.diagnostics = buildDiagnosticsFromWorkspace(
      profile,
      rig,
      ws,
      cfg,
      broadphaseRejected,
      narrowphaseTested,
      maxJointRotationDeg,
      validatePhysicsProfile(profile, rig),
    );
  }

  return result;
}

/**
 * Enhanced read-only collision diagnostics reusing the per-character pooled workspace
 * (no Map or WorldShapeFrame allocations after first call!).
 * Distinguishes actual penetrations from acceptable near-contacts / gentle grazes.
 */
export function diagnoseCharacterCollisions(
  objectRoot: THREE.Object3D,
  rig: InspectedRig,
  profile: CharacterPhysicsProfile | null,
  config: Partial<CharacterPhysicsConfig> = {},
): CharacterCollisionDiagnostics {
  if (!profile || rig.info.kind !== 'humanoid_procedural') {
    return {
      valid: true,
      shapeCount: 0,
      pairCount: 0,
      broadphaseRejected: 0,
      narrowphaseTested: 0,
      collisions: [],
      nearContacts: [],
      detailedCollisions: [],
      maxDepth: 0,
      totalPenetration: 0,
      unresolvedCount: 0,
      maxCorrectionDeg: 0,
      issues: [],
    };
  }

  const cfg: CharacterPhysicsConfig = { ...DEFAULT_CHARACTER_PHYSICS_CONFIG, ...config };
  const ws = getOrCreateWorkspace(objectRoot, profile);
  ws.pairCorrDeg.fill(0);

  objectRoot.updateMatrixWorld(true);
  refreshWorkspaceFrames(rig, ws);

  let broadphaseRejected = 0;
  let narrowphaseTested = 0;
  for (let i = 0; i < profile.pairs.length; i++) {
    const pair = profile.pairs[i];
    if (!cfg.selfCollisionEnabled && pair.isMirrorPair) continue;
    if (!cfg.fingerCollisionEnabled && pair.broadphaseDetail) continue;
    const iA = ws.pairAIdx[i];
    const iB = ws.pairBIdx[i];
    if (iA < 0 || iB < 0) continue;
    if (
      !boundingSpheresOverlap(
        ws.frames[iA].worldCenter,
        ws.frames[iA].worldRadius,
        ws.frames[iB].worldCenter,
        ws.frames[iB].worldRadius,
        NEAR_CONTACT_BAND,
      )
    ) {
      broadphaseRejected++;
    } else {
      narrowphaseTested++;
    }
  }

  return buildDiagnosticsFromWorkspace(
    profile,
    rig,
    ws,
    cfg,
    broadphaseRejected,
    narrowphaseTested,
    0,
    validatePhysicsProfile(profile, rig),
    true,
  );
}

// ===========================================================================
// Stage C: Toggleable 3D Colliders Debug Overlay
// ===========================================================================

export interface PhysicsDebugOverlayHandle {
  group: THREE.Group;
  update: (config?: Partial<CharacterPhysicsConfig>) => void;
  setProfile: (nextProfile: CharacterPhysicsProfile | null) => void;
  dispose: () => void;
}

const _dbgInvRootMat = new THREE.Matrix4();
const _dbgInvRootQuat = new THREE.Quaternion();
const _dbgRootScale = new THREE.Vector3();
const _dbgRootPos = new THREE.Vector3();
const _dbgRootQuat = new THREE.Quaternion();
const _dbgLocalA = new THREE.Vector3();
const _dbgLocalB = new THREE.Vector3();
const _dbgLocalCenter = new THREE.Vector3();
const _dbgDir = new THREE.Vector3();
const _dbgUp = new THREE.Vector3(0, 1, 0);
const _dbgQuat = new THREE.Quaternion();

function getBaseColliderColor(region: CollisionRegion): number {
  switch (region) {
    case 'head':
    case 'neck':
      return 0x38bdf8; // cyan-blue
    case 'chest':
    case 'spine':
    case 'pelvis':
      return 0x60a5fa; // sky
    case 'shoulder':
    case 'upperArm':
    case 'forearm':
    case 'palm':
      return 0x34d399; // emerald
    case 'finger':
      return 0x2dd4bf; // soft teal
    case 'thigh':
    case 'lowerLeg':
    case 'foot':
      return 0xa78bfa; // violet
  }
}

const DBG_NEAR_CONTACT_COLOR = 0xf59e0b; // amber
const DBG_PENETRATION_COLOR = 0xef4444; // bright red

interface DebugColliderItem {
  id: string;
  region: CollisionRegion;
  kind: ColliderShape['kind'];
  baseColor: number;
  baseOpacity: number;
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
}

function buildDebugGeometry(col: ColliderShape): THREE.BufferGeometry {
  if (col.kind === 'ellipsoid') {
    const geo = new THREE.SphereGeometry(1, 14, 10);
    geo.scale(col.radii.x, col.radii.y, col.radii.z);
    return geo;
  }
  if (col.kind === 'oriented_box') {
    return new THREE.BoxGeometry(
      col.halfExtents.x * 2 + col.rounding * 2,
      col.halfExtents.y * 2 + col.rounding * 2,
      col.halfExtents.z * 2 + col.rounding * 2,
    );
  }
  // Capsule / tapered capsule: lathe profile normalized around total height = 1?
  // Build unit cylinder shaft scaled to live segment length + baked radial taper.
  const rA = Math.max(0.002, col.radiusA);
  const rB = Math.max(0.002, col.radiusB);
  const segLen = Math.max(0.02, col.localA.distanceTo(col.localB));
  const points: THREE.Vector2[] = [];
  const capSegs = 4;
  // Bottom cap (around A at y = -segLen/2)
  for (let i = 0; i <= capSegs; i++) {
    const theta = -Math.PI / 2 + (i / capSegs) * (Math.PI / 2);
    points.push(new THREE.Vector2(Math.max(0.0005, Math.cos(theta) * rA), -segLen * 0.5 + Math.sin(theta) * rA));
  }
  // Top cap (around B at y = +segLen/2)
  for (let i = 0; i <= capSegs; i++) {
    const theta = (i / capSegs) * (Math.PI / 2);
    points.push(new THREE.Vector2(Math.max(0.0005, Math.cos(theta) * rB), segLen * 0.5 + Math.sin(theta) * rB));
  }
  return new THREE.LatheGeometry(points, 10);
}

/**
 * Creates a toggleable wireframe 3D collision overlay attached under `objectRoot`.
 * - Returns immediately on `update()` when hidden (zero performance cost).
 * - Colors colliders by status: region color (normal), amber (near-contact / intentional lap graze), red (penetration).
 * - Automatically rebuilds shapes when `profile.signature` changes (e.g. body proportions).
 */
export function createPhysicsDebugOverlay(
  objectRoot: THREE.Object3D,
  rig: InspectedRig,
  initialProfile: CharacterPhysicsProfile | null,
): PhysicsDebugOverlayHandle {
  const group = new THREE.Group();
  group.name = 'PhysicsCollidersOverlay';
  group.visible = false;
  group.userData.isDebugOverlay = true;

  let activeProfile: CharacterPhysicsProfile | null = initialProfile;
  let activeSignature = '';
  let items: DebugColliderItem[] = [];
  const statusById = new Map<string, 0 | 1 | 2>(); // 0 = normal, 1 = near, 2 = penetration

  const clearItems = () => {
    for (const item of items) {
      item.mesh.geometry.dispose();
      item.material.dispose();
      item.mesh.removeFromParent();
    }
    items = [];
    activeSignature = '';
  };

  const rebuildIfNeeded = () => {
    if (!activeProfile) {
      if (items.length > 0) clearItems();
      return;
    }
    if (activeProfile.signature === activeSignature && items.length > 0) return;
    clearItems();
    activeSignature = activeProfile.signature;

    for (const col of activeProfile.colliders) {
      const baseColor = getBaseColliderColor(col.region);
      const baseOpacity = col.region === 'finger' ? 0.28 : 0.42;
      const mat = new THREE.MeshBasicMaterial({
        color: baseColor,
        wireframe: true,
        transparent: true,
        opacity: baseOpacity,
        depthWrite: false,
        depthTest: false,
      });
      const geo = buildDebugGeometry(col);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = `ColliderDbg_${col.id}`;
      mesh.renderOrder = col.region === 'finger' ? 995 : 998;
      mesh.raycast = () => {}; // Never block bone/gizmo/object picking
      group.add(mesh);
      items.push({
        id: col.id,
        region: col.region,
        kind: col.kind,
        baseColor,
        baseOpacity,
        mesh,
        material: mat,
      });
    }
  };

  const setProfile = (nextProfile: CharacterPhysicsProfile | null) => {
    activeProfile = nextProfile;
    if (group.visible) {
      rebuildIfNeeded();
    } else if (!nextProfile && items.length > 0) {
      clearItems();
    }
  };

  const update = (config?: Partial<CharacterPhysicsConfig>) => {
    if (!group.visible || !activeProfile || rig.info.kind !== 'humanoid_procedural') return;
    rebuildIfNeeded();
    if (items.length === 0) return;

    const cfg: CharacterPhysicsConfig = { ...DEFAULT_CHARACTER_PHYSICS_CONFIG, ...config };
    const ws = getOrCreateWorkspace(objectRoot, activeProfile);

    objectRoot.updateMatrixWorld(true);
    refreshWorkspaceFrames(rig, ws);
    _dbgInvRootMat.copy(objectRoot.matrixWorld).invert();
    objectRoot.matrixWorld.decompose(_dbgRootPos, _dbgRootQuat, _dbgRootScale);
    _dbgInvRootQuat.copy(_dbgRootQuat).invert();
    const invAvgScale =
      1 / Math.max(1e-4, (Math.abs(_dbgRootScale.x) + Math.abs(_dbgRootScale.y) + Math.abs(_dbgRootScale.z)) / 3);

    // Evaluate live pair statuses for coloring (zero-alloc against workspace)
    statusById.clear();
    for (let i = 0; i < activeProfile.pairs.length; i++) {
      const pair = activeProfile.pairs[i];
      if (!cfg.selfCollisionEnabled && pair.isMirrorPair) continue;
      if (!cfg.fingerCollisionEnabled && pair.broadphaseDetail) continue;
      const iA = ws.pairAIdx[i];
      const iB = ws.pairBIdx[i];
      if (iA < 0 || iB < 0) continue;
      const fA = ws.frames[iA];
      const fB = ws.frames[iB];
      if (!boundingSpheresOverlap(fA.worldCenter, fA.worldRadius, fB.worldCenter, fB.worldRadius, NEAR_CONTACT_BAND)) {
        continue;
      }
      const hit = testShapePairCollision(fA, fB, ws.raw);
      const isIntentional = isLapIntentionalPair(pair);
      const tol = isIntentional ? LAP_CONTACT_TOLERANCE : PENETRATION_TOLERANCE;
      let status: 0 | 1 | 2 = 0;
      if (hit && ws.raw.depth > tol) {
        status = 2;
      } else if (ws.raw.distance <= NEAR_CONTACT_BAND) {
        status = 1;
      }
      if (status > 0) {
        const prevA = statusById.get(pair.colliderAId) ?? 0;
        const prevB = statusById.get(pair.colliderBId) ?? 0;
        if (status > prevA) statusById.set(pair.colliderAId, status);
        if (status > prevB) statusById.set(pair.colliderBId, status);
      }
    }

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const fIdx = ws.frameIndexById.get(item.id);
      if (fIdx === undefined) continue;
      const f = ws.frames[fIdx];

      if (f.collider.kind === 'capsule' || f.collider.kind === 'tapered_capsule') {
        _dbgLocalA.copy(f.worldA).applyMatrix4(_dbgInvRootMat);
        _dbgLocalB.copy(f.worldB).applyMatrix4(_dbgInvRootMat);
        _dbgLocalCenter.addVectors(_dbgLocalA, _dbgLocalB).multiplyScalar(0.5);
        _dbgDir.subVectors(_dbgLocalB, _dbgLocalA);
        const len = _dbgDir.length();
        item.mesh.position.copy(_dbgLocalCenter);
        if (len > 1e-5) {
          _dbgDir.multiplyScalar(1 / len);
          _dbgQuat.setFromUnitVectors(_dbgUp, _dbgDir);
          item.mesh.quaternion.copy(_dbgQuat);
        }
        item.mesh.scale.setScalar(1);
        const baseSeg = Math.max(0.02, f.collider.localA.distanceTo(f.collider.localB));
        const rMax = Math.max(0.002, f.collider.radiusA, f.collider.radiusB);
        const yScale = (len + rMax * 2) / (baseSeg + rMax * 2);
        item.mesh.scale.set(1, Math.max(0.25, Math.min(2.5, yScale)), 1);
      } else {
        _dbgLocalCenter.copy(f.worldCenter).applyMatrix4(_dbgInvRootMat);
        item.mesh.position.copy(_dbgLocalCenter);
        item.mesh.quaternion.multiplyQuaternions(_dbgInvRootQuat, f.worldQuat).normalize();
        const sX = Math.abs(f.worldScale.x) * invAvgScale;
        const sY = Math.abs(f.worldScale.y) * invAvgScale;
        const sZ = Math.abs(f.worldScale.z) * invAvgScale;
        item.mesh.scale.set(sX, sY, sZ);
      }

      const st = statusById.get(item.id) ?? 0;
      if (st === 2) {
        item.material.color.setHex(DBG_PENETRATION_COLOR);
        item.material.opacity = 0.88;
      } else if (st === 1) {
        item.material.color.setHex(DBG_NEAR_CONTACT_COLOR);
        item.material.opacity = 0.68;
      } else {
        item.material.color.setHex(item.baseColor);
        item.material.opacity = item.baseOpacity;
      }
      item.mesh.visible = cfg.fingerCollisionEnabled || item.region !== 'finger';
    }
  };

  const dispose = () => {
    clearItems();
    group.removeFromParent();
  };

  return { group, update, setProfile, dispose };
}


