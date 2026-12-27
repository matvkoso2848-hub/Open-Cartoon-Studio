import type { CharacterProportions } from '../engine/characterProportions';
import type { CharacterAppearance } from '../engine/characterAppearance';
import type { CharacterFace } from '../engine/characterFace';
export type { CharacterProportions, CharacterAppearance, CharacterFace };

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface TransformData {
  position: Vec3;
  /** Stored in degrees in project state for intuitive UI & JSON readability; converted to radians in Three.js */
  rotation: Vec3;
  scale: Vec3;
}

/** Local transform override for a single bone relative to its parent bone. */
export interface BoneTransformData {
  /** Degrees (Euler XYZ) */
  rotation: Vec3;
  /** Optional local position override (used for Root, Hips, or top-level GLTF joints) */
  position?: Vec3;
}

export interface BoneInfo {
  name: string;
  parentName: string | null;
  depth: number;
  canTranslate: boolean;
  restPosition: Vec3;
  restRotation: Vec3;
  childCount: number;
}

export type IKChainId = 'leftArm' | 'rightArm' | 'leftLeg' | 'rightLeg';

export interface IKTargetData {
  enabled: boolean;
  /** Target position in character root local space */
  target: Vec3;
  /** Optional pole hint offset in character root local space */
  poleOffset?: Vec3;
}

export type HandGestureId =
  | 'relaxed'
  | 'open'
  | 'fist'
  | 'point'
  | 'wave'
  | 'thumbsUp'
  | 'victory'
  | 'pinch';

export type FaceExpressionId =
  | 'neutral'
  | 'happy'
  | 'sad'
  | 'angry'
  | 'fear'
  | 'surprise'
  | 'disgust'
  | 'confusion'
  | 'excitement'
  | 'sleepy'
  | 'pain'
  | 'wink';

export type PhonemeId =
  | 'rest'
  | 'A'
  | 'E'
  | 'I'
  | 'O'
  | 'U'
  | 'M'
  | 'B'
  | 'P'
  | 'F'
  | 'V'
  | 'L'
  | 'S'
  | 'W'
  | 'TH'
  | 'SH';

/**
 * Advanced procedural facial animation parameters (V0.4).
 * New V0.4 fields are optional on raw/legacy JSON and populated cleanly by sanitize/upgrade helpers.
 */
export interface FacePoseData {
  // Linked / primary eye gaze (retained for V0.3 compatibility)
  eyeLookX: number; // -1 (left) to +1 (right)
  eyeLookY: number; // -1 (down) to +1 (up)
  // Independent left/right eye gaze (V0.4)
  eyeLeftLookX?: number;
  eyeLeftLookY?: number;
  eyeRightLookX?: number;
  eyeRightLookY?: number;
  // Eyelids & expression openness
  blinkLeft: number; // 0 (open) to 1 (closed)
  blinkRight: number; // 0 (open) to 1 (closed)
  eyeSquintLeft?: number; // 0 to 1 (lower lid rises, subtle upper lid press)
  eyeSquintRight?: number; // 0 to 1
  eyeWidenLeft?: number; // 0 to 1 (wide surprised/fearful eyes)
  eyeWidenRight?: number; // 0 to 1
  // Eyebrows: height, tilt rotation, horizontal furrow/spread
  browLeftRaise: number; // -1 (down) to +1 (up)
  browRightRaise: number; // -1 (down) to +1 (up)
  browLeftTilt: number; // -1 (worried/up outer) to +1 (angry/down inner)
  browRightTilt: number; // -1 to +1
  browLeftX?: number; // -1 (furrow inward) to +1 (spread outward)
  browRightX?: number; // -1 (furrow inward) to +1 (spread outward)
  // Jaw, lips, mouth corners, cheeks
  mouthOpen: number; // 0 (closed) to 1 (open)
  jawOpen?: number; // 0 (closed) to 1 (rotated jaw hinge)
  mouthSmile: number; // -1 (frown) to +1 (smile)
  mouthWidth: number; // -1 (narrow) to +1 (wide)
  upperLipRaise?: number; // -1 (pressed down) to +1 (snarl/raised)
  lowerLipDrop?: number; // 0 (rest) to 1 (lowered exposing teeth)
  lipStretch?: number; // 0 to 1 (wide horizontal stretch e.g. E/I/fear)
  lipPucker?: number; // 0 to 1 (rounded forward push e.g. O/U/W)
  mouthCornerLeft?: number; // -1 (frown) to +1 (smile) offset for asymmetry
  mouthCornerRight?: number; // -1 (frown) to +1 (smile) offset for asymmetry
  cheekPuffLeft?: number; // -1 (hollow) to +1 (raised/puffed)
  cheekPuffRight?: number; // -1 (hollow) to +1 (raised/puffed)
}

