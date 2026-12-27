import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Box, Clapperboard, Layers, SlidersHorizontal, X } from 'lucide-react';
import {
  ActiveRigGizmoTarget,
  AnimationClipInstance,
  BoneTransformData,
  CameraPreset,
  CharacterAppearance,
  CharacterFace,
  CharacterPhysicsSettings,
  CharacterProportions,
  EmbeddedClipInfo,
  EmbeddedPlaybackState,
  FacePoseData,
  FacialClipAsset,
  GazeTargetData,
  HandGestureId,
  IKChainId,
  InspectorTab,
  InterpolationMode,
  MobilePanelTab,
  PhonemeKeyframe,
  PrimitiveKind,
  ProceduralFaceSettings,
  RigInfo,
  SceneObjectData,
  SecondaryMotionSettings,
  StudioProject,
  TimelineConfig,
  ToastMessage,
  TransformData,
  TransformMode,
  TransformSpace,
  Vec3,
  cloneBoneTransform,
  cloneTransform,
  createDefaultProject,
  createSampleWaveProject,
  createId,
  createIdentityTransform,
} from './types/studio';
import type { ClipAddMode } from './components/AnimationPanel';
import { sanitizeCharacterFace } from './engine/characterFace';
import { SceneController } from './engine/sceneController';
import {
  evaluateBonePosesAtFrame,
  evaluateCombinedFaceAtFrame,
  evaluateMorphWeightsAtFrame,
  evaluateTrackAtFrame,
  hasBoneKeyframeAtFrame,
  hasFaceKeyframeAtFrame,
  hasKeyframeAtFrame,
  moveKeyframe,
  removeBoneKeyframe,
  removeFaceKeyframe,
  removeKeyframe,
  updateKeyframeInterpolation,
  upsertBoneKeyframe,
  upsertEyeKeyframe,
  upsertFaceKeyframe,
  upsertKeyframe,
  upsertMorphKeyframe,
  upsertMouthKeyframe,
  upsertSingleBoneKeyframe,
} from './engine/animationEngine';
import { HUMANOID_IK_CHAINS } from './engine/humanoidRig';
import { buildHandGesturePoses } from './engine/handGestures';
import {
  cloneFacePose,
  composeFinalFacePose,
  createDefaultFacePose,
  createDefaultGazeTarget,
  evaluatePhonemeTrackAtFrame,
  evaluateProceduralFaceOffset,
  upgradeFacePose,
} from './engine/facialRig';
import { findClipById, getAllClips } from './engine/animationLibrary';
import {
  bakeLayersToKeyframes,
  createCustomClipFromTrack,
  evaluateClipAtLocalFrame,
} from './engine/clipBlender';
import { evaluateSceneAtFrame } from './engine/frameEvaluator';
import { parseGltfBuffer } from './engine/gltfManager';
import { disposeObjectSubtree } from './engine/proceduralAssets';
import {
  cleanupOrphanedAssets,
  collectProjectAssetIds,
  deleteAssetBinary,
  exportProjectToJSON,
  loadAssetBinary,
  loadProject,
  parseProjectJSON,
  requestPersistentStorage,
  saveAssetBinary,
  saveProject,
} from './storage/projectStore';
import {
  buildPortableProjectPackage,
  downloadPortablePackage,
  importPortableProjectPackage,
} from './storage/portableProject';
import { SaveCoordinator, SaveStatus } from './storage/saveCoordinator';
import {
  HistoryManager,
  HistoryRecordOptions,
  HistorySnapshot,
  cloneHistoryValue,
} from './storage/historyManager';
import { TopToolbar } from './components/TopToolbar';
import { ViewportHUD } from './components/ViewportHUD';
import { SceneHierarchy } from './components/SceneHierarchy';
import { PropertiesPanel } from './components/PropertiesPanel';
import { TimelinePanel } from './components/TimelinePanel';
import { ProjectsModal } from './components/ProjectsModal';
import { VideoExportModal } from './components/VideoExportModal';
import { StudioToast } from './components/StudioToast';

const PRIMITIVE_COLORS: Record<PrimitiveKind, string> = {
  box: '#5a7fa6',
  sphere: '#c87355',
  cylinder: '#5a9a7d',
};

