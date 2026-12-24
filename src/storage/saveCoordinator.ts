import { StudioProject } from '../types/studio';

export type SaveStatus = 'idle' | 'dirty' | 'saving' | 'saved' | 'error';

export interface SaveCoordinatorState {
  status: SaveStatus;
  hasUnsavedChanges: boolean;
  lastError: string | null;
  revision: number;
  lastSavedRevision: number;
  inFlight: boolean;
  errorPaused: boolean;
}

export interface SaveCoordinatorResult {
  ok: boolean;
  error?: string;
  /** True when the save finished while still on the same project epoch. */
  sameEpoch: boolean;
  /** True when no further unsaved edits remain for the active epoch. */
  fullySynced: boolean;
}

type PersistFn = (project: StudioProject) => Promise<StudioProject>;
type StateListener = (state: SaveCoordinatorState) => void;

/**
 * Serializes manual and automatic saves for the active project.
 * Guarantees:
 *  - No overlapping IndexedDB writes.
 *  - An older async write can never clear dirty state for newer edits or a switched project.
 *  - Failed writes preserve dirty state and pause repeated autosaves until the next edit or retry.
 */
export class SaveCoordinator {
  private readonly persistFn: PersistFn;
  private readonly onStateChange?: StateListener;

  private epoch = 0;
  private revision = 0;
  private lastSavedRevision = 0;
  private inFlight = false;
  private queued = false;
  private status: SaveStatus = 'idle';
  private lastError: string | null = null;
  private errorPaused = false;
  private activeChain: Promise<SaveCoordinatorResult> | null = null;
  private pendingSnapshotGetter: (() => StudioProject) | null = null;
  private pendingOnSaved:
    | ((saved: StudioProject, submitted: StudioProject, sameEpoch: boolean) => void | Promise<void>)
    | null = null;

  constructor(persistFn: PersistFn, onStateChange?: StateListener) {
    this.persistFn = persistFn;
    this.onStateChange = onStateChange;
  }

  getState(): SaveCoordinatorState {
    return {
      status: this.status,
      hasUnsavedChanges: this.revision > this.lastSavedRevision,
      lastError: this.lastError,
      revision: this.revision,
      lastSavedRevision: this.lastSavedRevision,
      inFlight: this.inFlight,
      errorPaused: this.errorPaused,
    };
  }

  private emit(): void {
    this.onStateChange?.(this.getState());
  }

  markDirty(): void {
    this.revision += 1;
    this.errorPaused = false;
    this.lastError = null;
    if (!this.inFlight) {
      this.status = 'dirty';
    }
    this.emit();
  }

  /**
   * Resets tracking when switching to a new, loaded, or imported project.
   * Bumps `epoch` so any in-flight save from the previous project cannot overwrite UI state.
   */
  reset(isDirty = false): void {
    this.epoch += 1;
    this.revision = isDirty ? 1 : 0;
    this.lastSavedRevision = 0;
    this.queued = false;
    this.errorPaused = false;
    this.lastError = null;
    this.pendingSnapshotGetter = null;
    this.pendingOnSaved = null;
    this.status = isDirty ? 'dirty' : 'idle';
    this.emit();
  }

  /**
   * Starts a save or queues a follow-up write if one is already running.
   * Resolves once the active save chain completes.
   */
  requestSave(
    getSnapshot: () => StudioProject,
    onSaved?: (saved: StudioProject, submitted: StudioProject, sameEpoch: boolean) => void | Promise<void>,
  ): Promise<SaveCoordinatorResult> {
    this.pendingSnapshotGetter = getSnapshot;
    if (onSaved) {
      this.pendingOnSaved = onSaved;
    }

    if (this.inFlight && this.activeChain) {
      this.queued = true;
      return this.activeChain;
    }

    this.inFlight = true;
    this.errorPaused = false;
    this.lastError = null;
    this.status = 'saving';
    this.emit();

    const runLoop = async (): Promise<SaveCoordinatorResult> => {
      let lastResult: SaveCoordinatorResult = {
        ok: true,
        sameEpoch: true,
        fullySynced: this.revision <= this.lastSavedRevision,
      };

      try {
        // Loop at most until no further edits arrived during the in-flight write.
        while (true) {
          this.queued = false;
          const epochAtStart = this.epoch;
          const revAtStart = this.revision;
          const getter = this.pendingSnapshotGetter ?? getSnapshot;
          const callback = this.pendingOnSaved;
          const snapshot = getter();

          try {
            const saved = await this.persistFn(snapshot);
            const sameEpoch = epochAtStart === this.epoch;

            if (sameEpoch) {
              this.lastSavedRevision = Math.max(this.lastSavedRevision, revAtStart);
            }

            if (callback) {
              try {
                await callback(saved, snapshot, sameEpoch);
              } catch {
                // Post-save hooks (e.g., orphan cleanup) must never turn a committed save into a failure.
              }
            }

            const fullySynced = sameEpoch && this.revision <= this.lastSavedRevision;
            lastResult = { ok: true, sameEpoch, fullySynced };

            if (sameEpoch && (this.queued || this.revision > revAtStart)) {
              this.status = 'saving';
              this.emit();
              continue;
            }
            break;
          } catch (err) {
            const sameEpoch = epochAtStart === this.epoch;
            const message =
              err instanceof Error ? err.message : 'Failed to save project to browser storage.';
            lastResult = {
              ok: false,
              error: message,
              sameEpoch,
              fullySynced: false,
            };
            if (sameEpoch) {
              this.lastError = message;
              this.errorPaused = true;
              this.status = 'error';
            }
            break;
          }
        }
      } finally {
        this.inFlight = false;
        this.queued = false;
        this.activeChain = null;
        if (lastResult.sameEpoch) {
          if (lastResult.ok) {
            if (this.revision > this.lastSavedRevision) {
              this.status = 'dirty';
            } else {
              this.status = 'saved';
              this.lastError = null;
              this.errorPaused = false;
            }
          } else {
            this.status = 'error';
          }
        }
        this.emit();
      }

      return lastResult;
    };

    this.activeChain = runLoop();
    return this.activeChain;
  }
}
