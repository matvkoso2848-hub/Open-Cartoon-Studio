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

interface CachedClipData {
  sourceKeyframesRef: AnimationClipKeyframe[];
  sourceLength: number;
  sourceFrames: number[];
  sourceInterps: InterpolationMode[];
  sourceBoneRefs: Array<Record<string, BoneTransformData> | undefined>;
  sourceRootOffsetRefs: Array<AnimationClipKeyframe['rootOffset']>;
  sourceRootPosRefs: Array<Vec3 | undefined>;
  sourceRootRotRefs: Array<Vec3 | undefined>;
  sourceFaceRefs: Array<FacePoseData | undefined>;
  sourceDigests: number[];
  sourceDuration: number;
  sorted: AnimationClipKeyframe[];
  boneNames: string[];
  boneKeyIndices: number[][];
  rootPosIndices: number[];
  rootRotIndices: number[];
  faceIndices: number[];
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

function computeClipKeyframeDigest(kf: AnimationClipKeyframe): number {
  let h = 0x811c9dc5 | 0;
  h = hashNum(h, kf.frame);
  h = hashStr(h, kf.interpolation);
  const bones = kf.bonePoses;
  if (bones) {
    let count = 0;
    for (const name in bones) {
      if (!Object.prototype.hasOwnProperty.call(bones, name)) continue;
      count++;
      h = hashStr(h, name);
      const b = bones[name];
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
  const ro = kf.rootOffset;
  if (ro) {
    if (ro.position) {
      h = hashNum(h, ro.position.x);
      h = hashNum(h, ro.position.y);
      h = hashNum(h, ro.position.z);
    }
    if (ro.rotation) {
      h = hashNum(h, ro.rotation.x);
      h = hashNum(h, ro.rotation.y);
      h = hashNum(h, ro.rotation.z);
    }
  }
  const fp = kf.facePose;
  if (fp) {
    for (const k in fp) {
      if (!Object.prototype.hasOwnProperty.call(fp, k)) continue;
      const v = (fp as unknown as Record<string, unknown>)[k];
      if (typeof v === 'number') {
        h = hashStr(h, k);
        h = hashNum(h, v);
      }
    }
  }
  return h;
}

const clipEvalCache = new WeakMap<AnimationClipAsset, CachedClipData>();
let clipCacheHits = 0;
let clipCacheMisses = 0;

/**
 * Explicitly invalidates cached sorted keyframes and index tables for a clip.
 * Automatic validation also detects array replacements, length edits, key additions/deletions,
 * and deep in-place mutations via a zero-allocation structural digest.
 */
export function invalidateClipCache(clip?: AnimationClipAsset): void {
  if (clip) {
    clipEvalCache.delete(clip);
  }
}

/**
 * Lightweight cache introspection helper for diagnostics and automated tests.
 */
export function getClipCacheStats(): { hits: number; misses: number } {
  return { hits: clipCacheHits, misses: clipCacheMisses };
}

export function resetClipCacheStats(): void {
  clipCacheHits = 0;
  clipCacheMisses = 0;
}

function isClipCacheValid(cached: CachedClipData, clip: AnimationClipAsset): boolean {
  const kfs = clip.keyframes;
  if (cached.sourceKeyframesRef !== kfs) return false;
  if (cached.sourceDuration !== clip.durationFrames) return false;
  const len = kfs.length;
  if (cached.sourceLength !== len) return false;
  for (let i = 0; i < len; i++) {
    const k = kfs[i];
    if (
      cached.sourceFrames[i] !== k.frame ||
      cached.sourceInterps[i] !== k.interpolation ||
      cached.sourceBoneRefs[i] !== k.bonePoses ||
      cached.sourceRootOffsetRefs[i] !== k.rootOffset ||
      cached.sourceRootPosRefs[i] !== k.rootOffset?.position ||
      cached.sourceRootRotRefs[i] !== k.rootOffset?.rotation ||
      cached.sourceFaceRefs[i] !== k.facePose ||
      cached.sourceDigests[i] !== computeClipKeyframeDigest(k)
    ) {
      return false;
    }
  }
  return true;
}

function getOrBuildClipCache(clip: AnimationClipAsset): CachedClipData {
  const existing = clipEvalCache.get(clip);
  if (existing && isClipCacheValid(existing, clip)) {
    clipCacheHits++;
    return existing;
  }
  clipCacheMisses++;

  const kfs = clip.keyframes;
  const len = kfs.length;
  const sourceFrames = new Array<number>(len);
  const sourceInterps = new Array<InterpolationMode>(len);
  const sourceBoneRefs = new Array<Record<string, BoneTransformData> | undefined>(len);
  const sourceRootOffsetRefs = new Array<AnimationClipKeyframe['rootOffset']>(len);
  const sourceRootPosRefs = new Array<Vec3 | undefined>(len);
  const sourceRootRotRefs = new Array<Vec3 | undefined>(len);
  const sourceFaceRefs = new Array<FacePoseData | undefined>(len);
  const sourceDigests = new Array<number>(len);

  let isAlreadySorted = true;
  for (let i = 0; i < len; i++) {
    const k = kfs[i];
    sourceFrames[i] = k.frame;
    sourceInterps[i] = k.interpolation;
    sourceBoneRefs[i] = k.bonePoses;
    sourceRootOffsetRefs[i] = k.rootOffset;
    sourceRootPosRefs[i] = k.rootOffset?.position;
    sourceRootRotRefs[i] = k.rootOffset?.rotation;
    sourceFaceRefs[i] = k.facePose;
    sourceDigests[i] = computeClipKeyframeDigest(k);
    if (i > 0 && k.frame < kfs[i - 1].frame) {
      isAlreadySorted = false;
    }
  }

  const sorted = isAlreadySorted ? kfs.slice() : kfs.slice().sort((a, b) => a.frame - b.frame);

  const boneNameToSlot = new Map<string, number>();
  const boneNames: string[] = [];
  const boneKeyIndices: number[][] = [];
  const rootPosIndices: number[] = [];
  const rootRotIndices: number[] = [];
  const faceIndices: number[] = [];

  for (let i = 0; i < sorted.length; i++) {
    const kf = sorted[i];
    const poses = kf.bonePoses;
    if (poses) {
      for (const name in poses) {
        if (!Object.prototype.hasOwnProperty.call(poses, name)) continue;
        let slot = boneNameToSlot.get(name);
        if (slot === undefined) {
          slot = boneNames.length;
          boneNameToSlot.set(name, slot);
          boneNames.push(name);
          boneKeyIndices.push([]);
        }
        boneKeyIndices[slot].push(i);
      }
    }
    if (kf.rootOffset?.position) rootPosIndices.push(i);
    if (kf.rootOffset?.rotation) rootRotIndices.push(i);
    if (kf.facePose) faceIndices.push(i);
  }

  const entry: CachedClipData = {
    sourceKeyframesRef: kfs,
    sourceLength: len,
    sourceFrames,
    sourceInterps,
    sourceBoneRefs,
    sourceRootOffsetRefs,
    sourceRootPosRefs,
    sourceRootRotRefs,
    sourceFaceRefs,
    sourceDigests,
    sourceDuration: clip.durationFrames,
    sorted,
    boneNames,
    boneKeyIndices,
    rootPosIndices,
    rootRotIndices,
    faceIndices,
  };
  clipEvalCache.set(clip, entry);
  return entry;
}

/**
 * Finds bracketing keyframe indices inside a pre-indexed sparse channel array.
 * Returns packed [prevSortedIdx, nextSortedIdx], or [-1, -1] if empty.
 */
function findBracketInIndices(
  sorted: AnimationClipKeyframe[],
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
  // Binary search for largest index with sorted[indices[mid]].frame <= frame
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

const _bracket: [number, number] = [-1, -1];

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

  const cache = getOrBuildClipCache(clip);
  const sorted = cache.sorted;
  const boneNames = cache.boneNames;
  const boneKeyIndices = cache.boneKeyIndices;

  const bonePoses: Record<string, BoneTransformData> = {};
  for (let b = 0; b < boneNames.length; b++) {
    const boneName = boneNames[b];
    findBracketInIndices(sorted, boneKeyIndices[b], localFrame, _bracket);
    const prev = _bracket[0];
    const next = _bracket[1];
    if (prev === -1) continue;
    if (prev === next) {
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

  let rootOffsetPos: Vec3;
  if (cache.rootPosIndices.length === 0) {
    rootOffsetPos = { x: 0, y: 0, z: 0 };
  } else {
    findBracketInIndices(sorted, cache.rootPosIndices, localFrame, _bracket);
    const prev = _bracket[0];
    const next = _bracket[1];
    if (prev === next) {
      const p = sorted[prev].rootOffset!.position!;
      rootOffsetPos = { x: p.x, y: p.y, z: p.z };
    } else {
      const k0 = sorted[prev];
      const k1 = sorted[next];
      const span = Math.max(1e-5, k1.frame - k0.frame);
      const alpha = easeByMode((localFrame - k0.frame) / span, k0.interpolation);
      rootOffsetPos = lerpVec3(k0.rootOffset!.position!, k1.rootOffset!.position!, alpha);
    }
  }

  let rootOffsetRot: Vec3;
  if (cache.rootRotIndices.length === 0) {
    rootOffsetRot = { x: 0, y: 0, z: 0 };
  } else {
    findBracketInIndices(sorted, cache.rootRotIndices, localFrame, _bracket);
    const prev = _bracket[0];
    const next = _bracket[1];
    if (prev === next) {
      const r = sorted[prev].rootOffset!.rotation!;
      rootOffsetRot = { x: r.x, y: r.y, z: r.z };
    } else {
      const k0 = sorted[prev];
      const k1 = sorted[next];
      const span = Math.max(1e-5, k1.frame - k0.frame);
      const alpha = easeByMode((localFrame - k0.frame) / span, k0.interpolation);
      rootOffsetRot = slerpEulerDeg(k0.rootOffset!.rotation!, k1.rootOffset!.rotation!, alpha);
    }
  }

  let facePose: FacePoseData | null = null;
  if (cache.faceIndices.length > 0) {
    findBracketInIndices(sorted, cache.faceIndices, localFrame, _bracket);
    const prev = _bracket[0];
    const next = _bracket[1];
    if (prev === next) {
      facePose = cloneFacePose(sorted[prev].facePose!);
    } else {
      const k0 = sorted[prev];
      const k1 = sorted[next];
      const span = Math.max(1e-5, k1.frame - k0.frame);
      const alpha = easeByMode((localFrame - k0.frame) / span, k0.interpolation);
      facePose = blendFacePoses(k0.facePose!, k1.facePose!, alpha);
    }
  }

  return { bonePoses, rootOffsetPos, rootOffsetRot, facePose };
}

/**
 * Determines whether a clip layer owns `frame` using half-open interval semantics
 * `[startFrame, endFrame)`, plus explicit inclusion of the final visible timeline frame
 * when a layer ends right at `timelineDuration`.
 */
export function isLayerCoveringFrame(
  layer: AnimationClipInstance,
  frame: number,
  timelineDuration?: number,
): boolean {
  if (layer.muted || layer.weight <= 0) return false;
  const start = layer.startFrame;
  const end = start + Math.max(1, layer.durationFrames);
  if (frame >= start && frame < end) return true;
  if (
    timelineDuration !== undefined &&
    Number.isFinite(timelineDuration) &&
    end === timelineDuration &&
    Math.abs(frame - timelineDuration) < 1e-6
  ) {
    return true;
  }
  return false;
}

/**
 * Computes the smooth fade weight (0..1) of a clip instance at a given timeline frame.
 * Uses half-open `[startFrame, endFrame)` ownership, with explicit handling for the
 * final visible timeline frame when `timelineDuration` is provided.
 */
export function computeLayerWeightAtFrame(
  layer: AnimationClipInstance,
  frame: number,
  timelineDuration?: number,
): number {
  if (!isLayerCoveringFrame(layer, frame, timelineDuration)) return 0;
  const start = layer.startFrame;
  const end = start + Math.max(1, layer.durationFrames);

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
  const bonePoses: Record<string, BoneTransformData> = {};
  const bonesA = a.bonePoses;
  const bonesB = b.bonePoses;

  for (const boneName in bonesA) {
    if (!Object.prototype.hasOwnProperty.call(bonesA, boneName)) continue;
    const pA = bonesA[boneName];
    const pB = bonesB[boneName];
    bonePoses[boneName] = pB ? interpolateBoneTransforms(pA, pB, t, 'linear') : pA;
  }
  for (const boneName in bonesB) {
    if (!Object.prototype.hasOwnProperty.call(bonesB, boneName)) continue;
    if (!(boneName in bonesA)) {
      bonePoses[boneName] = bonesB[boneName];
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
 * Evaluates a list of clip layers at a given timeline frame using half-open `[startFrame, endFrame)`
 * ownership (plus the final visible timeline frame when `timelineDuration` is supplied).
 *
 * - A single active clip NEVER fades toward the rest pose because of fade-in/fade-out settings.
 * - Overlapping active clips crossfade smoothly with normalized quaternion slerp blending.
 * - Never produces a zero-weight rest-pose flash when at least one valid active layer covers `frame`.
 * Returns null only if no active unmuted layer covers `frame`.
 */
export function evaluateClipLayersAtFrame(
  layers: AnimationClipInstance[] | undefined,
  clips: AnimationClipAsset[],
  frame: number,
  timelineDuration?: number,
): EvaluatedClipPose | null {
  if (!layers || layers.length === 0) return null;

  const active: Array<{ layer: AnimationClipInstance; clip: AnimationClipAsset; weight: number }> = [];
  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i];
    if (!isLayerCoveringFrame(layer, frame, timelineDuration)) continue;
    let clip: AnimationClipAsset | undefined;
    for (let c = 0; c < clips.length; c++) {
      if (clips[c].id === layer.clipId) {
        clip = clips[c];
        break;
      }
    }
    if (!clip) continue;
    active.push({
      layer,
      clip,
      weight: computeLayerWeightAtFrame(layer, frame, timelineDuration),
    });
  }

  if (active.length === 0) return null;

  const evalLayerPose = (layer: AnimationClipInstance, clip: AnimationClipAsset): EvaluatedClipPose => {
    const speed = Number.isFinite(layer.speed) ? Math.max(0.1, layer.speed) : 1;
    const localFrame = (frame - layer.startFrame) * speed;
    return evaluateClipAtLocalFrame(clip, localFrame, layer.loop);
  };

  // Single active layer: always evaluate at full pose (never fade toward rest pose!)
  if (active.length === 1) {
    return evalLayerPose(active[0].layer, active[0].clip);
  }

  // Multiple overlapping layers: crossfade smoothly by envelope weight
  let accumPose: EvaluatedClipPose | null = null;
  let accumWeight = 0;

  for (let i = 0; i < active.length; i++) {
    const entry = active[i];
    const w = entry.weight;
    if (w <= 1e-4) continue;
    const pose = evalLayerPose(entry.layer, entry.clip);

    if (!accumPose) {
      accumPose = pose;
      accumWeight = w;
    } else {
      const total = accumWeight + w;
      if (total <= 1e-5) continue;
      accumPose = blendTwoEvaluatedPoses(accumPose, pose, w / total);
      accumWeight = total;
    }
  }

  // Safety guarantee: if all overlapping layers hit envelope 0 simultaneously at a seam,
  // hold the highest-priority active layer instead of flashing to rest pose.
  if (!accumPose) {
    let fallback = active[0];
    for (let i = 1; i < active.length; i++) {
      if (active[i].layer.weight >= fallback.layer.weight) {
        fallback = active[i];
      }
    }
    return evalLayerPose(fallback.layer, fallback.clip);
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
    const evaluated = evaluateClipLayersAtFrame(layers, clips, f, e);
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
    const evaluated = evaluateClipLayersAtFrame(layers, clips, e, e);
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
