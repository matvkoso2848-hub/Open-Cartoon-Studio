import {
  AnimationClipAsset,
  AnimationTrack,
  FacialClipAsset,
  SceneObjectData,
  StudioProject,
  TimelineConfig,
} from '../types/studio';
import { invalidateTrackCache } from '../engine/animationEngine';

export const DEFAULT_MAX_HISTORY_ENTRIES = 100;
export const DEFAULT_MAX_HISTORY_BYTES = 8 * 1024 * 1024; // 8 MB across all stacks
export const DEFAULT_COALESCE_WINDOW_MS = 600;
export const DEFAULT_MAX_CACHED_PROJECTS = 5;

export type HistorySceneObjectField = keyof SceneObjectData;

export type HistoryChange =
  | {
      kind: 'projectName';
      before: string;
      after: string;
    }
  | {
      kind: 'timeline';
      before: TimelineConfig;
      after: TimelineConfig;
    }
  | {
      kind: 'object';
      objectId: string;
      index: number;
      before: SceneObjectData | null;
      after: SceneObjectData | null;
    }
  | {
      kind: 'objectField';
      objectId: string;
      field: HistorySceneObjectField;
      before: unknown;
      after: unknown;
    }
  | {
      kind: 'track';
      objectId: string;
      before: AnimationTrack | null;
      after: AnimationTrack | null;
    }
  | {
      kind: 'customClip';
      clipId: string;
      index: number;
      before: AnimationClipAsset | null;
      after: AnimationClipAsset | null;
    }
  | {
      kind: 'customFaceClip';
      clipId: string;
      index: number;
      before: FacialClipAsset | null;
      after: FacialClipAsset | null;
    };

export interface HistoryEntry {
  id: number;
  label: string;
  timestamp: number;
  coalesceKey?: string;
  estimatedBytes: number;
  changes: HistoryChange[];
}

export interface HistorySnapshot {
  projectId: string;
  canUndo: boolean;
  canRedo: boolean;
  undoCount: number;
  redoCount: number;
  undoLabel: string | null;
  redoLabel: string | null;
  estimatedBytes: number;
}

export interface HistoryRecordOptions {
  label: string;
  /** Consecutive edits sharing the same key within coalesceWindowMs merge into one step. */
  coalesceKey?: string;
  /** Override coalescing window in ms (0 disables coalescing). */
  coalesceWindowMs?: number;
  /** Optional explicit timestamp for deterministic unit tests. */
  timestamp?: number;
}

export interface HistoryManagerOptions {
  maxEntries?: number;
  maxBytes?: number;
  defaultCoalesceWindowMs?: number;
  maxCachedProjects?: number;
  onChange?: (snapshot: HistorySnapshot) => void;
}

interface ActiveTransaction {
  projectId: string;
  label: string;
  coalesceKey?: string;
  baseProject: StudioProject;
  timestamp: number;
}

interface ProjectHistoryBucket {
  projectId: string;
  undoStack: HistoryEntry[];
  redoStack: HistoryEntry[];
  bytes: number;
  lastTouched: number;
}

const IGNORED_OBJECT_FIELDS = new Set<string>(['modelMeta']);

/**
 * Safely deep-clones JSON-serializable studio data so later mutations can never
 * corrupt historical undo/redo payloads. Binary buffers (ArrayBuffer/TypedArray)
 * are intentionally never cloned into history.
 */
export function cloneHistoryValue<T>(value: T): T {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
    return undefined as unknown as T;
  }
  if (Array.isArray(value)) {
    const out = new Array(value.length);
    for (let i = 0; i < value.length; i++) {
      out[i] = cloneHistoryValue(value[i]);
    }
    return out as unknown as T;
  }
  const src = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const keys = Object.keys(src);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const v = src[k];
    if (v === undefined || typeof v === 'function') continue;
    if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) continue;
    out[k] = cloneHistoryValue(v);
  }
  return out as T;
}

