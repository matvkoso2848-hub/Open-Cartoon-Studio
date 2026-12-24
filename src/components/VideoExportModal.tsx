import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
  Film,
  Loader2,
  RotateCcw,
  Share2,
  VolumeX,
  X,
} from 'lucide-react';
import { StudioProject } from '../types/studio';
import { BlendPreviewConfig } from '../engine/frameEvaluator';
import { SceneController } from '../engine/sceneController';
import { CodecProbeResult, probeVideoExportSupport } from '../export/codecSupport';
import {
  ExportAbortedError,
  VideoDownloadResource,
  canShareVideoResource,
  createVideoDownloadResource,
  detectEmbeddedPreviewContext,
  shareVideoResource,
} from '../export/videoEncoder';
import { runDeterministicVideoExport } from '../export/videoExporter';
import {
  EXPORT_FRAME_RATES,
  ExportFrameRate,
  ExportProgress,
  ExportResult,
  MAX_EXPORT_HEIGHT,
  MAX_EXPORT_WIDTH,
  MIN_EXPORT_HEIGHT,
  MIN_EXPORT_WIDTH,
  QUALITY_PRESETS,
  RESOLUTION_PRESETS,
  ResolutionPresetId,
  VideoContainerFormat,
  VideoExportSettings,
  VideoQualityPresetId,
  createDefaultExportSettings,
  formatByteSize,
  formatDurationMs,
  validateAndPlanExport,
} from '../export/videoTypes';

interface VideoExportModalProps {
  open: boolean;
  project: StudioProject;
  controller: SceneController | null;
  selectedObjectId: string | null;
  blendPreview: BlendPreviewConfig;
  onClose: () => void;
  onPausePlayback: () => void;
  onRestoreFrame: () => void;
  onExportStateChange?: (exporting: boolean) => void;
  onNotify?: (kind: 'success' | 'error' | 'info', message: string) => void;
}

