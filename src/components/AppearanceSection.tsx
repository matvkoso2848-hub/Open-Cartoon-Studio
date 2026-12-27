import { useState } from 'react';
import { ChevronDown, ChevronRight, Palette, RotateCcw } from 'lucide-react';
import { CharacterAppearance } from '../types/studio';
import {
  APPEARANCE_COLOR_SLOTS,
  APPEARANCE_GROUPS,
  CharacterAppearanceColorKey,
  DEFAULT_CHARACTER_APPEARANCE,
  createDefaultCharacterAppearance,
  isDefaultCharacterAppearance,
  resolveCharacterAppearance,
  sanitizeHexColor,
} from '../engine/characterAppearance';

interface AppearanceSectionProps {
  objectId: string;
  appearance?: CharacterAppearance;
  fallbackJacketColor: string;
  onUpdateAppearance: (
    id: string,
    appearance: CharacterAppearance,
    options?: { label?: string; coalesceKey?: string },
  ) => void;
}

const PREVIEW_DOT_KEYS: CharacterAppearanceColorKey[] = [
  'skinColor',
  'hairColor',
  'irisColor',
  'jacketColor',
  'pantsColor',
];

export function AppearanceSection({
  objectId,
  appearance,
  fallbackJacketColor,
  onUpdateAppearance,
}: AppearanceSectionProps) {
  const [expanded, setExpanded] = useState(false);
  const [activeSlot, setActiveSlot] = useState<CharacterAppearanceColorKey | null>(null);

  const current = resolveCharacterAppearance(appearance, fallbackJacketColor);
  const atDefault = isDefaultCharacterAppearance(current);

  const handleSetColor = (
    key: CharacterAppearanceColorKey,
    label: string,
    nextRaw: string,
    coalesce = true,
  ) => {
    const safe = sanitizeHexColor(nextRaw, current[key]);
    if (safe === current[key]) return;
    onUpdateAppearance(
      objectId,
      { ...current, [key]: safe },
      {
        label: `Change ${label.toLowerCase()} colour`,
        coalesceKey: coalesce ? `appearance:${objectId}:${key}` : undefined,
      },
    );
  };

  const handleResetSlot = (key: CharacterAppearanceColorKey, label: string) => {
    const defaultHex = DEFAULT_CHARACTER_APPEARANCE[key];
    if (current[key] === defaultHex) return;
    onUpdateAppearance(
      objectId,
      { ...current, [key]: defaultHex },
      { label: `Reset ${label.toLowerCase()} colour` },
    );
  };

  const handleResetAll = () => {
    if (atDefault) return;
    onUpdateAppearance(objectId, createDefaultCharacterAppearance(), {
      label: 'Reset appearance',
    });
  };

  return (
    <section className="border-b border-[#2c313d]">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        aria-controls={`appearance-panel-${objectId}`}
        className="flex min-h-[44px] w-full items-center justify-between gap-2 px-3 py-2.5 text-left transition-colors hover:bg-[#222731] active:bg-[#262c38]"
      >
        <span className="flex items-center gap-2 text-xs font-semibold text-[#d7dce5]">
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 text-[#8a93a5]" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 text-[#8a93a5]" />
          )}
          <Palette className="h-3.5 w-3.5 text-amber-400" />
          Appearance
        </span>
        <span className="flex items-center gap-1" aria-hidden="true">
          {PREVIEW_DOT_KEYS.map((dotKey) => (
            <span
              key={dotKey}
              className="h-3 w-3 rounded-full border border-[#454d60]"
              style={{ backgroundColor: current[dotKey] }}
            />
          ))}
        </span>
      </button>

      {expanded && (
        <div id={`appearance-panel-${objectId}`} className="space-y-3 px-3 pb-3 pt-1">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[10px] text-[#8a93a5]">10 material colours · live update</p>
            <button
              type="button"
              onClick={handleResetAll}
              disabled={atDefault}
              className={`inline-flex min-h-[30px] items-center gap-1 rounded border px-2 py-1 text-[10px] font-medium transition-colors ${
                atDefault
                  ? 'cursor-not-allowed border-[#2c313d] bg-[#171a21] text-[#5e6677]'
                  : 'border-[#343b4b] bg-[#1a1e26] text-[#c5ccd9] hover:border-amber-500/60 hover:text-white active:bg-[#252b36]'
              }`}
              title="Reset all 10 colours to default character appearance"
            >
              <RotateCcw className="h-2.5 w-2.5" />
              Reset Appearance
            </button>
          </div>

          {APPEARANCE_GROUPS.map((group) => {
            const slots = APPEARANCE_COLOR_SLOTS.filter((s) => s.group === group.id);
            return (
              <div key={group.id} className="space-y-1.5">
                <h4 className="text-[10px] font-semibold uppercase tracking-wide text-[#7f899c]">
                  {group.label}
                </h4>
                <div className="space-y-1">
                  {slots.map((slot) => {
                    const value = current[slot.key];
                    const isModified = value.toLowerCase() !== slot.defaultColor.toLowerCase();
                    const isOpen = activeSlot === slot.key;

                    return (
                      <div
                        key={slot.key}
                        className="rounded border border-[#2c313d] bg-[#14171d] px-2 py-1.5"
                      >
                        <div className="flex items-center gap-2">
                          <label
                            className="relative flex h-9 w-11 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded border border-[#454d60] shadow-inner transition-transform active:scale-95 md:h-8 md:w-10"
                            style={{ backgroundColor: value }}
                            title={`Pick ${slot.label} colour (${value.toUpperCase()})`}
                          >
                            <input
                              type="color"
                              aria-label={`${slot.label} colour`}
                              value={value}
                              onChange={(e) => handleSetColor(slot.key, slot.label, e.target.value, true)}
                              className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                            />
                          </label>

                          <button
                            type="button"
                            onClick={() =>
                              setActiveSlot((prev) => (prev === slot.key ? null : slot.key))
                            }
                            className="flex min-h-[36px] min-w-0 flex-1 flex-col items-start justify-center text-left md:min-h-[32px]"
                            title={slot.description}
                          >
                            <span className="truncate text-[11px] font-medium text-[#dde2ec]">
                              {slot.label}
                            </span>
                            <span className="font-mono-num text-[10px] uppercase text-[#8a93a5]">
                              {value}
                            </span>
                          </button>

                          {isModified && (
                            <button
                              type="button"
                              onClick={() => handleResetSlot(slot.key, slot.label)}
                              aria-label={`Reset ${slot.label} colour`}
                              title={`Reset ${slot.label} to ${slot.defaultColor.toUpperCase()}`}
                              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded border border-[#343b4b] bg-[#1a1e26] text-[#9aa4b7] transition-colors hover:border-[#4b556b] hover:text-white active:bg-[#252b36] md:h-7 md:w-7"
                            >
                              <RotateCcw className="h-3 w-3" />
                            </button>
                          )}
                        </div>

                        {isOpen && (
                          <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-[#262b36] pt-2">
                            {slot.swatches.map((swatch) => {
                              const active = value.toLowerCase() === swatch.toLowerCase();
                              return (
                                <button
                                  key={swatch}
                                  type="button"
                                  onClick={() => handleSetColor(slot.key, slot.label, swatch, false)}
                                  aria-label={`Set ${slot.label} colour to ${swatch}`}
                                  className={`h-7 w-7 rounded border transition-transform hover:scale-105 active:scale-95 md:h-6 md:w-6 ${
                                    active
                                      ? 'border-white ring-1 ring-amber-400'
                                      : 'border-[#3a4152]'
                                  }`}
                                  style={{ backgroundColor: swatch }}
                                />
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
