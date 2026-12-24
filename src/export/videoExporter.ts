import { StudioProject } from '../types/studio';
import { getAllClips } from '../engine/animationLibrary';
import { BlendPreviewConfig, evaluateSceneAtFrame } from '../engine/frameEvaluator';
import {
  DeterministicEvalContext,
  ExportRenderStateSnapshot,
  SceneController,
} from '../engine/sceneController';
import {
  CodecProbeDependencies,
  probeVideoExportSupport,
} from './codecSupport';
import {
  ExportAbortedError,
  MuxedVideoSinkLike,
  VideoEncoderLike,
  VideoFrameLike,
  WebCodecsMuxedEncoder,
} from './videoEncoder';
import {
  ExportPlan,
  ExportProgress,
  ExportResult,
  ResolvedCodecProfile,
  VideoExportSettings,
  sanitizeVideoFileName,
  validateAndPlanExport,
} from './videoTypes';

export interface ExportSceneAdapter {
  getRenderCanvas(): HTMLCanvasElement;
  isMobileViewport(): boolean;
  captureRenderState(): ExportRenderStateSnapshot;
  prepareForExport(options: {
    width: number;
    height: number;
    showGrid: boolean;
    showSkeletons: boolean;
  }): void;
  renderDeterministicExportFrame(
    transforms: ReturnType<typeof evaluateSceneAtFrame>['transforms'],
    timelineTimeSec: number,
    bonePosesByObject: ReturnType<typeof evaluateSceneAtFrame>['bonePoses'],
    facePosesByObject: ReturnType<typeof evaluateSceneAtFrame>['facePoses'],
    morphWeightsByObject: ReturnType<typeof evaluateSceneAtFrame>['morphWeights'],
    det: DeterministicEvalContext,
    exportElapsedSec: number,
    options?: { showSkeletons?: boolean },
  ): void;
  restoreAfterExport(snapshot: ExportRenderStateSnapshot): void;
}

export interface RunVideoExportOptions {
  project: StudioProject;
  settings: VideoExportSettings;
  controller: ExportSceneAdapter;
  selectedObjectId: string | null;
  blendPreview: BlendPreviewConfig;
  /** Optional explicit opt-in to real-time MediaRecorder fallback when WebCodecs is unavailable. */
  allowMediaRecorderFallback?: boolean;
  /** Optional pre-resolved codec profile from probeVideoExportSupport. */
  codecProfile?: ResolvedCodecProfile;
  /** Optional original frame to re-evaluate after export finishes/cancels. */
  onRestoreFrame?: () => void;
  signal?: AbortSignal;
  onProgress?: (progress: ExportProgress) => void;
  /** Optional dependency injection hooks for automated testing. */
  probeDeps?: CodecProbeDependencies;
  frameFactory?: (canvas: HTMLCanvasElement, timestampUs: number, durationUs: number) => VideoFrameLike;
  encoderFactory?: (init: {
    output: (chunk: EncodedVideoChunk, meta?: { decoderConfig?: VideoDecoderConfig }) => void;
    error: (error: Error) => void;
  }) => VideoEncoderLike;
  muxerFactory?: (codec: ResolvedCodecProfile, fps: number) => MuxedVideoSinkLike;
  yieldBetweenFrames?: () => Promise<void>;
}

let activeExportRunning = false;

export function isVideoExportInProgress(): boolean {
  return activeExportRunning;
}

function defaultYield(): Promise<void> {
  return new Promise<void>((resolve) => {
    if (typeof setTimeout === 'function') {
      setTimeout(resolve, 0);
    } else {
      resolve();
    }
  });
}

function defaultFrameFactory(
  canvas: HTMLCanvasElement,
  timestampUs: number,
  durationUs: number,
): VideoFrameLike {
  return new VideoFrame(canvas, {
    timestamp: timestampUs,
    duration: durationUs,
  });
}

/** Builds object index map consistently with App.tsx so procedural face phase matches playback. */
function buildObjectIndices(project: StudioProject): Record<string, number> {
  const out: Record<string, number> = {};
  for (let i = 0; i < project.objects.length; i++) {
    out[project.objects[i].id] = i;
  }
  return out;
}

/**
 * Explicitly non-deterministic real-time MediaRecorder fallback.
 * Used ONLY when WebCodecs VideoEncoder is unavailable and the user explicitly accepts
 * real-time capture limitations.
 */
