import * as THREE from 'three';
import { BoneTransformData, IKChainId, IKTargetData, Vec3, roundNum } from '../types/studio';
import { HUMANOID_IK_CHAINS } from './humanoidRig';
import { InspectedRig } from './rigInspector';

const RAD_TO_DEG = 180 / Math.PI;
const EPS = 1e-5;

// Scratch objects for zero-GC IK computation
const _invRootMat = new THREE.Matrix4();
const _rootPos = new THREE.Vector3();
const _midRestPos = new THREE.Vector3();
const _endRestPos = new THREE.Vector3();
const _targetLocal = new THREE.Vector3();
const _poleLocal = new THREE.Vector3();
const _toTarget = new THREE.Vector3();
const _toPole = new THREE.Vector3();
const _bendAxis = new THREE.Vector3();
const _upperDir = new THREE.Vector3();
const _lowerDir = new THREE.Vector3();
const _parentWorldQuat = new THREE.Quaternion();
const _rootWorldQuat = new THREE.Quaternion();
const _restUpperDirLocal = new THREE.Vector3();
const _restLowerDirLocal = new THREE.Vector3();
const _deltaQuat = new THREE.Quaternion();
const _targetUpperRootQuat = new THREE.Quaternion();
const _targetLowerRootQuat = new THREE.Quaternion();
const _upperLocalQuat = new THREE.Quaternion();
const _lowerLocalQuat = new THREE.Quaternion();
const _upperRestRootQuat = new THREE.Quaternion();
const _lowerRestRootQuat = new THREE.Quaternion();
const _tempEuler = new THREE.Euler(0, 0, 0, 'XYZ');

export interface PureTwoBoneSolution {
  /** Solved mid-joint (elbow/knee) position in the same space as inputs */
  midPosition: Vec3;
  /** Solved end-effector (hand/foot) position in the same space as inputs */
  endPosition: Vec3;
  /** Angle at the upper joint between direct target line and upper limb (radians) */
  upperBendAngle: number;
  /** Interior angle at the hinge joint (radians) */
  hingeAngle: number;
  /** Clamped reach distance used by the solver */
  distance: number;
  /** True if target exceeded max limb length and was safely clamped */
  clampedMax: boolean;
}

/**
 * Pure analytical 2-bone law-of-cosines IK solver.
 * Works identically in browser Three.js scenes and headless Node math tests.
 */
export function computeTwoBonePositions(
  origin: Vec3,
  target: Vec3,
  pole: Vec3,
  lenUpper: number,
  lenLower: number,
): PureTwoBoneSolution {
  const safeL1 = Math.max(0.01, lenUpper);
  const safeL2 = Math.max(0.01, lenLower);
  const maxReach = (safeL1 + safeL2) * 0.999;
  const minReach = Math.max(0.02, Math.abs(safeL1 - safeL2) * 1.02);

  const dx = target.x - origin.x;
  const dy = target.y - origin.y;
  const dz = target.z - origin.z;
  const rawDist = Math.hypot(dx, dy, dz);
  const clampedMax = rawDist > maxReach;
  const dist = Math.max(minReach, Math.min(maxReach, rawDist < EPS ? minReach : rawDist));

  const dirX = rawDist < EPS ? 0 : dx / rawDist;
  const dirY = rawDist < EPS ? -1 : dy / rawDist;
  const dirZ = rawDist < EPS ? 0 : dz / rawDist;

  // Law of cosines for upper joint offset angle and interior elbow/knee angle
  const cosAlpha = Math.max(
    -1,
    Math.min(1, (safeL1 * safeL1 + dist * dist - safeL2 * safeL2) / (2 * safeL1 * dist)),
  );
  const cosBeta = Math.max(
    -1,
    Math.min(1, (safeL1 * safeL1 + safeL2 * safeL2 - dist * dist) / (2 * safeL1 * safeL2)),
  );
  const alpha = Math.acos(cosAlpha);
  const hingeAngle = Math.acos(cosBeta);

  // Project pole vector onto the plane perpendicular to target direction
  const px = pole.x - origin.x;
  const py = pole.y - origin.y;
  const pz = pole.z - origin.z;
  const dot = px * dirX + py * dirY + pz * dirZ;
  let bendX = px - dirX * dot;
  let bendY = py - dirY * dot;
  let bendZ = pz - dirZ * dot;
  let bendLen = Math.hypot(bendX, bendY, bendZ);

  if (bendLen < EPS) {
    // Fallback perpendicular axis when pole is collinear with target
    const fx = Math.abs(dirY) < 0.9 ? 0 : 1;
    const fy = Math.abs(dirY) < 0.9 ? 1 : 0;
    const fz = 0;
    bendX = fy * dirZ - fz * dirY;
    bendY = fz * dirX - fx * dirZ;
    bendZ = fx * dirY - fy * dirX;
    bendLen = Math.max(EPS, Math.hypot(bendX, bendY, bendZ));
  }

  bendX /= bendLen;
  bendY /= bendLen;
  bendZ /= bendLen;

  const along = safeL1 * Math.cos(alpha);
  const across = safeL1 * Math.sin(alpha);

  const midPosition: Vec3 = {
    x: origin.x + dirX * along + bendX * across,
    y: origin.y + dirY * along + bendY * across,
    z: origin.z + dirZ * along + bendZ * across,
  };

  const endPosition: Vec3 = {
    x: origin.x + dirX * dist,
    y: origin.y + dirY * dist,
    z: origin.z + dirZ * dist,
  };

  return {
    midPosition,
    endPosition,
    upperBendAngle: alpha,
    hingeAngle,
    distance: dist,
    clampedMax,
  };
}

interface TorsoSlice {
  yLo: number;
  yHi: number;
  yMid: number;
  cx: number;
  cz: number;
  rx: number;
  rz: number;
}

interface TorsoBand {
  boneName: 'Hips' | 'Spine' | 'Chest';
  slices: TorsoSlice[];
  minY: number;
  maxY: number;
}

interface LocalEllipsoid {
  boneName: 'Head' | 'Neck';
  cx: number;
  cy: number;
  cz: number;
  rx: number;
  ry: number;
  rz: number;
}

