/**
 * Procedural Character Appearance & Colour Customization (V1.2 Phase 1).
 *
 * Defines the versioned, sanitizable colour model for procedural humanoid
 * characters without affecting geometry, skeleton hierarchy, skinning, or animation.
 * Default values match the exact historical palette of `createRiggedSampleHumanoid`.
 */

export const CHARACTER_APPEARANCE_VERSION = 1;

export type CharacterAppearanceColorKey =
  | 'skinColor'
  | 'hairColor'
  | 'irisColor'
  | 'eyebrowColor'
  | 'lipColor'
  | 'jacketColor'
  | 'pantsColor'
  | 'beltColor'
  | 'shoeUpperColor'
  | 'shoeSoleColor';

export interface CharacterAppearance {
  version: 1;
  skinColor: string;
  hairColor: string;
  irisColor: string;
  eyebrowColor: string;
  lipColor: string;
  jacketColor: string;
  pantsColor: string;
  beltColor: string;
  shoeUpperColor: string;
  shoeSoleColor: string;
}

export type AppearanceGroupId = 'face' | 'outfit';

export interface AppearanceColorSlotMeta {
  key: CharacterAppearanceColorKey;
  label: string;
  group: AppearanceGroupId;
  description: string;
  defaultColor: string;
  swatches: string[];
}

export const APPEARANCE_COLOR_KEYS: CharacterAppearanceColorKey[] = [
  'skinColor',
  'hairColor',
  'irisColor',
  'eyebrowColor',
  'lipColor',
  'jacketColor',
  'pantsColor',
  'beltColor',
  'shoeUpperColor',
  'shoeSoleColor',
];

/** Exact default palette matching Open Cartoon Studio's pre-V1.2 procedural humanoid. */
export const DEFAULT_CHARACTER_APPEARANCE: Readonly<CharacterAppearance> = Object.freeze({
  version: CHARACTER_APPEARANCE_VERSION,
  skinColor: '#f2c39e',
  hairColor: '#3a2d26',
  irisColor: '#2284ba',
  eyebrowColor: '#3a2d26',
  lipColor: '#c97b6d',
  jacketColor: '#e07a3f',
  pantsColor: '#2e3a4e',
  beltColor: '#1e222b',
  shoeUpperColor: '#d9dfe9',
  shoeSoleColor: '#262b36',
});

export const APPEARANCE_GROUPS: Array<{ id: AppearanceGroupId; label: string }> = [
  { id: 'face', label: 'Face & Hair' },
  { id: 'outfit', label: 'Clothing & Shoes' },
];

