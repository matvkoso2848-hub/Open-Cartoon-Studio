import {
  Bone,
  Crosshair,
  Globe,
  Grid3x3,
  Maximize2,
  MousePointer2,
  Move,
  RotateCw,
  X,
} from 'lucide-react';
import {
  ActiveRigGizmoTarget,
  CameraPreset,
  TransformMode,
  TransformSpace,
} from '../types/studio';
import { HUMANOID_IK_CHAINS } from '../engine/humanoidRig';

interface ViewportHUDProps {
  transformMode: TransformMode;
  onTransformModeChange: (mode: TransformMode) => void;
  transformSpace: TransformSpace;
  onToggleSpace: () => void;
  gridVisible: boolean;
  onToggleGrid: () => void;
  onCameraPreset: (preset: CameraPreset) => void;
  onFocusSelected: () => void;
  hasRig?: boolean;
  showSkeleton?: boolean;
  onToggleSkeleton?: () => void;
  selectedBoneName?: string | null;
  activeGizmoTarget?: ActiveRigGizmoTarget;
  onClearBone?: () => void;
}

const MODE_BUTTONS: {
  id: TransformMode;
  label: string;
  shortcut: string;
  icon: typeof Move;
}[] = [
  { id: 'select', label: 'Select', shortcut: 'Q', icon: MousePointer2 },
  { id: 'translate', label: 'Move', shortcut: 'W', icon: Move },
  { id: 'rotate', label: 'Rotate', shortcut: 'E', icon: RotateCw },
  { id: 'scale', label: 'Scale', shortcut: 'R', icon: Maximize2 },
];

const CAMERA_PRESETS: { id: CameraPreset; label: string }[] = [
  { id: 'perspective', label: 'Persp' },
  { id: 'front', label: 'Front' },
  { id: 'side', label: 'Side' },
  { id: 'top', label: 'Top' },
];

