import * as THREE from 'three';
import {
  AnimationTrack,
  BoneTransformData,
  FacePoseData,
  InterpolationMode,
  Keyframe,
  TransformData,
  Vec3,
  cloneBonePoses,
  cloneBoneTransform,
  cloneTransform,
  roundNum,
} from '../types/studio';
import {
  EYE_KEYS,
  MOUTH_KEYS,
  blendFacePoses,
  cloneFacePose,
  upgradeFacePose,
} from './facialRig';

// Reusable scratch math objects so timeline evaluation produces zero GC pressure per frame.
const _eulerA = new THREE.Euler(0, 0, 0, 'XYZ');
const _eulerB = new THREE.Euler(0, 0, 0, 'XYZ');
const _eulerOut = new THREE.Euler(0, 0, 0, 'XYZ');
const _quatA = new THREE.Quaternion();
const _quatB = new THREE.Quaternion();
const _quatOut = new THREE.Quaternion();

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

interface CachedTrackData {
  sourceKeyframesRef: Keyframe[];
  sourceLength: number;
  sourceFrames: number[];
  sourceInterps: InterpolationMode[];
  sourceTransformRefs: TransformData[];
  sourceBoneRefs: Array<Record<string, BoneTransformData> | undefined>;
  sourceRigRefs: Array<Record<string, Vec3> | undefined>;
  sourceFaceRefs: Array<FacePoseData | undefined>;
  sourceEyeRefs: Array<Partial<FacePoseData> | undefined>;
  sourceMouthRefs: Array<Partial<FacePoseData> | undefined>;
  sourceMorphRefs: Array<Record<string, number> | undefined>;
  sourceDigests: number[];
  sorted: Keyframe[];
  kfBones: Array<Record<string, BoneTransformData> | undefined>;
  boneNames: string[];
  boneKeyIndices: number[][];
  faceIndices: number[];
  eyeIndices: number[];
  mouthIndices: number[];
  morphNames: string[];
  morphKeyIndices: number[][];
}

function hashNum(h: number, n: number): number {
  const q = Number.isFinite(n) ? Math.round(n * 10000) | 0 : 0x7f7f7f7f;
  return Math.imul(h ^ q, 0x01000193) | 0;
}

function hashStr(h: number, s: string): number {
  let out = h;
  for (let i = 0; i < s.length; i++) {
    out = Math.imul(out ^ s.charCodeAt(i), 0x01000193) | 0;
  }
  return out;
}

function hashNumberMap(h: number, obj: Record<string, unknown> | undefined): number {
  if (!obj) return h;
  let out = h;
  let count = 0;
  for (const k in obj) {
    if (!Object.prototype.hasOwnProperty.call(obj, k)) continue;
    const v = obj[k];
    if (typeof v === 'number') {
      count++;
      out = hashStr(out, k);
      out = hashNum(out, v);
    }
  }
  return hashNum(out, count);
}

function computeTrackKeyframeDigest(kf: Keyframe): number {
  let h = 0x811c9dc5 | 0;
  h = hashNum(h, kf.frame);
  h = hashStr(h, kf.interpolation);
  const t = kf.transform;
  h = hashNum(h, t.position.x);
  h = hashNum(h, t.position.y);
  h = hashNum(h, t.position.z);
  h = hashNum(h, t.rotation.x);
  h = hashNum(h, t.rotation.y);
  h = hashNum(h, t.rotation.z);
  h = hashNum(h, t.scale.x);
  h = hashNum(h, t.scale.y);
  h = hashNum(h, t.scale.z);
  const bp = kf.bonePoses;
  if (bp) {
    let count = 0;
    for (const name in bp) {
      if (!Object.prototype.hasOwnProperty.call(bp, name)) continue;
      count++;
      h = hashStr(h, name);
      const b = bp[name];
      h = hashNum(h, b.rotation.x);
      h = hashNum(h, b.rotation.y);
      h = hashNum(h, b.rotation.z);
      if (b.position) {
        h = hashNum(h, b.position.x);
        h = hashNum(h, b.position.y);
        h = hashNum(h, b.position.z);
      }
    }
    h = hashNum(h, count);
  }
  const rp = kf.rigPose;
  if (rp) {
    let count = 0;
    for (const name in rp) {
      if (!Object.prototype.hasOwnProperty.call(rp, name)) continue;
      count++;
      h = hashStr(h, name);
      const r = rp[name];
      h = hashNum(h, r.x);
      h = hashNum(h, r.y);
      h = hashNum(h, r.z);
    }
    h = hashNum(h, count);
  }
  h = hashNumberMap(h, kf.facePose as unknown as Record<string, unknown> | undefined);
  h = hashNumberMap(h, kf.eyePose as unknown as Record<string, unknown> | undefined);
  h = hashNumberMap(h, kf.mouthPose as unknown as Record<string, unknown> | undefined);
  h = hashNumberMap(h, kf.morphWeights);
  return h;
}

const trackEvalCache = new WeakMap<AnimationTrack, CachedTrackData>();
const _trackBracket: [number, number] = [-1, -1];
let trackCacheHits = 0;
let trackCacheMisses = 0;

/**
 * Explicitly invalidates cached sorted keyframes and channel indices for a track.
 * Top-level keyframe array/field/reference edits are also detected automatically.
 */
export function invalidateTrackCache(track?: AnimationTrack): void {
  if (track) {
    trackEvalCache.delete(track);
  }
}

export function getTrackCacheStats(): { hits: number; misses: number } {
  return { hits: trackCacheHits, misses: trackCacheMisses };
}

export function resetTrackCacheStats(): void {
  trackCacheHits = 0;
  trackCacheMisses = 0;
}

