import * as THREE from 'three';
import {
  AnimationClipAsset,
  AnimationTrack,
  BoneTransformData,
  FacePoseData,
  IKChainId,
  IKTargetData,
  StudioProject,
  SceneObjectData,
  TransformData,
  cloneTransform,
} from '../types/studio';
import {
  evaluateBonePosesAtFrame,
  evaluateCombinedFaceAtFrame,
  evaluateMorphWeightsAtFrame,
  evaluateTrackAtFrame,
} from './animationEngine';
import { evaluateBlendPreview, evaluateClipLayersAtFrame } from './clipBlender';
import {
  CharacterPhysicsProfile,
  PhysicsSolverState,
  SolveConstraintsResult,
  solveCharacterConstraints,
} from './characterPhysics';
import {
  SecondaryMotionProfile,
  SecondaryMotionState,
  applyBalanceAndGrounding,
  applySecondaryMotionOffsets,
  copySecondaryMotionState,
  createSecondaryMotionState,
  resetSecondaryMotionState,
  resolveSecondaryMotionSettings,
  solveSecondaryMotionAtTime,
} from './secondaryMotion';
import {
  applyFacePoseToHumanoid,
  applyMappedFaceToGLTF,
  applyMorphWeightsToObject,
  composeFinalFacePose,
  computeGazeLookForTarget,
  createDefaultFacePose,
  evaluatePhonemeTrackAtFrame,
  evaluateProceduralFaceOffset,
} from './facialRig';
import type { ResolvedFaceLayout } from './characterFace';
import { solveChainOnRig } from './ikSolver';
import { InspectedRig } from './rigInspector';
import {
  DEFAULT_CHARACTER_PROPORTIONS,
  sanitizeCharacterProportions,
} from './characterProportions';

const DEG_TO_RAD = Math.PI / 180;

/** Fixed simulation lattice step (60 Hz) shared by playback, scrub, seek, and export. */
export const DETERMINISTIC_FIXED_STEP_SEC = 1 / 60;
/** Save a zero-alloc SecondaryMotionState checkpoint every 0.25s (15 lattice steps). */
export const DETERMINISTIC_CHECKPOINT_INTERVAL = 15;
/** Maximum checkpoints retained per character (~12.0s of exact history). */
export const DETERMINISTIC_MAX_CHECKPOINTS = 48;
/** Exact cold-replay horizon from step 0 (6.0s covers default 120f @ 24fps timelines). */
export const DETERMINISTIC_MAX_EXACT_STEPS = 360;
/** Deterministic aligned fallback pre-roll window beyond 6.0s when no checkpoint is nearby. */
export const DETERMINISTIC_WINDOW_STEPS = 36;

export interface BlendPreviewConfig {
  active: boolean;
  clipA: string;
  clipB: string;
  weight: number;
}

export interface EvaluatedObjectFrame {
  transform: TransformData;
  bonePoses: Record<string, BoneTransformData> | null;
  facePose: FacePoseData | null;
  morphWeights: Record<string, number> | null;
  /** True floor/placement Y before adding animated clip rootOffset.position.y. */
  baseGroundY?: number;
}

export interface EvaluatedSceneFrame {
  frame: number;
  timeSec: number;
  transforms: Record<string, TransformData>;
  bonePoses: Record<string, Record<string, BoneTransformData> | null>;
  facePoses: Record<string, FacePoseData | null>;
  morphWeights: Record<string, Record<string, number> | null>;
}

export interface EvaluationCheckpoint {
  step: number;
  state: SecondaryMotionState;
}

export interface CharacterEvaluationCache {
  signature: number;
  hasState: boolean;
  lastStep: number;
  lastTimeSec: number;
  checkpoints: EvaluationCheckpoint[];
  /** Number of substeps executed during the most recent evaluation (diagnostic/benchmark) */
  lastSubstepsRun: number;
  /** True when the most recent evaluation restored a checkpoint */
  lastUsedCheckpoint: boolean;
  /** True when the most recent evaluation used the aligned fallback window */
  lastUsedWindowFallback: boolean;
}

export interface SceneEvaluationContext {
  allClips: AnimationClipAsset[];
  blendPreview: BlendPreviewConfig;
  selectedObjectId: string | null;
}

export interface ProceduralEvalOptions {
  /** Frame on the timeline (may be fractional during continuous playback) */
  frame: number;
  /** Timeline FPS */
  fps: number;
  /** Timeline duration in frames */
  durationFrames: number;
  /** Timeline loop mode */
  loop: boolean;
  /** Current object evaluation index (for deterministic procedural face phase) */
  objectIndex: number;
  /** Active evaluation context (clips & optional live A<->B blend preview) */
  allClips: AnimationClipAsset[];
  blendPreview?: BlendPreviewConfig;
  isSelected?: boolean;
  /** True only for direct gizmo/slider bone manipulation (does not corrupt checkpoint cache) */
  isDirectManipulation?: boolean;
  /** Pre-evaluated sample override when caller already evaluated `frame` (avoids duplicate work) */
  preEvaluatedFrame?: EvaluatedObjectFrame;
  /** Skip updating face/morphs when caller updates them separately */
  applyFaceAndMorphs?: boolean;
  /** Optional explicit ground plane Y (defaults to root position Y at rest / object transform Y) */
  groundY?: number;
  /** Optional pose source label written back by caller */
  onPoseSource?: (source: 'rest' | 'manual' | 'ik' | 'clip') => void;
}