export function ViewportHUD({
  transformMode,
  onTransformModeChange,
  transformSpace,
  onToggleSpace,
  gridVisible,
  onToggleGrid,
  onCameraPreset,
  onFocusSelected,
  hasRig = false,
  showSkeleton = false,
  onToggleSkeleton,
  selectedBoneName = null,
  activeGizmoTarget,
  onClearBone,
}: ViewportHUDProps) {
  const activeChipLabel = selectedBoneName
    ? selectedBoneName
    : activeGizmoTarget?.kind === 'gazeTarget'
      ? 'Eye Gaze Target'
      : activeGizmoTarget?.kind === 'ikTarget'
        ? `${HUMANOID_IK_CHAINS[activeGizmoTarget.chainId].label} IK Target`
        : activeGizmoTarget?.kind === 'ikPole'
          ? `${HUMANOID_IK_CHAINS[activeGizmoTarget.chainId].label} IK Pole`
          : null;
  return (
    <>
      {/* Top-left compact gizmo tools (solid dark backing, no backdrop-blur over WebGL) */}
      <div className="pointer-events-auto absolute left-2.5 top-2.5 z-10 flex flex-wrap items-center gap-1 rounded-md border border-[#303644] bg-[#1a1d24]/92 p-1">
        {MODE_BUTTONS.map(({ id, label, shortcut, icon: Icon }) => {
          const active = transformMode === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => onTransformModeChange(id)}
              title={`${label} (${shortcut})`}
              aria-label={`${label} tool`}
              aria-pressed={active}
              className={`inline-flex h-8 w-8 items-center justify-center rounded transition-colors sm:h-7 sm:w-auto sm:gap-1 sm:px-2 ${
                active
                  ? 'bg-amber-500 text-[#15171c]'
                  : 'text-[#cfd4de] hover:bg-[#272c38] hover:text-white'
              }`}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden whitespace-nowrap text-[11px] font-medium xl:inline">
                {label}
              </span>
            </button>
          );
        })}

        <span aria-hidden="true" className="mx-0.5 h-5 w-px bg-[#2f3542]" />

        <button
          type="button"
          onClick={onToggleSpace}
          title={`Transform space: ${transformSpace} (click to toggle)`}
          aria-label="Toggle local or world transform space"
          className="inline-flex h-8 items-center gap-1 rounded px-2 text-[11px] font-medium text-[#cfd4de] transition-colors hover:bg-[#272c38] hover:text-white sm:h-7"
        >
          <Globe className="h-3.5 w-3.5 shrink-0 text-[#9aa3b5]" />
          <span className="hidden whitespace-nowrap capitalize sm:inline">{transformSpace}</span>
        </button>

        <button
          type="button"
          onClick={onFocusSelected}
          title="Focus selected object (F)"
          aria-label="Focus camera on selected object"
          className="inline-flex h-8 w-8 items-center justify-center rounded text-[#cfd4de] transition-colors hover:bg-[#272c38] hover:text-white sm:h-7 sm:w-7"
        >
          <Crosshair className="h-3.5 w-3.5" />
        </button>

        <button
          type="button"
          onClick={onToggleGrid}
          title={gridVisible ? 'Hide grid' : 'Show grid'}
          aria-label="Toggle ground grid"
          aria-pressed={gridVisible}
          className={`inline-flex h-8 w-8 items-center justify-center rounded transition-colors sm:h-7 sm:w-7 ${
            gridVisible
              ? 'bg-[#2a303d] text-amber-400'
              : 'text-[#8c94a5] hover:bg-[#272c38] hover:text-white'
          }`}
        >
          <Grid3x3 className="h-3.5 w-3.5" />
        </button>

        {hasRig && onToggleSkeleton && (
          <button
            type="button"
            onClick={onToggleSkeleton}
            title={showSkeleton ? 'Hide skeleton overlay' : 'Show skeleton overlay'}
            aria-label="Toggle skeleton overlay"
            aria-pressed={showSkeleton}
            className={`inline-flex h-8 items-center justify-center gap-1 rounded px-2 text-[11px] font-medium transition-colors sm:h-7 ${
              showSkeleton
                ? 'bg-sky-500/20 text-sky-300 ring-1 ring-inset ring-sky-500/40'
                : 'text-[#8c94a5] hover:bg-[#272c38] hover:text-white'
            }`}
          >
            <Bone className="h-3.5 w-3.5 shrink-0" />
            <span className="hidden whitespace-nowrap sm:inline">Bones</span>
          </button>
        )}
      </div>

      {/* Active Bone / IK Handle Selection Indicator */}
      {activeChipLabel && (
        <div className="pointer-events-auto absolute left-2.5 top-12 z-10 flex items-center gap-2 rounded-md border border-amber-500/45 bg-[#1a1d24]/95 px-2.5 py-1 text-[11px] text-amber-200 sm:top-12">
          <Bone className="h-3 w-3 shrink-0 text-amber-400" />
          <span className="font-medium">{activeChipLabel}</span>
          {onClearBone && (
            <button
              type="button"
              onClick={onClearBone}
              title="Back to object transform"
              className="inline-flex items-center gap-0.5 rounded bg-[#2a303d] px-1.5 py-0.5 text-[10px] font-medium text-[#d8dce4] hover:bg-[#384051]"
            >
              <X className="h-2.5 w-2.5" />
              <span>Object</span>
            </button>
          )}
        </div>
      )}

      {/* Top-right camera preset views (desktop / tablet) */}
      <div className="pointer-events-auto absolute right-2.5 top-2.5 z-10 hidden items-center gap-0.5 rounded-md border border-[#303644] bg-[#1a1d24]/92 p-1 sm:flex">
        {CAMERA_PRESETS.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            onClick={() => onCameraPreset(id)}
            title={`${label} camera view`}
            className="h-7 whitespace-nowrap rounded px-2 text-[11px] font-medium text-[#c5cbd6] transition-colors hover:bg-[#272c38] hover:text-white"
          >
            {label}
          </button>
        ))}
      </div>

      {/* Bottom-center compact camera preset bar on portrait phones */}
      <div className="pointer-events-auto absolute bottom-2 left-1/2 z-10 flex -translate-x-1/2 items-center gap-0.5 rounded-md border border-[#303644] bg-[#1a1d24]/92 p-1 sm:hidden">
        {CAMERA_PRESETS.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            onClick={() => onCameraPreset(id)}
            className="h-8 whitespace-nowrap rounded px-2.5 text-[11px] font-medium text-[#c5cbd6] active:bg-[#2d3341] active:text-white"
          >
            {label}
          </button>
        ))}
      </div>

      {/* Quiet bottom-left control hint */}
      <div className="pointer-events-none absolute bottom-2 left-2.5 z-10 hidden items-center gap-2 rounded bg-[#14171d]/80 px-2 py-1 text-[11px] text-[#98a1b2] md:flex">
        <span>Drag: Orbit</span>
        <span aria-hidden="true">·</span>
        <span>Right-drag: Pan</span>
        <span aria-hidden="true">·</span>
        <span>Scroll: Zoom</span>
        <span aria-hidden="true">·</span>
        <span>Space: Play</span>
      </div>
    </>
  );
}