export interface GazeTargetData {
  enabled: boolean;
  /** World-space position the character's eyes track toward */
  target: Vec3;
  /** Blend strength 0..1 between manual eye look and target gaze */
  blend?: number;
}

export interface ProceduralFaceSettings {
  enabled: boolean;
  autoBlink: boolean;
  blinkIntervalSec: number; // e.g. 2.0 .. 7.0
  blinkDurationSec: number; // e.g. 0.08 .. 0.35
  eyeSaccades: boolean;
  saccadeAmount: number; // 0 .. 1
  microExpression: boolean;
  microAmount: number; // 0 .. 1
  asymmetry: boolean;
  asymmetryAmount: number; // 0 .. 1
}

export interface PhonemeKeyframe {
  id: string;
  frame: number;
  phoneme: PhonemeId;
  durationFrames: number;
  intensity: number; // 0 .. 1
}

export interface FacialClipKeyframe {
  frame: number;
  interpolation: InterpolationMode;
  facePose: FacePoseData;
  expressionName?: string;
}

export interface FacialClipAsset {
  id: string;
  name: string;
  durationFrames: number;
  fps: number;
  isBuiltIn: boolean;
  keyframes: FacialClipKeyframe[];
  phonemes?: PhonemeKeyframe[];
}

export type MorphTargetCategory =
  | 'blink'
  | 'eyeGaze'
  | 'squint'
  | 'brows'
  | 'jaw'
  | 'smile'
  | 'frown'
  | 'lips'
  | 'cheeks'
  | 'viseme'
  | 'other';

export interface MorphTargetInfo {
  name: string;
  meshCount: number;
  category?: MorphTargetCategory;
}

export interface DetectedFacialMorphSummary {
  totalMorphs: number;
  supportedFeatures: {
    blink: boolean;
    eyeGaze: boolean;
    squint: boolean;
    brows: boolean;
    jaw: boolean;
    smile: boolean;
    frown: boolean;
    lips: boolean;
    cheeks: boolean;
    visemes: boolean;
  };
  /** Mapped logical control -> actual morph target names found on the model */
  mappings: Record<string, string[]>;
  convention: 'ARKit' | 'VRM/VRoid' | 'Viseme/RPM' | 'Custom' | 'None';
}

export interface AnimationClipKeyframe {
  /** Frame relative to clip start (0 .. durationFrames) */
  frame: number;
  interpolation: InterpolationMode;
  bonePoses?: Record<string, BoneTransformData>;
  rootOffset?: {
    position?: Vec3;
    rotation?: Vec3;
  };
  facePose?: FacePoseData;
}

export type AnimationClipCategory =
  | 'locomotion'
  | 'idle'
  | 'action'
  | 'social'
  | 'posture'
  | 'custom';

export interface AnimationClipAsset {
  id: string;
  name: string;
  category: AnimationClipCategory;
  durationFrames: number;
  fps: number;
  loop: boolean;
  isBuiltIn: boolean;
  keyframes: AnimationClipKeyframe[];
  /** Optional exact parabolic vertical trajectory (constant negative gravity) for airborne jump phases. */
  ballisticArc?: {
    startFrame: number;
    endFrame: number;
    apexY: number;
    /** Optional takeoff vertical offset at startFrame (linearly ramped to endY; zero 2nd derivative). */
    startY?: number;
    /** Optional touchdown vertical offset at endFrame. */
    endY?: number;
  };
}

