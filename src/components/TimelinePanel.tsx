import { useCallback, useMemo, useRef } from 'react';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Diamond,
  Pause,
  Play,
  Repeat,
  SkipBack,
  Trash2,
  VolumeX,
} from 'lucide-react';
import {
  AnimationClipAsset,
  AnimationTrack,
  InterpolationMode,
  SceneObjectData,
  TimelineConfig,
} from '../types/studio';
import { getAllClips } from '../engine/animationLibrary';
import { isLayerCoveringFrame } from '../engine/clipBlender';

interface TimelinePanelProps {
  objects: SceneObjectData[];
  tracks: Record<string, AnimationTrack>;
  selectedId: string | null;
  timeline: TimelineConfig;
  currentFrame: number;
  isPlaying: boolean;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  onSelectObject: (id: string) => void;
  onPlayPause: () => void;
  onSeekFrame: (frame: number) => void;
  onUpdateTimeline: (patch: Partial<TimelineConfig>) => void;
  onAddKeyframe: () => void;
  onRemoveKeyframe: () => void;
  onMoveKeyframe?: (objectId: string, fromFrame: number, toFrame: number) => void;
  hasKeyAtCurrentFrame: boolean;
  activeInterpolation: InterpolationMode;
  onChangeInterpolation: (mode: InterpolationMode) => void;
  hideCollapseToggle?: boolean;
  selectedBoneName?: string | null;
  customClips?: AnimationClipAsset[];
}

