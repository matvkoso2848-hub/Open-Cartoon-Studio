/**
 * Procedural Character Proportions & Body Type Presets (Version 0.5).
 *
 * Drives bone placement, sculpted cross-section radii, limb lengths, head scale,
 * and hand/foot sizing for procedural humanoid characters while preserving the
 * exact 40-bone skeleton hierarchy, normalized skin weights, IK, and animation clips.
 */

export interface CharacterProportions {
  /** Overall vertical stature multiplier (0.78 – 1.25) */
  bodyHeight: number;
  /** Head uniform scale (0.75 – 1.45) */
  headScale: number;
  /** Head width/roundness balance: <1 narrower/oval, >1 rounder/cartoon (0.75 – 1.25) */
  headRoundness: number;
  /** Clavicle/shoulder span multiplier (0.75 – 1.35) */
  shoulderWidth: number;
  /** Chest breadth & ribcage fullness (0.75 – 1.35) */
  chestSize: number;
  /** Midsection/waist taper width (0.70 – 1.35) */
  waistWidth: number;
  /** Pelvis & hip width (0.75 – 1.35) */
  hipWidth: number;
  /** Arm bone length multiplier (0.78 – 1.28) */
  armLength: number;
  /** Leg bone length multiplier (0.78 – 1.28) */
  legLength: number;
  /** Limb muscular/cartoon fullness multiplier (0.75 – 1.35) */
  limbThickness: number;
  /** Hand palm & finger size multiplier (0.75 – 1.40) */
  handSize: number;
  /** Foot/shoe length & volume multiplier (0.75 – 1.40) */
  footSize: number;
}

export type CharacterBodyPresetId =
  | 'stylized'
  | 'natural'
  | 'chibi'
  | 'athletic'
  | 'slender'
  | 'stocky';

export interface CharacterBodyPreset {
  id: CharacterBodyPresetId;
  label: string;
  description: string;
  proportions: CharacterProportions;
}

export interface ProportionSliderMeta {
  key: keyof CharacterProportions;
  label: string;
  min: number;
  max: number;
  step: number;
}

export const PROPORTION_SLIDERS: ProportionSliderMeta[] = [
  { key: 'bodyHeight', label: 'Height', min: 0.78, max: 1.25, step: 0.01 },
  { key: 'headScale', label: 'Head Size', min: 0.75, max: 1.45, step: 0.01 },
  { key: 'headRoundness', label: 'Head Shape', min: 0.75, max: 1.25, step: 0.01 },
  { key: 'shoulderWidth', label: 'Shoulders', min: 0.75, max: 1.35, step: 0.01 },
  { key: 'chestSize', label: 'Chest', min: 0.75, max: 1.35, step: 0.01 },
  { key: 'waistWidth', label: 'Waist', min: 0.70, max: 1.35, step: 0.01 },
  { key: 'hipWidth', label: 'Hips', min: 0.75, max: 1.35, step: 0.01 },
  { key: 'armLength', label: 'Arm Length', min: 0.78, max: 1.28, step: 0.01 },
  { key: 'legLength', label: 'Leg Length', min: 0.78, max: 1.28, step: 0.01 },
  { key: 'limbThickness', label: 'Limb Build', min: 0.75, max: 1.35, step: 0.01 },
  { key: 'handSize', label: 'Hand Size', min: 0.75, max: 1.40, step: 0.01 },
  { key: 'footSize', label: 'Foot Size', min: 0.75, max: 1.40, step: 0.01 },
];

export const DEFAULT_CHARACTER_PROPORTIONS: CharacterProportions = {
  bodyHeight: 1.0,
  headScale: 1.0,
  headRoundness: 1.0,
  shoulderWidth: 1.0,
  chestSize: 1.0,
  waistWidth: 1.0,
  hipWidth: 1.0,
  armLength: 1.0,
  legLength: 1.0,
  limbThickness: 1.0,
  handSize: 1.0,
  footSize: 1.0,
};

