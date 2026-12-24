import {
  BufferTarget,
  EncodedPacket,
  EncodedVideoPacketSource,
  Mp4OutputFormat,
  Output,
  WebMOutputFormat,
} from 'mediabunny';
import { ResolvedCodecProfile } from './videoTypes';

export interface VideoEncoderLike {
  readonly encodeQueueSize: number;
  readonly state: 'unconfigured' | 'configured' | 'closed';
  configure(config: VideoEncoderConfig): void;
  encode(frame: VideoFrameLike, options?: VideoEncoderEncodeOptions): void;
  flush(): Promise<void>;
  close(): void;
}

export interface VideoFrameLike {
  readonly timestamp: number;
  close(): void;
}

export interface EncodedChunkHandlerMeta {
  decoderConfig?: VideoDecoderConfig;
  svc?: { temporalLayerId?: number };
  alphaSideData?: BufferSource;
}

export interface MuxedVideoSinkLike {
  readonly container: 'mp4' | 'webm';
  start(): Promise<void>;
  addChunk(chunk: EncodedVideoChunk, meta?: EncodedChunkHandlerMeta): Promise<void>;
  finalize(): Promise<{ buffer: ArrayBuffer; byteLength: number }>;
  cancel(): Promise<void>;
}

export interface WebCodecsSessionOptions {
  width: number;
  height: number;
  fps: number;
  bitrate: number;
  codec: ResolvedCodecProfile;
  keyFrameIntervalFrames?: number;
  /** Upper bound on pending frames inside the encoder queue (keeps RAM bounded on Android). */
  maxQueueSize?: number;
  signal?: AbortSignal;
  onEncodedBytes?: (bytes: number) => void;
  /** Optional dependency injection for headless automated testing. */
  encoderFactory?: (init: {
    output: (chunk: EncodedVideoChunk, meta?: EncodedChunkHandlerMeta) => void;
    error: (error: Error) => void;
  }) => VideoEncoderLike;
  muxerFactory?: (codec: ResolvedCodecProfile, fps: number) => MuxedVideoSinkLike;
}

export class ExportAbortedError extends Error {
  constructor(message = 'Video export was cancelled.') {
    super(message);
    this.name = 'ExportAbortedError';
  }
}

function createMediabunnySink(codec: ResolvedCodecProfile, fps: number): MuxedVideoSinkLike {
  if (codec.mediabunnyCodec === 'mediarecorder') {
    throw new Error('Cannot create a WebCodecs muxer sink for MediaRecorder fallback.');
  }

  const target = new BufferTarget();
  const format =
    codec.container === 'mp4'
      ? new Mp4OutputFormat({ fastStart: 'in-memory' })
      : new WebMOutputFormat();
  const output = new Output({ format, target });
  const videoSource = new EncodedVideoPacketSource(codec.mediabunnyCodec);
  output.addVideoTrack(videoSource, { frameRate: fps });

  return {
    container: codec.container,
    start: async () => {
      await output.start();
    },
    addChunk: async (chunk: EncodedVideoChunk, meta?: EncodedChunkHandlerMeta) => {
      const packet = EncodedPacket.fromEncodedChunk(chunk);
      await videoSource.add(packet, meta as EncodedVideoChunkMetadata | undefined);
    },
    finalize: async () => {
      await output.finalize();
      const buffer = target.buffer;
      if (!buffer || buffer.byteLength === 0) {
        throw new Error('Video encoder produced an empty output file.');
      }
      return { buffer, byteLength: buffer.byteLength };
    },
    cancel: async () => {
      if (output.state === 'started' || output.state === 'pending') {
        try {
          await output.cancel();
        } catch {
          // Best-effort cancellation cleanup
        }
      }
    },
  };
}

/**
 * Incremental WebCodecs + Mediabunny encoder session.
 * - Keeps raw VideoFrame memory strictly bounded via encoder queue backpressure.
 * - Muxes chunks sequentially into MP4 or WebM as soon as the encoder emits them.
 * - Always closes VideoFrames and releases encoder/muxer resources on error or cancel.
 */
export class WebCodecsMuxedEncoder {
  private readonly options: WebCodecsSessionOptions;
  private readonly maxQueueSize: number;
  private readonly keyFrameInterval: number;
  private sink: MuxedVideoSinkLike;
  private encoder: VideoEncoderLike | null = null;
  private muxChain: Promise<void> = Promise.resolve();
  private fatalError: Error | null = null;
  private encodedBytes = 0;
  private framesSubmitted = 0;
  private started = false;
  private closed = false;

