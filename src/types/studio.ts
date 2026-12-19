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

export interface RigInfo {
  kind: 'humanoid_procedural' | 'gltf_skeleton';
  boneCount: number;
  bones: BoneInfo[];
}

export type IKChainId = 'leftArm' | 'rightArm' | 'leftLeg' | 'rightLeg';

export interface IKTargetData {
  chainId: IKChainId;
  enabled: boolean;
  /** Target position in the character root's local coordinate space (meters) */
  target: Vec3;
  /** Optional pole offset hint in local space to control elbow/knee bend direction */
  poleOffset?: Vec3;
}

export type SceneObjectKind = 'humanoid' | 'box' | 'sphere' | 'cylinder' | 'gltf';

export type PrimitiveKind = 'box' | 'sphere' | 'cylinder';

export type TransformMode = 'select' | 'translate' | 'rotate' | 'scale';

export type TransformSpace = 'local' | 'world';

export type CameraPreset = 'perspective' | 'front' | 'side' | 'top';

export type InterpolationMode = 'linear' | 'smooth' | 'step';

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
  assetGenerator?: string;
  boneCount?: number;
  hasSkeleton?: boolean;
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
  /** Whether the 3D skeleton overlay is shown for this rigged character */
  showSkeleton?: boolean;
  /** Resting / manually posed local bone transforms (Version 0.2) */
  bonePoses?: Record<string, BoneTransformData>;
  /** Optional analytical 2-bone IK targets (Version 0.2 foundation for procedural humanoid) */
  ikTargets?: Partial<Record<IKChainId, IKTargetData>>;
}

/**
 * Modular keyframe structure (backward-compatible with Version 0.1).
 * `transform` animates the object root; `bonePoses` animates individual skeleton bones;
 * legacy `rigPose` (rotations-only) is auto-migrated into `bonePoses`.
 */
export interface Keyframe {
  frame: number;
  transform: TransformData;
  interpolation: InterpolationMode;
  bonePoses?: Record<string, BoneTransformData>;
  rigPose?: Record<string, Vec3>;
  morphWeights?: Record<string, number>;
}

export interface AnimationTrack {
  objectId: string;
  /** Channel type reserved for future modular rig/face animation expansion */
  channel: 'transform' | 'skeleton' | 'morph';
  keyframes: Keyframe[];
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

export const CURRENT_SCHEMA_VERSION = 2;

/** Builds a clean default starter project (schemaVersion 2) with the rigged sample humanoid character and starter wave + motion keyframes. */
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
    tracks: {
      [humanoidId]: {
        objectId: humanoidId,
        channel: 'skeleton',
        keyframes: [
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
              Head: { rotation: { x: 0, y: -8, z: 0 } },
              RightUpperArm: { rotation: { x: 0, y: 0, z: -12 } },
              RightForearm: { rotation: { x: -12, y: 0, z: 0 } },
            },
          },
          {
            frame: 24,
            interpolation: 'smooth',
            transform: {
              position: { x: 0, y: 0, z: 0 },
              rotation: { x: 0, y: 8, z: 0 },
              scale: { x: 1, y: 1, z: 1 },
            },
            bonePoses: {
              Spine: { rotation: { x: 0, y: 8, z: -3 } },
              Head: { rotation: { x: -4, y: 12, z: 3 } },
              RightUpperArm: { rotation: { x: -20, y: 0, z: -135 } },
              RightForearm: { rotation: { x: -15, y: 0, z: -28 } },
            },
          },
          {
            frame: 36,
            interpolation: 'smooth',
            transform: {
              position: { x: 0, y: 0, z: 0 },
              rotation: { x: 0, y: 8, z: 0 },
              scale: { x: 1, y: 1, z: 1 },
            },
            bonePoses: {
              Spine: { rotation: { x: 0, y: 8, z: -3 } },
              Head: { rotation: { x: -2, y: 16, z: -2 } },
              RightUpperArm: { rotation: { x: -20, y: 0, z: -135 } },
              RightForearm: { rotation: { x: -15, y: 0, z: 22 } },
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
              Head: { rotation: { x: 0, y: -8, z: 0 } },
              RightUpperArm: { rotation: { x: 0, y: 0, z: -12 } },
              RightForearm: { rotation: { x: -12, y: 0, z: 0 } },
            },
          },
        ],
      },
    },
  };
}