export function TimelinePanel({
  objects,
  tracks,
  selectedId,
  timeline,
  currentFrame,
  isPlaying,
  collapsed,
  onToggleCollapsed,
  onSelectObject,
  onPlayPause,
  onSeekFrame,
  onUpdateTimeline,
  onAddKeyframe,
  onRemoveKeyframe,
  onMoveKeyframe,
  hasKeyAtCurrentFrame,
  activeInterpolation,
  onChangeInterpolation,
  hideCollapseToggle = false,
  selectedBoneName = null,
  customClips = [],
}: TimelinePanelProps) {
  const allClips = useMemo(() => getAllClips(customClips), [customClips]);
  const scrubberRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);
  const dragKeyframeRef = useRef<{
    objectId: string;
    fromFrame: number;
    startX: number;
    moved: boolean;
  } | null>(null);

  const duration = Math.max(1, timeline.duration);
  const roundedFrame = Math.round(currentFrame);
  const playheadPct = Math.max(0, Math.min(100, (currentFrame / duration) * 100));

  const seekFromClientX = useCallback(
    (clientX: number) => {
      const el = scrubberRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0) return;
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      onSeekFrame(Math.round(ratio * duration));
    },
    [duration, onSeekFrame],
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    draggingRef.current = true;
    seekFromClientX(e.clientX);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    seekFromClientX(e.clientX);
  };

  const handlePointerUp = () => {
    draggingRef.current = false;
  };

  const ticks = useMemo(() => {
    const step =
      duration <= 40 ? 5 : duration <= 120 ? 10 : duration <= 240 ? 20 : 30;
    const result: number[] = [];
    for (let f = 0; f <= duration; f += step) {
      result.push(f);
    }
    if (result[result.length - 1] !== duration) {
      result.push(duration);
    }
    return result;
  }, [duration]);

  const timeSeconds = (roundedFrame / Math.max(1, timeline.fps)).toFixed(2);

  return (
    <section
      aria-label="Animation Timeline"
      className="flex h-full min-h-0 flex-col border-t border-[#2c313d] bg-[#181b22]"
    >
      {/* Transport Toolbar */}
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 overflow-x-auto border-b border-[#282d39] px-2.5 sm:px-3">
        {/* Left: Playback Buttons */}
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => onSeekFrame(0)}
            title="Jump to frame 0"
            aria-label="Jump to start"
            className="inline-flex h-8 w-8 items-center justify-center rounded text-[#bfc6d4] hover:bg-[#252a35] hover:text-white"
          >
            <SkipBack className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={() => onSeekFrame(Math.max(0, roundedFrame - 1))}
            title="Previous frame"
            aria-label="Previous frame"
            className="inline-flex h-8 w-8 items-center justify-center rounded text-[#bfc6d4] hover:bg-[#252a35] hover:text-white"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={onPlayPause}
            title={isPlaying ? 'Pause (Space)' : 'Play (Space)'}
            aria-label={isPlaying ? 'Pause animation' : 'Play animation'}
            className={`inline-flex h-8 w-9 items-center justify-center rounded transition-colors ${
              isPlaying
                ? 'bg-amber-500 text-[#15171c] hover:bg-amber-400'
                : 'bg-[#2a303d] text-[#f0f2f6] hover:bg-amber-500 hover:text-[#15171c]'
            }`}
          >
            {isPlaying ? (
              <Pause className="h-3.5 w-3.5 fill-current" />
            ) : (
              <Play className="h-3.5 w-3.5 fill-current" />
            )}
          </button>

          <button
            type="button"
            onClick={() => onSeekFrame(Math.min(duration, roundedFrame + 1))}
            title="Next frame"
            aria-label="Next frame"
            className="inline-flex h-8 w-8 items-center justify-center rounded text-[#bfc6d4] hover:bg-[#252a35] hover:text-white"
          >
            <ChevronRight className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={() => onUpdateTimeline({ loop: !timeline.loop })}
            title={timeline.loop ? 'Loop playback enabled' : 'Loop playback disabled'}
            aria-label="Toggle loop playback"
            aria-pressed={timeline.loop}
            className={`inline-flex h-8 w-8 items-center justify-center rounded transition-colors ${
              timeline.loop
                ? 'bg-[#29303e] text-amber-400'
                : 'text-[#848d9e] hover:bg-[#252a35] hover:text-[#d8dce4]'
            }`}
          >
            <Repeat className="h-3.5 w-3.5" />
          </button>

          <span aria-hidden="true" className="mx-1 h-5 w-px bg-[#2c313d]" />

          {/* Current Frame Readout */}
          <div className="flex items-center gap-1.5">
            <label htmlFor="ocs-current-frame" className="sr-only">
              Current frame
            </label>
            <input
              id="ocs-current-frame"
              type="number"
              min={0}
              max={duration}
              value={roundedFrame}
              onChange={(e) => {
                const v = parseInt(e.target.value, 10);
                if (!Number.isNaN(v)) {
                  onSeekFrame(Math.max(0, Math.min(duration, v)));
                }
              }}
              className="font-mono-num h-7 w-12 rounded border border-[#2f3644] bg-[#13161b] px-1.5 text-center text-xs font-medium text-amber-300 outline-none focus:border-amber-500"
            />
            <span className="font-mono-num whitespace-nowrap text-[11px] text-[#8c95a6]">
              / {duration}f · {timeSeconds}s
            </span>
          </div>
        </div>

        {/* Center/Right: Keyframe + Interpolation + FPS + Duration */}
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            disabled={!selectedId}
            onClick={onAddKeyframe}
            title="Add or update keyframe for selected object (K)"
            className="inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded bg-amber-500/15 px-2.5 text-[11px] font-medium text-amber-300 ring-1 ring-inset ring-amber-500/40 transition-colors hover:bg-amber-500/25 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Diamond className="h-3 w-3 fill-amber-400 text-amber-400" />
            <span>
              {selectedBoneName
                ? hasKeyAtCurrentFrame
                  ? 'Update Bone'
                  : 'Key Bone'
                : hasKeyAtCurrentFrame
                  ? 'Update Key'
                  : 'Add Keyframe'}
            </span>
          </button>

          {hasKeyAtCurrentFrame && (
            <button
              type="button"
              onClick={onRemoveKeyframe}
              title="Delete keyframe at current frame"
              aria-label="Delete keyframe"
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded border border-[#323947] text-[#a7b0c0] hover:border-rose-500/60 hover:text-rose-300"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}

          <select
            aria-label="Keyframe interpolation mode"
            value={activeInterpolation}
            onChange={(e) => onChangeInterpolation(e.target.value as InterpolationMode)}
            className="h-7 rounded border border-[#2f3644] bg-[#13161b] px-1.5 text-[11px] text-[#d7dce5] outline-none focus:border-amber-500"
          >
            <option value="smooth">Smooth</option>
            <option value="linear">Linear</option>
            <option value="step">Step</option>
          </select>

          <div className="flex shrink-0 items-center gap-1">
            <span className="text-[11px] text-[#8c95a6]">FPS</span>
            <select
              aria-label="Frames per second"
              value={timeline.fps}
              onChange={(e) => onUpdateTimeline({ fps: Number(e.target.value) })}
              className="font-mono-num h-7 rounded border border-[#2f3644] bg-[#13161b] px-1.5 text-[11px] text-[#e2e6ee] outline-none focus:border-amber-500"
            >
              <option value={12}>12</option>
              <option value={24}>24</option>
              <option value={30}>30</option>
              <option value={60}>60</option>
            </select>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <span className="text-[11px] text-[#8c95a6]">Len</span>
            <input
              type="number"
              inputMode="numeric"
              aria-label="Timeline duration in frames"
              min={10}
              max={1200}
              value={timeline.duration}
              onChange={(e) => {
                const v = parseInt(e.target.value, 10);
                if (!Number.isNaN(v)) {
                  onUpdateTimeline({ duration: Math.max(10, Math.min(1200, v)) });
                }
              }}
              className="font-mono-num h-7 w-14 rounded border border-[#2f3644] bg-[#13161b] px-1.5 text-center text-[11px] text-[#e2e6ee] outline-none focus:border-amber-500"
            />
          </div>

          {!hideCollapseToggle && (
            <button
              type="button"
              onClick={onToggleCollapsed}
              title={collapsed ? 'Expand timeline' : 'Collapse timeline'}
              aria-label={collapsed ? 'Expand timeline' : 'Collapse timeline'}
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-[#8f97a8] hover:bg-[#252a35] hover:text-white"
            >
              {collapsed ? (
                <ChevronUp className="h-4 w-4" />
              ) : (
                <ChevronDown className="h-4 w-4" />
              )}
            </button>
          )}
        </div>
      </div>

      {/* Multi-Track Keyframe Area */}
      {!collapsed && (
        <div className="studio-scroll relative flex flex-1 min-h-0 overflow-y-auto">
          {/* Left Labels Column */}
          <div className="w-28 shrink-0 border-r border-[#2c313d] bg-[#1b1f27] sm:w-40">
            <div className="flex h-6 items-center border-b border-[#272c38] px-2.5 text-[10px] font-medium text-[#7e8799]">
              Tracks
            </div>
            {objects.map((obj) => {
              const isSelected = obj.id === selectedId;
              const objTrack = tracks[obj.id];
              const kfCount = objTrack?.keyframes.length ?? 0;
              const hasFaceSub =
                isSelected &&
                (Boolean(obj.phonemeTrack?.length) ||
                  Boolean(objTrack?.keyframes.some((k) => k.eyePose || k.mouthPose || k.facePose)));
              return (
                <div key={obj.id}>
                  <button
                    type="button"
                    onClick={() => onSelectObject(obj.id)}
                    className={`flex h-8 w-full items-center justify-between gap-1 border-b border-[#232833] px-2.5 text-left text-[11px] transition-colors ${
                      isSelected
                        ? 'bg-amber-500/15 font-medium text-amber-200'
                        : 'text-[#bcc3d0] hover:bg-[#232833]'
                    }`}
                  >
                    <span className="truncate">{obj.name}</span>
                    <span className="flex shrink-0 items-center gap-1">
                      {objTrack?.muted && kfCount > 0 && (
                        <VolumeX
                          className="h-3 w-3 text-amber-400/80"
                          aria-label="Manual track muted"
                        />
                      )}
                      {kfCount > 0 && (
                        <span
                          className={`font-mono-num text-[10px] ${
                            objTrack?.muted ? 'text-[#6c7587] line-through' : 'text-[#8d96a8]'
                          }`}
                        >
                          {kfCount}
                        </span>
                      )}
                    </span>
                  </button>
                  {hasFaceSub && (
                    <>
                      <div className="flex h-6 items-center border-b border-[#202530] bg-[#161a22] pl-5 pr-2 text-[10px] text-cyan-300/90">
                        Eyes / Brows
                      </div>
                      <div className="flex h-6 items-center border-b border-[#202530] bg-[#161a22] pl-5 pr-2 text-[10px] text-rose-300/90">
                        Mouth / Jaw
                      </div>
                      <div className="flex h-6 items-center border-b border-[#202530] bg-[#161a22] pl-5 pr-2 text-[10px] text-amber-300/90">
                        Phonemes
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>

          {/* Right Scrubber & Diamond Lanes */}
          <div className="relative min-w-0 flex-1 bg-[#14171d] px-3">
            <div
              ref={scrubberRef}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              className="relative h-full min-h-[100px] cursor-ew-resize select-none"
              style={{ touchAction: 'none' }}
            >
              {/* Ruler Row */}
              <div className="relative h-6 border-b border-[#272c38]">
                {ticks.map((f) => {
                  const pct = (f / duration) * 100;
                  return (
                    <div
                      key={f}
                      className="pointer-events-none absolute top-0 flex h-full -translate-x-1/2 flex-col items-center justify-end"
                      style={{ left: `${pct}%` }}
                    >
                      <span className="font-mono-num text-[10px] text-[#7c8596]">{f}</span>
                      <span className="h-1.5 w-px bg-[#3b4252]" />
                    </div>
                  );
                })}
              </div>

              {/* Subtle Vertical Guide Lines */}
              <div className="pointer-events-none absolute inset-x-0 bottom-0 top-6">
                {ticks.map((f) => (
                  <div
                    key={f}
                    className="absolute bottom-0 top-0 w-px bg-[#1f242f]"
                    style={{ left: `${(f / duration) * 100}%` }}
                  />
                ))}
              </div>

              {/* Track Lanes */}
              <div className="relative">
                {objects.map((obj) => {
                  const isSelected = obj.id === selectedId;
                  const track = tracks[obj.id];
                  const hasFaceSub =
                    isSelected &&
                    (Boolean(obj.phonemeTrack?.length) ||
                      Boolean(track?.keyframes.some((k) => k.eyePose || k.mouthPose || k.facePose)));
                  const activeLayers = (obj.clipLayers ?? []).filter((l) => !l.muted && l.weight > 0);
                  // Assign compact vertical rows so overlapping clips never hide one another
                  const laneEndByRow: number[] = [];
                  const layerRowMap = new Map<string, number>();
                  const sortedLayers = [...activeLayers].sort((a, b) => a.startFrame - b.startFrame);
                  for (const l of sortedLayers) {
                    const end = l.startFrame + Math.max(1, l.durationFrames);
                    let row = laneEndByRow.findIndex((rEnd) => rEnd <= l.startFrame);
                    if (row === -1) {
                      row = laneEndByRow.length;
                      laneEndByRow.push(end);
                    } else {
                      laneEndByRow[row] = end;
                    }
                    layerRowMap.set(l.id, row);
                  }
                  const hasOverlaps = laneEndByRow.length > 1;
                  const overlapRegions: Array<{ start: number; end: number }> = [];
                  for (let i = 0; i < sortedLayers.length; i++) {
                    const aStart = sortedLayers[i].startFrame;
                    const aEnd = aStart + Math.max(1, sortedLayers[i].durationFrames);
                    for (let j = i + 1; j < sortedLayers.length; j++) {
                      const bStart = sortedLayers[j].startFrame;
                      const bEnd = bStart + Math.max(1, sortedLayers[j].durationFrames);
                      if (bStart >= aEnd) break;
                      overlapRegions.push({ start: Math.max(aStart, bStart), end: Math.min(aEnd, bEnd) });
                    }
                  }
                  return (
                    <div key={obj.id}>
                      <div
                        className={`relative h-8 border-b border-[#222731] ${
                          isSelected ? 'bg-amber-500/[0.06]' : ''
                        }`}
                      >
                        {/* Overlap highlight bands for intentional crossfade zones */}
                        {overlapRegions.map((ov, idx) => {
                          const leftPct = Math.max(0, Math.min(100, (ov.start / duration) * 100));
                          const rightPct = Math.max(leftPct, Math.min(100, (ov.end / duration) * 100));
                          const widthPct = rightPct - leftPct;
                          if (widthPct <= 0.15) return null;
                          return (
                            <div
                              key={`ov_${idx}`}
                              title={`Crossfade overlap (${ov.start}f–${ov.end}f)`}
                              style={{
                                left: `${leftPct}%`,
                                width: `${widthPct}%`,
                                background:
                                  'repeating-linear-gradient(45deg, rgba(245,158,11,0.22) 0px, rgba(245,158,11,0.22) 3px, rgba(14,165,233,0.16) 3px, rgba(14,165,233,0.16) 6px)',
                              }}
                              className="pointer-events-none absolute inset-y-0 border-x border-amber-400/50"
                            />
                          );
                        })}
                        {/* Blended Clip Layer Bars */}
                        {activeLayers.map((layer) => {
                          const leftPct = Math.max(0, Math.min(100, (layer.startFrame / duration) * 100));
                          const endFrame = layer.startFrame + Math.max(1, layer.durationFrames);
                          const rightPct = Math.max(
                            leftPct,
                            Math.min(100, (endFrame / duration) * 100),
                          );
                          const widthPct = rightPct - leftPct;
                          if (widthPct <= 0.2) return null;
                          const clipName =
                            allClips.find((c) => c.id === layer.clipId)?.name ?? 'Clip';
                          const row = layerRowMap.get(layer.id) ?? 0;
                          const isStacked = hasOverlaps;
                          const isAltRow = row % 2 === 1;
                          const fadeInPct = Math.min(
                            50,
                            (layer.blendInFrames / Math.max(1, layer.durationFrames)) * 100,
                          );
                          const fadeOutPct = Math.min(
                            50,
                            (layer.blendOutFrames / Math.max(1, layer.durationFrames)) * 100,
                          );
                          const isOverlappingThis = overlapRegions.some(
                            (ov) => ov.start < endFrame && ov.end > layer.startFrame,
                          );
                          const baseRgb = isAltRow ? '168,85,247' : '14,165,233';
                          return (
                            <div
                              key={layer.id}
                              title={`${clipName} (${layer.startFrame}f–${endFrame}f, ${layer.loop ? 'Loop' : 'Once'})${isOverlappingThis ? ' · Overlapping blend' : ''}`}
                              style={{
                                left: `${leftPct}%`,
                                width: `${widthPct}%`,
                                background:
                                  fadeInPct > 0 || fadeOutPct > 0
                                    ? `linear-gradient(90deg, rgba(${baseRgb},0.08) 0%, rgba(${baseRgb},0.26) ${fadeInPct}%, rgba(${baseRgb},0.26) ${100 - fadeOutPct}%, rgba(${baseRgb},0.08) 100%)`
                                    : `rgba(${baseRgb},0.22)`,
                              }}
                              className={`pointer-events-none absolute flex items-center overflow-hidden rounded border px-1 ${
                                isStacked
                                  ? isAltRow
                                    ? 'bottom-0.5 h-[13px] border-purple-400/60'
                                    : 'top-0.5 h-[13px] border-sky-400/60'
                                  : 'inset-y-1 border-sky-400/45'
                              }`}
                            >
                              <span
                                className={`truncate font-medium ${
                                  isStacked ? 'text-[8px] leading-none' : 'text-[9px]'
                                } ${isAltRow ? 'text-purple-100/95' : 'text-sky-200/95'}`}
                              >
                                {clipName}
                              </span>
                            </div>
                          );
                        })}
                        {track?.keyframes
                          .filter((kf) => kf.frame <= duration)
                          .map((kf) => {
                            const pct = Math.max(0, Math.min(100, (kf.frame / duration) * 100));
                            const isAtPlayhead = kf.frame === roundedFrame && isSelected;
                            const isTrackMuted = Boolean(track.muted);
                            const hasBones = Boolean(
                              (kf.bonePoses && Object.keys(kf.bonePoses).length > 0) ||
                                (kf.rigPose && Object.keys(kf.rigPose).length > 0),
                            );
                            const hasFace = Boolean(kf.facePose || kf.eyePose || kf.mouthPose);
                            const boneCount = kf.bonePoses
                              ? Object.keys(kf.bonePoses).length
                              : kf.rigPose
                                ? Object.keys(kf.rigPose).length
                                : 0;
                            const kfBoneNames = kf.bonePoses ? Object.keys(kf.bonePoses) : [];
                            const overriddenByKf =
                              !isTrackMuted &&
                              hasBones &&
                              activeLayers.some((l) => isLayerCoveringFrame(l, kf.frame, duration));
                            const overrideLabel = overriddenByKf
                              ? ` · Overrides clip (${kfBoneNames.slice(0, 3).join(', ')}${kfBoneNames.length > 3 ? '…' : ''})`
                              : '';
                            return (
                              <button
                                key={kf.frame}
                                type="button"
                                title={`${obj.name} · Frame ${kf.frame} (${kf.interpolation})${isTrackMuted ? ' · Muted' : ''}${hasBones ? ` · ${boneCount} bone${boneCount === 1 ? '' : 's'}` : ''}${overrideLabel}${hasFace ? ' · face' : ''}${kf.expressionName ? ` (${kf.expressionName})` : ''}${onMoveKeyframe ? ' · Drag to move' : ''}`}
                                aria-label={`Jump to keyframe at frame ${kf.frame}`}
                                onPointerDown={(e) => {
                                  e.stopPropagation();
                                  if (!onMoveKeyframe) return;
                                  e.currentTarget.setPointerCapture(e.pointerId);
                                  dragKeyframeRef.current = {
                                    objectId: obj.id,
                                    fromFrame: kf.frame,
                                    startX: e.clientX,
                                    moved: false,
                                  };
                                }}
                                onPointerMove={(e) => {
                                  const d = dragKeyframeRef.current;
                                  if (!d || d.objectId !== obj.id || d.fromFrame !== kf.frame) return;
                                  if (Math.abs(e.clientX - d.startX) > 4) {
                                    d.moved = true;
                                  }
                                }}
                                onPointerUp={(e) => {
                                  e.stopPropagation();
                                  const d = dragKeyframeRef.current;
                                  dragKeyframeRef.current = null;
                                  if (d && d.moved && onMoveKeyframe) {
                                    const el = scrubberRef.current;
                                    if (el) {
                                      const rect = el.getBoundingClientRect();
                                      if (rect.width > 0) {
                                        const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                                        const targetFrame = Math.round(ratio * duration);
                                        if (targetFrame !== d.fromFrame) {
                                          onMoveKeyframe(d.objectId, d.fromFrame, targetFrame);
                                          onSelectObject(obj.id);
                                          onSeekFrame(targetFrame);
                                          return;
                                        }
                                      }
                                    }
                                  }
                                  onSelectObject(obj.id);
                                  onSeekFrame(kf.frame);
                                }}
                                onPointerCancel={() => {
                                  dragKeyframeRef.current = null;
                                }}
                                style={{ left: `${pct}%` }}
                                className="group absolute top-1/2 z-10 flex h-8 w-8 -translate-x-1/2 -translate-y-1/2 cursor-grab items-center justify-center active:cursor-grabbing"
                              >
                                <span
                                  className={`h-3 w-3 rotate-45 border transition-transform group-hover:scale-125 ${
                                    isTrackMuted
                                      ? 'border-[#4a5263] bg-[#363d4b] opacity-55'
                                      : isAtPlayhead
                                        ? 'border-white bg-amber-300'
                                        : overriddenByKf
                                          ? 'border-amber-200 bg-rose-400 ring-1 ring-amber-400/80'
                                          : isSelected
                                            ? hasBones
                                              ? 'border-sky-200 bg-sky-400'
                                              : 'border-amber-200 bg-amber-500'
                                            : 'border-[#5a6375] bg-[#8f99ad]'
                                  }`}
                                />
                                {hasFace && (
                                  <span
                                    aria-hidden="true"
                                    className="absolute bottom-0.5 h-1 w-1 rounded-full bg-emerald-400"
                                  />
                                )}
                              </button>
                            );
                          })}
                      </div>

                      {hasFaceSub && (
                        <>
                          {/* Eyes / Brows Sub-Track */}
                          <div className="relative h-6 border-b border-[#202530] bg-[#161a22]">
                            {track?.keyframes
                              .filter((kf) => kf.frame <= duration && Boolean(kf.eyePose || kf.facePose))
                              .map((kf) => {
                                const pct = Math.max(0, Math.min(100, (kf.frame / duration) * 100));
                                const isExplicit = Boolean(kf.eyePose);
                                return (
                                  <button
                                    key={`eye_${kf.frame}`}
                                    type="button"
                                    title={`Eyes/Brows · Frame ${kf.frame}${isExplicit ? ' (eye key)' : ' (full face)'}`}
                                    aria-label={`Jump to eye keyframe at frame ${kf.frame}`}
                                    onPointerDown={(e) => e.stopPropagation()}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onSelectObject(obj.id);
                                      onSeekFrame(kf.frame);
                                    }}
                                    style={{ left: `${pct}%` }}
                                    className="group absolute top-1/2 z-10 flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center"
                                  >
                                    <span
                                      className={`h-2 w-2 rotate-45 border transition-transform group-hover:scale-125 ${
                                        isExplicit
                                          ? 'border-cyan-100 bg-cyan-400'
                                          : 'border-cyan-400/70 bg-cyan-500/40'
                                      }`}
                                    />
                                  </button>
                                );
                              })}
                          </div>

                          {/* Mouth / Jaw Sub-Track */}
                          <div className="relative h-6 border-b border-[#202530] bg-[#161a22]">
                            {track?.keyframes
                              .filter((kf) => kf.frame <= duration && Boolean(kf.mouthPose || kf.facePose))
                              .map((kf) => {
                                const pct = Math.max(0, Math.min(100, (kf.frame / duration) * 100));
                                const isExplicit = Boolean(kf.mouthPose);
                                return (
                                  <button
                                    key={`mouth_${kf.frame}`}
                                    type="button"
                                    title={`Mouth/Jaw · Frame ${kf.frame}${isExplicit ? ' (mouth key)' : ' (full face)'}`}
                                    aria-label={`Jump to mouth keyframe at frame ${kf.frame}`}
                                    onPointerDown={(e) => e.stopPropagation()}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onSelectObject(obj.id);
                                      onSeekFrame(kf.frame);
                                    }}
                                    style={{ left: `${pct}%` }}
                                    className="group absolute top-1/2 z-10 flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center"
                                  >
                                    <span
                                      className={`h-2 w-2 rotate-45 border transition-transform group-hover:scale-125 ${
                                        isExplicit
                                          ? 'border-rose-100 bg-rose-400'
                                          : 'border-rose-400/70 bg-rose-500/40'
                                      }`}
                                    />
                                  </button>
                                );
                              })}
                          </div>

                          {/* Phoneme Lip-Sync Sub-Track */}
                          <div className="relative h-6 border-b border-[#202530] bg-[#161a22]">
                            {(obj.phonemeTrack ?? [])
                              .filter((p) => p.frame <= duration)
                              .map((p) => {
                                const leftPct = Math.max(0, Math.min(100, (p.frame / duration) * 100));
                                const rightPct = Math.max(
                                  leftPct,
                                  Math.min(100, ((p.frame + Math.max(1, p.durationFrames)) / duration) * 100),
                                );
                                const widthPct = Math.max(1.2, rightPct - leftPct);
                                return (
                                  <button
                                    key={p.id}
                                    type="button"
                                    title={`Phoneme ${p.phoneme} (${p.frame}f–${p.frame + p.durationFrames}f, ${Math.round(p.intensity * 100)}%)`}
                                    onPointerDown={(e) => e.stopPropagation()}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onSelectObject(obj.id);
                                      onSeekFrame(p.frame);
                                    }}
                                    style={{
                                      left: `${leftPct}%`,
                                      width: `${widthPct}%`,
                                    }}
                                    className="absolute inset-y-0.5 flex items-center justify-center overflow-hidden rounded border border-amber-400/60 bg-amber-500/25 px-0.5 text-[9px] font-semibold text-amber-200 hover:bg-amber-500/40"
                                  >
                                    <span className="truncate">{p.phoneme}</span>
                                  </button>
                                );
                              })}
                          </div>
                        </>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Playhead Needle */}
              <div
                className="pointer-events-none absolute bottom-0 top-0 z-20 w-px bg-amber-400"
                style={{ left: `${playheadPct}%` }}
              >
                <div className="h-2.5 w-2.5 -translate-x-1/2 rounded-b-sm bg-amber-400" />
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