/** Strict structural equality check for JSON-like studio payloads (handles key order & -0). */
export function areHistoryValuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number') {
    return Number.isNaN(a) && Number.isNaN(b);
  }
  if (a === null || b === null || a === undefined || b === undefined) {
    return false;
  }
  if (typeof a !== 'object' || typeof b !== 'object') {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!areHistoryValuesEqual(a[i], b[i])) return false;
    }
    return true;
  }
  const oa = a as Record<string, unknown>;
  const ob = b as Record<string, unknown>;
  const keysA = Object.keys(oa).filter((k) => oa[k] !== undefined);
  const keysB = Object.keys(ob).filter((k) => ob[k] !== undefined);
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i++) {
    const k = keysA[i];
    if (!Object.prototype.hasOwnProperty.call(ob, k)) return false;
    if (!areHistoryValuesEqual(oa[k], ob[k])) return false;
  }
  return true;
}

function estimateBytes(changes: HistoryChange[]): number {
  try {
    return JSON.stringify(changes).length * 2;
  } catch {
    return 1024;
  }
}

function isValidChange(change: unknown): change is HistoryChange {
  if (!change || typeof change !== 'object') return false;
  const c = change as Record<string, unknown>;
  switch (c.kind) {
    case 'projectName':
      return typeof c.before === 'string' && typeof c.after === 'string';
    case 'timeline':
      return Boolean(c.before && c.after && typeof c.before === 'object' && typeof c.after === 'object');
    case 'object':
      return (
        typeof c.objectId === 'string' &&
        typeof c.index === 'number' &&
        (c.before === null || typeof c.before === 'object') &&
        (c.after === null || typeof c.after === 'object')
      );
    case 'objectField':
      return typeof c.objectId === 'string' && typeof c.field === 'string';
    case 'track':
      return (
        typeof c.objectId === 'string' &&
        (c.before === null || typeof c.before === 'object') &&
        (c.after === null || typeof c.after === 'object')
      );
    case 'customClip':
    case 'customFaceClip':
      return (
        typeof c.clipId === 'string' &&
        typeof c.index === 'number' &&
        (c.before === null || typeof c.before === 'object') &&
        (c.after === null || typeof c.after === 'object')
      );
    default:
      return false;
  }
}

/**
 * Computes compact, reversible deltas between two versions of the same project.
 * Skips identical object and track references in O(N) without cloning untouched scene data.
 */
