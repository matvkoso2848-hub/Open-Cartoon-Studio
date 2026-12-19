import { useEffect, useRef, useState } from 'react';
import { FolderOpen, Trash2, Upload, X } from 'lucide-react';
import { ProjectSummary } from '../types/studio';
import { deleteProject, listProjects } from '../storage/projectStore';

interface ProjectsModalProps {
  open: boolean;
  currentProjectId: string;
  onClose: () => void;
  onLoadProject: (projectId: string) => void;
  onImportProjectJSON: (file: File) => void;
}

export function ProjectsModal({
  open,
  currentProjectId,
  onClose,
  onLoadProject,
  onImportProjectJSON,
}: ProjectsModalProps) {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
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
      refresh();
    }
  }, [open]);

  if (!open) return null;

  const handleDelete = async (id: string) => {
    try {
      await deleteProject(id);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete saved project.');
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
          {loading ? (
            <div className="py-10 text-center text-xs text-[#8f97a8]">
              Reading browser storage...
            </div>
          ) : error ? (
            <div className="rounded border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">
              {error}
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
                const dateLabel = new Date(item.updatedAt).toLocaleString(undefined, {
                  month: 'short',
                  day: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                });
                return (
                  <li
                    key={item.id}
                    className="flex items-center justify-between gap-3 py-2.5 first:pt-1 last:pb-1"
                  >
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
                        onClick={() => {
                          onLoadProject(item.id);
                          onClose();
                        }}
                        className="inline-flex h-8 items-center gap-1.5 rounded bg-amber-500 px-3 text-xs font-semibold text-[#15171c] hover:bg-amber-400"
                      >
                        <FolderOpen className="h-3.5 w-3.5" />
                        <span>Open</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(item.id)}
                        aria-label={`Delete ${item.name}`}
                        title="Delete saved project"
                        className="inline-flex h-8 w-8 items-center justify-center rounded border border-[#323947] text-[#9aa3b5] hover:border-rose-500/60 hover:text-rose-300"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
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