export interface ProceduralEvalResult {
  evaluated: EvaluatedObjectFrame;
  poseSource: 'rest' | 'manual' | 'ik' | 'clip';
  step: number;
  substepsRun: number;
  usedCheckpoint: boolean;
  physicsResult: SolveConstraintsResult;
}

// Reusable scratch vectors/quaternions (zero per-frame heap allocations)
const _headWorldPos = new THREE.Vector3();
const _headWorldQuat = new THREE.Quaternion();

export function createCharacterEvaluationCache(): CharacterEvaluationCache {
  return {
    signature: 0,
    hasState: false,
    lastStep: -1,
    lastTimeSec: Number.NaN,
    checkpoints: [],
    lastSubstepsRun: 0,
    lastUsedCheckpoint: false,
    lastUsedWindowFallback: false,
  };
}

export function invalidateCharacterEvaluationCache(
  cache: CharacterEvaluationCache | null | undefined,
): void {
  if (!cache) return;
  cache.signature = 0;
  cache.hasState = false;
  cache.lastStep = -1;
  cache.lastTimeSec = Number.NaN;
  cache.checkpoints.length = 0;
  cache.lastSubstepsRun = 0;
  cache.lastUsedCheckpoint = false;
  cache.lastUsedWindowFallback = false;
}

/** Quantizes a timeline timestamp (seconds) onto the authoritative fixed simulation lattice. */
export function timeToLatticeStep(timeSec: number): number {
  if (!Number.isFinite(timeSec) || timeSec <= 0) return 0;
  return Math.max(0, Math.round(timeSec / DETERMINISTIC_FIXED_STEP_SEC));
}

/** Maps a timeline frame onto [0, duration] respecting loop/clamp settings consistently. */
export function normalizeTimelineFrame(
  rawFrame: number,
  durationFrames: number,
  loop: boolean,
): number {
  const dur = Math.max(1, durationFrames);
  if (!Number.isFinite(rawFrame)) return 0;
  if (loop) {
    return ((rawFrame % dur) + dur) % dur;
  }
  return Math.max(0, Math.min(dur, rawFrame));
}

/**
 * Pure, stateless, order-independent evaluation of a single scene object's authored
 * transform, clip layers / blend preview, sparse track bone poses, facial pose
 * (with phoneme lip-sync and deterministic procedural offsets), and morph weights.
 */
export function evaluateObjectAtFrame(
  obj: SceneObjectData,
  track: AnimationTrack | undefined,
  allClips: AnimationClipAsset[],
  frame: number,
  fps: number,
  blendPreview: BlendPreviewConfig | undefined,
  isSelected: boolean,
  objectIndex: number,
  timelineDuration?: number,
): EvaluatedObjectFrame {
  const safeFps = Math.max(1, fps);
  const timeSec = frame / safeFps;
  const activeTrack = track?.muted ? undefined : track;

  const baseT = evaluateTrackAtFrame(activeTrack, frame) ?? obj.transform;
  const baseGroundY = baseT.position.y;
  const nextT = cloneTransform(baseT);

  // Live A<->B blend preview applies strictly to procedural humanoids (never imported GLTF rigs)
  let clipEval = null;
  if (blendPreview?.active && isSelected && obj.kind === 'humanoid') {
    const clipA = allClips.find((c) => c.id === blendPreview.clipA);
    const clipB = allClips.find((c) => c.id === blendPreview.clipB);
    if (clipA && clipB) {
      const w = Math.max(0, Math.min(1, blendPreview.weight));
      const cycleDur = Math.max(
        1,
        Math.max(1, clipA.durationFrames) * (1 - w) +
          Math.max(1, clipB.durationFrames) * w,
      );
      const norm = (((frame % cycleDur) + cycleDur) % cycleDur) / cycleDur;
      clipEval = evaluateBlendPreview(clipA, clipB, norm, w);
    }
  } else if (obj.clipLayers && obj.clipLayers.length > 0) {
    clipEval = evaluateClipLayersAtFrame(obj.clipLayers, allClips, frame, timelineDuration);
  }

  if (clipEval) {
    // Scale clip root offsets by procedural humanoid leg length so all 6 body
    // proportions share consistent foot grounding and stride clearance.
    let offsetScale = 1;
    if (obj.kind === 'humanoid') {
      const props = sanitizeCharacterProportions(obj.proportions) ?? DEFAULT_CHARACTER_PROPORTIONS;
      offsetScale = Math.max(0.6, Math.min(1.5, props.legLength * props.bodyHeight));
    }
    nextT.position.x += clipEval.rootOffsetPos.x * offsetScale;
    nextT.position.y += clipEval.rootOffsetPos.y * offsetScale;
    nextT.position.z += clipEval.rootOffsetPos.z * offsetScale;
    nextT.rotation.x += clipEval.rootOffsetRot.x;
    nextT.rotation.y += clipEval.rootOffsetRot.y;
    nextT.rotation.z += clipEval.rootOffsetRot.z;
  }

  const trackBones = evaluateBonePosesAtFrame(activeTrack, frame);
  const bonePoses =
    clipEval && Object.keys(clipEval.bonePoses).length > 0
      ? trackBones
        ? { ...clipEval.bonePoses, ...trackBones }
        : clipEval.bonePoses
      : trackBones;

  const baseFace = evaluateCombinedFaceAtFrame(
    activeTrack,
    frame,
    clipEval?.facePose ?? obj.facePose ?? null,
  );
  const phonemeEval = evaluatePhonemeTrackAtFrame(obj.phonemeTrack, frame);
  const procOffset = evaluateProceduralFaceOffset(obj.faceSettings, timeSec, objectIndex + 1);
  const hasProc = Object.keys(procOffset).length > 0;
  const facePose =
    baseFace || phonemeEval || hasProc
      ? composeFinalFacePose({
          basePose: baseFace ?? createDefaultFacePose(),
          phonemeEval,
          proceduralOffset: procOffset,
        })
      : null;

  const trackMorphs = evaluateMorphWeightsAtFrame(activeTrack, frame);
  const morphWeights = trackMorphs ?? obj.morphWeights ?? null;

  return {
    transform: nextT,
    bonePoses,
    facePose,
    morphWeights,
    baseGroundY,
  };
}

