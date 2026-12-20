import { useMemo, useState } from 'react';
import {
  Crosshair,
  Diamond,
  Eye,
  Film,
  Link2,
  MessageSquare,
  RotateCcw,
  Save,
  Smile,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  ActiveRigGizmoTarget,
  AnimationTrack,
  FaceExpressionId,
  FacePoseData,
  FacialClipAsset,
  GazeTargetData,
  PhonemeId,
  PhonemeKeyframe,
  ProceduralFaceSettings,
  RigInfo,
  SceneObjectData,
} from '../types/studio';
import {
  FACE_EXPRESSIONS,
  PHONEMES,
  PHONEME_ORDER,
  blendFacePoses,
  createDefaultFacePose,
  createDefaultGazeTarget,
  createDefaultProceduralFaceSettings,
  getAllFaceClips,
  parseTextToPhonemes,
  upgradeFacePose,
} from '../engine/facialRig';
import {
  getEyeKeyframeFrames,
  getFaceKeyframeFrames,
  getMouthKeyframeFrames,
  hasFaceKeyframeAtFrame,
} from '../engine/animationEngine';

type FaceSubTab = 'emotions' | 'eyes' | 'mouth' | 'lipsync' | 'life' | 'clips';

interface FacePanelProps {
  selectedObject: SceneObjectData;
  rigInfo: RigInfo | null;
  tracks: Record<string, AnimationTrack>;
  displayFacePose: FacePoseData;
  displayMorphWeights: Record<string, number>;
  currentFrame: number;
  fps: number;
  activeGizmoTarget: ActiveRigGizmoTarget;
  customFaceClips: FacialClipAsset[];
  onUpdateFacePose: (objectId: string, facePose: FacePoseData) => void;
  onResetFacePose: (objectId: string) => void;
  onKeyframeFace: (objectId: string, expressionName?: string) => void;
  onKeyframeEyes: (objectId: string) => void;
  onKeyframeMouth: (objectId: string) => void;
  onRemoveFaceKeyframe: (objectId: string, frame: number) => void;
  onJumpToFrame: (frame: number) => void;
  onUpdateMorphWeight: (objectId: string, morphName: string, weight: number) => void;
  onKeyframeMorphs: (objectId: string) => void;
  onUpdateGazeTarget: (objectId: string, gaze: GazeTargetData) => void;
  onSelectGazeGizmo: (objectId: string) => void;
  onUpdateFaceSettings: (objectId: string, settings: ProceduralFaceSettings) => void;
  onUpdatePhonemeTrack: (objectId: string, phonemes: PhonemeKeyframe[]) => void;
  onApplyFaceClip: (objectId: string, clip: FacialClipAsset) => void;
  onSaveFaceClip: (objectId: string, name: string) => void;
  onDeleteFaceClip: (clipId: string) => void;
}

interface SliderRowProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
}

function SliderRow({ label, value, min, max, step = 0.02, onChange }: SliderRowProps) {
  return (
    <div>
      <div className="mb-0.5 flex items-center justify-between text-[11px] text-[#9aa3b5]">
        <span className="truncate pr-1">{label}</span>
        <span className="font-mono-num shrink-0 text-[#d8dce4]">{value.toFixed(2)}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        aria-label={label}
        className="h-2 w-full cursor-pointer accent-amber-400"
      />
    </div>
  );
}

const SUB_TABS: Array<{ id: FaceSubTab; label: string; icon: typeof Smile }> = [
  { id: 'emotions', label: 'Mood', icon: Smile },
  { id: 'eyes', label: 'Eyes', icon: Eye },
  { id: 'mouth', label: 'Mouth', icon: Smile },
  { id: 'lipsync', label: 'Sync', icon: MessageSquare },
  { id: 'life', label: 'Life', icon: Sparkles },
  { id: 'clips', label: 'Clips', icon: Film },
];