export function sortKeyframes(keyframes: Keyframe[]): Keyframe[] {
  return [...keyframes].sort((a, b) => a.frame - b.frame);
}

/**
 * Normalizes a keyframe's bone pose map, transparently supporting legacy V1 `rigPose`.
 */
function readKeyframeBonePoses(kf: Keyframe): Record<string, BoneTransformData> | undefined {
  if (kf.bonePoses) {
    for (const _ in kf.bonePoses) {
      if (Object.prototype.hasOwnProperty.call(kf.bonePoses, _)) {
        return kf.bonePoses;
      }
    }
  }
  if (kf.rigPose) {
    let hasAny = false;
    for (const _ in kf.rigPose) {
      if (Object.prototype.hasOwnProperty.call(kf.rigPose, _)) {
        hasAny = true;
        break;
      }
    }
    if (hasAny) {
      const out: Record<string, BoneTransformData> = {};
      for (const boneName in kf.rigPose) {
        if (Object.prototype.hasOwnProperty.call(kf.rigPose, boneName)) {
          out[boneName] = { rotation: { ...kf.rigPose[boneName] } };
        }
      }
      return out;
    }
  }
  return undefined;
}

function isTrackCacheValid(cached: CachedTrackData, track: AnimationTrack): boolean {
  const kfs = track.keyframes;
  if (cached.sourceKeyframesRef !== kfs) return false;
  const len = kfs.length;
  if (cached.sourceLength !== len) return false;
  for (let i = 0; i < len; i++) {
    const k = kfs[i];
    if (
      cached.sourceFrames[i] !== k.frame ||
      cached.sourceInterps[i] !== k.interpolation ||
      cached.sourceTransformRefs[i] !== k.transform ||
      cached.sourceBoneRefs[i] !== k.bonePoses ||
      cached.sourceRigRefs[i] !== k.rigPose ||
      cached.sourceFaceRefs[i] !== k.facePose ||
      cached.sourceEyeRefs[i] !== k.eyePose ||
      cached.sourceMouthRefs[i] !== k.mouthPose ||
      cached.sourceMorphRefs[i] !== k.morphWeights ||
      cached.sourceDigests[i] !== computeTrackKeyframeDigest(k)
    ) {
      return false;
    }
  }
  return true;
}

function getOrBuildTrackCache(track: AnimationTrack): CachedTrackData {
  const existing = trackEvalCache.get(track);
  if (existing && isTrackCacheValid(existing, track)) {
    trackCacheHits++;
    return existing;
  }
  trackCacheMisses++;

  const kfs = track.keyframes;
  const len = kfs.length;
  const sourceFrames = new Array<number>(len);
  const sourceInterps = new Array<InterpolationMode>(len);
  const sourceTransformRefs = new Array<TransformData>(len);
  const sourceBoneRefs = new Array<Record<string, BoneTransformData> | undefined>(len);
  const sourceRigRefs = new Array<Record<string, Vec3> | undefined>(len);
  const sourceFaceRefs = new Array<FacePoseData | undefined>(len);
  const sourceEyeRefs = new Array<Partial<FacePoseData> | undefined>(len);
  const sourceMouthRefs = new Array<Partial<FacePoseData> | undefined>(len);
  const sourceMorphRefs = new Array<Record<string, number> | undefined>(len);
  const sourceDigests = new Array<number>(len);

  let isAlreadySorted = true;
  for (let i = 0; i < len; i++) {
    const k = kfs[i];
    sourceFrames[i] = k.frame;
    sourceInterps[i] = k.interpolation;
    sourceTransformRefs[i] = k.transform;
    sourceBoneRefs[i] = k.bonePoses;
    sourceRigRefs[i] = k.rigPose;
    sourceFaceRefs[i] = k.facePose;
    sourceEyeRefs[i] = k.eyePose;
    sourceMouthRefs[i] = k.mouthPose;
    sourceMorphRefs[i] = k.morphWeights;
    sourceDigests[i] = computeTrackKeyframeDigest(k);
    if (i > 0 && k.frame < kfs[i - 1].frame) {
      isAlreadySorted = false;
    }
  }

  const sorted = isAlreadySorted ? kfs.slice() : kfs.slice().sort((a, b) => a.frame - b.frame);
  const kfBones = new Array<Record<string, BoneTransformData> | undefined>(sorted.length);
  const boneSlotMap = new Map<string, number>();
  const boneNames: string[] = [];
  const boneKeyIndices: number[][] = [];
  const faceIndices: number[] = [];
  const eyeIndices: number[] = [];
  const mouthIndices: number[] = [];
  const morphSlotMap = new Map<string, number>();
  const morphNames: string[] = [];
  const morphKeyIndices: number[][] = [];

  for (let i = 0; i < sorted.length; i++) {
    const kf = sorted[i];
    const poses = readKeyframeBonePoses(kf);
    kfBones[i] = poses;
    if (poses) {
      for (const name in poses) {
        if (!Object.prototype.hasOwnProperty.call(poses, name)) continue;
        let slot = boneSlotMap.get(name);
        if (slot === undefined) {
          slot = boneNames.length;
          boneSlotMap.set(name, slot);
          boneNames.push(name);
          boneKeyIndices.push([]);
        }
        boneKeyIndices[slot].push(i);
      }
    }
    if (kf.facePose) faceIndices.push(i);
    if (kf.eyePose) eyeIndices.push(i);
    if (kf.mouthPose) mouthIndices.push(i);
    if (kf.morphWeights) {
      const mw = kf.morphWeights;
      for (const name in mw) {
        if (!Object.prototype.hasOwnProperty.call(mw, name)) continue;
        let slot = morphSlotMap.get(name);
        if (slot === undefined) {
          slot = morphNames.length;
          morphSlotMap.set(name, slot);
          morphNames.push(name);
          morphKeyIndices.push([]);
        }
        morphKeyIndices[slot].push(i);
      }
    }
  }

  const entry: CachedTrackData = {
    sourceKeyframesRef: kfs,
    sourceLength: len,
    sourceFrames,
    sourceInterps,
    sourceTransformRefs,
    sourceBoneRefs,
    sourceRigRefs,
    sourceFaceRefs,
    sourceEyeRefs,
    sourceMouthRefs,
    sourceMorphRefs,
    sourceDigests,
    sorted,
    kfBones,
    boneNames,
    boneKeyIndices,
    faceIndices,
    eyeIndices,
    mouthIndices,
    morphNames,
    morphKeyIndices,
  };
  trackEvalCache.set(track, entry);
  return entry;
}

