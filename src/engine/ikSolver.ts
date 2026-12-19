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

  const solved = computeTwoBonePositions(
    { x: _rootPos.x, y: _rootPos.y, z: _rootPos.z },
    { x: _targetLocal.x, y: _targetLocal.y, z: _targetLocal.z },
    { x: _poleLocal.x, y: _poleLocal.y, z: _poleLocal.z },
    lenUpper,
    lenLower,
  );

  // Desired world-root-local directions for upper and lower bones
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

  // Avoid collinear degenerate flips
  _toTarget.copy(_upperDir);
  _toPole.copy(_lowerDir);
  _bendAxis.crossVectors(_toTarget, _toPole);

  // Rotate upper bone from rest direction to solved upper direction
  _deltaQuat.setFromUnitVectors(_restUpperDirLocal, _upperDir);
  _targetUpperRootQuat.multiplyQuaternions(_deltaQuat, _upperRestRootQuat);

  if (upperBone.parent) {
    upperBone.parent.getWorldQuaternion(_parentWorldQuat);
    _parentWorldQuat.premultiply(_rootWorldQuat.clone().invert());
    _upperLocalQuat.copy(_parentWorldQuat).invert().multiply(_targetUpperRootQuat);
  } else {
    _upperLocalQuat.copy(_targetUpperRootQuat);
  }

  upperBone.quaternion.copy(_upperLocalQuat);
  upperBone.updateMatrixWorld(true);

  // Re-evaluate lower bone's rest direction now that upper bone has rotated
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

  // Soft natural hinge clamp for lower limbs so elbows/knees avoid extreme backward snaps
  _tempEuler.setFromQuaternion(_lowerLocalQuat, 'XYZ');
  if (chainId === 'leftLeg' || chainId === 'rightLeg') {
    // Knees bend backward (+X in our humanoid leg frame)
    _tempEuler.x = Math.max(-0.08, Math.min(2.4, _tempEuler.x));
    _tempEuler.y *= 0.25;
    _tempEuler.z *= 0.25;
    _lowerLocalQuat.setFromEuler(_tempEuler);
  } else {
    // Elbows primarily hinge forward (-X) with moderate twist
    _tempEuler.x = Math.max(-2.45, Math.min(0.15, _tempEuler.x));
  }

  lowerBone.quaternion.copy(_lowerLocalQuat);
  lowerBone.updateMatrixWorld(true);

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