export function diffProjectChanges(before: StudioProject, after: StudioProject): HistoryChange[] {
  if (before === after || before.id !== after.id) return [];

  const changes: HistoryChange[] = [];

  // Project title
  if (before.name !== after.name) {
    changes.push({
      kind: 'projectName',
      before: before.name,
      after: after.name,
    });
  }

  // Timeline config
  if (before.timeline !== after.timeline && !areHistoryValuesEqual(before.timeline, after.timeline)) {
    changes.push({
      kind: 'timeline',
      before: cloneHistoryValue(before.timeline),
      after: cloneHistoryValue(after.timeline),
    });
  }

  // Scene objects (fast reference checks; field-level deltas for edited objects)
  if (before.objects !== after.objects) {
    const beforeMap = new Map<string, { obj: SceneObjectData; index: number }>();
    const afterMap = new Map<string, { obj: SceneObjectData; index: number }>();

    for (let i = 0; i < before.objects.length; i++) {
      const o = before.objects[i];
      beforeMap.set(o.id, { obj: o, index: i });
    }
    for (let i = 0; i < after.objects.length; i++) {
      const o = after.objects[i];
      afterMap.set(o.id, { obj: o, index: i });
    }

    // Deleted objects
    for (const [id, info] of beforeMap.entries()) {
      if (!afterMap.has(id)) {
        changes.push({
          kind: 'object',
          objectId: id,
          index: info.index,
          before: cloneHistoryValue(info.obj),
          after: null,
        });
      }
    }

    // Added objects
    for (const [id, info] of afterMap.entries()) {
      if (!beforeMap.has(id)) {
        changes.push({
          kind: 'object',
          objectId: id,
          index: info.index,
          before: null,
          after: cloneHistoryValue(info.obj),
        });
      }
    }

    // Modified objects (field-level diff only for changed references)
    for (const [id, afterInfo] of afterMap.entries()) {
      const beforeInfo = beforeMap.get(id);
      if (!beforeInfo || beforeInfo.obj === afterInfo.obj) continue;

      const bObj = beforeInfo.obj as unknown as Record<string, unknown>;
      const aObj = afterInfo.obj as unknown as Record<string, unknown>;
      const fieldSet = new Set<string>([...Object.keys(bObj), ...Object.keys(aObj)]);

      for (const field of fieldSet) {
        if (IGNORED_OBJECT_FIELDS.has(field)) continue;
        const bv = bObj[field];
        const av = aObj[field];
        if (bv === av) continue;
        if (areHistoryValuesEqual(bv, av)) continue;
        changes.push({
          kind: 'objectField',
          objectId: id,
          field: field as HistorySceneObjectField,
          before: bv === undefined ? undefined : cloneHistoryValue(bv),
          after: av === undefined ? undefined : cloneHistoryValue(av),
        });
      }
    }
  }

  // Animation tracks
  if (before.tracks !== after.tracks) {
    const trackIds = new Set<string>([
      ...Object.keys(before.tracks),
      ...Object.keys(after.tracks),
    ]);
    for (const id of trackIds) {
      const bt = before.tracks[id];
      const at = after.tracks[id];
      if (bt === at) continue;
      if (areHistoryValuesEqual(bt, at)) continue;
      changes.push({
        kind: 'track',
        objectId: id,
        before: bt ? cloneHistoryValue(bt) : null,
        after: at ? cloneHistoryValue(at) : null,
      });
    }
  }

  // Custom body animation clips
  if (before.customClips !== after.customClips) {
    const bClips = before.customClips ?? [];
    const aClips = after.customClips ?? [];
    const bMap = new Map<string, { clip: AnimationClipAsset; index: number }>();
    const aMap = new Map<string, { clip: AnimationClipAsset; index: number }>();
    for (let i = 0; i < bClips.length; i++) bMap.set(bClips[i].id, { clip: bClips[i], index: i });
    for (let i = 0; i < aClips.length; i++) aMap.set(aClips[i].id, { clip: aClips[i], index: i });

    for (const [id, info] of bMap.entries()) {
      if (!aMap.has(id)) {
        changes.push({
          kind: 'customClip',
          clipId: id,
          index: info.index,
          before: cloneHistoryValue(info.clip),
          after: null,
        });
      }
    }
    for (const [id, info] of aMap.entries()) {
      const bInfo = bMap.get(id);
      if (!bInfo) {
        changes.push({
          kind: 'customClip',
          clipId: id,
          index: info.index,
          before: null,
          after: cloneHistoryValue(info.clip),
        });
      } else if (bInfo.clip !== info.clip && !areHistoryValuesEqual(bInfo.clip, info.clip)) {
        changes.push({
          kind: 'customClip',
          clipId: id,
          index: info.index,
          before: cloneHistoryValue(bInfo.clip),
          after: cloneHistoryValue(info.clip),
        });
      }
    }
  }

  // Custom facial animation clips
  if (before.customFaceClips !== after.customFaceClips) {
    const bClips = before.customFaceClips ?? [];
    const aClips = after.customFaceClips ?? [];
    const bMap = new Map<string, { clip: FacialClipAsset; index: number }>();
    const aMap = new Map<string, { clip: FacialClipAsset; index: number }>();
    for (let i = 0; i < bClips.length; i++) bMap.set(bClips[i].id, { clip: bClips[i], index: i });
    for (let i = 0; i < aClips.length; i++) aMap.set(aClips[i].id, { clip: aClips[i], index: i });

    for (const [id, info] of bMap.entries()) {
      if (!aMap.has(id)) {
        changes.push({
          kind: 'customFaceClip',
          clipId: id,
          index: info.index,
          before: cloneHistoryValue(info.clip),
          after: null,
        });
      }
    }
    for (const [id, info] of aMap.entries()) {
      const bInfo = bMap.get(id);
      if (!bInfo) {
        changes.push({
          kind: 'customFaceClip',
          clipId: id,
          index: info.index,
          before: null,
          after: cloneHistoryValue(info.clip),
        });
      } else if (bInfo.clip !== info.clip && !areHistoryValuesEqual(bInfo.clip, info.clip)) {
        changes.push({
          kind: 'customFaceClip',
          clipId: id,
          index: info.index,
          before: cloneHistoryValue(bInfo.clip),
          after: cloneHistoryValue(info.clip),
        });
      }
    }
  }

  return changes;
}