function findTrackBracketInIndices(
  sorted: Keyframe[],
  indices: number[],
  frame: number,
  out: [number, number],
): void {
  const count = indices.length;
  if (count === 0) {
    out[0] = -1;
    out[1] = -1;
    return;
  }
  const first = indices[0];
  if (count === 1 || frame <= sorted[first].frame) {
    out[0] = first;
    out[1] = first;
    return;
  }
  const last = indices[count - 1];
  if (frame >= sorted[last].frame) {
    out[0] = last;
    out[1] = last;
    return;
  }
  let lo = 0;
  let hi = count - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[indices[mid]].frame <= frame) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  const prevIdx = indices[lo];
  const nextIdx = indices[hi];
  if (sorted[prevIdx].frame === frame) {
    out[0] = prevIdx;
    out[1] = prevIdx;
  } else if (sorted[nextIdx].frame === frame) {
    out[0] = nextIdx;
    out[1] = nextIdx;
  } else {
    out[0] = prevIdx;
    out[1] = nextIdx;
  }
}

function findTrackBracketAll(sorted: Keyframe[], frame: number, out: [number, number]): void {
  const count = sorted.length;
  if (count === 0) {
    out[0] = -1;
    out[1] = -1;
    return;
  }
  if (count === 1 || frame <= sorted[0].frame) {
    out[0] = 0;
    out[1] = 0;
    return;
  }
  const last = count - 1;
  if (frame >= sorted[last].frame) {
    out[0] = last;
    out[1] = last;
    return;
  }
  let lo = 0;
  let hi = last;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid].frame <= frame) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  if (sorted[lo].frame === frame) {
    out[0] = lo;
    out[1] = lo;
  } else if (sorted[hi].frame === frame) {
    out[0] = hi;
    out[1] = hi;
  } else {
    out[0] = lo;
    out[1] = hi;
  }
}

/**
 * Applies easing factor for interpolation mode.
 * Returns normalized progress t in [0, 1].
 */
function easeAlpha(t: number, mode: InterpolationMode): number {
  const clamped = Math.max(0, Math.min(1, t));
  switch (mode) {
    case 'step':
      return clamped < 1 ? 0 : 1;
    case 'smooth':
      // Cubic smoothstep (zero slope at endpoints for clean cartoon ease-in / ease-out)
      return clamped * clamped * (3 - 2 * clamped);
    case 'linear':
    default:
      return clamped;
  }
}

function lerpVec3(a: Vec3, b: Vec3, alpha: number): Vec3 {
  return {
    x: roundNum(a.x + (b.x - a.x) * alpha, 4),
    y: roundNum(a.y + (b.y - a.y) * alpha, 4),
    z: roundNum(a.z + (b.z - a.z) * alpha, 4),
  };
}

function slerpEulerDegrees(a: Vec3, b: Vec3, alpha: number): Vec3 {
  _eulerA.set(a.x * DEG_TO_RAD, a.y * DEG_TO_RAD, a.z * DEG_TO_RAD, 'XYZ');
  _eulerB.set(b.x * DEG_TO_RAD, b.y * DEG_TO_RAD, b.z * DEG_TO_RAD, 'XYZ');
  _quatA.setFromEuler(_eulerA);
  _quatB.setFromEuler(_eulerB);
  _quatOut.slerpQuaternions(_quatA, _quatB, alpha);
  _eulerOut.setFromQuaternion(_quatOut, 'XYZ');
  return {
    x: roundNum(_eulerOut.x * RAD_TO_DEG, 3),
    y: roundNum(_eulerOut.y * RAD_TO_DEG, 3),
    z: roundNum(_eulerOut.z * RAD_TO_DEG, 3),
  };
}

export function interpolateTransforms(
  a: TransformData,
  b: TransformData,
  rawT: number,
  mode: InterpolationMode,
): TransformData {
  if (mode === 'step') {
    return rawT >= 1 ? cloneTransform(b) : cloneTransform(a);
  }
  const alpha = easeAlpha(rawT, mode);
  return {
    position: lerpVec3(a.position, b.position, alpha),
    rotation: slerpEulerDegrees(a.rotation, b.rotation, alpha),
    scale: lerpVec3(a.scale, b.scale, alpha),
  };
}

export function interpolateBoneTransforms(
  a: BoneTransformData,
  b: BoneTransformData,
  rawT: number,
  mode: InterpolationMode,
): BoneTransformData {
  if (mode === 'step') {
    return rawT >= 1 ? cloneBoneTransform(b) : cloneBoneTransform(a);
  }
  const alpha = easeAlpha(rawT, mode);
  const result: BoneTransformData = {
    rotation: slerpEulerDegrees(a.rotation, b.rotation, alpha),
  };
  if (a.position && b.position) {
    result.position = lerpVec3(a.position, b.position, alpha);
  } else if (a.position) {
    result.position = { ...a.position };
  } else if (b.position) {
    result.position = { ...b.position };
  }
  return result;
}