/**
 * Pure, stateless, order-independent evaluation of the entire scene at an exact frame.
 * Used identically by timeline playback, scrubbing, seeking, keyframe preview, and tests.
 */
export function evaluateSceneAtFrame(
  project: StudioProject,
  frame: number,
  context: SceneEvaluationContext,
): EvaluatedSceneFrame {
  const fps = Math.max(1, project.timeline.fps);
  const transforms: Record<string, TransformData> = {};
  const bonePoses: Record<string, Record<string, BoneTransformData> | null> = {};
  const facePoses: Record<string, FacePoseData | null> = {};
  const morphWeights: Record<string, Record<string, number> | null> = {};

  for (let idx = 0; idx < project.objects.length; idx++) {
    const obj = project.objects[idx];
    const evalObj = evaluateObjectAtFrame(
      obj,
      project.tracks[obj.id],
      context.allClips,
      frame,
      fps,
      context.blendPreview,
      context.selectedObjectId === obj.id,
      idx,
      project.timeline.duration,
    );
    transforms[obj.id] = evalObj.transform;
    bonePoses[obj.id] = evalObj.bonePoses;
    facePoses[obj.id] = evalObj.facePose;
    morphWeights[obj.id] = evalObj.morphWeights;
  }

  return {
    frame,
    timeSec: frame / fps,
    transforms,
    bonePoses,
    facePoses,
    morphWeights,
  };
}

// --- Fast deterministic FNV-1a signature hashing for cache invalidation ---

function hashInt(h: number, n: number): number {
  const q = Number.isFinite(n) ? Math.round(n * 10000) | 0 : 0x7f7f7f7f;
  return Math.imul(h ^ q, 0x01000193) | 0;
}

function hashBool(h: number, b: boolean | undefined): number {
  return hashInt(h, b ? 1 : 0);
}

function hashStr(h: number, s: string | undefined | null): number {
  if (!s) return hashInt(h, 0);
  let out = h;
  for (let i = 0; i < s.length; i++) {
    out = Math.imul(out ^ s.charCodeAt(i), 0x01000193) | 0;
  }
  return out;
}

function hashBoneMap(
  h: number,
  map: Record<string, BoneTransformData> | undefined,
): number {
  if (!map) return hashInt(h, -1);
  let out = h;
  const keys = Object.keys(map).sort();
  out = hashInt(out, keys.length);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const b = map[k];
    out = hashStr(out, k);
    out = hashInt(out, b.rotation.x);
    out = hashInt(out, b.rotation.y);
    out = hashInt(out, b.rotation.z);
    if (b.position) {
      out = hashInt(out, b.position.x);
      out = hashInt(out, b.position.y);
      out = hashInt(out, b.position.z);
    } else {
      out = hashInt(out, -9999);
    }
  }
  return out;
}