function changeTargetKey(c: HistoryChange): string {
  switch (c.kind) {
    case 'projectName':
      return 'projectName';
    case 'timeline':
      return 'timeline';
    case 'object':
      return `object:${c.objectId}`;
    case 'objectField':
      return `objectField:${c.objectId}:${c.field}`;
    case 'track':
      return `track:${c.objectId}`;
    case 'customClip':
      return `customClip:${c.clipId}`;
    case 'customFaceClip':
      return `customFaceClip:${c.clipId}`;
  }
}

/** Merges two consecutive delta lists, preserving earliest `before` and latest `after`. */
function mergeChangeLists(prev: HistoryChange[], next: HistoryChange[]): HistoryChange[] {
  const merged = new Map<string, HistoryChange>();
  for (let i = 0; i < prev.length; i++) {
    const c = prev[i];
    merged.set(changeTargetKey(c), cloneHistoryValue(c));
  }
  for (let i = 0; i < next.length; i++) {
    const c = next[i];
    const key = changeTargetKey(c);
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, cloneHistoryValue(c));
    } else if (existing.kind === c.kind) {
      const combined = {
        ...existing,
        after: cloneHistoryValue(c.after),
      } as HistoryChange;
      if (areHistoryValuesEqual(combined.before, combined.after)) {
        merged.delete(key);
      } else {
        merged.set(key, combined);
      }
    } else {
      merged.set(key, cloneHistoryValue(c));
    }
  }
  return Array.from(merged.values());
}

/**
 * Applies a history entry forward (`redo`) or backward (`undo`) onto `project`,
 * returning a new project reference with all restored tracks cache-invalidated.
 * Handles malformed or outdated entries safely without throwing.
 */