/**
 * Evaluates a transform animation track at an exact (possibly fractional) frame.
 * Returns null if the track has no keyframes.
 */
export function evaluateTrackAtFrame(
  track: AnimationTrack | undefined,
  frame: number,
): TransformData | null {
  if (!track || track.keyframes.length === 0) {
    return null;
  }

  const cache = getOrBuildTrackCache(track);
  const keys = cache.sorted;
  findTrackBracketAll(keys, frame, _trackBracket);
  const prev = _trackBracket[0];
  const next = _trackBracket[1];
  if (prev === -1) return null;
  if (prev === next) return cloneTransform(keys[prev].transform);

  const k0 = keys[prev];
  const k1 = keys[next];
  const span = k1.frame - k0.frame;
  if (span <= 0) return cloneTransform(k1.transform);
  const t = (frame - k0.frame) / span;
  return interpolateTransforms(k0.transform, k1.transform, t, k0.interpolation);
}

/**
 * Evaluates per-bone animated poses independently across keyframes that contain each bone.
 * Bones without keyframes are omitted so the character's resting `bonePoses` remain undisturbed.
 */
export function evaluateBonePosesAtFrame(
  track: AnimationTrack | undefined,
  frame: number,
): Record<string, BoneTransformData> | null {
  if (!track || track.keyframes.length === 0) {
    return null;
  }

  const cache = getOrBuildTrackCache(track);
  const boneNames = cache.boneNames;
  if (boneNames.length === 0) {
    return null;
  }

  const sorted = cache.sorted;
  const kfBones = cache.kfBones;
  const boneKeyIndices = cache.boneKeyIndices;
  const result: Record<string, BoneTransformData> = {};

  for (let b = 0; b < boneNames.length; b++) {
    const boneName = boneNames[b];
    findTrackBracketInIndices(sorted, boneKeyIndices[b], frame, _trackBracket);
    const prevIdx = _trackBracket[0];
    const nextIdx = _trackBracket[1];
    if (prevIdx === -1) continue;
    if (prevIdx === nextIdx) {
      result[boneName] = cloneBoneTransform(kfBones[prevIdx]![boneName]);
      continue;
    }

    const k0 = sorted[prevIdx];
    const k1 = sorted[nextIdx];
    const span = k1.frame - k0.frame;
    if (span <= 0) {
      result[boneName] = cloneBoneTransform(kfBones[nextIdx]![boneName]);
      continue;
    }
    const t = (frame - k0.frame) / span;
    result[boneName] = interpolateBoneTransforms(
      kfBones[prevIdx]![boneName],
      kfBones[nextIdx]![boneName],
      t,
      k0.interpolation,
    );
  }

  return result;
}

/**
 * Inserts or updates a keyframe at the rounded integer frame for a given object track.
 * Preserves existing `bonePoses` at that frame unless explicit `bonePosesOverride` is supplied.
 */
export function upsertKeyframe(
  tracks: Record<string, AnimationTrack>,
  objectId: string,
  frame: number,
  transform: TransformData,
  interpolation: InterpolationMode,
  bonePosesOverride?: Record<string, BoneTransformData>,
): Record<string, AnimationTrack> {
  const targetFrame = Math.max(0, Math.round(frame));
  const existing = tracks[objectId] ?? {
    objectId,
    channel: 'transform' as const,
    keyframes: [],
  };

  const prevAtFrame = existing.keyframes.find((k) => k.frame === targetFrame);
  const nextBonePoses = bonePosesOverride
    ? cloneBonePoses(bonePosesOverride)
    : prevAtFrame
      ? cloneBonePoses(readKeyframeBonePoses(prevAtFrame))
      : undefined;

  const nextKey: Keyframe = {
    frame: targetFrame,
    transform: cloneTransform(transform),
    interpolation,
    ...(nextBonePoses && Object.keys(nextBonePoses).length > 0
      ? { bonePoses: nextBonePoses }
      : {}),
    ...(prevAtFrame?.facePose ? { facePose: cloneFacePose(prevAtFrame.facePose) } : {}),
    ...(prevAtFrame?.morphWeights ? { morphWeights: { ...prevAtFrame.morphWeights } } : {}),
  };

  const filtered = existing.keyframes.filter((k) => k.frame !== targetFrame);
  filtered.push(nextKey);

  return {
    ...tracks,
    [objectId]: {
      ...existing,
      channel:
        existing.channel === 'skeleton' || Boolean(nextBonePoses && Object.keys(nextBonePoses).length > 0)
          ? 'skeleton'
          : existing.channel,
      keyframes: sortKeyframes(filtered),
    },
  };
}

/**
 * Inserts or updates one or more bone poses at the given integer frame,
 * keeping existing object transform and other bones at that frame intact.
 */
