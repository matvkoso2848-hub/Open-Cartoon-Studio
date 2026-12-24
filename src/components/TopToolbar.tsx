import { useRef, useState } from 'react';
import {
  Download,
  FilePlus2,
  Film,
  FolderOpen,
  Menu,
  Redo2,
  Save,
  Undo2,
  Upload,
  X,
  PanelLeft,
  PanelRight,
} from 'lucide-react';

import { SaveStatus } from '../storage/saveCoordinator';

interface TopToolbarProps {
  projectName: string;
  onProjectNameChange: (name: string) => void;
  hasUnsavedChanges: boolean;
  isSaving: boolean;
  saveStatus?: SaveStatus;
  saveErrorMessage?: string | null;
  onNewProject: () => void;
  onSaveProject: () => void;
  onOpenLoadModal: () => void;
  onExportJSON: () => void;
  onOpenVideoExport?: () => void;
  onImportModelFile: (file: File) => void;
  onImportProjectJSON: (file: File) => void;
  leftPanelOpen: boolean;
  rightPanelOpen: boolean;
  onToggleLeftPanel: () => void;
  onToggleRightPanel: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
  undoLabel?: string | null;
  redoLabel?: string | null;
  onUndo?: () => void;
  onRedo?: () => void;
}

export function TopToolbar({
  projectName,
  onProjectNameChange,
  hasUnsavedChanges,
  isSaving,
  saveStatus = 'idle',
  saveErrorMessage = null,
  onNewProject,
  onSaveProject,
  onOpenLoadModal,
  onExportJSON,
  onOpenVideoExport,
  onImportModelFile,
  onImportProjectJSON,
  leftPanelOpen,
  rightPanelOpen,
  onToggleLeftPanel,
  onToggleRightPanel,
  canUndo = false,
  canRedo = false,
  undoLabel = null,
  redoLabel = null,
  onUndo,
  onRedo,
}: TopToolbarProps) {
  const modelInputRef = useRef<HTMLInputElement>(null);
  const jsonInputRef = useRef<HTMLInputElement>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const handleModelChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      onImportModelFile(file);
    }
    e.target.value = '';
    setMobileMenuOpen(false);
  };

  const handleJsonChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      onImportProjectJSON(file);
    }
    e.target.value = '';
    setMobileMenuOpen(false);
  };

  return (
    <header className="relative z-30 flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[#2c313d] bg-[#181b22] px-3 sm:px-4">
      {/* Hidden file pickers */}
      <input
        ref={modelInputRef}
        type="file"
        accept=".glb,.gltf"
        className="hidden"
        onChange={handleModelChange}
      />
      <input
        ref={jsonInputRef}
        type="file"
        accept=".json,.ocs.json"
        className="hidden"
        onChange={handleJsonChange}
      />

      {/* Zone 1: Brand + Editable Project Title */}
      <div className="flex min-w-0 items-center gap-3">
        <div className="flex shrink-0 items-center gap-2">
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            aria-hidden="true"
            className="shrink-0 text-amber-400"
          >
            <rect x="2.5" y="4.5" width="19" height="15" rx="3" stroke="currentColor" strokeWidth="1.8" />
            <path d="M10 9L15.5 12L10 15V9Z" fill="currentColor" />
          </svg>
          <span className="font-display whitespace-nowrap text-sm font-semibold tracking-tight text-[#f0f2f6] sm:text-[15px]">
            Open Cartoon Studio
          </span>
        </div>

        <span aria-hidden="true" className="hidden h-4 w-px bg-[#2f3542] sm:inline-block" />

        <div className="hidden min-w-0 items-center gap-1.5 sm:flex">
          <input
            type="text"
            aria-label="Project name"
            value={projectName}
            onChange={(e) => onProjectNameChange(e.target.value)}
            className="w-40 rounded bg-transparent px-1.5 py-1 text-xs font-medium text-[#d8dce4] outline-none transition-colors hover:bg-[#222630] focus:bg-[#222630] focus:ring-1 focus:ring-amber-500/60 md:w-48"
          />
          {saveStatus === 'saving' ? (
            <span className="whitespace-nowrap text-[11px] text-[#9aa3b5]" title="Saving to browser storage">
              Saving...
            </span>
          ) : saveStatus === 'error' ? (
            <span
              className="whitespace-nowrap text-[11px] text-rose-400"
              title={saveErrorMessage ?? 'Save failed. Click Save to retry.'}
            >
              Save failed
            </span>
          ) : hasUnsavedChanges ? (
            <span className="whitespace-nowrap text-[11px] text-amber-400/90" title="Unsaved changes">
              Unsaved
            </span>
          ) : saveStatus === 'saved' ? (
            <span className="whitespace-nowrap text-[11px] text-emerald-400/80" title="All changes saved in browser storage">
              Saved
            </span>
          ) : null}
        </div>
      </div>

      {/* Zone 2: Desktop Project Controls */}
      <div className="hidden items-center gap-1.5 lg:flex">
        <button
          type="button"
          onClick={onNewProject}
          title="New Project"
          className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded px-2.5 text-xs font-medium text-[#cfd4de] transition-colors hover:bg-[#252a35] hover:text-white focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-amber-400"
        >
          <FilePlus2 className="h-3.5 w-3.5" />
          <span>New</span>
        </button>

        <button
          type="button"
          onClick={onOpenLoadModal}
          title="Load Saved Project"
          className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded px-2.5 text-xs font-medium text-[#cfd4de] transition-colors hover:bg-[#252a35] hover:text-white focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-amber-400"
        >
          <FolderOpen className="h-3.5 w-3.5" />
          <span>Load</span>
        </button>

        <button
          type="button"
          onClick={onExportJSON}
          title="Export Scene as JSON"
          className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded px-2.5 text-xs font-medium text-[#cfd4de] transition-colors hover:bg-[#252a35] hover:text-white focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-amber-400"
        >
          <Download className="h-3.5 w-3.5" />
          <span>Export JSON</span>
        </button>

        {onOpenVideoExport && (
          <button
            type="button"
            onClick={onOpenVideoExport}
            title="Export Animation as Video (MP4 / WebM)"
            className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded px-2.5 text-xs font-medium text-[#cfd4de] transition-colors hover:bg-[#252a35] hover:text-white focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-amber-400"
          >
            <Film className="h-3.5 w-3.5 text-amber-400" />
            <span>Export Video</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => modelInputRef.current?.click()}
          title="Import GLB or GLTF 3D model"
          className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded border border-[#363d4d] bg-[#222732] px-2.5 text-xs font-medium text-[#e6e9ef] transition-colors hover:border-[#4b556b] hover:bg-[#292f3c] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-amber-400"
        >
          <Upload className="h-3.5 w-3.5 text-amber-400" />
          <span>Import GLB/GLTF</span>
        </button>
      </div>

      {/* Zone 3: Undo/Redo + Save Primary Action + Panel Toggles / Mobile Menu */}
      <div className="flex shrink-0 items-center gap-1.5">
        {onUndo && onRedo && (
          <div className="flex shrink-0 items-center gap-0.5 border-r border-[#2f3542] pr-1.5">
            <button
              type="button"
              onClick={onUndo}
              disabled={!canUndo}
              title={canUndo ? `Undo: ${undoLabel ?? 'Last change'} (Ctrl+Z)` : 'Nothing to undo (Ctrl+Z)'}
              aria-label={canUndo ? `Undo ${undoLabel ?? 'last change'}` : 'Undo unavailable'}
              className="inline-flex h-9 w-9 items-center justify-center rounded text-[#cfd4de] transition-colors hover:bg-[#252a35] hover:text-white disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-[#cfd4de] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-amber-400 sm:h-8 sm:w-8"
            >
              <Undo2 className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
            </button>
            <button
              type="button"
              onClick={onRedo}
              disabled={!canRedo}
              title={canRedo ? `Redo: ${redoLabel ?? 'Last undone change'} (Ctrl+Shift+Z)` : 'Nothing to redo (Ctrl+Shift+Z)'}
              aria-label={canRedo ? `Redo ${redoLabel ?? 'last undone change'}` : 'Redo unavailable'}
              className="inline-flex h-9 w-9 items-center justify-center rounded text-[#cfd4de] transition-colors hover:bg-[#252a35] hover:text-white disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-[#cfd4de] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-amber-400 sm:h-8 sm:w-8"
            >
              <Redo2 className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
            </button>
          </div>
        )}

        <button
          type="button"
          onClick={onSaveProject}
          disabled={isSaving}
          title="Save project to browser IndexedDB"
          className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded bg-amber-500 px-3 text-xs font-semibold text-[#15171c] transition-colors hover:bg-amber-400 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
        >
          <Save className="h-3.5 w-3.5" />
          <span>{isSaving ? 'Saving...' : 'Save'}</span>
        </button>

        <div className="hidden items-center gap-0.5 border-l border-[#2f3542] pl-1.5 md:flex">
          <button
            type="button"
            onClick={onToggleLeftPanel}
            title={leftPanelOpen ? 'Hide Scene panel' : 'Show Scene panel'}
            aria-label="Toggle scene hierarchy panel"
            className={`inline-flex h-8 w-8 items-center justify-center rounded transition-colors ${
              leftPanelOpen
                ? 'bg-[#262c38] text-[#eef0f5]'
                : 'text-[#8c94a5] hover:bg-[#222630] hover:text-[#d8dce4]'
            }`}
          >
            <PanelLeft className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onToggleRightPanel}
            title={rightPanelOpen ? 'Hide Properties panel' : 'Show Properties panel'}
            aria-label="Toggle object properties panel"
            className={`inline-flex h-8 w-8 items-center justify-center rounded transition-colors ${
              rightPanelOpen
                ? 'bg-[#262c38] text-[#eef0f5]'
                : 'text-[#8c94a5] hover:bg-[#222630] hover:text-[#d8dce4]'
            }`}
          >
            <PanelRight className="h-4 w-4" />
          </button>
        </div>

        {/* Mobile & Tablet menu toggle */}
        <button
          type="button"
          onClick={() => setMobileMenuOpen((v) => !v)}
          aria-label="Open project menu"
          className="inline-flex h-9 w-9 items-center justify-center rounded text-[#cfd4de] hover:bg-[#252a35] lg:hidden"
        >
          {mobileMenuOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
        </button>
      </div>

      {/* Collapsible Overflow Menu for Phones / Tablets */}
      {mobileMenuOpen && (
        <>
          <div
            className="fixed inset-0 z-40 lg:hidden"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />
          <div className="absolute right-2 top-13 z-50 w-64 rounded-lg border border-[#343a48] bg-[#1b1f27] p-2 shadow-xl lg:hidden">
          <div className="mb-2 border-b border-[#2b303c] pb-2 sm:hidden">
            <label className="mb-1 block px-2 text-[11px] text-[#8f97a8]">Project Name</label>
            <input
              type="text"
              value={projectName}
              onChange={(e) => onProjectNameChange(e.target.value)}
              className="w-full rounded border border-[#303644] bg-[#14171d] px-2.5 py-2 text-sm text-[#e8eaee] outline-none focus:border-amber-500"
            />
          </div>

          <div className="flex flex-col gap-1">
            <button
              type="button"
              onClick={() => {
                modelInputRef.current?.click();
              }}
              className="flex h-10 w-full items-center gap-2.5 rounded px-2.5 text-left text-sm font-medium text-[#e8eaee] hover:bg-[#252a35]"
            >
              <Upload className="h-4 w-4 text-amber-400" />
              <span>Import GLB / GLTF</span>
            </button>
            <button
              type="button"
              onClick={() => {
                onNewProject();
                setMobileMenuOpen(false);
              }}
              className="flex h-10 w-full items-center gap-2.5 rounded px-2.5 text-left text-sm text-[#cfd4de] hover:bg-[#252a35]"
            >
              <FilePlus2 className="h-4 w-4" />
              <span>New Project</span>
            </button>
            <button
              type="button"
              onClick={() => {
                onOpenLoadModal();
                setMobileMenuOpen(false);
              }}
              className="flex h-10 w-full items-center gap-2.5 rounded px-2.5 text-left text-sm text-[#cfd4de] hover:bg-[#252a35]"
            >
              <FolderOpen className="h-4 w-4" />
              <span>Load Saved Project</span>
            </button>
            {onOpenVideoExport && (
              <button
                type="button"
                onClick={() => {
                  onOpenVideoExport();
                  setMobileMenuOpen(false);
                }}
                className="flex h-10 w-full items-center gap-2.5 rounded px-2.5 text-left text-sm font-medium text-[#e8eaee] hover:bg-[#252a35]"
              >
                <Film className="h-4 w-4 text-amber-400" />
                <span>Export Video (MP4 / WebM)</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                onExportJSON();
                setMobileMenuOpen(false);
              }}
              className="flex h-10 w-full items-center gap-2.5 rounded px-2.5 text-left text-sm text-[#cfd4de] hover:bg-[#252a35]"
            >
              <Download className="h-4 w-4" />
              <span>Export Scene JSON</span>
            </button>
            <button
              type="button"
              onClick={() => {
                jsonInputRef.current?.click();
              }}
              className="flex h-10 w-full items-center gap-2.5 rounded px-2.5 text-left text-sm text-[#cfd4de] hover:bg-[#252a35]"
            >
              <FolderOpen className="h-4 w-4" />
              <span>Import Scene JSON</span>
            </button>
          </div>
        </div>
        </>
      )}
    </header>
  );
}