export interface AnimationClipInstance {
  id: string;
  clipId: string;
  startFrame: number;
  durationFrames: number;
  blendInFrames: number;
  blendOutFrames: number;
  weight: number;
  speed: number;
  loop: boolean;
  muted?: boolean;
}

export type ActiveRigGizmoTarget =
  | { kind: 'object' }
  | { kind: 'bone'; boneName: string }
  | { kind: 'ikTarget'; chainId: IKChainId }
  | { kind: 'ikPole'; chainId: IKChainId }
  | { kind: 'gazeTarget' };

export type InspectorTab = 'object' | 'rig' | 'face' | 'animation';

export interface RigInfo {
  kind: 'humanoid_procedural' | 'gltf_skeleton';
  boneCount: number;
  bones: BoneInfo[];
  hasSkinning?: boolean;
  fingerBoneCount?: number;
  morphTargets?: MorphTargetInfo[];
  facialMorphSummary?: DetectedFacialMorphSummary;
}

export type SceneObjectKind = 'humanoid' | 'box' | 'sphere' | 'cylinder' | 'gltf';

export type PrimitiveKind = 'box' | 'sphere' | 'cylinder';

export type TransformMode = 'select' | 'translate' | 'rotate' | 'scale';

export type TransformSpace = 'local' | 'world';

export type CameraPreset = 'perspective' | 'front' | 'side' | 'top';

export type InterpolationMode = 'linear' | 'smooth' | 'step' | 'spline';

export interface ModelMetadata {
  fileName: string;
  format: 'glb' | 'gltf';
  fileSizeBytes: number;
  meshCount: number;
  materialCount: number;
  vertexCount: number;
  triangleCount: number;
  bounds: Vec3;
  embeddedAnimations: string[];
  /** Embedded clip names and durations in seconds (P0 GLB animation support) */
  embeddedClipInfos?: EmbeddedClipInfo[];
  assetGenerator?: string;
  boneCount?: number;
  hasSkeleton?: boolean;
  hasSkinning?: boolean;
  morphTargetCount?: number;
}

export interface EmbeddedClipInfo {
  name: string;
  duration: number;
}

export type EmbeddedPlaybackStatus = 'stopped' | 'playing' | 'paused';

export interface EmbeddedPlaybackState {
  status: EmbeddedPlaybackStatus;
  clipName: string | null;
  timeSec: number;
  durationSec: number;
  speed: number;
  loop: boolean;
}

export interface SceneObjectData {
  id: string;
  name: string;
  kind: SceneObjectKind;
  visible: boolean;
  locked?: boolean;
  transform: TransformData;
  /** Base tint color for procedural shapes and humanoid jacket */
  color: string;
  /** Optional asset reference key stored in IndexedDB `assets` store for imported GLB/GLTF models */
  assetId?: string;
  /** Optional metadata captured at import time for GLB/GLTF models */
  modelMeta?: ModelMetadata;
  /** Selected embedded animation clip name for GLTF playback */
  activeClipName?: string | null;
  playEmbeddedClip?: boolean;
  /** Optional playback speed multiplier for embedded GLTF clips */
  embeddedClipSpeed?: number;
  /** Optional loop toggle for embedded GLTF clips (defaults to true) */
  embeddedClipLoop?: boolean;
  /** Whether the 3D skeleton overlay is shown for this rigged character */
  showSkeleton?: boolean;
  /** Resting / manually posed local bone transforms (Version 0.2+) */
  bonePoses?: Record<string, BoneTransformData>;
  /** Optional analytical 2-bone IK targets & pole hints (Version 0.2+) */
  ikTargets?: Partial<Record<IKChainId, IKTargetData>>;
  /** Procedural facial animation pose (Version 0.3 / 0.4) */
  facePose?: FacePoseData;
  /** GLTF / procedural morph target weights by morph name (Version 0.3 / 0.4) */
  morphWeights?: Record<string, number>;
  /** Reusable clip layer sequence with crossfade blending (Version 0.3+) */
  clipLayers?: AnimationClipInstance[];
  /** World-space eye gaze tracking target (Version 0.4) */
  gazeTarget?: GazeTargetData;
  /** Procedural living facial motion settings (Version 0.4) */
  faceSettings?: ProceduralFaceSettings;
  /** Dialogue / phoneme lip-sync timeline events (Version 0.4) */
  phonemeTrack?: PhonemeKeyframe[];
  /** Adjustable procedural humanoid body proportions (Version 0.5) */
  proportions?: CharacterProportions;
  /** Optional versioned procedural humanoid colour customization (V1.2 Phase 1) */
  appearance?: CharacterAppearance;
  /** Optional versioned procedural humanoid facial structure offsets (V1.2 Phase 2A) */
  face?: CharacterFace;
  /** Optional per-character physics & collision solver settings (Version 0.8 Stage C) */
  physicsConfig?: CharacterPhysicsSettings;
  /** Optional opt-in secondary motion, balance & grounding settings (Version 0.9 Stage C) */
  secondaryMotionConfig?: SecondaryMotionSettings;
}

