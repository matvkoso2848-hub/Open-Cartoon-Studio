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
import { blendFacePoses, cloneFacePose, createDefaultFacePose } from './facialRig';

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

const _qPrev = new THREE.Quaternion();
const _qNext = new THREE.Quaternion();

function easeSmooth(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

function lerpVec3(a: Vec3, b: Vec3, alpha: number): Vec3 {
  return {
    x: a.x + (b.x - a.x) * alpha,
    y: a.y + (b.y - a.y) * alpha,
    z: a.z + (b.z - a.z) * alpha,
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
    x: _eOut.x * RAD_TO_DEG,
    y: _eOut.y * RAD_TO_DEG,
    z: _eOut.z * RAD_TO_DEG,
  };
}

function easeByMode(t: number, mode: InterpolationMode): number {
  const c = Math.max(0, Math.min(1, t));
  if (mode === 'step') return c < 1 ? 0 : 1;
  if (mode === 'smooth' || mode === 'spline') return easeSmooth(c);
  return c;
}

/**
 * Fritsch-Carlson monotonic cubic Hermite tangent at p0 given neighbor samples pPrev and pNext.
 * - Guarantees C1 continuous velocity at monotone pass-through keyframes (zero hitches).
 * - Forces slope = 0 at local extrema and flat holds (zero overshoot past joint limits or floor).
 * - Handles uneven keyframe spacing accurately.
 */
function monotonicHermiteSlope(
  pPrev: number,
  p0: number,
  pNext: number,
  dtPrev: number,
  dtNext: number,
): number {
  if (dtPrev <= 1e-6 || dtNext <= 1e-6) return 0;
  const d0 = (p0 - pPrev) / dtPrev;
  const d1 = (pNext - p0) / dtNext;
  if (d0 * d1 <= 0) return 0;
  // Weighted harmonic mean (Fritsch-Butland / Brodlie) for smooth uneven-span tangents
  const w1 = 2 * dtNext + dtPrev;
  const w2 = dtNext + 2 * dtPrev;
  return (w1 + w2) / (w1 / d0 + w2 / d1);
}

function evalCubicHermite(
  p0: number,
  p1: number,
  m0: number,
  m1: number,
  t: number,
  h: number,
): number {
  const t2 = t * t;
  const t3 = t2 * t;
  const h00 = 2 * t3 - 3 * t2 + 1;
  const h10 = t3 - 2 * t2 + t;
  const h01 = -2 * t3 + 3 * t2;
  const h11 = t3 - t2;
  return h00 * p0 + h10 * h * m0 + h01 * p1 + h11 * h * m1;
}

/**
 * Evaluates a C1-continuous monotonic cubic Hermite spline across sorted sparse key indices.
 * Wraps neighbor indices periodically when `loop === true` and `duration > 0` so looping
 * walk/run/idle/wave cycles maintain continuous velocity across frame N -> frame 0.
 */
function resolveSplineNeighbors(
  sorted: AnimationClipKeyframe[],
  indices: number[],
  localFrame: number,
  duration: number,
  loop: boolean,
): {
  pos: number;
  kPrev: AnimationClipKeyframe;
  k0: AnimationClipKeyframe;
  k1: AnimationClipKeyframe;
  kNext: AnimationClipKeyframe;
  kPrevPrev: AnimationClipKeyframe;
  kNextNext: AnimationClipKeyframe;
  dtPrev: number;
  dt0: number;
  dtNext: number;
  t: number;
} | null {
  const n = indices.length;
  if (n < 2) return null;

  // Locate slot `p` in `indices` such that sorted[indices[p]].frame <= localFrame <= sorted[indices[p+1]].frame
  let lo = 0;
  let hi = n - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const f = sorted[indices[mid]].frame;
    if (f === localFrame) {
      if (mid === n - 1) return null;
      lo = mid + 1;
      break;
    } else if (f < localFrame) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  const p = lo - 1;
  if (p < 0 || p >= n - 1) return null;

  const k0 = sorted[indices[p]];
  const k1 = sorted[indices[p + 1]];
  const dt0 = Math.max(1e-5, k1.frame - k0.frame);
  const t = Math.max(0, Math.min(1, (localFrame - k0.frame) / dt0));

  // Detect duplicate start/end loop pose (e.g., walk f0 == f24) so periodic wrap skips the duplicate key
  const hasPeriodicDup =
    loop &&
    n >= 3 &&
    Math.abs(sorted[indices[0]].frame) < 1e-4 &&
    Math.abs(sorted[indices[n - 1]].frame - duration) < 1e-4;

  const getPrev = (idxPos: number): { k: AnimationClipKeyframe; dt: number } => {
    if (idxPos > 0) {
      const kp = sorted[indices[idxPos - 1]];
      const kc = sorted[indices[idxPos]];
      return { k: kp, dt: Math.max(1e-5, kc.frame - kp.frame) };
    }
    if (hasPeriodicDup) {
      const kp = sorted[indices[n - 2]];
      const kc = sorted[indices[0]];
      return { k: kp, dt: Math.max(1e-5, duration - kp.frame + kc.frame) };
    }
    return { k: sorted[indices[0]], dt: 0 };
  };

  const getNext = (idxPos: number): { k: AnimationClipKeyframe; dt: number } => {
    if (idxPos < n - 1) {
      const kn = sorted[indices[idxPos + 1]];
      const kc = sorted[indices[idxPos]];
      return { k: kn, dt: Math.max(1e-5, kn.frame - kc.frame) };
    }
    if (hasPeriodicDup) {
      const kn = sorted[indices[1]];
      const kc = sorted[indices[n - 1]];
      return { k: kn, dt: Math.max(1e-5, duration - kc.frame + kn.frame) };
    }
    return { k: sorted[indices[n - 1]], dt: 0 };
  };

  const prev = getPrev(p);
  const next = getNext(p + 1);
  return {
    pos: p,
    kPrev: prev.k,
    k0,
    k1,
    kNext: next.k,
    kPrevPrev: prev.k,
    kNextNext: next.k,
    dtPrev: prev.dt,
    dt0,
    dtNext: next.dt,
    t,
  };
}

function evalSplineVec3(
  pPrev: Vec3,
  p0: Vec3,
  p1: Vec3,
  pNext: Vec3,
  dtPrev: number,
  dt0: number,
  dtNext: number,
  t: number,
): Vec3 {
  const m0x = monotonicHermiteSlope(pPrev.x, p0.x, p1.x, dtPrev, dt0);
  const m1x = monotonicHermiteSlope(p0.x, p1.x, pNext.x, dt0, dtNext);
  const m0y = monotonicHermiteSlope(pPrev.y, p0.y, p1.y, dtPrev, dt0);
  const m1y = monotonicHermiteSlope(p0.y, p1.y, pNext.y, dt0, dtNext);
  const m0z = monotonicHermiteSlope(pPrev.z, p0.z, p1.z, dtPrev, dt0);
  const m1z = monotonicHermiteSlope(p0.z, p1.z, pNext.z, dt0, dtNext);
  return {
    x: evalCubicHermite(p0.x, p1.x, m0x, m1x, t, dt0),
    y: evalCubicHermite(p0.y, p1.y, m0y, m1y, t, dt0),
    z: evalCubicHermite(p0.z, p1.z, m0z, m1z, t, dt0),
  };
}

function negateQuatInPlace(q: THREE.Quaternion): void {
  q.set(-q.x, -q.y, -q.z, -q.w);
}

/**
 * Evaluates a C1-continuous, overshoot-free monotonic Hermite spline directly on S^3
 * using hemisphere-aligned quaternions (eliminates Euler round-trip quantization & gimbal jitter).
 */
function evalSplineEulerDeg(
  rPrev: Vec3,
  r0: Vec3,
  r1: Vec3,
  rNext: Vec3,
  dtPrev: number,
  dt0: number,
  dtNext: number,
  t: number,
): Vec3 {
  _eA.set(rPrev.x * DEG_TO_RAD, rPrev.y * DEG_TO_RAD, rPrev.z * DEG_TO_RAD, 'XYZ');
  _qPrev.setFromEuler(_eA);
  _eA.set(r0.x * DEG_TO_RAD, r0.y * DEG_TO_RAD, r0.z * DEG_TO_RAD, 'XYZ');
  _qA.setFromEuler(_eA);
  _eB.set(r1.x * DEG_TO_RAD, r1.y * DEG_TO_RAD, r1.z * DEG_TO_RAD, 'XYZ');
  _qB.setFromEuler(_eB);
  _eA.set(rNext.x * DEG_TO_RAD, rNext.y * DEG_TO_RAD, rNext.z * DEG_TO_RAD, 'XYZ');
  _qNext.setFromEuler(_eA);

  // Align all four quaternions to the same S^3 hemisphere for shortest-arc continuity
  if (_qPrev.dot(_qA) < 0) negateQuatInPlace(_qPrev);
  if (_qA.dot(_qB) < 0) negateQuatInPlace(_qB);
  if (_qB.dot(_qNext) < 0) negateQuatInPlace(_qNext);

  const m0x = monotonicHermiteSlope(_qPrev.x, _qA.x, _qB.x, dtPrev, dt0);
  const m1x = monotonicHermiteSlope(_qA.x, _qB.x, _qNext.x, dt0, dtNext);
  const m0y = monotonicHermiteSlope(_qPrev.y, _qA.y, _qB.y, dtPrev, dt0);
  const m1y = monotonicHermiteSlope(_qA.y, _qB.y, _qNext.y, dt0, dtNext);
  const m0z = monotonicHermiteSlope(_qPrev.z, _qA.z, _qB.z, dtPrev, dt0);
  const m1z = monotonicHermiteSlope(_qA.z, _qB.z, _qNext.z, dt0, dtNext);
  const m0w = monotonicHermiteSlope(_qPrev.w, _qA.w, _qB.w, dtPrev, dt0);
  const m1w = monotonicHermiteSlope(_qA.w, _qB.w, _qNext.w, dt0, dtNext);

  _qOut
    .set(
      evalCubicHermite(_qA.x, _qB.x, m0x, m1x, t, dt0),
      evalCubicHermite(_qA.y, _qB.y, m0y, m1y, t, dt0),
      evalCubicHermite(_qA.z, _qB.z, m0z, m1z, t, dt0),
      evalCubicHermite(_qA.w, _qB.w, m0w, m1w, t, dt0),
    )
    .normalize();

  _eOut.setFromQuaternion(_qOut, 'XYZ');
  return {
    x: _eOut.x * RAD_TO_DEG,
    y: _eOut.y * RAD_TO_DEG,
    z: _eOut.z * RAD_TO_DEG,
  };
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
      if (k0.interpolation === 'spline') {
        const nb = resolveSplineNeighbors(sorted, boneKeyIndices[b], localFrame, duration, loop);
        if (nb) {
          const bPrev = nb.kPrev.bonePoses![boneName];
          const b0 = nb.k0.bonePoses![boneName];
          const b1 = nb.k1.bonePoses![boneName];
          const bNext = nb.kNext.bonePoses![boneName];
          const out: BoneTransformData = {
            rotation: evalSplineEulerDeg(
              bPrev.rotation,
              b0.rotation,
              b1.rotation,
              bNext.rotation,
              nb.dtPrev,
              nb.dt0,
              nb.dtNext,
              nb.t,
            ),
          };
          if (b0.position && b1.position) {
            out.position = evalSplineVec3(
              bPrev.position ?? b0.position,
              b0.position,
              b1.position,
              bNext.position ?? b1.position,
              nb.dtPrev,
              nb.dt0,
              nb.dtNext,
              nb.t,
            );
          } else if (b0.position) {
            out.position = { ...b0.position };
          }
          bonePoses[boneName] = out;
          continue;
        }
      }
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
      if (k0.interpolation === 'spline') {
        const nb = resolveSplineNeighbors(sorted, cache.rootPosIndices, localFrame, duration, loop);
        if (nb) {
          rootOffsetPos = evalSplineVec3(
            nb.kPrev.rootOffset!.position!,
            nb.k0.rootOffset!.position!,
            nb.k1.rootOffset!.position!,
            nb.kNext.rootOffset!.position!,
            nb.dtPrev,
            nb.dt0,
            nb.dtNext,
            nb.t,
          );
        } else {
          const alpha = easeByMode((localFrame - k0.frame) / span, k0.interpolation);
          rootOffsetPos = lerpVec3(k0.rootOffset!.position!, k1.rootOffset!.position!, alpha);
        }
      } else {
        const alpha = easeByMode((localFrame - k0.frame) / span, k0.interpolation);
        rootOffsetPos = lerpVec3(k0.rootOffset!.position!, k1.rootOffset!.position!, alpha);
      }
    }
  }

  // Exact constant-gravity parabola during airborne ballisticArc [startFrame, endFrame]
  const arc = clip.ballisticArc;
  if (arc && localFrame >= arc.startFrame && localFrame <= arc.endFrame && arc.endFrame > arc.startFrame) {
    const s = (localFrame - arc.startFrame) / (arc.endFrame - arc.startFrame);
    const baseY = (arc.startY ?? 0) * (1 - s) + (arc.endY ?? 0) * s;
    const u = 2 * s - 1;
    rootOffsetPos.y = baseY + arc.apexY * (1 - u * u);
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
      const r0 = k0.rootOffset!.rotation!;
      const r1 = k1.rootOffset!.rotation!;
      const isWideYaw =
        Math.abs(r0.y) > 85 || Math.abs(r1.y) > 85 || Math.abs(r1.y - r0.y) > 90;
      const span = Math.max(1e-5, k1.frame - k0.frame);
      if (k0.interpolation === 'spline') {
        const nb = resolveSplineNeighbors(sorted, cache.rootRotIndices, localFrame, duration, loop);
        if (nb) {
          rootOffsetRot = isWideYaw
            ? evalSplineVec3(
                nb.kPrev.rootOffset!.rotation!,
                nb.k0.rootOffset!.rotation!,
                nb.k1.rootOffset!.rotation!,
                nb.kNext.rootOffset!.rotation!,
                nb.dtPrev,
                nb.dt0,
                nb.dtNext,
                nb.t,
              )
            : evalSplineEulerDeg(
                nb.kPrev.rootOffset!.rotation!,
                nb.k0.rootOffset!.rotation!,
                nb.k1.rootOffset!.rotation!,
                nb.kNext.rootOffset!.rotation!,
                nb.dtPrev,
                nb.dt0,
                nb.dtNext,
                nb.t,
              );
        } else {
          const alpha = easeByMode((localFrame - k0.frame) / span, k0.interpolation);
          rootOffsetRot = isWideYaw ? lerpVec3(r0, r1, alpha) : slerpEulerDeg(r0, r1, alpha);
        }
      } else {
        const alpha = easeByMode((localFrame - k0.frame) / span, k0.interpolation);
        rootOffsetRot = isWideYaw ? lerpVec3(r0, r1, alpha) : slerpEulerDeg(r0, r1, alpha);
      }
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
const REST_BONE_POSE: Readonly<BoneTransformData> = Object.freeze({
  rotation: Object.freeze({ x: 0, y: 0, z: 0 }),
});

function blendBoneTowardRest(
  pose: BoneTransformData,
  weightToPose: number,
): BoneTransformData {
  const neutral: BoneTransformData = {
    position: pose.position ? { x: 0, y: 0, z: 0 } : undefined,
    rotation: REST_BONE_POSE.rotation,
  };
  return interpolateBoneTransforms(neutral, pose, weightToPose, 'linear');
}

export function blendTwoEvaluatedPoses(
  a: EvaluatedClipPose,
  b: EvaluatedClipPose,
  alpha: number,
): EvaluatedClipPose {
  const t = Math.max(0, Math.min(1, alpha));
  if (t <= 1e-6) {
    const bonePoses: Record<string, BoneTransformData> = {};
    for (const k in a.bonePoses) {
      if (Object.prototype.hasOwnProperty.call(a.bonePoses, k)) {
        bonePoses[k] = a.bonePoses[k];
      }
    }
    return {
      bonePoses,
      rootOffsetPos: { ...a.rootOffsetPos },
      rootOffsetRot: { ...a.rootOffsetRot },
      facePose: a.facePose ? cloneFacePose(a.facePose) : null,
    };
  }
  if (t >= 1 - 1e-6) {
    const bonePoses: Record<string, BoneTransformData> = {};
    for (const k in b.bonePoses) {
      if (Object.prototype.hasOwnProperty.call(b.bonePoses, k)) {
        bonePoses[k] = b.bonePoses[k];
      }
    }
    return {
      bonePoses,
      rootOffsetPos: { ...b.rootOffsetPos },
      rootOffsetRot: { ...b.rootOffsetRot },
      facePose: b.facePose ? cloneFacePose(b.facePose) : null,
    };
  }

  const bonePoses: Record<string, BoneTransformData> = {};
  const bonesA = a.bonePoses;
  const bonesB = b.bonePoses;

  for (const boneName in bonesA) {
    if (!Object.prototype.hasOwnProperty.call(bonesA, boneName)) continue;
    const pA = bonesA[boneName];
    const pB = bonesB[boneName];
    // If B omits a bone that A drives, smoothly release it toward neutral rest instead of snapping at exit.
    bonePoses[boneName] = pB
      ? interpolateBoneTransforms(pA, pB, t, 'linear')
      : blendBoneTowardRest(pA, 1 - t);
  }
  for (const boneName in bonesB) {
    if (!Object.prototype.hasOwnProperty.call(bonesB, boneName)) continue;
    if (!(boneName in bonesA)) {
      // If A omits a bone that B drives, smoothly fade it in from neutral rest instead of snapping at entry.
      bonePoses[boneName] = blendBoneTowardRest(bonesB[boneName], t);
    }
  }

  const rootOffsetPos = lerpVec3(a.rootOffsetPos, b.rootOffsetPos, t);
  const rootOffsetRot = slerpEulerDeg(a.rootOffsetRot, b.rootOffsetRot, t);

  let facePose: FacePoseData | null = null;
  if (a.facePose && b.facePose) {
    facePose = blendFacePoses(a.facePose, b.facePose, t);
  } else if (a.facePose) {
    facePose = blendFacePoses(a.facePose, createDefaultFacePose(), t);
  } else if (b.facePose) {
    facePose = blendFacePoses(createDefaultFacePose(), b.facePose, t);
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
  const p = Math.max(0, Math.min(1, Number.isFinite(normalizedProgress) ? normalizedProgress : 0));
  const durA = Math.max(0, clipA.durationFrames);
  const durB = Math.max(0, clipB.durationFrames);
  const poseA = evaluateClipAtLocalFrame(clipA, p * durA, clipA.loop);
  const poseB = evaluateClipAtLocalFrame(clipB, p * durB, clipB.loop);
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