export function FacePanel({
  selectedObject,
  rigInfo,
  tracks,
  displayFacePose,
  displayMorphWeights,
  currentFrame,
  fps,
  activeGizmoTarget,
  customFaceClips,
  onUpdateFacePose,
  onResetFacePose,
  onKeyframeFace,
  onKeyframeEyes,
  onKeyframeMouth,
  onRemoveFaceKeyframe,
  onJumpToFrame,
  onUpdateMorphWeight,
  onKeyframeMorphs,
  onUpdateGazeTarget,
  onSelectGazeGizmo,
  onUpdateFaceSettings,
  onUpdatePhonemeTrack,
  onApplyFaceClip,
  onSaveFaceClip,
  onDeleteFaceClip,
}: FacePanelProps) {
  const [subTab, setSubTab] = useState<FaceSubTab>('emotions');
  const [linkBlink, setLinkBlink] = useState(true);
  const [linkEyes, setLinkEyes] = useState(true);
  const [blendA, setBlendA] = useState<FaceExpressionId>('happy');
  const [blendB, setBlendB] = useState<FaceExpressionId>('surprise');
  const [blendMix, setBlendMix] = useState(0);
  const [dialogueText, setDialogueText] = useState('Hello cartoon world!');
  const [newClipName, setNewClipName] = useState('');

  const face = useMemo(() => upgradeFacePose(displayFacePose), [displayFacePose]);
  const roundedFrame = Math.round(currentFrame);
  const faceKeyFrames = useMemo(
    () => getFaceKeyframeFrames(tracks, selectedObject.id),
    [tracks, selectedObject.id],
  );
  const eyeKeyFrames = useMemo(
    () => getEyeKeyframeFrames(tracks, selectedObject.id),
    [tracks, selectedObject.id],
  );
  const mouthKeyFrames = useMemo(
    () => getMouthKeyframeFrames(tracks, selectedObject.id),
    [tracks, selectedObject.id],
  );
  const hasFaceKeyHere = hasFaceKeyframeAtFrame(tracks, selectedObject.id, roundedFrame);
  const morphTargets = rigInfo?.morphTargets ?? [];
  const facialSummary = rigInfo?.facialMorphSummary;
  const isHumanoid = selectedObject.kind === 'humanoid';
  const hasGltfFaceMorphs = Boolean(
    selectedObject.kind === 'gltf' && facialSummary && facialSummary.totalMorphs > 0,
  );
  const allFaceClips = useMemo(() => getAllFaceClips(customFaceClips), [customFaceClips]);
  const gaze = selectedObject.gazeTarget ?? createDefaultGazeTarget();
  const faceSettings = selectedObject.faceSettings ?? createDefaultProceduralFaceSettings();
  const phonemeTrack = selectedObject.phonemeTrack ?? [];

  if (!isHumanoid && morphTargets.length === 0) {
    return (
      <div className="studio-scroll flex-1 overflow-y-auto p-4 text-xs">
        <div className="rounded-md border border-[#2f3644] bg-[#151820] p-3.5 text-[#a9b1c1]">
          <div className="mb-1.5 flex items-center gap-2 font-semibold text-[#e2e6ee]">
            <Smile className="h-4 w-4 text-[#8d96a8]" />
            <span>No Facial Rig Detected</span>
          </div>
          <p className="leading-relaxed">
            This object does not contain a procedural face rig or morph targets / blendshapes.
            Facial controls require geometry with movable face parts or GLB/GLTF morph targets.
          </p>
        </div>
      </div>
    );
  }

  const updateField = (key: keyof FacePoseData, value: number) => {
    const next: FacePoseData = { ...face, [key]: value };
    if (linkBlink && key === 'blinkLeft') next.blinkRight = value;
    if (linkBlink && key === 'blinkRight') next.blinkLeft = value;
    if (linkEyes && (key === 'eyeLeftLookX' || key === 'eyeRightLookX' || key === 'eyeLookX')) {
      next.eyeLookX = value;
      next.eyeLeftLookX = value;
      next.eyeRightLookX = value;
    }
    if (linkEyes && (key === 'eyeLeftLookY' || key === 'eyeRightLookY' || key === 'eyeLookY')) {
      next.eyeLookY = value;
      next.eyeLeftLookY = value;
      next.eyeRightLookY = value;
    }
    if (!linkEyes && (key === 'eyeLeftLookX' || key === 'eyeRightLookX')) {
      next.eyeLookX = ((next.eyeLeftLookX ?? 0) + (next.eyeRightLookX ?? 0)) * 0.5;
    }
    if (!linkEyes && (key === 'eyeLeftLookY' || key === 'eyeRightLookY')) {
      next.eyeLookY = ((next.eyeLeftLookY ?? 0) + (next.eyeRightLookY ?? 0)) * 0.5;
    }
    if (key === 'mouthOpen') {
      next.jawOpen = Math.max(next.jawOpen ?? 0, value * 0.85);
    }
    onUpdateFacePose(selectedObject.id, next);
  };

  const applyMix = (nextA: FaceExpressionId, nextB: FaceExpressionId, mix: number) => {
    setBlendA(nextA);
    setBlendB(nextB);
    setBlendMix(mix);
    const mixed = blendFacePoses(FACE_EXPRESSIONS[nextA].pose, FACE_EXPRESSIONS[nextB].pose, mix);
    onUpdateFacePose(selectedObject.id, mixed);
  };

  const handleGeneratePhonemes = () => {
    const generated = parseTextToPhonemes(dialogueText, roundedFrame, fps, 7);
    if (generated.length === 0) return;
    onUpdatePhonemeTrack(selectedObject.id, [...phonemeTrack, ...generated].sort((a, b) => a.frame - b.frame));
  };

  const handleAddSinglePhoneme = (phoneme: PhonemeId) => {
    const ev: PhonemeKeyframe = {
      id: `ph_${roundedFrame}_${Math.random().toString(36).slice(2, 6)}`,
      frame: roundedFrame,
      phoneme,
      durationFrames: 4,
      intensity: 0.92,
    };
    onUpdatePhonemeTrack(selectedObject.id, [...phonemeTrack, ev].sort((a, b) => a.frame - b.frame));
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Sub-navigation bar */}
      <div className="grid shrink-0 grid-cols-6 gap-0.5 border-b border-[#2c313d] bg-[#14171d] p-1">
        {SUB_TABS.map(({ id, label }) => {
          const active = subTab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setSubTab(id)}
              className={`h-7 rounded text-[10px] font-medium transition-colors ${
                active
                  ? 'bg-[#2a303d] text-amber-300'
                  : 'text-[#8e97a9] hover:bg-[#1e232e] hover:text-[#e2e6ee]'
              }`}
            >
              {label}
            </button>
          );
        })}
      </div>

      {/* Honest GLTF Facial Rig Detection Banner */}
      {hasGltfFaceMorphs && facialSummary && (
        <div className="shrink-0 border-b border-[#2c313d] bg-[#131822] px-3 py-1.5 text-[10px] text-[#a9b5cc]">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-sky-300">
              {facialSummary.convention} Morph Rig
            </span>
            <span className="font-mono-num">{facialSummary.totalMorphs} morphs</span>
          </div>
          <div className="mt-1 flex flex-wrap gap-1">
            {Object.entries(facialSummary.supportedFeatures).map(([feat, ok]) => (
              <span
                key={feat}
                className={`rounded px-1.5 py-0.5 capitalize ${
                  ok ? 'bg-emerald-500/15 text-emerald-300' : 'bg-[#222733] text-[#6d7586]'
                }`}
              >
                {feat}
              </span>
            ))}
          </div>
        </div>
      )}

      <div className="studio-scroll flex-1 overflow-y-auto">
        {subTab === 'emotions' && (isHumanoid || hasGltfFaceMorphs) && (
          <>
            <section className="border-b border-[#2c313d] p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-xs font-semibold text-[#e2e6ee]">12 Emotion Presets</span>
                <button
                  type="button"
                  onClick={() => onResetFacePose(selectedObject.id)}
                  className="inline-flex h-6 items-center gap-1 rounded border border-[#323947] px-2 text-[10px] text-[#c2c9d6] hover:text-white"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>Neutral</span>
                </button>
              </div>
              <div className="grid grid-cols-3 gap-1">
                {(Object.entries(FACE_EXPRESSIONS) as Array<[FaceExpressionId, { label: string; pose: FacePoseData }]>).map(
                  ([exprId, preset]) => (
                    <button
                      key={exprId}
                      type="button"
                      onClick={() =>
                        onUpdateFacePose(selectedObject.id, {
                          ...createDefaultFacePose(),
                          ...preset.pose,
                        })
                      }
                      className="h-8 rounded border border-[#2f3644] bg-[#14171d] px-1 text-[11px] font-medium text-[#cfd4de] hover:border-amber-500/50 hover:bg-[#1f2531] hover:text-amber-200 md:h-7"
                    >
                      {preset.label}
                    </button>
                  ),
                )}
              </div>
            </section>

            {/* Smooth Emotion Mixer A <-> B */}
            <section className="space-y-2 border-b border-[#2c313d] p-3">
              <h3 className="text-xs font-semibold text-[#d7dce5]">Emotion Transition Mixer</h3>
              <div className="grid grid-cols-2 gap-1.5">
                <select
                  aria-label="Emotion A"
                  value={blendA}
                  onChange={(e) => applyMix(e.target.value as FaceExpressionId, blendB, blendMix)}
                  className="h-7 rounded border border-[#2f3644] bg-[#14171d] px-1.5 text-[11px] text-[#e2e6ee]"
                >
                  {(Object.entries(FACE_EXPRESSIONS) as Array<[FaceExpressionId, { label: string }]>).map(
                    ([id, p]) => (
                      <option key={id} value={id}>
                        A: {p.label}
                      </option>
                    ),
                  )}
                </select>
                <select
                  aria-label="Emotion B"
                  value={blendB}
                  onChange={(e) => applyMix(blendA, e.target.value as FaceExpressionId, blendMix)}
                  className="h-7 rounded border border-[#2f3644] bg-[#14171d] px-1.5 text-[11px] text-[#e2e6ee]"
                >
                  {(Object.entries(FACE_EXPRESSIONS) as Array<[FaceExpressionId, { label: string }]>).map(
                    ([id, p]) => (
                      <option key={id} value={id}>
                        B: {p.label}
                      </option>
                    ),
                  )}
                </select>
              </div>
              <SliderRow
                label={`Blend (${Math.round((1 - blendMix) * 100)}% A ↔ ${Math.round(blendMix * 100)}% B)`}
                value={blendMix}
                min={0}
                max={1}
                onChange={(v) => applyMix(blendA, blendB, v)}
              />
            </section>

            {/* Full Expression Keyframe */}
            <section className="border-b border-[#2c313d] p-3">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => onKeyframeFace(selectedObject.id, blendMix > 0.5 ? blendB : blendA)}
                  className="inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded bg-emerald-500/15 text-xs font-medium text-emerald-300 ring-1 ring-inset ring-emerald-500/40 hover:bg-emerald-500/25"
                >
                  <Diamond className="h-3 w-3 fill-emerald-400 text-emerald-400" />
                  <span>{hasFaceKeyHere ? `Update Face Key (F${roundedFrame})` : `Key Expression (F${roundedFrame})`}</span>
                </button>
                {hasFaceKeyHere && (
                  <button
                    type="button"
                    onClick={() => onRemoveFaceKeyframe(selectedObject.id, roundedFrame)}
                    aria-label="Remove face keyframe"
                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded border border-[#343b49] text-[#a6aebd] hover:text-rose-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              {faceKeyFrames.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1">
                  {faceKeyFrames.map((f) => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => onJumpToFrame(f)}
                      className={`font-mono-num rounded px-2 py-0.5 text-[10px] ${
                        f === roundedFrame
                          ? 'bg-emerald-500 font-semibold text-[#0d1411]'
                          : 'bg-[#252a35] text-[#c7cdd9]'
                      }`}
                    >
                      F{f}
                    </button>
                  ))}
                </div>
              )}
            </section>
          </>
        )}

        {subTab === 'eyes' && (isHumanoid || hasGltfFaceMorphs) && (
          <>
            <section className="space-y-2 border-b border-[#2c313d] p-3">
              <div className="flex items-center justify-between gap-1">
                <h3 className="text-xs font-semibold text-[#d7dce5]">Eye Gaze</h3>
                <button
                  type="button"
                  onClick={() => setLinkEyes((v) => !v)}
                  className={`inline-flex h-6 items-center gap-1 rounded px-2 text-[10px] font-medium ${
                    linkEyes
                      ? 'bg-sky-500/15 text-sky-300 ring-1 ring-inset ring-sky-500/40'
                      : 'bg-[#252a35] text-[#8d96a8]'
                  }`}
                >
                  <Link2 className="h-3 w-3" />
                  <span>Link Eyes</span>
                </button>
              </div>
              {linkEyes ? (
                <>
                  <SliderRow label="Look X (Left ↔ Right)" value={face.eyeLookX} min={-1} max={1} onChange={(v) => updateField('eyeLookX', v)} />
                  <SliderRow label="Look Y (Down ↔ Up)" value={face.eyeLookY} min={-1} max={1} onChange={(v) => updateField('eyeLookY', v)} />
                </>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  <SliderRow label="Left X" value={face.eyeLeftLookX ?? face.eyeLookX} min={-1} max={1} onChange={(v) => updateField('eyeLeftLookX', v)} />
                  <SliderRow label="Right X" value={face.eyeRightLookX ?? face.eyeLookX} min={-1} max={1} onChange={(v) => updateField('eyeRightLookX', v)} />
                  <SliderRow label="Left Y" value={face.eyeLeftLookY ?? face.eyeLookY} min={-1} max={1} onChange={(v) => updateField('eyeLeftLookY', v)} />
                  <SliderRow label="Right Y" value={face.eyeRightLookY ?? face.eyeLookY} min={-1} max={1} onChange={(v) => updateField('eyeRightLookY', v)} />
                </div>
              )}
            </section>

            {/* 3D Gaze Target */}
            {isHumanoid && (
              <section className="space-y-2 border-b border-[#2c313d] p-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-[#d7dce5]">3D Gaze Target</h3>
                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-[10px] text-[#c2c9d6]">
                    <input
                      type="checkbox"
                      checked={gaze.enabled}
                      onChange={(e) =>
                        onUpdateGazeTarget(selectedObject.id, {
                          ...gaze,
                          enabled: e.target.checked,
                        })
                      }
                      className="accent-pink-400"
                    />
                    <span>Track</span>
                  </label>
                </div>
                {gaze.enabled && (
                  <>
                    <button
                      type="button"
                      onClick={() => onSelectGazeGizmo(selectedObject.id)}
                      className={`inline-flex h-8 w-full items-center justify-center gap-1.5 rounded text-[11px] font-medium ${
                        activeGizmoTarget.kind === 'gazeTarget'
                          ? 'bg-amber-500 text-[#14171d]'
                          : 'bg-pink-500/15 text-pink-300 ring-1 ring-inset ring-pink-500/40 hover:bg-pink-500/25'
                      }`}
                    >
                      <Crosshair className="h-3.5 w-3.5" />
                      <span>Move Gaze Target in 3D</span>
                    </button>
                    <div className="grid grid-cols-3 gap-1.5">
                      {(['x', 'y', 'z'] as const).map((axis) => (
                        <label key={axis} className="text-[10px] text-[#9aa3b5]">
                          <span className="uppercase">{axis}</span>
                          <input
                            type="number"
                            step={0.1}
                            value={gaze.target[axis]}
                            onChange={(e) => {
                              const n = parseFloat(e.target.value);
                              if (Number.isFinite(n)) {
                                onUpdateGazeTarget(selectedObject.id, {
                                  ...gaze,
                                  target: { ...gaze.target, [axis]: n },
                                });
                              }
                            }}
                            className="font-mono-num mt-0.5 h-7 w-full rounded border border-[#2f3644] bg-[#14171d] px-1.5 text-[11px] text-[#e6e9ef]"
                          />
                        </label>
                      ))}
                    </div>
                  </>
                )}
              </section>
            )}

            {/* Eyelids: Blink, Squint, Widen */}
            <section className="space-y-2 border-b border-[#2c313d] p-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-[#d7dce5]">Eyelids</h3>
                <button
                  type="button"
                  onClick={() => setLinkBlink((v) => !v)}
                  className={`inline-flex h-6 items-center gap-1 rounded px-2 text-[10px] font-medium ${
                    linkBlink
                      ? 'bg-sky-500/15 text-sky-300 ring-1 ring-inset ring-sky-500/40'
                      : 'bg-[#252a35] text-[#8d96a8]'
                  }`}
                >
                  <Link2 className="h-3 w-3" />
                  <span>Link Blink</span>
                </button>
              </div>
              <SliderRow label={linkBlink ? 'Blink (Both)' : 'Blink Left'} value={face.blinkLeft} min={0} max={1} onChange={(v) => updateField('blinkLeft', v)} />
              {!linkBlink && (
                <SliderRow label="Blink Right" value={face.blinkRight} min={0} max={1} onChange={(v) => updateField('blinkRight', v)} />
              )}
              <div className="grid grid-cols-2 gap-2">
                <SliderRow label="Squint L" value={face.eyeSquintLeft ?? 0} min={0} max={1} onChange={(v) => updateField('eyeSquintLeft', v)} />
                <SliderRow label="Squint R" value={face.eyeSquintRight ?? 0} min={0} max={1} onChange={(v) => updateField('eyeSquintRight', v)} />
                <SliderRow label="Widen L" value={face.eyeWidenLeft ?? 0} min={0} max={1} onChange={(v) => updateField('eyeWidenLeft', v)} />
                <SliderRow label="Widen R" value={face.eyeWidenRight ?? 0} min={0} max={1} onChange={(v) => updateField('eyeWidenRight', v)} />
              </div>
            </section>

            {/* Eyebrows */}
            <section className="space-y-2 border-b border-[#2c313d] p-3">
              <h3 className="text-xs font-semibold text-[#d7dce5]">Eyebrows</h3>
              <div className="grid grid-cols-2 gap-2">
                <SliderRow label="Raise L" value={face.browLeftRaise} min={-1} max={1} onChange={(v) => updateField('browLeftRaise', v)} />
                <SliderRow label="Raise R" value={face.browRightRaise} min={-1} max={1} onChange={(v) => updateField('browRightRaise', v)} />
                <SliderRow label="Tilt L" value={face.browLeftTilt} min={-1} max={1} onChange={(v) => updateField('browLeftTilt', v)} />
                <SliderRow label="Tilt R" value={face.browRightTilt} min={-1} max={1} onChange={(v) => updateField('browRightTilt', v)} />
                <SliderRow label="Furrow L" value={face.browLeftX ?? 0} min={-1} max={1} onChange={(v) => updateField('browLeftX', v)} />
                <SliderRow label="Furrow R" value={face.browRightX ?? 0} min={-1} max={1} onChange={(v) => updateField('browRightX', v)} />
              </div>
            </section>

            <section className="p-3">
              <button
                type="button"
                onClick={() => onKeyframeEyes(selectedObject.id)}
                className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded bg-cyan-500/15 text-xs font-medium text-cyan-300 ring-1 ring-inset ring-cyan-500/40 hover:bg-cyan-500/25"
              >
                <Diamond className="h-3 w-3 fill-cyan-400 text-cyan-400" />
                <span>Key Eyes Only (F{roundedFrame})</span>
              </button>
              {eyeKeyFrames.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1">
                  {eyeKeyFrames.map((f) => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => onJumpToFrame(f)}
                      className="font-mono-num rounded bg-[#252a35] px-2 py-0.5 text-[10px] text-cyan-300"
                    >
                      F{f}
                    </button>
                  ))}
                </div>
              )}
            </section>
          </>
        )}

        {subTab === 'mouth' && (isHumanoid || hasGltfFaceMorphs) && (
          <>
            <section className="space-y-2 border-b border-[#2c313d] p-3">
              <h3 className="text-xs font-semibold text-[#d7dce5]">Jaw &amp; Mouth</h3>
              <SliderRow label="Jaw Open" value={face.jawOpen ?? 0} min={0} max={1} onChange={(v) => updateField('jawOpen', v)} />
              <SliderRow label="Mouth Open" value={face.mouthOpen} min={0} max={1} onChange={(v) => updateField('mouthOpen', v)} />
              <SliderRow label="Smile ↔ Frown" value={face.mouthSmile} min={-1} max={1} onChange={(v) => updateField('mouthSmile', v)} />
              <SliderRow label="Width" value={face.mouthWidth} min={-1} max={1} onChange={(v) => updateField('mouthWidth', v)} />
            </section>

            <section className="space-y-2 border-b border-[#2c313d] p-3">
              <h3 className="text-xs font-semibold text-[#d7dce5]">Lips &amp; Asymmetry</h3>
              <div className="grid grid-cols-2 gap-2">
                <SliderRow label="Upper Lip" value={face.upperLipRaise ?? 0} min={-1} max={1} onChange={(v) => updateField('upperLipRaise', v)} />
                <SliderRow label="Lower Drop" value={face.lowerLipDrop ?? 0} min={0} max={1} onChange={(v) => updateField('lowerLipDrop', v)} />
                <SliderRow label="Stretch" value={face.lipStretch ?? 0} min={0} max={1} onChange={(v) => updateField('lipStretch', v)} />
                <SliderRow label="Pucker (O/U)" value={face.lipPucker ?? 0} min={0} max={1} onChange={(v) => updateField('lipPucker', v)} />
                <SliderRow label="Corner L" value={face.mouthCornerLeft ?? 0} min={-1} max={1} onChange={(v) => updateField('mouthCornerLeft', v)} />
                <SliderRow label="Corner R" value={face.mouthCornerRight ?? 0} min={-1} max={1} onChange={(v) => updateField('mouthCornerRight', v)} />
              </div>
            </section>

            <section className="space-y-2 border-b border-[#2c313d] p-3">
              <h3 className="text-xs font-semibold text-[#d7dce5]">Cheeks</h3>
              <div className="grid grid-cols-2 gap-2">
                <SliderRow label="Cheek L" value={face.cheekPuffLeft ?? 0} min={-1} max={1} onChange={(v) => updateField('cheekPuffLeft', v)} />
                <SliderRow label="Cheek R" value={face.cheekPuffRight ?? 0} min={-1} max={1} onChange={(v) => updateField('cheekPuffRight', v)} />
              </div>
            </section>

            <section className="p-3">
              <button
                type="button"
                onClick={() => onKeyframeMouth(selectedObject.id)}
                className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded bg-rose-500/15 text-xs font-medium text-rose-300 ring-1 ring-inset ring-rose-500/40 hover:bg-rose-500/25"
              >
                <Diamond className="h-3 w-3 fill-rose-400 text-rose-400" />
                <span>Key Mouth Only (F{roundedFrame})</span>
              </button>
              {mouthKeyFrames.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1">
                  {mouthKeyFrames.map((f) => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => onJumpToFrame(f)}
                      className="font-mono-num rounded bg-[#252a35] px-2 py-0.5 text-[10px] text-rose-300"
                    >
                      F{f}
                    </button>
                  ))}
                </div>
              )}
            </section>
          </>
        )}

        {subTab === 'lipsync' && (
          <>
            <section className="space-y-2 border-b border-[#2c313d] p-3">
              <h3 className="text-xs font-semibold text-[#d7dce5]">Dialogue → Phonemes</h3>
              <textarea
                rows={2}
                value={dialogueText}
                onChange={(e) => setDialogueText(e.target.value)}
                placeholder="Type dialogue line..."
                className="w-full rounded border border-[#2f3644] bg-[#14171d] p-2 text-xs text-[#e6e9ef] outline-none focus:border-amber-500"
              />
              <button
                type="button"
                onClick={handleGeneratePhonemes}
                className="h-8 w-full rounded bg-amber-500/15 text-xs font-medium text-amber-300 ring-1 ring-inset ring-amber-500/40 hover:bg-amber-500/25"
              >
                Generate Lip-Sync at Frame {roundedFrame}
              </button>
            </section>

            <section className="border-b border-[#2c313d] p-3">
              <h3 className="mb-1.5 text-xs font-semibold text-[#d7dce5]">Tap Phoneme (F{roundedFrame})</h3>
              <div className="grid grid-cols-4 gap-1">
                {PHONEME_ORDER.map((ph) => (
                  <button
                    key={ph}
                    type="button"
                    title={PHONEMES[ph].hint}
                    onClick={() => handleAddSinglePhoneme(ph)}
                    className="h-7 rounded border border-[#2f3644] bg-[#14171d] text-[11px] font-semibold text-[#d7dce5] hover:border-amber-500/60 hover:text-amber-200"
                  >
                    {PHONEMES[ph].label}
                  </button>
                ))}
              </div>
            </section>

            <section className="space-y-1.5 p-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-[#d7dce5]">
                  Phoneme Track ({phonemeTrack.length})
                </h3>
                {phonemeTrack.length > 0 && (
                  <button
                    type="button"
                    onClick={() => onUpdatePhonemeTrack(selectedObject.id, [])}
                    className="text-[10px] text-rose-300 hover:underline"
                  >
                    Clear All
                  </button>
                )}
              </div>
              {phonemeTrack.length === 0 ? (
                <p className="text-[11px] text-[#838b9c]">
                  Generate dialogue or tap phonemes above to animate speaking.
                </p>
              ) : (
                <div className="max-h-48 space-y-1 overflow-y-auto pr-1">
                  {phonemeTrack.map((ev) => (
                    <div
                      key={ev.id}
                      className="flex items-center gap-1.5 rounded border border-[#2c313d] bg-[#14171d] px-2 py-1 text-[11px]"
                    >
                      <button
                        type="button"
                        onClick={() => onJumpToFrame(ev.frame)}
                        className="font-mono-num w-9 text-left font-medium text-amber-300"
                      >
                        F{ev.frame}
                      </button>
                      <span className="w-8 font-bold text-[#e6e9ef]">{PHONEMES[ev.phoneme].label}</span>
                      <span className="font-mono-num text-[10px] text-[#8c95a6]">{ev.durationFrames}f</span>
                      <input
                        type="range"
                        min={0.1}
                        max={1}
                        step={0.05}
                        value={ev.intensity}
                        aria-label={`${ev.phoneme} intensity`}
                        onChange={(e) => {
                          const v = parseFloat(e.target.value);
                          onUpdatePhonemeTrack(
                            selectedObject.id,
                            phonemeTrack.map((x) => (x.id === ev.id ? { ...x, intensity: v } : x)),
                          );
                        }}
                        className="h-1.5 flex-1 accent-amber-400"
                      />
                      <button
                        type="button"
                        aria-label={`Delete phoneme ${ev.phoneme}`}
                        onClick={() =>
                          onUpdatePhonemeTrack(
                            selectedObject.id,
                            phonemeTrack.filter((x) => x.id !== ev.id),
                          )
                        }
                        className="text-[#8a93a5] hover:text-rose-300"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </>
        )}

        {subTab === 'life' && (
          <section className="space-y-3 p-3 text-xs">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-semibold text-[#e2e6ee]">Procedural Life</h3>
                <p className="text-[10px] text-[#8d96a8]">Deterministic living motion during playback &amp; scrubbing.</p>
              </div>
              <input
                type="checkbox"
                checked={faceSettings.enabled}
                onChange={(e) =>
                  onUpdateFaceSettings(selectedObject.id, {
                    ...faceSettings,
                    enabled: e.target.checked,
                  })
                }
                aria-label="Enable procedural facial animation"
                className="h-4 w-4 accent-amber-400"
              />
            </div>

            <div className={faceSettings.enabled ? 'space-y-3' : 'pointer-events-none space-y-3 opacity-45'}>
              <div className="space-y-1.5 rounded border border-[#2c313d] bg-[#14171d] p-2.5">
                <label className="flex items-center justify-between text-[11px] font-medium text-[#d7dce5]">
                  <span>Natural Blinking</span>
                  <input
                    type="checkbox"
                    checked={faceSettings.autoBlink}
                    onChange={(e) =>
                      onUpdateFaceSettings(selectedObject.id, {
                        ...faceSettings,
                        autoBlink: e.target.checked,
                      })
                    }
                    className="accent-amber-400"
                  />
                </label>
                <SliderRow
                  label="Interval (sec)"
                  value={faceSettings.blinkIntervalSec}
                  min={1.4}
                  max={8}
                  step={0.1}
                  onChange={(v) =>
                    onUpdateFaceSettings(selectedObject.id, { ...faceSettings, blinkIntervalSec: v })
                  }
                />
                <SliderRow
                  label="Duration (sec)"
                  value={faceSettings.blinkDurationSec}
                  min={0.08}
                  max={0.4}
                  step={0.01}
                  onChange={(v) =>
                    onUpdateFaceSettings(selectedObject.id, { ...faceSettings, blinkDurationSec: v })
                  }
                />
              </div>

              <div className="space-y-1.5 rounded border border-[#2c313d] bg-[#14171d] p-2.5">
                <label className="flex items-center justify-between text-[11px] font-medium text-[#d7dce5]">
                  <span>Eye Micro-Saccades</span>
                  <input
                    type="checkbox"
                    checked={faceSettings.eyeSaccades}
                    onChange={(e) =>
                      onUpdateFaceSettings(selectedObject.id, {
                        ...faceSettings,
                        eyeSaccades: e.target.checked,
                      })
                    }
                    className="accent-amber-400"
                  />
                </label>
                <SliderRow
                  label="Amount"
                  value={faceSettings.saccadeAmount}
                  min={0}
                  max={1}
                  onChange={(v) =>
                    onUpdateFaceSettings(selectedObject.id, { ...faceSettings, saccadeAmount: v })
                  }
                />
              </div>

              <div className="space-y-1.5 rounded border border-[#2c313d] bg-[#14171d] p-2.5">
                <label className="flex items-center justify-between text-[11px] font-medium text-[#d7dce5]">
                  <span>Subtle Micro-Expressions</span>
                  <input
                    type="checkbox"
                    checked={faceSettings.microExpression}
                    onChange={(e) =>
                      onUpdateFaceSettings(selectedObject.id, {
                        ...faceSettings,
                        microExpression: e.target.checked,
                      })
                    }
                    className="accent-amber-400"
                  />
                </label>
                <SliderRow
                  label="Amount"
                  value={faceSettings.microAmount}
                  min={0}
                  max={1}
                  onChange={(v) =>
                    onUpdateFaceSettings(selectedObject.id, { ...faceSettings, microAmount: v })
                  }
                />
              </div>

              <div className="space-y-1.5 rounded border border-[#2c313d] bg-[#14171d] p-2.5">
                <label className="flex items-center justify-between text-[11px] font-medium text-[#d7dce5]">
                  <span>Natural Asymmetry</span>
                  <input
                    type="checkbox"
                    checked={faceSettings.asymmetry}
                    onChange={(e) =>
                      onUpdateFaceSettings(selectedObject.id, {
                        ...faceSettings,
                        asymmetry: e.target.checked,
                      })
                    }
                    className="accent-amber-400"
                  />
                </label>
                <SliderRow
                  label="Amount"
                  value={faceSettings.asymmetryAmount}
                  min={0}
                  max={1}
                  onChange={(v) =>
                    onUpdateFaceSettings(selectedObject.id, { ...faceSettings, asymmetryAmount: v })
                  }
                />
              </div>
            </div>
          </section>
        )}

        {subTab === 'clips' && (
          <>
            <section className="space-y-2 border-b border-[#2c313d] p-3">
              <h3 className="text-xs font-semibold text-[#d7dce5]">Facial Clips Library</h3>
              <div className="space-y-1">
                {allFaceClips.map((clip) => (
                  <div
                    key={clip.id}
                    className="flex items-center gap-1.5 rounded border border-[#2f3644] bg-[#14171d] px-2 py-1.5"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[11px] font-medium text-[#e2e6ee]">{clip.name}</div>
                      <div className="text-[10px] text-[#8d96a8]">
                        {clip.durationFrames}f · {clip.keyframes.length} keys
                        {clip.phonemes && clip.phonemes.length > 0 ? ` · ${clip.phonemes.length} ph` : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onApplyFaceClip(selectedObject.id, clip)}
                      className="rounded bg-emerald-500/15 px-2 py-1 text-[10px] font-medium text-emerald-300 ring-1 ring-inset ring-emerald-500/40 hover:bg-emerald-500/25"
                    >
                      Apply
                    </button>
                    {!clip.isBuiltIn && (
                      <button
                        type="button"
                        aria-label={`Delete ${clip.name}`}
                        onClick={() => onDeleteFaceClip(clip.id)}
                        className="text-[#8a93a5] hover:text-rose-300"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
              <div className="flex gap-1.5 pt-1">
                <input
                  type="text"
                  value={newClipName}
                  onChange={(e) => setNewClipName(e.target.value)}
                  placeholder="Save face track as clip..."
                  className="h-8 flex-1 rounded border border-[#2f3644] bg-[#14171d] px-2 text-xs text-[#e6e9ef] outline-none focus:border-amber-500"
                />
                <button
                  type="button"
                  onClick={() => {
                    const name = newClipName.trim();
                    if (!name) return;
                    onSaveFaceClip(selectedObject.id, name);
                    setNewClipName('');
                  }}
                  className="inline-flex h-8 items-center gap-1 rounded bg-amber-500/15 px-2.5 text-[11px] font-medium text-amber-300 ring-1 ring-inset ring-amber-500/40"
                >
                  <Save className="h-3 w-3" />
                  <span>Save</span>
                </button>
              </div>
            </section>

            {/* Raw Morph Targets (GLTF blendshapes + lip morphs) */}
            {morphTargets.length > 0 && (
              <section className="space-y-2 p-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-[#d7dce5]">
                    Raw Morph Targets ({morphTargets.length})
                  </h3>
                  <button
                    type="button"
                    onClick={() => onKeyframeMorphs(selectedObject.id)}
                    className="inline-flex h-6 items-center gap-1 rounded bg-sky-500/15 px-2 text-[10px] font-medium text-sky-300 ring-1 ring-inset ring-sky-500/40 hover:bg-sky-500/25"
                  >
                    <Diamond className="h-2.5 w-2.5 fill-sky-400 text-sky-400" />
                    <span>Key Morphs</span>
                  </button>
                </div>
                {morphTargets.map((mt) => (
                  <SliderRow
                    key={mt.name}
                    label={mt.category && mt.category !== 'other' ? `${mt.name} (${mt.category})` : mt.name}
                    value={displayMorphWeights[mt.name] ?? 0}
                    min={0}
                    max={1}
                    onChange={(v) => onUpdateMorphWeight(selectedObject.id, mt.name, v)}
                  />
                ))}
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}
