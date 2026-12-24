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

/**
 * Triggers a clean browser file download for an exported video Blob without leaving
 * stale object URLs in memory.
 */
export function downloadVideoBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}