async function runMediaRecorderFallbackExport(
  project: StudioProject,
  settings: VideoExportSettings,
  plan: ExportPlan,
  codec: ResolvedCodecProfile,
  controller: ExportSceneAdapter,
  selectedObjectId: string | null,
  blendPreview: BlendPreviewConfig,
  allClips: ReturnType<typeof getAllClips>,
  objectIndices: Record<string, number>,
  signal: AbortSignal | undefined,
  onProgress: ((progress: ExportProgress) => void) | undefined,
  startMs: number,
): Promise<ExportResult> {
  const canvas = controller.getRenderCanvas();
  if (typeof canvas.captureStream !== 'function' || typeof MediaRecorder === 'undefined') {
    throw new Error('This browser does not support real-time canvas recording (MediaRecorder).');
  }

  const stream = canvas.captureStream(plan.fps);
  const chunks: BlobPart[] = [];
  let recordedBytes = 0;
  let recorder: MediaRecorder | null = null;

  try {
    recorder = new MediaRecorder(stream, {
      mimeType: codec.codecString,
      videoBitsPerSecond: plan.estimatedBitrateBps,
    });

    const stoppedPromise = new Promise<Blob>((resolve, reject) => {
      if (!recorder) {
        reject(new Error('Failed to initialize MediaRecorder.'));
        return;
      }
      recorder.ondataavailable = (ev: BlobEvent) => {
        if (ev.data && ev.data.size > 0) {
          chunks.push(ev.data);
          recordedBytes += ev.data.size;
        }
      };
      recorder.onerror = () => {
        reject(new Error('MediaRecorder encountered an encoding error during real-time export.'));
      };
      recorder.onstop = () => {
        resolve(new Blob(chunks, { type: codec.mimeType.split(';')[0] || 'video/webm' }));
      };
    });

    recorder.start(250);
    const frameIntervalMs = 1000 / plan.fps;
    const captureStartMs = performance.now();

    for (let i = 0; i < plan.totalFrames; i++) {
      if (signal?.aborted) {
        throw new ExportAbortedError();
      }
      const timelineFrame = plan.timelineFrameForIndex(i);
      const exportElapsedSec = i / plan.fps;
      const evaluated = evaluateSceneAtFrame(project, timelineFrame, {
        allClips,
        blendPreview,
        selectedObjectId,
      });
      const det: DeterministicEvalContext = {
        frame: timelineFrame,
        fps: plan.projectFps,
        durationFrames: Math.max(1, project.timeline.duration),
        loop: project.timeline.loop,
        allClips,
        tracks: project.tracks,
        blendPreview,
        selectedObjectId,
        objectIndices,
      };
      controller.renderDeterministicExportFrame(
        evaluated.transforms,
        timelineFrame / plan.projectFps,
        evaluated.bonePoses,
        evaluated.facePoses,
        evaluated.morphWeights,
        det,
        exportElapsedSec,
        { showSkeletons: settings.includeSkeletons },
      );

      const targetMs = captureStartMs + (i + 1) * frameIntervalMs;
      const waitMs = Math.max(0, targetMs - performance.now());
      if (waitMs > 0) {
        await new Promise<void>((r) => setTimeout(r, waitMs));
      }

      const elapsedMs = performance.now() - startMs;
      const pct = Math.min(99, Math.round(((i + 1) / plan.totalFrames) * 100));
      const etaMs =
        i > 0
          ? Math.round((elapsedMs / (i + 1)) * (plan.totalFrames - (i + 1)))
          : null;
      onProgress?.({
        phase: 'rendering',
        currentFrame: i + 1,
        totalFrames: plan.totalFrames,
        percent: pct,
        elapsedMs,
        etaMs,
        encodedBytes: recordedBytes,
        message: `Real-time fallback: frame ${i + 1} / ${plan.totalFrames}`,
      });
    }

    onProgress?.({
      phase: 'finalizing',
      currentFrame: plan.totalFrames,
      totalFrames: plan.totalFrames,
      percent: 99,
      elapsedMs: performance.now() - startMs,
      etaMs: null,
      encodedBytes: recordedBytes,
      message: 'Finalizing real-time video...',
    });

    if (recorder.state !== 'inactive') {
      recorder.stop();
    }
    const blob = await stoppedPromise;
    const totalElapsed = performance.now() - startMs;
    const fileName = sanitizeVideoFileName(project.name, codec.extension);

    onProgress?.({
      phase: 'done',
      currentFrame: plan.totalFrames,
      totalFrames: plan.totalFrames,
      percent: 100,
      elapsedMs: totalElapsed,
      etaMs: 0,
      encodedBytes: blob.size,
      message: `Export complete (${fileName})`,
    });

    return {
      blob,
      fileName,
      width: plan.width,
      height: plan.height,
      fps: plan.fps,
      totalFrames: plan.totalFrames,
      durationSec: plan.durationSec,
      byteSize: blob.size,
      codec,
      elapsedMs: totalElapsed,
      hasAudio: false,
    };
  } finally {
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        // Safe cleanup
      }
    }
    for (const track of stream.getTracks()) {
      try {
        track.stop();
      } catch {
        // Safe cleanup
      }
    }
  }
}