  constructor(options: WebCodecsSessionOptions) {
    this.options = options;
    this.maxQueueSize = Math.max(1, options.maxQueueSize ?? 4);
    this.keyFrameInterval = Math.max(
      1,
      options.keyFrameIntervalFrames ?? Math.round(options.fps * 2),
    );
    this.sink = options.muxerFactory
      ? options.muxerFactory(options.codec, options.fps)
      : createMediabunnySink(options.codec, options.fps);
  }

  get totalEncodedBytes(): number {
    return this.encodedBytes;
  }

  get submittedFrames(): number {
    return this.framesSubmitted;
  }

  private assertHealthy(): void {
    if (this.options.signal?.aborted) {
      throw new ExportAbortedError();
    }
    if (this.fatalError) {
      throw this.fatalError;
    }
    if (this.closed) {
      throw new Error('Video encoder session is already closed.');
    }
  }

  async init(): Promise<void> {
    this.assertHealthy();
    if (this.started) return;

    const { width, height, fps, bitrate, codec } = this.options;
    if (codec.mode !== 'webcodecs-offline') {
      throw new Error('Unsupported codec mode for WebCodecsMuxedEncoder.');
    }

    await this.sink.start();
    this.assertHealthy();

    const onOutput = (chunk: EncodedVideoChunk, meta?: EncodedChunkHandlerMeta) => {
      if (this.closed || this.fatalError) return;
      const chunkBytes = typeof chunk.byteLength === 'number' ? chunk.byteLength : 0;
      this.encodedBytes += chunkBytes;
      this.options.onEncodedBytes?.(this.encodedBytes);

      // Serialize packet insertion to preserve strict decode order.
      this.muxChain = this.muxChain
        .then(async () => {
          if (this.closed || this.fatalError) return;
          await this.sink.addChunk(chunk, meta);
        })
        .catch((err) => {
          if (!this.fatalError) {
            this.fatalError =
              err instanceof Error ? err : new Error('Failed to write encoded video packet.');
          }
        });
    };

    const onError = (err: Error) => {
      if (!this.fatalError) {
        this.fatalError = err instanceof Error ? err : new Error(String(err));
      }
    };

    const enc = this.options.encoderFactory
      ? this.options.encoderFactory({ output: onOutput, error: onError })
      : new VideoEncoder({
          output: (chunk, meta) =>
            onOutput(chunk, meta as EncodedChunkHandlerMeta | undefined),
          error: (e) => onError(e),
        });

    this.encoder = enc;

    try {
      const config: VideoEncoderConfig = {
        codec: codec.codecString,
        width,
        height,
        bitrate,
        framerate: fps,
        bitrateMode: 'variable',
        latencyMode: 'quality',
        ...(codec.mediabunnyCodec === 'avc' ? { avc: { format: 'avc' as const } } : {}),
      };
      enc.configure(config);
      this.started = true;
    } catch (err) {
      await this.abort();
      throw err instanceof Error
        ? new Error(`Failed to initialize video encoder (${codec.codecLabel}): ${err.message}`)
        : new Error(`Failed to initialize video encoder (${codec.codecLabel}).`);
    }
  }

  private async waitForQueueCapacity(): Promise<void> {
    while (this.encoder && this.encoder.encodeQueueSize >= this.maxQueueSize) {
      this.assertHealthy();
      await new Promise<void>((resolve) => {
        if (typeof setTimeout === 'function') {
          setTimeout(resolve, 6);
        } else {
          resolve();
        }
      });
    }
  }

  /**
   * Encodes a single VideoFrame deterministically and ALWAYS closes the frame
   * before returning so GPU/RAM memory stays bounded across long exports.
   */
  async encodeFrame(frame: VideoFrameLike, forceKeyFrame = false): Promise<void> {
    try {
      this.assertHealthy();
      if (!this.started || !this.encoder) {
        throw new Error('Video encoder session has not been initialized.');
      }

      await this.waitForQueueCapacity();
      this.assertHealthy();

      const keyFrame =
        forceKeyFrame ||
        this.framesSubmitted === 0 ||
        this.framesSubmitted % this.keyFrameInterval === 0;
      this.encoder.encode(frame, { keyFrame });
      this.framesSubmitted += 1;
    } finally {
      try {
        frame.close();
      } catch {
        // Ignore double-close errors during teardown
      }
    }
  }

