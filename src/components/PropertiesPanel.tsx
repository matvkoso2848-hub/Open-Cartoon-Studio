import { useEffect, useRef, useState } from 'react';
import {
  Bone,
  Diamond,
  Layers,
  Pause,
  Play,
  RotateCcw,
  SlidersHorizontal,
  Smile,
  Trash2,
} from 'lucide-react';
import {
  ActiveRigGizmoTarget,
  AnimationClipAsset,
  AnimationClipInstance,
  AnimationTrack,
  BoneTransformData,
  CharacterAppearance,
  CharacterPhysicsSettings,
  SecondaryMotionSettings,
  CharacterProportions,
  EmbeddedClipInfo,
  EmbeddedPlaybackState,
  FacePoseData,
  FacialClipAsset,
  GazeTargetData,
  HandGestureId,
  IKChainId,
  InspectorTab,
  PhonemeKeyframe,
  ProceduralFaceSettings,
  RigInfo,
  SceneObjectData,
  TransformData,
  Vec3,
  roundNum,
} from '../types/studio';
import {
  CHARACTER_BODY_PRESETS,
  PROPORTION_SLIDERS,
  cloneCharacterProportions,
  createDefaultCharacterProportions,
  detectActiveBodyPreset,
} from '../engine/characterProportions';
import { RigPanel } from './RigPanel';
import { FacePanel } from './FacePanel';
import { AnimationPanel, type ClipAddMode } from './AnimationPanel';
import { AppearanceSection } from './AppearanceSection';

interface PropertiesPanelProps {
  selectedObject: SceneObjectData | null;
  displayTransform: TransformData | null;
  track: AnimationTrack | undefined;
  tracks: Record<string, AnimationTrack>;
  currentFrame: number;
  hasKeyAtCurrentFrame: boolean;
  onUpdateName: (id: string, name: string) => void;
  onUpdateTransform: (id: string, transform: TransformData) => void;
  onResetTransform: (id: string) => void;
  onUpdateColor: (id: string, color: string) => void;
  onUpdateAppearance?: (
    id: string,
    appearance: CharacterAppearance,
    options?: { label?: string; coalesceKey?: string },
  ) => void;
  onUpdateProportions?: (id: string, proportions: CharacterProportions) => void;
  onDeleteObject: (id: string) => void;
  onAddKeyframe: () => void;
  onRemoveKeyframe: (frame: number) => void;
  onJumpToFrame: (frame: number) => void;
  onUpdateEmbeddedClip: (id: string, clipName: string | null, play: boolean) => void;
  // Version 0.2 & 0.3 Rigging, Face & Animation Props
  inspectorTab: InspectorTab;
  onChangeInspectorTab: (tab: InspectorTab) => void;
  rigInfo: RigInfo | null;
  selectedBoneName: string | null;
  selectedBonePose: BoneTransformData | null;
  onSelectBone: (boneName: string | null) => void;
  onToggleSkeleton: (objectId: string) => void;
  showCoordAxes?: boolean;
  onToggleCoordAxes?: (objectId: string) => void;
  showColliders?: boolean;
  onToggleColliders?: (objectId: string) => void;
  onUpdatePhysicsConfig?: (objectId: string, config: CharacterPhysicsSettings) => void;
  onUpdateSecondaryMotionConfig?: (objectId: string, config: SecondaryMotionSettings) => void;
  onUpdateBonePose: (objectId: string, boneName: string, pose: BoneTransformData) => void;
  onResetBone: (objectId: string, boneName: string) => void;
  onResetAllBones: (objectId: string) => void;
  onKeyframeBone: (objectId: string, boneName: string) => void;
  onRemoveBoneKeyframe: (objectId: string, boneName: string, frame: number) => void;
  onToggleIKChain: (objectId: string, chainId: IKChainId, enabled: boolean) => void;
  onUpdateIKTarget: (objectId: string, chainId: IKChainId, target: Vec3) => void;
  onUpdateIKPole: (objectId: string, chainId: IKChainId, poleOffset: Vec3) => void;
  onSelectIKHandle: (objectId: string, chainId: IKChainId, role: 'target' | 'pole') => void;
  activeGizmoTarget: ActiveRigGizmoTarget;
  onBakeIKChain: (objectId: string, chainId: IKChainId) => void;
  onApplyHandGesture: (
    objectId: string,
    gestureId: HandGestureId,
    side: 'left' | 'right' | 'both',
  ) => void;
  // Facial animation props (V0.3 + V0.4)
  fps: number;
  customFaceClips: FacialClipAsset[];
  displayFacePose: FacePoseData;
  displayMorphWeights: Record<string, number>;
  onUpdateFacePose: (objectId: string, facePose: FacePoseData) => void;
  onResetFacePose: (objectId: string) => void;
  onKeyframeFace: (objectId: string, expressionName?: string) => void;
  onKeyframeEyes: (objectId: string) => void;
  onKeyframeMouth: (objectId: string) => void;
  onRemoveFaceKeyframe: (objectId: string, frame: number) => void;
  onUpdateMorphWeight: (objectId: string, morphName: string, weight: number) => void;
  onKeyframeMorphs: (objectId: string) => void;
  onUpdateGazeTarget: (objectId: string, gaze: GazeTargetData) => void;
  onSelectGazeGizmo: (objectId: string) => void;
  onUpdateFaceSettings: (objectId: string, settings: ProceduralFaceSettings) => void;
  onUpdatePhonemeTrack: (objectId: string, phonemes: PhonemeKeyframe[]) => void;
  onApplyFaceClip: (objectId: string, clip: FacialClipAsset) => void;
  onSaveFaceClip: (objectId: string, name: string) => void;
  onDeleteFaceClip: (clipId: string) => void;
  // Clip Library & Blending props
  customClips: AnimationClipAsset[];
  timelineDuration: number;
  blendPreviewActive: boolean;
  blendPreviewA: string;
  blendPreviewB: string;
  blendPreviewWeight: number;
  onAddClipLayer: (objectId: string, clipId: string, mode: ClipAddMode) => void;
  onUpdateClipLayer: (
    objectId: string,
    layerId: string,
    patch: Partial<AnimationClipInstance>,
  ) => void;
  onRemoveClipLayer: (objectId: string, layerId: string) => void;
  onClearClipLayers: (objectId: string) => void;
  onBakeLayersToKeyframes: (objectId: string) => void;
  onSaveTrackAsClip: (objectId: string, name: string) => void;
  onDeleteCustomClip: (clipId: string) => void;
  onToggleTrackMuted?: (objectId: string) => void;
  onConvertSampleTrackToClip?: (objectId: string) => void;
  onRemoveSampleTrack?: (objectId: string) => void;
  onUpdateBlendPreview: (patch: {
    active?: boolean;
    clipA?: string;
    clipB?: string;
    weight?: number;
  }) => void;
  onApplyClipAtCurrentFrame: (objectId: string, clipId: string) => void;
  embeddedClips?: EmbeddedClipInfo[];
  embeddedPlayback?: EmbeddedPlaybackState | null;
  onPlayEmbeddedClip?: (objectId: string, clipName?: string | null) => void;
  onPauseEmbeddedClip?: (objectId: string) => void;
  onStopEmbeddedClip?: (objectId: string) => void;
  onSeekEmbeddedClip?: (objectId: string, timeSec: number) => void;
  onUpdateEmbeddedOptions?: (
    objectId: string,
    options: { speed?: number; loop?: boolean },
  ) => void;
}