function hashClipAsset(h: number, clip: AnimationClipAsset | undefined): number {
  if (!clip) return hashInt(h, -1);
  let out = hashStr(h, clip.id);
  out = hashInt(out, clip.durationFrames);
  out = hashBool(out, clip.loop);
  if (clip.ballisticArc) {
    out = hashInt(out, clip.ballisticArc.startFrame);
    out = hashInt(out, clip.ballisticArc.endFrame);
    out = hashInt(out, clip.ballisticArc.apexY);
    out = hashInt(out, clip.ballisticArc.startY ?? 0);
    out = hashInt(out, clip.ballisticArc.endY ?? 0);
  }
  out = hashInt(out, clip.keyframes.length);
  for (let i = 0; i < clip.keyframes.length; i++) {
    const kf = clip.keyframes[i];
    out = hashInt(out, kf.frame);
    out = hashStr(out, kf.interpolation);
    out = hashBoneMap(out, kf.bonePoses);
    if (kf.rootOffset?.position) {
      out = hashInt(out, kf.rootOffset.position.x);
      out = hashInt(out, kf.rootOffset.position.y);
      out = hashInt(out, kf.rootOffset.position.z);
    }
    if (kf.rootOffset?.rotation) {
      out = hashInt(out, kf.rootOffset.rotation.x);
      out = hashInt(out, kf.rootOffset.rotation.y);
      out = hashInt(out, kf.rootOffset.rotation.z);
    }
  }
  return out;
}

/**
 * Computes a deep structural digest of every input that can affect a procedural
 * character's skeletal pose or physics simulation. Guarantees checkpoints never go stale
 * after editing keyframes, poses, IK targets, proportions, clips, or physics settings.
 */
export function computeObjectEvaluationSignature(
  obj: SceneObjectData,
  track: AnimationTrack | undefined,
  allClips: AnimationClipAsset[],
  fps: number,
  blendPreview: BlendPreviewConfig | undefined,
  isSelected: boolean,
  loop: boolean,
  durationFrames: number,
): number {
  let h = 0x811c9dc5 | 0;
  h = hashStr(h, obj.id);
  h = hashStr(h, obj.kind);
  h = hashInt(h, fps);
  h = hashBool(h, loop);
  h = hashInt(h, durationFrames);

  // Base object transform
  const t = obj.transform;
  h = hashInt(h, t.position.x);
  h = hashInt(h, t.position.y);
  h = hashInt(h, t.position.z);
  h = hashInt(h, t.rotation.x);
  h = hashInt(h, t.rotation.y);
  h = hashInt(h, t.rotation.z);
  h = hashInt(h, t.scale.x);
  h = hashInt(h, t.scale.y);
  h = hashInt(h, t.scale.z);

  // Proportions
  if (obj.proportions) {
    const pKeys = Object.keys(obj.proportions).sort() as Array<keyof typeof obj.proportions>;
    for (let i = 0; i < pKeys.length; i++) {
      const val = obj.proportions[pKeys[i]];
      if (typeof val === 'number') h = hashInt(h, val);
    }
  }

  // Manual bone poses
  h = hashBoneMap(h, obj.bonePoses);

  // IK targets
  if (obj.ikTargets) {
    const ikKeys = Object.keys(obj.ikTargets).sort() as IKChainId[];
    h = hashInt(h, ikKeys.length);
    for (let i = 0; i < ikKeys.length; i++) {
      const cfg = obj.ikTargets[ikKeys[i]];
      if (!cfg) continue;
      h = hashStr(h, ikKeys[i]);
      h = hashBool(h, cfg.enabled);
      h = hashInt(h, cfg.target.x);
      h = hashInt(h, cfg.target.y);
      h = hashInt(h, cfg.target.z);
      if (cfg.poleOffset) {
        h = hashInt(h, cfg.poleOffset.x);
        h = hashInt(h, cfg.poleOffset.y);
        h = hashInt(h, cfg.poleOffset.z);
      }
    }
  }

  // Secondary motion config
  const sm = obj.secondaryMotionConfig;
  if (sm) {
    h = hashBool(h, sm.enabled);
    h = hashBool(h, sm.balanceEnabled);
    h = hashInt(h, sm.balanceStrength);
    h = hashBool(h, sm.groundingEnabled);
    h = hashInt(h, sm.groundingStrength);
    h = hashBool(h, sm.gravityEnabled);
    h = hashInt(h, sm.gravityStrength);
    h = hashBool(h, sm.inertiaEnabled);
    h = hashInt(h, sm.inertiaStrength);
    h = hashBool(h, sm.secondaryEnabled);
    h = hashInt(h, sm.secondaryStrength);
    h = hashBool(h, sm.fingerRelaxEnabled);
    h = hashInt(h, sm.fingerRelaxStrength);
    if (sm.regionWeights) {
      h = hashInt(h, sm.regionWeights.torso);
      h = hashInt(h, sm.regionWeights.head);
      h = hashInt(h, sm.regionWeights.shoulders);
      h = hashInt(h, sm.regionWeights.arms);
      h = hashInt(h, sm.regionWeights.hands);
    }
  }

  // Physics config
  const ph = obj.physicsConfig;
  if (ph) {
    h = hashBool(h, ph.enabled);
    h = hashBool(h, ph.collisionEnabled);
    h = hashBool(h, ph.jointLimitsEnabled);
    h = hashBool(h, ph.selfCollisionEnabled);
    h = hashBool(h, ph.fingerCollisionEnabled);
    h = hashInt(h, ph.strength);
  }

  // Active blend preview vs clip layers
  if (blendPreview?.active && isSelected && obj.kind === 'humanoid') {
    h = hashInt(h, 777);
    h = hashStr(h, blendPreview.clipA);
    h = hashStr(h, blendPreview.clipB);
    h = hashInt(h, blendPreview.weight);
    h = hashClipAsset(h, allClips.find((c) => c.id === blendPreview.clipA));
    h = hashClipAsset(h, allClips.find((c) => c.id === blendPreview.clipB));
  } else if (obj.clipLayers && obj.clipLayers.length > 0) {
    h = hashInt(h, obj.clipLayers.length);
    for (let i = 0; i < obj.clipLayers.length; i++) {
      const l = obj.clipLayers[i];
      h = hashStr(h, l.id);
      h = hashStr(h, l.clipId);
      h = hashInt(h, l.startFrame);
      h = hashInt(h, l.durationFrames);
      h = hashInt(h, l.speed);
      h = hashInt(h, l.blendInFrames);
      h = hashInt(h, l.blendOutFrames);
      h = hashInt(h, l.weight);
      h = hashBool(h, l.loop);
      h = hashBool(h, l.muted);
      h = hashClipAsset(h, allClips.find((c) => c.id === l.clipId));
    }
  }

  // Track mute flag + keyframes (transforms + bone poses)
  h = hashBool(h, track?.muted);
  if (track && !track.muted && track.keyframes.length > 0) {
    h = hashInt(h, track.keyframes.length);
    for (let i = 0; i < track.keyframes.length; i++) {
      const kf = track.keyframes[i];
      h = hashInt(h, kf.frame);
      h = hashStr(h, kf.interpolation);
      h = hashInt(h, kf.transform.position.x);
      h = hashInt(h, kf.transform.position.y);
      h = hashInt(h, kf.transform.position.z);
      h = hashInt(h, kf.transform.rotation.x);
      h = hashInt(h, kf.transform.rotation.y);
      h = hashInt(h, kf.transform.rotation.z);
      h = hashInt(h, kf.transform.scale.x);
      h = hashInt(h, kf.transform.scale.y);
      h = hashInt(h, kf.transform.scale.z);
      h = hashBoneMap(h, kf.bonePoses);
    }
  }

  return h | 0;
}

