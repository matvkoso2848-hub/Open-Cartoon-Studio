import { useRef } from 'react';
import {
  Box,
  Circle,
  Copy,
  Cylinder,
  Eye,
  EyeOff,
  Package,
  Trash2,
  Upload,
  User,
} from 'lucide-react';
import { PrimitiveKind, SceneObjectData } from '../types/studio';

interface SceneHierarchyProps {
  objects: SceneObjectData[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onToggleVisibility: (id: string) => void;
  onDuplicate?: (id: string) => void;
  onDelete: (id: string) => void;
  onAddHumanoid: () => void;
  onAddPrimitive: (kind: PrimitiveKind) => void;
  onImportModelFile: (file: File) => void;
}

function ObjectIcon({ kind }: { kind: SceneObjectData['kind'] }) {
  switch (kind) {
    case 'humanoid':
      return <User className="h-3.5 w-3.5 shrink-0 text-amber-400" />;
    case 'gltf':
      return <Package className="h-3.5 w-3.5 shrink-0 text-sky-400" />;
    case 'sphere':
      return <Circle className="h-3.5 w-3.5 shrink-0 text-[#9aa4b5]" />;
    case 'cylinder':
      return <Cylinder className="h-3.5 w-3.5 shrink-0 text-[#9aa4b5]" />;
    case 'box':
    default:
      return <Box className="h-3.5 w-3.5 shrink-0 text-[#9aa4b5]" />;
  }
}

export function SceneHierarchy({
  objects,
  selectedId,
  onSelect,
  onToggleVisibility,
  onDuplicate,
  onDelete,
  onAddHumanoid,
  onAddPrimitive,
  onImportModelFile,
}: SceneHierarchyProps) {
  const fileRef = useRef<HTMLInputElement>(null);

  const handleFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) onImportModelFile(file);
    e.target.value = '';
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#1b1f27]">
      <input
        ref={fileRef}
        type="file"
        accept=".glb,.gltf"
        className="hidden"
        onChange={handleFile}
      />

      {/* Section Header */}
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-[#2c313d] px-3">
        <h2 className="text-xs font-semibold tracking-wide text-[#e2e6ee]">Scene</h2>
        <span className="font-mono-num text-[11px] text-[#8a93a5]">
          {objects.length} {objects.length === 1 ? 'item' : 'items'}
        </span>
      </div>

      {/* Add / Import Quick Row */}
      <div className="grid shrink-0 grid-cols-5 gap-1 border-b border-[#2c313d] p-2">
        <button
          type="button"
          onClick={onAddHumanoid}
          title="Add sample humanoid"
          aria-label="Add sample humanoid character"
          className="flex h-9 flex-col items-center justify-center rounded border border-[#2f3644] bg-[#222732] text-[#cfd4de] transition-colors hover:border-amber-500/60 hover:text-amber-300"
        >
          <User className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => onAddPrimitive('box')}
          title="Add box prop"
          aria-label="Add box"
          className="flex h-9 flex-col items-center justify-center rounded border border-[#2f3644] bg-[#222732] text-[#cfd4de] transition-colors hover:border-[#4c556a] hover:text-white"
        >
          <Box className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => onAddPrimitive('sphere')}
          title="Add sphere prop"
          aria-label="Add sphere"
          className="flex h-9 flex-col items-center justify-center rounded border border-[#2f3644] bg-[#222732] text-[#cfd4de] transition-colors hover:border-[#4c556a] hover:text-white"
        >
          <Circle className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => onAddPrimitive('cylinder')}
          title="Add cylinder prop"
          aria-label="Add cylinder"
          className="flex h-9 flex-col items-center justify-center rounded border border-[#2f3644] bg-[#222732] text-[#cfd4de] transition-colors hover:border-[#4c556a] hover:text-white"
        >
          <Cylinder className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          title="Import GLB / GLTF model"
          aria-label="Import GLB or GLTF model"
          className="flex h-9 flex-col items-center justify-center rounded border border-amber-500/40 bg-amber-500/10 text-amber-300 transition-colors hover:bg-amber-500/20"
        >
          <Upload className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Outliner List */}
      <div className="studio-scroll flex-1 overflow-y-auto p-1.5">
        {objects.length === 0 ? (
          <div className="px-3 py-8 text-center text-xs text-[#8a93a5]">
            <p className="mb-1 text-[#b7becb]">No objects in scene</p>
            <p>Add a character, prop, or import a GLB/GLTF model above.</p>
          </div>
        ) : (
          <ul className="flex flex-col gap-0.5" role="listbox" aria-label="Scene objects">
            {objects.map((obj) => {
              const isSelected = obj.id === selectedId;
              return (
                <li key={obj.id}>
                  <div
                    role="option"
                    aria-selected={isSelected}
                    onClick={() => onSelect(obj.id)}
                    className={`group flex h-11 cursor-pointer items-center gap-2 rounded px-2 transition-colors md:h-9 ${
                      isSelected
                        ? 'bg-amber-500/18 text-[#f7f8fb] ring-1 ring-inset ring-amber-500/45'
                        : 'text-[#c9cfd9] hover:bg-[#242934]'
                    }`}
                  >
                    <ObjectIcon kind={obj.kind} />
                    <span
                      className={`min-w-0 flex-1 truncate text-xs font-medium ${
                        obj.visible ? '' : 'opacity-45 line-through'
                      }`}
                    >
                      {obj.name}
                    </span>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleVisibility(obj.id);
                      }}
                      title={obj.visible ? 'Hide object' : 'Show object'}
                      aria-label={obj.visible ? `Hide ${obj.name}` : `Show ${obj.name}`}
                      className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded text-[#8c95a6] hover:bg-[#2e3443] hover:text-white md:h-7 md:w-7"
                    >
                      {obj.visible ? (
                        <Eye className="h-4 w-4 md:h-3.5 md:w-3.5" />
                      ) : (
                        <EyeOff className="h-4 w-4 md:h-3.5 md:w-3.5" />
                      )}
                    </button>

                    {onDuplicate && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDuplicate(obj.id);
                        }}
                        title={`Duplicate ${obj.name}`}
                        aria-label={`Duplicate ${obj.name}`}
                        className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded text-[#8c95a6] hover:bg-[#2e3443] hover:text-white md:h-7 md:w-7"
                      >
                        <Copy className="h-3.5 w-3.5 md:h-3 md:w-3" />
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDelete(obj.id);
                      }}
                      title={`Delete ${obj.name}`}
                      aria-label={`Delete ${obj.name}`}
                      className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded text-[#8c95a6] hover:bg-rose-500/20 hover:text-rose-300 md:h-7 md:w-7"
                    >
                      <Trash2 className="h-4 w-4 md:h-3.5 md:w-3.5" />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Subtle footer tip */}
      <div className="shrink-0 border-t border-[#2c313d] px-3 py-2 text-[11px] text-[#838b9c]">
        Supports <span className="text-[#b5bcc9]">.glb</span> &amp; self-contained{' '}
        <span className="text-[#b5bcc9]">.gltf</span>
      </div>
    </div>
  );
}