export interface TorsoCollisionProfile {
  bands: TorsoBand[];
  forearmPad: number;
  handPad: number;
  /** Live Head and Neck collision ellipsoids derived from actual mesh bounds */
  headEllipsoid: LocalEllipsoid | null;
  neckEllipsoid: LocalEllipsoid | null;
  /** Extreme boundary points of the actual hand mesh in Hand-local rest space */
  handSamplePoints: Record<'leftArm' | 'rightArm', THREE.Vector3[]>;
  /** Rest-space hand length past the wrist bone */
  handLength: number;
  /** Fallback radii if no Body Organic SkinnedMesh exists */
  fallbackRx: number;
  fallbackRz: number;
}

export interface ArmClearanceReport {
  chainId: 'leftArm' | 'rightArm';
  poseSource: string;
  handMinRatio: number;
  handPenetrating: boolean;
  handWorldPos: Vec3;
  handWorstPoint: Vec3;
  forearmMinRatio: number;
  forearmPenetrating: boolean;
  forearmWorstPoint: Vec3;
  elbowRatio: number;
  elbowWorldPos: Vec3;
  upperArmWorldPos: Vec3;
  upperArmWorldRotDeg: Vec3;
  forearmWorldRotDeg: Vec3;
  handWorldRotDeg: Vec3;
}

const _profileCache = new WeakMap<THREE.Object3D, TorsoCollisionProfile>();

const _invBandMat = new THREE.Matrix4();
const _bandLocal = new THREE.Vector3();
const _bandPush = new THREE.Vector3();
const _worldPush = new THREE.Vector3();
const _bandNormalMat = new THREE.Matrix3();
const _sampleWorld = new THREE.Vector3();
const _wristWorld = new THREE.Vector3();
const _elbowWorld = new THREE.Vector3();
const _shoulderWorld = new THREE.Vector3();
const _handMat = new THREE.Matrix4();
const _dirFrom = new THREE.Vector3();
const _dirTo = new THREE.Vector3();
const _corrQuat = new THREE.Quaternion();
const _corrEuler = new THREE.Euler(0, 0, 0, 'XYZ');

function extractExtremeHandPoints(mesh: THREE.SkinnedMesh, handBone: THREE.Bone): { pts: THREE.Vector3[]; maxLen: number } {
  const pos = mesh.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
  if (!pos || pos.count === 0) return { pts: [new THREE.Vector3(0, -0.08, 0)], maxLen: 0.14 };
  const invHand = handBone.matrixWorld.clone().invert();
  const dirs = [
    new THREE.Vector3(0, -1, 0),   // fingertips
    new THREE.Vector3(0, -1, 0.55).normalize(), // thumb/index distal
    new THREE.Vector3(0, -1, -0.55).normalize(), // pinky distal
    new THREE.Vector3(1, -0.35, 0).normalize(),  // +X palm/back face
    new THREE.Vector3(-1, -0.35, 0).normalize(), // -X palm/back face
    new THREE.Vector3(0, -0.45, 1).normalize(),  // thumb side
    new THREE.Vector3(0, -0.45, -1).normalize(), // pinky side
    new THREE.Vector3(1, -0.85, 0.35).normalize(),
    new THREE.Vector3(-1, -0.85, 0.35).normalize(),
    new THREE.Vector3(1, -0.85, -0.35).normalize(),
    new THREE.Vector3(-1, -0.85, -0.35).normalize(),
    new THREE.Vector3(0, -0.15, 1).normalize(),  // thumb base
    new THREE.Vector3(0, -0.15, -1).normalize(), // heel pinky side
  ];
  const bestDot = new Float32Array(dirs.length).fill(-Infinity);
  const bestPts: THREE.Vector3[] = dirs.map(() => new THREE.Vector3());
  const tmp = new THREE.Vector3();
  let maxLen = 0;

  for (let i = 0; i < pos.count; i++) {
    tmp.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld).applyMatrix4(invHand);
    const len = tmp.length();
    if (len > maxLen) maxLen = len;
    // Skip very top cuff vertices right inside the wrist joint
    if (tmp.y > 0.015) continue;
    for (let d = 0; d < dirs.length; d++) {
      const dot = tmp.x * dirs[d].x + tmp.y * dirs[d].y + tmp.z * dirs[d].z;
      if (dot > bestDot[d]) {
        bestDot[d] = dot;
        bestPts[d].copy(tmp);
      }
    }
  }

  // Always include palm center + wrist center
  const out: THREE.Vector3[] = [new THREE.Vector3(0, -Math.min(0.08, maxLen * 0.45), 0)];
  for (let d = 0; d < dirs.length; d++) {
    if (bestDot[d] > -Infinity) {
      const candidate = bestPts[d];
      let dup = false;
      for (const ex of out) {
        if (ex.distanceToSquared(candidate) < 0.0004) { dup = true; break; }
      }
      if (!dup) out.push(candidate);
    }
  }
  return { pts: out, maxLen: Math.max(0.10, maxLen) };
}

/**
 * Lazily computes & caches the real 3-zone (Hips/Spine/Chest) torso collision profile
 * and extreme hand mesh points directly from the character's rest-pose SkinnedMeshes.
 * Works accurately across all 6 character presets and any custom proportions.
 */