// --- Internal rig helpers shared across every step ---

function applyRootTransform(root: THREE.Object3D, transform: TransformData): void {
  root.position.set(transform.position.x, transform.position.y, transform.position.z);
  root.rotation.set(
    transform.rotation.x * DEG_TO_RAD,
    transform.rotation.y * DEG_TO_RAD,
    transform.rotation.z * DEG_TO_RAD,
    'XYZ',
  );
  root.scale.set(
    Math.max(0.01, transform.scale.x),
    Math.max(0.01, transform.scale.y),
    Math.max(0.01, transform.scale.z),
  );
}

function resetBonesToRest(rig: InspectedRig): void {
  for (const [name, rest] of rig.restPoseMap.entries()) {
    const bone = rig.boneMap.get(name);
    if (!bone) continue;
    bone.position.copy(rest.position);
    bone.quaternion.copy(rest.quaternion);
    bone.rotation.order = 'XYZ';
  }
}

function applyBonePoseToRig(
  rig: InspectedRig,
  boneName: string,
  pose: BoneTransformData,
): void {
  const bone = rig.boneMap.get(boneName);
  const info = rig.info.bones.find((b) => b.name === boneName);
  if (!bone || !info) return;
  bone.rotation.order = 'XYZ';
  bone.rotation.set(
    pose.rotation.x * DEG_TO_RAD,
    pose.rotation.y * DEG_TO_RAD,
    pose.rotation.z * DEG_TO_RAD,
  );
  if (pose.position && (info.canTranslate || rig.info.kind === 'gltf_skeleton')) {
    bone.position.set(pose.position.x, pose.position.y, pose.position.z);
  }
}

