import { useMemo, useState } from 'react';
import {
  Bone,
  ChevronDown,
  ChevronRight,
  Diamond,
  Eye,
  EyeOff,
  RotateCcw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import {
  ActiveRigGizmoTarget,
  AnimationTrack,
  BoneTransformData,
  CharacterPhysicsSettings,
  HandGestureId,
  IKChainId,
  IKTargetData,
  RigInfo,
  SceneObjectData,
  SecondaryMotionPresetId,
  SecondaryMotionRegionSettings,
  SecondaryMotionSettings,
  Vec3,
} from '../types/studio';
import { DEFAULT_CHARACTER_PHYSICS_CONFIG } from '../engine/characterPhysics';
import {
  DEFAULT_SECONDARY_MOTION_SETTINGS,
  SECONDARY_MOTION_PRESETS,
  cloneSecondaryMotionSettings,
  detectSecondaryMotionPreset,
  resolveSecondaryMotionSettings,
} from '../engine/secondaryMotion';
import { HUMANOID_IK_CHAINS } from '../engine/humanoidRig';
import { getBoneKeyframeFrames, hasBoneKeyframeAtFrame } from '../engine/animationEngine';
import { HAND_GESTURES, isFingerBoneName } from '../engine/handGestures';
import { AxisInput } from './PropertiesPanel';

interface RigPanelProps {
  selectedObject: SceneObjectData;
  rigInfo: RigInfo | null;
  selectedBoneName: string | null;
  selectedBonePose: BoneTransformData | null;
  tracks: Record<string, AnimationTrack>;
  currentFrame: number;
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
  onJumpToFrame: (frame: number) => void;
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
}

const IK_CHAIN_ORDER: IKChainId[] = ['leftArm', 'rightArm', 'leftLeg', 'rightLeg'];

export function RigPanel({
  selectedObject,
  rigInfo,
  selectedBoneName,
  selectedBonePose,
  tracks,
  currentFrame,
  onSelectBone,
  onToggleSkeleton,
  showCoordAxes = false,
  onToggleCoordAxes,
  showColliders = false,
  onToggleColliders,
  onUpdatePhysicsConfig,
  onUpdateSecondaryMotionConfig,
  onUpdateBonePose,
  onResetBone,
  onResetAllBones,
  onKeyframeBone,
  onRemoveBoneKeyframe,
  onJumpToFrame,
  onToggleIKChain,
  onUpdateIKTarget,
  onUpdateIKPole,
  onSelectIKHandle,
  activeGizmoTarget,
  onBakeIKChain,
  onApplyHandGesture,
}: RigPanelProps) {
  const [search, setSearch] = useState('');
  const [showFingers, setShowFingers] = useState(false);
  const [gestureSide, setGestureSide] = useState<'left' | 'right' | 'both'>('both');
  const [ikOpen, setIkOpen] = useState(false);
  const [physicsOpen, setPhysicsOpen] = useState(false);
  const [secondaryOpen, setSecondaryOpen] = useState(false);
  const [secondaryRegionsOpen, setSecondaryRegionsOpen] = useState(false);
  const [activeChainId, setActiveChainId] = useState<IKChainId>('rightArm');

  const roundedFrame = Math.round(currentFrame);

  const filteredBones = useMemo(() => {
    if (!rigInfo) return [];
    const q = search.trim().toLowerCase();
    return rigInfo.bones.filter((b) => {
      if (!q && !showFingers && isFingerBoneName(b.name)) return false;
      if (!q) return true;
      return (
        b.name.toLowerCase().includes(q) ||
        (b.parentName && b.parentName.toLowerCase().includes(q))
      );
    });
  }, [rigInfo, search, showFingers]);

  const selectedBoneInfo = useMemo(() => {
    if (!rigInfo || !selectedBoneName) return null;
    return rigInfo.bones.find((b) => b.name === selectedBoneName) ?? null;
  }, [rigInfo, selectedBoneName]);

  const boneKeyFrames = useMemo(
    () => getBoneKeyframeFrames(tracks, selectedObject.id, selectedBoneName),
    [tracks, selectedObject.id, selectedBoneName],
  );

  const hasBoneKeyHere = hasBoneKeyframeAtFrame(
    tracks,
    selectedObject.id,
    selectedBoneName,
    roundedFrame,
  );

  // Honest state for props or unrigged GLB/GLTF models
  if (!rigInfo || rigInfo.boneCount === 0) {
    const isGltf = selectedObject.kind === 'gltf';
    return (
      <div className="studio-scroll flex-1 overflow-y-auto p-4 text-xs">
        <div className="rounded-md border border-[#2f3644] bg-[#151820] p-3.5 text-[#a9b1c1]">
          <div className="mb-1.5 flex items-center gap-2 font-semibold text-[#e2e6ee]">
            <Bone className="h-4 w-4 text-[#8d96a8]" />
            <span>No Skeleton Detected</span>
          </div>
          {isGltf ? (
            <p className="leading-relaxed">
              This imported GLB/GLTF model does not contain a bone hierarchy or skinned mesh.
              Automatic rigging for arbitrary unrigged models is not included yet and is planned
              for a future version.
            </p>
          ) : (
            <p className="leading-relaxed">
              Primitive props do not have a character skeleton. Select the Sample Humanoid or
              import a rigged GLB/GLTF character to inspect and animate bones.
            </p>
          )}
        </div>
      </div>
    );
  }

  const showSkel = Boolean(selectedObject.showSkeleton);
  const isProceduralHumanoid = rigInfo.kind === 'humanoid_procedural';
  const activeChainDef = HUMANOID_IK_CHAINS[activeChainId];
  const activeIK: IKTargetData = selectedObject.ikTargets?.[activeChainId] ?? {
    enabled: false,
    target: activeChainDef.defaultTarget,
    poleOffset: activeChainDef.defaultPole,
  };
  const activePole = activeIK.poleOffset ?? activeChainDef.defaultPole;

  const updateBoneRotation = (axis: 'x' | 'y' | 'z', val: number) => {
    if (!selectedBoneName || !selectedBonePose) return;
    onUpdateBonePose(selectedObject.id, selectedBoneName, {
      rotation: { ...selectedBonePose.rotation, [axis]: val },
      ...(selectedBonePose.position ? { position: { ...selectedBonePose.position } } : {}),
    });
  };

  const updateBonePosition = (axis: 'x' | 'y' | 'z', val: number) => {
    if (!selectedBoneName || !selectedBonePose || !selectedBoneInfo?.canTranslate) return;
    const basePos = selectedBonePose.position ?? selectedBoneInfo.restPosition;
    onUpdateBonePose(selectedObject.id, selectedBoneName, {
      rotation: { ...selectedBonePose.rotation },
      position: { ...basePos, [axis]: val },
    });
  };

  const updateIKAxis = (axis: 'x' | 'y' | 'z', val: number) => {
    onUpdateIKTarget(selectedObject.id, activeChainId, {
      ...activeIK.target,
      [axis]: val,
    });
  };

  const updatePoleAxis = (axis: 'x' | 'y' | 'z', val: number) => {
    onUpdateIKPole(selectedObject.id, activeChainId, {
      ...activePole,
      [axis]: val,
    });
  };

  return (
    <div className="studio-scroll flex-1 overflow-y-auto">
      {/* Skeleton Header & Controls */}
      <section className="border-b border-[#2c313d] p-3">
        <div className="mb-2 flex items-center justify-between">
          <div>
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[#e2e6ee]">
              <Bone className="h-3.5 w-3.5 text-amber-400" />
              <span>
                {rigInfo.kind === 'humanoid_procedural' ? 'Humanoid Rig' : 'GLTF Skeleton'}
              </span>
            </div>
            <p className="font-mono-num mt-0.5 text-[11px] text-[#8a93a5]">
              {rigInfo.boneCount} bones
              {rigInfo.hasSkinning ? ' · Skinned' : ''}
              {rigInfo.fingerBoneCount ? ` · ${rigInfo.fingerBoneCount} fingers` : ''}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => onToggleSkeleton(selectedObject.id)}
            aria-pressed={showSkel}
            className={`inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded border text-xs font-medium transition-colors md:h-8 ${
              showSkel
                ? 'border-sky-500/50 bg-sky-500/15 text-sky-300'
                : 'border-[#323947] bg-[#222732] text-[#c5cbd6] hover:text-white'
            }`}
          >
            {showSkel ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
            <span>{showSkel ? 'Bones On' : 'Bones Off'}</span>
          </button>

          {onToggleCoordAxes && (
            <button
              type="button"
              onClick={() => onToggleCoordAxes(selectedObject.id)}
              aria-pressed={showCoordAxes}
              title="Toggle anatomical coordinate arrows (+Z front, +X left, -X right, +Y up) and bone labels"
              className={`inline-flex h-9 items-center justify-center rounded border px-2.5 text-xs font-medium transition-colors md:h-8 ${
                showCoordAxes
                  ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300'
                  : 'border-[#323947] bg-[#222732] text-[#c5cbd6] hover:text-white'
              }`}
            >
              <span>{showCoordAxes ? 'Axes On' : 'Axes'}</span>
            </button>
          )}

          {isProceduralHumanoid && onToggleColliders && (
            <button
              type="button"
              onClick={() => onToggleColliders(selectedObject.id)}
              aria-pressed={showColliders}
              title="Toggle 3D collision volumes overlay (normal / near-contact / penetration)"
              className={`inline-flex h-9 items-center justify-center rounded border px-2.5 text-xs font-medium transition-colors md:h-8 ${
                showColliders
                  ? 'border-violet-500/50 bg-violet-500/15 text-violet-300'
                  : 'border-[#323947] bg-[#222732] text-[#c5cbd6] hover:text-white'
              }`}
            >
              <span>{showColliders ? 'Colliders On' : 'Colliders'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => onResetAllBones(selectedObject.id)}
            title="Reset all bones to rest pose"
            className="inline-flex h-9 items-center justify-center gap-1 rounded border border-[#323947] bg-[#222732] px-2.5 text-xs font-medium text-[#c5cbd6] transition-colors hover:border-[#454e60] hover:text-white md:h-8"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Reset Pose</span>
          </button>
        </div>

        {isProceduralHumanoid && showColliders && (
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-[#9aa3b5]">
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-emerald-400" />
              Normal
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-amber-400" />
              Near-contact
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-red-500" />
              Penetration
            </span>
          </div>
        )}

        {selectedObject.playEmbeddedClip && (
          <p className="mt-2 rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1.5 text-[11px] leading-snug text-amber-200">
            Embedded GLTF clip is playing. Editing or keyframing a bone switches this model to
            manual pose mode.
          </p>
        )}
      </section>

      {/* Selected Bone Inspector */}
      {selectedBoneInfo && selectedBonePose && (
        <section className="border-b border-[#2c313d] bg-[#171b23] p-3">
          <div className="mb-2 flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="truncate text-xs font-semibold text-amber-300">
                {selectedBoneInfo.name}
              </div>
              <div className="mt-0.5 text-[11px] text-[#8a93a5]">
                Parent:{' '}
                <span className="text-[#c5cbd6]">
                  {selectedBoneInfo.parentName ?? 'Object Root'}
                </span>
                {selectedBoneInfo.childCount > 0 && (
                  <span> · {selectedBoneInfo.childCount} child{selectedBoneInfo.childCount === 1 ? '' : 'ren'}</span>
                )}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => onResetBone(selectedObject.id, selectedBoneInfo.name)}
                title="Reset selected bone"
                aria-label="Reset selected bone"
                className="inline-flex h-8 w-8 items-center justify-center rounded text-[#9aa3b5] hover:bg-[#272d39] hover:text-white md:h-7 md:w-7"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => onSelectBone(null)}
                title="Return to object transform"
                aria-label="Deselect bone"
                className="inline-flex h-8 w-8 items-center justify-center rounded text-[#9aa3b5] hover:bg-[#272d39] hover:text-white md:h-7 md:w-7"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="space-y-2.5">
            <div>
              <div className="mb-1 flex items-center justify-between text-[11px] text-[#96a0b2]">
                <span>Rotation (deg)</span>
                <span className="text-[10px] text-[#7c8596]">Local</span>
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                <AxisInput
                  axis="x"
                  value={selectedBonePose.rotation.x}
                  step={1}
                  ariaLabel={`${selectedBoneInfo.name} rotation X`}
                  onChange={(v) => updateBoneRotation('x', v)}
                />
                <AxisInput
                  axis="y"
                  value={selectedBonePose.rotation.y}
                  step={1}
                  ariaLabel={`${selectedBoneInfo.name} rotation Y`}
                  onChange={(v) => updateBoneRotation('y', v)}
                />
                <AxisInput
                  axis="z"
                  value={selectedBonePose.rotation.z}
                  step={1}
                  ariaLabel={`${selectedBoneInfo.name} rotation Z`}
                  onChange={(v) => updateBoneRotation('z', v)}
                />
              </div>
            </div>

            {selectedBoneInfo.canTranslate ? (
              <div>
                <div className="mb-1 flex items-center justify-between text-[11px] text-[#96a0b2]">
                  <span>Position (m)</span>
                  <span className="text-[10px] text-emerald-400/80">Translatable</span>
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  <AxisInput
                    axis="x"
                    value={selectedBonePose.position?.x ?? selectedBoneInfo.restPosition.x}
                    step={0.02}
                    ariaLabel={`${selectedBoneInfo.name} position X`}
                    onChange={(v) => updateBonePosition('x', v)}
                  />
                  <AxisInput
                    axis="y"
                    value={selectedBonePose.position?.y ?? selectedBoneInfo.restPosition.y}
                    step={0.02}
                    ariaLabel={`${selectedBoneInfo.name} position Y`}
                    onChange={(v) => updateBonePosition('y', v)}
                  />
                  <AxisInput
                    axis="z"
                    value={selectedBonePose.position?.z ?? selectedBoneInfo.restPosition.z}
                    step={0.02}
                    ariaLabel={`${selectedBoneInfo.name} position Z`}
                    onChange={(v) => updateBonePosition('z', v)}
                  />
                </div>
              </div>
            ) : (
              <p className="text-[11px] text-[#7c8596]">
                Rotation-only joint (move Hips or Root to reposition the character).
              </p>
            )}

            {/* Bone Keyframe Controls */}
            <div className="border-t border-[#262c38] pt-2.5">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => onKeyframeBone(selectedObject.id, selectedBoneInfo.name)}
                  className="inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded bg-amber-500/15 text-xs font-medium text-amber-300 ring-1 ring-inset ring-amber-500/40 transition-colors hover:bg-amber-500/25 md:h-8"
                >
                  <Diamond className="h-3 w-3 fill-amber-400 text-amber-400" />
                  <span>
                    {hasBoneKeyHere ? `Update Key (F${roundedFrame})` : `Key Bone (F${roundedFrame})`}
                  </span>
                </button>
                {hasBoneKeyHere && (
                  <button
                    type="button"
                    onClick={() =>
                      onRemoveBoneKeyframe(selectedObject.id, selectedBoneInfo.name, roundedFrame)
                    }
                    title="Remove this bone's keyframe at current frame"
                    aria-label="Remove bone keyframe"
                    className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded border border-[#343b49] text-[#a6aebd] hover:border-rose-500/50 hover:text-rose-300 md:h-8 md:w-8"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>

              {boneKeyFrames.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1">
                  {boneKeyFrames.map((f) => {
                    const active = f === roundedFrame;
                    return (
                      <button
                        key={f}
                        type="button"
                        onClick={() => onJumpToFrame(f)}
                        className={`font-mono-num rounded px-2 py-0.5 text-[11px] transition-colors ${
                          active
                            ? 'bg-sky-500 font-semibold text-[#0e141b]'
                            : 'bg-[#252a35] text-[#c7cdd9] hover:bg-[#313847]'
                        }`}
                      >
                        F{f}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {/* Hand Gestures (Procedural Humanoid) */}
      {isProceduralHumanoid && (
        <section className="border-b border-[#2c313d] p-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-[#d7dce5]">Hand Gestures</h3>
            <div className="flex rounded border border-[#2f3644] bg-[#14171d] p-0.5 text-[10px]">
              {(['left', 'right', 'both'] as const).map((side) => (
                <button
                  key={side}
                  type="button"
                  onClick={() => setGestureSide(side)}
                  className={`rounded px-2 py-0.5 capitalize transition-colors ${
                    gestureSide === side
                      ? 'bg-amber-500/20 font-medium text-amber-300'
                      : 'text-[#8a93a5] hover:text-white'
                  }`}
                >
                  {side}
                </button>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-4 gap-1">
            {HAND_GESTURES.map((g) => (
              <button
                key={g.id}
                type="button"
                onClick={() => onApplyHandGesture(selectedObject.id, g.id, gestureSide)}
                className="h-8 rounded border border-[#2f3644] bg-[#14171d] px-1 text-[10px] font-medium text-[#cfd4de] transition-colors hover:border-amber-500/50 hover:text-amber-200 md:h-7"
              >
                {g.label}
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Searchable Bone Hierarchy Tree */}
      <section className="border-b border-[#2c313d] p-3">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h3 className="text-xs font-semibold text-[#d7dce5]">Bone Hierarchy</h3>
          {(rigInfo.fingerBoneCount ?? 0) > 0 && (
            <button
              type="button"
              onClick={() => setShowFingers((v) => !v)}
              aria-pressed={showFingers}
              className={`rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                showFingers
                  ? 'bg-sky-500/20 text-sky-300 ring-1 ring-inset ring-sky-500/40'
                  : 'bg-[#252a35] text-[#9099ab] hover:text-white'
              }`}
            >
              {showFingers ? 'Hide Fingers' : 'Show Fingers'}
            </button>
          )}
        </div>

        <div className="relative mb-2">
          <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#737c8f]" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter bones..."
            aria-label="Filter bone hierarchy"
            className="h-9 w-full rounded border border-[#2f3644] bg-[#14171d] pl-7 pr-7 text-xs text-[#e6e9ef] placeholder-[#6c7587] outline-none focus:border-amber-500/80 md:h-8"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              aria-label="Clear bone filter"
              className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-1 text-[#7c8596] hover:text-white"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>

        <div className="max-h-56 overflow-y-auto rounded border border-[#272c38] bg-[#14171d]">
          {filteredBones.length === 0 ? (
            <p className="px-3 py-4 text-center text-[11px] text-[#7c8596]">
              No bones match &ldquo;{search}&rdquo;.
            </p>
          ) : (
            filteredBones.map((bone) => {
              const isSelected = bone.name === selectedBoneName;
              const isParentOfSelected =
                selectedBoneInfo !== null && selectedBoneInfo.parentName === bone.name;
              const isChildOfSelected =
                selectedBoneInfo !== null && bone.parentName === selectedBoneInfo.name;
              const hasAnyKeys = getBoneKeyframeFrames(tracks, selectedObject.id, bone.name).length > 0;
              const indentPx = search.trim() ? 8 : Math.min(bone.depth, 6) * 12 + 8;

              return (
                <button
                  key={bone.name}
                  type="button"
                  onClick={() => onSelectBone(bone.name)}
                  style={{ paddingLeft: `${indentPx}px` }}
                  className={`flex h-10 w-full items-center justify-between gap-2 border-b border-[#1e232d] pr-2.5 text-left text-xs transition-colors last:border-b-0 md:h-8 ${
                    isSelected
                      ? 'bg-amber-500/20 font-medium text-amber-200'
                      : isParentOfSelected || isChildOfSelected
                        ? 'bg-sky-500/10 text-sky-200'
                        : 'text-[#c2c9d6] hover:bg-[#1e232e]'
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    {!search.trim() && bone.depth > 0 && (
                      <span
                        aria-hidden="true"
                        className="inline-block h-px w-2 shrink-0 bg-[#3a4254]"
                      />
                    )}
                    <span className="truncate">{bone.name}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    {hasAnyKeys && (
                      <span
                        title="Bone has animation keyframes"
                        className="h-1.5 w-1.5 rotate-45 bg-sky-400"
                      />
                    )}
                    {bone.canTranslate && (
                      <span className="text-[10px] text-[#788296]">XYZ</span>
                    )}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </section>

      {/* Analytical 2-Bone IK Foundation (Procedural Humanoid) */}
      {isProceduralHumanoid && (
        <section className="p-3">
          <button
            type="button"
            onClick={() => setIkOpen((v) => !v)}
            className="flex w-full items-center justify-between text-left"
          >
            <span className="text-xs font-semibold text-[#d7dce5]">
              Inverse Kinematics (2-Bone)
            </span>
            {ikOpen ? (
              <ChevronDown className="h-4 w-4 text-[#8d96a8]" />
            ) : (
              <ChevronRight className="h-4 w-4 text-[#8d96a8]" />
            )}
          </button>

          {ikOpen && (
            <div className="mt-2.5 space-y-2.5">
              <div className="grid grid-cols-2 gap-1">
                {IK_CHAIN_ORDER.map((cid) => {
                  const def = HUMANOID_IK_CHAINS[cid];
                  const active = cid === activeChainId;
                  const chainEnabled = Boolean(selectedObject.ikTargets?.[cid]?.enabled);
                  return (
                    <button
                      key={cid}
                      type="button"
                      onClick={() => setActiveChainId(cid)}
                      className={`flex h-9 items-center justify-between rounded border px-2 text-[11px] font-medium transition-colors md:h-7 ${
                        active
                          ? 'border-amber-500/60 bg-amber-500/15 text-amber-200'
                          : 'border-[#2f3644] bg-[#14171d] text-[#b4bccb] hover:text-white'
                      }`}
                    >
                      <span>{def.label}</span>
                      {chainEnabled && (
                        <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                      )}
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center justify-between rounded border border-[#2b313e] bg-[#14171d] px-2.5 py-2">
                <div className="min-w-0">
                  <div className="text-xs font-medium text-[#dce1ea]">
                    {activeChainDef.label} IK
                  </div>
                  <div className="text-[10px] text-[#7c8596]">
                    {activeChainDef.upperBone} → {activeChainDef.lowerBone}
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={activeIK.enabled}
                  onClick={() => onToggleIKChain(selectedObject.id, activeChainId, !activeIK.enabled)}
                  className={`h-7 rounded px-2.5 text-[11px] font-semibold transition-colors ${
                    activeIK.enabled
                      ? 'bg-emerald-500/20 text-emerald-300 ring-1 ring-inset ring-emerald-500/50'
                      : 'bg-[#262c38] text-[#a7b0c0] hover:text-white'
                  }`}
                >
                  {activeIK.enabled ? 'Enabled' : 'Enable'}
                </button>
              </div>

              {activeIK.enabled && (
                <>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => onSelectIKHandle(selectedObject.id, activeChainId, 'target')}
                      className={`h-8 rounded border px-2 text-[11px] font-medium transition-colors ${
                        activeGizmoTarget.kind === 'ikTarget' &&
                        activeGizmoTarget.chainId === activeChainId
                          ? 'border-amber-400 bg-amber-500/20 text-amber-200'
                          : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
                      }`}
                    >
                      Move Target in 3D
                    </button>
                    <button
                      type="button"
                      onClick={() => onSelectIKHandle(selectedObject.id, activeChainId, 'pole')}
                      className={`h-8 rounded border px-2 text-[11px] font-medium transition-colors ${
                        activeGizmoTarget.kind === 'ikPole' &&
                        activeGizmoTarget.chainId === activeChainId
                          ? 'border-amber-400 bg-amber-500/20 text-amber-200'
                          : 'border-cyan-500/40 bg-cyan-500/10 text-cyan-300 hover:bg-cyan-500/20'
                      }`}
                    >
                      Move Pole in 3D
                    </button>
                  </div>

                  <div>
                    <div className="mb-1 text-[11px] text-[#96a0b2]">
                      Target Position (local m)
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      <AxisInput
                        axis="x"
                        value={activeIK.target.x}
                        step={0.03}
                        ariaLabel={`${activeChainDef.label} IK target X`}
                        onChange={(v) => updateIKAxis('x', v)}
                      />
                      <AxisInput
                        axis="y"
                        value={activeIK.target.y}
                        step={0.03}
                        ariaLabel={`${activeChainDef.label} IK target Y`}
                        onChange={(v) => updateIKAxis('y', v)}
                      />
                      <AxisInput
                        axis="z"
                        value={activeIK.target.z}
                        step={0.03}
                        ariaLabel={`${activeChainDef.label} IK target Z`}
                        onChange={(v) => updateIKAxis('z', v)}
                      />
                    </div>
                  </div>

                  <div>
                    <div className="mb-1 text-[11px] text-[#96a0b2]">
                      Pole Hint Position (elbow / knee bend)
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      <AxisInput
                        axis="x"
                        value={activePole.x}
                        step={0.05}
                        ariaLabel={`${activeChainDef.label} IK pole X`}
                        onChange={(v) => updatePoleAxis('x', v)}
                      />
                      <AxisInput
                        axis="y"
                        value={activePole.y}
                        step={0.05}
                        ariaLabel={`${activeChainDef.label} IK pole Y`}
                        onChange={(v) => updatePoleAxis('y', v)}
                      />
                      <AxisInput
                        axis="z"
                        value={activePole.z}
                        step={0.05}
                        ariaLabel={`${activeChainDef.label} IK pole Z`}
                        onChange={(v) => updatePoleAxis('z', v)}
                      />
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onBakeIKChain(selectedObject.id, activeChainId)}
                      className="inline-flex h-8 flex-1 items-center justify-center rounded bg-emerald-500/15 text-xs font-medium text-emerald-300 ring-1 ring-inset ring-emerald-500/40 hover:bg-emerald-500/25"
                    >
                      Bake to Pose &amp; Key
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onUpdateIKTarget(
                          selectedObject.id,
                          activeChainId,
                          activeChainDef.defaultTarget,
                        );
                        onUpdateIKPole(
                          selectedObject.id,
                          activeChainId,
                          activeChainDef.defaultPole,
                        );
                      }}
                      className="inline-flex h-8 items-center justify-center rounded border border-[#323947] px-2.5 text-[11px] text-[#b5bcc9] hover:text-white"
                    >
                      Reset
                    </button>
                  </div>
                </>
              )}

              <p className="text-[11px] leading-snug text-[#7c8596]">
                Tap green target diamonds or cyan pole spheres directly in the 3D viewport to drag
                hands, feet, elbows, or knees with touch-friendly gizmos.
              </p>
            </div>
          )}
        </section>
      )}

      {/* Character Physics & Collisions Settings (Procedural Humanoid Only) */}
      {isProceduralHumanoid && onUpdatePhysicsConfig && (() => {
        const phys: CharacterPhysicsSettings = {
          enabled: selectedObject.physicsConfig?.enabled ?? DEFAULT_CHARACTER_PHYSICS_CONFIG.enabled,
          collisionEnabled:
            selectedObject.physicsConfig?.collisionEnabled ??
            DEFAULT_CHARACTER_PHYSICS_CONFIG.collisionEnabled,
          jointLimitsEnabled:
            selectedObject.physicsConfig?.jointLimitsEnabled ??
            DEFAULT_CHARACTER_PHYSICS_CONFIG.jointLimitsEnabled,
          selfCollisionEnabled:
            selectedObject.physicsConfig?.selfCollisionEnabled ??
            DEFAULT_CHARACTER_PHYSICS_CONFIG.selfCollisionEnabled,
          fingerCollisionEnabled:
            selectedObject.physicsConfig?.fingerCollisionEnabled ??
            DEFAULT_CHARACTER_PHYSICS_CONFIG.fingerCollisionEnabled,
          strength:
            selectedObject.physicsConfig?.strength ?? DEFAULT_CHARACTER_PHYSICS_CONFIG.strength,
        };
        const patchPhys = (partial: Partial<CharacterPhysicsSettings>) =>
          onUpdatePhysicsConfig(selectedObject.id, { ...phys, ...partial });

        return (
          <section className="border-t border-[#2c313d] p-3">
            <button
              type="button"
              onClick={() => setPhysicsOpen((o) => !o)}
              className="flex w-full items-center justify-between text-left text-xs font-semibold text-[#e2e6ee]"
            >
              <span className="flex items-center gap-1.5">
                {physicsOpen ? (
                  <ChevronDown className="h-3.5 w-3.5 text-[#8a93a5]" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5 text-[#8a93a5]" />
                )}
                <span>Physics &amp; Collisions</span>
              </span>
              <span
                className={`text-[10px] font-medium ${
                  phys.enabled ? 'text-emerald-400' : 'text-[#7c8596]'
                }`}
              >
                {phys.enabled ? 'On' : 'Off'}
              </span>
            </button>

            {physicsOpen && (
              <div className="mt-2.5 space-y-2.5 text-[11px]">
                <label className="flex cursor-pointer items-center justify-between text-[#c5cbd6]">
                  <span>Physics Solver</span>
                  <input
                    type="checkbox"
                    checked={phys.enabled}
                    onChange={(e) => patchPhys({ enabled: e.target.checked })}
                    className="h-3.5 w-3.5 accent-emerald-500"
                  />
                </label>

                <div className={phys.enabled ? 'space-y-2' : 'space-y-2 opacity-45 pointer-events-none'}>
                  <label className="flex cursor-pointer items-center justify-between text-[#c5cbd6]">
                    <span>Collision Prevention</span>
                    <input
                      type="checkbox"
                      checked={phys.collisionEnabled}
                      onChange={(e) => patchPhys({ collisionEnabled: e.target.checked })}
                      className="h-3.5 w-3.5 accent-emerald-500"
                    />
                  </label>
                  <label className="flex cursor-pointer items-center justify-between text-[#c5cbd6]">
                    <span>Joint Limits</span>
                    <input
                      type="checkbox"
                      checked={phys.jointLimitsEnabled}
                      onChange={(e) => patchPhys({ jointLimitsEnabled: e.target.checked })}
                      className="h-3.5 w-3.5 accent-emerald-500"
                    />
                  </label>
                  <label className="flex cursor-pointer items-center justify-between text-[#c5cbd6]">
                    <span>Self-Collision (Arms / Legs)</span>
                    <input
                      type="checkbox"
                      checked={phys.selfCollisionEnabled}
                      onChange={(e) => patchPhys({ selfCollisionEnabled: e.target.checked })}
                      className="h-3.5 w-3.5 accent-emerald-500"
                    />
                  </label>
                  <label className="flex cursor-pointer items-center justify-between text-[#c5cbd6]">
                    <span>Finger Collision</span>
                    <input
                      type="checkbox"
                      checked={phys.fingerCollisionEnabled}
                      onChange={(e) => patchPhys({ fingerCollisionEnabled: e.target.checked })}
                      className="h-3.5 w-3.5 accent-emerald-500"
                    />
                  </label>
                  <div>
                    <div className="mb-1 flex items-center justify-between text-[#96a0b2]">
                      <span>Collision Strength</span>
                      <span className="font-mono-num text-[#e2e6ee]">
                        {Math.round(phys.strength * 100)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={phys.strength}
                      onChange={(e) => patchPhys({ strength: parseFloat(e.target.value) })}
                      aria-label="Collision strength"
                      className="h-1.5 w-full cursor-pointer accent-emerald-500"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between pt-0.5">
                  <button
                    type="button"
                    onClick={() =>
                      onUpdatePhysicsConfig(selectedObject.id, {
                        enabled: DEFAULT_CHARACTER_PHYSICS_CONFIG.enabled,
                        collisionEnabled: DEFAULT_CHARACTER_PHYSICS_CONFIG.collisionEnabled,
                        jointLimitsEnabled: DEFAULT_CHARACTER_PHYSICS_CONFIG.jointLimitsEnabled,
                        selfCollisionEnabled: DEFAULT_CHARACTER_PHYSICS_CONFIG.selfCollisionEnabled,
                        fingerCollisionEnabled:
                          DEFAULT_CHARACTER_PHYSICS_CONFIG.fingerCollisionEnabled,
                        strength: DEFAULT_CHARACTER_PHYSICS_CONFIG.strength,
                      })
                    }
                    className="inline-flex h-7 items-center justify-center rounded border border-[#323947] px-2 text-[11px] text-[#b5bcc9] hover:text-white"
                  >
                    Reset Defaults
                  </button>
                </div>
              </div>
            )}
          </section>
        );
      })()}

      {/* Secondary Motion, Balance & Grounding Settings (Procedural Humanoid Only, Opt-In) */}
      {isProceduralHumanoid && onUpdateSecondaryMotionConfig && (() => {
        const sm = resolveSecondaryMotionSettings(selectedObject.secondaryMotionConfig);
        const activePreset = detectSecondaryMotionPreset(sm);
        const patchSm = (partial: Partial<SecondaryMotionSettings>) =>
          onUpdateSecondaryMotionConfig(selectedObject.id, {
            ...sm,
            ...partial,
            regionWeights: partial.regionWeights
              ? { ...sm.regionWeights, ...partial.regionWeights }
              : { ...sm.regionWeights },
          });
        const patchRegion = (key: keyof SecondaryMotionRegionSettings, value: number) =>
          patchSm({ regionWeights: { ...sm.regionWeights, [key]: value } });

        const presetOptions: Array<{ id: SecondaryMotionPresetId; label: string }> = [
          { id: 'off', label: 'Off' },
          { id: 'subtle', label: 'Subtle' },
          { id: 'natural', label: 'Natural' },
          { id: 'cartoony', label: 'Cartoony' },
        ];

        const regionSliders: Array<{ key: keyof SecondaryMotionRegionSettings; label: string }> = [
          { key: 'torso', label: 'Torso' },
          { key: 'head', label: 'Head' },
          { key: 'shoulders', label: 'Shoulders' },
          { key: 'arms', label: 'Arms' },
          { key: 'hands', label: 'Hands' },
        ];

        return (
          <section className="border-t border-[#2c313d] p-3">
            <button
              type="button"
              onClick={() => setSecondaryOpen((o) => !o)}
              className="flex w-full items-center justify-between text-left text-xs font-semibold text-[#e2e6ee]"
            >
              <span className="flex items-center gap-1.5">
                {secondaryOpen ? (
                  <ChevronDown className="h-3.5 w-3.5 text-[#8a93a5]" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5 text-[#8a93a5]" />
                )}
                <span>Secondary Motion</span>
              </span>
              <span
                className={`text-[10px] font-medium ${
                  sm.enabled ? 'text-sky-400' : 'text-[#7c8596]'
                }`}
              >
                {sm.enabled
                  ? activePreset === 'custom'
                    ? 'Custom'
                    : activePreset.charAt(0).toUpperCase() + activePreset.slice(1)
                  : 'Off'}
              </span>
            </button>

            {secondaryOpen && (
              <div className="mt-2.5 space-y-2.5 text-[11px]">
                <label className="flex cursor-pointer items-center justify-between text-[#c5cbd6]">
                  <span>Enable Secondary Motion</span>
                  <input
                    type="checkbox"
                    checked={sm.enabled}
                    onChange={(e) => patchSm({ enabled: e.target.checked })}
                    className="h-3.5 w-3.5 accent-sky-500"
                  />
                </label>

                <div className="grid grid-cols-4 gap-1">
                  {presetOptions.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() =>
                        onUpdateSecondaryMotionConfig(
                          selectedObject.id,
                          cloneSecondaryMotionSettings(SECONDARY_MOTION_PRESETS[opt.id]),
                        )
                      }
                      className={`h-7 rounded border px-1 text-[10px] font-medium transition-colors ${
                        activePreset === opt.id
                          ? 'border-sky-500 bg-sky-500/20 text-sky-200'
                          : 'border-[#323947] bg-[#1e222b] text-[#aeb6c5] hover:text-white'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                <div
                  className={
                    sm.enabled ? 'space-y-2' : 'pointer-events-none space-y-2 opacity-45'
                  }
                >
                  <label className="flex cursor-pointer items-center justify-between text-[#c5cbd6]">
                    <span>Foot Grounding</span>
                    <input
                      type="checkbox"
                      checked={sm.groundingEnabled}
                      onChange={(e) => patchSm({ groundingEnabled: e.target.checked })}
                      className="h-3.5 w-3.5 accent-sky-500"
                    />
                  </label>

                  <div>
                    <div className="mb-0.5 flex items-center justify-between text-[#96a0b2]">
                      <span>Balance</span>
                      <span className="font-mono-num text-[#e2e6ee]">
                        {Math.round(sm.balanceStrength * 100)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={sm.balanceStrength}
                      onChange={(e) => {
                        const v = parseFloat(e.target.value);
                        patchSm({ balanceEnabled: v > 0.001, balanceStrength: v });
                      }}
                      aria-label="Balance strength"
                      className="h-1.5 w-full cursor-pointer accent-sky-500"
                    />
                  </div>

                  <div>
                    <div className="mb-0.5 flex items-center justify-between text-[#96a0b2]">
                      <span>Gravity</span>
                      <span className="font-mono-num text-[#e2e6ee]">
                        {Math.round(sm.gravityStrength * 100)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={sm.gravityStrength}
                      onChange={(e) => {
                        const v = parseFloat(e.target.value);
                        patchSm({ gravityEnabled: v > 0.001, gravityStrength: v });
                      }}
                      aria-label="Gravity strength"
                      className="h-1.5 w-full cursor-pointer accent-sky-500"
                    />
                  </div>

                  <div>
                    <div className="mb-0.5 flex items-center justify-between text-[#96a0b2]">
                      <span>Inertia</span>
                      <span className="font-mono-num text-[#e2e6ee]">
                        {Math.round(sm.inertiaStrength * 100)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={sm.inertiaStrength}
                      onChange={(e) => {
                        const v = parseFloat(e.target.value);
                        patchSm({ inertiaEnabled: v > 0.001, inertiaStrength: v });
                      }}
                      aria-label="Inertia strength"
                      className="h-1.5 w-full cursor-pointer accent-sky-500"
                    />
                  </div>

                  <div>
                    <div className="mb-0.5 flex items-center justify-between text-[#96a0b2]">
                      <span>Follow-Through</span>
                      <span className="font-mono-num text-[#e2e6ee]">
                        {Math.round(sm.secondaryStrength * 100)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={sm.secondaryStrength}
                      onChange={(e) => {
                        const v = parseFloat(e.target.value);
                        patchSm({ secondaryEnabled: v > 0.001, secondaryStrength: v });
                      }}
                      aria-label="Secondary motion strength"
                      className="h-1.5 w-full cursor-pointer accent-sky-500"
                    />
                  </div>

                  <label className="flex cursor-pointer items-center justify-between text-[#c5cbd6]">
                    <span>Finger Relaxation</span>
                    <input
                      type="checkbox"
                      checked={sm.fingerRelaxEnabled}
                      onChange={(e) => patchSm({ fingerRelaxEnabled: e.target.checked })}
                      className="h-3.5 w-3.5 accent-sky-500"
                    />
                  </label>

                  <div className="rounded border border-[#2c313d] bg-[#191d25] p-2">
                    <button
                      type="button"
                      onClick={() => setSecondaryRegionsOpen((o) => !o)}
                      className="flex w-full items-center justify-between text-left text-[11px] font-medium text-[#c5cbd6]"
                    >
                      <span>Region Strengths</span>
                      {secondaryRegionsOpen ? (
                        <ChevronDown className="h-3 w-3 text-[#8a93a5]" />
                      ) : (
                        <ChevronRight className="h-3 w-3 text-[#8a93a5]" />
                      )}
                    </button>
                    {secondaryRegionsOpen && (
                      <div className="mt-2 space-y-1.5">
                        {regionSliders.map(({ key, label }) => (
                          <div key={key}>
                            <div className="mb-0.5 flex items-center justify-between text-[10px] text-[#96a0b2]">
                              <span>{label}</span>
                              <span className="font-mono-num text-[#e2e6ee]">
                                {Math.round(sm.regionWeights[key] * 100)}%
                              </span>
                            </div>
                            <input
                              type="range"
                              min={0}
                              max={1}
                              step={0.05}
                              value={sm.regionWeights[key]}
                              onChange={(e) => patchRegion(key, parseFloat(e.target.value))}
                              aria-label={`${label} secondary motion strength`}
                              className="h-1.5 w-full cursor-pointer accent-sky-500"
                            />
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-between pt-0.5">
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateSecondaryMotionConfig(
                        selectedObject.id,
                        cloneSecondaryMotionSettings(DEFAULT_SECONDARY_MOTION_SETTINGS),
                      )
                    }
                    className="inline-flex h-7 items-center justify-center rounded border border-[#323947] px-2 text-[11px] text-[#b5bcc9] hover:text-white"
                  >
                    Reset Defaults
                  </button>
                </div>
              </div>
            )}
          </section>
        );
      })()}
    </div>
  );
}