export function getTorsoCollisionProfile(
  objectRoot: THREE.Object3D,
  rig: InspectedRig,
): TorsoCollisionProfile {
  const cached = _profileCache.get(objectRoot);
  if (cached) return cached;

  // Save current poses so rest-pose measurement never disturbs live animation state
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
  objectRoot.traverse((o) => {
    const sm = o as THREE.SkinnedMesh;
    if (!sm.isSkinnedMesh) return;
    if (sm.name === 'Body Organic SkinnedMesh') bodyMesh = sm;
    else if (sm.name === 'Left Hand Organic SkinnedMesh') leftHandMesh = sm;
    else if (sm.name === 'Right Hand Organic SkinnedMesh') rightHandMesh = sm;
  });

  const lUpBone = rig.boneMap.get('LeftUpperArm');
  const rUpBone = rig.boneMap.get('RightUpperArm');
  const shSpan = lUpBone && rUpBone
    ? Math.abs(
        lUpBone.getWorldPosition(new THREE.Vector3()).applyMatrix4(objectRoot.matrixWorld.clone().invert()).x,
      )
    : 0.36;
  const fallbackRx = Math.max(0.18, shSpan * 0.78);
  const fallbackRz = fallbackRx * 0.68;

  const bands: TorsoBand[] = [];
  let forearmPad = 0.036;

  if (bodyMesh) {
    const bm = bodyMesh as THREE.SkinnedMesh;
    const pos = bm.geometry.getAttribute('position') as THREE.BufferAttribute;
    const si = bm.geometry.getAttribute('skinIndex') as THREE.BufferAttribute;
    const sw = bm.geometry.getAttribute('skinWeight') as THREE.BufferAttribute;
    if (pos && si && sw && bm.skeleton) {
      const idxMap = new Map<string, number>();
      bm.skeleton.bones.forEach((b, i) => idxMap.set(b.name, i));
      const hipsIdx = idxMap.get('Hips') ?? -1;
      const spineIdx = idxMap.get('Spine') ?? -1;
      const chestIdx = idxMap.get('Chest') ?? -1;

      const bandDefs: Array<{ boneName: 'Hips' | 'Spine' | 'Chest'; idx: number }> = [
        { boneName: 'Hips', idx: hipsIdx },
        { boneName: 'Spine', idx: spineIdx },
        { boneName: 'Chest', idx: chestIdx },
      ];

      // Measure actual forearm thickness near forearm midpoint for accurate forearmPad
      const lEl = rig.boneMap.get('LeftForearm');
      const lHa = rig.boneMap.get('LeftHand');
      const lForeIdx = idxMap.get('LeftForearm') ?? -1;
      if (lEl && lHa && lForeIdx >= 0) {
        const elW = lEl.getWorldPosition(new THREE.Vector3());
        const haW = lHa.getWorldPosition(new THREE.Vector3());
        const fDir = haW.clone().sub(elW);
        const fLen = fDir.length() || 1;
        fDir.divideScalar(fLen);
        let rSum = 0;
        let rCnt = 0;
        const vt = new THREE.Vector3();
        for (let i = 0; i < pos.count; i++) {
          let fw = 0;
          for (let k = 0; k < 4; k++) {
            if (Math.round(si.getComponent(i, k)) === lForeIdx) fw += sw.getComponent(i, k);
          }
          if (fw < 0.7) continue;
          vt.fromBufferAttribute(pos, i).applyMatrix4(bm.matrixWorld).sub(elW);
          const proj = vt.dot(fDir);
          if (proj < fLen * 0.25 || proj > fLen * 0.85) continue;
          vt.addScaledVector(fDir, -proj);
          rSum += vt.length();
          rCnt++;
        }
        if (rCnt >= 8) {
          forearmPad = Math.max(0.028, Math.min(0.062, (rSum / rCnt) * 0.85));
        }
      }

      const vW = new THREE.Vector3();
      const vB = new THREE.Vector3();
      for (const bd of bandDefs) {
        const bone = rig.boneMap.get(bd.boneName);
        if (!bone || bd.idx < 0) continue;
        const invBone = bone.matrixWorld.clone().invert();
        const pts: THREE.Vector3[] = [];

        for (let i = 0; i < pos.count; i++) {
          let wH = 0, wS = 0, wC = 0;
          for (let k = 0; k < 4; k++) {
            const bi = Math.round(si.getComponent(i, k));
            const w = sw.getComponent(i, k);
            if (bi === hipsIdx) wH += w;
            else if (bi === spineIdx) wS += w;
            else if (bi === chestIdx) wC += w;
          }
          const tw = wH + wS + wC;
          if (tw < 0.75) continue;
          const ownW = bd.boneName === 'Hips' ? wH : bd.boneName === 'Spine' ? wS : wC;
          if (ownW < 0.22) continue;

          vW.fromBufferAttribute(pos, i).applyMatrix4(bm.matrixWorld);
          vB.copy(vW).applyMatrix4(invBone);
          pts.push(vB.clone());
        }

        if (pts.length < 16) continue;
        let minY = Infinity;
        let maxY = -Infinity;
        for (const p of pts) {
          if (p.y < minY) minY = p.y;
          if (p.y > maxY) maxY = p.y;
        }
        // Keep the solid torso core (trim top neck transition on Chest only)
        if (bd.boneName === 'Chest') maxY = Math.min(maxY, maxY - 0.04);
        const spanY = maxY - minY;
        if (spanY < 0.04) continue;

        const sliceCount = 6;
        const step = spanY / sliceCount;
        const slices: TorsoSlice[] = [];
        for (let s = 0; s < sliceCount; s++) {
          const lo = minY + s * step;
          const hi = lo + step;
          let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, cnt = 0;
          for (const p of pts) {
            if (p.y < lo || p.y > hi) continue;
            if (p.x < minX) minX = p.x;
            if (p.x > maxX) maxX = p.x;
            if (p.z < minZ) minZ = p.z;
            if (p.z > maxZ) maxZ = p.z;
            cnt++;
          }
          if (cnt < 6) continue;
          const rx = Math.max(0.08, (maxX - minX) * 0.5);
          const rz = Math.max(0.06, (maxZ - minZ) * 0.5);
          slices.push({
            yLo: lo,
            yHi: hi,
            yMid: (lo + hi) * 0.5,
            cx: (minX + maxX) * 0.5,
            cz: (minZ + maxZ) * 0.5,
            rx,
            rz,
          });
        }
        if (slices.length > 0) {
          bands.push({ boneName: bd.boneName, slices, minY, maxY });
        }
      }
    }
  }

  // Fallback analytical bands if no organic body mesh is present
  if (bands.length === 0) {
    const hipsBone = rig.boneMap.get('Hips');
    if (hipsBone) {
      bands.push({
        boneName: 'Hips',
        minY: -0.10,
        maxY: 0.56,
        slices: [
          { yLo: -0.10, yHi: 0.14, yMid: 0.02, cx: 0, cz: 0, rx: fallbackRx, rz: fallbackRz },
          { yLo: 0.14, yHi: 0.34, yMid: 0.24, cx: 0, cz: 0, rx: fallbackRx * 0.88, rz: fallbackRz * 0.9 },
          { yLo: 0.34, yHi: 0.56, yMid: 0.45, cx: 0, cz: 0, rx: fallbackRx * 1.04, rz: fallbackRz * 1.04 },
        ],
      });
    }
  }

  const lHandBone = rig.boneMap.get('LeftHand');
  const rHandBone = rig.boneMap.get('RightHand');
  const lHandData = leftHandMesh && lHandBone
    ? extractExtremeHandPoints(leftHandMesh, lHandBone)
    : { pts: [new THREE.Vector3(0, -0.09, 0)], maxLen: 0.15 };
  const rHandData = rightHandMesh && rHandBone
    ? extractExtremeHandPoints(rightHandMesh, rHandBone)
    : { pts: [new THREE.Vector3(0, -0.09, 0)], maxLen: 0.15 };

  // Measure real Head & Neck collision ellipsoids from rest-pose meshes (tracks live Head/Neck bones)
  let headEllipsoid: LocalEllipsoid | null = null;
  let neckEllipsoid: LocalEllipsoid | null = null;
  const headBone = rig.boneMap.get('Head');
  if (headBone) {
    const invHead = headBone.matrixWorld.clone().invert();
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
    let count = 0;
    const tmp = new THREE.Vector3();
    objectRoot.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || !/Head|Cranium|Hair|Face|Jaw|Ear/i.test(m.name)) return;
      const pos = m.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
      if (!pos) return;
      const step = Math.max(1, Math.floor(pos.count / 250));
      for (let i = 0; i < pos.count; i += step) {
        tmp.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld).applyMatrix4(invHead);
        if (tmp.x < minX) minX = tmp.x; if (tmp.x > maxX) maxX = tmp.x;
        if (tmp.y < minY) minY = tmp.y; if (tmp.y > maxY) maxY = tmp.y;
        if (tmp.z < minZ) minZ = tmp.z; if (tmp.z > maxZ) maxZ = tmp.z;
        count++;
      }
    });
    if (count > 8 && maxX > minX && maxY > minY) {
      headEllipsoid = {
        boneName: 'Head',
        cx: (minX + maxX) * 0.5,
        cy: (minY + maxY) * 0.5,
        cz: (minZ + maxZ) * 0.5,
        rx: Math.max(0.12, (maxX - minX) * 0.5),
        ry: Math.max(0.14, (maxY - minY) * 0.5),
        rz: Math.max(0.12, (maxZ - minZ) * 0.5),
      };
    }
  }
  const neckBone = rig.boneMap.get('Neck');
  if (neckBone && headBone) {
    const neckR = headEllipsoid ? Math.max(0.065, headEllipsoid.rx * 0.38) : 0.08;
    const hLen = Math.max(0.08, neckBone.getWorldPosition(new THREE.Vector3()).distanceTo(headBone.getWorldPosition(new THREE.Vector3())));
    neckEllipsoid = {
      boneName: 'Neck',
      cx: 0,
      cy: hLen * 0.5,
      cz: 0,
      rx: neckR,
      ry: hLen * 0.72,
      rz: neckR,
    };
  }

  // Restore saved live pose
  for (const [bn, q] of savedQuats) {
    const b = rig.boneMap.get(bn);
    if (b) b.quaternion.copy(q);
  }
  for (const [bn, p] of savedPos) {
    const b = rig.boneMap.get(bn);
    if (b) b.position.copy(p);
  }
  objectRoot.updateMatrixWorld(true);

  const profile: TorsoCollisionProfile = {
    bands,
    forearmPad,
    handPad: 0.022,
    headEllipsoid,
    neckEllipsoid,
    handSamplePoints: {
      leftArm: lHandData.pts,
      rightArm: rHandData.pts,
    },
    handLength: Math.max(lHandData.maxLen, rHandData.maxLen),
    fallbackRx,
    fallbackRz,
  };
  _profileCache.set(objectRoot, profile);
  return profile;
}