function applyAuthoredLayersToRig(
  root: THREE.Object3D,
  rig: InspectedRig,
  obj: SceneObjectData,
  animatedBones: Record<string, BoneTransformData> | null,
): 'rest' | 'manual' | 'ik' | 'clip' {
  resetBonesToRest(rig);
  let poseSource: 'rest' | 'manual' | 'ik' | 'clip' = 'rest';

  // Layer 1: Manual resting bone poses
  if (obj.bonePoses && Object.keys(obj.bonePoses).length > 0) {
    for (const [boneName, pose] of Object.entries(obj.bonePoses)) {
      applyBonePoseToRig(rig, boneName, pose);
    }
    poseSource = 'manual';
  }

  // Layer 2: Analytical 2-bone IK targets (procedural humanoid only)
  if (rig.info.kind === 'humanoid_procedural' && obj.ikTargets) {
    root.updateMatrixWorld(true);
    let anyIK = false;
    for (const [chainId, cfg] of Object.entries(obj.ikTargets) as Array<
      [IKChainId, IKTargetData | undefined]
    >) {
      if (cfg?.enabled) {
        solveChainOnRig(root, rig, chainId, cfg, false);
        anyIK = true;
      }
    }
    if (anyIK) poseSource = 'ik';
  }

  // Layer 3: Timeline / blended clip bone poses
  if (animatedBones && Object.keys(animatedBones).length > 0) {
    for (const [boneName, pose] of Object.entries(animatedBones)) {
      applyBonePoseToRig(rig, boneName, pose);
    }
    poseSource = 'clip';
  }

  return poseSource;
}

function applyFaceAndMorphsForObject(
  root: THREE.Object3D,
  rig: InspectedRig,
  obj: SceneObjectData,
  facePose: FacePoseData | null,
  morphWeights: Record<string, number> | null,
): void {
  let resolvedFace = facePose ?? obj.facePose ?? null;
  const gaze = obj.gazeTarget;
  if (gaze && gaze.enabled) {
    root.updateMatrixWorld(true);
    const headBone = rig.boneMap.get('Head') ?? rig.boneMap.get('head');
    if (headBone) {
      headBone.getWorldPosition(_headWorldPos);
      headBone.getWorldQuaternion(_headWorldQuat);
    } else {
      root.getWorldPosition(_headWorldPos);
      _headWorldPos.y += 1.45;
      root.getWorldQuaternion(_headWorldQuat);
    }
    const gazeLook = computeGazeLookForTarget(
      { x: _headWorldPos.x, y: _headWorldPos.y, z: _headWorldPos.z },
      _headWorldQuat,
      gaze.target,
      {
        layout: root.userData.faceLayout as ResolvedFaceLayout | undefined,
        headScale: obj.proportions?.headScale ?? 1,
      },
    );
    resolvedFace = composeFinalFacePose({
      basePose: resolvedFace ?? createDefaultFacePose(),
      gazeLook,
      gazeBlend: gaze.blend ?? 1,
    });
  }

  if (obj.kind === 'humanoid') {
    applyFacePoseToHumanoid(root, resolvedFace ?? createDefaultFacePose());
  } else if (obj.kind === 'gltf' && resolvedFace && rig.info.facialMorphSummary) {
    applyMappedFaceToGLTF(root, resolvedFace, rig.info.facialMorphSummary);
  }

  const morphs = morphWeights ?? obj.morphWeights;
  if (morphs && Object.keys(morphs).length > 0) {
    applyMorphWeightsToObject(root, morphs);
  }
}

function saveCheckpoint(
  cache: CharacterEvaluationCache,
  step: number,
  state: SecondaryMotionState,
): void {
  const cps = cache.checkpoints;
  for (let i = 0; i < cps.length; i++) {
    if (cps[i].step === step) {
      copySecondaryMotionState(cps[i].state, state);
      return;
    }
  }
  if (cps.length < DETERMINISTIC_MAX_CHECKPOINTS) {
    const slotState = createSecondaryMotionState();
    copySecondaryMotionState(slotState, state);
    cps.push({ step, state: slotState });
    cps.sort((a, b) => a.step - b.step);
  } else {
    // Reuse oldest checkpoint slot (prefer keeping step 0 when possible)
    const replaceIdx = cps[0].step === 0 && cps.length > 1 ? 1 : 0;
    copySecondaryMotionState(cps[replaceIdx].state, state);
    cps[replaceIdx].step = step;
    cps.sort((a, b) => a.step - b.step);
  }
}

function findNearestCheckpoint(
  cache: CharacterEvaluationCache,
  targetStep: number,
): EvaluationCheckpoint | null {
  const cps = cache.checkpoints;
  let best: EvaluationCheckpoint | null = null;
  for (let i = 0; i < cps.length; i++) {
    const cp = cps[i];
    if (cp.step <= targetStep) {
      best = cp;
    } else {
      break;
    }
  }
  return best;
}

/**
 * Authoritative deterministic frame evaluator for a procedural humanoid character.
 *
 * Executes the exact same 7-stage pipeline for playback, scrubbing, seeking,
 * keyframe preview, and future video export:
 *   0. Rest pose reset
 *   1. Manual bone poses
 *   2. Analytical 2-bone IK
 *   3. Timeline tracks, clip layers & blend preview
 *   4A. Stage A balance weight-shift & analytical grounding
 *   4B. Stage B gravity, inertia & secondary motion on a fixed 1/60s lattice
 *   5. V0.8 collision & joint-limit solver (final authority)
 *   6. Facial animation, phoneme lip-sync, gaze tracking & morph weights
 *
 * Guarantees bit-exact identical poses regardless of frame evaluation order,
 * monitor refresh rate, forward/backward seeks, or repeated evaluations.
 */
