import { TimelineConfig } from '../types/studio';

export type ResolutionPresetId = '480p' | '720p' | '1080p' | 'custom';
export type ExportFrameRate = 24 | 25 | 30 | 60;
export type VideoContainerFormat = 'mp4' | 'webm';
export type VideoQualityPresetId = 'low' | 'medium' | 'high' | 'ultra';
export type ExportRangeMode = 'full' | 'custom';
export type ExportEngineMode = 'webcodecs-offline' | 'mediarecorder-realtime';

export const RESOLUTION_PRESETS: Record<
  Exclude<ResolutionPresetId, 'custom'>,
  { label: string; width: number; height: number; description: string }
> = {
  '480p': { label: '480p SD', width: 854, height: 480, description: 'Fast & low memory (best for quick previews)' },
  '720p': { label: '720p HD', width: 1280, height: 720, description: 'Balanced quality & speed (recommended on mobile)' },
  '1080p': { label: '1080p Full HD', width: 1920, height: 1080, description: 'Sharp desktop output (higher memory use)' },
};

export const EXPORT_FRAME_RATES: readonly ExportFrameRate[] = [24, 25, 30, 60];

export const QUALITY_PRESETS: Record<
  VideoQualityPresetId,
  { label: string; bppMultiplier: number; description: string }
> = {
  low: { label: 'Draft', bppMultiplier: 0.055, description: 'Smallest file, fast encode' },
  medium: { label: 'Standard', bppMultiplier: 0.1, description: 'Balanced size and clarity' },
  high: { label: 'High', bppMultiplier: 0.16, description: 'Crisp edges for sharing' },
  ultra: { label: 'Maximum', bppMultiplier: 0.26, description: 'Highest bitrate, larger file' },
};

export const MIN_EXPORT_WIDTH = 160;
export const MAX_EXPORT_WIDTH = 3840;
export const MIN_EXPORT_HEIGHT = 120;
export const MAX_EXPORT_HEIGHT = 2160;

/** Max pixel count recommended on mobile/Android browsers before warning. */
export const MOBILE_SAFE_MAX_PIXELS = 1280 * 720;

export interface VideoExportSettings {
  resolutionPreset: ResolutionPresetId;
  width: number;
  height: number;
  fps: ExportFrameRate;
  container: VideoContainerFormat;
  quality: VideoQualityPresetId;
  rangeMode: ExportRangeMode;
  startFrame: number;
  endFrame: number;
  includeGrid: boolean;
  includeSkeletons: boolean;
  /** Reserved for future audio track integration (project currently has no audio tracks). */
  audioTrack?: null;
}

export interface ExportValidationError {
  field: 'width' | 'height' | 'range' | 'fps';
  message: string;
}

export interface ResolvedCodecProfile {
  /** Requested container format by the user */
  requestedContainer: VideoContainerFormat;
  /** Actual container format that will be written (never lies) */
  container: VideoContainerFormat;
  /** File extension without leading dot */
  extension: 'mp4' | 'webm';
  /** Output MIME type */
  mimeType: string;
  /** Mediabunny codec identifier ('avc', 'vp9', 'vp8', 'av1') */
  mediabunnyCodec: 'avc' | 'vp9' | 'vp8' | 'av1' | 'mediarecorder';
  /** WebCodecs codec string or MediaRecorder mimeType */
  codecString: string;
  /** Human-readable codec label */
  codecLabel: string;
  /** Encoding execution mode */
  mode: ExportEngineMode;
  /** True when the selected codec/container differs from what was requested */
  isFallback: boolean;
  /** Optional explanation shown to user when falling back */
  fallbackReason?: string;
}

export interface ExportPlan {
  valid: boolean;
  errors: ExportValidationError[];
  width: number;
  height: number;
  fps: ExportFrameRate;
  startFrame: number;
  endFrame: number;
  projectFps: number;
  /** Number of rendered video frames (always >= 1 when valid) */
  totalFrames: number;
  /** Output video duration in seconds */
  durationSec: number;
  /** Duration of each frame in microseconds */
  frameDurationUs: number;
  /** Simplified human-readable aspect ratio (e.g. "16:9", "4:3", "1:1") */
  aspectRatioLabel: string;
  /** Numeric aspect ratio (width / height) */
  aspectRatio: number;
  /** Estimated video bitrate in bits/sec */
  estimatedBitrateBps: number;
  /** Estimated file size in bytes (approximate VBR) */
  estimatedBytes: number;
  /** True when resolution/frame-rate may strain mobile RAM/GPU */
  memoryWarning: string | null;
  /** Whether the project currently has usable audio tracks */
  hasAudio: boolean;
  /** Returns the exact project timeline frame for export frame index `i` (0..totalFrames-1). */
  timelineFrameForIndex: (index: number) => number;
  /** Returns the exact presentation timestamp in microseconds for export frame index `i`. */
  timestampUsForIndex: (index: number) => number;
}