export function applyHistoryChanges(
  project: StudioProject,
  changes: HistoryChange[],
  direction: 'undo' | 'redo',
): StudioProject {
  if (!Array.isArray(changes) || changes.length === 0) return project;

  let nextName = project.name;
  let nextTimeline = project.timeline;
  let nextObjects = project.objects;
  let objectsCopied = false;
  let nextTracks = project.tracks;
  let tracksCopied = false;
  let nextCustomClips = project.customClips;
  let customClipsCopied = false;
  let nextCustomFaceClips = project.customFaceClips;
  let customFaceClipsCopied = false;

  const ensureObjects = () => {
    if (!objectsCopied) {
      nextObjects = project.objects.slice();
      objectsCopied = true;
    }
  };
  const ensureTracks = () => {
    if (!tracksCopied) {
      nextTracks = { ...project.tracks };
      tracksCopied = true;
    }
  };
  const ensureCustomClips = () => {
    if (!customClipsCopied) {
      nextCustomClips = (project.customClips ?? []).slice();
      customClipsCopied = true;
    }
  };
  const ensureCustomFaceClips = () => {
    if (!customFaceClipsCopied) {
      nextCustomFaceClips = (project.customFaceClips ?? []).slice();
      customFaceClipsCopied = true;
    }
  };

  // Apply deletions/reverts in reverse order during undo so original indices line up cleanly.
  const start = direction === 'undo' ? changes.length - 1 : 0;
  const end = direction === 'undo' ? -1 : changes.length;
  const step = direction === 'undo' ? -1 : 1;

  // Apply full-object additions/deletions before field updates on undo/redo.
  const ordered: HistoryChange[] = [];
  for (let i = start; i !== end; i += step) {
    const c = changes[i];
    if (isValidChange(c)) ordered.push(c);
  }
  if (ordered.length === 0) return project;

  const objectRestores = ordered.filter((c) => c.kind === 'object');
  const others = ordered.filter((c) => c.kind !== 'object');
  const executionList = [...objectRestores, ...others];

  for (let i = 0; i < executionList.length; i++) {
    const change = executionList[i];
    switch (change.kind) {
      case 'projectName': {
        nextName = direction === 'undo' ? change.before : change.after;
        break;
      }
      case 'timeline': {
        const val = direction === 'undo' ? change.before : change.after;
        nextTimeline = cloneHistoryValue(val);
        break;
      }
      case 'object': {
        const targetVal = direction === 'undo' ? change.before : change.after;
        ensureObjects();
        const existingIdx = nextObjects.findIndex((o) => o.id === change.objectId);
        if (targetVal === null) {
          if (existingIdx !== -1) {
            nextObjects.splice(existingIdx, 1);
          }
        } else {
          const restored = cloneHistoryValue(targetVal);
          if (existingIdx !== -1) {
            nextObjects[existingIdx] = restored;
          } else {
            const insertIdx = Math.max(0, Math.min(nextObjects.length, change.index));
            nextObjects.splice(insertIdx, 0, restored);
          }
        }
        break;
      }
      case 'objectField': {
        ensureObjects();
        const idx = nextObjects.findIndex((o) => o.id === change.objectId);
        if (idx === -1) break;
        const val = direction === 'undo' ? change.before : change.after;
        const updated = { ...nextObjects[idx] } as unknown as Record<string, unknown>;
        if (val === undefined) {
          delete updated[change.field];
        } else {
          updated[change.field] = cloneHistoryValue(val);
        }
        nextObjects[idx] = updated as unknown as SceneObjectData;
        break;
      }
      case 'track': {
        const val = direction === 'undo' ? change.before : change.after;
        ensureTracks();
        const prevTrack = nextTracks[change.objectId];
        if (prevTrack) {
          invalidateTrackCache(prevTrack);
        }
        if (val === null) {
          delete nextTracks[change.objectId];
        } else {
          const restoredTrack = cloneHistoryValue(val);
          invalidateTrackCache(restoredTrack);
          nextTracks[change.objectId] = restoredTrack;
        }
        break;
      }
      case 'customClip': {
        const val = direction === 'undo' ? change.before : change.after;
        ensureCustomClips();
        const list = nextCustomClips!;
        const idx = list.findIndex((c) => c.id === change.clipId);
        if (val === null) {
          if (idx !== -1) list.splice(idx, 1);
        } else {
          const restored = cloneHistoryValue(val);
          if (idx !== -1) {
            list[idx] = restored;
          } else {
            const insertIdx = Math.max(0, Math.min(list.length, change.index));
            list.splice(insertIdx, 0, restored);
          }
        }
        break;
      }
      case 'customFaceClip': {
        const val = direction === 'undo' ? change.before : change.after;
        ensureCustomFaceClips();
        const list = nextCustomFaceClips!;
        const idx = list.findIndex((c) => c.id === change.clipId);
        if (val === null) {
          if (idx !== -1) list.splice(idx, 1);
        } else {
          const restored = cloneHistoryValue(val);
          if (idx !== -1) {
            list[idx] = restored;
          } else {
            const insertIdx = Math.max(0, Math.min(list.length, change.index));
            list.splice(insertIdx, 0, restored);
          }
        }
        break;
      }
    }
  }

  return {
    ...project,
    name: nextName,
    timeline: nextTimeline,
    objects: nextObjects,
    tracks: nextTracks,
    ...(customClipsCopied
      ? { customClips: nextCustomClips && nextCustomClips.length > 0 ? nextCustomClips : undefined }
      : {}),
    ...(customFaceClipsCopied
      ? {
          customFaceClips:
            nextCustomFaceClips && nextCustomFaceClips.length > 0 ? nextCustomFaceClips : undefined,
        }
      : {}),
  };
}