export function upsertBoneKeyframe(
  tracks: Record<string, AnimationTrack>,
  objectId: string,
  frame: number,
  bonesToSet: Record<string, BoneTransformData>,
  fallbackObjectTransform: TransformData,
  interpolation: InterpolationMode,
): Record<string, AnimationTrack> {
  const targetFrame = Math.max(0, Math.round(frame));
  const existing = tracks[objectId] ?? {
    objectId,
    channel: 'skeleton' as const,
    keyframes: [],
  };

  const prevAtFrame = existing.keyframes.find((k) => k.frame === targetFrame);
  const mergedBonePoses: Record<string, BoneTransformData> = {
    ...(prevAtFrame ? cloneBonePoses(readKeyframeBonePoses(prevAtFrame)) : {}),
  };
  for (const [name, pose] of Object.entries(bonesToSet)) {
    mergedBonePoses[name] = cloneBoneTransform(pose);
  }

  const nextTransform = prevAtFrame
    ? cloneTransform(prevAtFrame.transform)
    : cloneTransform(evaluateTrackAtFrame(existing, targetFrame) ?? fallbackObjectTransform);

  const nextKey: Keyframe = {
    frame: targetFrame,
    transform: nextTransform,
    interpolation: prevAtFrame?.interpolation ?? interpolation,
    bonePoses: mergedBonePoses,
    ...(prevAtFrame?.facePose ? { facePose: cloneFacePose(prevAtFrame.facePose) } : {}),
    ...(prevAtFrame?.morphWeights ? { morphWeights: { ...prevAtFrame.morphWeights } } : {}),
  };

  const filtered = existing.keyframes.filter((k) => k.frame !== targetFrame);
  filtered.push(nextKey);

  return {
    ...tracks,
    [objectId]: {
      ...existing,
      channel: 'skeleton',
      keyframes: sortKeyframes(filtered),
    },
  };
}

export function upsertSingleBoneKeyframe(
  tracks: Record<string, AnimationTrack>,
  objectId: string,
  frame: number,
  boneName: string,
  bonePose: BoneTransformData,
  fallbackObjectTransform: TransformData,
  interpolation: InterpolationMode,
): Record<string, AnimationTrack> {
  return upsertBoneKeyframe(
    tracks,
    objectId,
    frame,
    { [boneName]: bonePose },
    fallbackObjectTransform,
    interpolation,
  );
}

/**
 * Removes a single bone's keyframe entry at a given frame without deleting the entire keyframe
 * if other bones remain at that frame.
 */
export function removeBoneKeyframe(
  tracks: Record<string, AnimationTrack>,
  objectId: string,
  frame: number,
  boneName: string,
): Record<string, AnimationTrack> {
  const existing = tracks[objectId];
  if (!existing) return tracks;

  const targetFrame = Math.round(frame);
  const nextKeys = existing.keyframes.map((k) => {
    if (k.frame !== targetFrame) return k;
    const poses = cloneBonePoses(readKeyframeBonePoses(k));
    if (!poses || !(boneName in poses)) return k;
    delete poses[boneName];
    const remainingKeys = Object.keys(poses);
    return {
      frame: k.frame,
      transform: k.transform,
      interpolation: k.interpolation,
      ...(remainingKeys.length > 0 ? { bonePoses: poses } : {}),
      ...(k.facePose ? { facePose: cloneFacePose(k.facePose) } : {}),
      ...(k.morphWeights ? { morphWeights: { ...k.morphWeights } } : {}),
    };
  });

  const stillHasBones = nextKeys.some((k) => {
    const poses = readKeyframeBonePoses(k);
    return Boolean(poses && Object.keys(poses).length > 0);
  });

  return {
    ...tracks,
    [objectId]: {
      ...existing,
      channel: stillHasBones ? 'skeleton' : 'transform',
      keyframes: nextKeys,
    },
  };
}

export function removeKeyframe(
  tracks: Record<string, AnimationTrack>,
  objectId: string,
  frame: number,
): Record<string, AnimationTrack> {
  const existing = tracks[objectId];
  if (!existing) return tracks;

  const targetFrame = Math.round(frame);
  const nextKeys = existing.keyframes.filter((k) => k.frame !== targetFrame);
  if (nextKeys.length === 0) {
    const nextTracks = { ...tracks };
    delete nextTracks[objectId];
    return nextTracks;
  }

  return {
    ...tracks,
    [objectId]: {
      ...existing,
      keyframes: nextKeys,
    },
  };
}

export function updateKeyframeInterpolation(
  tracks: Record<string, AnimationTrack>,
  objectId: string,
  frame: number,
  interpolation: InterpolationMode,
): Record<string, AnimationTrack> {
  const existing = tracks[objectId];
  if (!existing) return tracks;

  const targetFrame = Math.round(frame);
  const nextKeys = existing.keyframes.map((k) =>
    k.frame === targetFrame ? { ...k, interpolation } : k,
  );

  return {
    ...tracks,
    [objectId]: {
      ...existing,
      keyframes: nextKeys,
    },
  };
}

/**
 * Moves a keyframe from `fromFrame` to `toFrame` on an object's track.
 * Replaces any pre-existing keyframe at `toFrame`, keeps keyframes sorted, and invalidates caches.
 */
export function moveKeyframe(
  tracks: Record<string, AnimationTrack>,
  objectId: string,
  fromFrame: number,
  toFrame: number,
  maxFrame?: number,
): Record<string, AnimationTrack> {
  const existing = tracks[objectId];
  if (!existing) return tracks;

  const src = Math.round(fromFrame);
  const dstRaw = Math.round(toFrame);
  const dst =
    typeof maxFrame === 'number'
      ? Math.max(0, Math.min(Math.round(maxFrame), dstRaw))
      : Math.max(0, dstRaw);
  if (src === dst) return tracks;

  const moving = existing.keyframes.find((k) => k.frame === src);
  if (!moving) return tracks;

  const remaining = existing.keyframes.filter((k) => k.frame !== src && k.frame !== dst);
  remaining.push({ ...moving, frame: dst });
  remaining.sort((a, b) => a.frame - b.frame);

  const nextTrack: AnimationTrack = {
    ...existing,
    keyframes: remaining,
  };
  invalidateTrackCache(existing);
  invalidateTrackCache(nextTrack);
  return {
    ...tracks,
    [objectId]: nextTrack,
  };
}