function sampleBandSlice(band: TorsoBand, y: number): { cx: number; cz: number; rx: number; rz: number } | null {
  const { slices } = band;
  if (slices.length === 0) return null;
  if (y < band.minY - 0.015 || y > band.maxY + 0.015) return null;
  if (slices.length === 1 || y <= slices[0].yMid) {
    return slices[0];
  }
  const last = slices[slices.length - 1];
  if (y >= last.yMid) return last;
  for (let i = 0; i < slices.length - 1; i++) {
    const a = slices[i];
    const b = slices[i + 1];
    if (y >= a.yMid && y <= b.yMid) {
      const t = (y - a.yMid) / Math.max(EPS, b.yMid - a.yMid);
      return {
        cx: a.cx + (b.cx - a.cx) * t,
        cz: a.cz + (b.cz - a.cz) * t,
        rx: a.rx + (b.rx - a.rx) * t,
        rz: a.rz + (b.rz - a.rz) * t,
      };
    }
  }
  return last;
}

/**
 * Evaluates a world-space point against all live torso bands (Hips, Spine, Chest).
 * Returns the tightest normalized elliptical ratio (< 1.0 = inside torso + pad)
 * and the exact shortest outward push vector in world space.
 */
function evaluatePointAgainstTorso(
  worldPt: THREE.Vector3,
  rig: InspectedRig,
  profile: TorsoCollisionProfile,
  pad: number,
  sideHint: -1 | 1,
  outPushWorld: THREE.Vector3,
): number {
  let minRatio = Infinity;
  outPushWorld.set(0, 0, 0);

  for (const band of profile.bands) {
    const bone = rig.boneMap.get(band.boneName);
    if (!bone) continue;
    _invBandMat.copy(bone.matrixWorld).invert();
    _bandLocal.copy(worldPt).applyMatrix4(_invBandMat);
    const slice = sampleBandSlice(band, _bandLocal.y);
    if (!slice) continue;

    const rx = slice.rx + pad;
    const rz = slice.rz + pad;
    const dx = _bandLocal.x - slice.cx;
    const dz = _bandLocal.z - slice.cz;
    const ratio = Math.hypot(dx / rx, dz / rz);

    if (ratio < minRatio) {
      minRatio = ratio;
      if (ratio < 1.015) {
        if (ratio < 0.04) {
          // Very near spine axis: push gracefully outward along arm's side + current Z sign
          const zSign = Math.abs(dz) > 0.005 ? Math.sign(dz) : 1;
          _bandPush.set(sideHint * rx * 0.72, 0, zSign * rz * 0.72);
        } else {
          const targetRatio = 1.015;
          const scale = targetRatio / ratio - 1;
          _bandPush.set(dx * scale, 0, dz * scale);
        }
        _bandNormalMat.setFromMatrix4(bone.matrixWorld);
        outPushWorld.copy(_bandPush).applyMatrix3(_bandNormalMat);
      } else {
        outPushWorld.set(0, 0, 0);
      }
    }
  }

  // Also check proportion-aware Head and Neck ellipsoids in their live bone frames
  for (const ellip of [profile.headEllipsoid, profile.neckEllipsoid]) {
    if (!ellip) continue;
    const bone = rig.boneMap.get(ellip.boneName);
    if (!bone) continue;
    _invBandMat.copy(bone.matrixWorld).invert();
    _bandLocal.copy(worldPt).applyMatrix4(_invBandMat);
    const rx = ellip.rx + pad;
    const ry = ellip.ry + pad;
    const rz = ellip.rz + pad;
    const dx = _bandLocal.x - ellip.cx;
    const dy = _bandLocal.y - ellip.cy;
    const dz = _bandLocal.z - ellip.cz;
    const ratio = Math.hypot(dx / rx, dy / ry, dz / rz);

    if (ratio < minRatio) {
      minRatio = ratio;
      if (ratio < 1.02) {
        if (ratio < 0.04) {
          _bandPush.set(sideHint * rx, 0, rz * 0.45);
        } else {
          // Push smoothly outward sideways & forward (away from ear/head center)
          const targetRatio = 1.02;
          const scale = targetRatio / ratio - 1;
          _bandPush.set(dx * scale, Math.max(0, dy * scale * 0.3), dz * scale);
        }
        _bandNormalMat.setFromMatrix4(bone.matrixWorld);
        outPushWorld.copy(_bandPush).applyMatrix3(_bandNormalMat);
      } else {
        outPushWorld.set(0, 0, 0);
      }
    }
  }

  return minRatio;
}