export interface CharacterPhysicsSettings {
  enabled: boolean;
  collisionEnabled: boolean;
  jointLimitsEnabled: boolean;
  selfCollisionEnabled: boolean;
  fingerCollisionEnabled: boolean;
  strength: number;
}

export type SecondaryMotionPresetId = 'off' | 'subtle' | 'natural' | 'cartoony';

export interface SecondaryMotionRegionSettings {
  torso: number;
  head: number;
  shoulders: number;
  arms: number;
  hands: number;
}

export interface SecondaryMotionSettings {
  enabled: boolean;
  balanceEnabled: boolean;
  balanceStrength: number;
  groundingEnabled: boolean;
  groundingStrength: number;
  gravityEnabled: boolean;
  gravityStrength: number;
  inertiaEnabled: boolean;
  inertiaStrength: number;
  secondaryEnabled: boolean;
  secondaryStrength: number;
  fingerRelaxEnabled: boolean;
  fingerRelaxStrength: number;
  regionWeights: SecondaryMotionRegionSettings;
}

/**
 * Modular keyframe structure (backward-compatible with Version 0.1, 0.2 and 0.3).
 * `transform` animates the object root; `bonePoses` animates individual skeleton bones;
 * `facePose` animates full facial expressions; `eyePose` / `mouthPose` allow independent
 * facial sub-tracks; `morphWeights` animates GLTF/mesh morph targets.
 */
export interface Keyframe {
  frame: number;
  transform: TransformData;
  interpolation: InterpolationMode;
  bonePoses?: Record<string, BoneTransformData>;
  rigPose?: Record<string, Vec3>;
  facePose?: FacePoseData;
  eyePose?: Partial<FacePoseData>;
  mouthPose?: Partial<FacePoseData>;
  expressionName?: string;
  morphWeights?: Record<string, number>;
}

export interface AnimationTrack {
  objectId: string;
  /** Channel type reserved for future modular rig/face animation expansion */
  channel: 'transform' | 'skeleton' | 'morph';
  keyframes: Keyframe[];
  /** When true, manual track keyframes are preserved but do not override clip layers or rest pose. */
  muted?: boolean;
}

export interface TimelineConfig {
  duration: number;
  fps: number;
  loop: boolean;
  defaultInterpolation: InterpolationMode;
}

export interface StudioProject {
  id: string;
  schemaVersion: number;
  name: string;
  createdAt: string;
  updatedAt: string;
  objects: SceneObjectData[];
  tracks: Record<string, AnimationTrack>;
  timeline: TimelineConfig;
  /** User-created reusable body animation clips saved with the project (Version 0.3) */
  customClips?: AnimationClipAsset[];
  /** User-created reusable facial animation / lip-sync clips (Version 0.4) */
  customFaceClips?: FacialClipAsset[];
}

export interface ProjectSummary {
  id: string;
  name: string;
  updatedAt: string;
  objectCount: number;
  keyframeCount: number;
  duration: number;
  fps: number;
  schemaVersion?: number;
}