export function countTotalKeyframes(tracks: Record<string, AnimationTrack>): number {
  let total = 0;
  for (const key of Object.keys(tracks)) {
    total += tracks[key].keyframes.length;
  }
  return total;
}

export function hasKeyframeAtFrame(
  tracks: Record<string, AnimationTrack>,
  objectId: string | null,
  frame: number,
): boolean {
  if (!objectId) return false;
  const track = tracks[objectId];
  if (!track) return false;
  const target = Math.round(frame);
  return track.keyframes.some((k) => k.frame === target);
}

export function hasBoneKeyframeAtFrame(
  tracks: Record<string, AnimationTrack>,
  objectId: string | null,
  boneName: string | null,
  frame: number,
): boolean {
  if (!objectId || !boneName) return false;
  const track = tracks[objectId];
  if (!track) return false;
  const target = Math.round(frame);
  const kf = track.keyframes.find((k) => k.frame === target);
  if (!kf) return false;
  const poses = readKeyframeBonePoses(kf);
  return Boolean(poses && boneName in poses);
}

export function getBoneKeyframeFrames(
  tracks: Record<string, AnimationTrack>,
  objectId: string | null,
  boneName: string | null,
): number[] {
  if (!objectId || !boneName) return [];
  const track = tracks[objectId];
  if (!track) return [];
  const frames: number[] = [];
  for (const kf of track.keyframes) {
    const poses = readKeyframeBonePoses(kf);
    if (poses && boneName in poses) {
      frames.push(kf.frame);
    }
  }
  return frames;
}

export function getAllBoneKeyframeFrames(
  tracks: Record<string, AnimationTrack>,
  objectId: string | null,
): number[] {
  if (!objectId) return [];
  const track = tracks[objectId];
  if (!track) return [];
  const frames: number[] = [];
  for (const kf of track.keyframes) {
    const poses = readKeyframeBonePoses(kf);
    if (poses && Object.keys(poses).length > 0) {
      frames.push(kf.frame);
    }
  }
  return frames;
}

/**
 * Evaluates procedural facial pose across keyframes containing `facePose`.
 */
export function evaluateFacePoseAtFrame(
  track: AnimationTrack | undefined,
  frame: number,
): FacePoseData | null {
  if (!track || track.keyframes.length === 0) return null;
  const cache = getOrBuildTrackCache(track);
  if (cache.faceIndices.length === 0) return null;

  findTrackBracketInIndices(cache.sorted, cache.faceIndices, frame, _trackBracket);
  const prevIdx = _trackBracket[0];
  const nextIdx = _trackBracket[1];
  if (prevIdx === -1) return null;
  if (prevIdx === nextIdx) return cloneFacePose(cache.sorted[prevIdx].facePose!);

  const k0 = cache.sorted[prevIdx];
  const k1 = cache.sorted[nextIdx];
  const span = k1.frame - k0.frame;
  if (span <= 0) return cloneFacePose(k1.facePose!);
  const alpha = easeAlpha((frame - k0.frame) / span, k0.interpolation);
  return blendFacePoses(k0.facePose!, k1.facePose!, alpha);
}

/**
 * Evaluates GLTF / procedural morph target weights across keyframes containing `morphWeights`.
 */
export function evaluateMorphWeightsAtFrame(
  track: AnimationTrack | undefined,
  frame: number,
): Record<string, number> | null {
  if (!track || track.keyframes.length === 0) return null;
  const cache = getOrBuildTrackCache(track);
  const morphNames = cache.morphNames;
  if (morphNames.length === 0) return null;

  const sorted = cache.sorted;
  const morphKeyIndices = cache.morphKeyIndices;
  const result: Record<string, number> = {};
  for (let m = 0; m < morphNames.length; m++) {
    const name = morphNames[m];
    findTrackBracketInIndices(sorted, morphKeyIndices[m], frame, _trackBracket);
    const prev = _trackBracket[0];
    const next = _trackBracket[1];
    if (prev === -1) continue;
    if (prev === next) {
      result[name] = sorted[prev].morphWeights![name];
    } else {
      const k0 = sorted[prev];
      const k1 = sorted[next];
      const span = Math.max(1e-5, k1.frame - k0.frame);
      const alpha = easeAlpha((frame - k0.frame) / span, k0.interpolation);
      const a = k0.morphWeights![name];
      const b = k1.morphWeights![name];
      result[name] = roundNum(a + (b - a) * alpha, 4);
    }
  }
  return result;
}