/**
 * Application-wide, delta-based, project-isolated Undo/Redo history manager.
 * Guarantees:
 *  - Compact before/after deltas (never clones full projects or GLB binaries).
 *  - Immutable cloned entries (later mutations cannot corrupt history).
 *  - Configurable entry-count and estimated-byte memory limits.
 *  - Automatic time-window coalescing for consecutive slider edits.
 *  - Atomic transaction grouping for multi-step operations.
 *  - Strict project isolation (history from project A can never affect project B).
 */
export class HistoryManager {
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private readonly defaultCoalesceWindowMs: number;
  private readonly maxCachedProjects: number;
  private readonly onChange?: (snapshot: HistorySnapshot) => void;

  private readonly buckets = new Map<string, ProjectHistoryBucket>();
  private activeProjectId: string;
  private activeTransaction: ActiveTransaction | null = null;
  private nextEntryId = 1;
  private touchSeq = 1;

  constructor(initialProjectId: string, options: HistoryManagerOptions = {}) {
    this.activeProjectId = initialProjectId;
    this.maxEntries = Math.max(1, Math.floor(options.maxEntries ?? DEFAULT_MAX_HISTORY_ENTRIES));
    this.maxBytes = Math.max(1024, Math.floor(options.maxBytes ?? DEFAULT_MAX_HISTORY_BYTES));
    this.defaultCoalesceWindowMs = Math.max(
      0,
      Math.floor(options.defaultCoalesceWindowMs ?? DEFAULT_COALESCE_WINDOW_MS),
    );
    this.maxCachedProjects = Math.max(
      1,
      Math.floor(options.maxCachedProjects ?? DEFAULT_MAX_CACHED_PROJECTS),
    );
    this.onChange = options.onChange;
    this.ensureBucket(initialProjectId);
  }

  private ensureBucket(projectId: string): ProjectHistoryBucket {
    let bucket = this.buckets.get(projectId);
    if (!bucket) {
      bucket = {
        projectId,
        undoStack: [],
        redoStack: [],
        bytes: 0,
        lastTouched: this.touchSeq++,
      };
      this.buckets.set(projectId, bucket);
      this.evictOldestBucketsIfNeeded();
    } else {
      bucket.lastTouched = this.touchSeq++;
    }
    return bucket;
  }

  private evictOldestBucketsIfNeeded(): void {
    while (this.buckets.size > this.maxCachedProjects) {
      let oldestId: string | null = null;
      let oldestTouch = Infinity;
      for (const [id, b] of this.buckets.entries()) {
        if (id === this.activeProjectId) continue;
        if (b.lastTouched < oldestTouch) {
          oldestTouch = b.lastTouched;
          oldestId = id;
        }
      }
      if (!oldestId) break;
      this.buckets.delete(oldestId);
    }
  }

  private getTotalBytes(): number {
    let total = 0;
    for (const b of this.buckets.values()) {
      total += b.bytes;
    }
    return total;
  }

  private enforceMemoryLimits(bucket: ProjectHistoryBucket): void {
    while (bucket.undoStack.length > this.maxEntries) {
      const removed = bucket.undoStack.shift();
      if (removed) bucket.bytes = Math.max(0, bucket.bytes - removed.estimatedBytes);
    }
    while (bucket.redoStack.length > this.maxEntries) {
      const removed = bucket.redoStack.shift();
      if (removed) bucket.bytes = Math.max(0, bucket.bytes - removed.estimatedBytes);
    }

    // First evict oldest entries from inactive project buckets, then oldest undo entries in active bucket
    while (this.getTotalBytes() > this.maxBytes) {
      let evicted = false;
      for (const [id, other] of this.buckets.entries()) {
        if (id === bucket.projectId) continue;
        if (other.undoStack.length > 0 || other.redoStack.length > 0) {
          this.buckets.delete(id);
          evicted = true;
          break;
        }
      }
      if (evicted) continue;

      if (bucket.undoStack.length > 1) {
        const removed = bucket.undoStack.shift();
        if (removed) bucket.bytes = Math.max(0, bucket.bytes - removed.estimatedBytes);
      } else if (bucket.redoStack.length > 0) {
        const removed = bucket.redoStack.shift();
        if (removed) bucket.bytes = Math.max(0, bucket.bytes - removed.estimatedBytes);
      } else {
        break;
      }
    }
  }