  /** Flushes pending encoder frames, awaits sequential muxing, and returns the final Blob. */
  async finalize(): Promise<{ blob: Blob; byteLength: number }> {
    this.assertHealthy();
    if (!this.encoder || !this.started) {
      throw new Error('Video encoder session was not started.');
    }

    try {
      await this.encoder.flush();
      await this.muxChain;
      this.assertHealthy();

      const { buffer, byteLength } = await this.sink.finalize();
      const blob = new Blob([buffer], { type: this.options.codec.mimeType });
      return { blob, byteLength };
    } finally {
      this.closeEncoderSafe();
      this.closed = true;
    }
  }

  /** Releases encoder and muxer buffers immediately on error or cancellation. */
  async abort(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.closeEncoderSafe();
    await this.sink.cancel();
    // Drain any in-flight mux promises quietly so there are no unhandled rejections
    await this.muxChain.catch(() => undefined);
  }

  private closeEncoderSafe(): void {
    const enc = this.encoder;
    this.encoder = null;
    if (!enc) return;
    try {
      if (enc.state !== 'closed') {
        enc.close();
      }
    } catch {
      // Safe best-effort teardown
    }
  }
}

export interface VideoDownloadResource {
  readonly url: string;
  readonly fileName: string;
  readonly mimeType: 'video/mp4' | 'video/webm';
  readonly extension: 'mp4' | 'webm';
  readonly byteSize: number;
  readonly isRevoked: () => boolean;
  readonly revoke: () => void;
}

export interface VideoShareOutcome {
  status: 'shared' | 'cancelled' | 'unsupported' | 'failed';
  message?: string;
}

export interface VideoDownloadDeps {
  createObjectURL?: (blob: Blob) => string;
  revokeObjectURL?: (url: string) => void;
  createAnchor?: () => HTMLAnchorElement;
  appendAnchor?: (anchor: HTMLAnchorElement) => void;
  removeAnchor?: (anchor: HTMLAnchorElement) => void;
}

/** Normalizes any codec-qualified MIME string to its canonical container MIME type. */
export function normalizeVideoMimeType(
  mimeType: string | undefined,
  extension: 'mp4' | 'webm',
): 'video/mp4' | 'video/webm' {
  const base = (mimeType ?? '').split(';')[0].trim().toLowerCase();
  if (base === 'video/mp4') return 'video/mp4';
  if (base === 'video/webm') return 'video/webm';
  return extension === 'mp4' ? 'video/mp4' : 'video/webm';
}

/** Ensures the downloaded filename always ends with the honest container extension. */
export function ensureMatchingExtension(
  fileName: string,
  extension: 'mp4' | 'webm',
): string {
  const trimmed = fileName.trim();
  const base = trimmed || 'open-cartoon-studio';
  const expected = `.${extension}`;
  if (base.toLowerCase().endsWith(expected)) {
    return base;
  }
  const stripped = base.replace(/\.(mp4|webm)$/i, '');
  return `${stripped || 'open-cartoon-studio'}${expected}`;
}