export interface StoredAssetRecord {
  id: string;
  fileName: string;
  mimeType: string;
  data: ArrayBuffer;
  createdAt: string;
}

export interface ToastMessage {
  id: number;
  kind: 'success' | 'error' | 'info';
  message: string;
}

export type MobilePanelTab = 'viewport' | 'scene' | 'properties' | 'timeline';

export function cloneVec3(v: Vec3): Vec3 {
  return { x: v.x, y: v.y, z: v.z };
}

export function cloneTransform(t: TransformData): TransformData {
  return {
    position: cloneVec3(t.position),
    rotation: cloneVec3(t.rotation),
    scale: cloneVec3(t.scale),
  };
}

export function cloneBoneTransform(bt: BoneTransformData): BoneTransformData {
  return {
    rotation: cloneVec3(bt.rotation),
    ...(bt.position ? { position: cloneVec3(bt.position) } : {}),
  };
}

export function cloneBonePoses(
  poses: Record<string, BoneTransformData> | undefined,
): Record<string, BoneTransformData> | undefined {
  if (!poses) return undefined;
  const out: Record<string, BoneTransformData> = {};
  for (const [k, v] of Object.entries(poses)) {
    out[k] = cloneBoneTransform(v);
  }
  return out;
}

export function createIdentityTransform(): TransformData {
  return {
    position: { x: 0, y: 0, z: 0 },
    rotation: { x: 0, y: 0, z: 0 },
    scale: { x: 1, y: 1, z: 1 },
  };
}