const COLOR_SWATCHES = [
  '#e07a3f',
  '#3b82f6',
  '#10b981',
  '#eab308',
  '#e11d48',
  '#8b5cf6',
  '#64748b',
  '#e2e8f0',
];

function formatBytes(bytes: number): string {
  if (bytes <= 0) return 'Procedural';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

interface AxisInputProps {
  axis: 'x' | 'y' | 'z';
  value: number;
  step: number;
  min?: number;
  onChange: (value: number) => void;
  ariaLabel: string;
}

export function AxisInput({ axis, value, step, min, onChange, ariaLabel }: AxisInputProps) {
  const dragStartX = useRef<number | null>(null);
  const dragStartVal = useRef<number>(value);
  const [isFocused, setIsFocused] = useState(false);
  const [draft, setDraft] = useState(() => (Number.isFinite(value) ? String(value) : '0'));

  useEffect(() => {
    if (!isFocused) {
      setDraft(Number.isFinite(value) ? String(value) : '0');
    }
  }, [value, isFocused]);

  const axisColor =
    axis === 'x'
      ? 'text-rose-400'
      : axis === 'y'
        ? 'text-emerald-400'
        : 'text-sky-400';

  const handleLabelPointerDown = (e: React.PointerEvent<HTMLSpanElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStartX.current = e.clientX;
    dragStartVal.current = value;
  };

  const handleLabelPointerMove = (e: React.PointerEvent<HTMLSpanElement>) => {
    if (dragStartX.current === null) return;
    const dx = e.clientX - dragStartX.current;
    let next = dragStartVal.current + dx * step * 0.6;
    if (min !== undefined) next = Math.max(min, next);
    onChange(roundNum(next, step >= 1 ? 1 : 3));
  };

  const handleLabelPointerUp = () => {
    dragStartX.current = null;
  };

  return (
    <div className="flex h-9 min-w-0 items-center overflow-hidden rounded border border-[#2f3644] bg-[#14171d] focus-within:border-amber-500/80 md:h-8">
      <span
        onPointerDown={handleLabelPointerDown}
        onPointerMove={handleLabelPointerMove}
        onPointerUp={handleLabelPointerUp}
        onPointerCancel={handleLabelPointerUp}
        style={{ touchAction: 'none' }}
        title="Drag left or right to scrub value"
        className={`flex h-full w-7 shrink-0 cursor-ew-resize select-none items-center justify-center border-r border-[#262b36] text-[11px] font-semibold uppercase md:w-6 ${axisColor}`}
      >
        {axis}
      </span>
      <input
        type="number"
        inputMode="decimal"
        step={step}
        min={min}
        aria-label={ariaLabel}
        value={isFocused ? draft : Number.isFinite(value) ? value : 0}
        onFocus={() => {
          setIsFocused(true);
          setDraft(Number.isFinite(value) ? String(value) : '0');
        }}
        onChange={(e) => {
          const text = e.target.value;
          setDraft(text);
          if (text === '' || text === '-' || text === '.' || text === '-.') {
            return;
          }
          const parsed = parseFloat(text);
          if (Number.isFinite(parsed)) {
            onChange(min !== undefined ? Math.max(min, parsed) : parsed);
          }
        }}
        onBlur={() => {
          setIsFocused(false);
          const parsed = parseFloat(draft);
          if (Number.isFinite(parsed)) {
            const clamped = min !== undefined ? Math.max(min, parsed) : parsed;
            const rounded = roundNum(clamped, step >= 1 ? 2 : 3);
            setDraft(String(rounded));
            if (rounded !== value) {
              onChange(rounded);
            }
          } else {
            setDraft(Number.isFinite(value) ? String(value) : '0');
          }
        }}
        className="font-mono-num h-full w-full min-w-0 bg-transparent px-1.5 text-xs text-[#e6e9ef] outline-none"
      />
    </div>
  );
}

export function PropertiesPanel({
  selectedObject,
  displayTransform,
  track,
  tracks,
  currentFrame,
  hasKeyAtCurrentFrame,
  onUpdateName,
  onUpdateTransform,
  onResetTransform,
  onUpdateColor,
  onUpdateAppearance,
  onUpdateProportions,
  onDeleteObject,
  onAddKeyframe,
  onRemoveKeyframe,
  onJumpToFrame,
  onUpdateEmbeddedClip,
  inspectorTab,
  onChangeInspectorTab,
  rigInfo,
  selectedBoneName,
  selectedBonePose,
  onSelectBone,
  onToggleSkeleton,
  showCoordAxes,
  onToggleCoordAxes,
  showColliders,
  onToggleColliders,
  onUpdatePhysicsConfig,
  onUpdateSecondaryMotionConfig,
  onUpdateBonePose,
  onResetBone,
  onResetAllBones,
  onKeyframeBone,
  onRemoveBoneKeyframe,
  onToggleIKChain,
  onUpdateIKTarget,
  onUpdateIKPole,
  onSelectIKHandle,
  activeGizmoTarget,
  onBakeIKChain,
  onApplyHandGesture,
  fps,
  customFaceClips,
  displayFacePose,
  displayMorphWeights,
  onUpdateFacePose,
  onResetFacePose,
  onKeyframeFace,
  onKeyframeEyes,
  onKeyframeMouth,
  onRemoveFaceKeyframe,
  onUpdateMorphWeight,
  onKeyframeMorphs,
  onUpdateGazeTarget,
  onSelectGazeGizmo,
  onUpdateFaceSettings,
  onUpdatePhonemeTrack,
  onApplyFaceClip,
  onSaveFaceClip,
  onDeleteFaceClip,
  customClips,
  timelineDuration,
  blendPreviewActive,
  blendPreviewA,
  blendPreviewB,
  blendPreviewWeight,
  onAddClipLayer,
  onUpdateClipLayer,
  onRemoveClipLayer,
  onClearClipLayers,
  onBakeLayersToKeyframes,
  onSaveTrackAsClip,
  onDeleteCustomClip,
  onToggleTrackMuted,
  onConvertSampleTrackToClip,
  onRemoveSampleTrack,
  onUpdateBlendPreview,
  onApplyClipAtCurrentFrame,
  embeddedClips,
  embeddedPlayback,
  onPlayEmbeddedClip,
  onPauseEmbeddedClip,
  onStopEmbeddedClip,
  onSeekEmbeddedClip,
  onUpdateEmbeddedOptions,
}: PropertiesPanelProps) {
  if (!selectedObject || !displayTransform) {
    return (
      <div className="flex h-full min-h-0 flex-col bg-[#1b1f27]">
        <div className="flex h-9 shrink-0 items-center border-b border-[#2c313d] px-3">
          <h2 className="text-xs font-semibold tracking-wide text-[#e2e6ee]">Properties</h2>
        </div>
        <div className="flex flex-1 flex-col items-center justify-center px-5 text-center text-xs text-[#8a93a5]">
          <p className="mb-1 text-[#b7becb]">No object selected</p>
          <p>Tap or click an object in the 3D viewport or Scene list to edit its transform, rig, and keyframes.</p>
        </div>
      </div>
    );
  }

  const updateVector = (
    group: 'position' | 'rotation' | 'scale',
    axis: 'x' | 'y' | 'z',
    val: number,
  ) => {
    const next: TransformData = {
      position: { ...displayTransform.position },
      rotation: { ...displayTransform.rotation },
      scale: { ...displayTransform.scale },
    };
    next[group][axis] = val;
    onUpdateTransform(selectedObject.id, next);
  };

  const meta = selectedObject.modelMeta;

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#1b1f27]">
      {/* Panel Header */}
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-[#2c313d] px-3">
        <h2 className="text-xs font-semibold tracking-wide text-[#e2e6ee]">Inspector</h2>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => onResetTransform(selectedObject.id)}
            title="Reset Transform"
            aria-label="Reset object transform"
            className="inline-flex h-7 w-7 items-center justify-center rounded text-[#8d96a8] hover:bg-[#272d39] hover:text-white"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onDeleteObject(selectedObject.id)}
            title="Delete Object"
            aria-label="Delete selected object"
            className="inline-flex h-7 w-7 items-center justify-center rounded text-[#8d96a8] hover:bg-rose-500/20 hover:text-rose-300"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Segmented Object | Rig | Face | Anim Tabs */}
      <div className="grid shrink-0 grid-cols-4 border-b border-[#2c313d] bg-[#161920] p-1">
        <button
          type="button"
          onClick={() => onChangeInspectorTab('object')}
          className={`flex h-8 items-center justify-center gap-1 rounded px-1 text-[11px] font-medium transition-colors md:h-7 ${
            inspectorTab === 'object'
              ? 'bg-[#2a303d] text-[#f0f2f6]'
              : 'text-[#8e97a9] hover:text-[#d7dce5]'
          }`}
        >
          <SlidersHorizontal className="h-3 w-3 shrink-0" />
          <span>Object</span>
        </button>
        <button
          type="button"
          onClick={() => onChangeInspectorTab('rig')}
          className={`flex h-8 items-center justify-center gap-1 rounded px-1 text-[11px] font-medium transition-colors md:h-7 ${
            inspectorTab === 'rig'
              ? 'bg-[#2a303d] text-amber-300'
              : 'text-[#8e97a9] hover:text-[#d7dce5]'
          }`}
        >
          <Bone className="h-3 w-3 shrink-0" />
          <span>Rig</span>
        </button>
        <button
          type="button"
          onClick={() => onChangeInspectorTab('face')}
          className={`flex h-8 items-center justify-center gap-1 rounded px-1 text-[11px] font-medium transition-colors md:h-7 ${
            inspectorTab === 'face'
              ? 'bg-[#2a303d] text-amber-300'
              : 'text-[#8e97a9] hover:text-[#d7dce5]'
          }`}
        >
          <Smile className="h-3 w-3 shrink-0" />
          <span>Face</span>
        </button>
        <button
          type="button"
          onClick={() => onChangeInspectorTab('animation')}
          className={`flex h-8 items-center justify-center gap-1 rounded px-1 text-[11px] font-medium transition-colors md:h-7 ${
            inspectorTab === 'animation'
              ? 'bg-[#2a303d] text-amber-300'
              : 'text-[#8e97a9] hover:text-[#d7dce5]'
          }`}
        >
          <Layers className="h-3 w-3 shrink-0" />
          <span>Anim</span>
        </button>
      </div>

      {inspectorTab === 'rig' ? (
        <RigPanel
          selectedObject={selectedObject}
          rigInfo={rigInfo}
          selectedBoneName={selectedBoneName}
          selectedBonePose={selectedBonePose}
          tracks={tracks}
          currentFrame={currentFrame}
          onSelectBone={onSelectBone}
          onToggleSkeleton={onToggleSkeleton}
          showCoordAxes={showCoordAxes}
          onToggleCoordAxes={onToggleCoordAxes}
          showColliders={showColliders}
          onToggleColliders={onToggleColliders}
          onUpdatePhysicsConfig={onUpdatePhysicsConfig}
          onUpdateSecondaryMotionConfig={onUpdateSecondaryMotionConfig}
          onUpdateBonePose={onUpdateBonePose}
          onResetBone={onResetBone}
          onResetAllBones={onResetAllBones}
          onKeyframeBone={onKeyframeBone}
          onRemoveBoneKeyframe={onRemoveBoneKeyframe}
          onJumpToFrame={onJumpToFrame}
          onToggleIKChain={onToggleIKChain}
          onUpdateIKTarget={onUpdateIKTarget}
          onUpdateIKPole={onUpdateIKPole}
          onSelectIKHandle={onSelectIKHandle}
          activeGizmoTarget={activeGizmoTarget}
          onBakeIKChain={onBakeIKChain}
          onApplyHandGesture={onApplyHandGesture}
        />
      ) : inspectorTab === 'face' ? (
        <FacePanel
          selectedObject={selectedObject}
          rigInfo={rigInfo}
          tracks={tracks}
          displayFacePose={displayFacePose}
          displayMorphWeights={displayMorphWeights}
          currentFrame={currentFrame}
          fps={fps}
          activeGizmoTarget={activeGizmoTarget}
          customFaceClips={customFaceClips}
          onUpdateFacePose={onUpdateFacePose}
          onResetFacePose={onResetFacePose}
          onKeyframeFace={onKeyframeFace}
          onKeyframeEyes={onKeyframeEyes}
          onKeyframeMouth={onKeyframeMouth}
          onRemoveFaceKeyframe={onRemoveFaceKeyframe}
          onJumpToFrame={onJumpToFrame}
          onUpdateMorphWeight={onUpdateMorphWeight}
          onKeyframeMorphs={onKeyframeMorphs}
          onUpdateGazeTarget={onUpdateGazeTarget}
          onSelectGazeGizmo={onSelectGazeGizmo}
          onUpdateFaceSettings={onUpdateFaceSettings}
          onUpdatePhonemeTrack={onUpdatePhonemeTrack}
          onApplyFaceClip={onApplyFaceClip}
          onSaveFaceClip={onSaveFaceClip}
          onDeleteFaceClip={onDeleteFaceClip}
        />
      ) : inspectorTab === 'animation' ? (
        <AnimationPanel
          selectedObject={selectedObject}
          track={track}
          customClips={customClips}
          currentFrame={currentFrame}
          timelineDuration={timelineDuration}
          blendPreviewActive={blendPreviewActive}
          blendPreviewA={blendPreviewA}
          blendPreviewB={blendPreviewB}
          blendPreviewWeight={blendPreviewWeight}
          onAddClipLayer={onAddClipLayer}
          onUpdateClipLayer={onUpdateClipLayer}
          onRemoveClipLayer={onRemoveClipLayer}
          onClearClipLayers={onClearClipLayers}
          onBakeLayersToKeyframes={onBakeLayersToKeyframes}
          onSaveTrackAsClip={onSaveTrackAsClip}
          onDeleteCustomClip={onDeleteCustomClip}
          onToggleTrackMuted={onToggleTrackMuted}
          onConvertSampleTrackToClip={onConvertSampleTrackToClip}
          onRemoveSampleTrack={onRemoveSampleTrack}
          onUpdateBlendPreview={onUpdateBlendPreview}
          onApplyClipAtCurrentFrame={onApplyClipAtCurrentFrame}
          embeddedClips={embeddedClips}
          embeddedPlayback={embeddedPlayback}
          onPlayEmbeddedClip={onPlayEmbeddedClip}
          onPauseEmbeddedClip={onPauseEmbeddedClip}
          onStopEmbeddedClip={onStopEmbeddedClip}
          onSeekEmbeddedClip={onSeekEmbeddedClip}
          onUpdateEmbeddedOptions={onUpdateEmbeddedOptions}
        />
      ) : (
      /* Scrollable Inspector Body */
      <div className="studio-scroll flex-1 overflow-y-auto">
        {/* Identity */}
        <section className="border-b border-[#2c313d] p-3">
          <label className="mb-1 block text-[11px] text-[#8f97a8]">Object Name</label>
          <input
            type="text"
            aria-label="Object name"
            value={selectedObject.name}
            onChange={(e) => onUpdateName(selectedObject.id, e.target.value)}
            className="h-8 w-full rounded border border-[#2f3644] bg-[#14171d] px-2 text-xs font-medium text-[#e8eaee] outline-none focus:border-amber-500/80"
          />
          <div className="mt-2 flex items-center gap-2 text-[11px] text-[#8b94a6]">
            <span className="capitalize">{selectedObject.kind}</span>
            <span aria-hidden="true">·</span>
            <span>{selectedObject.visible ? 'Visible' : 'Hidden'}</span>
          </div>
        </section>

        {/* Transform Controls */}
        <section className="border-b border-[#2c313d] p-3">
          <div className="mb-2.5 flex items-center justify-between">
            <h3 className="text-xs font-semibold text-[#d7dce5]">Transform</h3>
            <span className="text-[11px] text-[#80899a]">Drag axis label</span>
          </div>

          <div className="space-y-2.5">
            <div>
              <div className="mb-1 text-[11px] text-[#96a0b2]">Position (m)</div>
              <div className="grid grid-cols-3 gap-1.5">
                <AxisInput
                  axis="x"
                  value={displayTransform.position.x}
                  step={0.05}
                  ariaLabel="Position X"
                  onChange={(v) => updateVector('position', 'x', v)}
                />
                <AxisInput
                  axis="y"
                  value={displayTransform.position.y}
                  step={0.05}
                  ariaLabel="Position Y"
                  onChange={(v) => updateVector('position', 'y', v)}
                />
                <AxisInput
                  axis="z"
                  value={displayTransform.position.z}
                  step={0.05}
                  ariaLabel="Position Z"
                  onChange={(v) => updateVector('position', 'z', v)}
                />
              </div>
            </div>

            <div>
              <div className="mb-1 text-[11px] text-[#96a0b2]">Rotation (deg)</div>
              <div className="grid grid-cols-3 gap-1.5">
                <AxisInput
                  axis="x"
                  value={displayTransform.rotation.x}
                  step={1}
                  ariaLabel="Rotation X"
                  onChange={(v) => updateVector('rotation', 'x', v)}
                />
                <AxisInput
                  axis="y"
                  value={displayTransform.rotation.y}
                  step={1}
                  ariaLabel="Rotation Y"
                  onChange={(v) => updateVector('rotation', 'y', v)}
                />
                <AxisInput
                  axis="z"
                  value={displayTransform.rotation.z}
                  step={1}
                  ariaLabel="Rotation Z"
                  onChange={(v) => updateVector('rotation', 'z', v)}
                />
              </div>
            </div>

            <div>
              <div className="mb-1 text-[11px] text-[#96a0b2]">Scale</div>
              <div className="grid grid-cols-3 gap-1.5">
                <AxisInput
                  axis="x"
                  value={displayTransform.scale.x}
                  step={0.05}
                  min={0.01}
                  ariaLabel="Scale X"
                  onChange={(v) => updateVector('scale', 'x', v)}
                />
                <AxisInput
                  axis="y"
                  value={displayTransform.scale.y}
                  step={0.05}
                  min={0.01}
                  ariaLabel="Scale Y"
                  onChange={(v) => updateVector('scale', 'y', v)}
                />
                <AxisInput
                  axis="z"
                  value={displayTransform.scale.z}
                  step={0.05}
                  min={0.01}
                  ariaLabel="Scale Z"
                  onChange={(v) => updateVector('scale', 'z', v)}
                />
              </div>
            </div>
          </div>
        </section>

        {/* Appearance (V1.2 Phase 1 collapsible 10-colour inspector for procedural humanoids) */}
        {selectedObject.kind === 'humanoid' && onUpdateAppearance && (
          <AppearanceSection
            objectId={selectedObject.id}
            appearance={selectedObject.appearance}
            fallbackJacketColor={selectedObject.color}
            onUpdateAppearance={onUpdateAppearance}
          />
        )}

        {/* Base Color (for primitive shapes, or humanoid fallback if appearance handler omitted) */}
        {selectedObject.kind !== 'gltf' &&
          !(selectedObject.kind === 'humanoid' && onUpdateAppearance) && (
            <section className="border-b border-[#2c313d] p-3">
              <h3 className="mb-2 text-xs font-semibold text-[#d7dce5]">Base Color</h3>
              <div className="flex flex-wrap items-center gap-1.5">
                {COLOR_SWATCHES.map((swatch) => {
                  const active = selectedObject.color.toLowerCase() === swatch.toLowerCase();
                  return (
                    <button
                      key={swatch}
                      type="button"
                      onClick={() => onUpdateColor(selectedObject.id, swatch)}
                      aria-label={`Set color ${swatch}`}
                      className={`h-6 w-6 rounded border transition-transform hover:scale-105 ${
                        active ? 'border-white ring-1 ring-amber-400' : 'border-[#3a4152]'
                      }`}
                      style={{ backgroundColor: swatch }}
                    />
                  );
                })}
                <input
                  type="color"
                  aria-label="Custom color"
                  value={selectedObject.color}
                  onChange={(e) => onUpdateColor(selectedObject.id, e.target.value)}
                  className="h-6 w-8 cursor-pointer rounded border border-[#3a4152] bg-transparent p-0"
                />
              </div>
            </section>
          )}

        {/* Character Body Proportions (V0.5 procedural humanoids) */}
        {selectedObject.kind === 'humanoid' && onUpdateProportions && (() => {
          const currentProps = cloneCharacterProportions(selectedObject.proportions);
          const activePreset = detectActiveBodyPreset(currentProps);
          return (
            <section className="border-b border-[#2c313d] p-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-[#d7dce5]">Body Proportions</h3>
                <button
                  type="button"
                  onClick={() =>
                    onUpdateProportions(selectedObject.id, createDefaultCharacterProportions())
                  }
                  className="inline-flex items-center gap-1 rounded border border-[#343b4b] bg-[#1a1e26] px-2 py-0.5 text-[10px] font-medium text-[#c5ccd9] transition-colors hover:border-[#4b556b] hover:text-white"
                  title="Reset proportions to default cartoon build"
                >
                  <RotateCcw className="h-2.5 w-2.5" />
                  Reset
                </button>
              </div>
              <div className="mb-2.5 grid grid-cols-3 gap-1">
                {CHARACTER_BODY_PRESETS.map((preset) => {
                  const isSelected = activePreset === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() =>
                        onUpdateProportions(selectedObject.id, { ...preset.proportions })
                      }
                      title={preset.description}
                      className={`h-7 rounded border px-1.5 text-[10px] font-medium transition-colors ${
                        isSelected
                          ? 'border-amber-500/80 bg-amber-500/15 text-amber-200'
                          : 'border-[#303746] bg-[#171a21] text-[#b4bccb] hover:border-[#465066] hover:text-white'
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
              <div className="space-y-1.5">
                {PROPORTION_SLIDERS.map((sl) => {
                  const val = currentProps[sl.key];
                  return (
                    <label key={sl.key} className="block">
                      <div className="mb-0.5 flex items-center justify-between text-[10px]">
                        <span className="text-[#96a0b2]">{sl.label}</span>
                        <span className="font-mono-num text-[#d4d9e2]">
                          {val.toFixed(2)}×
                        </span>
                      </div>
                      <input
                        type="range"
                        aria-label={sl.label}
                        min={sl.min}
                        max={sl.max}
                        step={sl.step}
                        value={val}
                        onChange={(e) => {
                          const nextVal = Number(e.target.value);
                          onUpdateProportions(selectedObject.id, {
                            ...currentProps,
                            [sl.key]: nextVal,
                          });
                        }}
                        className="h-1.5 w-full cursor-pointer accent-amber-500"
                      />
                    </label>
                  );
                })}
              </div>
            </section>
          );
        })()}

        {/* Model Info (always shown cleanly for GLB/GLTF imports) */}
        {meta && (
          <section className="border-b border-[#2c313d] p-3">
            <h3 className="mb-2 text-xs font-semibold text-[#d7dce5]">Model Info</h3>
            <dl className="space-y-1.5 text-[11px]">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#8a93a5]">File</dt>
                <dd className="truncate font-medium text-[#d8dce4]" title={meta.fileName}>
                  {meta.fileName}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#8a93a5]">Format / Size</dt>
                <dd className="font-mono-num text-[#d8dce4]">
                  {meta.format.toUpperCase()} · {formatBytes(meta.fileSizeBytes)}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#8a93a5]">Meshes / Materials</dt>
                <dd className="font-mono-num text-[#d8dce4]">
                  {meta.meshCount} / {meta.materialCount}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#8a93a5]">Vertices</dt>
                <dd className="font-mono-num text-[#d8dce4]">
                  {meta.vertexCount.toLocaleString()}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#8a93a5]">Triangles</dt>
                <dd className="font-mono-num text-[#d8dce4]">
                  {meta.triangleCount.toLocaleString()}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#8a93a5]">Dimensions (m)</dt>
                <dd className="font-mono-num text-[#d8dce4]">
                  {meta.bounds.x} × {meta.bounds.y} × {meta.bounds.z}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#8a93a5]">Skeleton</dt>
                <dd className="font-mono-num text-[#d8dce4]">
                  {meta.hasSkeleton && (meta.boneCount ?? 0) > 0
                    ? `${meta.boneCount} bones`
                    : 'None'}
                </dd>
              </div>
            </dl>

            {/* Embedded GLTF Animation Clip Controls */}
            {meta.embeddedAnimations.length > 0 && (() => {
              const infoStatus =
                embeddedPlayback?.status ??
                (selectedObject.playEmbeddedClip ? 'playing' : 'stopped');
              const infoClip =
                embeddedPlayback?.clipName ??
                selectedObject.activeClipName ??
                meta.embeddedAnimations[0];
              const isPlayingInfo = infoStatus === 'playing';
              return (
                <div className="mt-3 border-t border-[#282e39] pt-2.5">
                  <div className="mb-1.5 flex items-center justify-between text-[11px]">
                    <span className="text-[#9aa3b5]">
                      Embedded Animations ({meta.embeddedAnimations.length})
                    </span>
                    <button
                      type="button"
                      onClick={() => onChangeInspectorTab('animation')}
                      className="text-[10px] font-medium text-amber-400 hover:text-amber-300"
                    >
                      Open Clips
                    </button>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <select
                      aria-label="Embedded GLTF animation clip"
                      value={infoClip}
                      onChange={(e) => {
                        const nextClip = e.target.value;
                        if (onPlayEmbeddedClip && isPlayingInfo) {
                          onPlayEmbeddedClip(selectedObject.id, nextClip);
                        } else {
                          onUpdateEmbeddedClip(selectedObject.id, nextClip, isPlayingInfo);
                        }
                      }}
                      className="h-8 min-w-0 flex-1 rounded border border-[#2f3644] bg-[#14171d] px-2 text-xs text-[#e6e9ef] outline-none focus:border-amber-500"
                    >
                      {meta.embeddedAnimations.map((clipName) => (
                        <option key={clipName} value={clipName}>
                          {clipName}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => {
                        if (isPlayingInfo && onPauseEmbeddedClip) {
                          onPauseEmbeddedClip(selectedObject.id);
                        } else if (!isPlayingInfo && onPlayEmbeddedClip) {
                          onPlayEmbeddedClip(selectedObject.id, infoClip);
                        } else {
                          onUpdateEmbeddedClip(selectedObject.id, infoClip, !isPlayingInfo);
                        }
                      }}
                      title={
                        isPlayingInfo
                          ? 'Pause embedded clip'
                          : 'Play embedded clip independently'
                      }
                      className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded border transition-colors ${
                        isPlayingInfo
                          ? 'border-amber-500 bg-amber-500 text-[#15171c]'
                          : 'border-[#2f3644] bg-[#222732] text-[#cfd4de] hover:text-white'
                      }`}
                    >
                      {isPlayingInfo ? (
                        <Pause className="h-3.5 w-3.5" />
                      ) : (
                        <Play className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                </div>
              );
            })()}
          </section>
        )}

        {/* Quick Keyframe Section */}
        <section className="p-3">
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-xs font-semibold text-[#d7dce5]">Keyframes</h3>
            <span className="font-mono-num text-[11px] text-[#8a93a5]">
              Frame {Math.round(currentFrame)}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onAddKeyframe}
              className="inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded bg-amber-500/15 text-xs font-medium text-amber-300 ring-1 ring-inset ring-amber-500/40 transition-colors hover:bg-amber-500/25"
            >
              <Diamond className="h-3 w-3 fill-amber-400 text-amber-400" />
              <span>{hasKeyAtCurrentFrame ? 'Update Keyframe' : 'Add Keyframe'}</span>
            </button>
            {hasKeyAtCurrentFrame && (
              <button
                type="button"
                onClick={() => onRemoveKeyframe(Math.round(currentFrame))}
                title="Remove keyframe at current frame"
                aria-label="Remove keyframe"
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded border border-[#343b49] text-[#a6aebd] hover:border-rose-500/50 hover:text-rose-300"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {track && track.keyframes.length > 0 ? (
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              {track.keyframes.map((kf) => {
                const isCurrent = kf.frame === Math.round(currentFrame);
                return (
                  <button
                    key={kf.frame}
                    type="button"
                    onClick={() => onJumpToFrame(kf.frame)}
                    className={`font-mono-num rounded px-2 py-1 text-[11px] transition-colors ${
                      isCurrent
                        ? 'bg-amber-500 font-semibold text-[#15171c]'
                        : 'bg-[#252a35] text-[#c7cdd9] hover:bg-[#303746]'
                    }`}
                  >
                    F{kf.frame}
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="mt-2 text-[11px] text-[#838b9c]">
              No keyframes yet. Move the object and add a keyframe to animate it.
            </p>
          )}
        </section>
      </div>
      )}
    </div>
  );
}