export type ExportPhase =
  | 'idle'
  | 'probing'
  | 'preparing'
  | 'rendering'
  | 'finalizing'
  | 'done'
  | 'cancelled'
  | 'error';

export interface ExportProgress {
  phase: ExportPhase;
  currentFrame: number;
  totalFrames: number;
  percent: number;
  elapsedMs: number;
  etaMs: number | null;
  encodedBytes: number;
  message: string;
}

export interface ExportResult {
  blob: Blob;
  fileName: string;
  width: number;
  height: number;
  fps: ExportFrameRate;
  totalFrames: number;
  durationSec: number;
  byteSize: number;
  codec: ResolvedCodecProfile;
  elapsedMs: number;
  hasAudio: boolean;
}

export function createDefaultExportSettings(timeline: TimelineConfig): VideoExportSettings {
  return {
    resolutionPreset: '720p',
    width: RESOLUTION_PRESETS['720p'].width,
    height: RESOLUTION_PRESETS['720p'].height,
    fps: normalizeExportFps(timeline.fps),
    container: 'mp4',
    quality: 'medium',
    rangeMode: 'full',
    startFrame: 0,
    endFrame: Math.max(1, Math.round(timeline.duration)),
    includeGrid: false,
    includeSkeletons: false,
    audioTrack: null,
  };
}

export function normalizeExportFps(rawFps: number): ExportFrameRate {
  if (rawFps >= 50) return 60;
  if (rawFps >= 28) return 30;
  if (rawFps === 25) return 25;
  return 24;
}

function gcd(a: number, b: number): number {
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  while (y !== 0) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x || 1;
}

export function formatAspectRatio(width: number, height: number): string {
  if (width <= 0 || height <= 0) return '16:9';
  const ratio = width / height;
  if (Math.abs(ratio - 16 / 9) < 0.02) return '16:9';
  if (Math.abs(ratio - 9 / 16) < 0.02) return '9:16';
  if (Math.abs(ratio - 4 / 3) < 0.02) return '4:3';
  if (Math.abs(ratio - 3 / 4) < 0.02) return '3:4';
  if (Math.abs(ratio - 1) < 0.01) return '1:1';
  if (Math.abs(ratio - 21 / 9) < 0.03) return '21:9';
  const d = gcd(width, height);
  const rw = Math.round(width / d);
  const rh = Math.round(height / d);
  if (rw <= 32 && rh <= 32) return `${rw}:${rh}`;
  return `${ratio.toFixed(2)}:1`;
}

/** Ensures even dimensions required by H.264/YUV420 encoders. */
export function ensureEvenDimension(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  const clamped = Math.max(min, Math.min(max, Math.round(value)));
  return clamped % 2 === 0 ? clamped : Math.max(min, clamped - 1);
}