/**
 * Evaluates forearm centerline + real hand extreme vertices for one arm in live world space.
 */
function findDeepestArmPenetration(
  rig: InspectedRig,
  profile: TorsoCollisionProfile,
  chainId: 'leftArm' | 'rightArm',
  sideHint: -1 | 1,
): {
  worstRatio: number;
  worstPoint: THREE.Vector3;
  worstPush: THREE.Vector3;
  handMinRatio: number;
  handWorstPoint: THREE.Vector3;
  forearmMinRatio: number;
  forearmWorstPoint: THREE.Vector3;
  elbowRatio: number;
} {
  const def = HUMANOID_IK_CHAINS[chainId];
  const lowerBone = rig.boneMap.get(def.lowerBone)!;
  const endBone = rig.boneMap.get(def.endBone)!;

  lowerBone.getWorldPosition(_elbowWorld);
  endBone.getWorldPosition(_wristWorld);

  let worstRatio = Infinity;
  const worstPoint = new THREE.Vector3();
  const worstPush = new THREE.Vector3();

  let handMinRatio = Infinity;
  const handWorstPoint = new THREE.Vector3();
  let forearmMinRatio = Infinity;
  const forearmWorstPoint = new THREE.Vector3();

  // Check elbow + forearm centerline (9 samples from elbow to wrist)
  let elbowRatio = Infinity;
  for (let i = 0; i <= 8; i++) {
    const t = i / 8;
    _sampleWorld.lerpVectors(_elbowWorld, _wristWorld, t);
    const r = evaluatePointAgainstTorso(_sampleWorld, rig, profile, profile.forearmPad, sideHint, _worldPush);
    if (i === 0) elbowRatio = r;
    if (r < forearmMinRatio) {
      forearmMinRatio = r;
      forearmWorstPoint.copy(_sampleWorld);
    }
    if (r < worstRatio) {
      worstRatio = r;
      worstPoint.copy(_sampleWorld);
      worstPush.copy(_worldPush);
    }
  }

  // Check real hand boundary points transformed by live Hand bone world matrix
  _handMat.copy(endBone.matrixWorld);
  const handPts = profile.handSamplePoints[chainId];
  for (let i = 0; i < handPts.length; i++) {
    _sampleWorld.copy(handPts[i]).applyMatrix4(_handMat);
    const r = evaluatePointAgainstTorso(_sampleWorld, rig, profile, profile.handPad, sideHint, _worldPush);
    if (r < handMinRatio) {
      handMinRatio = r;
      handWorstPoint.copy(_sampleWorld);
    }
    if (r < worstRatio) {
      worstRatio = r;
      worstPoint.copy(_sampleWorld);
      worstPush.copy(_worldPush);
    }
  }

  return {
    worstRatio,
    worstPoint,
    worstPush,
    handMinRatio,
    handWorstPoint,
    forearmMinRatio,
    forearmWorstPoint,
    elbowRatio,
  };
}

/**
 * Collision-aware post-pose constraint for BOTH left and right arms.
 * Only activates when a forearm or hand vertex actually penetrates the torso (< 1.0);
 * completely preserves already-clear poses, elbow bend, wrist rotations, and finger gestures.
 */
