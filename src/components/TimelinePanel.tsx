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
} from 'lucide-react';
import {
  AnimationTrack,
  InterpolationMode,
  SceneObjectData,
  TimelineConfig,
} from '../types/studio';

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
  hasKeyAtCurrentFrame: boolean;
  activeInterpolation: InterpolationMode;
  onChangeInterpolation: (mode: InterpolationMode) => void;
  hideCollapseToggle?: boolean;
  selectedBoneName?: string | null;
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
  hasKeyAtCurrentFrame,
  activeInterpolation,
  onChangeInterpolation,
  hideCollapseToggle = false,
  selectedBoneName = null,
}: TimelinePanelProps) {
  const scrubberRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);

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
              const kfCount = tracks[obj.id]?.keyframes.length ?? 0;
              return (
                <button
                  key={obj.id}
                  type="button"
                  onClick={() => onSelectObject(obj.id)}
                  className={`flex h-8 w-full items-center justify-between gap-1 border-b border-[#232833] px-2.5 text-left text-[11px] transition-colors ${
                    isSelected
                      ? 'bg-amber-500/15 font-medium text-amber-200'
                      : 'text-[#bcc3d0] hover:bg-[#232833]'
                  }`}
                >
                  <span className="truncate">{obj.name}</span>
                  {kfCount > 0 && (
                    <span className="font-mono-num shrink-0 text-[10px] text-[#8d96a8]">
                      {kfCount}
                    </span>
                  )}
                </button>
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
                  return (
                    <div
                      key={obj.id}
                      className={`relative h-8 border-b border-[#222731] ${
                        isSelected ? 'bg-amber-500/[0.06]' : ''
                      }`}
                    >
                      {track?.keyframes
                        .filter((kf) => kf.frame <= duration)
                        .map((kf) => {
                          const pct = Math.max(0, Math.min(100, (kf.frame / duration) * 100));
                          const isAtPlayhead = kf.frame === roundedFrame && isSelected;
                          const hasBones = Boolean(
                            (kf.bonePoses && Object.keys(kf.bonePoses).length > 0) ||
                              (kf.rigPose && Object.keys(kf.rigPose).length > 0),
                          );
                          const boneCount = kf.bonePoses
                            ? Object.keys(kf.bonePoses).length
                            : kf.rigPose
                              ? Object.keys(kf.rigPose).length
                              : 0;
                          return (
                            <button
                              key={kf.frame}
                              type="button"
                              title={`${obj.name} · Frame ${kf.frame} (${kf.interpolation})${hasBones ? ` · ${boneCount} bone${boneCount === 1 ? '' : 's'}` : ''}`}
                              aria-label={`Jump to keyframe at frame ${kf.frame}`}
                              onPointerDown={(e) => e.stopPropagation()}
                              onClick={(e) => {
                                e.stopPropagation();
                                onSelectObject(obj.id);
                                onSeekFrame(kf.frame);
                              }}
                              style={{ left: `${pct}%` }}
                              className="group absolute top-1/2 z-10 flex h-8 w-8 -translate-x-1/2 -translate-y-1/2 items-center justify-center"
                            >
                              <span
                                className={`h-3 w-3 rotate-45 border transition-transform group-hover:scale-125 ${
                                  isAtPlayhead
                                    ? 'border-white bg-amber-300'
                                    : isSelected
                                      ? hasBones
                                        ? 'border-sky-200 bg-sky-400'
                                        : 'border-amber-200 bg-amber-500'
                                      : 'border-[#5a6375] bg-[#8f99ad]'
                                }`}
                              />
                            </button>
                          );
                        })}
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