/** Computes target video bitrate tuned by resolution, FPS, quality preset, and codec efficiency. */
export function estimateVideoBitrateBps(
  width: number,
  height: number,
  fps: ExportFrameRate,
  quality: VideoQualityPresetId,
  codec: 'avc' | 'vp9' | 'vp8' | 'av1' | 'mediarecorder' = 'avc',
): number {
  const preset = QUALITY_PRESETS[quality];
  const pixels = Math.max(1, width * height);
  // Adjust slightly for codec efficiency relative to H.264
  const codecFactor =
    codec === 'av1' ? 0.65 : codec === 'vp9' ? 0.78 : codec === 'vp8' ? 1.15 : 1.0;
  // Slightly gentler scaling above 30fps since temporal redundancy increases
  const effectiveFps = fps > 30 ? 30 + (fps - 30) * 0.65 : fps;
  const raw = pixels * effectiveFps * preset.bppMultiplier * codecFactor;
  // Clamp to sensible bounds: 350 kbps .. 35 Mbps
  return Math.round(Math.max(350_000, Math.min(35_000_000, raw)));
}

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(bytes >= 100 * 1024 * 1024 ? 0 : 1)} MB`;
}

export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0s';
  const totalSec = Math.ceil(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return sec === 0 ? `${min}m` : `${min}m ${sec}s`;
}

export function sanitizeVideoFileName(projectName: string, extension: 'mp4' | 'webm'): string {
  const cleaned = projectName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  const base = cleaned || 'open-cartoon-studio';
  return `${base}.${extension}`;
}

export function validateAndPlanExport(
  settings: VideoExportSettings,
  timeline: TimelineConfig,
  options?: {
    isMobile?: boolean;
    codecForEstimate?: 'avc' | 'vp9' | 'vp8' | 'av1' | 'mediarecorder';
    hasAudio?: boolean;
  },
): ExportPlan {
  const errors: ExportValidationError[] = [];
  const projectFps = Math.max(1, timeline.fps || 24);
  const timelineDuration = Math.max(1, Math.round(timeline.duration || 1));

  // Validate dimensions
  if (
    !Number.isFinite(settings.width) ||
    settings.width < MIN_EXPORT_WIDTH ||
    settings.width > MAX_EXPORT_WIDTH
  ) {
    errors.push({
      field: 'width',
      message: `Width must be between ${MIN_EXPORT_WIDTH} and ${MAX_EXPORT_WIDTH} px.`,
    });
  } else if (Math.round(settings.width) % 2 !== 0) {
    errors.push({
      field: 'width',
      message: 'Width must be an even number for standard video encoders.',
    });
  }

  if (
    !Number.isFinite(settings.height) ||
    settings.height < MIN_EXPORT_HEIGHT ||
    settings.height > MAX_EXPORT_HEIGHT
  ) {
    errors.push({
      field: 'height',
      message: `Height must be between ${MIN_EXPORT_HEIGHT} and ${MAX_EXPORT_HEIGHT} px.`,
    });
  } else if (Math.round(settings.height) % 2 !== 0) {
    errors.push({
      field: 'height',
      message: 'Height must be an even number for standard video encoders.',
    });
  }

  if (!EXPORT_FRAME_RATES.includes(settings.fps)) {
    errors.push({
      field: 'fps',
      message: 'Select a supported frame rate (24, 25, 30, or 60 FPS).',
    });
  }

  const startFrame =
    settings.rangeMode === 'full' ? 0 : Math.round(settings.startFrame);
  const endFrame =
    settings.rangeMode === 'full' ? timelineDuration : Math.round(settings.endFrame);

  if (
    settings.rangeMode === 'custom' &&
    (!Number.isFinite(startFrame) ||
      !Number.isFinite(endFrame) ||
      startFrame < 0 ||
      endFrame > timelineDuration ||
      endFrame <= startFrame)
  ) {
    errors.push({
      field: 'range',
      message: `Custom range must be within 0–${timelineDuration} with end frame greater than start frame.`,
    });
  }

  const safeWidth = ensureEvenDimension(settings.width, MIN_EXPORT_WIDTH, MAX_EXPORT_WIDTH);
  const safeHeight = ensureEvenDimension(settings.height, MIN_EXPORT_HEIGHT, MAX_EXPORT_HEIGHT);
  const safeFps: ExportFrameRate = EXPORT_FRAME_RATES.includes(settings.fps)
    ? settings.fps
    : 24;
  const safeStart = Math.max(0, Math.min(timelineDuration - 1, startFrame));
  const safeEnd = Math.max(safeStart + 1, Math.min(timelineDuration, endFrame));

  const spanFrames = safeEnd - safeStart;
  const durationSec = spanFrames / projectFps;
  // Total output frames covers the exact duration cleanly (minimum 1 frame).
  const totalFrames = Math.max(1, Math.round(durationSec * safeFps));
  const frameDurationUs = Math.round(1_000_000 / safeFps);

  const codec = options?.codecForEstimate ?? (settings.container === 'mp4' ? 'avc' : 'vp9');
  const estimatedBitrateBps = estimateVideoBitrateBps(
    safeWidth,
    safeHeight,
    safeFps,
    settings.quality,
    codec,
  );
  // Rough container/header overhead + VBR estimate (~85% of CBR target + 16 KB container overhead)
  const estimatedBytes = Math.round((estimatedBitrateBps / 8) * durationSec * 0.85 + 16_384);

  let memoryWarning: string | null = null;
  const pixels = safeWidth * safeHeight;
  if (options?.isMobile && pixels > MOBILE_SAFE_MAX_PIXELS) {
    memoryWarning =
      '1080p or higher on mobile browsers can exhaust memory or encode slowly. 720p or 480p is recommended on Android.';
  } else if (pixels > 1920 * 1080) {
    memoryWarning =
      'Above 1080p increases GPU/encoder memory substantially and may not be supported by all hardware encoders.';
  } else if (options?.isMobile && safeFps === 60 && pixels >= MOBILE_SAFE_MAX_PIXELS) {
    memoryWarning =
      '720p at 60 FPS uses more mobile memory and time. Consider 24 or 30 FPS for faster Android exports.';
  }

  return {
    valid: errors.length === 0,
    errors,
    width: safeWidth,
    height: safeHeight,
    fps: safeFps,
    startFrame: safeStart,
    endFrame: safeEnd,
    projectFps,
    totalFrames,
    durationSec,
    frameDurationUs,
    aspectRatioLabel: formatAspectRatio(safeWidth, safeHeight),
    aspectRatio: safeWidth / safeHeight,
    estimatedBitrateBps,
    estimatedBytes,
    memoryWarning,
    hasAudio: Boolean(options?.hasAudio),
    timelineFrameForIndex: (index: number): number => {
      const clampedIdx = Math.max(0, Math.min(totalFrames - 1, Math.floor(index)));
      if (totalFrames === 1) return safeStart;
      const tSec = clampedIdx / safeFps;
      const mapped = safeStart + tSec * projectFps;
      return Math.max(safeStart, Math.min(safeEnd, mapped));
    },
    timestampUsForIndex: (index: number): number => {
      const clampedIdx = Math.max(0, Math.floor(index));
      return Math.round((clampedIdx * 1_000_000) / safeFps);
    },
  };
}