  private emit(): void {
    this.onChange?.(this.getSnapshot());
  }

  getActiveProjectId(): string {
    return this.activeProjectId;
  }

  getSnapshot(): HistorySnapshot {
    const bucket = this.ensureBucket(this.activeProjectId);
    const topUndo = bucket.undoStack[bucket.undoStack.length - 1] ?? null;
    const topRedo = bucket.redoStack[bucket.redoStack.length - 1] ?? null;
    return {
      projectId: this.activeProjectId,
      canUndo: bucket.undoStack.length > 0,
      canRedo: bucket.redoStack.length > 0,
      undoCount: bucket.undoStack.length,
      redoCount: bucket.redoStack.length,
      undoLabel: topUndo ? topUndo.label : null,
      redoLabel: topRedo ? topRedo.label : null,
      estimatedBytes: bucket.bytes,
    };
  }

  canUndo(): boolean {
    const bucket = this.buckets.get(this.activeProjectId);
    return Boolean(bucket && bucket.undoStack.length > 0);
  }

  canRedo(): boolean {
    const bucket = this.buckets.get(this.activeProjectId);
    return Boolean(bucket && bucket.redoStack.length > 0);
  }

  /**
   * Switches the active project context without mixing undo/redo stacks.
   * When `resetTarget` is true (e.g. brand-new or freshly imported copy), clears that project's stack.
   */
  setActiveProject(projectId: string, resetTarget = false): void {
    this.activeTransaction = null;
    this.activeProjectId = projectId;
    if (resetTarget) {
      this.buckets.delete(projectId);
    }
    this.ensureBucket(projectId);
    this.emit();
  }

  /** Clears history for one project (or the active project when omitted). */
  clearProject(projectId?: string): void {
    const id = projectId ?? this.activeProjectId;
    this.activeTransaction =
      this.activeTransaction?.projectId === id ? null : this.activeTransaction;
    this.buckets.delete(id);
    if (id === this.activeProjectId) {
      this.ensureBucket(id);
      this.emit();
    }
  }

  /** Clears all cached project histories. */
  clearAll(): void {
    this.activeTransaction = null;
    this.buckets.clear();
    this.ensureBucket(this.activeProjectId);
    this.emit();
  }

  /** Begins an explicit grouped transaction (all edits until commit become one undo step). */
  beginTransaction(baseProject: StudioProject, label: string, coalesceKey?: string): void {
    if (baseProject.id !== this.activeProjectId) return;
    this.activeTransaction = {
      projectId: baseProject.id,
      label,
      coalesceKey,
      baseProject,
      timestamp: Date.now(),
    };
  }

  /** Commits the active grouped transaction as a single undoable entry. */
  commitTransaction(finalProject: StudioProject): boolean {
    const tx = this.activeTransaction;
    this.activeTransaction = null;
    if (!tx || tx.projectId !== finalProject.id || finalProject.id !== this.activeProjectId) {
      return false;
    }
    return this.recordTransition(tx.baseProject, finalProject, {
      label: tx.label,
      coalesceKey: tx.coalesceKey,
      coalesceWindowMs: 0,
      timestamp: tx.timestamp,
    });
  }

  cancelTransaction(): void {
    this.activeTransaction = null;
  }