export function upsertFaceKeyframe(
  tracks: Record<string, AnimationTrack>,
  objectId: string,
  frame: number,
  facePose: FacePoseData,
  fallbackObjectTransform: TransformData,
  interpolation: InterpolationMode,
  expressionName?: string,
): Record<string, AnimationTrack> {
  const targetFrame = Math.max(0, Math.round(frame));
  const existing = tracks[objectId] ?? {
    objectId,
    channel: 'morph' as const,
    keyframes: [],
  };

  const prevAtFrame = existing.keyframes.find((k) => k.frame === targetFrame);
  const nextTransform = prevAtFrame
    ? cloneTransform(prevAtFrame.transform)
    : cloneTransform(evaluateTrackAtFrame(existing, targetFrame) ?? fallbackObjectTransform);

  const prevBones = prevAtFrame ? cloneBonePoses(readKeyframeBonePoses(prevAtFrame)) : undefined;

  const nextKey: Keyframe = {
    frame: targetFrame,
    transform: nextTransform,
    interpolation: prevAtFrame?.interpolation ?? interpolation,
    ...(prevBones && Object.keys(prevBones).length > 0 ? { bonePoses: prevBones } : {}),
    facePose: cloneFacePose(facePose),
    ...(prevAtFrame?.eyePose ? { eyePose: { ...prevAtFrame.eyePose } } : {}),
    ...(prevAtFrame?.mouthPose ? { mouthPose: { ...prevAtFrame.mouthPose } } : {}),
    ...(expressionName
      ? { expressionName }
      : prevAtFrame?.expressionName
        ? { expressionName: prevAtFrame.expressionName }
        : {}),
    ...(prevAtFrame?.morphWeights ? { morphWeights: { ...prevAtFrame.morphWeights } } : {}),
  };

  const filtered = existing.keyframes.filter((k) => k.frame !== targetFrame);
  filtered.push(nextKey);

  return {
    ...tracks,
    [objectId]: {
      ...existing,
      keyframes: sortKeyframes(filtered),
    },
  };
}

export function removeFaceKeyframe(
  tracks: Record<string, AnimationTrack>,
  objectId: string,
  frame: number,
): Record<string, AnimationTrack> {
  const existing = tracks[objectId];
  if (!existing) return tracks;

  const targetFrame = Math.round(frame);
  const nextKeys = existing.keyframes.map((k) => {
    if (k.frame !== targetFrame || !k.facePose) return k;
    const { facePose: _removed, expressionName: _expr, ...rest } = k;
    return rest;
  });

  return {
    ...tracks,
    [objectId]: {
      ...existing,
      keyframes: nextKeys,
    },
  };
}

export function hasFaceKeyframeAtFrame(
  tracks: Record<string, AnimationTrack>,
  objectId: string | null,
  frame: number,
): boolean {
  if (!objectId) return false;
  const track = tracks[objectId];
  if (!track) return false;
  const target = Math.round(frame);
  return track.keyframes.some((k) => k.frame === target && Boolean(k.facePose));
}

export function getFaceKeyframeFrames(
  tracks: Record<string, AnimationTrack>,
  objectId: string | null,
): number[] {
  if (!objectId) return [];
  const track = tracks[objectId];
  if (!track) return [];
  return track.keyframes.filter((k) => Boolean(k.facePose)).map((k) => k.frame);
}

function evaluatePartialFaceChannel(
  track: AnimationTrack | undefined,
  frame: number,
  field: 'eyePose' | 'mouthPose',
  keys: Array<keyof FacePoseData>,
): Partial<FacePoseData> | null {
  if (!track || track.keyframes.length === 0) return null;
  const cache = getOrBuildTrackCache(track);
  const indices = field === 'eyePose' ? cache.eyeIndices : cache.mouthIndices;
  if (indices.length === 0) return null;

  findTrackBracketInIndices(cache.sorted, indices, frame, _trackBracket);
  const prevIdx = _trackBracket[0];
  const nextIdx = _trackBracket[1];
  if (prevIdx === -1) return null;
  if (prevIdx === nextIdx) return { ...cache.sorted[prevIdx][field]! };

  const k0 = cache.sorted[prevIdx];
  const k1 = cache.sorted[nextIdx];
  const span = k1.frame - k0.frame;
  if (span <= 0) return { ...k1[field]! };
  const alpha = easeAlpha((frame - k0.frame) / span, k0.interpolation);
  const p0 = k0[field]!;
  const p1 = k1[field]!;
  const out: Partial<FacePoseData> = {};
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const v0 = p0[k];
    const v1 = p1[k];
    if (v0 !== undefined && v1 !== undefined) {
      out[k] = roundNum(v0 + (v1 - v0) * alpha, 4);
    } else if (v0 !== undefined) {
      out[k] = v0;
    } else if (v1 !== undefined) {
      out[k] = v1;
    }
  }
  return out;
}

export function evaluateEyePoseAtFrame(
  track: AnimationTrack | undefined,
  frame: number,
): Partial<FacePoseData> | null {
  return evaluatePartialFaceChannel(track, frame, 'eyePose', EYE_KEYS);
}

export function evaluateMouthPoseAtFrame(
  track: AnimationTrack | undefined,
  frame: number,
): Partial<FacePoseData> | null {
  return evaluatePartialFaceChannel(track, frame, 'mouthPose', MOUTH_KEYS);
}

/**
 * Evaluates full facial pose by layering `facePose` (expressions), then independent
 * `eyePose` keyframes, then independent `mouthPose` keyframes cleanly.
 */
export function evaluateCombinedFaceAtFrame(
  track: AnimationTrack | undefined,
  frame: number,
  fallbackFace: FacePoseData | null | undefined,
): FacePoseData | null {
  const baseFace = evaluateFacePoseAtFrame(track, frame) ?? fallbackFace ?? null;
  const eyeSub = evaluateEyePoseAtFrame(track, frame);
  const mouthSub = evaluateMouthPoseAtFrame(track, frame);
  if (!baseFace && !eyeSub && !mouthSub) return null;
  const merged = upgradeFacePose(baseFace ?? undefined);
  if (eyeSub) Object.assign(merged, eyeSub);
  if (mouthSub) Object.assign(merged, mouthSub);
  return merged;
}

