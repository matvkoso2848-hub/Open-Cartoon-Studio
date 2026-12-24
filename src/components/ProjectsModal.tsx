import { useEffect, useRef, useState } from 'react';
import { FolderOpen, Trash2, Upload, X } from 'lucide-react';
import { ProjectSummary } from '../types/studio';
import { deleteProject, listProjects } from '../storage/projectStore';

interface ProjectsModalProps {
  open: boolean;
  currentProjectId: string;
  protectedAssetIds?: Iterable<string>;
  onClose: () => void;
  onLoadProject: (projectId: string, projectName?: string) => void;
  onImportProjectJSON: (file: File) => void;
  onProjectDeleted?: (projectId: string, result: { deletedAssetIds: string[]; retainedAssetIds: string[] }) => void;
}

export function ProjectsModal({
  open,
  currentProjectId,
  protectedAssetIds,
  onClose,
  onLoadProject,
  onImportProjectJSON,
  onProjectDeleted,
}: ProjectsModalProps) {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const jsonInputRef = useRef<HTMLInputElement>(null);

  const refresh = async () => {
    setLoading(true);
    setError(null);
    try {
      const items = await listProjects();
      setProjects(items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read saved projects.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) {
      setConfirmDeleteId(null);
      setNotice(null);
      refresh();
    }
  }, [open]);

  if (!open) return null;

  const handleConfirmDelete = async (item: ProjectSummary) => {
    setDeletingId(item.id);
    setError(null);
    setNotice(null);
    try {
      const result = await deleteProject(item.id, { protectedAssetIds });
      setConfirmDeleteId(null);
      onProjectDeleted?.(item.id, result);
      await refresh();
      if (result.retainedAssetIds.length > 0) {
        setNotice(
          `Deleted "${item.name}". Kept ${result.retainedAssetIds.length} shared 3D model${result.retainedAssetIds.length === 1 ? '' : 's'} used elsewhere.`,
        );
      } else {
        setNotice(`Deleted "${item.name}".`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete saved project.');
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ocs-load-modal-title"
      onClick={onClose}
    >
      <div
        className="flex max-h-[82vh] w-full max-w-lg flex-col overflow-hidden rounded-lg border border-[#343b49] bg-[#1a1d24] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <input
          ref={jsonInputRef}
          type="file"
          accept=".json,.ocs.json"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) {
              onImportProjectJSON(file);
              onClose();
            }
            e.target.value = '';
          }}
        />

        <div className="flex h-12 shrink-0 items-center justify-between border-b border-[#2c313d] px-4">
          <h2 id="ocs-load-modal-title" className="font-display text-sm font-semibold text-[#f0f2f6]">
            Saved Projects
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="inline-flex h-8 w-8 items-center justify-center rounded text-[#9aa3b5] hover:bg-[#272d39] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="studio-scroll flex-1 overflow-y-auto p-3">
          {error && (
            <div className="mb-2 rounded border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">
              {error}
            </div>
          )}
          {notice && !error && (
            <div className="mb-2 rounded border border-emerald-500/35 bg-emerald-500/10 p-2.5 text-xs text-emerald-200">
              {notice}
            </div>
          )}
          {loading ? (
            <div className="py-10 text-center text-xs text-[#8f97a8]">
              Reading browser storage...
            </div>
          ) : projects.length === 0 ? (
            <div className="py-10 text-center text-xs text-[#8f97a8]">
              <p className="mb-1 text-[#cbd1dc]">No saved projects yet</p>
              <p>Click Save in the top toolbar to store your current scene in IndexedDB.</p>
            </div>
          ) : (
            <ul className="divide-y divide-[#282d39]">
              {projects.map((item) => {
                const isActive = item.id === currentProjectId;
                const isConfirming = confirmDeleteId === item.id;
                const isDeleting = deletingId === item.id;
                const dateLabel = new Date(item.updatedAt).toLocaleString(undefined, {
                  month: 'short',
                  day: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                });
                return (
                  <li
                    key={item.id}
                    className="py-2.5 first:pt-1 last:pb-1"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-sm font-medium text-[#e8eaee]">
                            {item.name}
                          </span>
                          {isActive && (
                            <span className="text-[11px] text-amber-400">Open</span>
                          )}
                        </div>
                        <div className="font-mono-num mt-0.5 text-[11px] text-[#8d96a8]">
                          {item.objectCount} {item.objectCount === 1 ? 'object' : 'objects'} ·{' '}
                          {item.keyframeCount} {item.keyframeCount === 1 ? 'keyframe' : 'keyframes'} ·{' '}
                          {item.duration}f @ {item.fps}fps · {dateLabel}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          disabled={isDeleting}
                          onClick={() => {
                            onLoadProject(item.id, item.name);
                            onClose();
                          }}
                          className="inline-flex h-8 items-center gap-1.5 rounded bg-amber-500 px-3 text-xs font-semibold text-[#15171c] hover:bg-amber-400 disabled:opacity-60"
                        >
                          <FolderOpen className="h-3.5 w-3.5" />
                          <span>Open</span>
                        </button>
                        <button
                          type="button"
                          disabled={isDeleting}
                          onClick={() => setConfirmDeleteId(isConfirming ? null : item.id)}
                          aria-label={`Delete ${item.name}`}
                          title="Delete saved project"
                          className={`inline-flex h-8 w-8 items-center justify-center rounded border transition-colors disabled:opacity-60 ${
                            isConfirming
                              ? 'border-rose-500/70 bg-rose-500/15 text-rose-200'
                              : 'border-[#323947] text-[#9aa3b5] hover:border-rose-500/60 hover:text-rose-300'
                          }`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    {isConfirming && (
                      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-100">
                        <span className="leading-snug">
                          Delete <strong>{item.name}</strong>? Shared 3D models used by other projects or the open scene are kept.
                        </span>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            disabled={isDeleting}
                            onClick={() => setConfirmDeleteId(null)}
                            className="h-7 rounded px-2.5 font-medium text-[#d8dce4] hover:bg-[#252a35] disabled:opacity-60"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={isDeleting}
                            onClick={() => handleConfirmDelete(item)}
                            className="h-7 rounded bg-rose-600 px-2.5 font-semibold text-white hover:bg-rose-500 disabled:opacity-60"
                          >
                            {isDeleting ? 'Deleting...' : 'Delete'}
                          </button>
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[#2c313d] bg-[#161920] px-4 py-2.5">
          <button
            type="button"
            onClick={() => jsonInputRef.current?.click()}
            className="inline-flex h-8 items-center gap-1.5 rounded border border-[#353c4a] px-3 text-xs font-medium text-[#d8dce4] hover:bg-[#242934]"
          >
            <Upload className="h-3.5 w-3.5" />
            <span>Import JSON File</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-8 items-center rounded px-3 text-xs font-medium text-[#9aa3b5] hover:bg-[#242934] hover:text-white"
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
