import * as THREE from 'three';
import {
  AnimationClipAsset,
  AnimationClipInstance,
  AnimationClipKeyframe,
  AnimationTrack,
  BoneTransformData,
  FacePoseData,
  InterpolationMode,
  Keyframe,
  TransformData,
  Vec3,
  cloneBoneTransform,
  cloneTransform,
  createId,
  roundNum,
} from '../types/studio';
import { interpolateBoneTransforms } from './animationEngine';
import { blendFacePoses, cloneFacePose } from './facialRig';

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

// Scratch quaternions / eulers for zero-GC blending
const _eA = new THREE.Euler(0, 0, 0, 'XYZ');
const _eB = new THREE.Euler(0, 0, 0, 'XYZ');
const _eOut = new THREE.Euler(0, 0, 0, 'XYZ');
const _qA = new THREE.Quaternion();
const _qB = new THREE.Quaternion();
const _qOut = new THREE.Quaternion();

export interface EvaluatedClipPose {
  bonePoses: Record<string, BoneTransformData>;
  rootOffsetPos: Vec3;
  rootOffsetRot: Vec3;
  facePose: FacePoseData | null;
}

function easeSmooth(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

function lerpVec3(a: Vec3, b: Vec3, alpha: number): Vec3 {
  return {
    x: roundNum(a.x + (b.x - a.x) * alpha, 4),
    y: roundNum(a.y + (b.y - a.y) * alpha, 4),
    z: roundNum(a.z + (b.z - a.z) * alpha, 4),
  };
}

function slerpEulerDeg(a: Vec3, b: Vec3, alpha: number): Vec3 {
  _eA.set(a.x * DEG_TO_RAD, a.y * DEG_TO_RAD, a.z * DEG_TO_RAD, 'XYZ');
  _eB.set(b.x * DEG_TO_RAD, b.y * DEG_TO_RAD, b.z * DEG_TO_RAD, 'XYZ');
  _qA.setFromEuler(_eA);
  _qB.setFromEuler(_eB);
  _qOut.slerpQuaternions(_qA, _qB, Math.max(0, Math.min(1, alpha)));
  _eOut.setFromQuaternion(_qOut, 'XYZ');
  return {
    x: roundNum(_eOut.x * RAD_TO_DEG, 3),
    y: roundNum(_eOut.y * RAD_TO_DEG, 3),
    z: roundNum(_eOut.z * RAD_TO_DEG, 3),
  };
}

function easeByMode(t: number, mode: InterpolationMode): number {
  const c = Math.max(0, Math.min(1, t));
  if (mode === 'step') return c < 1 ? 0 : 1;
  if (mode === 'smooth') return easeSmooth(c);
  return c;
}

/**
 * Evaluates a single AnimationClipAsset at a local frame (0 .. durationFrames).
 * Bones, root offsets, and facial poses are interpolated independently across keyframes
 * containing them, avoiding sudden snaps when keyframes are sparse.
 */
export function evaluateClipAtLocalFrame(
  clip: AnimationClipAsset,
  rawLocalFrame: number,
  loop = clip.loop,
): EvaluatedClipPose {
  const duration = Math.max(1, clip.durationFrames);
  const localFrame = loop
    ? ((rawLocalFrame % duration) + duration) % duration
    : Math.max(0, Math.min(duration, rawLocalFrame));

  const sorted = [...clip.keyframes].sort((a, b) => a.frame - b.frame);
  const boneNames = new Set<string>();
  let hasRootPos = false;
  let hasRootRot = false;
  let hasFace = false;

  for (const kf of sorted) {
    if (kf.bonePoses) {
      for (const name of Object.keys(kf.bonePoses)) boneNames.add(name);
    }
    if (kf.rootOffset?.position) hasRootPos = true;
    if (kf.rootOffset?.rotation) hasRootRot = true;
    if (kf.facePose) hasFace = true;
  }

  const bonePoses: Record<string, BoneTransformData> = {};
  for (const boneName of boneNames) {
    let prev = -1;
    let next = -1;
    let first = -1;
    let last = -1;
    for (let i = 0; i < sorted.length; i++) {
      if (!sorted[i].bonePoses || !(boneName in sorted[i].bonePoses!)) continue;
      if (first === -1) first = i;
      last = i;
      if (sorted[i].frame <= localFrame) prev = i;
      if (sorted[i].frame >= localFrame && next === -1) next = i;
    }
    if (first === -1) continue;
    if (prev === -1) {
      bonePoses[boneName] = cloneBoneTransform(sorted[first].bonePoses![boneName]);
    } else if (next === -1) {
      bonePoses[boneName] = cloneBoneTransform(sorted[last].bonePoses![boneName]);
    } else if (prev === next) {
      bonePoses[boneName] = cloneBoneTransform(sorted[prev].bonePoses![boneName]);
    } else {
      const k0 = sorted[prev];
      const k1 = sorted[next];
      const span = Math.max(1e-5, k1.frame - k0.frame);
      const t = (localFrame - k0.frame) / span;
      bonePoses[boneName] = interpolateBoneTransforms(
        k0.bonePoses![boneName],
        k1.bonePoses![boneName],
        t,
        k0.interpolation,
      );
    }
  }

  const evalOffset = (getter: (k: AnimationClipKeyframe) => Vec3 | undefined, isRot: boolean): Vec3 => {
    let prev = -1;
    let next = -1;
    let first = -1;
    let last = -1;
    for (let i = 0; i < sorted.length; i++) {
      if (!getter(sorted[i])) continue;
      if (first === -1) first = i;
      last = i;
      if (sorted[i].frame <= localFrame) prev = i;
      if (sorted[i].frame >= localFrame && next === -1) next = i;
    }
    if (first === -1) return { x: 0, y: 0, z: 0 };
    if (prev === -1) return { ...getter(sorted[first])! };
    if (next === -1) return { ...getter(sorted[last])! };
    if (prev === next) return { ...getter(sorted[prev])! };
    const k0 = sorted[prev];
    const k1 = sorted[next];
    const span = Math.max(1e-5, k1.frame - k0.frame);
    const alpha = easeByMode((localFrame - k0.frame) / span, k0.interpolation);
    return isRot
      ? slerpEulerDeg(getter(k0)!, getter(k1)!, alpha)
      : lerpVec3(getter(k0)!, getter(k1)!, alpha);
  };

  const rootOffsetPos = hasRootPos
    ? evalOffset((k) => k.rootOffset?.position, false)
    : { x: 0, y: 0, z: 0 };
  const rootOffsetRot = hasRootRot
    ? evalOffset((k) => k.rootOffset?.rotation, true)
    : { x: 0, y: 0, z: 0 };

  let facePose: FacePoseData | null = null;
  if (hasFace) {
    let prev = -1;
    let next = -1;
    let first = -1;
    let last = -1;
    for (let i = 0; i < sorted.length; i++) {
      if (!sorted[i].facePose) continue;
      if (first === -1) first = i;
      last = i;
      if (sorted[i].frame <= localFrame) prev = i;
      if (sorted[i].frame >= localFrame && next === -1) next = i;
    }
    if (first !== -1) {
      if (prev === -1) facePose = cloneFacePose(sorted[first].facePose!);
      else if (next === -1) facePose = cloneFacePose(sorted[last].facePose!);
      else if (prev === next) facePose = cloneFacePose(sorted[prev].facePose!);
      else {
        const k0 = sorted[prev];
        const k1 = sorted[next];
        const span = Math.max(1e-5, k1.frame - k0.frame);
        const alpha = easeByMode((localFrame - k0.frame) / span, k0.interpolation);
        facePose = blendFacePoses(k0.facePose!, k1.facePose!, alpha);
      }
    }
  }

  return { bonePoses, rootOffsetPos, rootOffsetRot, facePose };
}

/**
 * Computes the smooth fade weight (0..1) of a clip instance at a given timeline frame.
 */
export function computeLayerWeightAtFrame(
  layer: AnimationClipInstance,
  frame: number,
): number {
  if (layer.muted || layer.weight <= 0) return 0;
  const start = layer.startFrame;
  const end = layer.startFrame + Math.max(1, layer.durationFrames);
  if (frame < start || frame > end) return 0;

  let env = 1;
  if (layer.blendInFrames > 0 && frame < start + layer.blendInFrames) {
    env = Math.min(env, easeSmooth((frame - start) / layer.blendInFrames));
  }
  if (layer.blendOutFrames > 0 && frame > end - layer.blendOutFrames) {
    env = Math.min(env, easeSmooth((end - frame) / layer.blendOutFrames));
  }
  return Math.max(0, Math.min(1, env * layer.weight));
}

/**
 * Blends two evaluated poses with shortest-path quaternion slerp for smooth A↔B transitions.
 */
export function blendTwoEvaluatedPoses(
  a: EvaluatedClipPose,
  b: EvaluatedClipPose,
  alpha: number,
): EvaluatedClipPose {
  const t = Math.max(0, Math.min(1, alpha));
  const boneNames = new Set([...Object.keys(a.bonePoses), ...Object.keys(b.bonePoses)]);
  const bonePoses: Record<string, BoneTransformData> = {};

  for (const boneName of boneNames) {
    const pA = a.bonePoses[boneName];
    const pB = b.bonePoses[boneName];
    if (pA && pB) {
      bonePoses[boneName] = interpolateBoneTransforms(pA, pB, t, 'linear');
    } else if (pA) {
      bonePoses[boneName] = pA;
    } else if (pB) {
      bonePoses[boneName] = pB;
    }
  }

  const rootOffsetPos = lerpVec3(a.rootOffsetPos, b.rootOffsetPos, t);
  const rootOffsetRot = slerpEulerDeg(a.rootOffsetRot, b.rootOffsetRot, t);

  let facePose: FacePoseData | null = null;
  if (a.facePose && b.facePose) {
    facePose = blendFacePoses(a.facePose, b.facePose, t);
  } else if (a.facePose) {
    facePose = cloneFacePose(a.facePose);
  } else if (b.facePose) {
    facePose = cloneFacePose(b.facePose);
  }

  return { bonePoses, rootOffsetPos, rootOffsetRot, facePose };
}

/**
 * Evaluates a list of clip layers at a given timeline frame, smoothly crossfading
 * overlapping layers using normalized weights and shortest-path quaternion blending.
 * Returns null if no active unmuted layer covers `frame`.
 */
export function evaluateClipLayersAtFrame(
  layers: AnimationClipInstance[] | undefined,
  clips: AnimationClipAsset[],
  frame: number,
): EvaluatedClipPose | null {
  if (!layers || layers.length === 0) return null;

  const active: Array<{ pose: EvaluatedClipPose; weight: number }> = [];
  for (const layer of layers) {
    const w = computeLayerWeightAtFrame(layer, frame);
    if (w <= 1e-4) continue;
    const clip = clips.find((c) => c.id === layer.clipId);
    if (!clip) continue;
    const speed = Number.isFinite(layer.speed) ? Math.max(0.1, layer.speed) : 1;
    const localFrame = (frame - layer.startFrame) * speed;
    const pose = evaluateClipAtLocalFrame(clip, localFrame, layer.loop);
    active.push({ pose, weight: w });
  }

  if (active.length === 0) return null;
  if (active.length === 1) return active[0].pose;

  // Iterative weighted slerp blending so overlapping transitions never jump
  let accumPose = active[0].pose;
  let accumWeight = active[0].weight;

  for (let i = 1; i < active.length; i++) {
    const next = active[i];
    const total = accumWeight + next.weight;
    if (total <= 1e-5) continue;
    const blendAlpha = next.weight / total;
    accumPose = blendTwoEvaluatedPoses(accumPose, next.pose, blendAlpha);
    accumWeight = total;
  }

  return accumPose;
}

/**
 * Evaluates a live A <-> B preview blend between two clips at a normalized progress [0..1].
 */
export function evaluateBlendPreview(
  clipA: AnimationClipAsset,
  clipB: AnimationClipAsset,
  normalizedProgress: number,
  blendWeight: number,
): EvaluatedClipPose {
  const p = Math.max(0, Math.min(1, normalizedProgress));
  const poseA = evaluateClipAtLocalFrame(clipA, p * clipA.durationFrames, true);
  const poseB = evaluateClipAtLocalFrame(clipB, p * clipB.durationFrames, true);
  return blendTwoEvaluatedPoses(poseA, poseB, blendWeight);
}

/**
 * Bakes blended clip layers into editable standard timeline keyframes over [startFrame..endFrame].
 */
export function bakeLayersToKeyframes(
  layers: AnimationClipInstance[],
  clips: AnimationClipAsset[],
  baseTransform: TransformData,
  startFrame: number,
  endFrame: number,
  stepFrames = 4,
): Keyframe[] {
  const step = Math.max(1, Math.round(stepFrames));
  const s = Math.max(0, Math.round(startFrame));
  const e = Math.max(s, Math.round(endFrame));
  const out: Keyframe[] = [];

  for (let f = s; f <= e; f += step) {
    const evaluated = evaluateClipLayersAtFrame(layers, clips, f);
    if (!evaluated) continue;
    const nextTransform = cloneTransform(baseTransform);
    nextTransform.position.x = roundNum(nextTransform.position.x + evaluated.rootOffsetPos.x, 3);
    nextTransform.position.y = roundNum(nextTransform.position.y + evaluated.rootOffsetPos.y, 3);
    nextTransform.position.z = roundNum(nextTransform.position.z + evaluated.rootOffsetPos.z, 3);
    nextTransform.rotation.x = roundNum(nextTransform.rotation.x + evaluated.rootOffsetRot.x, 2);
    nextTransform.rotation.y = roundNum(nextTransform.rotation.y + evaluated.rootOffsetRot.y, 2);
    nextTransform.rotation.z = roundNum(nextTransform.rotation.z + evaluated.rootOffsetRot.z, 2);

    out.push({
      frame: f,
      interpolation: 'smooth',
      transform: nextTransform,
      ...(Object.keys(evaluated.bonePoses).length > 0 ? { bonePoses: evaluated.bonePoses } : {}),
      ...(evaluated.facePose ? { facePose: evaluated.facePose } : {}),
    });
  }

  // Always include exact end frame if not aligned to step
  if (out.length === 0 || out[out.length - 1].frame !== e) {
    const evaluated = evaluateClipLayersAtFrame(layers, clips, e);
    if (evaluated) {
      const nextTransform = cloneTransform(baseTransform);
      nextTransform.position.x = roundNum(nextTransform.position.x + evaluated.rootOffsetPos.x, 3);
      nextTransform.position.y = roundNum(nextTransform.position.y + evaluated.rootOffsetPos.y, 3);
      nextTransform.position.z = roundNum(nextTransform.position.z + evaluated.rootOffsetPos.z, 3);
      nextTransform.rotation.x = roundNum(nextTransform.rotation.x + evaluated.rootOffsetRot.x, 2);
      nextTransform.rotation.y = roundNum(nextTransform.rotation.y + evaluated.rootOffsetRot.y, 2);
      nextTransform.rotation.z = roundNum(nextTransform.rotation.z + evaluated.rootOffsetRot.z, 2);
      out.push({
        frame: e,
        interpolation: 'smooth',
        transform: nextTransform,
        ...(Object.keys(evaluated.bonePoses).length > 0 ? { bonePoses: evaluated.bonePoses } : {}),
        ...(evaluated.facePose ? { facePose: evaluated.facePose } : {}),
      });
    }
  }

  return out;
}

/**
 * Extracts a reusable custom AnimationClipAsset from an object's current timeline track.
 */
export function createCustomClipFromTrack(
  name: string,
  track: AnimationTrack,
  fps: number,
  baseTransform: TransformData,
  loop = true,
): AnimationClipAsset | null {
  if (!track || track.keyframes.length === 0) return null;
  const sorted = [...track.keyframes].sort((a, b) => a.frame - b.frame);
  const firstFrame = sorted[0].frame;
  const lastFrame = sorted[sorted.length - 1].frame;
  const durationFrames = Math.max(12, lastFrame - firstFrame);

  const keyframes: AnimationClipKeyframe[] = sorted.map((kf) => {
    const dx = roundNum(kf.transform.position.x - baseTransform.position.x, 3);
    const dy = roundNum(kf.transform.position.y - baseTransform.position.y, 3);
    const dz = roundNum(kf.transform.position.z - baseTransform.position.z, 3);
    const rx = roundNum(kf.transform.rotation.x - baseTransform.rotation.x, 2);
    const ry = roundNum(kf.transform.rotation.y - baseTransform.rotation.y, 2);
    const rz = roundNum(kf.transform.rotation.z - baseTransform.rotation.z, 2);
    const hasOffset =
      Math.abs(dx) > 1e-4 ||
      Math.abs(dy) > 1e-4 ||
      Math.abs(dz) > 1e-4 ||
      Math.abs(rx) > 1e-3 ||
      Math.abs(ry) > 1e-3 ||
      Math.abs(rz) > 1e-3;

    return {
      frame: kf.frame - firstFrame,
      interpolation: kf.interpolation,
      ...(kf.bonePoses ? { bonePoses: kf.bonePoses } : {}),
      ...(kf.facePose ? { facePose: cloneFacePose(kf.facePose) } : {}),
      ...(hasOffset
        ? {
            rootOffset: {
              position: { x: dx, y: dy, z: dz },
              rotation: { x: rx, y: ry, z: rz },
            },
          }
        : {}),
    };
  });

  return {
    id: createId('clip'),
    name: name.trim() || 'Custom Clip',
    category: 'custom',
    durationFrames,
    fps,
    loop,
    isBuiltIn: false,
    keyframes,
  };
}