export const CHARACTER_BODY_PRESETS: CharacterBodyPreset[] = [
  {
    id: 'stylized',
    label: 'Cartoon',
    description: 'Appealing heroic cartoon proportions with balanced V-taper',
    proportions: {
      ...DEFAULT_CHARACTER_PROPORTIONS,
      shoulderWidth: 1.06,
      chestSize: 1.05,
      waistWidth: 0.92,
      hipWidth: 0.98,
    },
  },
  {
    id: 'natural',
    label: 'Natural',
    description: 'Believable human-like head-to-body ratio and longer limbs',
    proportions: {
      bodyHeight: 1.08,
      headScale: 0.76,
      headRoundness: 0.84,
      shoulderWidth: 1.02,
      chestSize: 0.94,
      waistWidth: 0.88,
      hipWidth: 0.96,
      armLength: 1.12,
      legLength: 1.18,
      limbThickness: 0.86,
      handSize: 0.84,
      footSize: 0.9,
    },
  },
  {
    id: 'chibi',
    label: 'Chibi',
    description: 'Large expressive head with compact torso and short plump limbs',
    proportions: {
      bodyHeight: 0.82,
      headScale: 1.4,
      headRoundness: 1.18,
      shoulderWidth: 0.82,
      chestSize: 0.94,
      waistWidth: 1.06,
      hipWidth: 1.02,
      armLength: 0.78,
      legLength: 0.78,
      limbThickness: 1.1,
      handSize: 1.2,
      footSize: 1.18,
    },
  },
  {
    id: 'athletic',
    label: 'Athletic',
    description: 'Broad commanding shoulders, sculpted chest, trim waist, strong legs',
    proportions: {
      bodyHeight: 1.1,
      headScale: 0.86,
      headRoundness: 0.88,
      shoulderWidth: 1.24,
      chestSize: 1.2,
      waistWidth: 0.88,
      hipWidth: 0.96,
      armLength: 1.08,
      legLength: 1.1,
      limbThickness: 1.14,
      handSize: 1.02,
      footSize: 1.04,
    },
  },
  {
    id: 'slender',
    label: 'Slender',
    description: 'Tall graceful frame with narrow torso and long lean limbs',
    proportions: {
      bodyHeight: 1.16,
      headScale: 0.86,
      headRoundness: 0.82,
      shoulderWidth: 0.86,
      chestSize: 0.84,
      waistWidth: 0.78,
      hipWidth: 0.88,
      armLength: 1.2,
      legLength: 1.24,
      limbThickness: 0.78,
      handSize: 0.88,
      footSize: 0.92,
    },
  },
  {
    id: 'stocky',
    label: 'Stocky',
    description: 'Compact sturdy build with broad barrel torso, wide hips, and thick limbs',
    proportions: {
      bodyHeight: 0.88,
      headScale: 1.02,
      headRoundness: 1.12,
      shoulderWidth: 1.16,
      chestSize: 1.26,
      waistWidth: 1.32,
      hipWidth: 1.2,
      armLength: 0.88,
      legLength: 0.84,
      limbThickness: 1.24,
      handSize: 1.16,
      footSize: 1.14,
    },
  },
];

const clampRange = (v: number, min: number, max: number, fallback: number): number => {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.round(Math.max(min, Math.min(max, v)) * 100) / 100;
};

export function createDefaultCharacterProportions(): CharacterProportions {
  return { ...DEFAULT_CHARACTER_PROPORTIONS };
}

export function cloneCharacterProportions(
  p: CharacterProportions | undefined,
): CharacterProportions {
  if (!p) return createDefaultCharacterProportions();
  return { ...DEFAULT_CHARACTER_PROPORTIONS, ...p };
}

export function sanitizeCharacterProportions(
  raw: unknown,
): CharacterProportions | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Partial<Record<keyof CharacterProportions, unknown>>;
  const out = createDefaultCharacterProportions();
  for (const meta of PROPORTION_SLIDERS) {
    const val = r[meta.key];
    out[meta.key] = clampRange(
      typeof val === 'number' ? val : Number(val),
      meta.min,
      meta.max,
      DEFAULT_CHARACTER_PROPORTIONS[meta.key],
    );
  }
  return out;
}

export function areProportionsEqual(
  a: CharacterProportions | undefined,
  b: CharacterProportions | undefined,
): boolean {
  if (a === b) return true;
  const pa = a ?? DEFAULT_CHARACTER_PROPORTIONS;
  const pb = b ?? DEFAULT_CHARACTER_PROPORTIONS;
  for (const meta of PROPORTION_SLIDERS) {
    if (Math.abs((pa[meta.key] ?? 1) - (pb[meta.key] ?? 1)) > 0.001) {
      return false;
    }
  }
  return true;
}

export function detectActiveBodyPreset(
  p: CharacterProportions | undefined,
): CharacterBodyPresetId | null {
  const target = p ?? DEFAULT_CHARACTER_PROPORTIONS;
  for (const preset of CHARACTER_BODY_PRESETS) {
    if (areProportionsEqual(target, preset.proportions)) {
      return preset.id;
    }
  }
  return null;
}