  /**
   * Computes deltas between `before` and `after` and pushes a reversible entry if non-empty.
   * Clears redo history on new edits (ignoring pure no-ops).
   */
  recordTransition(
    before: StudioProject,
    after: StudioProject,
    options: HistoryRecordOptions,
  ): boolean {
    if (before.id !== after.id || before.id !== this.activeProjectId) {
      return false;
    }
    // Defer recording individual edits while an explicit outer transaction is open
    if (this.activeTransaction && this.activeTransaction.projectId === before.id) {
      return false;
    }
    const changes = diffProjectChanges(before, after);
    if (changes.length === 0) return false;
    return this.pushChanges(changes, options);
  }

  private pushChanges(changes: HistoryChange[], options: HistoryRecordOptions): boolean {
    if (changes.length === 0) return false;
    const bucket = this.ensureBucket(this.activeProjectId);
    const now = options.timestamp ?? Date.now();
    const coalesceWindow = options.coalesceWindowMs ?? this.defaultCoalesceWindowMs;

    // Clear redo history on any genuine new edit
    if (bucket.redoStack.length > 0) {
      for (let i = 0; i < bucket.redoStack.length; i++) {
        bucket.bytes = Math.max(0, bucket.bytes - bucket.redoStack[i].estimatedBytes);
      }
      bucket.redoStack.length = 0;
    }

    const top = bucket.undoStack[bucket.undoStack.length - 1];
    if (
      top &&
      options.coalesceKey &&
      top.coalesceKey === options.coalesceKey &&
      coalesceWindow > 0 &&
      now - top.timestamp <= coalesceWindow
    ) {
      const mergedChanges = mergeChangeLists(top.changes, changes);
      bucket.bytes = Math.max(0, bucket.bytes - top.estimatedBytes);
      if (mergedChanges.length === 0) {
        // User slid back to exact starting value -> drop the resulting no-op entry!
        bucket.undoStack.pop();
        this.emit();
        return false;
      }
      const nextBytes = estimateBytes(mergedChanges);
      top.changes = mergedChanges;
      top.label = options.label;
      top.timestamp = now;
      top.estimatedBytes = nextBytes;
      bucket.bytes += nextBytes;
      this.enforceMemoryLimits(bucket);
      this.emit();
      return true;
    }

    const bytes = estimateBytes(changes);
    const entry: HistoryEntry = {
      id: this.nextEntryId++,
      label: options.label,
      timestamp: now,
      coalesceKey: options.coalesceKey,
      estimatedBytes: bytes,
      changes,
    };
    bucket.undoStack.push(entry);
    bucket.bytes += bytes;
    this.enforceMemoryLimits(bucket);
    this.emit();
    return true;
  }

  /**
   * Reverts the most recent undo entry for `currentProject`.
   * Returns `{ project, entry }` on success, or `null` when nothing can be undone.
   */
  undo(currentProject: StudioProject): { project: StudioProject; entry: HistoryEntry } | null {
    if (currentProject.id !== this.activeProjectId) return null;
    this.activeTransaction = null;
    const bucket = this.ensureBucket(this.activeProjectId);
    const entry = bucket.undoStack.pop();
    if (!entry) return null;

    const nextProject = applyHistoryChanges(currentProject, entry.changes, 'undo');
    bucket.redoStack.push(entry);
    this.enforceMemoryLimits(bucket);
    this.emit();
    return { project: nextProject, entry };
  }

  /**
   * Re-applies the most recent undone entry for `currentProject`.
   * Returns `{ project, entry }` on success, or `null` when nothing can be redone.
   */
  redo(currentProject: StudioProject): { project: StudioProject; entry: HistoryEntry } | null {
    if (currentProject.id !== this.activeProjectId) return null;
    this.activeTransaction = null;
    const bucket = this.ensureBucket(this.activeProjectId);
    const entry = bucket.redoStack.pop();
    if (!entry) return null;

    const nextProject = applyHistoryChanges(currentProject, entry.changes, 'redo');
    bucket.undoStack.push(entry);
    this.enforceMemoryLimits(bucket);
    this.emit();
    return { project: nextProject, entry };
  }
}