/**
 * Runs a complete deterministic video export without mutating project state,
 * Undo/Redo history, or SaveCoordinator dirty state.
 * Restores the exact SceneController renderer, camera, overlay, and GLB state in `finally`.
 */
export async function runDeterministicVideoExport(
  options: RunVideoExportOptions,
): Promise<ExportResult> {
  if (activeExportRunning) {
    throw new Error('Another video export is already running. Please wait or cancel it first.');
  }

  const {
    project,
    settings,
    controller,
    selectedObjectId,
    blendPreview,
    allowMediaRecorderFallback = false,
    signal,
    onProgress,
    probeDeps,
    onRestoreFrame,
    frameFactory = defaultFrameFactory,
    encoderFactory,
    muxerFactory,
    yieldBetweenFrames = defaultYield,
  } = options;

  activeExportRunning = true;
  const startMs = performance.now();
  let renderSnapshot: ExportRenderStateSnapshot | null = null;
  let encoderSession: WebCodecsMuxedEncoder | null = null;

  try {
    const isMobile = controller.isMobileViewport();
    const initialPlan = validateAndPlanExport(settings, project.timeline, {
      isMobile,
      hasAudio: false,
    });
    if (!initialPlan.valid) {
      throw new Error(initialPlan.errors[0]?.message ?? 'Invalid video export settings.');
    }

    if (signal?.aborted) {
      throw new ExportAbortedError();
    }

    onProgress?.({
      phase: 'probing',
      currentFrame: 0,
      totalFrames: initialPlan.totalFrames,
      percent: 0,
      elapsedMs: 0,
      etaMs: null,
      encodedBytes: 0,
      message: 'Checking browser video codec support...',
    });

    let resolvedCodec = options.codecProfile ?? null;
    if (!resolvedCodec) {
      const probe = await probeVideoExportSupport(
        settings.container,
        initialPlan.width,
        initialPlan.height,
        initialPlan.fps,
        settings.quality,
        probeDeps,
      );
      if (probe.offlineProfile) {
        resolvedCodec = probe.offlineProfile;
      } else if (allowMediaRecorderFallback && probe.mediaRecorderProfile) {
        resolvedCodec = probe.mediaRecorderProfile;
      } else if (probe.mediaRecorderProfile) {
        throw new Error(
          'Deterministic WebCodecs encoding is unavailable in this browser. Select the real-time MediaRecorder fallback option to proceed.',
        );
      } else {
        throw new Error(probe.statusMessage);
      }
    }

    if (signal?.aborted) {
      throw new ExportAbortedError();
    }

    const plan = validateAndPlanExport(settings, project.timeline, {
      isMobile,
      codecForEstimate: resolvedCodec.mediabunnyCodec,
      hasAudio: false,
    });

    onProgress?.({
      phase: 'preparing',
      currentFrame: 0,
      totalFrames: plan.totalFrames,
      percent: 0,
      elapsedMs: performance.now() - startMs,
      etaMs: null,
      encodedBytes: 0,
      message: `Preparing ${plan.width}×${plan.height} ${resolvedCodec.extension.toUpperCase()} export...`,
    });

    // Capture exact pre-export viewport & GLB state BEFORE modifying renderer dimensions
    renderSnapshot = controller.captureRenderState();
    controller.prepareForExport({
      width: plan.width,
      height: plan.height,
      showGrid: settings.includeGrid,
      showSkeletons: settings.includeSkeletons,
    });

    const allClips = getAllClips(project.customClips);
    const objectIndices = buildObjectIndices(project);

    if (resolvedCodec.mode === 'mediarecorder-realtime') {
      return await runMediaRecorderFallbackExport(
        project,
        settings,
        plan,
        resolvedCodec,
        controller,
        selectedObjectId,
        blendPreview,
        allClips,
        objectIndices,
        signal,
        onProgress,
        startMs,
      );
    }

    // Primary deterministic offline WebCodecs + Mediabunny path
    encoderSession = new WebCodecsMuxedEncoder({
      width: plan.width,
      height: plan.height,
      fps: plan.fps,
      bitrate: plan.estimatedBitrateBps,
      codec: resolvedCodec,
      keyFrameIntervalFrames: Math.round(plan.fps * 2),
      maxQueueSize: isMobile ? 4 : 8,
      signal,
      encoderFactory,
      muxerFactory,
    });

    await encoderSession.init();

    const canvas = controller.getRenderCanvas();
    const renderStartMs = performance.now();

    for (let i = 0; i < plan.totalFrames; i++) {
      if (signal?.aborted) {
        throw new ExportAbortedError();
      }

      const timelineFrame = plan.timelineFrameForIndex(i);
      const timelineTimeSec = timelineFrame / plan.projectFps;
      const exportElapsedSec = i / plan.fps;
      const timestampUs = plan.timestampUsForIndex(i);

      const evaluated = evaluateSceneAtFrame(project, timelineFrame, {
        allClips,
        blendPreview,
        selectedObjectId,
      });

      const det: DeterministicEvalContext = {
        frame: timelineFrame,
        fps: plan.projectFps,
        durationFrames: Math.max(1, project.timeline.duration),
        loop: project.timeline.loop,
        allClips,
        tracks: project.tracks,
        blendPreview,
        selectedObjectId,
        objectIndices,
      };

      controller.renderDeterministicExportFrame(
        evaluated.transforms,
        timelineTimeSec,
        evaluated.bonePoses,
        evaluated.facePoses,
        evaluated.morphWeights,
        det,
        exportElapsedSec,
        { showSkeletons: settings.includeSkeletons },
      );

      // Immediately snapshot GPU canvas into a VideoFrame and release right after submit
      const frame = frameFactory(canvas, timestampUs, plan.frameDurationUs);
      await encoderSession.encodeFrame(frame);

      const doneCount = i + 1;
      const elapsedMs = performance.now() - startMs;
      const renderElapsedMs = performance.now() - renderStartMs;
      const avgFrameMs = renderElapsedMs / doneCount;
      const remaining = plan.totalFrames - doneCount;
      const etaMs = remaining > 0 ? Math.round(avgFrameMs * remaining) : 0;
      const percent = Math.min(98, Math.round((doneCount / plan.totalFrames) * 98));

      onProgress?.({
        phase: 'rendering',
        currentFrame: doneCount,
        totalFrames: plan.totalFrames,
        percent,
        elapsedMs,
        etaMs,
        encodedBytes: encoderSession.totalEncodedBytes,
        message: `Rendering frame ${doneCount} / ${plan.totalFrames}`,
      });

      // Keep UI responsive & allow Cancel clicks to interrupt cleanly
      if (remaining > 0) {
        await yieldBetweenFrames();
      }
    }

    if (signal?.aborted) {
      throw new ExportAbortedError();
    }

    onProgress?.({
      phase: 'finalizing',
      currentFrame: plan.totalFrames,
      totalFrames: plan.totalFrames,
      percent: 99,
      elapsedMs: performance.now() - startMs,
      etaMs: null,
      encodedBytes: encoderSession.totalEncodedBytes,
      message: `Finalizing ${resolvedCodec.extension.toUpperCase()} file...`,
    });

    const { blob, byteLength } = await encoderSession.finalize();
    encoderSession = null;

    const totalElapsed = performance.now() - startMs;
    const fileName = sanitizeVideoFileName(project.name, resolvedCodec.extension);

    onProgress?.({
      phase: 'done',
      currentFrame: plan.totalFrames,
      totalFrames: plan.totalFrames,
      percent: 100,
      elapsedMs: totalElapsed,
      etaMs: 0,
      encodedBytes: byteLength,
      message: `Export complete (${fileName})`,
    });

    return {
      blob,
      fileName,
      width: plan.width,
      height: plan.height,
      fps: plan.fps,
      totalFrames: plan.totalFrames,
      durationSec: plan.durationSec,
      byteSize: byteLength,
      codec: resolvedCodec,
      elapsedMs: totalElapsed,
      hasAudio: false,
    };
  } catch (err) {
    if (encoderSession) {
      await encoderSession.abort();
      encoderSession = null;
    }
    if (err instanceof ExportAbortedError || signal?.aborted) {
      onProgress?.({
        phase: 'cancelled',
        currentFrame: 0,
        totalFrames: 0,
        percent: 0,
        elapsedMs: performance.now() - startMs,
        etaMs: null,
        encodedBytes: 0,
        message: 'Export cancelled.',
      });
      throw new ExportAbortedError();
    }
    const msg = err instanceof Error ? err.message : 'Video export failed.';
    onProgress?.({
      phase: 'error',
      currentFrame: 0,
      totalFrames: 0,
      percent: 0,
      elapsedMs: performance.now() - startMs,
      etaMs: null,
      encodedBytes: 0,
      message: msg,
    });
    throw err instanceof Error ? err : new Error(msg);
  } finally {
    if (renderSnapshot) {
      controller.restoreAfterExport(renderSnapshot);
      onRestoreFrame?.();
    }
    activeExportRunning = false;
  }
}

export function adaptSceneControllerForExport(controller: SceneController): ExportSceneAdapter {
  return controller;
}