function upsertPartialFaceKeyframe(
  tracks: Record<string, AnimationTrack>,
  objectId: string,
  frame: number,
  field: 'eyePose' | 'mouthPose',
  keys: Array<keyof FacePoseData>,
  sourceFace: FacePoseData,
  fallbackObjectTransform: TransformData,
  interpolation: InterpolationMode,
): Record<string, AnimationTrack> {
  const targetFrame = Math.max(0, Math.round(frame));
  const existing = tracks[objectId] ?? {
    objectId,
    channel: 'morph' as const,
    keyframes: [],
  };
  const prevAtFrame = existing.keyframes.find((k) => k.frame === targetFrame);
  const nextTransform = prevAtFrame
    ? cloneTransform(prevAtFrame.transform)
    : cloneTransform(evaluateTrackAtFrame(existing, targetFrame) ?? fallbackObjectTransform);
  const prevBones = prevAtFrame ? cloneBonePoses(readKeyframeBonePoses(prevAtFrame)) : undefined;
  const upgraded = upgradeFacePose(sourceFace);
  const partial: Partial<FacePoseData> = {};
  for (const k of keys) {
    partial[k] = upgraded[k];
  }

  const nextKey: Keyframe = {
    frame: targetFrame,
    transform: nextTransform,
    interpolation: prevAtFrame?.interpolation ?? interpolation,
    ...(prevBones && Object.keys(prevBones).length > 0 ? { bonePoses: prevBones } : {}),
    ...(prevAtFrame?.facePose ? { facePose: cloneFacePose(prevAtFrame.facePose) } : {}),
    ...(prevAtFrame?.eyePose ? { eyePose: { ...prevAtFrame.eyePose } } : {}),
    ...(prevAtFrame?.mouthPose ? { mouthPose: { ...prevAtFrame.mouthPose } } : {}),
    ...(prevAtFrame?.expressionName ? { expressionName: prevAtFrame.expressionName } : {}),
    ...(prevAtFrame?.morphWeights ? { morphWeights: { ...prevAtFrame.morphWeights } } : {}),
    [field]: partial,
  };

  const filtered = existing.keyframes.filter((k) => k.frame !== targetFrame);
  filtered.push(nextKey);
  return {
    ...tracks,
    [objectId]: {
      ...existing,
      keyframes: sortKeyframes(filtered),
    },
  };
}

export function upsertEyeKeyframe(
  tracks: Record<string, AnimationTrack>,
  objectId: string,
  frame: number,
  facePose: FacePoseData,
  fallbackObjectTransform: TransformData,
  interpolation: InterpolationMode,
): Record<string, AnimationTrack> {
  return upsertPartialFaceKeyframe(
    tracks,
    objectId,
    frame,
    'eyePose',
    EYE_KEYS,
    facePose,
    fallbackObjectTransform,
    interpolation,
  );
}

export function upsertMouthKeyframe(
  tracks: Record<string, AnimationTrack>,
  objectId: string,
  frame: number,
  facePose: FacePoseData,
  fallbackObjectTransform: TransformData,
  interpolation: InterpolationMode,
): Record<string, AnimationTrack> {
  return upsertPartialFaceKeyframe(
    tracks,
    objectId,
    frame,
    'mouthPose',
    MOUTH_KEYS,
    facePose,
    fallbackObjectTransform,
    interpolation,
  );
}

export function getEyeKeyframeFrames(
  tracks: Record<string, AnimationTrack>,
  objectId: string | null,
): number[] {
  if (!objectId) return [];
  const track = tracks[objectId];
  if (!track) return [];
  return track.keyframes.filter((k) => Boolean(k.eyePose)).map((k) => k.frame);
}

export function getMouthKeyframeFrames(
  tracks: Record<string, AnimationTrack>,
  objectId: string | null,
): number[] {
  if (!objectId) return [];
  const track = tracks[objectId];
  if (!track) return [];
  return track.keyframes.filter((k) => Boolean(k.mouthPose)).map((k) => k.frame);
}

export function upsertMorphKeyframe(
  tracks: Record<string, AnimationTrack>,
  objectId: string,
  frame: number,
  morphWeights: Record<string, number>,
  fallbackObjectTransform: TransformData,
  interpolation: InterpolationMode,
): Record<string, AnimationTrack> {
  const targetFrame = Math.max(0, Math.round(frame));
  const existing = tracks[objectId] ?? {
    objectId,
    channel: 'morph' as const,
    keyframes: [],
  };

  const prevAtFrame = existing.keyframes.find((k) => k.frame === targetFrame);
  const nextTransform = prevAtFrame
    ? cloneTransform(prevAtFrame.transform)
    : cloneTransform(evaluateTrackAtFrame(existing, targetFrame) ?? fallbackObjectTransform);

  const prevBones = prevAtFrame ? cloneBonePoses(readKeyframeBonePoses(prevAtFrame)) : undefined;

  const nextKey: Keyframe = {
    frame: targetFrame,
    transform: nextTransform,
    interpolation: prevAtFrame?.interpolation ?? interpolation,
    ...(prevBones && Object.keys(prevBones).length > 0 ? { bonePoses: prevBones } : {}),
    ...(prevAtFrame?.facePose ? { facePose: cloneFacePose(prevAtFrame.facePose) } : {}),
    ...(prevAtFrame?.eyePose ? { eyePose: { ...prevAtFrame.eyePose } } : {}),
    ...(prevAtFrame?.mouthPose ? { mouthPose: { ...prevAtFrame.mouthPose } } : {}),
    ...(prevAtFrame?.expressionName ? { expressionName: prevAtFrame.expressionName } : {}),
    morphWeights: { ...(prevAtFrame?.morphWeights ?? {}), ...morphWeights },
  };

  const filtered = existing.keyframes.filter((k) => k.frame !== targetFrame);
  filtered.push(nextKey);

  return {
    ...tracks,
    [objectId]: {
      ...existing,
      keyframes: sortKeyframes(filtered),
    },
  };
}

