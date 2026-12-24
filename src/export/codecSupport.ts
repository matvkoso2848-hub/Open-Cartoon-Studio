import {
  ExportFrameRate,
  ResolvedCodecProfile,
  VideoContainerFormat,
  VideoQualityPresetId,
  estimateVideoBitrateBps,
} from './videoTypes';

export interface CodecProbeResult {
  requestedContainer: VideoContainerFormat;
  webCodecsAvailable: boolean;
  mediaRecorderAvailable: boolean;
  /** Primary deterministic offline codec profile if supported by WebCodecs. */
  offlineProfile: ResolvedCodecProfile | null;
  /** Real-time fallback MediaRecorder profile (explicitly marked as non-deterministic). */
  mediaRecorderProfile: ResolvedCodecProfile | null;
  /** Human-readable compatibility summary for the UI. */
  statusMessage: string;
}

export interface CodecProbeDependencies {
  hasWebCodecs?: () => boolean;
  isVideoConfigSupported?: (config: VideoEncoderConfig) => Promise<boolean>;
  hasMediaRecorder?: () => boolean;
  isMediaRecorderTypeSupported?: (mimeType: string) => boolean;
}

interface CandidateSpec {
  container: VideoContainerFormat;
  mediabunnyCodec: 'avc' | 'vp9' | 'vp8' | 'av1';
  codecString: string;
  codecLabel: string;
  mimeType: string;
}

/** Ordered H.264 / AVC codec levels appropriate for the requested resolution & FPS. */
function buildAvcCandidates(width: number, height: number, fps: ExportFrameRate): CandidateSpec[] {
  const pixels = width * height;
  const highLoad = pixels > 1280 * 720 || (pixels >= 1280 * 720 && fps > 30);
  const strings = highLoad
    ? [
        'avc1.64002A', // High@L4.2 (1080p60)
        'avc1.640028', // High@L4.0 (1080p30)
        'avc1.4D002A', // Main@L4.2
        'avc1.4D0028', // Main@L4.0
        'avc1.42E028', // Constrained Baseline@L4.0
        'avc1.420028', // Baseline@L4.0
        'avc1.640033', // High@L5.1 (4K)
      ]
    : [
        'avc1.640028', // High@L4.0
        'avc1.64001F', // High@L3.1 (720p30)
        'avc1.4D001F', // Main@L3.1
        'avc1.42E01F', // Constrained Baseline@L3.1
        'avc1.42001E', // Baseline@L3.0 (480p)
      ];

  return strings.map((codecString) => ({
    container: 'mp4',
    mediabunnyCodec: 'avc',
    codecString,
    codecLabel: `H.264 (${codecString})`,
    mimeType: 'video/mp4',
  }));
}

function buildVp9Candidates(container: VideoContainerFormat, width: number, height: number): CandidateSpec[] {
  const level = width * height > 1280 * 720 ? 'vp09.00.41.08' : 'vp09.00.31.08';
  return [
    {
      container,
      mediabunnyCodec: 'vp9',
      codecString: level,
      codecLabel: `VP9 (${level})`,
      mimeType: container === 'mp4' ? 'video/mp4' : 'video/webm',
    },
    {
      container,
      mediabunnyCodec: 'vp9',
      codecString: 'vp09.00.10.08',
      codecLabel: 'VP9 (Baseline)',
      mimeType: container === 'mp4' ? 'video/mp4' : 'video/webm',
    },
  ];
}

function buildVp8Candidates(): CandidateSpec[] {
  return [
    {
      container: 'webm',
      mediabunnyCodec: 'vp8',
      codecString: 'vp8',
      codecLabel: 'VP8',
      mimeType: 'video/webm',
    },
  ];
}

function buildAv1Candidates(container: VideoContainerFormat, width: number, height: number): CandidateSpec[] {
  const level = width * height > 1280 * 720 ? 'av01.0.08M.08' : 'av01.0.05M.08';
  return [
    {
      container,
      mediabunnyCodec: 'av1',
      codecString: level,
      codecLabel: `AV1 (${level})`,
      mimeType: container === 'mp4' ? 'video/mp4' : 'video/webm',
    },
  ];
}

function defaultHasWebCodecs(): boolean {
  return typeof VideoEncoder !== 'undefined' && typeof VideoFrame !== 'undefined';
}

async function defaultIsVideoConfigSupported(config: VideoEncoderConfig): Promise<boolean> {
  if (typeof VideoEncoder === 'undefined' || typeof VideoEncoder.isConfigSupported !== 'function') {
    return false;
  }
  try {
    const res = await VideoEncoder.isConfigSupported(config);
    return Boolean(res && res.supported);
  } catch {
    return false;
  }
}

function defaultHasMediaRecorder(): boolean {
  return typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function';
}

function defaultIsMediaRecorderTypeSupported(mimeType: string): boolean {
  if (!defaultHasMediaRecorder()) return false;
  try {
    return MediaRecorder.isTypeSupported(mimeType);
  } catch {
    return false;
  }
}

/**
 * Probes actual browser support for WebCodecs VideoEncoder and MediaRecorder fallback.
 * Never assumes codec support is universal and never mislabels WebM as MP4.
 */