export function enforceArmTorsoClearance(
  objectRoot: THREE.Object3D,
  rig: InspectedRig,
  maxIterations = 8,
): boolean {
  if (rig.info.kind === 'gltf_skeleton') return false;
  objectRoot.updateMatrixWorld(true);
  const profile = getTorsoCollisionProfile(objectRoot, rig);
  let adjusted = false;

  for (const chainId of ['leftArm', 'rightArm'] as const) {
    const def = HUMANOID_IK_CHAINS[chainId];
    const upperBone = rig.boneMap.get(def.upperBone);
    const lowerBone = rig.boneMap.get(def.lowerBone);
    const endBone = rig.boneMap.get(def.endBone);
    if (!upperBone || !lowerBone || !endBone) continue;

    for (let iter = 0; iter < maxIterations; iter++) {
      const hit = findDeepestArmPenetration(rig, profile, chainId, def.side);
      if (hit.worstRatio >= 1.0 || hit.worstPush.lengthSq() < 1e-8) break;

      upperBone.getWorldPosition(_shoulderWorld);
      _dirFrom.subVectors(hit.worstPoint, _shoulderWorld);
      _dirTo.copy(hit.worstPoint).addScaledVector(hit.worstPush, 1.08).sub(_shoulderWorld);
      if (_dirFrom.lengthSq() < 1e-6 || _dirTo.lengthSq() < 1e-6) break;
      _dirFrom.normalize();
      _dirTo.normalize();

      // Rotate upperBone minimally around shoulder so elbow, wrist, and fingers remain naturally articulated
      _corrQuat.setFromUnitVectors(_dirFrom, _dirTo);
      const upperWorldQ = upperBone.getWorldQuaternion(new THREE.Quaternion());
      const newUpperWorldQ = _corrQuat.clone().multiply(upperWorldQ);
      if (upperBone.parent) {
        const parentWorldQ = upperBone.parent.getWorldQuaternion(new THREE.Quaternion());
        upperBone.quaternion.copy(parentWorldQ.invert().multiply(newUpperWorldQ));
      } else {
        upperBone.quaternion.copy(newUpperWorldQ);
      }
      // Keep clean XYZ euler representation synced with BoneTransformData serialization
      _corrEuler.setFromQuaternion(upperBone.quaternion, 'XYZ');
      upperBone.rotation.copy(_corrEuler);
      upperBone.updateMatrixWorld(true);
      adjusted = true;
    }
  }

  return adjusted;
}

/**
 * Diagnostics identifying exact hand, forearm, and elbow clearance relative to the live torso mesh,
 * along with world bone transforms and which system produced the final pose.
 */
export function diagnoseArmTorsoClearance(
  objectRoot: THREE.Object3D,
  rig: InspectedRig,
  poseSource = 'unknown',
): ArmClearanceReport[] {
  objectRoot.updateMatrixWorld(true);
  const profile = getTorsoCollisionProfile(objectRoot, rig);
  const reports: ArmClearanceReport[] = [];
  const toVec3 = (v: THREE.Vector3): Vec3 => ({
    x: roundNum(v.x, 4),
    y: roundNum(v.y, 4),
    z: roundNum(v.z, 4),
  });
  const worldRotDeg = (b: THREE.Bone): Vec3 => {
    const q = b.getWorldQuaternion(new THREE.Quaternion());
    const e = new THREE.Euler().setFromQuaternion(q, 'XYZ');
    return {
      x: roundNum(e.x * RAD_TO_DEG, 2),
      y: roundNum(e.y * RAD_TO_DEG, 2),
      z: roundNum(e.z * RAD_TO_DEG, 2),
    };
  };

  for (const chainId of ['leftArm', 'rightArm'] as const) {
    const def = HUMANOID_IK_CHAINS[chainId];
    const upperBone = rig.boneMap.get(def.upperBone);
    const lowerBone = rig.boneMap.get(def.lowerBone);
    const endBone = rig.boneMap.get(def.endBone);
    if (!upperBone || !lowerBone || !endBone) continue;

    const hit = findDeepestArmPenetration(rig, profile, chainId, def.side);
    const uPos = upperBone.getWorldPosition(new THREE.Vector3());
    const ePos = lowerBone.getWorldPosition(new THREE.Vector3());
    const hPos = endBone.getWorldPosition(new THREE.Vector3());

    reports.push({
      chainId,
      poseSource,
      handMinRatio: roundNum(hit.handMinRatio, 3),
      handPenetrating: hit.handMinRatio < 1.0,
      handWorldPos: toVec3(hPos),
      handWorstPoint: toVec3(hit.handWorstPoint),
      forearmMinRatio: roundNum(hit.forearmMinRatio, 3),
      forearmPenetrating: hit.forearmMinRatio < 1.0,
      forearmWorstPoint: toVec3(hit.forearmWorstPoint),
      elbowRatio: roundNum(hit.elbowRatio, 3),
      elbowWorldPos: toVec3(ePos),
      upperArmWorldPos: toVec3(uPos),
      upperArmWorldRotDeg: worldRotDeg(upperBone),
      forearmWorldRotDeg: worldRotDeg(lowerBone),
      handWorldRotDeg: worldRotDeg(endBone),
    });
  }

  return reports;
}

/**
 * Applies analytical 2-bone IK directly onto the humanoid rig's live THREE.Bones.
 * Returns the resulting local bone rotations (degrees) for upper & lower joints
 * so the caller can bake the pose into project state / keyframes.
 */
