import { useMemo, useState } from 'react';
import {
  Blend,
  Copy,
  Film,
  Layers,
  Pause,
  Play,
  Plus,
  Repeat,
  Save,
  Search,
  Square,
  Trash2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  AnimationClipAsset,
  AnimationClipInstance,
  AnimationTrack,
  EmbeddedClipInfo,
  EmbeddedPlaybackState,
  SceneObjectData,
  isOriginalSampleWaveTrack,
} from '../types/studio';
import { getAllClips } from '../engine/animationLibrary';

export type ClipAddMode = 'after' | 'playhead' | 'blend';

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
  // Embedded GLB/GLTF animation controls (independent from procedural presets & global timeline)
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

const SPEED_PRESETS = [0.25, 0.5, 1, 1.5, 2];

function formatDurationSec(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0.00s';
  if (seconds >= 60) {
    const mins = Math.floor(seconds / 60);
    const rem = seconds - mins * 60;
    return `${mins}m ${rem.toFixed(1)}s`;
  }
  return `${seconds.toFixed(2)}s`;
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
}: AnimationPanelProps) {
  const [newClipName, setNewClipName] = useState('');
  const [clipSearch, setClipSearch] = useState('');
  const allClips = useMemo(() => getAllClips(customClips), [customClips]);
  const layers = selectedObject.clipLayers ?? [];
  const hasTrackKeys = Boolean(track && track.keyframes.length > 0);
  const trackMuted = Boolean(track?.muted);
  const isLegacySampleWave = useMemo(() => isOriginalSampleWaveTrack(track), [track]);
  const roundedFrame = Math.round(currentFrame);

  const resolvedEmbeddedClips = useMemo<EmbeddedClipInfo[]>(() => {
    if (selectedObject.kind !== 'gltf') return [];
    if (embeddedClips && embeddedClips.length > 0) return embeddedClips;
    if (
      selectedObject.modelMeta?.embeddedClipInfos &&
      selectedObject.modelMeta.embeddedClipInfos.length > 0
    ) {
      return selectedObject.modelMeta.embeddedClipInfos;
    }
    return (selectedObject.modelMeta?.embeddedAnimations ?? []).map((name) => ({
      name,
      duration: 0,
    }));
  }, [selectedObject, embeddedClips]);

  const filteredEmbeddedClips = useMemo(() => {
    const q = clipSearch.trim().toLowerCase();
    if (!q) return resolvedEmbeddedClips;
    return resolvedEmbeddedClips.filter((c) => c.name.toLowerCase().includes(q));
  }, [resolvedEmbeddedClips, clipSearch]);

  if (selectedObject.kind === 'gltf') {
    const activeClipName =
      embeddedPlayback?.clipName ??
      selectedObject.activeClipName ??
      resolvedEmbeddedClips[0]?.name ??
      null;
    const activeClipInfo =
      resolvedEmbeddedClips.find((c) => c.name === activeClipName) ?? null;
    const status =
      embeddedPlayback?.status ??
      (selectedObject.playEmbeddedClip && activeClipName ? 'playing' : 'stopped');
    const durationSec = Math.max(
      0,
      embeddedPlayback?.durationSec ?? activeClipInfo?.duration ?? 0,
    );
    const currentTimeSec = Math.min(
      durationSec > 0 ? durationSec : Number.POSITIVE_INFINITY,
      Math.max(0, embeddedPlayback?.timeSec ?? 0),
    );
    const speed = embeddedPlayback?.speed ?? selectedObject.embeddedClipSpeed ?? 1;
    const loop = embeddedPlayback?.loop ?? selectedObject.embeddedClipLoop ?? true;
    const hasManualPose =
      status === 'stopped' &&
      Boolean(selectedObject.bonePoses && Object.keys(selectedObject.bonePoses).length > 0);

    const statusLabel =
      status === 'playing'
        ? 'Playing'
        : status === 'paused'
          ? 'Paused'
          : hasManualPose
            ? 'Manual Pose'
            : 'Stopped';
    const statusClass =
      status === 'playing'
        ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
        : status === 'paused'
          ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
          : hasManualPose
            ? 'border-sky-500/40 bg-sky-500/15 text-sky-300'
            : 'border-[#323947] bg-[#202530] text-[#9aa3b5]';

    if (resolvedEmbeddedClips.length === 0) {
      return (
        <div className="studio-scroll flex-1 overflow-y-auto p-4 text-xs">
          <div className="rounded-md border border-[#2f3644] bg-[#151820] p-3.5 text-[#a9b1c1]">
            <div className="mb-1.5 flex items-center gap-2 font-semibold text-[#e2e6ee]">
              <Film className="h-4 w-4 text-[#8d96a8]" />
              <span>No Embedded Animations</span>
            </div>
            <p className="leading-relaxed">
              This imported GLB/GLTF model does not contain any embedded animation clips. You can
              still pose its bones manually from the Rig tab.
            </p>
          </div>
        </div>
      );
    }

    return (
      <div className="studio-scroll flex-1 overflow-y-auto">
        {/* Active Embedded Clip & Playback State */}
        <section className="border-b border-[#2c313d] bg-[#171b23] p-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-[#e2e6ee]">
              <Film className="h-3.5 w-3.5 shrink-0 text-amber-400" />
              <span className="truncate">Embedded Animations</span>
            </div>
            <span
              className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-semibold ${statusClass}`}
            >
              {statusLabel}
            </span>
          </div>

          <div className="mb-2.5 rounded border border-[#2c3340] bg-[#13161c] p-2">
            <div className="mb-1 flex items-center justify-between gap-2 text-[11px]">
              <span className="truncate font-medium text-[#e6e9ef]">
                {activeClipName ?? 'No clip selected'}
              </span>
              <span className="font-mono-num shrink-0 text-[10px] text-[#96a0b2]">
                {formatDurationSec(currentTimeSec)} / {formatDurationSec(durationSec)}
              </span>
            </div>

            <input
              type="range"
              min={0}
              max={durationSec > 0 ? durationSec : 1}
              step={durationSec > 0 ? Math.min(0.01, durationSec / 200) : 0.01}
              disabled={durationSec <= 0}
              value={durationSec > 0 ? currentTimeSec : 0}
              onChange={(e) =>
                onSeekEmbeddedClip?.(selectedObject.id, parseFloat(e.target.value) || 0)
              }
              aria-label="Embedded clip playback time"
              className="h-2 w-full cursor-pointer accent-amber-400 disabled:cursor-not-allowed disabled:opacity-40"
            />
          </div>

          {/* Independent Transport Controls */}
          <div className="grid grid-cols-3 gap-1.5">
            <button
              type="button"
              onClick={() => onPlayEmbeddedClip?.(selectedObject.id, activeClipName)}
              disabled={status === 'playing'}
              className="inline-flex h-9 items-center justify-center gap-1 rounded bg-emerald-500/15 px-2 text-xs font-medium text-emerald-300 ring-1 ring-inset ring-emerald-500/40 hover:bg-emerald-500/25 disabled:cursor-default disabled:opacity-45 md:h-8"
            >
              <Play className="h-3.5 w-3.5" />
              <span>Play</span>
            </button>
            <button
              type="button"
              onClick={() => onPauseEmbeddedClip?.(selectedObject.id)}
              disabled={status !== 'playing'}
              className="inline-flex h-9 items-center justify-center gap-1 rounded bg-amber-500/15 px-2 text-xs font-medium text-amber-300 ring-1 ring-inset ring-amber-500/40 hover:bg-amber-500/25 disabled:cursor-default disabled:opacity-45 md:h-8"
            >
              <Pause className="h-3.5 w-3.5" />
              <span>Pause</span>
            </button>
            <button
              type="button"
              onClick={() => onStopEmbeddedClip?.(selectedObject.id)}
              disabled={status === 'stopped'}
              className="inline-flex h-9 items-center justify-center gap-1 rounded border border-[#343c4c] bg-[#1e232d] px-2 text-xs font-medium text-[#d4d9e3] hover:border-[#4b556b] hover:text-white disabled:cursor-default disabled:opacity-45 md:h-8"
            >
              <Square className="h-3 w-3" />
              <span>Stop</span>
            </button>
          </div>

          {/* Speed & Loop Controls */}
          <div className="mt-3 space-y-2 border-t border-[#282e39] pt-2.5">
            <div className="flex items-center justify-between text-[11px] text-[#96a0b2]">
              <span>Playback Speed</span>
              <span className="font-mono-num text-[#e6e9ef]">{speed.toFixed(2)}×</span>
            </div>
            <input
              type="range"
              min={0.1}
              max={3}
              step={0.05}
              value={speed}
              onChange={(e) =>
                onUpdateEmbeddedOptions?.(selectedObject.id, {
                  speed: parseFloat(e.target.value) || 1,
                })
              }
              aria-label="Embedded clip playback speed"
              className="h-2 w-full cursor-pointer accent-amber-400"
            />
            <div className="flex flex-wrap items-center gap-1">
              {SPEED_PRESETS.map((preset) => {
                const isActive = Math.abs(speed - preset) < 0.01;
                return (
                  <button
                    key={preset}
                    type="button"
                    onClick={() =>
                      onUpdateEmbeddedOptions?.(selectedObject.id, { speed: preset })
                    }
                    className={`font-mono-num h-7 rounded border px-2 text-[10px] font-medium transition-colors ${
                      isActive
                        ? 'border-amber-500/60 bg-amber-500/20 text-amber-300'
                        : 'border-[#2f3644] bg-[#14171d] text-[#a7b0c0] hover:text-white'
                    }`}
                  >
                    {preset}×
                  </button>
                );
              })}
              <button
                type="button"
                role="switch"
                aria-checked={loop}
                onClick={() =>
                  onUpdateEmbeddedOptions?.(selectedObject.id, { loop: !loop })
                }
                className={`ml-auto inline-flex h-7 items-center gap-1 rounded border px-2 text-[10px] font-medium transition-colors ${
                  loop
                    ? 'border-sky-500/50 bg-sky-500/20 text-sky-300'
                    : 'border-[#2f3644] bg-[#14171d] text-[#8d96a8] hover:text-white'
                }`}
              >
                <Repeat className="h-3 w-3" />
                <span>{loop ? 'Loop' : 'Once'}</span>
              </button>
            </div>
          </div>

          <p className="mt-2.5 text-[10px] leading-snug text-[#7c8596]">
            Plays independently of the global timeline. Editing a bone captures the current pose
            and switches to manual mode without resetting the skeleton.
          </p>
        </section>

        {/* Full Embedded Clip Browser */}
        <section className="p-3">
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-xs font-semibold text-[#d7dce5]">Available Clips</h3>
            <span className="font-mono-num text-[11px] text-[#8a93a5]">
              {filteredEmbeddedClips.length}
              {clipSearch.trim() ? ` / ${resolvedEmbeddedClips.length}` : ''}
            </span>
          </div>

          {resolvedEmbeddedClips.length > 8 && (
            <div className="relative mb-2">
              <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#6e7789]" />
              <input
                type="text"
                value={clipSearch}
                onChange={(e) => setClipSearch(e.target.value)}
                placeholder="Filter clips (e.g. Idle, Walk, Run)..."
                aria-label="Filter embedded animation clips"
                className="h-8 w-full rounded border border-[#2f3644] bg-[#14171d] pl-7 pr-2 text-xs text-[#e6e9ef] placeholder-[#6c7587] outline-none focus:border-amber-500"
              />
            </div>
          )}

          {filteredEmbeddedClips.length === 0 ? (
            <p className="rounded border border-dashed border-[#2f3644] px-3 py-3 text-center text-[11px] text-[#7c8596]">
              No clips match &ldquo;{clipSearch.trim()}&rdquo;.
            </p>
          ) : (
            <div className="space-y-1">
              {filteredEmbeddedClips.map((clip) => {
                const isSelected = clip.name === activeClipName;
                const isPlayingThis = isSelected && status === 'playing';
                const isPausedThis = isSelected && status === 'paused';
                return (
                  <button
                    key={clip.name}
                    type="button"
                    onClick={() => onPlayEmbeddedClip?.(selectedObject.id, clip.name)}
                    className={`flex min-h-9 w-full items-center justify-between gap-2 rounded border px-2.5 py-1.5 text-left transition-colors ${
                      isPlayingThis
                        ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200'
                        : isPausedThis
                          ? 'border-amber-500/50 bg-amber-500/15 text-amber-200'
                          : isSelected
                            ? 'border-[#4a5469] bg-[#1e232e] text-white'
                            : 'border-[#2c3340] bg-[#14171d] text-[#d3d8e2] hover:border-[#424b5e] hover:bg-[#1a1f28]'
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      {isPlayingThis ? (
                        <Play className="h-3 w-3 shrink-0 fill-current text-emerald-300" />
                      ) : isPausedThis ? (
                        <Pause className="h-3 w-3 shrink-0 text-amber-300" />
                      ) : (
                        <Film className="h-3 w-3 shrink-0 text-[#7d8699]" />
                      )}
                      <span className="truncate text-[11px] font-medium">{clip.name}</span>
                    </div>
                    <span className="font-mono-num shrink-0 text-[10px] text-[#8d96a8]">
                      {clip.duration > 0 ? formatDurationSec(clip.duration) : '—'}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </section>
      </div>
    );
  }

  if (selectedObject.kind !== 'humanoid') {
    return (
      <div className="studio-scroll flex-1 overflow-y-auto p-4 text-xs">
        <div className="rounded-md border border-[#2f3644] bg-[#151820] p-3.5 text-[#a9b1c1]">
          <div className="mb-1.5 flex items-center gap-2 font-semibold text-[#e2e6ee]">
            <Layers className="h-4 w-4 text-[#8d96a8]" />
            <span>Character Clips Unavailable</span>
          </div>
          <p className="leading-relaxed">
            Reusable character animations and blending apply to rigged characters. Select the
            Sample Humanoid or a rigged GLB/GLTF character to inspect animations.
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

              <div className="grid grid-cols-2 gap-1">
                <button
                  type="button"
                  onClick={() => onAddClipLayer(selectedObject.id, clip.id, 'after')}
                  title={
                    layers.length > 0
                      ? 'Place immediately after the latest clip with zero overlap'
                      : 'Add clip starting at frame 0'
                  }
                  className="inline-flex h-7 items-center justify-center gap-0.5 rounded bg-amber-500/15 px-1 text-[10px] font-medium text-amber-300 ring-1 ring-inset ring-amber-500/35 hover:bg-amber-500/25"
                >
                  <Plus className="h-3 w-3 shrink-0" />
                  <span className="truncate">Add After</span>
                </button>
                <button
                  type="button"
                  onClick={() => onAddClipLayer(selectedObject.id, clip.id, 'playhead')}
                  title={`Add clip at playhead (Frame ${roundedFrame})`}
                  aria-label={`Add ${clip.name} at playhead`}
                  className="inline-flex h-7 items-center justify-center rounded border border-[#323947] bg-[#1a1f28] px-1 text-[10px] font-medium text-[#cfd5e2] hover:border-[#4b556b] hover:text-white"
                >
                  <span className="truncate">Playhead</span>
                </button>
                <button
                  type="button"
                  disabled={layers.length === 0}
                  onClick={() => onAddClipLayer(selectedObject.id, clip.id, 'blend')}
                  title={
                    layers.length > 0
                      ? 'Overlap and crossfade with the latest clip (up to 8 frames)'
                      : 'Add a clip first before blending'
                  }
                  className="inline-flex h-7 items-center justify-center gap-0.5 rounded bg-sky-500/15 px-1 text-[10px] font-medium text-sky-300 ring-1 ring-inset ring-sky-500/35 hover:bg-sky-500/25 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Blend className="h-3 w-3 shrink-0" />
                  <span className="truncate">Blend</span>
                </button>
                <button
                  type="button"
                  onClick={() => onApplyClipAtCurrentFrame(selectedObject.id, clip.id)}
                  title={`Stamp clip pose at Frame ${roundedFrame}`}
                  className="inline-flex h-7 items-center justify-center rounded border border-[#323947] px-1 text-[10px] text-[#b7becb] hover:border-[#475166] hover:text-white"
                >
                  Pose
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Manual Keyframes Control & Legacy Sample Hint */}
      {hasTrackKeys && (
        <section className="border-b border-[#2c313d] bg-[#161a22] p-3">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-[#e2e6ee]">Manual Track</div>
              <div className="font-mono-num text-[10px] text-[#8a93a5]">
                {track!.keyframes.length} keyframe{track!.keyframes.length === 1 ? '' : 's'} ·{' '}
                {trackMuted ? 'Muted (clips unaffected)' : 'Active (overrides clip bones)'}
              </div>
            </div>
            {onToggleTrackMuted && (
              <button
                type="button"
                role="switch"
                aria-checked={trackMuted}
                onClick={() => onToggleTrackMuted(selectedObject.id)}
                className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded border px-2.5 text-[11px] font-medium transition-colors ${
                  trackMuted
                    ? 'border-amber-500/50 bg-amber-500/15 text-amber-300'
                    : 'border-[#343c4c] bg-[#1e232d] text-[#d4d9e3] hover:border-[#4b556b] hover:text-white'
                }`}
              >
                {trackMuted ? (
                  <>
                    <VolumeX className="h-3.5 w-3.5" />
                    <span>Unmute</span>
                  </>
                ) : (
                  <>
                    <Volume2 className="h-3.5 w-3.5" />
                    <span>Mute</span>
                  </>
                )}
              </button>
            )}
          </div>

          {isLegacySampleWave && (
            <div className="mt-2.5 rounded border border-amber-500/35 bg-amber-500/10 p-2 text-[10px] text-amber-100">
              <p className="mb-1.5 leading-snug text-amber-200">
                Original starter wave animation detected on this manual track. It will override clip
                layers unless muted or removed.
              </p>
              <div className="flex flex-wrap items-center gap-1.5">
                {onToggleTrackMuted && (
                  <button
                    type="button"
                    onClick={() => onToggleTrackMuted(selectedObject.id)}
                    className="h-7 rounded border border-amber-400/40 bg-[#1a1f28] px-2 font-medium text-amber-200 hover:bg-[#242b38]"
                  >
                    {trackMuted ? 'Unmute' : 'Mute'}
                  </button>
                )}
                {onConvertSampleTrackToClip && (
                  <button
                    type="button"
                    onClick={() => onConvertSampleTrackToClip(selectedObject.id)}
                    className="h-7 rounded border border-sky-400/40 bg-sky-500/15 px-2 font-medium text-sky-200 hover:bg-sky-500/25"
                  >
                    Convert to Clip
                  </button>
                )}
                {onRemoveSampleTrack && (
                  <button
                    type="button"
                    onClick={() => onRemoveSampleTrack(selectedObject.id)}
                    className="h-7 rounded border border-rose-400/40 bg-rose-500/15 px-2 font-medium text-rose-200 hover:bg-rose-500/25"
                  >
                    Remove
                  </button>
                )}
              </div>
            </div>
          )}
        </section>
      )}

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
            No clip layers yet. Use <strong>Add After</strong>, <strong>Playhead</strong>, or{' '}
            <strong>Blend</strong> above to sequence clips on the timeline.
          </p>
        ) : (
          <div className="space-y-2">
            {layers.map((layer) => {
              const clip = allClips.find((c) => c.id === layer.clipId);
              const safeSpeed = Math.max(0.1, layer.speed || 1);
              const cycleFrames = clip ? clip.durationFrames / safeSpeed : 0;
              const cycles = cycleFrames > 0 ? layer.durationFrames / cycleFrames : 0;
              const cycleRemainder = Math.abs(cycles - Math.round(cycles));
              const isPartialLoop = Boolean(layer.loop && clip && cycleRemainder > 0.02);
              const snappedFrames =
                cycleFrames > 0 ? Math.max(1, Math.round(Math.max(1, Math.round(cycles)) * cycleFrames)) : layer.durationFrames;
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
                    <div className="min-w-0">
                      <span className="block truncate text-[11px] font-medium text-[#e6e9ef]">
                        {clip?.name ?? layer.clipId}
                      </span>
                      <span className="font-mono-num text-[9px] text-[#7c8596]">
                        {layer.startFrame}f–{layer.startFrame + layer.durationFrames}f
                        {clip ? ` · 1 cycle = ${Number.isInteger(cycleFrames) ? cycleFrames : cycleFrames.toFixed(1)}f` : ''}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={layer.loop}
                        onClick={() =>
                          onUpdateClipLayer(selectedObject.id, layer.id, { loop: !layer.loop })
                        }
                        title={
                          layer.loop
                            ? 'Loop enabled — repeats within assigned range'
                            : 'Loop disabled — holds final pose for remainder'
                        }
                        className={`inline-flex h-6 items-center gap-0.5 rounded border px-1.5 text-[10px] font-medium transition-colors ${
                          layer.loop
                            ? 'border-sky-500/50 bg-sky-500/20 text-sky-300'
                            : 'border-[#2f3644] bg-[#1a1f28] text-[#8d96a8] hover:text-white'
                        }`}
                      >
                        <Repeat className="h-2.5 w-2.5" />
                        <span>{layer.loop ? 'Loop' : 'Once'}</span>
                      </button>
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
                  {isPartialLoop && (
                    <div className="mb-1.5 flex items-center justify-between gap-2 rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-1 text-[9px] text-amber-200">
                      <span>
                        Ends at {cycles.toFixed(2)} cycles (partial loop)
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateClipLayer(selectedObject.id, layer.id, {
                            durationFrames: snappedFrames,
                          })
                        }
                        className="font-mono-num shrink-0 rounded border border-amber-400/40 bg-[#1a1f28] px-1.5 py-0.5 font-medium text-amber-200 hover:bg-[#252d3a]"
                      >
                        Snap {snappedFrames}f
                      </button>
                    </div>
                  )}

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
