import { useMemo, useState } from 'react';
import {
  Blend,
  Copy,
  Layers,
  Plus,
  Save,
  Trash2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  AnimationClipAsset,
  AnimationClipInstance,
  AnimationTrack,
  SceneObjectData,
} from '../types/studio';
import { getAllClips } from '../engine/animationLibrary';

interface AnimationPanelProps {
  selectedObject: SceneObjectData;
  track: AnimationTrack | undefined;
  customClips: AnimationClipAsset[];
  currentFrame: number;
  timelineDuration: number;
  blendPreviewActive: boolean;
  blendPreviewA: string;
  blendPreviewB: string;
  blendPreviewWeight: number;
  onAddClipLayer: (objectId: string, clipId: string, startAtEnd: boolean) => void;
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
  onUpdateBlendPreview: (patch: {
    active?: boolean;
    clipA?: string;
    clipB?: string;
    weight?: number;
  }) => void;
  onApplyClipAtCurrentFrame: (objectId: string, clipId: string) => void;
}

export function AnimationPanel({
  selectedObject,
  track,
  customClips,
  currentFrame,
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
  onUpdateBlendPreview,
  onApplyClipAtCurrentFrame,
}: AnimationPanelProps) {
  const [newClipName, setNewClipName] = useState('');
  const allClips = useMemo(() => getAllClips(customClips), [customClips]);
  const layers = selectedObject.clipLayers ?? [];
  const hasTrackKeys = Boolean(track && track.keyframes.length > 0);
  const roundedFrame = Math.round(currentFrame);

  if (selectedObject.kind !== 'humanoid' && selectedObject.kind !== 'gltf') {
    return (
      <div className="studio-scroll flex-1 overflow-y-auto p-4 text-xs">
        <div className="rounded-md border border-[#2f3644] bg-[#151820] p-3.5 text-[#a9b1c1]">
          <div className="mb-1.5 flex items-center gap-2 font-semibold text-[#e2e6ee]">
            <Layers className="h-4 w-4 text-[#8d96a8]" />
            <span>Character Clips Unavailable</span>
          </div>
          <p className="leading-relaxed">
            Reusable character animations and blending apply to rigged characters. Select the
            Sample Humanoid or a rigged GLB/GLTF character to layer movements.
          </p>
        </div>
      </div>
    );
  }

  const handleSaveCustom = () => {
    const trimmed = newClipName.trim();
    onSaveTrackAsClip(selectedObject.id, trimmed || `${selectedObject.name} Clip`);
    setNewClipName('');
  };

  return (
    <div className="studio-scroll flex-1 overflow-y-auto">
      {/* Animation Clip Library */}
      <section className="border-b border-[#2c313d] p-3">
        <div className="mb-2 flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[#e2e6ee]">
            <Layers className="h-3.5 w-3.5 text-amber-400" />
            <span>Animation Library</span>
          </div>
          <span className="font-mono-num text-[11px] text-[#8a93a5]">
            {allClips.length} clips
          </span>
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          {allClips.map((clip) => (
            <div
              key={clip.id}
              className="flex flex-col justify-between rounded border border-[#2d3442] bg-[#14171d] p-2"
            >
              <div className="mb-1.5 flex items-start justify-between gap-1">
                <div className="min-w-0">
                  <div className="truncate text-[11px] font-medium text-[#e6e9ef]">
                    {clip.name}
                  </div>
                  <div className="font-mono-num text-[10px] text-[#7c8596]">
                    {clip.durationFrames}f · {clip.loop ? 'Loop' : 'Once'}
                  </div>
                </div>
                {!clip.isBuiltIn && (
                  <button
                    type="button"
                    onClick={() => onDeleteCustomClip(clip.id)}
                    title="Delete custom clip"
                    aria-label={`Delete ${clip.name}`}
                    className="rounded p-0.5 text-[#7d8699] hover:bg-rose-500/20 hover:text-rose-300"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                )}
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => onAddClipLayer(selectedObject.id, clip.id, layers.length > 0)}
                  title={
                    layers.length > 0
                      ? 'Blend this clip right after the last layer'
                      : 'Add clip starting at current frame'
                  }
                  className="inline-flex h-7 flex-1 items-center justify-center gap-1 rounded bg-amber-500/15 px-1.5 text-[10px] font-medium text-amber-300 ring-1 ring-inset ring-amber-500/35 hover:bg-amber-500/25"
                >
                  <Plus className="h-3 w-3" />
                  <span>{layers.length > 0 ? 'Blend' : 'Add'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => onApplyClipAtCurrentFrame(selectedObject.id, clip.id)}
                  title={`Stamp clip pose at Frame ${roundedFrame}`}
                  className="inline-flex h-7 items-center justify-center rounded border border-[#323947] px-1.5 text-[10px] text-[#b7becb] hover:border-[#475166] hover:text-white"
                >
                  Pose
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Live A <-> B Blend Preview */}
      <section className="border-b border-[#2c313d] bg-[#171b23] p-3">
        <div className="mb-2 flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[#e2e6ee]">
            <Blend className="h-3.5 w-3.5 text-sky-400" />
            <span>Live Blend Preview</span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={blendPreviewActive}
            onClick={() => onUpdateBlendPreview({ active: !blendPreviewActive })}
            className={`h-6 rounded px-2 text-[10px] font-semibold transition-colors ${
              blendPreviewActive
                ? 'bg-sky-500/20 text-sky-300 ring-1 ring-inset ring-sky-500/50'
                : 'bg-[#262c38] text-[#a7b0c0] hover:text-white'
            }`}
          >
            {blendPreviewActive ? 'Active' : 'Preview'}
          </button>
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <select
            aria-label="Blend clip A"
            value={blendPreviewA}
            onChange={(e) => onUpdateBlendPreview({ clipA: e.target.value })}
            className="h-8 rounded border border-[#2f3644] bg-[#14171d] px-1.5 text-[11px] text-[#e6e9ef] outline-none focus:border-sky-500"
          >
            {allClips.map((c) => (
              <option key={c.id} value={c.id}>
                A: {c.name}
              </option>
            ))}
          </select>
          <select
            aria-label="Blend clip B"
            value={blendPreviewB}
            onChange={(e) => onUpdateBlendPreview({ clipB: e.target.value })}
            className="h-8 rounded border border-[#2f3644] bg-[#14171d] px-1.5 text-[11px] text-[#e6e9ef] outline-none focus:border-sky-500"
          >
            {allClips.map((c) => (
              <option key={c.id} value={c.id}>
                B: {c.name}
              </option>
            ))}
          </select>
        </div>

        <div className="mt-2">
          <div className="mb-1 flex items-center justify-between text-[11px] text-[#96a0b2]">
            <span>Mix A ↔ B</span>
            <span className="font-mono-num text-sky-300">
              {Math.round(blendPreviewWeight * 100)}%
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={blendPreviewWeight}
            onChange={(e) =>
              onUpdateBlendPreview({ active: true, weight: parseFloat(e.target.value) })
            }
            aria-label="Animation blend weight"
            className="h-2 w-full cursor-pointer accent-sky-400"
          />
        </div>
        <p className="mt-1.5 text-[10px] leading-snug text-[#7c8596]">
          Smoothly interpolates bone quaternions, root bounce, and facial pose between A and B.
        </p>
      </section>

      {/* Active Clip Sequence Layers */}
      <section className="border-b border-[#2c313d] p-3">
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-xs font-semibold text-[#d7dce5]">
            Clip Sequence ({layers.length})
          </h3>
          {layers.length > 0 && (
            <button
              type="button"
              onClick={() => onClearClipLayers(selectedObject.id)}
              className="text-[11px] text-[#8d96a8] hover:text-rose-300"
            >
              Clear
            </button>
          )}
        </div>

        {layers.length === 0 ? (
          <p className="rounded border border-dashed border-[#2f3644] px-3 py-3 text-center text-[11px] text-[#7c8596]">
            No clip layers yet. Tap <strong>Add</strong> or <strong>Blend</strong> above to sequence
            smooth transitions on the timeline.
          </p>
        ) : (
          <div className="space-y-2">
            {layers.map((layer) => {
              const clip = allClips.find((c) => c.id === layer.clipId);
              return (
                <div
                  key={layer.id}
                  className={`rounded border p-2 ${
                    layer.muted
                      ? 'border-[#262b36] bg-[#14171d]/60 opacity-65'
                      : 'border-[#303847] bg-[#14171d]'
                  }`}
                >
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <span className="truncate text-[11px] font-medium text-[#e6e9ef]">
                      {clip?.name ?? layer.clipId}
                    </span>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateClipLayer(selectedObject.id, layer.id, { muted: !layer.muted })
                        }
                        title={layer.muted ? 'Unmute layer' : 'Mute layer'}
                        className="rounded p-1 text-[#929bad] hover:bg-[#252b36] hover:text-white"
                      >
                        {layer.muted ? (
                          <VolumeX className="h-3 w-3" />
                        ) : (
                          <Volume2 className="h-3 w-3" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => onRemoveClipLayer(selectedObject.id, layer.id)}
                        title="Remove clip layer"
                        className="rounded p-1 text-[#929bad] hover:bg-rose-500/20 hover:text-rose-300"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-1.5 text-[10px]">
                    <label className="flex flex-col gap-0.5 text-[#8a93a5]">
                      <span>Start (f)</span>
                      <input
                        type="number"
                        min={0}
                        max={timelineDuration}
                        value={layer.startFrame}
                        onChange={(e) =>
                          onUpdateClipLayer(selectedObject.id, layer.id, {
                            startFrame: Math.max(0, parseInt(e.target.value, 10) || 0),
                          })
                        }
                        className="font-mono-num h-7 rounded border border-[#2d3442] bg-[#1a1f28] px-1.5 text-[11px] text-[#e6e9ef]"
                      />
                    </label>
                    <label className="flex flex-col gap-0.5 text-[#8a93a5]">
                      <span>Length (f)</span>
                      <input
                        type="number"
                        min={1}
                        max={1200}
                        value={layer.durationFrames}
                        onChange={(e) =>
                          onUpdateClipLayer(selectedObject.id, layer.id, {
                            durationFrames: Math.max(1, parseInt(e.target.value, 10) || 1),
                          })
                        }
                        className="font-mono-num h-7 rounded border border-[#2d3442] bg-[#1a1f28] px-1.5 text-[11px] text-[#e6e9ef]"
                      />
                    </label>
                    <label className="flex flex-col gap-0.5 text-[#8a93a5]">
                      <span>Speed</span>
                      <input
                        type="number"
                        min={0.1}
                        max={4}
                        step={0.1}
                        value={layer.speed}
                        onChange={(e) =>
                          onUpdateClipLayer(selectedObject.id, layer.id, {
                            speed: Math.max(0.1, Math.min(4, parseFloat(e.target.value) || 1)),
                          })
                        }
                        className="font-mono-num h-7 rounded border border-[#2d3442] bg-[#1a1f28] px-1.5 text-[11px] text-[#e6e9ef]"
                      />
                    </label>
                    <label className="flex flex-col gap-0.5 text-[#8a93a5]">
                      <span>Fade In</span>
                      <input
                        type="number"
                        min={0}
                        max={60}
                        value={layer.blendInFrames}
                        onChange={(e) =>
                          onUpdateClipLayer(selectedObject.id, layer.id, {
                            blendInFrames: Math.max(0, parseInt(e.target.value, 10) || 0),
                          })
                        }
                        className="font-mono-num h-7 rounded border border-[#2d3442] bg-[#1a1f28] px-1.5 text-[11px] text-[#e6e9ef]"
                      />
                    </label>
                    <label className="flex flex-col gap-0.5 text-[#8a93a5]">
                      <span>Fade Out</span>
                      <input
                        type="number"
                        min={0}
                        max={60}
                        value={layer.blendOutFrames}
                        onChange={(e) =>
                          onUpdateClipLayer(selectedObject.id, layer.id, {
                            blendOutFrames: Math.max(0, parseInt(e.target.value, 10) || 0),
                          })
                        }
                        className="font-mono-num h-7 rounded border border-[#2d3442] bg-[#1a1f28] px-1.5 text-[11px] text-[#e6e9ef]"
                      />
                    </label>
                    <label className="flex flex-col gap-0.5 text-[#8a93a5]">
                      <span>Weight</span>
                      <input
                        type="number"
                        min={0}
                        max={1}
                        step={0.1}
                        value={layer.weight}
                        onChange={(e) =>
                          onUpdateClipLayer(selectedObject.id, layer.id, {
                            weight: Math.max(0, Math.min(1, parseFloat(e.target.value) || 0)),
                          })
                        }
                        className="font-mono-num h-7 rounded border border-[#2d3442] bg-[#1a1f28] px-1.5 text-[11px] text-[#e6e9ef]"
                      />
                    </label>
                  </div>
                </div>
              );
            })}

            <button
              type="button"
              onClick={() => onBakeLayersToKeyframes(selectedObject.id)}
              className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded bg-emerald-500/15 text-xs font-medium text-emerald-300 ring-1 ring-inset ring-emerald-500/40 hover:bg-emerald-500/25 md:h-8"
            >
              <Copy className="h-3.5 w-3.5" />
              <span>Bake Sequence to Keyframes</span>
            </button>
          </div>
        )}
      </section>

      {/* Save Current Keyframes as Reusable Custom Clip */}
      <section className="p-3">
        <h3 className="mb-1.5 text-xs font-semibold text-[#d7dce5]">Save as Custom Clip</h3>
        <div className="flex items-center gap-1.5">
          <input
            type="text"
            value={newClipName}
            onChange={(e) => setNewClipName(e.target.value)}
            placeholder="e.g. Hero Wave"
            aria-label="Custom animation clip name"
            className="h-8 min-w-0 flex-1 rounded border border-[#2f3644] bg-[#14171d] px-2 text-xs text-[#e6e9ef] placeholder-[#6c7587] outline-none focus:border-amber-500"
          />
          <button
            type="button"
            disabled={!hasTrackKeys}
            onClick={handleSaveCustom}
            className="inline-flex h-8 shrink-0 items-center gap-1 rounded bg-amber-500/15 px-2.5 text-xs font-medium text-amber-300 ring-1 ring-inset ring-amber-500/40 hover:bg-amber-500/25 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Save className="h-3.5 w-3.5" />
            <span>Save</span>
          </button>
        </div>
        {!hasTrackKeys && (
          <p className="mt-1.5 text-[10px] text-[#7c8596]">
            Add keyframes on the timeline (or bake a sequence) to save a reusable clip.
          </p>
        )}
      </section>
    </div>
  );
}
