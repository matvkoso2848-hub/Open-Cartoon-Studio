import {
  AnimationClipAsset,
  AnimationClipCategory,
  AnimationClipInstance,
  AnimationClipKeyframe,
  BoneTransformData,
  CURRENT_SCHEMA_VERSION,
  CharacterPhysicsSettings,
  FacePoseData,
  FacialClipAsset,
  FacialClipKeyframe,
  GazeTargetData,
  IKChainId,
  IKTargetData,
  InterpolationMode,
  PhonemeId,
  PhonemeKeyframe,
  ProceduralFaceSettings,
  ProjectSummary,
  SecondaryMotionSettings,
  StoredAssetRecord,
  StudioProject,
  Vec3,
} from '../types/studio';
import { countTotalKeyframes } from '../engine/animationEngine';
import { sanitizeCharacterProportions } from '../engine/characterProportions';
import { PHONEME_ORDER, sanitizeFacePose } from '../engine/facialRig';
import { resolveSecondaryMotionSettings } from '../engine/secondaryMotion';

const DB_NAME = 'open-cartoon-studio-db';
const DB_VERSION = 1;
const PROJECTS_STORE = 'projects';
const ASSETS_STORE = 'assets';

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is not available in this browser context.'));
      return;
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(PROJECTS_STORE)) {
        db.createObjectStore(PROJECTS_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(ASSETS_STORE)) {
        db.createObjectStore(ASSETS_STORE, { keyPath: 'id' });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error('Failed to open IndexedDB storage.'));
    request.onblocked = () =>
      reject(new Error('Database upgrade blocked by another open tab.'));
  });
}

function awaitTx(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed.'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted.'));
  });
}

function awaitRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed.'));
  });
}

export async function saveAssetBinary(record: StoredAssetRecord): Promise<void> {
  const db = await openDatabase();
  try {
    const tx = db.transaction(ASSETS_STORE, 'readwrite');
    tx.objectStore(ASSETS_STORE).put(record);
    await awaitTx(tx);
  } finally {
    db.close();
  }
}

export async function loadAssetBinary(assetId: string): Promise<StoredAssetRecord | null> {
  const db = await openDatabase();
  try {
    const tx = db.transaction(ASSETS_STORE, 'readonly');
    const result = await awaitRequest<StoredAssetRecord | undefined>(
      tx.objectStore(ASSETS_STORE).get(assetId),
    );
    return result ?? null;
  } finally {
    db.close();
  }
}

export async function deleteAssetBinary(assetId: string): Promise<void> {
  const db = await openDatabase();
  try {
    const tx = db.transaction(ASSETS_STORE, 'readwrite');
    tx.objectStore(ASSETS_STORE).delete(assetId);
    await awaitTx(tx);
  } finally {
    db.close();
  }
}

function formatStorageError(err: unknown, fallback: string): Error {
  if (err instanceof DOMException && err.name === 'QuotaExceededError') {
    return new Error('Browser storage is full. Delete old projects or large models and try again.');
  }
  return err instanceof Error ? err : new Error(fallback);
}

const VALID_KINDS = new Set(['humanoid', 'box', 'sphere', 'cylinder', 'gltf']);
const VALID_INTERP = new Set(['linear', 'smooth', 'step']);
const VALID_IK_CHAINS = new Set<IKChainId>(['leftArm', 'rightArm', 'leftLeg', 'rightLeg']);
const VALID_CLIP_CATEGORIES = new Set<AnimationClipCategory>([
  'locomotion',
  'idle',
  'action',
  'social',
  'posture',
  'custom',
]);