export function roundNum(value: number, precision = 3): number {
  const factor = Math.pow(10, precision);
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function createId(prefix = 'obj'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export const CURRENT_SCHEMA_VERSION = 6;

const LEGACY_SAMPLE_WAVE_KEYFRAMES: readonly Keyframe[] = [
  {
    frame: 0,
    interpolation: 'smooth',
    transform: {
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
    },
    bonePoses: {
      Spine: { rotation: { x: 0, y: 0, z: 0 } },
      Head: { rotation: { x: 0, y: -6, z: 0 } },
      RightUpperArm: { rotation: { x: 2, y: 0, z: -14 } },
      RightForearm: { rotation: { x: -12, y: 0, z: 0 } },
      RightHand: { rotation: { x: 0, y: 0, z: 0 } },
    },
  },
  {
    frame: 24,
    interpolation: 'smooth',
    transform: {
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: -8, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
    },
    bonePoses: {
      Spine: { rotation: { x: 0, y: -3, z: 2 } },
      Head: { rotation: { x: -2, y: -4, z: -4 } },
      RightUpperArm: { rotation: { x: -78, y: -12, z: -70 } },
      RightForearm: { rotation: { x: -86, y: 0, z: 0 } },
      RightHand: { rotation: { x: 20, y: 0, z: 0 } },
    },
  },
  {
    frame: 36,
    interpolation: 'smooth',
    transform: {
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: -8, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
    },
    bonePoses: {
      Spine: { rotation: { x: 0, y: -4, z: 1 } },
      Head: { rotation: { x: -2, y: -5, z: -1 } },
      RightUpperArm: { rotation: { x: -78, y: -12, z: -62 } },
      RightForearm: { rotation: { x: -86, y: 0, z: 0 } },
      RightHand: { rotation: { x: -16, y: 0, z: 0 } },
    },
  },
  {
    frame: 60,
    interpolation: 'smooth',
    transform: {
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
    },
    bonePoses: {
      Spine: { rotation: { x: 0, y: 0, z: 0 } },
      Head: { rotation: { x: 0, y: -6, z: 0 } },
      RightUpperArm: { rotation: { x: 2, y: 0, z: -14 } },
      RightForearm: { rotation: { x: -12, y: 0, z: 0 } },
      RightHand: { rotation: { x: 0, y: 0, z: 0 } },
    },
  },
];

function vec3ExactEqual(a: Vec3, b: Vec3): boolean {
  return a.x === b.x && a.y === b.y && a.z === b.z;
}

/**
 * Detects ONLY the exact unmodified legacy starter wave animation track.
 * Returns false if any keyframe, bone rotation, transform, interpolation, or extra channel differs.
 */
export function isOriginalSampleWaveTrack(track: AnimationTrack | undefined): boolean {
  if (!track || track.channel !== 'skeleton') return false;
  if (track.keyframes.length !== LEGACY_SAMPLE_WAVE_KEYFRAMES.length) return false;

  const sorted = [...track.keyframes].sort((a, b) => a.frame - b.frame);
  for (let i = 0; i < LEGACY_SAMPLE_WAVE_KEYFRAMES.length; i++) {
    const ref = LEGACY_SAMPLE_WAVE_KEYFRAMES[i];
    const kf = sorted[i];
    if (
      kf.frame !== ref.frame ||
      kf.interpolation !== ref.interpolation ||
      kf.rigPose !== undefined ||
      kf.facePose !== undefined ||
      kf.eyePose !== undefined ||
      kf.mouthPose !== undefined ||
      kf.expressionName !== undefined ||
      kf.morphWeights !== undefined
    ) {
      return false;
    }
    if (
      !vec3ExactEqual(kf.transform.position, ref.transform.position) ||
      !vec3ExactEqual(kf.transform.rotation, ref.transform.rotation) ||
      !vec3ExactEqual(kf.transform.scale, ref.transform.scale)
    ) {
      return false;
    }
    const refBones = ref.bonePoses!;
    const kfBones = kf.bonePoses;
    if (!kfBones) return false;
    const refKeys = Object.keys(refBones);
    const kfKeys = Object.keys(kfBones);
    if (kfKeys.length !== refKeys.length) return false;
    for (let b = 0; b < refKeys.length; b++) {
      const name = refKeys[b];
      const rb = refBones[name];
      const kb = kfBones[name];
      if (!kb || kb.position !== undefined || !vec3ExactEqual(kb.rotation, rb.rotation)) {
        return false;
      }
    }
  }
  return true;
}

/** Builds a clean default project (schemaVersion 6) with no hidden demo animation keyframes. */
export function createDefaultProject(): StudioProject {
  const now = new Date().toISOString();
  const humanoidId = 'char_demo_humanoid';
  const stageCrateId = 'prop_stage_cube';

  return {
    id: createId('proj'),
    schemaVersion: CURRENT_SCHEMA_VERSION,
    name: 'Untitled Scene',
    createdAt: now,
    updatedAt: now,
    timeline: {
      duration: 120,
      fps: 24,
      loop: true,
      defaultInterpolation: 'smooth',
    },
    objects: [
      {
        id: humanoidId,
        name: 'Sample Humanoid',
        kind: 'humanoid',
        visible: true,
        showSkeleton: true,
        transform: {
          position: { x: 0, y: 0, z: 0 },
          rotation: { x: 0, y: 0, z: 0 },
          scale: { x: 1, y: 1, z: 1 },
        },
        color: '#e07a3f',
      },
      {
        id: stageCrateId,
        name: 'Reference Box',
        kind: 'box',
        visible: true,
        transform: {
          position: { x: -1.85, y: 0, z: -0.6 },
          rotation: { x: 0, y: 24, z: 0 },
          scale: { x: 0.75, y: 0.75, z: 0.75 },
        },
        color: '#5a7fa6',
      },
    ],
    tracks: {},
  };
}

/** Builds an explicit Sample Project showcasing the original right-arm wave keyframes. */
export function createSampleWaveProject(): StudioProject {
  const base = createDefaultProject();
  const humanoidId = base.objects[0].id;
  return {
    ...base,
    name: 'Sample Wave Scene',
    tracks: {
      [humanoidId]: {
        objectId: humanoidId,
        channel: 'skeleton',
        keyframes: LEGACY_SAMPLE_WAVE_KEYFRAMES.map((kf) => ({
          frame: kf.frame,
          interpolation: kf.interpolation,
          transform: cloneTransform(kf.transform),
          ...(kf.bonePoses ? { bonePoses: cloneBonePoses(kf.bonePoses) } : {}),
        })),
      },
    },
  };
}