export function evaluateProceduralCharacterPose(
  root: THREE.Group,
  rig: InspectedRig,
  obj: SceneObjectData,
  track: AnimationTrack | undefined,
  physicsProfile: CharacterPhysicsProfile,
  physicsState: PhysicsSolverState,
  secondaryProfile: SecondaryMotionProfile | null,
  secondaryState: SecondaryMotionState | null,
  cache: CharacterEvaluationCache,
  options: ProceduralEvalOptions,
): ProceduralEvalResult {
  const safeFps = Math.max(1, options.fps);
  const timeSec = options.frame / safeFps;
  const targetStep = timeToLatticeStep(timeSec);
  const isSelected = Boolean(options.isSelected);
  const isDirect = Boolean(options.isDirectManipulation);

  const targetEval =
    options.preEvaluatedFrame ??
    evaluateObjectAtFrame(
      obj,
      track,
      options.allClips,
      options.frame,
      safeFps,
      options.blendPreview,
      isSelected,
      options.objectIndex,
      options.durationFrames,
    );

  const smSettings = obj.secondaryMotionConfig;
  const smEnabled = Boolean(smSettings?.enabled && secondaryProfile && secondaryState);
  let substepsRun = 0;
  let usedCheckpoint = false;
  let usedWindowFallback = false;

  if (smEnabled && secondaryProfile && secondaryState) {
    const resolved = resolveSecondaryMotionSettings(smSettings);

    if (isDirect) {
      // Direct gizmo/slider drag: skip lateral balance shifts and keep dynamics gently damped
      applyRootTransform(root, targetEval.transform);
      const poseSource = applyAuthoredLayersToRig(root, rig, obj, targetEval.bonePoses);
      const resolveBaseGroundY = (sampleFrame: number, sample?: EvaluatedObjectFrame): number => {
        if (options.groundY !== undefined) return options.groundY;
        if (sample?.baseGroundY !== undefined) return sample.baseGroundY;
        const activeTrack = track?.muted ? undefined : track;
        return (evaluateTrackAtFrame(activeTrack, sampleFrame) ?? obj.transform).position.y;
      };
      const groundY = resolveBaseGroundY(options.frame, targetEval);
      applyBalanceAndGrounding(root, rig, secondaryProfile, resolved, secondaryState, 0.0, groundY);
      solveSecondaryMotionAtTime(
        root,
        rig,
        secondaryProfile,
        {
          ...resolved,
          inertiaEnabled: false,
          secondaryEnabled: false,
          fingerRelaxEnabled: false,
          gravityStrength: resolved.gravityStrength * 0.25,
        },
        secondaryState,
        {
          timeSec,
          mode: 'reset',
          applyToBones: true,
        },
      );
      const physicsResult = solveCharacterConstraints(
        root,
        rig,
        physicsProfile,
        obj.physicsConfig,
        physicsState,
        { timestampSec: timeSec },
      );
      if (options.applyFaceAndMorphs !== false) {
        applyFaceAndMorphsForObject(root, rig, obj, targetEval.facePose, targetEval.morphWeights);
      }
      root.updateMatrixWorld(true);
      options.onPoseSource?.(poseSource);
      return {
        evaluated: targetEval,
        poseSource,
        step: targetStep,
        substepsRun: 1,
        usedCheckpoint: false,
        physicsResult,
      };
    }

    // Check structural signature to invalidate stale checkpoints after any edit
    const sig = computeObjectEvaluationSignature(
      obj,
      track,
      options.allClips,
      safeFps,
      options.blendPreview,
      isSelected,
      options.loop,
      options.durationFrames,
    );
    if (cache.signature !== sig) {
      cache.signature = sig;
      cache.hasState = false;
      cache.lastStep = -1;
      cache.lastTimeSec = Number.NaN;
      cache.checkpoints.length = 0;
      resetSecondaryMotionState(secondaryState);
    }

    // Determine exact deterministic starting lattice step
    let startStep = 0;
    let needSimulate = true;

    if (cache.hasState && cache.lastStep === targetStep) {
      // Exact lattice hit (repeated evaluation or sub-lattice RAF tick): 0 substeps!
      needSimulate = false;
    } else if (
      cache.hasState &&
      targetStep > cache.lastStep &&
      targetStep - cache.lastStep <= DETERMINISTIC_MAX_EXACT_STEPS
    ) {
      // Forward continuation on exact lattice (0–1 substeps during smooth playback)
      startStep = cache.lastStep + 1;
    } else {
      const cp = findNearestCheckpoint(cache, targetStep);
      if (cp && targetStep - cp.step <= DETERMINISTIC_MAX_EXACT_STEPS) {
        copySecondaryMotionState(secondaryState, cp.state);
        usedCheckpoint = true;
        if (cp.step === targetStep) {
          needSimulate = false;
        } else {
          startStep = cp.step + 1;
        }
      } else if (targetStep <= DETERMINISTIC_MAX_EXACT_STEPS) {
        resetSecondaryMotionState(secondaryState);
        startStep = 0;
      } else {
        // Very long timelines (> 6.0s) without a nearby checkpoint use a fixed aligned window
        resetSecondaryMotionState(secondaryState);
        startStep = Math.max(0, targetStep - DETERMINISTIC_WINDOW_STEPS);
        usedWindowFallback = true;
      }
    }

    if (needSimulate) {
      for (let s = startStep; s <= targetStep; s++) {
        const latticeT = s * DETERMINISTIC_FIXED_STEP_SEC;
        const latticeFrame = normalizeTimelineFrame(
          latticeT * safeFps,
          options.durationFrames,
          options.loop,
        );
        const sampleEval = evaluateObjectAtFrame(
          obj,
          track,
          options.allClips,
          latticeFrame,
          safeFps,
          options.blendPreview,
          isSelected,
          options.objectIndex,
          options.durationFrames,
        );
        applyRootTransform(root, sampleEval.transform);
        applyAuthoredLayersToRig(root, rig, obj, sampleEval.bonePoses);
        const sampleGroundY =
          options.groundY !== undefined
            ? options.groundY
            : (sampleEval.baseGroundY ?? obj.transform.position.y);
        applyBalanceAndGrounding(
          root,
          rig,
          secondaryProfile,
          resolved,
          secondaryState,
          1.0,
          sampleGroundY,
        );
        solveSecondaryMotionAtTime(root, rig, secondaryProfile, resolved, secondaryState, {
          timeSec: latticeT,
          mode: 'step',
          applyToBones: false,
        });
        substepsRun++;

        if (s === 0 || s % DETERMINISTIC_CHECKPOINT_INTERVAL === 0) {
          saveCheckpoint(cache, s, secondaryState);
        }
      }
    }

    cache.hasState = true;
    cache.lastStep = targetStep;
    cache.lastTimeSec = timeSec;
    cache.lastSubstepsRun = substepsRun;
    cache.lastUsedCheckpoint = usedCheckpoint;
    cache.lastUsedWindowFallback = usedWindowFallback;

    // Now render the exact requested frame with the deterministic lattice spring offsets
    applyRootTransform(root, targetEval.transform);
    const poseSource = applyAuthoredLayersToRig(root, rig, obj, targetEval.bonePoses);
    const groundY =
      options.groundY !== undefined
        ? options.groundY
        : targetEval.baseGroundY !== undefined
          ? targetEval.baseGroundY
          : (evaluateTrackAtFrame(track?.muted ? undefined : track, options.frame) ?? obj.transform)
              .position.y;
    applyBalanceAndGrounding(root, rig, secondaryProfile, resolved, secondaryState, 1.0, groundY);
    applySecondaryMotionOffsets(root, rig, secondaryState);

    // Step 5: V0.8 collision & joint-limit solver ALWAYS runs last as final authority
    const physicsResult = solveCharacterConstraints(
      root,
      rig,
      physicsProfile,
      obj.physicsConfig,
      physicsState,
      { timestampSec: timeSec },
    );

    // Step 6: Facial animation, gaze tracking (uses final post-physics Head), and morphs
    if (options.applyFaceAndMorphs !== false) {
      applyFaceAndMorphsForObject(root, rig, obj, targetEval.facePose, targetEval.morphWeights);
    }
    root.updateMatrixWorld(true);
    options.onPoseSource?.(poseSource);

    return {
      evaluated: targetEval,
      poseSource,
      step: targetStep,
      substepsRun,
      usedCheckpoint,
      physicsResult,
    };
  }

  // Secondary motion disabled: stateless single-pass deterministic evaluation
  if (secondaryState && (secondaryState.initialized || secondaryState.hasAppliedAtCurrentTime)) {
    resetSecondaryMotionState(secondaryState);
  }
  invalidateCharacterEvaluationCache(cache);

  applyRootTransform(root, targetEval.transform);
  const poseSource = applyAuthoredLayersToRig(root, rig, obj, targetEval.bonePoses);
  const physicsResult = solveCharacterConstraints(
    root,
    rig,
    physicsProfile,
    obj.physicsConfig,
    physicsState,
    { timestampSec: timeSec },
  );
  if (options.applyFaceAndMorphs !== false) {
    applyFaceAndMorphsForObject(root, rig, obj, targetEval.facePose, targetEval.morphWeights);
  }
  root.updateMatrixWorld(true);
  options.onPoseSource?.(poseSource);

  return {
    evaluated: targetEval,
    poseSource,
    step: targetStep,
    substepsRun: 0,
    usedCheckpoint: false,
    physicsResult,
  };
}