/** Detects whether the app is running inside a cross-origin or nested preview iframe. */
export function detectEmbeddedPreviewContext(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

/**
 * Creates a persistent Blob URL resource tied to the lifetime of a completed export.
 * Unlike ephemeral click-and-revoke helpers, this URL stays valid until the user
 * closes the export dialog, starts a new export, or clicks Export Again—preventing
 * premature revocation on slow Android browsers or permission prompts.
 */
export function createVideoDownloadResource(
  blob: Blob,
  fileName: string,
  extension: 'mp4' | 'webm',
  deps?: Pick<VideoDownloadDeps, 'createObjectURL' | 'revokeObjectURL'>,
): VideoDownloadResource {
  if (!blob || blob.size <= 0) {
    throw new Error('The exported video file is empty and cannot be downloaded.');
  }
  const createUrl = deps?.createObjectURL ?? ((b: Blob) => URL.createObjectURL(b));
  const revokeUrl = deps?.revokeObjectURL ?? ((u: string) => URL.revokeObjectURL(u));

  const mimeType = normalizeVideoMimeType(blob.type, extension);
  const safeFileName = ensureMatchingExtension(fileName, extension);
  const normalizedBlob = blob.type === mimeType ? blob : new Blob([blob], { type: mimeType });
  const url = createUrl(normalizedBlob);
  if (!url) {
    throw new Error('Could not generate a browser download URL for the exported video.');
  }

  let revoked = false;
  return {
    url,
    fileName: safeFileName,
    mimeType,
    extension,
    byteSize: normalizedBlob.size,
    isRevoked: () => revoked,
    revoke: () => {
      if (revoked) return;
      revoked = true;
      try {
        revokeUrl(url);
      } catch {
        // Ignore teardown errors on already-released URLs
      }
    },
  };
}

/**
 * Triggers a browser download using an existing managed VideoDownloadResource.
 * Never revokes the resource URL so Android download managers and user prompts
 * always have a valid stream to read from.
 */
export function triggerResourceDownload(
  resource: VideoDownloadResource,
  deps?: Pick<VideoDownloadDeps, 'createAnchor' | 'appendAnchor' | 'removeAnchor'>,
): void {
  if (resource.isRevoked()) {
    throw new Error('The video download link has expired. Please export the video again.');
  }
  const makeAnchor = deps?.createAnchor ?? (() => document.createElement('a'));
  const append = deps?.appendAnchor ?? ((el: HTMLAnchorElement) => document.body.appendChild(el));
  const remove = deps?.removeAnchor ?? ((el: HTMLAnchorElement) => {
    if (el.parentNode) el.parentNode.removeChild(el);
  });

  const anchor = makeAnchor();
  anchor.href = resource.url;
  anchor.download = resource.fileName;
  anchor.rel = 'noopener noreferrer';
  anchor.style.display = 'none';

  append(anchor);
  try {
    anchor.click();
  } finally {
    remove(anchor);
  }
}

/** Checks whether the current browser supports sharing/saving a video File via Web Share API. */
export function canShareVideoResource(
  extension: 'mp4' | 'webm',
  mimeType: 'video/mp4' | 'video/webm',
): boolean {
  if (
    typeof navigator === 'undefined' ||
    typeof navigator.share !== 'function' ||
    typeof navigator.canShare !== 'function' ||
    typeof File === 'undefined'
  ) {
    return false;
  }
  try {
    const probe = new File([new Uint8Array([0])], `probe.${extension}`, { type: mimeType });
    return navigator.canShare({ files: [probe] });
  } catch {
    return false;
  }
}

/**
 * Invokes the native browser share/save sheet (useful on Android Chrome & preview iframes
 * where direct anchor downloads may be blocked by sandbox policies).
 */
export async function shareVideoResource(
  blob: Blob,
  resource: VideoDownloadResource,
  title = 'Exported Animation',
): Promise<VideoShareOutcome> {
  if (
    typeof navigator === 'undefined' ||
    typeof navigator.share !== 'function' ||
    typeof File === 'undefined'
  ) {
    return {
      status: 'unsupported',
      message: 'Sharing or native save sheet is not supported in this browser.',
    };
  }
  if (resource.isRevoked()) {
    return {
      status: 'failed',
      message: 'The exported video is no longer available. Please export again.',
    };
  }

  try {
    const file = new File([blob], resource.fileName, { type: resource.mimeType });
    if (typeof navigator.canShare === 'function' && !navigator.canShare({ files: [file] })) {
      return {
        status: 'unsupported',
        message: `This browser cannot share .${resource.extension} files directly.`,
      };
    }
    await navigator.share({
      title,
      files: [file],
    });
    return { status: 'shared' };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return { status: 'cancelled' };
    }
    return {
      status: 'failed',
      message: err instanceof Error ? err.message : 'Could not open the share/save sheet.',
    };
  }
}

/**
 * Backwards-compatible standalone download helper for callers without a managed
 * VideoDownloadResource. Uses a generous 60s revocation delay so slower mobile
 * downloads are not cut off mid-stream.
 */
export function downloadVideoBlob(blob: Blob, fileName: string): void {
  const lower = fileName.toLowerCase();
  const ext: 'mp4' | 'webm' = lower.endsWith('.webm') ? 'webm' : 'mp4';
  const resource = createVideoDownloadResource(blob, fileName, ext);
  try {
    triggerResourceDownload(resource);
  } finally {
    window.setTimeout(() => resource.revoke(), 60_000);
  }
}