export const APPEARANCE_COLOR_SLOTS: AppearanceColorSlotMeta[] = [
  {
    key: 'skinColor',
    label: 'Skin',
    group: 'face',
    description: 'Head, neck, jaw, eyelids, wrists and hands',
    defaultColor: DEFAULT_CHARACTER_APPEARANCE.skinColor,
    swatches: ['#fce0c8', '#f2c39e', '#dfb08a', '#c48b63', '#8d5b3c', '#5b3824'],
  },
  {
    key: 'hairColor',
    label: 'Hair',
    group: 'face',
    description: 'Hair cap, bangs, crown wave and sideburns',
    defaultColor: DEFAULT_CHARACTER_APPEARANCE.hairColor,
    swatches: ['#1d1917', '#3a2d26', '#6b472b', '#b98a4a', '#a8472b', '#c6cbd4'],
  },
  {
    key: 'irisColor',
    label: 'Eye Iris',
    group: 'face',
    description: 'Iris pigment (preserves sclera, pupil and catchlights)',
    defaultColor: DEFAULT_CHARACTER_APPEARANCE.irisColor,
    swatches: ['#2284ba', '#3c9b6e', '#6f4e37', '#4b5563', '#7c5cbf', '#c97a2b'],
  },
  {
    key: 'eyebrowColor',
    label: 'Eyebrows',
    group: 'face',
    description: 'Left and right eyebrow arches',
    defaultColor: DEFAULT_CHARACTER_APPEARANCE.eyebrowColor,
    swatches: ['#1d1917', '#3a2d26', '#6b472b', '#8f6942', '#7d3a24', '#8e95a2'],
  },
  {
    key: 'lipColor',
    label: 'Lips',
    group: 'face',
    description: 'Upper lip, lower lip and mouth corners',
    defaultColor: DEFAULT_CHARACTER_APPEARANCE.lipColor,
    swatches: ['#c97b6d', '#d88c82', '#b05552', '#8f4741', '#c75a78', '#a66d5e'],
  },
  {
    key: 'jacketColor',
    label: 'Jacket',
    group: 'outfit',
    description: 'Torso jacket and sleeves',
    defaultColor: DEFAULT_CHARACTER_APPEARANCE.jacketColor,
    swatches: ['#e07a3f', '#4f8fd4', '#4fa07b', '#c75a5a', '#7c64c4', '#d9a441'],
  },
  {
    key: 'pantsColor',
    label: 'Pants',
    group: 'outfit',
    description: 'Hips and leg trousers',
    defaultColor: DEFAULT_CHARACTER_APPEARANCE.pantsColor,
    swatches: ['#2e3a4e', '#1f242d', '#4c5944', '#5f4634', '#4b5563', '#2e4a52'],
  },
  {
    key: 'beltColor',
    label: 'Belt',
    group: 'outfit',
    description: 'Waist belt and shoe ankle collar',
    defaultColor: DEFAULT_CHARACTER_APPEARANCE.beltColor,
    swatches: ['#1e222b', '#3b2a20', '#6a452d', '#4b5563', '#8c6932', '#263445'],
  },
  {
    key: 'shoeUpperColor',
    label: 'Shoe Upper',
    group: 'outfit',
    description: 'Main shoe body',
    defaultColor: DEFAULT_CHARACTER_APPEARANCE.shoeUpperColor,
    swatches: ['#d9dfe9', '#252933', '#b8423f', '#3c689e', '#5d4030', '#d1983f'],
  },
  {
    key: 'shoeSoleColor',
    label: 'Shoe Sole',
    group: 'outfit',
    description: 'Shoe outsole and base trim',
    defaultColor: DEFAULT_CHARACTER_APPEARANCE.shoeSoleColor,
    swatches: ['#262b36', '#e6e8ed', '#594233', '#3b4252', '#17191f', '#8c7a62'],
  },
];

const HEX_6_RE = /^#[0-9a-fA-F]{6}$/;
const HEX_3_RE = /^#([0-9a-fA-F])([0-9a-fA-F])([0-9a-fA-F])$/;

/**
 * Validates and normalizes a CSS hex colour string (`#rgb` or `#rrggbb`) to lowercase `#rrggbb`.
 * Rejects invalid strings, CSS expressions, alpha suffixes, and non-strings by returning `fallback`.
 */
export function sanitizeHexColor(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (HEX_6_RE.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  const m3 = HEX_3_RE.exec(trimmed);
  if (m3) {
    return `#${m3[1]}${m3[1]}${m3[2]}${m3[2]}${m3[3]}${m3[3]}`.toLowerCase();
  }
  return fallback;
}

/** Parses a sanitized `#rrggbb` colour into integer 0..255 RGB channels. */
export function hexToRgbBytes(hex: string): { r: number; g: number; b: number } {
  const safe = sanitizeHexColor(hex, '#000000');
  const num = parseInt(safe.slice(1), 16);
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255,
  };
}