export function VideoExportModal({
  open,
  project,
  controller,
  selectedObjectId,
  blendPreview,
  onClose,
  onPausePlayback,
  onRestoreFrame,
  onExportStateChange,
  onNotify,
}: VideoExportModalProps) {
  const [settings, setSettings] = useState<VideoExportSettings>(() =>
    createDefaultExportSettings(project.timeline),
  );
  const [probeResult, setProbeResult] = useState<CodecProbeResult | null>(null);
  const [probing, setProbing] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [result, setResult] = useState<ExportResult | null>(null);
  const [downloadResource, setDownloadResource] = useState<VideoDownloadResource | null>(null);
  const [downloadStatus, setDownloadStatus] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [downloadCooldown, setDownloadCooldown] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [useRealtimeFallback, setUseRealtimeFallback] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const resourceRef = useRef<VideoDownloadResource | null>(null);
  const downloadLockRef = useRef(false);
  const cooldownTimerRef = useRef<number | null>(null);
  const isMobile = controller?.isMobileViewport() ?? false;
  const isEmbeddedPreview = useMemo(() => detectEmbeddedPreviewContext(), []);

  const releaseDownloadResource = () => {
    if (resourceRef.current) {
      resourceRef.current.revoke();
      resourceRef.current = null;
    }
    setDownloadResource(null);
    setDownloadStatus(null);
    setDownloadError(null);
    setPreviewError(null);
    setDownloadCooldown(false);
    downloadLockRef.current = false;
    if (cooldownTimerRef.current !== null) {
      window.clearTimeout(cooldownTimerRef.current);
      cooldownTimerRef.current = null;
    }
  };

  // Reset range defaults when modal opens; revoke previous Blob URL whenever modal closes
  useEffect(() => {
    if (!open) {
      releaseDownloadResource();
      setResult(null);
      setProgress(null);
      setErrorMessage(null);
      return;
    }
    setSettings((prev) => {
      const maxEnd = Math.max(1, Math.round(project.timeline.duration));
      if (prev.rangeMode === 'full') {
        return { ...prev, startFrame: 0, endFrame: maxEnd };
      }
      return {
        ...prev,
        startFrame: Math.max(0, Math.min(maxEnd - 1, prev.startFrame)),
        endFrame: Math.max(1, Math.min(maxEnd, prev.endFrame)),
      };
    });
    setUseRealtimeFallback(false);
  }, [open, project.timeline.duration]);

  // Abort and release Blob URL cleanly if modal unmounts
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      releaseDownloadResource();
    };
  }, []);

  const plan = useMemo(
    () =>
      validateAndPlanExport(settings, project.timeline, {
        isMobile,
        codecForEstimate: probeResult?.offlineProfile?.mediabunnyCodec,
        hasAudio: false,
      }),
    [settings, project.timeline, isMobile, probeResult?.offlineProfile?.mediabunnyCodec],
  );

  // Probe actual browser codec support whenever target container/resolution/fps/quality changes
  useEffect(() => {
    if (!open || !plan.valid) return;
    let cancelled = false;
    setProbing(true);
    probeVideoExportSupport(
      settings.container,
      plan.width,
      plan.height,
      plan.fps,
      settings.quality,
    )
      .then((res) => {
        if (!cancelled) {
          setProbeResult(res);
          if (res.offlineProfile) {
            setUseRealtimeFallback(false);
          }
        }
      })
      .finally(() => {
        if (!cancelled) setProbing(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, settings.container, settings.quality, plan.valid, plan.width, plan.height, plan.fps]);

  const canShare = useMemo(() => {
    if (!downloadResource) return false;
    return canShareVideoResource(downloadResource.extension, downloadResource.mimeType);
  }, [downloadResource]);

  if (!open) return null;

  const activeCodec =
    probeResult?.offlineProfile ??
    (useRealtimeFallback ? probeResult?.mediaRecorderProfile ?? null : null);

  const canStartExport =
    Boolean(controller) &&
    plan.valid &&
    !probing &&
    !isExporting &&
    Boolean(activeCodec);

  const handleSelectPreset = (preset: ResolutionPresetId) => {
    if (preset === 'custom') {
      setSettings((s) => ({ ...s, resolutionPreset: 'custom' }));
      return;
    }
    const dim = RESOLUTION_PRESETS[preset];
    setSettings((s) => ({
      ...s,
      resolutionPreset: preset,
      width: dim.width,
      height: dim.height,
    }));
  };

  const handleStartExport = async () => {
    if (!controller || !activeCodec || isExporting || !plan.valid) return;
    onPausePlayback();
    releaseDownloadResource();
    setResult(null);
    setErrorMessage(null);
    setIsExporting(true);
    onExportStateChange?.(true);

    const abortController = new AbortController();
    abortRef.current = abortController;

    try {
      const exportResult = await runDeterministicVideoExport({
        project,
        settings,
        controller,
        selectedObjectId,
        blendPreview,
        allowMediaRecorderFallback: useRealtimeFallback,
        codecProfile: activeCodec,
        signal: abortController.signal,
        onRestoreFrame,
        onProgress: (p) => setProgress(p),
      });
      const nextResource = createVideoDownloadResource(
        exportResult.blob,
        exportResult.fileName,
        exportResult.codec.extension,
      );
      if (resourceRef.current) {
        resourceRef.current.revoke();
      }
      resourceRef.current = nextResource;
      setDownloadResource(nextResource);
      setResult(exportResult);
      onNotify?.(
        'success',
        `Exported ${nextResource.fileName} (${formatByteSize(nextResource.byteSize)}).`,
      );
    } catch (err) {
      if (err instanceof ExportAbortedError) {
        setErrorMessage(null);
        onNotify?.('info', 'Video export cancelled.');
      } else {
        const msg = err instanceof Error ? err.message : 'Video export failed.';
        setErrorMessage(msg);
        onNotify?.('error', msg);
      }
    } finally {
      abortRef.current = null;
      setIsExporting(false);
      onExportStateChange?.(false);
    }
  };

  const handleCancel = () => {
    if (abortRef.current) {
      abortRef.current.abort();
    }
  };

  const handleDownloadAnchorClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (!downloadResource || downloadResource.isRevoked()) {
      e.preventDefault();
      setDownloadError('The download link is no longer valid. Please export the video again.');
      return;
    }
    if (downloadLockRef.current) {
      // Prevent accidental duplicate downloads from rapid double-taps on touchscreens
      e.preventDefault();
      return;
    }
    downloadLockRef.current = true;
    setDownloadCooldown(true);
    setDownloadError(null);
    setDownloadStatus(
      isEmbeddedPreview
        ? `Requested download of ${downloadResource.fileName}. If the preview blocks downloads, use Share/Save, Open Video, or the video menu (⋮) below.`
        : `Download requested for ${downloadResource.fileName}. Check your browser Downloads folder.`,
    );
    if (cooldownTimerRef.current !== null) {
      window.clearTimeout(cooldownTimerRef.current);
    }
    cooldownTimerRef.current = window.setTimeout(() => {
      downloadLockRef.current = false;
      setDownloadCooldown(false);
      cooldownTimerRef.current = null;
    }, 1200);
  };

  const handleShareVideo = async () => {
    if (!result || !downloadResource || sharing) return;
    setSharing(true);
    setDownloadError(null);
    try {
      const outcome = await shareVideoResource(result.blob, downloadResource, project.name);
      if (outcome.status === 'shared') {
        setDownloadStatus(`Opened share/save sheet for ${downloadResource.fileName}.`);
      } else if (outcome.status === 'unsupported' || outcome.status === 'failed') {
        setDownloadError(
          outcome.message ?? 'Could not share the exported video on this device.',
        );
      }
    } finally {
      setSharing(false);
    }
  };

  const handleCloseSafe = () => {
    if (isExporting) return;
    releaseDownloadResource();
    setResult(null);
    setProgress(null);
    onClose();
  };

  const hasGltfEmbedded = project.objects.some(
    (o) => o.kind === 'gltf' && o.playEmbeddedClip && o.activeClipName,
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ocs-video-export-title"
      onClick={handleCloseSafe}
    >
      <div
        className="flex max-h-[90dvh] w-full max-w-xl flex-col overflow-hidden rounded-lg border border-[#343b49] bg-[#1a1d24] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex h-12 shrink-0 items-center justify-between border-b border-[#2c313d] px-4">
          <div className="flex items-center gap-2">
            <Film className="h-4 w-4 text-amber-400" />
            <h2 id="ocs-video-export-title" className="font-display text-sm font-semibold text-[#f0f2f6]">
              Export Video
            </h2>
          </div>
          <button
            type="button"
            disabled={isExporting}
            onClick={handleCloseSafe}
            aria-label="Close export dialog"
            className="inline-flex h-8 w-8 items-center justify-center rounded text-[#9aa3b5] hover:bg-[#272d39] hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="studio-scroll flex-1 space-y-4 overflow-y-auto p-4 text-xs">
          {/* Active Export Progress View */}
          {isExporting && progress && (
            <div className="space-y-3 rounded-lg border border-amber-500/35 bg-[#15181f] p-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-[#f0f2f6]">
                  <Loader2 className="h-4 w-4 animate-spin text-amber-400" />
                  <span className="font-medium">{progress.message}</span>
                </div>
                <span className="font-mono-num text-sm font-semibold text-amber-400">
                  {progress.percent}%
                </span>
              </div>

              <div className="h-2.5 w-full overflow-hidden rounded-full bg-[#262c38]">
                <div
                  className="h-full rounded-full bg-amber-500 transition-[width] duration-150"
                  style={{ width: `${Math.max(2, progress.percent)}%` }}
                />
              </div>

              <div className="font-mono-num flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#9aa3b5]">
                <span>
                  Frame {progress.currentFrame} / {progress.totalFrames}
                </span>
                <span>Elapsed: {formatDurationMs(progress.elapsedMs)}</span>
                <span>
                  {progress.etaMs !== null && progress.phase === 'rendering'
                    ? `Remaining: ~${formatDurationMs(progress.etaMs)}`
                    : progress.phase === 'finalizing'
                      ? 'Muxing container...'
                      : 'Preparing...'}
                </span>
              </div>

              {progress.encodedBytes > 0 && (
                <div className="font-mono-num text-[11px] text-[#8d96a8]">
                  Encoded so far: {formatByteSize(progress.encodedBytes)}
                </div>
              )}

              <p className="text-[11px] text-[#8d96a8]">
                Rendering deterministically frame by frame. Your project and Undo/Redo history are not modified.
              </p>
            </div>
          )}

          {/* Completion Summary */}
          {!isExporting && result && downloadResource && (
            <div className="space-y-3 rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-4">
              <div className="flex items-start gap-2.5">
                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-400" />
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="text-sm font-semibold text-emerald-100">Video export ready</p>
                  <p className="truncate font-mono-num text-[11px] text-emerald-200/90">
                    {downloadResource.fileName} · {result.width}×{result.height} · {result.fps} FPS ·{' '}
                    {formatByteSize(downloadResource.byteSize)}
                  </p>
                  <p className="text-[11px] text-emerald-200/80">
                    {result.totalFrames} frames ({result.durationSec.toFixed(2)}s) ·{' '}
                    {downloadResource.extension.toUpperCase()} / {result.codec.codecLabel} · Rendered in{' '}
                    {formatDurationMs(result.elapsedMs)}
                    {result.codec.mode === 'mediarecorder-realtime' ? ' (real-time fallback)' : ''}
                  </p>
                </div>
              </div>

              {/* Inline preview lets users inspect output and use native player download menus if needed */}
              <div className="overflow-hidden rounded border border-emerald-500/25 bg-black/80">
                {previewError ? (
                  <div className="flex items-center gap-2 p-3 text-[11px] text-amber-200">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
                    <span>{previewError}</span>
                  </div>
                ) : (
                  <video
                    key={downloadResource.url}
                    src={downloadResource.url}
                    controls
                    playsInline
                    muted
                    preload="auto"
                    onError={() =>
                      setPreviewError(
                        `Inline preview could not play this .${downloadResource.extension} file here, but the export is ready to download or open below.`,
                      )
                    }
                    className="max-h-48 w-full object-contain"
                  />
                )}
              </div>

              <div className="flex flex-wrap gap-2 pt-0.5">
                <a
                  href={downloadResource.url}
                  download={downloadResource.fileName}
                  rel="noopener noreferrer"
                  onClick={handleDownloadAnchorClick}
                  aria-disabled={downloadCooldown}
                  className={`inline-flex h-10 flex-1 items-center justify-center gap-2 rounded bg-emerald-500 px-4 text-xs font-semibold text-[#101413] hover:bg-emerald-400 sm:h-9 sm:flex-initial ${
                    downloadCooldown ? 'pointer-events-none opacity-75' : ''
                  }`}
                >
                  <Download className="h-4 w-4" />
                  <span>
                    {downloadCooldown
                      ? 'Starting...'
                      : `Download ${downloadResource.extension.toUpperCase()}`}
                  </span>
                </a>

                {canShare && (
                  <button
                    type="button"
                    disabled={sharing}
                    onClick={handleShareVideo}
                    className="inline-flex h-10 items-center justify-center gap-1.5 rounded border border-emerald-400/40 bg-emerald-500/15 px-3 text-xs font-medium text-emerald-100 hover:bg-emerald-500/25 disabled:opacity-60 sm:h-9"
                  >
                    <Share2 className="h-3.5 w-3.5" />
                    <span>{sharing ? 'Opening...' : 'Share / Save'}</span>
                  </button>
                )}

                <a
                  href={downloadResource.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex h-10 items-center justify-center gap-1.5 rounded border border-[#3a4252] bg-[#1a1d24]/80 px-3 text-xs font-medium text-[#e8eaee] hover:bg-[#252a35] sm:h-9"
                  title="Open the exported video in a new tab to play or save it"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span>Open Video</span>
                </a>

                <button
                  type="button"
                  onClick={() => {
                    releaseDownloadResource();
                    setResult(null);
                    setProgress(null);
                  }}
                  className="inline-flex h-10 items-center justify-center gap-1.5 rounded border border-[#3a4252] px-3 text-xs font-medium text-[#e8eaee] hover:bg-[#252a35] sm:h-9"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>Export Again</span>
                </button>
              </div>

              {downloadError && (
                <div className="flex items-start gap-2 rounded border border-rose-500/40 bg-rose-500/15 p-2.5 text-[11px] text-rose-100">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                  <span>{downloadError}</span>
                </div>
              )}

              {downloadStatus && !downloadError && (
                <p className="text-[11px] text-emerald-100/90">{downloadStatus}</p>
              )}

              {isEmbeddedPreview && !downloadStatus && !downloadError && (
                <p className="text-[11px] text-amber-200/90">
                  Running inside an embedded preview frame. If Download does not save automatically, try Open Video, Share / Save (when available), or the preview player menu (⋮).
                </p>
              )}
            </div>
          )}

          {/* Error Banner */}
          {!isExporting && errorMessage && (
            <div className="flex items-start gap-2 rounded border border-rose-500/45 bg-rose-500/10 p-3 text-xs text-rose-100">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              <span>{errorMessage}</span>
            </div>
          )}

          {/* Settings Form (disabled while actively rendering) */}
          <fieldset disabled={isExporting} className="space-y-4 disabled:opacity-60">
            {/* Resolution */}
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-[11px] font-semibold uppercase tracking-wide text-[#9aa3b5]">
                  Resolution
                </label>
                <span className="font-mono-num text-[11px] text-[#cfd4de]">
                  {plan.width}×{plan.height} ({plan.aspectRatioLabel})
                </span>
              </div>
              <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                {(['480p', '720p', '1080p', 'custom'] as ResolutionPresetId[]).map((preset) => {
                  const active = settings.resolutionPreset === preset;
                  const label = preset === 'custom' ? 'Custom' : RESOLUTION_PRESETS[preset].label;
                  return (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => handleSelectPreset(preset)}
                      className={`h-9 rounded border px-2 text-xs font-medium transition-colors ${
                        active
                          ? 'border-amber-500 bg-amber-500/15 text-amber-200'
                          : 'border-[#303644] bg-[#14171d] text-[#cbd1dc] hover:border-[#465066]'
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>

              {settings.resolutionPreset === 'custom' && (
                <div className="grid grid-cols-2 gap-2 pt-1">
                  <div>
                    <label className="mb-1 block text-[11px] text-[#8f97a8]">
                      Width ({MIN_EXPORT_WIDTH}–{MAX_EXPORT_WIDTH}, even)
                    </label>
                    <input
                      type="number"
                      min={MIN_EXPORT_WIDTH}
                      max={MAX_EXPORT_WIDTH}
                      step={2}
                      value={settings.width}
                      onChange={(e) =>
                        setSettings((s) => ({
                          ...s,
                          width: Number(e.target.value) || 0,
                        }))
                      }
                      className="font-mono-num h-9 w-full rounded border border-[#303644] bg-[#14171d] px-2.5 text-xs text-[#e8eaee] outline-none focus:border-amber-500"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-[#8f97a8]">
                      Height ({MIN_EXPORT_HEIGHT}–{MAX_EXPORT_HEIGHT}, even)
                    </label>
                    <input
                      type="number"
                      min={MIN_EXPORT_HEIGHT}
                      max={MAX_EXPORT_HEIGHT}
                      step={2}
                      value={settings.height}
                      onChange={(e) =>
                        setSettings((s) => ({
                          ...s,
                          height: Number(e.target.value) || 0,
                        }))
                      }
                      className="font-mono-num h-9 w-full rounded border border-[#303644] bg-[#14171d] px-2.5 text-xs text-[#e8eaee] outline-none focus:border-amber-500"
                    />
                  </div>
                </div>
              )}
            </section>

            {/* Frame Rate & Container */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <section className="space-y-2">
                <label className="block text-[11px] font-semibold uppercase tracking-wide text-[#9aa3b5]">
                  Frame Rate
                </label>
                <div className="grid grid-cols-4 gap-1.5">
                  {EXPORT_FRAME_RATES.map((fpsVal: ExportFrameRate) => {
                    const active = settings.fps === fpsVal;
                    return (
                      <button
                        key={fpsVal}
                        type="button"
                        onClick={() => setSettings((s) => ({ ...s, fps: fpsVal }))}
                        className={`font-mono-num h-9 rounded border text-xs font-medium transition-colors ${
                          active
                            ? 'border-amber-500 bg-amber-500/15 text-amber-200'
                            : 'border-[#303644] bg-[#14171d] text-[#cbd1dc] hover:border-[#465066]'
                        }`}
                      >
                        {fpsVal}
                      </button>
                    );
                  })}
                </div>
              </section>

              <section className="space-y-2">
                <label className="block text-[11px] font-semibold uppercase tracking-wide text-[#9aa3b5]">
                  Preferred Format
                </label>
                <div className="grid grid-cols-2 gap-1.5">
                  {(
                    [
                      { id: 'mp4', label: 'MP4 (H.264)' },
                      { id: 'webm', label: 'WebM (VP9/VP8)' },
                    ] as Array<{ id: VideoContainerFormat; label: string }>
                  ).map(({ id, label }) => {
                    const active = settings.container === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setSettings((s) => ({ ...s, container: id }))}
                        className={`h-9 rounded border px-2 text-xs font-medium transition-colors ${
                          active
                            ? 'border-amber-500 bg-amber-500/15 text-amber-200'
                            : 'border-[#303644] bg-[#14171d] text-[#cbd1dc] hover:border-[#465066]'
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </section>
            </div>

            {/* Quality Preset */}
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-[11px] font-semibold uppercase tracking-wide text-[#9aa3b5]">
                  Quality
                </label>
                <span className="font-mono-num text-[11px] text-[#8f97a8]">
                  ~{(plan.estimatedBitrateBps / 1_000_000).toFixed(1)} Mbps target
                </span>
              </div>
              <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                {(['low', 'medium', 'high', 'ultra'] as VideoQualityPresetId[]).map((q) => {
                  const active = settings.quality === q;
                  return (
                    <button
                      key={q}
                      type="button"
                      onClick={() => setSettings((s) => ({ ...s, quality: q }))}
                      title={QUALITY_PRESETS[q].description}
                      className={`h-9 rounded border px-2 text-xs font-medium transition-colors ${
                        active
                          ? 'border-amber-500 bg-amber-500/15 text-amber-200'
                          : 'border-[#303644] bg-[#14171d] text-[#cbd1dc] hover:border-[#465066]'
                      }`}
                    >
                      {QUALITY_PRESETS[q].label}
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Range */}
            <section className="space-y-2">
              <label className="block text-[11px] font-semibold uppercase tracking-wide text-[#9aa3b5]">
                Frame Range (Timeline: 0–{Math.round(project.timeline.duration)} @ {project.timeline.fps} FPS)
              </label>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    setSettings((s) => ({
                      ...s,
                      rangeMode: 'full',
                      startFrame: 0,
                      endFrame: Math.max(1, Math.round(project.timeline.duration)),
                    }))
                  }
                  className={`h-9 rounded border text-xs font-medium transition-colors ${
                    settings.rangeMode === 'full'
                      ? 'border-amber-500 bg-amber-500/15 text-amber-200'
                      : 'border-[#303644] bg-[#14171d] text-[#cbd1dc] hover:border-[#465066]'
                  }`}
                >
                  Full Timeline
                </button>
                <button
                  type="button"
                  onClick={() => setSettings((s) => ({ ...s, rangeMode: 'custom' }))}
                  className={`h-9 rounded border text-xs font-medium transition-colors ${
                    settings.rangeMode === 'custom'
                      ? 'border-amber-500 bg-amber-500/15 text-amber-200'
                      : 'border-[#303644] bg-[#14171d] text-[#cbd1dc] hover:border-[#465066]'
                  }`}
                >
                  Custom Range
                </button>
              </div>
              {settings.rangeMode === 'custom' && (
                <div className="grid grid-cols-2 gap-2 pt-1">
                  <div>
                    <label className="mb-1 block text-[11px] text-[#8f97a8]">Start Frame</label>
                    <input
                      type="number"
                      min={0}
                      max={Math.max(0, Math.round(project.timeline.duration) - 1)}
                      value={settings.startFrame}
                      onChange={(e) =>
                        setSettings((s) => ({
                          ...s,
                          startFrame: Math.round(Number(e.target.value) || 0),
                        }))
                      }
                      className="font-mono-num h-9 w-full rounded border border-[#303644] bg-[#14171d] px-2.5 text-xs text-[#e8eaee] outline-none focus:border-amber-500"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-[#8f97a8]">End Frame</label>
                    <input
                      type="number"
                      min={1}
                      max={Math.round(project.timeline.duration)}
                      value={settings.endFrame}
                      onChange={(e) =>
                        setSettings((s) => ({
                          ...s,
                          endFrame: Math.round(Number(e.target.value) || 0),
                        }))
                      }
                      className="font-mono-num h-9 w-full rounded border border-[#303644] bg-[#14171d] px-2.5 text-xs text-[#e8eaee] outline-none focus:border-amber-500"
                    />
                  </div>
                </div>
              )}
            </section>

            {/* Scene Overlays */}
            <section className="flex flex-wrap gap-x-5 gap-y-2 pt-0.5">
              <label className="flex cursor-pointer items-center gap-2 text-xs text-[#cbd1dc]">
                <input
                  type="checkbox"
                  checked={settings.includeGrid}
                  onChange={(e) => setSettings((s) => ({ ...s, includeGrid: e.target.checked }))}
                  className="h-4 w-4 accent-amber-500"
                />
                <span>Include studio grid</span>
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-xs text-[#cbd1dc]">
                <input
                  type="checkbox"
                  checked={settings.includeSkeletons}
                  onChange={(e) =>
                    setSettings((s) => ({ ...s, includeSkeletons: e.target.checked }))
                  }
                  className="h-4 w-4 accent-amber-500"
                />
                <span>Include skeleton overlays</span>
              </label>
            </section>
          </fieldset>

          {/* Validation Errors */}
          {!plan.valid && (
            <div className="space-y-1 rounded border border-rose-500/40 bg-rose-500/10 p-2.5 text-[11px] text-rose-200">
              {plan.errors.map((err, i) => (
                <div key={`${err.field}_${i}`}>• {err.message}</div>
              ))}
            </div>
          )}

          {/* Memory Warning (Android / High Res) */}
          {plan.memoryWarning && (
            <div className="flex items-start gap-2 rounded border border-amber-500/35 bg-amber-500/10 p-2.5 text-[11px] text-amber-200">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
              <span>{plan.memoryWarning}</span>
            </div>
          )}

          {/* Codec Compatibility Status */}
          <div className="space-y-1.5 rounded border border-[#2c313d] bg-[#14171d] p-3 text-[11px]">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[#cfd4de]">Detected Output</span>
              {probing ? (
                <span className="flex items-center gap-1 text-[#9aa3b5]">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  Checking codec...
                </span>
              ) : activeCodec ? (
                <span className="font-mono-num text-emerald-300">
                  .{activeCodec.extension} · {activeCodec.codecLabel}
                </span>
              ) : (
                <span className="text-rose-300">Unavailable</span>
              )}
            </div>
            {probeResult && (
              <p
                className={
                  probeResult.offlineProfile && !probeResult.offlineProfile.isFallback
                    ? 'text-[#8f97a8]'
                    : 'text-amber-200/90'
                }
              >
                {probeResult.statusMessage}
              </p>
            )}
            {!probing && probeResult && !probeResult.offlineProfile && probeResult.mediaRecorderProfile && (
              <label className="mt-1 flex cursor-pointer items-start gap-2 rounded border border-amber-500/30 bg-amber-500/10 p-2 text-amber-100">
                <input
                  type="checkbox"
                  checked={useRealtimeFallback}
                  disabled={isExporting}
                  onChange={(e) => setUseRealtimeFallback(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-amber-500"
                />
                <span>
                  Use real-time MediaRecorder fallback ({probeResult.mediaRecorderProfile.extension.toUpperCase()})
                  — captures in real time and may drop frames on slower devices.
                </span>
              </label>
            )}
          </div>

          {/* Summary Estimates + Audio Honesty */}
          <div className="grid grid-cols-3 gap-2 rounded border border-[#2c313d] bg-[#14171d] p-3 text-center">
            <div>
              <div className="text-[10px] uppercase tracking-wide text-[#8891a4]">Frames</div>
              <div className="font-mono-num mt-0.5 text-sm font-semibold text-[#e8eaee]">
                {plan.totalFrames}
              </div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wide text-[#8891a4]">Duration</div>
              <div className="font-mono-num mt-0.5 text-sm font-semibold text-[#e8eaee]">
                {plan.durationSec.toFixed(2)}s
              </div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wide text-[#8891a4]">Est. Size</div>
              <div className="font-mono-num mt-0.5 text-sm font-semibold text-[#e8eaee]">
                ~{formatByteSize(plan.estimatedBytes)}
              </div>
            </div>
          </div>

          <div className="flex flex-col gap-1 text-[11px] text-[#8f97a8]">
            <div className="flex items-center gap-1.5">
              <VolumeX className="h-3.5 w-3.5 shrink-0" />
              <span>Video only — audio tracks are not yet part of Open Cartoon Studio projects.</span>
            </div>
            {hasGltfEmbedded && (
              <div className="text-[#9aa3b5]">
                Imported GLB models with active embedded clips will be sampled deterministically at export timestamps.
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[#2c313d] bg-[#161920] px-4 py-3">
          {isExporting ? (
            <button
              type="button"
              onClick={handleCancel}
              className="inline-flex h-10 items-center justify-center rounded border border-rose-500/60 bg-rose-500/15 px-4 text-xs font-semibold text-rose-100 hover:bg-rose-500/25 sm:h-9"
            >
              Cancel Export
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={handleCloseSafe}
                className="inline-flex h-10 items-center rounded px-3.5 text-xs font-medium text-[#9aa3b5] hover:bg-[#242934] hover:text-white sm:h-9"
              >
                Close
              </button>
              <button
                type="button"
                disabled={!canStartExport}
                onClick={handleStartExport}
                className="inline-flex h-10 items-center gap-1.5 rounded bg-amber-500 px-4 text-xs font-semibold text-[#15171c] hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-45 sm:h-9"
              >
                <Film className="h-3.5 w-3.5" />
                <span>
                  Export {activeCodec ? activeCodec.extension.toUpperCase() : 'Video'}
                </span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