export default function App() {
  const [project, setProject] = useState<StudioProject>(() => createDefaultProject());
  const [selectedId, setSelectedId] = useState<string | null>('char_demo_humanoid');
  const [currentFrame, setCurrentFrame] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [transformMode, setTransformMode] = useState<TransformMode>('translate');
  const [transformSpace, setTransformSpace] = useState<TransformSpace>('world');
  const [gridVisible, setGridVisible] = useState<boolean>(true);
  const [hasUnsavedChanges, setHasUnsavedChangesState] = useState<boolean>(false);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');
  const [saveErrorMessage, setSaveErrorMessage] = useState<string | null>(null);
  const [contextLost, setContextLost] = useState<boolean>(false);

  // Panels & modals
  const [leftPanelOpen, setLeftPanelOpen] = useState<boolean>(true);
  const [rightPanelOpen, setRightPanelOpen] = useState<boolean>(true);
  const [timelineCollapsed, setTimelineCollapsed] = useState<boolean>(false);
  const [mobileTab, setMobileTab] = useState<MobilePanelTab>('viewport');
  const [loadModalOpen, setLoadModalOpen] = useState<boolean>(false);
  const [exportModalOpen, setExportModalOpen] = useState<boolean>(false);
  const [isExportingVideo, setIsExportingVideo] = useState<boolean>(false);
  const isExportingVideoRef = useRef<boolean>(false);
  isExportingVideoRef.current = isExportingVideo;
  const [pendingReplaceAction, setPendingReplaceAction] = useState<
    | { kind: 'new' }
    | { kind: 'sample' }
    | { kind: 'load'; projectId: string; projectName?: string }
    | { kind: 'import'; file: File }
    | { kind: 'importPortable'; file: File }
    | null
  >(null);
  const [portableStatusMessage, setPortableStatusMessage] = useState<string | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  // Version 0.2 & 0.3 Rigging, Face & Animation State
  const [rigInfos, setRigInfos] = useState<Record<string, RigInfo>>({});
  const [selectedBoneName, setSelectedBoneName] = useState<string | null>(null);
  const [activeGizmoTarget, setActiveGizmoTarget] = useState<ActiveRigGizmoTarget>({
    kind: 'object',
  });
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('object');
  const [coordAxesByObject, setCoordAxesByObject] = useState<Record<string, boolean>>({});
  const [collidersByObject, setCollidersByObject] = useState<Record<string, boolean>>({});
  const [liveBonePose, setLiveBonePose] = useState<BoneTransformData | null>(null);
  const [embeddedPlaybackByObject, setEmbeddedPlaybackByObject] = useState<
    Record<string, EmbeddedPlaybackState>
  >({});
  const [embeddedClipsByObject, setEmbeddedClipsByObject] = useState<
    Record<string, EmbeddedClipInfo[]>
  >({});

  // Live A <-> B blend preview state
  const [blendPreviewActive, setBlendPreviewActive] = useState<boolean>(false);
  const [blendPreviewA, setBlendPreviewA] = useState<string>('builtin_idle');
  const [blendPreviewB, setBlendPreviewB] = useState<string>('builtin_walk');
  const [blendPreviewWeight, setBlendPreviewWeight] = useState<number>(0.5);

  // Live preview transform (shows gizmo dragging or interpolated keyframe values smoothly)
  const [livePreviewTransform, setLivePreviewTransform] = useState<TransformData | null>(null);

  const canvasMountRef = useRef<HTMLDivElement>(null);
  const controllerRef = useRef<SceneController | null>(null);
  const projectRef = useRef<StudioProject>(project);
  const selectedIdRef = useRef<string | null>(selectedId);
  const selectedBoneRef = useRef<string | null>(selectedBoneName);
  const activeGizmoRef = useRef<ActiveRigGizmoTarget>(activeGizmoTarget);
  const blendPreviewRef = useRef({
    active: blendPreviewActive,
    clipA: blendPreviewA,
    clipB: blendPreviewB,
    weight: blendPreviewWeight,
  });
  const rigInfosRef = useRef<Record<string, RigInfo>>(rigInfos);
  const currentFrameRef = useRef<number>(currentFrame);
  const isPlayingRef = useRef<boolean>(isPlaying);
  const livePreviewRef = useRef<TransformData | null>(livePreviewTransform);
  const toastSeqRef = useRef<number>(1);
  const hasUnsavedChangesRef = useRef<boolean>(hasUnsavedChanges);
  const autosaveTimerRef = useRef<number | null>(null);
  const lastSavedAssetIdsRef = useRef<Set<string>>(new Set());
  const saveCoordinatorRef = useRef<SaveCoordinator | null>(null);
  if (!saveCoordinatorRef.current) {
    saveCoordinatorRef.current = new SaveCoordinator(saveProject, (state) => {
      setHasUnsavedChangesState(state.hasUnsavedChanges);
      setIsSaving(state.inFlight);
      setSaveStatus(state.status);
      setSaveErrorMessage(state.lastError);
    });
  }
  const [historySnapshot, setHistorySnapshot] = useState<HistorySnapshot>(() => ({
    projectId: project.id,
    canUndo: false,
    canRedo: false,
    undoCount: 0,
    redoCount: 0,
    undoLabel: null,
    redoLabel: null,
    estimatedBytes: 0,
  }));
  const historyRef = useRef<HistoryManager | null>(null);
  if (!historyRef.current) {
    historyRef.current = new HistoryManager(project.id, {
      onChange: (snap) => setHistorySnapshot(snap),
    });
  }

  projectRef.current = project;
  selectedIdRef.current = selectedId;
  selectedBoneRef.current = selectedBoneName;
  activeGizmoRef.current = activeGizmoTarget;
  blendPreviewRef.current = {
    active: blendPreviewActive,
    clipA: blendPreviewA,
    clipB: blendPreviewB,
    weight: blendPreviewWeight,
  };
  rigInfosRef.current = rigInfos;
  currentFrameRef.current = currentFrame;
  isPlayingRef.current = isPlaying;
  livePreviewRef.current = livePreviewTransform;
  hasUnsavedChangesRef.current = hasUnsavedChanges;

  const setHasUnsavedChanges = useCallback((dirty: boolean) => {
    const coord = saveCoordinatorRef.current;
    if (!coord) {
      setHasUnsavedChangesState(dirty);
      return;
    }
    if (dirty) {
      coord.markDirty();
    } else {
      coord.reset(false);
    }
  }, []);

  /**
   * Central mutation commit path for all undoable project edits.
   * Reads `projectRef.current` synchronously so rapid consecutive edits never lose deltas.
   */
  const commitProjectEdit = useCallback(
    (
      updater: (prev: StudioProject) => StudioProject,
      historyOptions: HistoryRecordOptions,
      options?: { markDirtyOnNoop?: boolean },
    ): StudioProject => {
      const prev = projectRef.current;
      const next = updater(prev);
      if (next === prev) {
        if (options?.markDirtyOnNoop) {
          setHasUnsavedChanges(true);
        }
        return prev;
      }
      projectRef.current = next;
      setProject(next);
      const recorded = historyRef.current?.recordTransition(prev, next, historyOptions) ?? false;
      if (recorded || options?.markDirtyOnNoop) {
        setHasUnsavedChanges(true);
      }
      return next;
    },
    [setHasUnsavedChanges],
  );

  const clearAutosaveTimer = useCallback(() => {
    if (autosaveTimerRef.current !== null) {
      window.clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
  }, []);

  const pushToast = useCallback((kind: ToastMessage['kind'], message: string) => {
    const id = toastSeqRef.current++;
    setToasts((prev) => [...prev.slice(-3), { id, kind, message }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4200);
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  // Request persistent storage gracefully when supported (best-effort, non-blocking)
  useEffect(() => {
    void requestPersistentStorage();
  }, []);

  // Warn before closing/reloading the browser tab only when there are unsaved changes
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!hasUnsavedChangesRef.current) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);

  const evaluateAllAtFrame = useCallback(
    (
      proj: StudioProject,
      frame: number,
    ): {
      transforms: Record<string, TransformData>;
      bonePoses: Record<string, Record<string, BoneTransformData> | null>;
      facePoses: Record<string, FacePoseData | null>;
      morphWeights: Record<string, Record<string, number> | null>;
    } => {
      const evaluated = evaluateSceneAtFrame(proj, frame, {
        allClips: getAllClips(proj.customClips),
        blendPreview: blendPreviewRef.current,
        selectedObjectId: selectedIdRef.current,
      });
      return {
        transforms: evaluated.transforms,
        bonePoses: evaluated.bonePoses,
        facePoses: evaluated.facePoses,
        morphWeights: evaluated.morphWeights,
      };
    },
    [],
  );

  const buildDeterministicOptions = useCallback(
    (
      proj: StudioProject,
      frame: number,
      mode: 'play' | 'scrub' | 'pause' | 'seek' | 'pose',
    ) => {
      const objectIndices: Record<string, number> = {};
      for (let i = 0; i < proj.objects.length; i++) {
        objectIndices[proj.objects[i].id] = i;
      }
      return {
        mode,
        deterministic: {
          frame,
          fps: Math.max(1, proj.timeline.fps),
          durationFrames: Math.max(1, proj.timeline.duration),
          loop: proj.timeline.loop,
          allClips: getAllClips(proj.customClips),
          tracks: proj.tracks,
          blendPreview: { ...blendPreviewRef.current },
          selectedObjectId: selectedIdRef.current,
          objectIndices,
        },
      };
    },
    [],
  );

  // Mount Three.js SceneController exactly once
  useEffect(() => {
    const mount = canvasMountRef.current;
    if (!mount) return;

    const controller = new SceneController(mount, {
      onSelectObject: (objectId) => {
        setSelectedId((prev) => {
          if (prev !== objectId) {
            setSelectedBoneName(null);
            setActiveGizmoTarget({ kind: 'object' });
            setLiveBonePose(null);
          }
          return objectId;
        });
        setLivePreviewTransform(null);
      },
      onSelectBone: (objectId, boneName) => {
        setSelectedId(objectId);
        setSelectedBoneName(boneName);
        setActiveGizmoTarget(boneName ? { kind: 'bone', boneName } : { kind: 'object' });
        setLiveBonePose(null);
        if (boneName) {
          setInspectorTab('rig');
          const boneMeta = rigInfosRef.current[objectId]?.bones.find((b) => b.name === boneName);
          if (boneMeta && !boneMeta.canTranslate) {
            setTransformMode((m) => (m === 'select' ? 'select' : 'rotate'));
          } else {
            setTransformMode((m) => (m === 'scale' ? 'rotate' : m));
          }
        }
      },
      onSelectIKHandle: (objectId, chainId, role) => {
        setSelectedId(objectId);
        setSelectedBoneName(null);
        setLiveBonePose(null);
        setActiveGizmoTarget({ kind: role === 'target' ? 'ikTarget' : 'ikPole', chainId });
        setTransformMode('translate');
        setInspectorTab('rig');
      },
      onIKHandleChange: (objectId, chainId, role, localPosition, isFinal) => {
        if (isFinal) {
          setIsPlaying(false);
          commitProjectEdit(
            (prev) => ({
              ...prev,
              objects: prev.objects.map((o) => {
                if (o.id !== objectId) return o;
                const prevChain = o.ikTargets?.[chainId] ?? {
                  enabled: true,
                  target: HUMANOID_IK_CHAINS[chainId].defaultTarget,
                  poleOffset: HUMANOID_IK_CHAINS[chainId].defaultPole,
                };
                return {
                  ...o,
                  ikTargets: {
                    ...(o.ikTargets ?? {}),
                    [chainId]: {
                      enabled: true,
                      target: role === 'target' ? { ...localPosition } : prevChain.target,
                      poleOffset:
                        role === 'pole'
                          ? { ...localPosition }
                          : prevChain.poleOffset ?? HUMANOID_IK_CHAINS[chainId].defaultPole,
                    },
                  },
                };
              }),
            }),
            { label: `Move ${HUMANOID_IK_CHAINS[chainId].label} IK ${role}` },
          );
        }
      },
      onSelectGazeTarget: (objectId) => {
        setSelectedId(objectId);
        setSelectedBoneName(null);
        setLiveBonePose(null);
        setActiveGizmoTarget({ kind: 'gazeTarget' });
        setTransformMode('translate');
        setInspectorTab('face');
      },
      onGazeTargetChange: (objectId, worldPosition, isFinal) => {
        if (isFinal) {
          setIsPlaying(false);
          commitProjectEdit(
            (prev) => ({
              ...prev,
              objects: prev.objects.map((o) => {
                if (o.id !== objectId) return o;
                const prevGaze = o.gazeTarget ?? createDefaultGazeTarget();
                return {
                  ...o,
                  gazeTarget: {
                    ...prevGaze,
                    enabled: true,
                    target: { ...worldPosition },
                  },
                };
              }),
            }),
            { label: 'Move eye gaze target' },
          );
        }
      },
      onRigReady: (objectId, rigInfo) => {
        setRigInfos((prev) => {
          if (!rigInfo) {
            if (!(objectId in prev)) return prev;
            const next = { ...prev };
            delete next[objectId];
            return next;
          }
          return { ...prev, [objectId]: rigInfo };
        });
      },
      onTransformChange: (objectId, transform, isFinal) => {
        setLivePreviewTransform(transform);
        if (isFinal) {
          setIsPlaying(false);
          const frame = Math.round(currentFrameRef.current);
          commitProjectEdit(
            (prev) => {
              const shouldUpdateKey = hasKeyframeAtFrame(prev.tracks, objectId, frame);
              return {
                ...prev,
                objects: prev.objects.map((o) =>
                  o.id === objectId ? { ...o, transform: cloneTransform(transform) } : o,
                ),
                tracks: shouldUpdateKey
                  ? upsertKeyframe(
                      prev.tracks,
                      objectId,
                      frame,
                      transform,
                      prev.tracks[objectId]?.keyframes.find((k) => k.frame === frame)
                        ?.interpolation ?? prev.timeline.defaultInterpolation,
                    )
                  : prev.tracks,
              };
            },
            { label: 'Transform object' },
          );
        }
      },
      onBoneTransformChange: (objectId, boneName, boneTransform, isFinal) => {
        setLiveBonePose(boneTransform);
        if (isFinal) {
          setIsPlaying(false);
          const frame = Math.round(currentFrameRef.current);
          const controller = controllerRef.current;
          const hadActiveEmbedded = Boolean(controller?.isEmbeddedClipActive(objectId));
          const capturedPoses = hadActiveEmbedded
            ? controller?.captureAndStopEmbeddedClip(objectId, boneName, boneTransform) ?? null
            : null;
          let switchedFromClip = hadActiveEmbedded;
          commitProjectEdit(
            (prev) => {
              const targetObj = prev.objects.find((o) => o.id === objectId);
              if (targetObj?.playEmbeddedClip) {
                switchedFromClip = true;
              }
              const shouldUpdateBoneKey = hasBoneKeyframeAtFrame(
                prev.tracks,
                objectId,
                boneName,
                frame,
              );
              return {
                ...prev,
                objects: prev.objects.map((o) => {
                  if (o.id !== objectId) return o;
                  const nextBonePoses = capturedPoses
                    ? capturedPoses
                    : {
                        ...(o.bonePoses ?? {}),
                        [boneName]: cloneBoneTransform(boneTransform),
                      };
                  return {
                    ...o,
                    playEmbeddedClip: false,
                    bonePoses: nextBonePoses,
                  };
                }),
                tracks: shouldUpdateBoneKey
                  ? upsertSingleBoneKeyframe(
                      prev.tracks,
                      objectId,
                      frame,
                      boneName,
                      boneTransform,
                      targetObj?.transform ?? createIdentityTransform(),
                      prev.timeline.defaultInterpolation,
                    )
                  : prev.tracks,
              };
            },
            { label: `Pose ${boneName}` },
          );
          if (switchedFromClip) {
            pushToast('info', 'Captured current pose and switched to manual mode.');
          }
        }
      },
      onContextLost: (lost) => {
        setContextLost(lost);
        if (lost) {
          pushToast('error', 'WebGL graphics context was interrupted. Waiting to restore...');
        } else {
          pushToast('info', 'WebGL graphics context restored.');
        }
      },
      onAssetMetaUpdate: (objectId, meta) => {
        if (!meta) return;
        if (meta.embeddedClipInfos) {
          setEmbeddedClipsByObject((prev) => ({
            ...prev,
            [objectId]: meta.embeddedClipInfos ?? [],
          }));
        }
        setProject((prev) => ({
          ...prev,
          objects: prev.objects.map((o) => (o.id === objectId ? { ...o, modelMeta: meta } : o)),
        }));
      },
      onEmbeddedPlaybackChange: (objectId, state) => {
        setEmbeddedPlaybackByObject((prev) => {
          const existing = prev[objectId];
          if (
            existing &&
            existing.clipName === state.clipName &&
            existing.status === state.status &&
            existing.timeSec === state.timeSec &&
            existing.durationSec === state.durationSec &&
            existing.speed === state.speed &&
            existing.loop === state.loop
          ) {
            return prev;
          }
          return { ...prev, [objectId]: state };
        });
      },
      onAssetLoadError: (_objectId, objectName, reason) => {
        pushToast('error', `Could not restore "${objectName}": ${reason}`);
      },
    });

    controllerRef.current = controller;

    // Initial scene hydration
    const initialProj = projectRef.current;
    controller.syncObjects(initialProj.objects, async (assetId) => {
      const rec = await loadAssetBinary(assetId);
      return rec ? rec.data : null;
    });
    controller.setSelectedObject(selectedIdRef.current);
    controller.setTransformMode('translate');

    return () => {
      controller.dispose();
      controllerRef.current = null;
    };
  }, [commitProjectEdit, pushToast]);

  // Sync project objects into Three.js whenever objects list changes
  useEffect(() => {
    const controller = controllerRef.current;
    if (!controller) return;
    controller.syncObjects(project.objects, async (assetId) => {
      const rec = await loadAssetBinary(assetId);
      return rec ? rec.data : null;
    });
    // Re-apply evaluated poses for current frame after sync so animated objects & skeletons stay consistent
    const evaluated = evaluateAllAtFrame(project, currentFrameRef.current);
    const selId = selectedIdRef.current;
    if (selId && livePreviewRef.current) {
      evaluated.transforms[selId] = livePreviewRef.current;
    }
    const fps = Math.max(1, project.timeline.fps);
    controller.applyTimelineTransforms(
      evaluated.transforms,
      currentFrameRef.current / fps,
      evaluated.bonePoses,
      evaluated.facePoses,
      evaluated.morphWeights,
      buildDeterministicOptions(
        project,
        currentFrameRef.current,
        isPlayingRef.current ? 'play' : 'pause',
      ),
    );
  }, [
    project.objects,
    project.tracks,
    project.timeline.fps,
    project.timeline.duration,
    project.timeline.loop,
    project.customClips,
    blendPreviewActive,
    blendPreviewA,
    blendPreviewB,
    blendPreviewWeight,
    evaluateAllAtFrame,
    buildDeterministicOptions,
  ]);

  // Sync selection, bone selection, IK handle gizmo target, mode, space, and grid visibility
  useEffect(() => {
    if (
      selectedId &&
      (activeGizmoTarget.kind === 'ikTarget' ||
        activeGizmoTarget.kind === 'ikPole' ||
        activeGizmoTarget.kind === 'gazeTarget')
    ) {
      controllerRef.current?.setActiveGizmoTarget(selectedId, activeGizmoTarget);
    } else if (selectedBoneName && selectedId) {
      controllerRef.current?.setSelectedBone(selectedId, selectedBoneName);
    } else {
      controllerRef.current?.setSelectedObject(selectedId);
    }
  }, [selectedId, selectedBoneName, activeGizmoTarget]);

  useEffect(() => {
    controllerRef.current?.setTransformMode(transformMode);
  }, [transformMode]);

  useEffect(() => {
    controllerRef.current?.setTransformSpace(transformSpace);
  }, [transformSpace]);

  useEffect(() => {
    controllerRef.current?.setGridVisible(gridVisible);
  }, [gridVisible]);

  // Timeline playback RAF loop (Three.js updates at full frame rate; React UI readouts sync when integer frame changes for smooth Android performance)
  useEffect(() => {
    if (!isPlaying) return;

    let rafId = 0;
    let lastMs = performance.now();
    let floatFrame = currentFrameRef.current;
    let lastUiFrame = Math.round(floatFrame);

    const tick = (now: number) => {
      if (!isPlayingRef.current) return;
      const dt = Math.min(0.1, Math.max(0, (now - lastMs) / 1000));
      lastMs = now;

      const proj = projectRef.current;
      const fps = Math.max(1, proj.timeline.fps);
      const duration = Math.max(1, proj.timeline.duration);

      let loopWrapped = false;
      floatFrame += dt * fps;
      if (floatFrame > duration) {
        if (proj.timeline.loop) {
          floatFrame = floatFrame % duration;
          loopWrapped = true;
        } else {
          floatFrame = duration;
          const endEval = evaluateAllAtFrame(proj, duration);
          controllerRef.current?.applyTimelineTransforms(
            endEval.transforms,
            duration / fps,
            endEval.bonePoses,
            endEval.facePoses,
            endEval.morphWeights,
            buildDeterministicOptions(proj, duration, 'pause'),
          );
          setCurrentFrame(duration);
          const selIdEnd = selectedIdRef.current;
          if (selIdEnd && endEval.transforms[selIdEnd] && proj.tracks[selIdEnd]) {
            setLivePreviewTransform(endEval.transforms[selIdEnd]);
          }
          setLiveBonePose(null);
          setIsPlaying(false);
          return;
        }
      }

      const evaluated = evaluateAllAtFrame(proj, floatFrame);
      controllerRef.current?.applyTimelineTransforms(
        evaluated.transforms,
        floatFrame / fps,
        evaluated.bonePoses,
        evaluated.facePoses,
        evaluated.morphWeights,
        buildDeterministicOptions(proj, floatFrame, loopWrapped ? 'seek' : 'play'),
      );

      const rounded = Math.round(floatFrame);
      if (rounded !== lastUiFrame) {
        lastUiFrame = rounded;
        setCurrentFrame(rounded);
        const selId = selectedIdRef.current;
        if (selId && evaluated.transforms[selId] && proj.tracks[selId]) {
          setLivePreviewTransform(evaluated.transforms[selId]);
        }
        setLiveBonePose(null);
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [isPlaying, evaluateAllAtFrame, buildDeterministicOptions]);

  // Seek playhead smoothly (pauses active playback so manual scrubbing never fights RAF loop)
  const handleSeekFrame = useCallback(
    (frame: number) => {
      if (isPlayingRef.current) {
        setIsPlaying(false);
      }
      const proj = projectRef.current;
      const clamped = Math.max(0, Math.min(proj.timeline.duration, frame));
      setCurrentFrame(clamped);
      const evaluated = evaluateAllAtFrame(proj, clamped);
      const fps = Math.max(1, proj.timeline.fps);
      controllerRef.current?.applyTimelineTransforms(
        evaluated.transforms,
        clamped / fps,
        evaluated.bonePoses,
        evaluated.facePoses,
        evaluated.morphWeights,
        buildDeterministicOptions(proj, clamped, 'scrub'),
      );

      const selId = selectedIdRef.current;
      if (selId && proj.tracks[selId] && evaluated.transforms[selId]) {
        setLivePreviewTransform(evaluated.transforms[selId]);
      } else {
        setLivePreviewTransform(null);
      }
      setLiveBonePose(null);
    },
    [evaluateAllAtFrame, buildDeterministicOptions],
  );

  // Undo / Redo actions integrated with SaveCoordinator and deterministic frame evaluator
  const applyRestoredProject = useCallback(
    (nextProj: StudioProject) => {
      setIsPlaying(false);
      setLivePreviewTransform(null);
      setLiveBonePose(null);
      projectRef.current = nextProj;
      setProject(nextProj);

      // Keep selection valid after undoing/redoing object creation or deletion
      const selId = selectedIdRef.current;
      if (selId && !nextProj.objects.some((o) => o.id === selId)) {
        setSelectedId(null);
        setSelectedBoneName(null);
        setActiveGizmoTarget({ kind: 'object' });
      }

      if (currentFrameRef.current > nextProj.timeline.duration) {
        setCurrentFrame(nextProj.timeline.duration);
      }

      const controller = controllerRef.current;
      if (controller) {
        controller.syncObjects(nextProj.objects, async (assetId) => {
          const rec = await loadAssetBinary(assetId);
          return rec ? rec.data : null;
        });
        const frame = Math.max(0, Math.min(nextProj.timeline.duration, currentFrameRef.current));
        const evaluated = evaluateAllAtFrame(nextProj, frame);
        controller.applyTimelineTransforms(
          evaluated.transforms,
          frame / Math.max(1, nextProj.timeline.fps),
          evaluated.bonePoses,
          evaluated.facePoses,
          evaluated.morphWeights,
          buildDeterministicOptions(nextProj, frame, 'pause'),
        );
      }
      setHasUnsavedChanges(true);
    },
    [buildDeterministicOptions, evaluateAllAtFrame, setHasUnsavedChanges],
  );

  const handleUndo = useCallback(() => {
    const res = historyRef.current?.undo(projectRef.current);
    if (!res) return;
    applyRestoredProject(res.project);
  }, [applyRestoredProject]);

  const handleRedo = useCallback(() => {
    const res = historyRef.current?.redo(projectRef.current);
    if (!res) return;
    applyRestoredProject(res.project);
  }, [applyRestoredProject]);

  // Add / Remove Keyframe (keyframes selected bone when a bone is active)
  const handleKeyframeBone = useCallback(
    (objectId: string, boneName: string) => {
      const targetObj = projectRef.current.objects.find((o) => o.id === objectId);
      if (!targetObj) return;
      const frame = Math.round(currentFrameRef.current);
      const livePose =
        controllerRef.current?.getLiveBonePose(objectId, boneName) ??
        targetObj.bonePoses?.[boneName] ??
        controllerRef.current?.getBoneRestPose(objectId, boneName) ?? {
          rotation: { x: 0, y: 0, z: 0 },
        };
      const mode = projectRef.current.timeline.defaultInterpolation;
      const controller = controllerRef.current;
      const hadActiveEmbedded = Boolean(controller?.isEmbeddedClipActive(objectId));
      const capturedPoses = hadActiveEmbedded
        ? controller?.captureAndStopEmbeddedClip(objectId, boneName, livePose) ?? null
        : null;
      const switchedFromClip = hadActiveEmbedded || Boolean(targetObj.playEmbeddedClip);

      commitProjectEdit(
        (prev) => ({
          ...prev,
          objects: prev.objects.map((o) => {
            if (o.id !== objectId) return o;
            return {
              ...o,
              playEmbeddedClip: false,
              bonePoses: capturedPoses
                ? capturedPoses
                : {
                    ...(o.bonePoses ?? {}),
                    [boneName]: cloneBoneTransform(livePose),
                  },
            };
          }),
          tracks: upsertSingleBoneKeyframe(
            prev.tracks,
            objectId,
            frame,
            boneName,
            livePose,
            targetObj.transform,
            mode,
          ),
        }),
        { label: `Keyframe ${boneName} (F${frame})` },
      );
      pushToast(
        'success',
        switchedFromClip
          ? `Keyframed ${boneName} at F${frame} (pose captured, manual mode).`
          : `Keyframed ${boneName} at frame ${frame}.`,
      );
    },
    [commitProjectEdit, pushToast],
  );

  const handleRemoveBoneKeyframe = useCallback(
    (objectId: string, boneName: string, frameOverride?: number) => {
      const frame = Math.round(frameOverride ?? currentFrameRef.current);
      setLiveBonePose(null);
      const nextProj = commitProjectEdit(
        (prev) => ({
          ...prev,
          tracks: removeBoneKeyframe(prev.tracks, objectId, frame, boneName),
        }),
        { label: `Delete ${boneName} keyframe (F${frame})` },
      );
      const evaluated = evaluateAllAtFrame(nextProj, currentFrameRef.current);
      controllerRef.current?.applyTimelineTransforms(
        evaluated.transforms,
        currentFrameRef.current / Math.max(1, nextProj.timeline.fps),
        evaluated.bonePoses,
        evaluated.facePoses,
        evaluated.morphWeights,
        buildDeterministicOptions(nextProj, currentFrameRef.current, 'pause'),
      );
    },
    [commitProjectEdit, evaluateAllAtFrame, buildDeterministicOptions],
  );

  const handleAddKeyframe = useCallback(() => {
    const selId = selectedIdRef.current;
    if (!selId) {
      pushToast('info', 'Select an object before adding a keyframe.');
      return;
    }
    const selBone = selectedBoneRef.current;
    if (selBone) {
      handleKeyframeBone(selId, selBone);
      return;
    }
    const targetObj = projectRef.current.objects.find((o) => o.id === selId);
    if (!targetObj) return;

    const frame = Math.round(currentFrameRef.current);
    const live = controllerRef.current?.getLiveTransform(selId) ?? targetObj.transform;
    const mode = projectRef.current.timeline.defaultInterpolation;

    commitProjectEdit(
      (prev) => ({
        ...prev,
        objects: prev.objects.map((o) =>
          o.id === selId ? { ...o, transform: cloneTransform(live) } : o,
        ),
        tracks: upsertKeyframe(prev.tracks, selId, frame, live, mode),
      }),
      { label: `Keyframe ${targetObj.name} (F${frame})` },
    );
    pushToast('success', `Keyframe saved for ${targetObj.name} at frame ${frame}.`);
  }, [commitProjectEdit, pushToast, handleKeyframeBone]);

  const handleRemoveKeyframe = useCallback(
    (frameOverride?: number) => {
      const selId = selectedIdRef.current;
      if (!selId) return;
      const frame = Math.round(frameOverride ?? currentFrameRef.current);
      setLivePreviewTransform(null);
      setLiveBonePose(null);
      const nextProj = commitProjectEdit(
        (prev) => ({
          ...prev,
          tracks: removeKeyframe(prev.tracks, selId, frame),
        }),
        { label: `Delete keyframe (F${frame})` },
      );
      const evaluated = evaluateAllAtFrame(nextProj, currentFrameRef.current);
      controllerRef.current?.applyTimelineTransforms(
        evaluated.transforms,
        currentFrameRef.current / Math.max(1, nextProj.timeline.fps),
        evaluated.bonePoses,
        evaluated.facePoses,
        evaluated.morphWeights,
        buildDeterministicOptions(nextProj, currentFrameRef.current, 'pause'),
      );
    },
    [commitProjectEdit, evaluateAllAtFrame, buildDeterministicOptions],
  );

  const handleMoveKeyframe = useCallback(
    (objectId: string, fromFrame: number, toFrame: number) => {
      setLivePreviewTransform(null);
      setLiveBonePose(null);
      const nextProj = commitProjectEdit(
        (prev) => ({
          ...prev,
          tracks: moveKeyframe(prev.tracks, objectId, fromFrame, toFrame, prev.timeline.duration),
        }),
        { label: `Move keyframe (F${Math.round(fromFrame)} → F${Math.round(toFrame)})` },
      );
      const evaluated = evaluateAllAtFrame(nextProj, toFrame);
      controllerRef.current?.applyTimelineTransforms(
        evaluated.transforms,
        toFrame / Math.max(1, nextProj.timeline.fps),
        evaluated.bonePoses,
        evaluated.facePoses,
        evaluated.morphWeights,
        buildDeterministicOptions(nextProj, toFrame, 'pause'),
      );
    },
    [commitProjectEdit, evaluateAllAtFrame, buildDeterministicOptions],
  );

  const handleChangeInterpolation = useCallback(
    (mode: InterpolationMode) => {
      const selId = selectedIdRef.current;
      const frame = Math.round(currentFrameRef.current);
      setLivePreviewTransform(null);
      setLiveBonePose(null);
      const nextProj = commitProjectEdit(
        (prev) => {
          const nextTracks =
            selId && hasKeyframeAtFrame(prev.tracks, selId, frame)
              ? updateKeyframeInterpolation(prev.tracks, selId, frame, mode)
              : prev.tracks;
          return {
            ...prev,
            timeline: { ...prev.timeline, defaultInterpolation: mode },
            tracks: nextTracks,
          };
        },
        { label: `Set interpolation (${mode})` },
      );
      const evaluated = evaluateAllAtFrame(nextProj, currentFrameRef.current);
      controllerRef.current?.applyTimelineTransforms(
        evaluated.transforms,
        currentFrameRef.current / Math.max(1, nextProj.timeline.fps),
        evaluated.bonePoses,
        evaluated.facePoses,
        evaluated.morphWeights,
        buildDeterministicOptions(nextProj, currentFrameRef.current, 'pause'),
      );
    },
    [commitProjectEdit, evaluateAllAtFrame, buildDeterministicOptions],
  );

  // Scene Object Actions
  const handleUpdateName = useCallback(
    (id: string, name: string) => {
      commitProjectEdit(
        (prev) => ({
          ...prev,
          objects: prev.objects.map((o) => (o.id === id ? { ...o, name } : o)),
        }),
        { label: 'Rename object', coalesceKey: `rename:${id}` },
      );
    },
    [commitProjectEdit],
  );

  const handleUpdateTransform = useCallback(
    (id: string, transform: TransformData) => {
      setIsPlaying(false);
      setLivePreviewTransform(transform);
      const frame = Math.round(currentFrameRef.current);
      commitProjectEdit(
        (prev) => {
          const shouldUpdateKey = hasKeyframeAtFrame(prev.tracks, id, frame);
          return {
            ...prev,
            objects: prev.objects.map((o) =>
              o.id === id ? { ...o, transform: cloneTransform(transform) } : o,
            ),
            tracks: shouldUpdateKey
              ? upsertKeyframe(
                  prev.tracks,
                  id,
                  frame,
                  transform,
                  prev.tracks[id]?.keyframes.find((k) => k.frame === frame)?.interpolation ??
                    prev.timeline.defaultInterpolation,
                )
              : prev.tracks,
          };
        },
        { label: 'Edit transform', coalesceKey: `transform:${id}` },
      );
      controllerRef.current?.applyTimelineTransforms(
        { [id]: transform },
        currentFrameRef.current / Math.max(1, projectRef.current.timeline.fps),
      );
    },
    [commitProjectEdit],
  );

  const handleResetTransform = useCallback(
    (id: string) => {
      handleUpdateTransform(id, createIdentityTransform());
    },
    [handleUpdateTransform],
  );

  const handleUpdateColor = useCallback(
    (id: string, color: string) => {
      commitProjectEdit(
        (prev) => ({
          ...prev,
          objects: prev.objects.map((o) => {
            if (o.id !== id) return o;
            if (o.kind === 'humanoid' && o.appearance) {
              return { ...o, color, appearance: { ...o.appearance, jacketColor: color } };
            }
            return { ...o, color };
          }),
        }),
        { label: 'Change color', coalesceKey: `color:${id}` },
      );
    },
    [commitProjectEdit],
  );

  const handleUpdateAppearance = useCallback(
    (
      id: string,
      appearance: CharacterAppearance,
      options?: { label?: string; coalesceKey?: string },
    ) => {
      commitProjectEdit(
        (prev) => ({
          ...prev,
          objects: prev.objects.map((o) =>
            o.id === id
              ? { ...o, color: appearance.jacketColor, appearance }
              : o,
          ),
        }),
        {
          label: options?.label ?? 'Update appearance',
          coalesceKey: options?.coalesceKey,
        },
      );
    },
    [commitProjectEdit],
  );

  const handleUpdateFace = useCallback(
    (
      id: string,
      face: CharacterFace | undefined,
      options?: { label?: string; coalesceKey?: string },
    ) => {
      const sanitized = sanitizeCharacterFace(face);
      commitProjectEdit(
        (prev) => ({
          ...prev,
          objects: prev.objects.map((o) => {
            if (o.id !== id) return o;
            if (sanitized) return { ...o, face: sanitized };
            const rest = { ...o };
            delete rest.face;
            return rest;
          }),
        }),
        {
          label: options?.label ?? 'Update facial structure',
          coalesceKey: options?.coalesceKey ?? `face:${id}`,
        },
      );
    },
    [commitProjectEdit],
  );

  const handleUpdateProportions = useCallback(
    (id: string, proportions: CharacterProportions) => {
      commitProjectEdit(
        (prev) => ({
          ...prev,
          objects: prev.objects.map((o) => (o.id === id ? { ...o, proportions } : o)),
        }),
        { label: 'Adjust proportions', coalesceKey: `proportions:${id}` },
      );
    },
    [commitProjectEdit],
  );

  const handleUpdateEmbeddedClip = useCallback(
    (id: string, clipName: string | null, play: boolean) => {
      if (play) {
        controllerRef.current?.playEmbeddedClip(id, clipName);
      } else {
        controllerRef.current?.stopEmbeddedClip(id);
      }
      commitProjectEdit(
        (prev) => ({
          ...prev,
          objects: prev.objects.map((o) =>
            o.id === id ? { ...o, activeClipName: clipName, playEmbeddedClip: play } : o,
          ),
        }),
        { label: 'Change embedded clip' },
      );
    },
    [commitProjectEdit],
  );

  const handlePlayEmbeddedClip = useCallback(
    (id: string, clipName?: string | null) => {
      const controller = controllerRef.current;
      controller?.playEmbeddedClip(id, clipName);
      commitProjectEdit(
        (prev) => ({
          ...prev,
          objects: prev.objects.map((o) => {
            if (o.id !== id) return o;
            const resolvedClip =
              clipName !== undefined
                ? clipName
                : o.activeClipName ?? o.modelMeta?.embeddedAnimations[0] ?? null;
            return {
              ...o,
              activeClipName: resolvedClip,
              playEmbeddedClip: Boolean(resolvedClip),
            };
          }),
        }),
        { label: 'Select embedded clip', coalesceKey: `embeddedPlay:${id}` },
      );
    },
    [commitProjectEdit],
  );

  const handlePauseEmbeddedClip = useCallback((id: string) => {
    controllerRef.current?.pauseEmbeddedClip(id);
  }, []);

  const handleStopEmbeddedClip = useCallback(
    (id: string) => {
      controllerRef.current?.stopEmbeddedClip(id);
      commitProjectEdit(
        (prev) => ({
          ...prev,
          objects: prev.objects.map((o) =>
            o.id === id ? { ...o, playEmbeddedClip: false } : o,
          ),
        }),
        { label: 'Stop embedded clip', coalesceKey: `embeddedPlay:${id}` },
      );
    },
    [commitProjectEdit],
  );

  const handleSeekEmbeddedClip = useCallback((id: string, timeSec: number) => {
    controllerRef.current?.seekEmbeddedClip(id, timeSec);
  }, []);

  const handleUpdateEmbeddedOptions = useCallback(
    (id: string, options: { speed?: number; loop?: boolean }) => {
      controllerRef.current?.setEmbeddedPlaybackOptions(id, options);
      commitProjectEdit(
        (prev) => ({
          ...prev,
          objects: prev.objects.map((o) => {
            if (o.id !== id) return o;
            return {
              ...o,
              ...(typeof options.speed === 'number'
                ? { embeddedClipSpeed: Math.max(0.1, Math.min(3, options.speed)) }
                : {}),
              ...(typeof options.loop === 'boolean'
                ? { embeddedClipLoop: options.loop }
                : {}),
            };
          }),
        }),
        { label: 'Update clip options', coalesceKey: `embeddedOpt:${id}` },
      );
    },
    [commitProjectEdit],
  );

  const handleToggleVisibility = useCallback(
    (id: string) => {
      commitProjectEdit(
        (prev) => ({
          ...prev,
          objects: prev.objects.map((o) => (o.id === id ? { ...o, visible: !o.visible } : o)),
        }),
        { label: 'Toggle visibility' },
      );
    },
    [commitProjectEdit],
  );

  // Version 0.2 Rigging & IK Handlers
  const handleSelectBone = useCallback((boneName: string | null) => {
    setSelectedBoneName(boneName);
    setActiveGizmoTarget(boneName ? { kind: 'bone', boneName } : { kind: 'object' });
    setLiveBonePose(null);
    const selId = selectedIdRef.current;
    if (boneName && selId) {
      const boneMeta = rigInfosRef.current[selId]?.bones.find((b) => b.name === boneName);
      if (boneMeta && !boneMeta.canTranslate) {
        setTransformMode((m) => (m === 'select' ? 'select' : 'rotate'));
      } else {
        setTransformMode((m) => (m === 'scale' ? 'rotate' : m));
      }
    }
  }, []);

  const handleToggleSkeleton = useCallback(
    (objectId: string) => {
      commitProjectEdit(
        (prev) => ({
          ...prev,
          objects: prev.objects.map((o) => {
            if (o.id !== objectId) return o;
            const nextVal = !o.showSkeleton;
            controllerRef.current?.setSkeletonVisible(objectId, nextVal);
            return { ...o, showSkeleton: nextVal };
          }),
        }),
        { label: 'Toggle skeleton' },
      );
    },
    [commitProjectEdit],
  );

  const handleToggleCoordAxes = useCallback((objectId: string) => {
    setCoordAxesByObject((prev) => {
      const nextVal = !prev[objectId];
      controllerRef.current?.setCoordinateDiagnosticsVisible(objectId, nextVal);
      return { ...prev, [objectId]: nextVal };
    });
  }, []);

  const handleToggleColliders = useCallback((objectId: string) => {
    setCollidersByObject((prev) => {
      const nextVal = !prev[objectId];
      controllerRef.current?.setPhysicsCollidersVisible(objectId, nextVal);
      return { ...prev, [objectId]: nextVal };
    });
  }, []);

  const handleUpdatePhysicsConfig = useCallback(
    (objectId: string, config: CharacterPhysicsSettings) => {
      commitProjectEdit(
        (prev) => ({
          ...prev,
          objects: prev.objects.map((o) =>
            o.id === objectId ? { ...o, physicsConfig: config } : o,
          ),
        }),
        { label: 'Update physics settings', coalesceKey: `physics:${objectId}` },
      );
    },
    [commitProjectEdit],
  );

  const handleUpdateSecondaryMotionConfig = useCallback(
    (objectId: string, config: SecondaryMotionSettings) => {
      commitProjectEdit(
        (prev) => ({
          ...prev,
          objects: prev.objects.map((o) =>
            o.id === objectId ? { ...o, secondaryMotionConfig: config } : o,
          ),
        }),
        { label: 'Update secondary motion', coalesceKey: `secondary:${objectId}` },
      );
    },
    [commitProjectEdit],
  );

  const handleUpdateBonePose = useCallback(
    (objectId: string, boneName: string, pose: BoneTransformData) => {
      setIsPlaying(false);
      setLiveBonePose(pose);
      const controller = controllerRef.current;
      const hadActiveEmbedded = Boolean(controller?.isEmbeddedClipActive(objectId));
      const capturedPoses = hadActiveEmbedded
        ? controller?.captureAndStopEmbeddedClip(objectId, boneName, pose) ?? null
        : null;
      if (!hadActiveEmbedded) {
        controller?.setBonePoseImmediate(objectId, boneName, pose);
      }
      const frame = Math.round(currentFrameRef.current);
      commitProjectEdit(
        (prev) => {
          const targetObj = prev.objects.find((o) => o.id === objectId);
          const shouldUpdateBoneKey = hasBoneKeyframeAtFrame(
            prev.tracks,
            objectId,
            boneName,
            frame,
          );
          return {
            ...prev,
            objects: prev.objects.map((o) => {
              if (o.id !== objectId) return o;
              return {
                ...o,
                playEmbeddedClip: false,
                bonePoses: capturedPoses
                  ? capturedPoses
                  : {
                      ...(o.bonePoses ?? {}),
                      [boneName]: cloneBoneTransform(pose),
                    },
              };
            }),
            tracks: shouldUpdateBoneKey
              ? upsertSingleBoneKeyframe(
                  prev.tracks,
                  objectId,
                  frame,
                  boneName,
                  pose,
                  targetObj?.transform ?? createIdentityTransform(),
                  prev.timeline.defaultInterpolation,
                )
              : prev.tracks,
          };
        },
        { label: `Pose ${boneName}`, coalesceKey: `bone:${objectId}:${boneName}` },
      );
      if (hadActiveEmbedded) {
        pushToast('info', 'Captured current pose and switched to manual mode.');
      }
    },
    [commitProjectEdit, pushToast],
  );

  const handleResetBone = useCallback(
    (objectId: string, boneName: string) => {
      const rest = controllerRef.current?.getBoneRestPose(objectId, boneName);
      if (!rest) return;
      handleUpdateBonePose(objectId, boneName, rest);
      pushToast('info', `Reset ${boneName} to rest pose.`);
    },
    [handleUpdateBonePose, pushToast],
  );

  const handleResetAllBones = useCallback(
    (objectId: string) => {
      setIsPlaying(false);
      setLiveBonePose(null);
      commitProjectEdit(
        (prev) => ({
          ...prev,
          objects: prev.objects.map((o) =>
            o.id === objectId
              ? { ...o, bonePoses: undefined, ikTargets: undefined }
              : o,
          ),
        }),
        { label: 'Reset pose' },
      );
      pushToast('info', 'Reset character pose to rest.');
    },
    [commitProjectEdit, pushToast],
  );

  const handleToggleIKChain = useCallback(
    (objectId: string, chainId: IKChainId, enabled: boolean) => {
      setIsPlaying(false);
      const currentEnd = enabled
        ? controllerRef.current?.getChainEndPosition(objectId, chainId)
        : null;
      const def = HUMANOID_IK_CHAINS[chainId];

      commitProjectEdit(
        (prev) => ({
          ...prev,
          objects: prev.objects.map((o) => {
            if (o.id !== objectId) return o;
            const prevTarget = o.ikTargets?.[chainId]?.target ?? def.defaultTarget;
            const prevPole = o.ikTargets?.[chainId]?.poleOffset ?? def.defaultPole;
            return {
              ...o,
              showSkeleton: enabled ? true : o.showSkeleton,
              ikTargets: {
                ...(o.ikTargets ?? {}),
                [chainId]: {
                  enabled,
                  target: currentEnd ?? prevTarget,
                  poleOffset: prevPole,
                },
              },
            };
          }),
        }),
        { label: `${enabled ? 'Enable' : 'Disable'} ${def.label} IK` },
      );
      if (!enabled) {
        setActiveGizmoTarget((prev) =>
          (prev.kind === 'ikTarget' || prev.kind === 'ikPole') && prev.chainId === chainId
            ? { kind: 'object' }
            : prev,
        );
      }
    },
    [commitProjectEdit],
  );

  const handleUpdateIKTarget = useCallback(
    (objectId: string, chainId: IKChainId, target: Vec3) => {
      setIsPlaying(false);
      const def = HUMANOID_IK_CHAINS[chainId];
      commitProjectEdit(
        (prev) => ({
          ...prev,
          objects: prev.objects.map((o) => {
            if (o.id !== objectId) return o;
            return {
              ...o,
              ikTargets: {
                ...(o.ikTargets ?? {}),
                [chainId]: {
                  enabled: o.ikTargets?.[chainId]?.enabled ?? true,
                  target: { ...target },
                  poleOffset: o.ikTargets?.[chainId]?.poleOffset ?? def.defaultPole,
                },
              },
            };
          }),
        }),
        { label: `Edit ${def.label} IK target`, coalesceKey: `ik:${objectId}:${chainId}:target` },
      );
    },
    [commitProjectEdit],
  );

  const handleUpdateIKPole = useCallback(
    (objectId: string, chainId: IKChainId, poleOffset: Vec3) => {
      setIsPlaying(false);
      const def = HUMANOID_IK_CHAINS[chainId];
      commitProjectEdit(
        (prev) => ({
          ...prev,
          objects: prev.objects.map((o) => {
            if (o.id !== objectId) return o;
            return {
              ...o,
              ikTargets: {
                ...(o.ikTargets ?? {}),
                [chainId]: {
                  enabled: o.ikTargets?.[chainId]?.enabled ?? true,
                  target: o.ikTargets?.[chainId]?.target ?? def.defaultTarget,
                  poleOffset: { ...poleOffset },
                },
              },
            };
          }),
        }),
        { label: `Edit ${def.label} IK pole`, coalesceKey: `ik:${objectId}:${chainId}:pole` },
      );
    },
    [commitProjectEdit],
  );

  const handleSelectIKHandle = useCallback(
    (objectId: string, chainId: IKChainId, role: 'target' | 'pole') => {
      setSelectedId(objectId);
      setSelectedBoneName(null);
      setLiveBonePose(null);
      setTransformMode('translate');
      setActiveGizmoTarget({ kind: role === 'target' ? 'ikTarget' : 'ikPole', chainId });
    },
    [],
  );

  const handleApplyHandGesture = useCallback(
    (objectId: string, gestureId: HandGestureId, side: 'left' | 'right' | 'both') => {
      const targetObj = projectRef.current.objects.find((o) => o.id === objectId);
      if (!targetObj) return;
      const poses = buildHandGesturePoses(gestureId, side);
      const frame = Math.round(currentFrameRef.current);
      const mode = projectRef.current.timeline.defaultInterpolation;

      commitProjectEdit(
        (prev) => ({
          ...prev,
          objects: prev.objects.map((o) =>
            o.id === objectId
              ? { ...o, bonePoses: { ...(o.bonePoses ?? {}), ...poses } }
              : o,
          ),
          tracks: hasBoneKeyframeAtFrame(prev.tracks, objectId, Object.keys(poses)[0], frame)
            ? upsertBoneKeyframe(prev.tracks, objectId, frame, poses, targetObj.transform, mode)
            : prev.tracks,
        }),
        { label: `Apply ${gestureId} hand gesture` },
      );
      pushToast('info', `Applied "${gestureId}" gesture to ${side} hand${side === 'both' ? 's' : ''}.`);
    },
    [commitProjectEdit, pushToast],
  );

  // Version 0.3 Facial & Morph Target Handlers
  const handleUpdateFacePose = useCallback(
    (objectId: string, facePose: FacePoseData) => {
      setIsPlaying(false);
      controllerRef.current?.applyFacePoseImmediate(objectId, facePose);
      const frame = Math.round(currentFrameRef.current);
      commitProjectEdit(
        (prev) => {
          const targetObj = prev.objects.find((o) => o.id === objectId);
          const shouldUpdateKey = hasFaceKeyframeAtFrame(prev.tracks, objectId, frame);
          return {
            ...prev,
            objects: prev.objects.map((o) =>
              o.id === objectId ? { ...o, facePose: cloneFacePose(facePose) } : o,
            ),
            tracks: shouldUpdateKey
              ? upsertFaceKeyframe(
                  prev.tracks,
                  objectId,
                  frame,
                  facePose,
                  targetObj?.transform ?? createIdentityTransform(),
                  prev.timeline.defaultInterpolation,
                )
              : prev.tracks,
          };
        },
        { label: 'Edit facial expression', coalesceKey: `face:${objectId}` },
      );
    },
    [commitProjectEdit],
  );

  const handleResetFacePose = useCallback(
    (objectId: string) => {
      handleUpdateFacePose(objectId, createDefaultFacePose());
      pushToast('info', 'Reset face expression to neutral.');
    },
    [handleUpdateFacePose, pushToast],
  );

  const handleKeyframeFace = useCallback(
    (objectId: string, expressionName?: string) => {
      const targetObj = projectRef.current.objects.find((o) => o.id === objectId);
      if (!targetObj) return;
      const frame = Math.round(currentFrameRef.current);
      const pose = upgradeFacePose(targetObj.facePose);
      commitProjectEdit(
        (prev) => ({
          ...prev,
          tracks: upsertFaceKeyframe(
            prev.tracks,
            objectId,
            frame,
            pose,
            targetObj.transform,
            prev.timeline.defaultInterpolation,
            expressionName,
          ),
        }),
        { label: `Keyframe face (F${frame})` },
      );
      pushToast(
        'success',
        `Keyframed ${expressionName ? `${expressionName} ` : ''}facial pose at frame ${frame}.`,
      );
    },
    [commitProjectEdit, pushToast],
  );

  const handleKeyframeEyes = useCallback(
    (objectId: string) => {
      const targetObj = projectRef.current.objects.find((o) => o.id === objectId);
      if (!targetObj) return;
      const frame = Math.round(currentFrameRef.current);
      const pose = upgradeFacePose(targetObj.facePose);
      commitProjectEdit(
        (prev) => ({
          ...prev,
          tracks: upsertEyeKeyframe(
            prev.tracks,
            objectId,
            frame,
            pose,
            targetObj.transform,
            prev.timeline.defaultInterpolation,
          ),
        }),
        { label: `Keyframe eyes (F${frame})` },
      );
      pushToast('success', `Keyframed eyes & brows at frame ${frame}.`);
    },
    [commitProjectEdit, pushToast],
  );

  const handleKeyframeMouth = useCallback(
    (objectId: string) => {
      const targetObj = projectRef.current.objects.find((o) => o.id === objectId);
      if (!targetObj) return;
      const frame = Math.round(currentFrameRef.current);
      const pose = upgradeFacePose(targetObj.facePose);
      commitProjectEdit(
        (prev) => ({
          ...prev,
          tracks: upsertMouthKeyframe(
            prev.tracks,
            objectId,
            frame,
            pose,
            targetObj.transform,
            prev.timeline.defaultInterpolation,
          ),
        }),
        { label: `Keyframe mouth (F${frame})` },
      );
      pushToast('success', `Keyframed mouth & jaw at frame ${frame}.`);
    },
    [commitProjectEdit, pushToast],
  );

  const handleUpdateGazeTarget = useCallback(
    (objectId: string, gaze: GazeTargetData) => {
      setIsPlaying(false);
      commitProjectEdit(
        (prev) => ({
          ...prev,
          objects: prev.objects.map((o) =>
            o.id === objectId ? { ...o, gazeTarget: { ...gaze, target: { ...gaze.target } } } : o,
          ),
        }),
        { label: 'Edit gaze target', coalesceKey: `gaze:${objectId}` },
      );
      if (!gaze.enabled) {
        setActiveGizmoTarget((prev) => (prev.kind === 'gazeTarget' ? { kind: 'object' } : prev));
      }
    },
    [commitProjectEdit],
  );

  const handleSelectGazeGizmo = useCallback((objectId: string) => {
    setSelectedId(objectId);
    setSelectedBoneName(null);
    setLiveBonePose(null);
    setTransformMode('translate');
    setActiveGizmoTarget({ kind: 'gazeTarget' });
  }, []);

  const handleUpdateFaceSettings = useCallback(
    (objectId: string, settings: ProceduralFaceSettings) => {
      commitProjectEdit(
        (prev) => ({
          ...prev,
          objects: prev.objects.map((o) =>
            o.id === objectId ? { ...o, faceSettings: { ...settings } } : o,
          ),
        }),
        { label: 'Edit face settings', coalesceKey: `faceSettings:${objectId}` },
      );
    },
    [commitProjectEdit],
  );

  const handleUpdatePhonemeTrack = useCallback(
    (objectId: string, phonemes: PhonemeKeyframe[]) => {
      commitProjectEdit(
        (prev) => ({
          ...prev,
          objects: prev.objects.map((o) =>
            o.id === objectId
              ? {
                  ...o,
                  phonemeTrack: [...phonemes].sort((a, b) => a.frame - b.frame),
                }
              : o,
          ),
        }),
        { label: 'Edit phoneme track', coalesceKey: `phonemes:${objectId}` },
      );
    },
    [commitProjectEdit],
  );

  const handleApplyFaceClip = useCallback(
    (objectId: string, clip: FacialClipAsset) => {
      const targetObj = projectRef.current.objects.find((o) => o.id === objectId);
      if (!targetObj) return;
      const baseFrame = Math.round(currentFrameRef.current);
      commitProjectEdit(
        (prev) => {
          let nextTracks = prev.tracks;
          for (const kf of clip.keyframes) {
            nextTracks = upsertFaceKeyframe(
              nextTracks,
              objectId,
              baseFrame + Math.round(kf.frame),
              upgradeFacePose(kf.facePose),
              targetObj.transform,
              kf.interpolation,
              kf.expressionName,
            );
          }
          const shiftedPhonemes: PhonemeKeyframe[] | undefined = clip.phonemes?.length
            ? [
                ...(targetObj.phonemeTrack ?? []),
                ...clip.phonemes.map((p) => ({
                  ...p,
                  id: createId('ph'),
                  frame: baseFrame + p.frame,
                })),
              ].sort((a, b) => a.frame - b.frame)
            : targetObj.phonemeTrack;
          return {
            ...prev,
            tracks: nextTracks,
            objects: prev.objects.map((o) =>
              o.id === objectId
                ? {
                    ...o,
                    ...(clip.keyframes[0]
                      ? { facePose: cloneFacePose(clip.keyframes[0].facePose) }
                      : {}),
                    ...(shiftedPhonemes ? { phonemeTrack: shiftedPhonemes } : {}),
                  }
                : o,
            ),
          };
        },
        { label: `Apply face clip "${clip.name}"` },
      );
      pushToast('success', `Applied facial clip "${clip.name}" at frame ${baseFrame}.`);
    },
    [commitProjectEdit, pushToast],
  );

  const handleSaveFaceClip = useCallback(
    (objectId: string, name: string) => {
      const proj = projectRef.current;
      const targetObj = proj.objects.find((o) => o.id === objectId);
      const track = proj.tracks[objectId];
      if (!targetObj) return;
      const faceKeys = (track?.keyframes ?? []).filter(
        (k) => Boolean(k.facePose || k.eyePose || k.mouthPose),
      );
      const phonemes = targetObj.phonemeTrack ?? [];
      if (faceKeys.length === 0 && phonemes.length === 0) {
        pushToast('info', 'Add at least one facial keyframe or phoneme before saving a clip.');
        return;
      }
      const startFrame = Math.min(
        ...(faceKeys.length ? faceKeys.map((k) => k.frame) : [Infinity]),
        ...(phonemes.length ? phonemes.map((p) => p.frame) : [Infinity]),
      );
      const endFrame = Math.max(
        ...(faceKeys.length ? faceKeys.map((k) => k.frame) : [startFrame + 12]),
        ...(phonemes.length ? phonemes.map((p) => p.frame + p.durationFrames) : [startFrame + 12]),
      );
      const clip: FacialClipAsset = {
        id: createId('fclip'),
        name: name.trim() || 'Facial Clip',
        durationFrames: Math.max(6, Math.round(endFrame - startFrame)),
        fps: proj.timeline.fps,
        isBuiltIn: false,
        keyframes: faceKeys.map((k) => ({
          frame: Math.max(0, Math.round(k.frame - startFrame)),
          interpolation: k.interpolation,
          facePose: cloneFacePose(
            evaluateCombinedFaceAtFrame(track, k.frame, targetObj.facePose) ??
              createDefaultFacePose(),
          ),
          ...(k.expressionName ? { expressionName: k.expressionName } : {}),
        })),
        ...(phonemes.length > 0
          ? {
              phonemes: phonemes.map((p) => ({
                ...p,
                id: createId('ph'),
                frame: Math.max(0, p.frame - startFrame),
              })),
            }
          : {}),
      };
      commitProjectEdit(
        (prev) => ({
          ...prev,
          customFaceClips: [...(prev.customFaceClips ?? []), clip],
        }),
        { label: `Create face clip "${clip.name}"` },
      );
      pushToast('success', `Saved facial clip "${clip.name}".`);
    },
    [commitProjectEdit, pushToast],
  );

  const handleDeleteFaceClip = useCallback(
    (clipId: string) => {
      commitProjectEdit(
        (prev) => ({
          ...prev,
          customFaceClips: (prev.customFaceClips ?? []).filter((c) => c.id !== clipId),
        }),
        { label: 'Delete custom facial clip' },
      );
      pushToast('info', 'Deleted custom facial clip.');
    },
    [commitProjectEdit, pushToast],
  );

  const handleRemoveFaceKeyframe = useCallback(
    (objectId: string, frame: number) => {
      commitProjectEdit(
        (prev) => ({
          ...prev,
          tracks: removeFaceKeyframe(prev.tracks, objectId, frame),
        }),
        { label: `Delete face keyframe (F${Math.round(frame)})` },
      );
    },
    [commitProjectEdit],
  );

  const handleUpdateMorphWeight = useCallback(
    (objectId: string, morphName: string, weight: number) => {
      setIsPlaying(false);
      commitProjectEdit(
        (prev) => {
          const nextObjects = prev.objects.map((o) => {
            if (o.id !== objectId) return o;
            const nextWeights = { ...(o.morphWeights ?? {}), [morphName]: weight };
            controllerRef.current?.applyMorphWeightsImmediate(objectId, nextWeights);
            return { ...o, morphWeights: nextWeights };
          });
          return { ...prev, objects: nextObjects };
        },
        { label: `Adjust morph (${morphName})`, coalesceKey: `morph:${objectId}:${morphName}` },
      );
    },
    [commitProjectEdit],
  );

  const handleKeyframeMorphs = useCallback(
    (objectId: string) => {
      const targetObj = projectRef.current.objects.find((o) => o.id === objectId);
      if (!targetObj?.morphWeights) return;
      const frame = Math.round(currentFrameRef.current);
      commitProjectEdit(
        (prev) => ({
          ...prev,
          tracks: upsertMorphKeyframe(
            prev.tracks,
            objectId,
            frame,
            targetObj.morphWeights!,
            targetObj.transform,
            prev.timeline.defaultInterpolation,
          ),
        }),
        { label: `Keyframe morphs (F${frame})` },
      );
      pushToast('success', `Keyframed morph targets at frame ${frame}.`);
    },
    [commitProjectEdit, pushToast],
  );

  // Version 0.3 / V1.1 Clip Library, Layering & Blending Handlers
  const handleAddClipLayer = useCallback(
    (objectId: string, clipId: string, mode: ClipAddMode) => {
      const clip = findClipById(clipId, projectRef.current.customClips);
      if (!clip) return;
      setBlendPreviewActive(false);

      commitProjectEdit(
        (prev) => ({
          ...prev,
          objects: prev.objects.map((o) => {
            if (o.id !== objectId) return o;
            const prevLayers = o.clipLayers ?? [];
            const clipDur = Math.max(1, clip.durationFrames);

            if (mode === 'after') {
              const maxEnd =
                prevLayers.length > 0
                  ? Math.max(...prevLayers.map((l) => l.startFrame + Math.max(1, l.durationFrames)))
                  : 0;
              const newLayer: AnimationClipInstance = {
                id: createId('layer'),
                clipId: clip.id,
                startFrame: Math.max(0, maxEnd),
                durationFrames: clipDur,
                blendInFrames: 0,
                blendOutFrames: 0,
                weight: 1,
                speed: 1,
                loop: clip.loop,
              };
              return { ...o, clipLayers: [...prevLayers, newLayer] };
            }

            if (mode === 'blend' && prevLayers.length > 0) {
              let latestIdx = 0;
              let maxEnd = prevLayers[0].startFrame + Math.max(1, prevLayers[0].durationFrames);
              for (let i = 1; i < prevLayers.length; i++) {
                const end = prevLayers[i].startFrame + Math.max(1, prevLayers[i].durationFrames);
                if (end >= maxEnd) {
                  maxEnd = end;
                  latestIdx = i;
                }
              }
              const latest = prevLayers[latestIdx];
              const prevDur = Math.max(1, latest.durationFrames);
              const rawOverlap = Math.min(8, Math.floor(prevDur / 3), Math.floor(clipDur / 3));
              const overlap = Math.max(prevDur >= 2 && clipDur >= 2 ? 1 : 0, rawOverlap);
              const startFrame = Math.max(0, maxEnd - overlap);
              const updatedPrev = prevLayers.map((l, idx) =>
                idx === latestIdx ? { ...l, blendOutFrames: overlap } : l,
              );
              const newLayer: AnimationClipInstance = {
                id: createId('layer'),
                clipId: clip.id,
                startFrame,
                durationFrames: clipDur,
                blendInFrames: overlap,
                blendOutFrames: 0,
                weight: 1,
                speed: 1,
                loop: clip.loop,
              };
              return { ...o, clipLayers: [...updatedPrev, newLayer] };
            }

            // 'playhead' (or 'blend' when no previous layer exists)
            const newLayer: AnimationClipInstance = {
              id: createId('layer'),
              clipId: clip.id,
              startFrame: Math.max(0, Math.round(currentFrameRef.current)),
              durationFrames: clipDur,
              blendInFrames: 0,
              blendOutFrames: 0,
              weight: 1,
              speed: 1,
              loop: clip.loop,
            };
            return { ...o, clipLayers: [...prevLayers, newLayer] };
          }),
        }),
        {
          label:
            mode === 'blend'
              ? `Blend clip "${clip.name}"`
              : mode === 'playhead'
                ? `Add clip "${clip.name}" at playhead`
                : `Add clip "${clip.name}" after`,
        },
      );
      pushToast(
        'success',
        mode === 'blend'
          ? `Blended "${clip.name}" with previous clip.`
          : mode === 'playhead'
            ? `Added "${clip.name}" at frame ${Math.round(currentFrameRef.current)}.`
            : `Added "${clip.name}" sequentially.`,
      );
    },
    [commitProjectEdit, pushToast],
  );

  const handleUpdateClipLayer = useCallback(
    (objectId: string, layerId: string, patch: Partial<AnimationClipInstance>) => {
      commitProjectEdit(
        (prev) => ({
          ...prev,
          objects: prev.objects.map((o) =>
            o.id === objectId
              ? {
                  ...o,
                  clipLayers: (o.clipLayers ?? []).map((l) =>
                    l.id === layerId ? { ...l, ...patch } : l,
                  ),
                }
              : o,
          ),
        }),
        { label: 'Update clip layer', coalesceKey: `clipLayer:${objectId}:${layerId}` },
      );
    },
    [commitProjectEdit],
  );

  const handleRemoveClipLayer = useCallback(
    (objectId: string, layerId: string) => {
      commitProjectEdit(
        (prev) => ({
          ...prev,
          objects: prev.objects.map((o) =>
            o.id === objectId
              ? { ...o, clipLayers: (o.clipLayers ?? []).filter((l) => l.id !== layerId) }
              : o,
          ),
        }),
        { label: 'Remove clip layer' },
      );
    },
    [commitProjectEdit],
  );

  const handleClearClipLayers = useCallback(
    (objectId: string) => {
      commitProjectEdit(
        (prev) => ({
          ...prev,
          objects: prev.objects.map((o) => (o.id === objectId ? { ...o, clipLayers: undefined } : o)),
        }),
        { label: 'Clear clip layers' },
      );
    },
    [commitProjectEdit],
  );

  const handleApplyClipAtCurrentFrame = useCallback(
    (objectId: string, clipId: string) => {
      const clip = findClipById(clipId, projectRef.current.customClips);
      const targetObj = projectRef.current.objects.find((o) => o.id === objectId);
      if (!clip || !targetObj) return;
      const evaluated = evaluateClipAtLocalFrame(clip, 0, clip.loop);
      const frame = Math.round(currentFrameRef.current);
      setBlendPreviewActive(false);

      commitProjectEdit(
        (prev) => {
          let nextTracks = upsertBoneKeyframe(
            prev.tracks,
            objectId,
            frame,
            evaluated.bonePoses,
            targetObj.transform,
            prev.timeline.defaultInterpolation,
          );
          if (evaluated.facePose) {
            nextTracks = upsertFaceKeyframe(
              nextTracks,
              objectId,
              frame,
              evaluated.facePose,
              targetObj.transform,
              prev.timeline.defaultInterpolation,
            );
          }
          return {
            ...prev,
            objects: prev.objects.map((o) =>
              o.id === objectId
                ? {
                    ...o,
                    bonePoses: { ...(o.bonePoses ?? {}), ...evaluated.bonePoses },
                    ...(evaluated.facePose ? { facePose: evaluated.facePose } : {}),
                  }
                : o,
            ),
            tracks: nextTracks,
          };
        },
        { label: `Stamp "${clip.name}" pose (F${frame})` },
      );
      pushToast('success', `Stamped "${clip.name}" pose at frame ${frame}.`);
    },
    [commitProjectEdit, pushToast],
  );

  const handleBakeLayersToKeyframes = useCallback(
    (objectId: string) => {
      const proj = projectRef.current;
      const targetObj = proj.objects.find((o) => o.id === objectId);
      const layers = targetObj?.clipLayers ?? [];
      if (!targetObj || layers.length === 0) return;

      const start = Math.min(...layers.map((l) => l.startFrame));
      const end = Math.max(...layers.map((l) => l.startFrame + l.durationFrames));
      const allClips = getAllClips(proj.customClips);
      const baked = bakeLayersToKeyframes(layers, allClips, targetObj.transform, start, end, 4);
      if (baked.length === 0) return;

      setBlendPreviewActive(false);
      commitProjectEdit(
        (prev) => ({
          ...prev,
          objects: prev.objects.map((o) => (o.id === objectId ? { ...o, clipLayers: undefined } : o)),
          tracks: {
            ...prev.tracks,
            [objectId]: {
              objectId,
              channel: 'skeleton',
              keyframes: baked,
            },
          },
        }),
        { label: 'Bake clip layers to keyframes' },
      );
      pushToast('success', `Baked ${baked.length} editable keyframes (${start}f–${end}f).`);
    },
    [commitProjectEdit, pushToast],
  );

  const handleSaveTrackAsClip = useCallback(
    (objectId: string, name: string) => {
      const proj = projectRef.current;
      const targetObj = proj.objects.find((o) => o.id === objectId);
      const track = proj.tracks[objectId];
      if (!targetObj || !track) return;
      const created = createCustomClipFromTrack(
        name,
        track,
        proj.timeline.fps,
        targetObj.transform,
        true,
      );
      if (!created) return;

      commitProjectEdit(
        (prev) => ({
          ...prev,
          customClips: [...(prev.customClips ?? []), created],
        }),
        { label: `Create custom clip "${created.name}"` },
      );
      pushToast('success', `Saved custom clip "${created.name}".`);
    },
    [commitProjectEdit, pushToast],
  );

  const handleDeleteCustomClip = useCallback(
    (clipId: string) => {
      commitProjectEdit(
        (prev) => ({
          ...prev,
          customClips: (prev.customClips ?? []).filter((c) => c.id !== clipId),
          objects: prev.objects.map((o) =>
            o.clipLayers
              ? { ...o, clipLayers: o.clipLayers.filter((l) => l.clipId !== clipId) }
              : o,
          ),
        }),
        { label: 'Delete custom clip' },
      );
      pushToast('info', 'Removed custom animation clip.');
    },
    [commitProjectEdit, pushToast],
  );

  const handleToggleTrackMuted = useCallback(
    (objectId: string) => {
      const existing = projectRef.current.tracks[objectId];
      if (!existing) return;
      const nextMuted = !existing.muted;
      commitProjectEdit(
        (prev) => {
          const t = prev.tracks[objectId];
          if (!t) return prev;
          const nextTrack = { ...t };
          if (nextMuted) nextTrack.muted = true;
          else delete nextTrack.muted;
          return {
            ...prev,
            tracks: {
              ...prev.tracks,
              [objectId]: nextTrack,
            },
          };
        },
        { label: nextMuted ? 'Mute manual track' : 'Unmute manual track' },
      );
      pushToast(
        'info',
        nextMuted
          ? 'Manual track muted — keyframes preserved.'
          : 'Manual track unmuted — keyframes restored.',
      );
    },
    [commitProjectEdit, pushToast],
  );

  const handleConvertSampleTrackToClip = useCallback(
    (objectId: string) => {
      const proj = projectRef.current;
      const targetObj = proj.objects.find((o) => o.id === objectId);
      const track = proj.tracks[objectId];
      if (!targetObj || !track) return;
      const created = createCustomClipFromTrack(
        'Starter Wave',
        track,
        proj.timeline.fps,
        targetObj.transform,
        false,
      );
      if (!created) return;
      const firstFrame = Math.min(...track.keyframes.map((k) => k.frame));
      const newLayer: AnimationClipInstance = {
        id: createId('layer'),
        clipId: created.id,
        startFrame: Math.max(0, firstFrame),
        durationFrames: created.durationFrames,
        blendInFrames: 0,
        blendOutFrames: 0,
        weight: 1,
        speed: 1,
        loop: false,
      };

      setBlendPreviewActive(false);
      commitProjectEdit(
        (prev) => {
          const nextTracks = { ...prev.tracks };
          if (nextTracks[objectId]) {
            nextTracks[objectId] = { ...nextTracks[objectId], muted: true };
          }
          return {
            ...prev,
            customClips: [...(prev.customClips ?? []), created],
            objects: prev.objects.map((o) =>
              o.id === objectId
                ? { ...o, clipLayers: [...(o.clipLayers ?? []), newLayer] }
                : o,
            ),
            tracks: nextTracks,
          };
        },
        { label: 'Convert starter wave to clip' },
      );
      pushToast('success', 'Converted starter wave to clip layer and muted manual track.');
    },
    [commitProjectEdit, pushToast],
  );

  const handleRemoveSampleTrack = useCallback(
    (objectId: string) => {
      if (!projectRef.current.tracks[objectId]) return;
      commitProjectEdit(
        (prev) => {
          const nextTracks = { ...prev.tracks };
          delete nextTracks[objectId];
          return {
            ...prev,
            tracks: nextTracks,
          };
        },
        { label: 'Remove starter wave track' },
      );
      pushToast('info', 'Removed starter wave track. Press Undo to restore.');
    },
    [commitProjectEdit, pushToast],
  );

  const handleUpdateBlendPreview = useCallback(
    (patch: { active?: boolean; clipA?: string; clipB?: string; weight?: number }) => {
      blendPreviewRef.current = {
        active: patch.active ?? blendPreviewRef.current.active,
        clipA: patch.clipA ?? blendPreviewRef.current.clipA,
        clipB: patch.clipB ?? blendPreviewRef.current.clipB,
        weight: patch.weight ?? blendPreviewRef.current.weight,
      };
      if (patch.active !== undefined) setBlendPreviewActive(patch.active);
      if (patch.clipA !== undefined) setBlendPreviewA(patch.clipA);
      if (patch.clipB !== undefined) setBlendPreviewB(patch.clipB);
      if (patch.weight !== undefined) setBlendPreviewWeight(patch.weight);
    },
    [],
  );

  const handleBakeIKChain = useCallback(
    (objectId: string, chainId: IKChainId) => {
      const targetObj = projectRef.current.objects.find((o) => o.id === objectId);
      const ikData = targetObj?.ikTargets?.[chainId];
      if (!targetObj || !ikData) return;
      const solved = controllerRef.current?.solveAndReadIKPose(objectId, chainId, ikData);
      if (!solved) return;

      const frame = Math.round(currentFrameRef.current);
      const mode = projectRef.current.timeline.defaultInterpolation;

      commitProjectEdit(
        (prev) => ({
          ...prev,
          objects: prev.objects.map((o) =>
            o.id === objectId
              ? {
                  ...o,
                  bonePoses: {
                    ...(o.bonePoses ?? {}),
                    ...solved,
                  },
                  ikTargets: {
                    ...(o.ikTargets ?? {}),
                    [chainId]: {
                      ...ikData,
                      enabled: false,
                    },
                  },
                }
              : o,
          ),
          tracks: upsertBoneKeyframe(
            prev.tracks,
            objectId,
            frame,
            solved,
            targetObj.transform,
            mode,
          ),
        }),
        { label: `Bake ${HUMANOID_IK_CHAINS[chainId].label} IK` },
      );
      pushToast('success', `Baked ${HUMANOID_IK_CHAINS[chainId].label} IK pose at frame ${frame}.`);
    },
    [commitProjectEdit, pushToast],
  );

  const handleDuplicateObject = useCallback(
    (id: string) => {
      const proj = projectRef.current;
      const source = proj.objects.find((o) => o.id === id);
      if (!source) return;
      const newId = createId(source.kind === 'humanoid' ? 'char' : source.kind);
      const copy = cloneHistoryValue(source);
      copy.id = newId;
      copy.name = `${source.name} Copy`;
      copy.transform.position.x = Number((copy.transform.position.x + 0.5).toFixed(3));
      const sourceTrack = proj.tracks[id];

      commitProjectEdit(
        (prev) => {
          const nextTracks = sourceTrack
            ? {
                ...prev.tracks,
                [newId]: {
                  ...cloneHistoryValue(sourceTrack),
                  objectId: newId,
                },
              }
            : prev.tracks;
          return {
            ...prev,
            objects: [...prev.objects, copy],
            tracks: nextTracks,
          };
        },
        { label: `Duplicate ${source.name}` },
      );
      setSelectedId(newId);
      setSelectedBoneName(null);
      setLiveBonePose(null);
      setLivePreviewTransform(null);
      pushToast('success', `Duplicated "${source.name}".`);
    },
    [commitProjectEdit, pushToast],
  );

  const handleDeleteObject = useCallback(
    (id: string) => {
      const targetName = projectRef.current.objects.find((o) => o.id === id)?.name ?? 'object';
      commitProjectEdit(
        (prev) => {
          const nextTracks = { ...prev.tracks };
          delete nextTracks[id];
          return {
            ...prev,
            objects: prev.objects.filter((o) => o.id !== id),
            tracks: nextTracks,
          };
        },
        { label: `Delete ${targetName}` },
      );
      setSelectedId((prev) => (prev === id ? null : prev));
      setSelectedBoneName(null);
      setLiveBonePose(null);
      setLivePreviewTransform(null);
      setEmbeddedPlaybackByObject((prev) => {
        if (!(id in prev)) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      });
      setEmbeddedClipsByObject((prev) => {
        if (!(id in prev)) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      });
    },
    [commitProjectEdit],
  );

  const handleAddHumanoid = useCallback(() => {
    const count = projectRef.current.objects.filter((o) => o.kind === 'humanoid').length;
    const offset = count * 1.15;
    const newObj: SceneObjectData = {
      id: createId('char'),
      name: count === 0 ? 'Sample Humanoid' : `Humanoid ${count + 1}`,
      kind: 'humanoid',
      visible: true,
      showSkeleton: true,
      transform: {
        position: { x: offset, y: 0, z: 0 },
        rotation: { x: 0, y: 0, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
      },
      color: count % 2 === 0 ? '#e07a3f' : '#4f8fd4',
    };
    commitProjectEdit(
      (prev) => ({ ...prev, objects: [...prev.objects, newObj] }),
      { label: `Add ${newObj.name}` },
    );
    setSelectedId(newObj.id);
    setSelectedBoneName(null);
    setLiveBonePose(null);
    setLivePreviewTransform(null);
    pushToast('success', `Added skinned ${newObj.name} (40 bones).`);
  }, [commitProjectEdit, pushToast]);

  const handleAddPrimitive = useCallback(
    (kind: PrimitiveKind) => {
      const count = projectRef.current.objects.filter((o) => o.kind === kind).length;
      const label = kind === 'box' ? 'Box' : kind === 'sphere' ? 'Sphere' : 'Cylinder';
      const newObj: SceneObjectData = {
        id: createId(kind),
        name: count === 0 ? label : `${label} ${count + 1}`,
        kind,
        visible: true,
        transform: {
          position: { x: (Math.random() - 0.5) * 2.5, y: 0, z: (Math.random() - 0.5) * 2 },
          rotation: { x: 0, y: 0, z: 0 },
          scale: { x: 1, y: 1, z: 1 },
        },
        color: PRIMITIVE_COLORS[kind],
      };
      commitProjectEdit(
        (prev) => ({ ...prev, objects: [...prev.objects, newObj] }),
        { label: `Add ${newObj.name}` },
      );
      setSelectedId(newObj.id);
      setLivePreviewTransform(null);
    },
    [commitProjectEdit],
  );

  // Import GLB / GLTF 3D model
  const handleImportModelFile = useCallback(
    async (file: File) => {
      const lower = file.name.toLowerCase();
      if (!lower.endsWith('.glb') && !lower.endsWith('.gltf')) {
        pushToast('error', 'Unsupported format. Choose a .glb or .gltf file.');
        return;
      }

      try {
        const buffer = await file.arrayBuffer();
        const objectId = createId('gltf');
        const loaded = await parseGltfBuffer(buffer, file.name, objectId);
        const assetId = createId('asset');

        try {
          await saveAssetBinary({
            id: assetId,
            fileName: file.name,
            mimeType: file.type || 'model/gltf-binary',
            data: buffer,
            createdAt: new Date().toISOString(),
          });
        } catch (storageErr) {
          disposeObjectSubtree(loaded.root);
          const msg =
            storageErr instanceof Error
              ? storageErr.message
              : 'Could not save the 3D model binary to browser storage.';
          pushToast('error', `Import cancelled for ${file.name}: ${msg}`);
          return;
        }

        const cleanName = file.name.replace(/\.(glb|gltf)$/i, '') || 'Imported Model';
        const newObj: SceneObjectData = {
          id: objectId,
          name: cleanName,
          kind: 'gltf',
          visible: true,
          transform: createIdentityTransform(),
          color: '#ffffff',
          assetId,
          modelMeta: loaded.meta,
          activeClipName: loaded.meta.embeddedAnimations[0] ?? null,
          playEmbeddedClip: loaded.meta.embeddedAnimations.length > 0,
          showSkeleton: Boolean(loaded.meta.hasSkeleton),
        };

        // Mount immediately into Three.js without parsing twice; roll back binary on mount error
        try {
          controllerRef.current?.mountParsedGltf(newObj, loaded.root, loaded.clips);
        } catch (mountErr) {
          disposeObjectSubtree(loaded.root);
          await deleteAssetBinary(assetId, { force: true }).catch(() => undefined);
          throw mountErr;
        }

        commitProjectEdit(
          (prev) => ({ ...prev, objects: [...prev.objects, newObj] }),
          { label: `Import ${cleanName}` },
        );
        if (loaded.meta.embeddedClipInfos) {
          setEmbeddedClipsByObject((prev) => ({
            ...prev,
            [newObj.id]: loaded.meta.embeddedClipInfos ?? [],
          }));
        }
        setSelectedId(newObj.id);
        setSelectedBoneName(null);
        setLiveBonePose(null);
        setLivePreviewTransform(null);
        if (loaded.meta.embeddedAnimations.length > 0) {
          setInspectorTab('animation');
        } else if (loaded.meta.hasSkeleton) {
          setInspectorTab('rig');
        }

        window.setTimeout(() => controllerRef.current?.focusSelected(), 50);

        const rigSummary =
          loaded.meta.hasSkeleton && (loaded.meta.boneCount ?? 0) > 0
            ? `, ${loaded.meta.boneCount} bones`
            : '';

        pushToast(
          'success',
          `Imported ${file.name} (${loaded.meta.triangleCount.toLocaleString()} tris${rigSummary}).`,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to load GLB/GLTF file.';
        pushToast('error', msg);
      }
    },
    [commitProjectEdit, pushToast],
  );

  // Project Persistence Controls
  const persistCurrentProject = useCallback(
    async (notifySuccess: boolean): Promise<boolean> => {
      clearAutosaveTimer();
      const coord = saveCoordinatorRef.current;
      if (!coord) return false;

      const result = await coord.requestSave(
        () => projectRef.current,
        async (saved, submitted, sameEpoch) => {
          if (sameEpoch) {
            const previousSavedIds = lastSavedAssetIdsRef.current;
            const nextSavedIds = collectProjectAssetIds(submitted);
            const removedAssetIds: string[] = [];
            for (const id of previousSavedIds) {
              if (!nextSavedIds.has(id)) {
                removedAssetIds.push(id);
              }
            }
            lastSavedAssetIdsRef.current = nextSavedIds;
            projectRef.current = {
              ...projectRef.current,
              updatedAt: saved.updatedAt,
            };

            if (removedAssetIds.length > 0) {
              await cleanupOrphanedAssets({
                candidateAssetIds: removedAssetIds,
                protectedAssetIds: collectProjectAssetIds(projectRef.current),
              });
            }
          }
        },
      );

      if (result.ok) {
        if (notifySuccess && result.sameEpoch) {
          pushToast('success', `Saved "${projectRef.current.name}" to browser IndexedDB.`);
        }
        return true;
      }

      if (result.sameEpoch) {
        pushToast('error', result.error ?? 'Failed to save project to IndexedDB.');
      }
      return false;
    },
    [clearAutosaveTimer, pushToast],
  );

  // Debounced autosave (never writes per animation frame or slider tick; pauses during playback or error)
  useEffect(() => {
    clearAutosaveTimer();
    const coord = saveCoordinatorRef.current;
    if (!hasUnsavedChanges || isPlaying || !coord || coord.getState().errorPaused) {
      return;
    }

    autosaveTimerRef.current = window.setTimeout(() => {
      autosaveTimerRef.current = null;
      if (!hasUnsavedChangesRef.current || isPlayingRef.current) return;
      if (saveCoordinatorRef.current?.getState().errorPaused) return;
      void persistCurrentProject(false);
    }, 1800);

    return clearAutosaveTimer;
  }, [project, hasUnsavedChanges, isPlaying, clearAutosaveTimer, persistCurrentProject]);

  const performNewProject = useCallback(() => {
    clearAutosaveTimer();
    const fresh = createDefaultProject();
    lastSavedAssetIdsRef.current = collectProjectAssetIds(fresh);
    setIsPlaying(false);
    projectRef.current = fresh;
    setProject(fresh);
    historyRef.current?.setActiveProject(fresh.id, true);
    setSelectedId('char_demo_humanoid');
    setSelectedBoneName(null);
    setLiveBonePose(null);
    setCurrentFrame(0);
    setLivePreviewTransform(null);
    saveCoordinatorRef.current?.reset(false);
    setPendingReplaceAction(null);
    window.setTimeout(() => controllerRef.current?.setCameraPreset('perspective'), 30);
    pushToast('info', 'Created a new project.');
  }, [clearAutosaveTimer, pushToast]);

  const performLoadSampleProject = useCallback(() => {
    clearAutosaveTimer();
    const sample = createSampleWaveProject();
    lastSavedAssetIdsRef.current = collectProjectAssetIds(sample);
    setIsPlaying(false);
    projectRef.current = sample;
    setProject(sample);
    historyRef.current?.setActiveProject(sample.id, true);
    setSelectedId('char_demo_humanoid');
    setSelectedBoneName(null);
    setLiveBonePose(null);
    setCurrentFrame(0);
    setLivePreviewTransform(null);
    saveCoordinatorRef.current?.reset(false);
    setPendingReplaceAction(null);
    window.setTimeout(() => controllerRef.current?.setCameraPreset('perspective'), 30);
    pushToast('info', 'Loaded Sample Wave Project.');
  }, [clearAutosaveTimer, pushToast]);

  const performLoadProjectById = useCallback(
    async (projectId: string) => {
      clearAutosaveTimer();
      try {
        const loaded = await loadProject(projectId);
        lastSavedAssetIdsRef.current = collectProjectAssetIds(loaded);
        setIsPlaying(false);
        projectRef.current = loaded;
        setProject(loaded);
        historyRef.current?.setActiveProject(loaded.id, false);
        setSelectedId(loaded.objects[0]?.id ?? null);
        setSelectedBoneName(null);
        setLiveBonePose(null);
        setCurrentFrame(0);
        setLivePreviewTransform(null);
        saveCoordinatorRef.current?.reset(false);
        setPendingReplaceAction(null);
        pushToast('success', `Loaded "${loaded.name}".`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to load saved project.';
        pushToast('error', msg);
      }
    },
    [clearAutosaveTimer, pushToast],
  );

  const performImportProjectJSON = useCallback(
    async (file: File) => {
      clearAutosaveTimer();
      try {
        const text = await file.text();
        const parsed = parseProjectJSON(text);
        lastSavedAssetIdsRef.current = new Set();
        setIsPlaying(false);
        projectRef.current = parsed;
        setProject(parsed);
        historyRef.current?.setActiveProject(parsed.id, true);
        setSelectedId(parsed.objects[0]?.id ?? null);
        setSelectedBoneName(null);
        setLiveBonePose(null);
        setCurrentFrame(0);
        setLivePreviewTransform(null);
        saveCoordinatorRef.current?.reset(true);
        setPendingReplaceAction(null);

        const gltfCount = parsed.objects.filter((o) => o.kind === 'gltf').length;
        if (gltfCount > 0) {
          pushToast(
            'info',
            `Opened "${parsed.name}". Note: JSON stores scene & keyframes; GLB/GLTF meshes only load if cached in this browser.`,
          );
        } else {
          pushToast('success', `Opened JSON scene "${parsed.name}".`);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to import project JSON.';
        pushToast('error', msg);
      }
    },
    [clearAutosaveTimer, pushToast],
  );

  const handleRequestNewProject = useCallback(() => {
    if (hasUnsavedChangesRef.current) {
      setPendingReplaceAction({ kind: 'new' });
    } else {
      performNewProject();
    }
  }, [performNewProject]);

  const handleRequestSampleProject = useCallback(() => {
    if (hasUnsavedChangesRef.current) {
      setPendingReplaceAction({ kind: 'sample' });
    } else {
      performLoadSampleProject();
    }
  }, [performLoadSampleProject]);

  const handleSaveProject = useCallback(async () => {
    await persistCurrentProject(true);
  }, [persistCurrentProject]);

  const handleLoadProjectById = useCallback(
    async (projectId: string, projectName?: string) => {
      if (hasUnsavedChangesRef.current) {
        setPendingReplaceAction({ kind: 'load', projectId, projectName });
        return;
      }
      await performLoadProjectById(projectId);
    },
    [performLoadProjectById],
  );

  const handleExportJSON = useCallback(() => {
    try {
      exportProjectToJSON(projectRef.current);
      pushToast('success', `Exported "${projectRef.current.name}" as JSON.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to export scene JSON.';
      pushToast('error', msg);
    }
  }, [pushToast]);

  const handleOpenVideoExport = useCallback(() => {
    setIsPlaying(false);
    setExportModalOpen(true);
  }, []);

  const handleRestoreFrameAfterExport = useCallback(() => {
    const proj = projectRef.current;
    const frame = currentFrameRef.current;
    const fps = Math.max(1, proj.timeline.fps);
    const evaluated = evaluateAllAtFrame(proj, frame);
    controllerRef.current?.applyTimelineTransforms(
      evaluated.transforms,
      frame / fps,
      evaluated.bonePoses,
      evaluated.facePoses,
      evaluated.morphWeights,
      buildDeterministicOptions(proj, frame, 'pause'),
    );
  }, [buildDeterministicOptions, evaluateAllAtFrame]);

  const performImportPortableProject = useCallback(
    async (file: File) => {
      clearAutosaveTimer();
      setPortableStatusMessage(`Preparing "${file.name}"...`);
      try {
        const result = await importPortableProjectPackage(file, {
          onProgress: (p) => {
            setPortableStatusMessage(p.phase === 'done' ? null : p.message);
          },
        });
        lastSavedAssetIdsRef.current = collectProjectAssetIds(result.project);
        setIsPlaying(false);
        projectRef.current = result.project;
        setProject(result.project);
        historyRef.current?.setActiveProject(result.project.id, true);
        setSelectedId(result.project.objects[0]?.id ?? null);
        setSelectedBoneName(null);
        setLiveBonePose(null);
        setCurrentFrame(0);
        setLivePreviewTransform(null);
        saveCoordinatorRef.current?.reset(false);
        setPendingReplaceAction(null);

        const totalAssets = result.manifest.assets.length;
        const assetSummary =
          totalAssets > 0
            ? ` with ${totalAssets} 3D model${totalAssets === 1 ? '' : 's'}`
            : '';
        const idNote = result.reassignedProjectId ? ' (saved as a separate copy)' : '';
        pushToast('success', `Imported "${result.project.name}"${assetSummary}${idNote}.`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to import portable project package.';
        pushToast('error', msg);
      } finally {
        setPortableStatusMessage(null);
      }
    },
    [clearAutosaveTimer, pushToast],
  );

  const handleExportPortableProject = useCallback(
    async (projectId?: string, _projectName?: string) => {
      setPortableStatusMessage('Preparing portable project package...');
      try {
        let sourceProject: StudioProject;
        if (!projectId || projectId === projectRef.current.id) {
          if (hasUnsavedChangesRef.current) {
            const savedOk = await persistCurrentProject(false);
            if (!savedOk) {
              throw new Error('Save failed. Fix storage issues before exporting a portable project.');
            }
          }
          try {
            sourceProject = await loadProject(projectRef.current.id);
          } catch {
            // Untouched new scenes may not have been saved to IndexedDB yet.
            sourceProject = projectRef.current;
          }
        } else {
          sourceProject = await loadProject(projectId);
        }

        const pkg = await buildPortableProjectPackage(sourceProject, {
          onProgress: (p) => {
            setPortableStatusMessage(p.phase === 'done' ? null : p.message);
          },
        });
        downloadPortablePackage(pkg);
        const count = pkg.manifest.assets.length;
        const modelSummary =
          count > 0 ? `, ${count} model${count === 1 ? '' : 's'}` : '';
        pushToast('success', `Exported "${sourceProject.name}" (${pkg.fileName}${modelSummary}).`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to export portable project package.';
        pushToast('error', msg);
      } finally {
        setPortableStatusMessage(null);
      }
    },
    [persistCurrentProject, pushToast],
  );

  const handleImportPortableProject = useCallback(
    async (file: File) => {
      if (hasUnsavedChangesRef.current) {
        setPendingReplaceAction({ kind: 'importPortable', file });
        return;
      }
      await performImportPortableProject(file);
    },
    [performImportPortableProject],
  );

  const handleImportProjectJSON = useCallback(
    async (file: File) => {
      if (hasUnsavedChangesRef.current) {
        setPendingReplaceAction({ kind: 'import', file });
        return;
      }
      await performImportProjectJSON(file);
    },
    [performImportProjectJSON],
  );

  const executePendingReplaceAction = useCallback(
    async (action: NonNullable<typeof pendingReplaceAction>) => {
      if (action.kind === 'new') {
        performNewProject();
      } else if (action.kind === 'sample') {
        performLoadSampleProject();
      } else if (action.kind === 'load') {
        await performLoadProjectById(action.projectId);
      } else if (action.kind === 'importPortable') {
        await performImportPortableProject(action.file);
      } else {
        await performImportProjectJSON(action.file);
      }
    },
    [
      performImportPortableProject,
      performImportProjectJSON,
      performLoadProjectById,
      performLoadSampleProject,
      performNewProject,
    ],
  );

  const handleConfirmDiscardAndContinue = useCallback(async () => {
    const action = pendingReplaceAction;
    if (!action) return;
    setPendingReplaceAction(null);
    await executePendingReplaceAction(action);
  }, [executePendingReplaceAction, pendingReplaceAction]);

  const handleConfirmSaveAndContinue = useCallback(async () => {
    const action = pendingReplaceAction;
    if (!action) return;
    const ok = await persistCurrentProject(false);
    if (!ok) return;
    setPendingReplaceAction(null);
    await executePendingReplaceAction(action);
  }, [executePendingReplaceAction, pendingReplaceAction, persistCurrentProject]);

  const handleProjectDeleted = useCallback(
    (deletedId: string) => {
      historyRef.current?.clearProject(deletedId);
      if (deletedId === projectRef.current.id) {
        lastSavedAssetIdsRef.current = new Set();
        saveCoordinatorRef.current?.markDirty();
        pushToast('info', 'The currently open project was deleted from saved storage. Save again to keep a copy.');
      }
    },
    [pushToast],
  );

  const handleUpdateTimeline = useCallback(
    (patch: Partial<TimelineConfig>) => {
      commitProjectEdit(
        (prev) => {
          const nextTimeline = { ...prev.timeline, ...patch };
          if (currentFrameRef.current > nextTimeline.duration) {
            setCurrentFrame(nextTimeline.duration);
          }
          return { ...prev, timeline: nextTimeline };
        },
        { label: 'Update timeline settings', coalesceKey: `timeline:${Object.keys(patch).sort().join(',')}` },
      );
    },
    [commitProjectEdit],
  );

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (!isExportingVideoRef.current) {
          setExportModalOpen(false);
        }
        setLoadModalOpen(false);
        setPendingReplaceAction(null);
        return;
      }
      if (isExportingVideoRef.current) {
        return;
      }
      const targetEl = e.target as HTMLElement | null;
      const tag = targetEl?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || targetEl?.isContentEditable) {
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) {
        const lower = e.key.toLowerCase();
        if ((e.metaKey || e.ctrlKey) && !e.altKey) {
          if (lower === 's') {
            e.preventDefault();
            handleSaveProject();
          } else if (lower === 'z') {
            e.preventDefault();
            if (e.shiftKey) {
              handleRedo();
            } else {
              handleUndo();
            }
          } else if (lower === 'y' && !e.shiftKey) {
            e.preventDefault();
            handleRedo();
          }
        }
        return;
      }

      switch (e.key.toLowerCase()) {
        case 'q':
          setTransformMode('select');
          break;
        case 'w':
          setTransformMode('translate');
          break;
        case 'e':
          setTransformMode('rotate');
          break;
        case 'r':
          setTransformMode('scale');
          break;
        case 'f':
          controllerRef.current?.focusSelected();
          break;
        case 'k':
          handleAddKeyframe();
          break;
        case ' ':
          e.preventDefault();
          setIsPlaying((p) => !p);
          break;
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleAddKeyframe, handleRedo, handleSaveProject, handleUndo]);

  // Derived selected object & active display transform
  const selectedObject = useMemo(
    () => project.objects.find((o) => o.id === selectedId) ?? null,
    [project.objects, selectedId],
  );

  const selectedTrack = selectedId ? project.tracks[selectedId] : undefined;
  const roundedFrame = Math.round(currentFrame);
  const hasKeyAtCurrent = hasKeyframeAtFrame(project.tracks, selectedId, roundedFrame);
  const hasBoneKeyAtCurrent = hasBoneKeyframeAtFrame(
    project.tracks,
    selectedId,
    selectedBoneName,
    roundedFrame,
  );
  const timelineHasKey = selectedBoneName ? hasBoneKeyAtCurrent : hasKeyAtCurrent;
  const handleTimelineRemoveKey = useCallback(() => {
    if (selectedIdRef.current && selectedBoneRef.current) {
      handleRemoveBoneKeyframe(
        selectedIdRef.current,
        selectedBoneRef.current,
        Math.round(currentFrameRef.current),
      );
      return;
    }
    handleRemoveKeyframe();
  }, [handleRemoveBoneKeyframe, handleRemoveKeyframe]);

  const activeInterpolation: InterpolationMode = useMemo(() => {
    const kf = selectedTrack?.keyframes.find((k) => k.frame === roundedFrame);
    return kf?.interpolation ?? project.timeline.defaultInterpolation;
  }, [selectedTrack, roundedFrame, project.timeline.defaultInterpolation]);

  const activeSelectedTrack = selectedTrack?.muted ? undefined : selectedTrack;

  const displayTransform: TransformData | null = useMemo(() => {
    if (!selectedObject) return null;
    if (livePreviewTransform) return livePreviewTransform;
    if (activeSelectedTrack) {
      const evaluated = evaluateTrackAtFrame(activeSelectedTrack, currentFrame);
      if (evaluated) return evaluated;
    }
    return selectedObject.transform;
  }, [selectedObject, livePreviewTransform, activeSelectedTrack, currentFrame]);

  const selectedRigInfo: RigInfo | null = selectedId ? rigInfos[selectedId] ?? null : null;

  const selectedBonePose: BoneTransformData | null = useMemo(() => {
    if (!selectedObject || !selectedBoneName || !selectedRigInfo) return null;
    if (liveBonePose) return liveBonePose;
    const boneInfo = selectedRigInfo.bones.find((b) => b.name === selectedBoneName);
    if (!boneInfo) return null;

    if (activeSelectedTrack) {
      const animated = evaluateBonePosesAtFrame(activeSelectedTrack, currentFrame);
      if (animated && animated[selectedBoneName]) {
        return animated[selectedBoneName];
      }
    }
    if (selectedObject.bonePoses?.[selectedBoneName]) {
      return selectedObject.bonePoses[selectedBoneName];
    }
    return {
      rotation: { ...boneInfo.restRotation },
      ...(boneInfo.canTranslate ? { position: { ...boneInfo.restPosition } } : {}),
    };
  }, [selectedObject, selectedBoneName, selectedRigInfo, liveBonePose, activeSelectedTrack, currentFrame]);

  const displayFacePose: FacePoseData = useMemo(() => {
    if (!selectedObject) return createDefaultFacePose();
    const combined = evaluateCombinedFaceAtFrame(
      activeSelectedTrack,
      currentFrame,
      selectedObject.facePose,
    );
    return combined ?? createDefaultFacePose();
  }, [selectedObject, activeSelectedTrack, currentFrame]);

  const displayMorphWeights: Record<string, number> = useMemo(() => {
    if (!selectedObject) return {};
    if (activeSelectedTrack) {
      const animated = evaluateMorphWeightsAtFrame(activeSelectedTrack, currentFrame);
      if (animated) return animated;
    }
    return selectedObject.morphWeights ?? {};
  }, [selectedObject, activeSelectedTrack, currentFrame]);

  const sharedInspectorProps = {
    selectedObject,
    displayTransform,
    track: selectedTrack,
    tracks: project.tracks,
    currentFrame,
    hasKeyAtCurrentFrame: hasKeyAtCurrent,
    onUpdateName: handleUpdateName,
    onUpdateTransform: handleUpdateTransform,
    onResetTransform: handleResetTransform,
    onUpdateColor: handleUpdateColor,
    onUpdateAppearance: handleUpdateAppearance,
    onUpdateProportions: handleUpdateProportions,
    onDeleteObject: handleDeleteObject,
    onAddKeyframe: handleAddKeyframe,
    onRemoveKeyframe: handleRemoveKeyframe,
    onJumpToFrame: (f: number) => handleSeekFrame(f),
    onUpdateEmbeddedClip: handleUpdateEmbeddedClip,
    inspectorTab,
    onChangeInspectorTab: setInspectorTab,
    rigInfo: selectedRigInfo,
    selectedBoneName,
    selectedBonePose,
    onSelectBone: handleSelectBone,
    onToggleSkeleton: handleToggleSkeleton,
    showCoordAxes: selectedObject ? Boolean(coordAxesByObject[selectedObject.id]) : false,
    onToggleCoordAxes: handleToggleCoordAxes,
    showColliders: selectedObject ? Boolean(collidersByObject[selectedObject.id]) : false,
    onToggleColliders: handleToggleColliders,
    onUpdatePhysicsConfig: handleUpdatePhysicsConfig,
    onUpdateSecondaryMotionConfig: handleUpdateSecondaryMotionConfig,
    onUpdateBonePose: handleUpdateBonePose,
    onResetBone: handleResetBone,
    onResetAllBones: handleResetAllBones,
    onKeyframeBone: handleKeyframeBone,
    onRemoveBoneKeyframe: handleRemoveBoneKeyframe,
    onToggleIKChain: handleToggleIKChain,
    onUpdateIKTarget: handleUpdateIKTarget,
    onUpdateIKPole: handleUpdateIKPole,
    onSelectIKHandle: handleSelectIKHandle,
    activeGizmoTarget,
    onBakeIKChain: handleBakeIKChain,
    onApplyHandGesture: handleApplyHandGesture,
    fps: project.timeline.fps,
    customFaceClips: project.customFaceClips ?? [],
    displayFacePose,
    displayMorphWeights,
    onUpdateFacePose: handleUpdateFacePose,
    onResetFacePose: handleResetFacePose,
    onKeyframeFace: handleKeyframeFace,
    onKeyframeEyes: handleKeyframeEyes,
    onKeyframeMouth: handleKeyframeMouth,
    onRemoveFaceKeyframe: handleRemoveFaceKeyframe,
    onUpdateMorphWeight: handleUpdateMorphWeight,
    onKeyframeMorphs: handleKeyframeMorphs,
    onUpdateGazeTarget: handleUpdateGazeTarget,
    onSelectGazeGizmo: handleSelectGazeGizmo,
    onUpdateFaceSettings: handleUpdateFaceSettings,
    onUpdatePhonemeTrack: handleUpdatePhonemeTrack,
    onApplyFaceClip: handleApplyFaceClip,
    onSaveFaceClip: handleSaveFaceClip,
    onDeleteFaceClip: handleDeleteFaceClip,
    customClips: project.customClips ?? [],
    timelineDuration: project.timeline.duration,
    blendPreviewActive,
    blendPreviewA,
    blendPreviewB,
    blendPreviewWeight,
    onAddClipLayer: handleAddClipLayer,
    onUpdateClipLayer: handleUpdateClipLayer,
    onRemoveClipLayer: handleRemoveClipLayer,
    onClearClipLayers: handleClearClipLayers,
    onBakeLayersToKeyframes: handleBakeLayersToKeyframes,
    onSaveTrackAsClip: handleSaveTrackAsClip,
    onDeleteCustomClip: handleDeleteCustomClip,
    onToggleTrackMuted: handleToggleTrackMuted,
    onConvertSampleTrackToClip: handleConvertSampleTrackToClip,
    onRemoveSampleTrack: handleRemoveSampleTrack,
    onUpdateBlendPreview: handleUpdateBlendPreview,
    onApplyClipAtCurrentFrame: handleApplyClipAtCurrentFrame,
    embeddedClips: selectedObject ? embeddedClipsByObject[selectedObject.id] : undefined,
    embeddedPlayback: selectedObject ? embeddedPlaybackByObject[selectedObject.id] ?? null : null,
    onPlayEmbeddedClip: handlePlayEmbeddedClip,
    onPauseEmbeddedClip: handlePauseEmbeddedClip,
    onStopEmbeddedClip: handleStopEmbeddedClip,
    onSeekEmbeddedClip: handleSeekEmbeddedClip,
    onUpdateEmbeddedOptions: handleUpdateEmbeddedOptions,
  };

  return (
    <div className="flex h-[100dvh] w-screen flex-col overflow-hidden bg-[#121418] text-[#e8eaee]">
      {/* Top Toolbar */}
      <TopToolbar
        projectName={project.name}
        onProjectNameChange={(name) => {
          commitProjectEdit(
            (prev) => ({ ...prev, name }),
            { label: 'Rename project', coalesceKey: 'projectName' },
          );
        }}
        hasUnsavedChanges={hasUnsavedChanges}
        isSaving={isSaving}
        saveStatus={saveStatus}
        saveErrorMessage={saveErrorMessage}
        onNewProject={handleRequestNewProject}
        onSaveProject={handleSaveProject}
        onOpenLoadModal={() => setLoadModalOpen(true)}
        onExportJSON={handleExportJSON}
        onOpenVideoExport={handleOpenVideoExport}
        onImportModelFile={handleImportModelFile}
        onImportProjectJSON={handleImportProjectJSON}
        leftPanelOpen={leftPanelOpen}
        rightPanelOpen={rightPanelOpen}
        onToggleLeftPanel={() => setLeftPanelOpen((v) => !v)}
        onToggleRightPanel={() => setRightPanelOpen((v) => !v)}
        canUndo={historySnapshot.canUndo}
        canRedo={historySnapshot.canRedo}
        undoLabel={historySnapshot.undoLabel}
        redoLabel={historySnapshot.redoLabel}
        onUndo={handleUndo}
        onRedo={handleRedo}
      />

      {/* Middle Studio Workspace */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {/* Desktop Left Scene Hierarchy Panel */}
        {leftPanelOpen && (
          <aside className="hidden w-56 shrink-0 border-r border-[#2c313d] md:block lg:w-60">
            <SceneHierarchy
              objects={project.objects}
              selectedId={selectedId}
              onSelect={(id) => {
                setSelectedId(id);
                setSelectedBoneName(null);
                setLiveBonePose(null);
                setLivePreviewTransform(null);
              }}
              onToggleVisibility={handleToggleVisibility}
              onDuplicate={handleDuplicateObject}
              onDelete={handleDeleteObject}
              onAddHumanoid={handleAddHumanoid}
              onAddPrimitive={handleAddPrimitive}
              onImportModelFile={handleImportModelFile}
            />
          </aside>
        )}

        {/* Main 3D Viewport (Dedicated isolated mount ref) */}
        <main className="relative min-h-0 min-w-0 flex-1 bg-[#171a21]">
          <div ref={canvasMountRef} className="h-full w-full" />

          <ViewportHUD
            transformMode={transformMode}
            onTransformModeChange={setTransformMode}
            transformSpace={transformSpace}
            onToggleSpace={() =>
              setTransformSpace((s) => (s === 'world' ? 'local' : 'world'))
            }
            gridVisible={gridVisible}
            onToggleGrid={() => setGridVisible((g) => !g)}
            onCameraPreset={(preset: CameraPreset) =>
              controllerRef.current?.setCameraPreset(preset)
            }
            onFocusSelected={() => controllerRef.current?.focusSelected()}
            hasRig={Boolean(selectedRigInfo && selectedRigInfo.boneCount > 0)}
            showSkeleton={Boolean(selectedObject?.showSkeleton)}
            onToggleSkeleton={
              selectedObject ? () => handleToggleSkeleton(selectedObject.id) : undefined
            }
            selectedBoneName={selectedBoneName}
            activeGizmoTarget={activeGizmoTarget}
            onClearBone={() => handleSelectBone(null)}
          />

          {contextLost && (
            <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-[#121418]/90 px-4 text-center">
              <div className="max-w-xs rounded-lg border border-[#363d4d] bg-[#1a1d24] p-4 text-xs text-[#d8dce4]">
                WebGL viewport context was interrupted. Attempting to recover automatically...
              </div>
            </div>
          )}
        </main>

        {/* Desktop Right Object Properties & Rig Inspector */}
        {rightPanelOpen && (
          <aside className="hidden w-64 shrink-0 border-l border-[#2c313d] md:block lg:w-72">
            <PropertiesPanel {...sharedInspectorProps} />
          </aside>
        )}
      </div>

      {/* Desktop Collapsible Animation Timeline */}
      <div
        className={`hidden shrink-0 md:block ${timelineCollapsed ? 'h-11' : 'h-48'}`}
      >
        <TimelinePanel
          objects={project.objects}
          tracks={project.tracks}
          selectedId={selectedId}
          timeline={project.timeline}
          currentFrame={currentFrame}
          isPlaying={isPlaying}
          collapsed={timelineCollapsed}
          onToggleCollapsed={() => setTimelineCollapsed((c) => !c)}
          onSelectObject={(id) => {
            setSelectedId(id);
            setSelectedBoneName(null);
            setLiveBonePose(null);
            setLivePreviewTransform(null);
          }}
          onPlayPause={() => setIsPlaying((p) => !p)}
          onSeekFrame={handleSeekFrame}
          onUpdateTimeline={handleUpdateTimeline}
          onAddKeyframe={handleAddKeyframe}
          onRemoveKeyframe={handleTimelineRemoveKey}
          onMoveKeyframe={handleMoveKeyframe}
          hasKeyAtCurrentFrame={timelineHasKey}
          activeInterpolation={activeInterpolation}
          onChangeInterpolation={handleChangeInterpolation}
          selectedBoneName={selectedBoneName}
          customClips={project.customClips ?? []}
        />
      </div>

      {/* Mobile Collapsible Bottom Drawer */}
      {mobileTab !== 'viewport' && (
        <div className="flex h-[46dvh] max-h-[360px] shrink-0 flex-col border-t border-[#323846] bg-[#1a1d24] md:hidden">
          <div className="flex h-8 shrink-0 items-center justify-between border-b border-[#282d39] px-3">
            <span className="text-[11px] font-semibold capitalize text-[#cfd4de]">
              {mobileTab}
            </span>
            <button
              type="button"
              onClick={() => setMobileTab('viewport')}
              aria-label="Collapse panel"
              className="inline-flex h-7 w-7 items-center justify-center rounded text-[#9aa3b5] hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-hidden">
            {mobileTab === 'scene' && (
              <SceneHierarchy
                objects={project.objects}
                selectedId={selectedId}
                onSelect={(id) => {
                  setSelectedId(id);
                  setSelectedBoneName(null);
                  setLiveBonePose(null);
                  setLivePreviewTransform(null);
                }}
                onToggleVisibility={handleToggleVisibility}
                onDuplicate={handleDuplicateObject}
                onDelete={handleDeleteObject}
                onAddHumanoid={handleAddHumanoid}
                onAddPrimitive={handleAddPrimitive}
                onImportModelFile={handleImportModelFile}
              />
            )}
            {mobileTab === 'properties' && (
              <PropertiesPanel {...sharedInspectorProps} />
            )}
            {mobileTab === 'timeline' && (
              <TimelinePanel
                objects={project.objects}
                tracks={project.tracks}
                selectedId={selectedId}
                timeline={project.timeline}
                currentFrame={currentFrame}
                isPlaying={isPlaying}
                collapsed={false}
                hideCollapseToggle
                onToggleCollapsed={() => undefined}
                onSelectObject={(id) => {
                  setSelectedId(id);
                  setSelectedBoneName(null);
                  setLiveBonePose(null);
                  setLivePreviewTransform(null);
                }}
                onPlayPause={() => setIsPlaying((p) => !p)}
                onSeekFrame={handleSeekFrame}
                onUpdateTimeline={handleUpdateTimeline}
                onAddKeyframe={handleAddKeyframe}
                onRemoveKeyframe={handleTimelineRemoveKey}
                onMoveKeyframe={handleMoveKeyframe}
                hasKeyAtCurrentFrame={timelineHasKey}
                activeInterpolation={activeInterpolation}
                onChangeInterpolation={handleChangeInterpolation}
                selectedBoneName={selectedBoneName}
                customClips={project.customClips ?? []}
              />
            )}
          </div>
        </div>
      )}

      {/* Android Mobile Bottom Tab Navigation (48px thumb-friendly targets) */}
      <nav
        aria-label="Studio panels"
        className="grid h-12 shrink-0 grid-cols-4 border-t border-[#2c313d] bg-[#161920] md:hidden"
      >
        {(
          [
            { id: 'viewport', label: 'Viewport', icon: Box },
            { id: 'scene', label: 'Scene', icon: Layers },
            { id: 'properties', label: 'Props', icon: SlidersHorizontal },
            { id: 'timeline', label: 'Timeline', icon: Clapperboard },
          ] as const
        ).map(({ id, label, icon: Icon }) => {
          const active = mobileTab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setMobileTab(active && id !== 'viewport' ? 'viewport' : id)}
              className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors ${
                active ? 'text-amber-400' : 'text-[#9aa3b5]'
              }`}
            >
              <Icon className="h-4 w-4" />
              <span>{label}</span>
            </button>
          );
        })}
      </nav>

      {/* Saved Projects Modal */}
      <ProjectsModal
        open={loadModalOpen}
        currentProjectId={project.id}
        protectedAssetIds={collectProjectAssetIds(project)}
        onClose={() => setLoadModalOpen(false)}
        onLoadProject={handleLoadProjectById}
        onLoadSampleProject={handleRequestSampleProject}
        onImportProjectJSON={handleImportProjectJSON}
        onExportPortableProject={handleExportPortableProject}
        onImportPortableProject={handleImportPortableProject}
        portableStatusMessage={portableStatusMessage}
        onProjectDeleted={handleProjectDeleted}
      />

      {/* Deterministic Video Export Modal */}
      <VideoExportModal
        open={exportModalOpen}
        project={project}
        controller={controllerRef.current}
        selectedObjectId={selectedId}
        blendPreview={blendPreviewRef.current}
        onClose={() => {
          if (!isExportingVideoRef.current) {
            setExportModalOpen(false);
          }
        }}
        onPausePlayback={() => setIsPlaying(false)}
        onRestoreFrame={handleRestoreFrameAfterExport}
        onExportStateChange={setIsExportingVideo}
        onNotify={pushToast}
      />

      {/* Unsaved Changes Confirmation Dialog for New / Load / Import (avoids window.confirm) */}
      {pendingReplaceAction && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setPendingReplaceAction(null)}
        >
          <div
            className="w-full max-w-sm rounded-lg border border-[#353c4a] bg-[#1a1d24] p-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="font-display text-sm font-semibold text-[#f0f2f6]">
              {pendingReplaceAction.kind === 'new'
                ? 'Start a new project?'
                : pendingReplaceAction.kind === 'sample'
                  ? 'Load sample project?'
                  : pendingReplaceAction.kind === 'load'
                    ? 'Load another project?'
                    : pendingReplaceAction.kind === 'importPortable'
                      ? 'Import portable project?'
                      : 'Import JSON project?'}
            </h2>
            <p className="mt-1.5 text-xs leading-relaxed text-[#a8b0bf]">
              You have unsaved changes in <strong className="text-[#e8eaee]">{project.name}</strong>.
              {pendingReplaceAction.kind === 'load' && pendingReplaceAction.projectName
                ? ` Opening "${pendingReplaceAction.projectName}" will replace your current workspace.`
                : pendingReplaceAction.kind === 'import' || pendingReplaceAction.kind === 'importPortable'
                  ? ` Importing "${pendingReplaceAction.file.name}" will replace your current workspace.`
                  : pendingReplaceAction.kind === 'sample'
                    ? ' Loading the sample wave project will replace your current workspace.'
                    : ' Starting a new project will replace your current workspace.'}
            </p>
            <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingReplaceAction(null)}
                className="h-8 rounded px-3 text-xs font-medium text-[#b5bcc9] hover:bg-[#252a35] hover:text-white"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isSaving}
                onClick={handleConfirmDiscardAndContinue}
                className="h-8 rounded border border-[#3a4252] px-3 text-xs font-medium text-[#e8eaee] hover:bg-[#252a35] disabled:opacity-60"
              >
                Discard
              </button>
              <button
                type="button"
                disabled={isSaving}
                onClick={handleConfirmSaveAndContinue}
                className="h-8 rounded bg-amber-500 px-3 text-xs font-semibold text-[#15171c] hover:bg-amber-400 disabled:opacity-60"
              >
                {isSaving ? 'Saving...' : 'Save & Continue'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Portable Package Progress Pill (when modal is closed) */}
      {portableStatusMessage && !loadModalOpen && (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-none fixed bottom-16 left-1/2 z-50 flex -translate-x-1/2 items-center gap-2 rounded-md border border-amber-500/40 bg-[#1a1d24] px-3 py-2 text-xs text-amber-200 shadow-lg md:bottom-4"
        >
          <span>{portableStatusMessage}</span>
        </div>
      )}

      {/* Real Status Toasts */}
      <StudioToast toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