export function solveChainOnRig(
  objectRoot: THREE.Object3D,
  rig: InspectedRig,
  chainId: IKChainId,
  ikData: IKTargetData,
  applyTorsoClearance = true,
): Record<string, BoneTransformData> | null {
  const def = HUMANOID_IK_CHAINS[chainId];
  if (!def) return null;

  const upperBone = rig.boneMap.get(def.upperBone);
  const lowerBone = rig.boneMap.get(def.lowerBone);
  const endBone = rig.boneMap.get(def.endBone);
  if (!upperBone || !lowerBone || !endBone) return null;

  const upperRest = rig.restPoseMap.get(def.upperBone);
  const lowerRest = rig.restPoseMap.get(def.lowerBone);
  if (!upperRest || !lowerRest) return null;

  const isArm = chainId === 'leftArm' || chainId === 'rightArm';
  const torsoProfile = isArm && applyTorsoClearance ? getTorsoCollisionProfile(objectRoot, rig) : null;

  // Reset chain to rest pose temporarily so bone axes align predictably before solving
  upperBone.quaternion.copy(upperRest.quaternion);
  lowerBone.quaternion.copy(lowerRest.quaternion);
  objectRoot.updateMatrixWorld(true);

  _invRootMat.copy(objectRoot.matrixWorld).invert();
  objectRoot.getWorldQuaternion(_rootWorldQuat);

  upperBone.getWorldPosition(_rootPos).applyMatrix4(_invRootMat);
  lowerBone.getWorldPosition(_midRestPos).applyMatrix4(_invRootMat);
  endBone.getWorldPosition(_endRestPos).applyMatrix4(_invRootMat);

  _restUpperDirLocal.subVectors(_midRestPos, _rootPos);
  const lenUpper = _restUpperDirLocal.length();
  _restLowerDirLocal.subVectors(_endRestPos, _midRestPos);
  const lenLower = _restLowerDirLocal.length();
  if (lenUpper < EPS || lenLower < EPS) return null;

  _restUpperDirLocal.normalize();
  _restLowerDirLocal.normalize();

  // Capture rest orientations in root-local space
  upperBone.getWorldQuaternion(_upperRestRootQuat).premultiply(_rootWorldQuat.clone().invert());
  lowerBone.getWorldQuaternion(_lowerRestRootQuat).premultiply(_rootWorldQuat.clone().invert());

  _targetLocal.set(ikData.target.x, ikData.target.y, ikData.target.z);
  const pole = ikData.poleOffset ?? def.defaultPole;
  _poleLocal.set(pole.x, pole.y, pole.z);

  const pushLocalOutOfTorso = (ptLocal: THREE.Vector3, pad: number): boolean => {
    if (!torsoProfile) return false;
    const worldPt = ptLocal.clone().applyMatrix4(objectRoot.matrixWorld);
    const ratio = evaluatePointAgainstTorso(worldPt, rig, torsoProfile, pad, def.side, _worldPush);
    if (ratio >= 1.0 || _worldPush.lengthSq() < 1e-8) return false;
    worldPt.add(_worldPush);
    ptLocal.copy(worldPt).applyMatrix4(_invRootMat);
    return true;
  };

  // Iteratively push IK target (wrist) and elbow/forearm outside the real 3-zone torso profile
  const wristPad = torsoProfile ? Math.max(0.048, torsoProfile.forearmPad + 0.018) : 0.05;
  const elbowPad = torsoProfile ? Math.max(0.052, torsoProfile.forearmPad + 0.022) : 0.055;

  if (isArm) {
    pushLocalOutOfTorso(_targetLocal, wristPad);
  }

  let solved = computeTwoBonePositions(
    { x: _rootPos.x, y: _rootPos.y, z: _rootPos.z },
    { x: _targetLocal.x, y: _targetLocal.y, z: _targetLocal.z },
    { x: _poleLocal.x, y: _poleLocal.y, z: _poleLocal.z },
    lenUpper,
    lenLower,
  );

  if (isArm && torsoProfile) {
    const tmpMid = new THREE.Vector3();
    const tmpEnd = new THREE.Vector3();
    const tmpSample = new THREE.Vector3();
    for (let iter = 0; iter < 5; iter++) {
      let modified = false;
      tmpMid.set(solved.midPosition.x, solved.midPosition.y, solved.midPosition.z);
      tmpEnd.set(solved.endPosition.x, solved.endPosition.y, solved.endPosition.z);

      // Push elbow outward via pole nudge if it clips into the torso
      if (pushLocalOutOfTorso(tmpMid, elbowPad)) {
        _poleLocal.set(
          tmpMid.x + def.side * 0.24,
          tmpMid.y - 0.06,
          tmpMid.z - 0.14,
        );
        modified = true;
      }

      // Check forearm centerline against real torso surface (catches cross-chest & behind-back chords)
      let worstRatio = Infinity;
      const worstPushLocal = new THREE.Vector3();
      const invRotMat = new THREE.Matrix3().setFromMatrix4(_invRootMat);
      for (let s = 1; s <= 7; s++) {
        tmpSample.lerpVectors(tmpMid, tmpEnd, s / 8);
        const wPt = tmpSample.clone().applyMatrix4(objectRoot.matrixWorld);
        const r = evaluatePointAgainstTorso(wPt, rig, torsoProfile, torsoProfile.forearmPad + 0.01, def.side, _worldPush);
        if (r < worstRatio) {
          worstRatio = r;
          worstPushLocal.copy(_worldPush).applyMatrix3(invRotMat);
        }
      }
      if (worstRatio < 1.0 && worstPushLocal.lengthSq() > 1e-8) {
        _targetLocal.addScaledVector(worstPushLocal, 1.06);
        _poleLocal.addScaledVector(worstPushLocal, 0.85);
        modified = true;
      }

      if (!modified) break;
      solved = computeTwoBonePositions(
        { x: _rootPos.x, y: _rootPos.y, z: _rootPos.z },
        { x: _targetLocal.x, y: _targetLocal.y, z: _targetLocal.z },
        { x: _poleLocal.x, y: _poleLocal.y, z: _poleLocal.z },
        lenUpper,
        lenLower,
      );
    }
  }

  // Desired root-local directions for upper and lower bones
  _upperDir
    .set(
      solved.midPosition.x - _rootPos.x,
      solved.midPosition.y - _rootPos.y,
      solved.midPosition.z - _rootPos.z,
    )
    .normalize();

  _lowerDir
    .set(
      solved.endPosition.x - solved.midPosition.x,
      solved.endPosition.y - solved.midPosition.y,
      solved.endPosition.z - solved.midPosition.z,
    )
    .normalize();

  // Compute an orthonormal bend-plane basis on the upper bone so:
  //  - Local -Y points straight along _upperDir (toward elbow/knee)
  //  - Local +Z points forward relative to the hinge plane (for arms: away from elbow tip; for legs: toward knee tip)
  //  - Local +X is the exact hinge axis (eliminates wild ±95° forearm Z-twist and keeps hands natural!)
  const usePlaneAlignedBasis = isArm || chainId === 'leftLeg' || chainId === 'rightLeg';
  const parentRootQuat = new THREE.Quaternion();
  if (upperBone.parent) {
    upperBone.parent.getWorldQuaternion(parentRootQuat);
    parentRootQuat.premultiply(_rootWorldQuat.clone().invert());
  }

  if (usePlaneAlignedBasis) {
    // Derive the hinge plane directly from the solved bend (_lowerDir perpendicular to _upperDir)
    // so the forearm/shin never flips 180° when the pole vector crosses the upper-bone plane (e.g. behindBack).
    // For arms: local +Z points along +lowerPerp so rotateX(-flex) maps (0,-1,0) -> (0, -cos, +sin) = _lowerDir.
    // For legs: local +Z points along -lowerPerp so rotateX(+flex) maps (0,-1,0) -> (0, -cos, -sin) = _lowerDir.
    const zAxis = new THREE.Vector3().copy(_lowerDir).addScaledVector(_upperDir, -_lowerDir.dot(_upperDir));
    if (zAxis.lengthSq() >= 1e-8) {
      if (!isArm) zAxis.negate();
    } else {
      // Limb is nearly straight: fall back to pole direction (elbow tip = -Z for arms, knee tip = +Z for legs)
      const poleRel = _toPole.copy(_poleLocal).sub(_rootPos);
      zAxis.copy(poleRel).addScaledVector(_upperDir, -poleRel.dot(_upperDir));
      if (zAxis.lengthSq() < EPS) {
        zAxis.set(0, 0, isArm ? -1 : 1);
        zAxis.addScaledVector(_upperDir, -zAxis.dot(_upperDir));
      }
      if (isArm) zAxis.negate();
    }
    zAxis.normalize();

    const yAxis = _toTarget.copy(_upperDir).negate(); // local +Y points back toward shoulder/hip
    const xAxis = _bendAxis.crossVectors(yAxis, zAxis).normalize();
    zAxis.crossVectors(xAxis, yAxis).normalize();

    const basisMat = new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis);
    _targetUpperRootQuat.setFromRotationMatrix(basisMat);
    _upperLocalQuat.copy(parentRootQuat).invert().multiply(_targetUpperRootQuat);

    // Pure hinge flexion angle in [0, π] around local X axis
    const cosFlex = Math.max(-1, Math.min(1, _upperDir.dot(_lowerDir)));
    const flex = Math.acos(cosFlex);
    if (isArm) {
      // Elbows hinge forward (-X), safely clamped to [-2.45, 0.05] rad with zero hyper-twist!
      const clampedFlex = Math.max(-2.45, Math.min(0.05, -flex));
      _lowerLocalQuat.setFromAxisAngle(new THREE.Vector3(1, 0, 0), clampedFlex);
    } else {
      // Knees hinge backward (+X), safely clamped to [-0.08, 2.4] rad with zero hyper-twist!
      const clampedFlex = Math.max(-0.08, Math.min(2.4, flex));
      _lowerLocalQuat.setFromAxisAngle(new THREE.Vector3(1, 0, 0), clampedFlex);
    }
  } else {
    _deltaQuat.setFromUnitVectors(_restUpperDirLocal, _upperDir);
    _targetUpperRootQuat.multiplyQuaternions(_deltaQuat, _upperRestRootQuat);
    _upperLocalQuat.copy(parentRootQuat).invert().multiply(_targetUpperRootQuat);
  }

  upperBone.quaternion.copy(_upperLocalQuat);
  upperBone.updateMatrixWorld(true);

  if (!usePlaneAlignedBasis) {
    lowerBone.getWorldPosition(_midRestPos).applyMatrix4(_invRootMat);
    endBone.getWorldPosition(_endRestPos).applyMatrix4(_invRootMat);
    const currentLowerDir = _endRestPos.sub(_midRestPos).normalize();
    const currentLowerRootQuat = lowerBone
      .getWorldQuaternion(new THREE.Quaternion())
      .premultiply(_rootWorldQuat.clone().invert());
    _deltaQuat.setFromUnitVectors(currentLowerDir, _lowerDir);
    _targetLowerRootQuat.multiplyQuaternions(_deltaQuat, currentLowerRootQuat);
    upperBone.getWorldQuaternion(_parentWorldQuat);
    _parentWorldQuat.premultiply(_rootWorldQuat.clone().invert());
    _lowerLocalQuat.copy(_parentWorldQuat).invert().multiply(_targetLowerRootQuat);
    _tempEuler.setFromQuaternion(_lowerLocalQuat, 'XYZ');
    _tempEuler.x = Math.max(-2.45, Math.min(0.15, _tempEuler.x));
    _lowerLocalQuat.setFromEuler(_tempEuler);
  }

  lowerBone.quaternion.copy(_lowerLocalQuat);
  lowerBone.updateMatrixWorld(true);

  // Final pass guaranteeing both hand mesh extremes and forearm segment clear the live torso
  // (skipped when caller runs the unified characterPhysics solver immediately after IK)
  if (isArm && applyTorsoClearance) {
    enforceArmTorsoClearance(objectRoot, rig);
  }

  // Export clean degree poses for baking into keyframes or resting pose state
  const uEuler = new THREE.Euler().setFromQuaternion(upperBone.quaternion, 'XYZ');
  const lEuler = new THREE.Euler().setFromQuaternion(lowerBone.quaternion, 'XYZ');

  return {
    [def.upperBone]: {
      rotation: {
        x: roundNum(uEuler.x * RAD_TO_DEG, 2),
        y: roundNum(uEuler.y * RAD_TO_DEG, 2),
        z: roundNum(uEuler.z * RAD_TO_DEG, 2),
      },
    },
    [def.lowerBone]: {
      rotation: {
        x: roundNum(lEuler.x * RAD_TO_DEG, 2),
        y: roundNum(lEuler.y * RAD_TO_DEG, 2),
        z: roundNum(lEuler.z * RAD_TO_DEG, 2),
      },
    },
  };
}

/**
 * Computes the current end-effector position of an IK chain in character-root local space.
 * Handy when enabling IK for the first time so the character doesn't jump.
 */
export function getChainEndLocalPosition(
  objectRoot: THREE.Object3D,
  rig: InspectedRig,
  chainId: IKChainId,
): Vec3 | null {
  const def = HUMANOID_IK_CHAINS[chainId];
  const endBone = rig.boneMap.get(def?.endBone);
  if (!endBone) return null;

  objectRoot.updateMatrixWorld(true);
  _invRootMat.copy(objectRoot.matrixWorld).invert();
  endBone.getWorldPosition(_endRestPos).applyMatrix4(_invRootMat);
  return {
    x: roundNum(_endRestPos.x, 3),
    y: roundNum(_endRestPos.y, 3),
    z: roundNum(_endRestPos.z, 3),
  };
}