function toFiniteNumber(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function sanitizeVec3(raw: unknown, fallback = 0): Vec3 {
  const v = (raw && typeof raw === 'object' ? raw : {}) as {
    x?: unknown;
    y?: unknown;
    z?: unknown;
  };
  return {
    x: toFiniteNumber(v.x, fallback),
    y: toFiniteNumber(v.y, fallback),
    z: toFiniteNumber(v.z, fallback),
  };
}

function sanitizeTransform(raw: unknown): StudioProject['objects'][number]['transform'] {
  const t = (raw && typeof raw === 'object' ? raw : {}) as {
    position?: { x?: unknown; y?: unknown; z?: unknown };
    rotation?: { x?: unknown; y?: unknown; z?: unknown };
    scale?: { x?: unknown; y?: unknown; z?: unknown };
  };
  return {
    position: sanitizeVec3(t.position, 0),
    rotation: sanitizeVec3(t.rotation, 0),
    scale: {
      x: Math.max(0.01, toFiniteNumber(t.scale?.x, 1)),
      y: Math.max(0.01, toFiniteNumber(t.scale?.y, 1)),
      z: Math.max(0.01, toFiniteNumber(t.scale?.z, 1)),
    },
  };
}

function sanitizeBoneTransform(raw: unknown): BoneTransformData | null {
  if (!raw || typeof raw !== 'object') return null;
  const bt = raw as { rotation?: unknown; position?: unknown };
  const result: BoneTransformData = {
    rotation: sanitizeVec3(bt.rotation, 0),
  };
  if (bt.position && typeof bt.position === 'object') {
    result.position = sanitizeVec3(bt.position, 0);
  }
  return result;
}

function sanitizeBonePoses(
  rawBonePoses: unknown,
  legacyRigPose?: unknown,
): Record<string, BoneTransformData> | undefined {
  const out: Record<string, BoneTransformData> = {};

  // Migrate V1 legacy rigPose (rotations-only map) first so newer bonePoses override if both exist
  if (legacyRigPose && typeof legacyRigPose === 'object') {
    for (const [boneName, rawRot] of Object.entries(legacyRigPose as Record<string, unknown>)) {
      if (!boneName.trim() || !rawRot || typeof rawRot !== 'object') continue;
      out[boneName] = { rotation: sanitizeVec3(rawRot, 0) };
    }
  }

  if (rawBonePoses && typeof rawBonePoses === 'object') {
    for (const [boneName, rawBt] of Object.entries(rawBonePoses as Record<string, unknown>)) {
      if (!boneName.trim()) continue;
      const clean = sanitizeBoneTransform(rawBt);
      if (clean) {
        out[boneName] = clean;
      }
    }
  }

  return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizeIKTargets(
  raw: unknown,
): Partial<Record<IKChainId, IKTargetData>> | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const out: Partial<Record<IKChainId, IKTargetData>> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!VALID_IK_CHAINS.has(key as IKChainId) || !val || typeof val !== 'object') continue;
    const item = val as Partial<IKTargetData>;
    const chainId = key as IKChainId;
    const entry: IKTargetData = {
      enabled: Boolean(item.enabled),
      target: sanitizeVec3(item.target, 0),
    };
    if (item.poleOffset && typeof item.poleOffset === 'object') {
      entry.poleOffset = sanitizeVec3(item.poleOffset, 0);
    }
    out[chainId] = entry;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizeMorphWeights(raw: unknown): Record<string, number> | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!k.trim()) continue;
    const n = Number(v);
    if (Number.isFinite(n)) {
      out[k] = Math.max(0, Math.min(1, n));
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizeClipLayers(raw: unknown): AnimationClipInstance[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: AnimationClipInstance[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const l = item as Partial<AnimationClipInstance>;
    if (typeof l.clipId !== 'string' || !l.clipId.trim()) continue;
    out.push({
      id:
        typeof l.id === 'string' && l.id.trim()
          ? l.id.trim()
          : `layer_${out.length}_${Date.now().toString(36)}`,
      clipId: l.clipId.trim(),
      startFrame: Math.max(0, Math.round(toFiniteNumber(l.startFrame, 0))),
      durationFrames: Math.max(1, Math.round(toFiniteNumber(l.durationFrames, 24))),
      blendInFrames: Math.max(0, Math.round(toFiniteNumber(l.blendInFrames, 6))),
      blendOutFrames: Math.max(0, Math.round(toFiniteNumber(l.blendOutFrames, 6))),
      weight: Math.max(0, Math.min(1, toFiniteNumber(l.weight, 1))),
      speed: Math.max(0.1, Math.min(4, toFiniteNumber(l.speed, 1))),
      loop: typeof l.loop === 'boolean' ? l.loop : true,
      muted: Boolean(l.muted),
    });
  }
  return out.length > 0 ? out : undefined;
}

function sanitizeCustomClips(raw: unknown): AnimationClipAsset[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: AnimationClipAsset[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const c = item as Partial<AnimationClipAsset>;
    if (typeof c.id !== 'string' || !c.id.trim() || !Array.isArray(c.keyframes)) continue;

    const kfs: AnimationClipKeyframe[] = [];
    for (const rawKf of c.keyframes) {
      if (!rawKf || typeof rawKf !== 'object') continue;
      const k = rawKf as Partial<AnimationClipKeyframe>;
      const bonePoses = sanitizeBonePoses(k.bonePoses);
      const facePose = k.facePose ? sanitizeFacePose(k.facePose) : undefined;
      const hasRootOffset = k.rootOffset && typeof k.rootOffset === 'object';
      kfs.push({
        frame: Math.max(0, Math.round(toFiniteNumber(k.frame, 0))),
        interpolation:
          typeof k.interpolation === 'string' && VALID_INTERP.has(k.interpolation)
            ? (k.interpolation as InterpolationMode)
            : 'smooth',
        ...(bonePoses ? { bonePoses } : {}),
        ...(facePose ? { facePose } : {}),
        ...(hasRootOffset
          ? {
              rootOffset: {
                ...(k.rootOffset!.position
                  ? { position: sanitizeVec3(k.rootOffset!.position, 0) }
                  : {}),
                ...(k.rootOffset!.rotation
                  ? { rotation: sanitizeVec3(k.rootOffset!.rotation, 0) }
                  : {}),
              },
            }
          : {}),
      });
    }
    if (kfs.length === 0) continue;

    out.push({
      id: c.id.trim(),
      name: typeof c.name === 'string' && c.name.trim() ? c.name.trim() : 'Custom Clip',
      category:
        typeof c.category === 'string' && VALID_CLIP_CATEGORIES.has(c.category as AnimationClipCategory)
          ? (c.category as AnimationClipCategory)
          : 'custom',
      durationFrames: Math.max(1, Math.round(toFiniteNumber(c.durationFrames, 24))),
      fps: Math.max(1, Math.min(120, Math.round(toFiniteNumber(c.fps, 24)))),
      loop: typeof c.loop === 'boolean' ? c.loop : true,
      isBuiltIn: false,
      keyframes: kfs.sort((a, b) => a.frame - b.frame),
    });
  }
  return out.length > 0 ? out : undefined;
}

const VALID_PHONEMES = new Set<string>(PHONEME_ORDER);

function sanitizePartialFacePose(raw: unknown): Partial<FacePoseData> | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const full = sanitizeFacePose(raw);
  if (!full) return undefined;
  const out: Partial<FacePoseData> = {};
  for (const key of Object.keys(raw as Record<string, unknown>) as Array<keyof FacePoseData>) {
    if (key in full) {
      out[key] = full[key];
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizeGazeTarget(raw: unknown): GazeTargetData | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const g = raw as Partial<GazeTargetData>;
  return {
    enabled: Boolean(g.enabled),
    target: sanitizeVec3(g.target, 0),
    blend: Math.max(0, Math.min(1, toFiniteNumber(g.blend, 1))),
  };
}

function sanitizeFaceSettings(raw: unknown): ProceduralFaceSettings | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const s = raw as Partial<ProceduralFaceSettings>;
  return {
    enabled: typeof s.enabled === 'boolean' ? s.enabled : true,
    autoBlink: typeof s.autoBlink === 'boolean' ? s.autoBlink : true,
    blinkIntervalSec: Math.max(1.4, Math.min(10, toFiniteNumber(s.blinkIntervalSec, 3.6))),
    blinkDurationSec: Math.max(0.08, Math.min(0.45, toFiniteNumber(s.blinkDurationSec, 0.16))),
    eyeSaccades: typeof s.eyeSaccades === 'boolean' ? s.eyeSaccades : true,
    saccadeAmount: Math.max(0, Math.min(1, toFiniteNumber(s.saccadeAmount, 0.35))),
    microExpression: typeof s.microExpression === 'boolean' ? s.microExpression : true,
    microAmount: Math.max(0, Math.min(1, toFiniteNumber(s.microAmount, 0.25))),
    asymmetry: typeof s.asymmetry === 'boolean' ? s.asymmetry : true,
    asymmetryAmount: Math.max(0, Math.min(1, toFiniteNumber(s.asymmetryAmount, 0.25))),
  };
}

function sanitizePhonemeTrack(raw: unknown): PhonemeKeyframe[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: PhonemeKeyframe[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const p = item as Partial<PhonemeKeyframe>;
    if (typeof p.phoneme !== 'string' || !VALID_PHONEMES.has(p.phoneme)) continue;
    out.push({
      id: typeof p.id === 'string' && p.id.trim() ? p.id.trim() : `ph_${out.length}`,
      frame: Math.max(0, Math.round(toFiniteNumber(p.frame, 0))),
      phoneme: p.phoneme as PhonemeId,
      durationFrames: Math.max(1, Math.round(toFiniteNumber(p.durationFrames, 4))),
      intensity: Math.max(0, Math.min(1, toFiniteNumber(p.intensity, 0.9))),
    });
  }
  return out.length > 0 ? out.sort((a, b) => a.frame - b.frame) : undefined;
}

function sanitizeCustomFaceClips(raw: unknown): FacialClipAsset[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: FacialClipAsset[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const c = item as Partial<FacialClipAsset>;
    if (typeof c.id !== 'string' || !c.id.trim() || !Array.isArray(c.keyframes)) continue;
    const kfs: FacialClipKeyframe[] = [];
    for (const rawKf of c.keyframes) {
      if (!rawKf || typeof rawKf !== 'object') continue;
      const k = rawKf as Partial<FacialClipKeyframe>;
      const facePose = sanitizeFacePose(k.facePose);
      if (!facePose) continue;
      kfs.push({
        frame: Math.max(0, Math.round(toFiniteNumber(k.frame, 0))),
        interpolation:
          typeof k.interpolation === 'string' && VALID_INTERP.has(k.interpolation)
            ? (k.interpolation as InterpolationMode)
            : 'smooth',
        facePose,
        ...(typeof k.expressionName === 'string' && k.expressionName.trim()
          ? { expressionName: k.expressionName.trim() }
          : {}),
      });
    }
    if (kfs.length === 0) continue;
    const phonemes = sanitizePhonemeTrack(c.phonemes);
    out.push({
      id: c.id.trim(),
      name: typeof c.name === 'string' && c.name.trim() ? c.name.trim() : 'Face Clip',
      durationFrames: Math.max(1, Math.round(toFiniteNumber(c.durationFrames, 24))),
      fps: Math.max(1, Math.min(120, Math.round(toFiniteNumber(c.fps, 24)))),
      isBuiltIn: false,
      keyframes: kfs.sort((a, b) => a.frame - b.frame),
      ...(phonemes ? { phonemes } : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

function swapHumanoidSideBoneKeys(
  poses: Record<string, StudioProject['objects'][number]['bonePoses'] extends Record<string, infer V> | undefined ? V : never> | undefined,
): typeof poses {
  if (!poses) return poses;
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(poses)) {
    let nextKey = k;
    if (k.startsWith('Left')) nextKey = 'Right' + k.slice(4);
    else if (k.startsWith('Right')) nextKey = 'Left' + k.slice(5);
    out[nextKey] = v;
  }
  return out;
}

function swapHumanoidIKChainKeys(
  ikTargets: StudioProject['objects'][number]['ikTargets'],
): StudioProject['objects'][number]['ikTargets'] {
  if (!ikTargets) return ikTargets;
  const out: NonNullable<StudioProject['objects'][number]['ikTargets']> = {};
  for (const [k, v] of Object.entries(ikTargets)) {
    let nextKey = k;
    if (k === 'leftArm') nextKey = 'rightArm';
    else if (k === 'rightArm') nextKey = 'leftArm';
    else if (k === 'leftLeg') nextKey = 'rightLeg';
    else if (k === 'rightLeg') nextKey = 'leftLeg';
    (out as Record<string, unknown>)[nextKey] = v;
  }
  return out;
}

function sanitizePhysicsConfig(raw: unknown): CharacterPhysicsSettings {
  const c = (raw && typeof raw === 'object' ? raw : {}) as Partial<CharacterPhysicsSettings>;
  const strength = Number(c.strength);
  return {
    enabled: typeof c.enabled === 'boolean' ? c.enabled : true,
    collisionEnabled: typeof c.collisionEnabled === 'boolean' ? c.collisionEnabled : true,
    jointLimitsEnabled: typeof c.jointLimitsEnabled === 'boolean' ? c.jointLimitsEnabled : true,
    selfCollisionEnabled:
      typeof c.selfCollisionEnabled === 'boolean' ? c.selfCollisionEnabled : true,
    fingerCollisionEnabled:
      typeof c.fingerCollisionEnabled === 'boolean' ? c.fingerCollisionEnabled : true,
    strength: Number.isFinite(strength) ? Math.max(0, Math.min(1, strength)) : 1.0,
  };
}

/**
 * Validates and migrates any saved or imported StudioProject (V1-V5 -> V6 compatible).
 * Projects with schemaVersion < 6 have procedural humanoid Left/Right bone & IK keys swapped
 * so existing physical poses stay identical under the corrected +X=Left / -X=Right convention.
 * Imported GLTF characters are never modified.
 */
export function sanitizeProjectData(candidate: Partial<StudioProject>): StudioProject {
  const safeObjects: StudioProject['objects'] = [];
  const seenIds = new Set<string>();
  const humanoidIds = new Set<string>();
  const sourceVersion =
    typeof candidate.schemaVersion === 'number' && Number.isFinite(candidate.schemaVersion)
      ? candidate.schemaVersion
      : 1;
  const needsAnatomyMigration = sourceVersion < 6;

  for (const rawObj of Array.isArray(candidate.objects) ? candidate.objects : []) {
    if (!rawObj || typeof rawObj !== 'object') continue;
    const o = rawObj as Partial<StudioProject['objects'][number]>;
    const id =
      typeof o.id === 'string' && o.id.trim()
        ? o.id.trim()
        : `obj_${safeObjects.length}_${Date.now().toString(36)}`;
    if (seenIds.has(id)) continue;
    seenIds.add(id);

    const kind =
      typeof o.kind === 'string' && VALID_KINDS.has(o.kind)
        ? (o.kind as StudioProject['objects'][number]['kind'])
        : 'box';

    if (kind === 'humanoid') humanoidIds.add(id);

    const rawBonePoses = sanitizeBonePoses(o.bonePoses);
    const rawIKTargets = sanitizeIKTargets(o.ikTargets);
    const bonePoses = needsAnatomyMigration && kind === 'humanoid'
      ? swapHumanoidSideBoneKeys(rawBonePoses)
      : rawBonePoses;
    const ikTargets = needsAnatomyMigration && kind === 'humanoid'
      ? swapHumanoidIKChainKeys(rawIKTargets)
      : rawIKTargets;
    const facePose = o.facePose ? sanitizeFacePose(o.facePose) : undefined;
    const morphWeights = sanitizeMorphWeights(o.morphWeights);
    const clipLayers = sanitizeClipLayers(o.clipLayers);
    const gazeTarget = sanitizeGazeTarget(o.gazeTarget);
    const faceSettings = sanitizeFaceSettings(o.faceSettings);
    const phonemeTrack = sanitizePhonemeTrack(o.phonemeTrack);
    const proportions = kind === 'humanoid' ? sanitizeCharacterProportions(o.proportions) : undefined;
    const physicsConfig =
      kind === 'humanoid' && o.physicsConfig && typeof o.physicsConfig === 'object'
        ? sanitizePhysicsConfig(o.physicsConfig)
        : undefined;
    const secondaryMotionConfig =
      kind === 'humanoid' && o.secondaryMotionConfig && typeof o.secondaryMotionConfig === 'object'
        ? resolveSecondaryMotionSettings(o.secondaryMotionConfig as Partial<SecondaryMotionSettings>)
        : undefined;

    safeObjects.push({
      id,
      name: typeof o.name === 'string' && o.name.trim() ? o.name : 'Unnamed Object',
      kind,
      visible: typeof o.visible === 'boolean' ? o.visible : true,
      locked: Boolean(o.locked),
      transform: sanitizeTransform(o.transform),
      color: typeof o.color === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(o.color) ? o.color : '#5a7fa6',
      assetId: typeof o.assetId === 'string' && o.assetId ? o.assetId : undefined,
      modelMeta: o.modelMeta && typeof o.modelMeta === 'object' ? o.modelMeta : undefined,
      activeClipName: typeof o.activeClipName === 'string' ? o.activeClipName : null,
      playEmbeddedClip: Boolean(o.playEmbeddedClip),
      showSkeleton:
        typeof o.showSkeleton === 'boolean'
          ? o.showSkeleton
          : kind === 'humanoid'
            ? sourceVersion < 2
              ? false
              : true
            : undefined,
      ...(bonePoses ? { bonePoses } : {}),
      ...(ikTargets ? { ikTargets } : {}),
      ...(facePose ? { facePose } : {}),
      ...(morphWeights ? { morphWeights } : {}),
      ...(clipLayers ? { clipLayers } : {}),
      ...(gazeTarget ? { gazeTarget } : {}),
      ...(faceSettings ? { faceSettings } : {}),
      ...(phonemeTrack ? { phonemeTrack } : {}),
      ...(proportions ? { proportions } : {}),
      ...(physicsConfig ? { physicsConfig } : {}),
      ...(secondaryMotionConfig ? { secondaryMotionConfig } : {}),
    });
  }

  const safeTracks: StudioProject['tracks'] = {};
  if (candidate.tracks && typeof candidate.tracks === 'object') {
    for (const [trackKey, rawTrack] of Object.entries(candidate.tracks)) {
      if (!seenIds.has(trackKey) || !rawTrack || typeof rawTrack !== 'object') continue;
      const t = rawTrack as Partial<StudioProject['tracks'][string]>;
      if (!Array.isArray(t.keyframes)) continue;

      let trackHasBones = false;
      const dedupByFrame = new Map<number, StudioProject['tracks'][string]['keyframes'][number]>();
      for (const rawKf of t.keyframes) {
        if (!rawKf || typeof rawKf !== 'object') continue;
        const frame = Math.max(0, Math.round(toFiniteNumber(rawKf.frame, 0)));
        const interp =
          typeof rawKf.interpolation === 'string' && VALID_INTERP.has(rawKf.interpolation)
            ? (rawKf.interpolation as StudioProject['timeline']['defaultInterpolation'])
            : 'smooth';
        const rawKfBonePoses = sanitizeBonePoses(rawKf.bonePoses, rawKf.rigPose);
        const bonePoses = needsAnatomyMigration && humanoidIds.has(trackKey)
          ? swapHumanoidSideBoneKeys(rawKfBonePoses)
          : rawKfBonePoses;
        if (bonePoses) {
          trackHasBones = true;
        }
        const facePose = rawKf.facePose ? sanitizeFacePose(rawKf.facePose) : undefined;
        const eyePose = rawKf.eyePose ? sanitizePartialFacePose(rawKf.eyePose) : undefined;
        const mouthPose = rawKf.mouthPose ? sanitizePartialFacePose(rawKf.mouthPose) : undefined;
        const expressionName =
          typeof rawKf.expressionName === 'string' && rawKf.expressionName.trim()
            ? rawKf.expressionName.trim()
            : undefined;
        const morphWeights = sanitizeMorphWeights(rawKf.morphWeights);
        dedupByFrame.set(frame, {
          frame,
          interpolation: interp,
          transform: sanitizeTransform(rawKf.transform),
          ...(bonePoses ? { bonePoses } : {}),
          ...(facePose ? { facePose } : {}),
          ...(eyePose ? { eyePose } : {}),
          ...(mouthPose ? { mouthPose } : {}),
          ...(expressionName ? { expressionName } : {}),
          ...(morphWeights ? { morphWeights } : {}),
        });
      }

      const keyframes = Array.from(dedupByFrame.values()).sort((a, b) => a.frame - b.frame);
      if (keyframes.length > 0) {
        const channel =
          t.channel === 'morph'
            ? 'morph'
            : t.channel === 'skeleton' || trackHasBones
              ? 'skeleton'
              : 'transform';
        safeTracks[trackKey] = {
          objectId: trackKey,
          channel,
          keyframes,
        };
      }
    }
  }

  const rawTimeline = (candidate.timeline ?? {}) as Partial<StudioProject['timeline']>;
  const defaultInterpolation =
    typeof rawTimeline.defaultInterpolation === 'string' &&
    VALID_INTERP.has(rawTimeline.defaultInterpolation)
      ? (rawTimeline.defaultInterpolation as StudioProject['timeline']['defaultInterpolation'])
      : 'smooth';

  const customClips = sanitizeCustomClips(candidate.customClips);
  const customFaceClips = sanitizeCustomFaceClips(candidate.customFaceClips);

  return {
    id:
      typeof candidate.id === 'string' && candidate.id.trim()
        ? candidate.id
        : `proj_${Date.now().toString(36)}`,
    schemaVersion: Math.max(sourceVersion, CURRENT_SCHEMA_VERSION),
    name:
      typeof candidate.name === 'string' && candidate.name.trim()
        ? candidate.name
        : 'Untitled Scene',
    createdAt:
      typeof candidate.createdAt === 'string'
        ? candidate.createdAt
        : new Date().toISOString(),
    updatedAt:
      typeof candidate.updatedAt === 'string'
        ? candidate.updatedAt
        : new Date().toISOString(),
    objects: safeObjects,
    tracks: safeTracks,
    timeline: {
      duration: Math.max(10, Math.min(1200, Math.round(toFiniteNumber(rawTimeline.duration, 120)))),
      fps: Math.max(1, Math.min(120, Math.round(toFiniteNumber(rawTimeline.fps, 24)))),
      loop: typeof rawTimeline.loop === 'boolean' ? rawTimeline.loop : true,
      defaultInterpolation,
    },
    ...(customClips ? { customClips } : {}),
    ...(customFaceClips ? { customFaceClips } : {}),
  };
}

/**
 * Persists a StudioProject into IndexedDB and verifies the commit completed.
 * Returns the saved project with its fresh `updatedAt` timestamp.
 */
export async function saveProject(project: StudioProject): Promise<StudioProject> {
  const nextProject: StudioProject = {
    ...project,
    updatedAt: new Date().toISOString(),
  };

  const db = await openDatabase();
  try {
    const tx = db.transaction(PROJECTS_STORE, 'readwrite');
    tx.objectStore(PROJECTS_STORE).put(nextProject);
    await awaitTx(tx);

    // Read-back verification so we never pretend a save succeeded.
    const verifyTx = db.transaction(PROJECTS_STORE, 'readonly');
    const persisted = await awaitRequest<StudioProject | undefined>(
      verifyTx.objectStore(PROJECTS_STORE).get(nextProject.id),
    );
    if (!persisted || persisted.updatedAt !== nextProject.updatedAt) {
      throw new Error('Project write could not be verified in IndexedDB.');
    }
    return sanitizeProjectData(persisted);
  } catch (err) {
    throw formatStorageError(err, 'Failed to save project to IndexedDB.');
  } finally {
    db.close();
  }
}

export async function loadProject(projectId: string): Promise<StudioProject> {
  const db = await openDatabase();
  try {
    const tx = db.transaction(PROJECTS_STORE, 'readonly');
    const project = await awaitRequest<StudioProject | undefined>(
      tx.objectStore(PROJECTS_STORE).get(projectId),
    );
    if (!project) {
      throw new Error('Saved project was not found in browser storage.');
    }
    return sanitizeProjectData(project);
  } finally {
    db.close();
  }
}

export async function listProjects(): Promise<ProjectSummary[]> {
  const db = await openDatabase();
  try {
    const tx = db.transaction(PROJECTS_STORE, 'readonly');
    const all = await awaitRequest<StudioProject[]>(
      tx.objectStore(PROJECTS_STORE).getAll(),
    );
    return all
      .filter((p) => p && typeof p === 'object' && Array.isArray(p.objects) && p.timeline)
      .map((p) => ({
        id: p.id,
        name: p.name || 'Untitled Scene',
        updatedAt: p.updatedAt,
        objectCount: p.objects.length,
        keyframeCount: countTotalKeyframes(p.tracks ?? {}),
        duration: p.timeline.duration,
        fps: p.timeline.fps,
        schemaVersion: typeof p.schemaVersion === 'number' ? p.schemaVersion : 1,
      }))
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  } finally {
    db.close();
  }
}

export async function deleteProject(projectId: string): Promise<void> {
  const db = await openDatabase();
  try {
    const tx = db.transaction(PROJECTS_STORE, 'readwrite');
    tx.objectStore(PROJECTS_STORE).delete(projectId);
    await awaitTx(tx);
  } finally {
    db.close();
  }
}

/**
 * Exports scene project data as a clean JSON file download.
 */
export function exportProjectToJSON(project: StudioProject): void {
  const payload = {
    application: 'Open Cartoon Studio',
    version: '0.3',
    exportedAt: new Date().toISOString(),
    project,
  };

  const json = JSON.stringify(payload, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const safeName = project.name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'scene';

  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `${safeName}.ocs.json`;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  // Keep blob URL alive longer so slower Android browsers finish saving the download
  window.setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/**
 * Parses and validates an imported JSON scene file produced by Open Cartoon Studio.
 */
export function parseProjectJSON(rawText: string): StudioProject {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('The selected file is not valid JSON.');
  }

  const candidate =
    parsed && typeof parsed === 'object' && 'project' in parsed
      ? (parsed as { project: unknown }).project
      : parsed;

  if (!candidate || typeof candidate !== 'object') {
    throw new Error('Invalid project JSON format.');
  }

  const p = candidate as Partial<StudioProject>;
  if (!Array.isArray(p.objects) || !p.timeline || typeof p.name !== 'string') {
    throw new Error('JSON file is missing required scene fields (name, objects, timeline).');
  }

  return sanitizeProjectData({
    ...p,
    updatedAt: new Date().toISOString(),
  });
}