/** Creates a fresh mutable copy of the default procedural character appearance. */
export function createDefaultCharacterAppearance(jacketColor?: string): CharacterAppearance {
  return {
    version: CHARACTER_APPEARANCE_VERSION,
    skinColor: DEFAULT_CHARACTER_APPEARANCE.skinColor,
    hairColor: DEFAULT_CHARACTER_APPEARANCE.hairColor,
    irisColor: DEFAULT_CHARACTER_APPEARANCE.irisColor,
    eyebrowColor: DEFAULT_CHARACTER_APPEARANCE.eyebrowColor,
    lipColor: DEFAULT_CHARACTER_APPEARANCE.lipColor,
    jacketColor: sanitizeHexColor(jacketColor, DEFAULT_CHARACTER_APPEARANCE.jacketColor),
    pantsColor: DEFAULT_CHARACTER_APPEARANCE.pantsColor,
    beltColor: DEFAULT_CHARACTER_APPEARANCE.beltColor,
    shoeUpperColor: DEFAULT_CHARACTER_APPEARANCE.shoeUpperColor,
    shoeSoleColor: DEFAULT_CHARACTER_APPEARANCE.shoeSoleColor,
  };
}

/**
 * Sanitizes an optional persisted/imported appearance object.
 * Returns `undefined` when `raw` is absent or not a plain object so legacy projects
 * without appearance metadata remain completely untouched.
 */
export function sanitizeCharacterAppearance(
  raw: unknown,
  fallbackJacketColor?: string,
): CharacterAppearance | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  const src = raw as Partial<Record<CharacterAppearanceColorKey | 'version', unknown>>;
  const fallbackJacket = sanitizeHexColor(
    fallbackJacketColor,
    DEFAULT_CHARACTER_APPEARANCE.jacketColor,
  );
  return {
    version: CHARACTER_APPEARANCE_VERSION,
    skinColor: sanitizeHexColor(src.skinColor, DEFAULT_CHARACTER_APPEARANCE.skinColor),
    hairColor: sanitizeHexColor(src.hairColor, DEFAULT_CHARACTER_APPEARANCE.hairColor),
    irisColor: sanitizeHexColor(src.irisColor, DEFAULT_CHARACTER_APPEARANCE.irisColor),
    eyebrowColor: sanitizeHexColor(src.eyebrowColor, DEFAULT_CHARACTER_APPEARANCE.eyebrowColor),
    lipColor: sanitizeHexColor(src.lipColor, DEFAULT_CHARACTER_APPEARANCE.lipColor),
    jacketColor: sanitizeHexColor(src.jacketColor, fallbackJacket),
    pantsColor: sanitizeHexColor(src.pantsColor, DEFAULT_CHARACTER_APPEARANCE.pantsColor),
    beltColor: sanitizeHexColor(src.beltColor, DEFAULT_CHARACTER_APPEARANCE.beltColor),
    shoeUpperColor: sanitizeHexColor(src.shoeUpperColor, DEFAULT_CHARACTER_APPEARANCE.shoeUpperColor),
    shoeSoleColor: sanitizeHexColor(src.shoeSoleColor, DEFAULT_CHARACTER_APPEARANCE.shoeSoleColor),
  };
}

/** Resolves a complete, normalized `CharacterAppearance` for any humanoid scene object. */
export function resolveCharacterAppearance(
  appearance?: CharacterAppearance | null,
  fallbackJacketColor?: string,
): CharacterAppearance {
  return (
    sanitizeCharacterAppearance(appearance, fallbackJacketColor) ??
    createDefaultCharacterAppearance(fallbackJacketColor)
  );
}

/** Strict value equality for two optional `CharacterAppearance` records. */
export function areAppearancesEqual(
  a?: CharacterAppearance | null,
  b?: CharacterAppearance | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.version !== b.version) return false;
  for (const key of APPEARANCE_COLOR_KEYS) {
    if (a[key].toLowerCase() !== b[key].toLowerCase()) {
      return false;
    }
  }
  return true;
}

/** Returns true when every colour slot equals the default palette. */
export function isDefaultCharacterAppearance(
  appearance?: CharacterAppearance | null,
  fallbackJacketColor?: string,
): boolean {
  const resolved = resolveCharacterAppearance(appearance, fallbackJacketColor);
  return areAppearancesEqual(resolved, DEFAULT_CHARACTER_APPEARANCE);
}