export async function probeVideoExportSupport(
  requestedContainer: VideoContainerFormat,
  width: number,
  height: number,
  fps: ExportFrameRate,
  quality: VideoQualityPresetId,
  deps?: CodecProbeDependencies,
): Promise<CodecProbeResult> {
  const hasWC = (deps?.hasWebCodecs ?? defaultHasWebCodecs)();
  const checkWC = deps?.isVideoConfigSupported ?? defaultIsVideoConfigSupported;
  const hasMR = (deps?.hasMediaRecorder ?? defaultHasMediaRecorder)();
  const checkMR = deps?.isMediaRecorderTypeSupported ?? defaultIsMediaRecorderTypeSupported;

  let offlineProfile: ResolvedCodecProfile | null = null;

  if (hasWC) {
    // Ordered candidates strictly respect user's preferred container first, then honest fallback
    const candidates: CandidateSpec[] =
      requestedContainer === 'mp4'
        ? [
            ...buildAvcCandidates(width, height, fps),
            ...buildVp9Candidates('webm', width, height),
            ...buildVp8Candidates(),
            ...buildAv1Candidates('webm', width, height),
          ]
        : [
            ...buildVp9Candidates('webm', width, height),
            ...buildVp8Candidates(),
            ...buildAv1Candidates('webm', width, height),
            ...buildAvcCandidates(width, height, fps),
          ];

    for (const spec of candidates) {
      const bitrate = estimateVideoBitrateBps(width, height, fps, quality, spec.mediabunnyCodec);
      const baseConfig: VideoEncoderConfig = {
        codec: spec.codecString,
        width,
        height,
        bitrate,
        framerate: fps,
        bitrateMode: 'variable',
        latencyMode: 'quality',
        ...(spec.mediabunnyCodec === 'avc' ? { avc: { format: 'avc' as const } } : {}),
      };

      const supported =
        (await checkWC({ ...baseConfig, hardwareAcceleration: 'no-preference' })) ||
        (await checkWC({ ...baseConfig, hardwareAcceleration: 'prefer-software' })) ||
        (await checkWC({
          codec: spec.codecString,
          width,
          height,
          bitrate,
          framerate: fps,
          ...(spec.mediabunnyCodec === 'avc' ? { avc: { format: 'avc' as const } } : {}),
        }));

      if (supported) {
        const isFallback = spec.container !== requestedContainer;
        offlineProfile = {
          requestedContainer,
          container: spec.container,
          extension: spec.container,
          mimeType: spec.mimeType,
          mediabunnyCodec: spec.mediabunnyCodec,
          codecString: spec.codecString,
          codecLabel: spec.codecLabel,
          mode: 'webcodecs-offline',
          isFallback,
          ...(isFallback
            ? {
                fallbackReason:
                  requestedContainer === 'mp4'
                    ? `This browser does not support H.264/MP4 encoding via WebCodecs at ${width}×${height}. Exporting honest .webm (${spec.codecLabel}) instead.`
                    : `This browser does not support WebM encoding via WebCodecs at ${width}×${height}. Exporting .mp4 (${spec.codecLabel}) instead.`,
              }
            : {}),
        };
        break;
      }
    }
  }

  let mediaRecorderProfile: ResolvedCodecProfile | null = null;
  if (hasMR) {
    const mrCandidates: Array<{ mimeType: string; container: VideoContainerFormat; label: string }> =
      requestedContainer === 'mp4'
        ? [
            { mimeType: 'video/mp4;codecs=avc1', container: 'mp4', label: 'MP4 (MediaRecorder)' },
            { mimeType: 'video/mp4', container: 'mp4', label: 'MP4 (MediaRecorder)' },
            { mimeType: 'video/webm;codecs=vp9', container: 'webm', label: 'VP9 WebM (MediaRecorder)' },
            { mimeType: 'video/webm;codecs=vp8', container: 'webm', label: 'VP8 WebM (MediaRecorder)' },
            { mimeType: 'video/webm', container: 'webm', label: 'WebM (MediaRecorder)' },
          ]
        : [
            { mimeType: 'video/webm;codecs=vp9', container: 'webm', label: 'VP9 WebM (MediaRecorder)' },
            { mimeType: 'video/webm;codecs=vp8', container: 'webm', label: 'VP8 WebM (MediaRecorder)' },
            { mimeType: 'video/webm', container: 'webm', label: 'WebM (MediaRecorder)' },
            { mimeType: 'video/mp4;codecs=avc1', container: 'mp4', label: 'MP4 (MediaRecorder)' },
          ];

    for (const c of mrCandidates) {
      if (checkMR(c.mimeType)) {
        const isFallback = c.container !== requestedContainer;
        mediaRecorderProfile = {
          requestedContainer,
          container: c.container,
          extension: c.container,
          mimeType: c.mimeType,
          mediabunnyCodec: 'mediarecorder',
          codecString: c.mimeType,
          codecLabel: c.label,
          mode: 'mediarecorder-realtime',
          isFallback,
          fallbackReason:
            'Deterministic WebCodecs export is unavailable in this browser. MediaRecorder runs in real time and may drop frames on slower devices.',
        };
        break;
      }
    }
  }

  let statusMessage: string;
  if (offlineProfile) {
    statusMessage = offlineProfile.isFallback
      ? offlineProfile.fallbackReason ?? `Using ${offlineProfile.extension.toUpperCase()} fallback.`
      : `Ready: Deterministic offline ${offlineProfile.extension.toUpperCase()} via WebCodecs (${offlineProfile.codecLabel}).`;
  } else if (mediaRecorderProfile) {
    statusMessage = `Offline WebCodecs encoding is unavailable in this browser. Real-time ${mediaRecorderProfile.extension.toUpperCase()} fallback via MediaRecorder is available.`;
  } else {
    statusMessage =
      'Video export is not supported in this browser (no WebCodecs VideoEncoder or MediaRecorder support detected). Try Chrome, Edge, or a recent Android Chrome/Safari browser.';
  }

  return {
    requestedContainer,
    webCodecsAvailable: hasWC,
    mediaRecorderAvailable: hasMR,
    offlineProfile,
    mediaRecorderProfile,
    statusMessage,
  };
}
