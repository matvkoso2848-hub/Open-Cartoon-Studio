import * as THREE from 'three';
import {
  DetectedFacialMorphSummary,
  FaceExpressionId,
  FacePoseData,
  FacialClipAsset,
  GazeTargetData,
  MorphTargetCategory,
  MorphTargetInfo,
  PhonemeId,
  PhonemeKeyframe,
  ProceduralFaceSettings,
  Vec3,
  roundNum,
} from '../types/studio';
import { ResolvedFaceLayout, resolveFaceLayout } from './characterFace';

function clamp(v: number, min: number, max: number): number {
  return Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : min;
}

function lerp(a: number, b: number, t: number): number {
  return roundNum(a + (b - a) * t, 4);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(1e-6, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function createDefaultFacePose(): FacePoseData {
  return {
    eyeLookX: 0,
    eyeLookY: 0,
    eyeLeftLookX: 0,
    eyeLeftLookY: 0,
    eyeRightLookX: 0,
    eyeRightLookY: 0,
    blinkLeft: 0,
    blinkRight: 0,
    eyeSquintLeft: 0,
    eyeSquintRight: 0,
    eyeWidenLeft: 0,
    eyeWidenRight: 0,
    browLeftRaise: 0,
    browRightRaise: 0,
    browLeftTilt: 0,
    browRightTilt: 0,
    browLeftX: 0,
    browRightX: 0,
    mouthOpen: 0,
    jawOpen: 0,
    mouthSmile: 0.16,
    mouthWidth: 0,
    upperLipRaise: 0,
    lowerLipDrop: 0,
    lipStretch: 0,
    lipPucker: 0,
    mouthCornerLeft: 0,
    mouthCornerRight: 0,
    cheekPuffLeft: 0,
    cheekPuffRight: 0,
  };
}

export function createDefaultProceduralFaceSettings(): ProceduralFaceSettings {
  return {
    enabled: true,
    autoBlink: true,
    blinkIntervalSec: 3.6,
    blinkDurationSec: 0.16,
    eyeSaccades: true,
    saccadeAmount: 0.35,
    microExpression: true,
    microAmount: 0.25,
    asymmetry: true,
    asymmetryAmount: 0.25,
  };
}

export function createDefaultGazeTarget(): GazeTargetData {
  return {
    enabled: false,
    target: { x: 0.4, y: 1.55, z: 2.2 },
    blend: 1,
  };
}

/** Upgrades V0.3 or partial FacePoseData into a complete, fully populated V0.4 pose. */
export function upgradeFacePose(raw: Partial<FacePoseData> | undefined): FacePoseData {
  const base = createDefaultFacePose();
  if (!raw) return base;
  const lookX = clamp(Number(raw.eyeLookX ?? 0), -1, 1);
  const lookY = clamp(Number(raw.eyeLookY ?? 0), -1, 1);
  const open = clamp(Number(raw.mouthOpen ?? 0), 0, 1);
  return {
    eyeLookX: lookX,
    eyeLookY: lookY,
    eyeLeftLookX: clamp(Number(raw.eyeLeftLookX ?? lookX), -1, 1),
    eyeLeftLookY: clamp(Number(raw.eyeLeftLookY ?? lookY), -1, 1),
    eyeRightLookX: clamp(Number(raw.eyeRightLookX ?? lookX), -1, 1),
    eyeRightLookY: clamp(Number(raw.eyeRightLookY ?? lookY), -1, 1),
    blinkLeft: clamp(Number(raw.blinkLeft ?? 0), 0, 1),
    blinkRight: clamp(Number(raw.blinkRight ?? 0), 0, 1),
    eyeSquintLeft: clamp(Number(raw.eyeSquintLeft ?? 0), 0, 1),
    eyeSquintRight: clamp(Number(raw.eyeSquintRight ?? 0), 0, 1),
    eyeWidenLeft: clamp(Number(raw.eyeWidenLeft ?? 0), 0, 1),
    eyeWidenRight: clamp(Number(raw.eyeWidenRight ?? 0), 0, 1),
    browLeftRaise: clamp(Number(raw.browLeftRaise ?? 0), -1, 1),
    browRightRaise: clamp(Number(raw.browRightRaise ?? 0), -1, 1),
    browLeftTilt: clamp(Number(raw.browLeftTilt ?? 0), -1, 1),
    browRightTilt: clamp(Number(raw.browRightTilt ?? 0), -1, 1),
    browLeftX: clamp(Number(raw.browLeftX ?? 0), -1, 1),
    browRightX: clamp(Number(raw.browRightX ?? 0), -1, 1),
    mouthOpen: open,
    jawOpen: clamp(Number(raw.jawOpen ?? open * 0.85), 0, 1),
    mouthSmile: clamp(Number(raw.mouthSmile ?? 0.16), -1, 1),
    mouthWidth: clamp(Number(raw.mouthWidth ?? 0), -1, 1),
    upperLipRaise: clamp(Number(raw.upperLipRaise ?? 0), -1, 1),
    lowerLipDrop: clamp(Number(raw.lowerLipDrop ?? 0), 0, 1),
    lipStretch: clamp(Number(raw.lipStretch ?? 0), 0, 1),
    lipPucker: clamp(Number(raw.lipPucker ?? 0), 0, 1),
    mouthCornerLeft: clamp(Number(raw.mouthCornerLeft ?? 0), -1, 1),
    mouthCornerRight: clamp(Number(raw.mouthCornerRight ?? 0), -1, 1),
    cheekPuffLeft: clamp(Number(raw.cheekPuffLeft ?? 0), -1, 1),
    cheekPuffRight: clamp(Number(raw.cheekPuffRight ?? 0), -1, 1),
  };
}

export function cloneFacePose(face: FacePoseData): FacePoseData {
  return { ...upgradeFacePose(face) };
}

function makeExpr(overrides: Partial<FacePoseData>): FacePoseData {
  return upgradeFacePose({
    ...createDefaultFacePose(),
    mouthSmile: 0,
    ...overrides,
  });
}

/**
 * 12 expressive, anatomically coordinated cartoon emotion presets (all blendable!).
 */
export const FACE_EXPRESSIONS: Record<
  FaceExpressionId,
  { label: string; pose: FacePoseData }
> = {
  neutral: {
    label: 'Neutral',
    pose: makeExpr({
      mouthSmile: 0.12,
    }),
  },
  happy: {
    label: 'Happy',
    pose: makeExpr({
      eyeLookY: 0.05,
      eyeSquintLeft: 0.32,
      eyeSquintRight: 0.32,
      browLeftRaise: 0.34,
      browRightRaise: 0.34,
      browLeftTilt: -0.18,
      browRightTilt: -0.18,
      mouthOpen: 0.28,
      jawOpen: 0.24,
      mouthSmile: 0.92,
      mouthWidth: 0.35,
      upperLipRaise: 0.2,
      cheekPuffLeft: 0.42,
      cheekPuffRight: 0.42,
    }),
  },
  sad: {
    label: 'Sad',
    pose: makeExpr({
      eyeLookY: -0.35,
      blinkLeft: 0.22,
      blinkRight: 0.22,
      browLeftRaise: 0.22,
      browRightRaise: 0.22,
      browLeftTilt: -0.88,
      browRightTilt: -0.88,
      browLeftX: -0.25,
      browRightX: -0.25,
      mouthOpen: 0.08,
      jawOpen: 0.08,
      mouthSmile: -0.86,
      mouthWidth: -0.18,
      lowerLipDrop: 0.25,
      lipPucker: 0.12,
      cheekPuffLeft: -0.2,
      cheekPuffRight: -0.2,
    }),
  },
  angry: {
    label: 'Angry',
    pose: makeExpr({
      eyeSquintLeft: 0.45,
      eyeSquintRight: 0.45,
      blinkLeft: 0.16,
      blinkRight: 0.16,
      browLeftRaise: -0.62,
      browRightRaise: -0.62,
      browLeftTilt: 0.95,
      browRightTilt: 0.95,
      browLeftX: -0.45,
      browRightX: -0.45,
      mouthOpen: 0.36,
      jawOpen: 0.3,
      mouthSmile: -0.78,
      mouthWidth: 0.22,
      upperLipRaise: 0.65,
      lowerLipDrop: 0.4,
      lipStretch: 0.38,
    }),
  },
  fear: {
    label: 'Fear',
    pose: makeExpr({
      eyeLookY: 0.12,
      eyeWidenLeft: 0.9,
      eyeWidenRight: 0.9,
      browLeftRaise: 0.82,
      browRightRaise: 0.82,
      browLeftTilt: -0.62,
      browRightTilt: -0.62,
      browLeftX: -0.35,
      browRightX: -0.35,
      mouthOpen: 0.62,
      jawOpen: 0.56,
      mouthSmile: -0.35,
      mouthWidth: 0.32,
      lipStretch: 0.72,
      lowerLipDrop: 0.5,
      cheekPuffLeft: -0.25,
      cheekPuffRight: -0.25,
    }),
  },
  surprise: {
    label: 'Surprise',
    pose: makeExpr({
      eyeLookY: 0.16,
      eyeWidenLeft: 0.95,
      eyeWidenRight: 0.95,
      browLeftRaise: 0.95,
      browRightRaise: 0.95,
      browLeftTilt: -0.1,
      browRightTilt: -0.1,
      browLeftX: 0.18,
      browRightX: 0.18,
      mouthOpen: 0.86,
      jawOpen: 0.82,
      mouthSmile: 0.0,
      mouthWidth: -0.42,
      lipPucker: 0.42,
      lowerLipDrop: 0.35,
    }),
  },
  disgust: {
    label: 'Disgust',
    pose: makeExpr({
      eyeSquintLeft: 0.62,
      eyeSquintRight: 0.5,
      browLeftRaise: -0.42,
      browRightRaise: -0.26,
      browLeftTilt: 0.55,
      browRightTilt: 0.38,
      browLeftX: -0.32,
      browRightX: -0.28,
      mouthOpen: 0.18,
      jawOpen: 0.14,
      mouthSmile: -0.6,
      mouthWidth: -0.15,
      upperLipRaise: 0.78,
      mouthCornerLeft: 0.25,
      mouthCornerRight: -0.4,
      cheekPuffLeft: 0.38,
      cheekPuffRight: 0.18,
    }),
  },
  confusion: {
    label: 'Confused',
    pose: makeExpr({
      eyeLookX: 0.36,
      eyeLookY: 0.14,
      eyeSquintLeft: 0.38,
      eyeWidenRight: 0.32,
      browLeftRaise: -0.34,
      browRightRaise: 0.76,
      browLeftTilt: 0.46,
      browRightTilt: -0.24,
      browLeftX: -0.24,
      browRightX: 0.12,
      mouthOpen: 0.1,
      jawOpen: 0.08,
      mouthSmile: -0.22,
      mouthWidth: -0.28,
      mouthCornerLeft: -0.45,
      mouthCornerRight: 0.35,
      lipPucker: 0.22,
    }),
  },
  excitement: {
    label: 'Excited',
    pose: makeExpr({
      eyeLookY: 0.14,
      eyeWidenLeft: 0.62,
      eyeWidenRight: 0.62,
      eyeSquintLeft: 0.22,
      eyeSquintRight: 0.22,
      browLeftRaise: 0.85,
      browRightRaise: 0.85,
      browLeftTilt: -0.24,
      browRightTilt: -0.24,
      mouthOpen: 0.72,
      jawOpen: 0.66,
      mouthSmile: 1.0,
      mouthWidth: 0.56,
      upperLipRaise: 0.32,
      lowerLipDrop: 0.45,
      cheekPuffLeft: 0.58,
      cheekPuffRight: 0.58,
    }),
  },
  sleepy: {
    label: 'Sleepy',
    pose: makeExpr({
      eyeLookY: -0.42,
      blinkLeft: 0.72,
      blinkRight: 0.72,
      eyeSquintLeft: 0.18,
      eyeSquintRight: 0.18,
      browLeftRaise: -0.35,
      browRightRaise: -0.35,
      browLeftTilt: -0.32,
      browRightTilt: -0.32,
      mouthOpen: 0.2,
      jawOpen: 0.24,
      mouthSmile: -0.1,
      mouthWidth: -0.22,
      lipPucker: 0.15,
    }),
  },
  pain: {
    label: 'Pain',
    pose: makeExpr({
      blinkLeft: 0.76,
      blinkRight: 0.68,
      eyeSquintLeft: 0.9,
      eyeSquintRight: 0.88,
      browLeftRaise: -0.35,
      browRightRaise: -0.32,
      browLeftTilt: -0.78,
      browRightTilt: -0.72,
      browLeftX: -0.55,
      browRightX: -0.55,
      mouthOpen: 0.46,
      jawOpen: 0.42,
      mouthSmile: -0.75,
      mouthWidth: 0.46,
      upperLipRaise: 0.55,
      lowerLipDrop: 0.6,
      lipStretch: 0.82,
      cheekPuffLeft: 0.45,
      cheekPuffRight: 0.42,
    }),
  },
  wink: {
    label: 'Wink',
    pose: makeExpr({
      eyeLookX: 0.18,
      blinkLeft: 0,
      blinkRight: 1,
      eyeSquintRight: 0.52,
      browLeftRaise: 0.34,
      browRightRaise: -0.26,
      browLeftTilt: -0.1,
      browRightTilt: 0.28,
      mouthOpen: 0.12,
      jawOpen: 0.08,
      mouthSmile: 0.72,
      mouthWidth: 0.24,
      mouthCornerLeft: 0.15,
      mouthCornerRight: 0.42,
      cheekPuffRight: 0.45,
    }),
  },
};

export const PHONEME_ORDER: PhonemeId[] = [
  'rest',
  'A',
  'E',
  'I',
  'O',
  'U',
  'M',
  'B',
  'P',
  'F',
  'V',
  'L',
  'S',
  'W',
  'TH',
  'SH',
];

/** Phoneme-based mouth shapes for cartoon lip-sync dialogue animation. */
export const PHONEMES: Record<
  PhonemeId,
  { label: string; hint: string; mouth: Partial<FacePoseData> }
> = {
  rest: {
    label: 'Rest',
    hint: 'Closed neutral',
    mouth: { mouthOpen: 0, jawOpen: 0, mouthWidth: 0, upperLipRaise: 0, lowerLipDrop: 0, lipStretch: 0, lipPucker: 0, cheekPuffLeft: 0, cheekPuffRight: 0 },
  },
  A: {
    label: 'A',
    hint: 'Wide open ("ah")',
    mouth: { mouthOpen: 0.82, jawOpen: 0.86, mouthWidth: 0.08, upperLipRaise: 0.26, lowerLipDrop: 0.58, lipStretch: 0.12, lipPucker: 0 },
  },
  E: {
    label: 'E',
    hint: 'Open spread ("eh")',
    mouth: { mouthOpen: 0.44, jawOpen: 0.38, mouthWidth: 0.42, upperLipRaise: 0.22, lowerLipDrop: 0.35, lipStretch: 0.62, lipPucker: 0 },
  },
  I: {
    label: 'I',
    hint: 'Wide narrow ("ee")',
    mouth: { mouthOpen: 0.22, jawOpen: 0.16, mouthWidth: 0.54, upperLipRaise: 0.26, lowerLipDrop: 0.24, lipStretch: 0.88, lipPucker: 0 },
  },
  O: {
    label: 'O',
    hint: 'Round open ("oh")',
    mouth: { mouthOpen: 0.72, jawOpen: 0.64, mouthWidth: -0.58, upperLipRaise: 0.05, lowerLipDrop: 0.32, lipStretch: 0, lipPucker: 0.82 },
  },
  U: {
    label: 'U',
    hint: 'Tight round ("oo")',
    mouth: { mouthOpen: 0.32, jawOpen: 0.22, mouthWidth: -0.76, upperLipRaise: 0.0, lowerLipDrop: 0.1, lipStretch: 0, lipPucker: 1.0 },
  },
  M: {
    label: 'M',
    hint: 'Sealed lips ("mm")',
    mouth: { mouthOpen: 0.0, jawOpen: 0.02, mouthWidth: -0.14, upperLipRaise: -0.45, lowerLipDrop: 0.0, lipStretch: 0, lipPucker: 0.12, cheekPuffLeft: 0.18, cheekPuffRight: 0.18 },
  },
  B: {
    label: 'B',
    hint: 'Pressed burst ("b")',
    mouth: { mouthOpen: 0.02, jawOpen: 0.04, mouthWidth: -0.18, upperLipRaise: -0.5, lowerLipDrop: 0.0, lipStretch: 0, lipPucker: 0.18, cheekPuffLeft: 0.32, cheekPuffRight: 0.32 },
  },
  P: {
    label: 'P',
    hint: 'Popped lips ("p")',
    mouth: { mouthOpen: 0.0, jawOpen: 0.02, mouthWidth: -0.22, upperLipRaise: -0.55, lowerLipDrop: 0.0, lipStretch: 0, lipPucker: 0.28, cheekPuffLeft: 0.42, cheekPuffRight: 0.42 },
  },
  F: {
    label: 'F',
    hint: 'Teeth on lip ("f")',
    mouth: { mouthOpen: 0.18, jawOpen: 0.14, mouthWidth: 0.16, upperLipRaise: 0.52, lowerLipDrop: 0.06, lipStretch: 0.3, lipPucker: 0 },
  },
  V: {
    label: 'V',
    hint: 'Voiced teeth/lip ("v")',
    mouth: { mouthOpen: 0.22, jawOpen: 0.16, mouthWidth: 0.2, upperLipRaise: 0.48, lowerLipDrop: 0.08, lipStretch: 0.34, lipPucker: 0 },
  },
  L: {
    label: 'L',
    hint: 'Open tongue ("l")',
    mouth: { mouthOpen: 0.42, jawOpen: 0.36, mouthWidth: 0.18, upperLipRaise: 0.18, lowerLipDrop: 0.36, lipStretch: 0.28, lipPucker: 0 },
  },
  S: {
    label: 'S',
    hint: 'Closed grin ("s/z")',
    mouth: { mouthOpen: 0.14, jawOpen: 0.08, mouthWidth: 0.38, upperLipRaise: 0.3, lowerLipDrop: 0.2, lipStretch: 0.68, lipPucker: 0 },
  },
  W: {
    label: 'W',
    hint: 'Forward pout ("w")',
    mouth: { mouthOpen: 0.26, jawOpen: 0.18, mouthWidth: -0.82, upperLipRaise: 0, lowerLipDrop: 0.08, lipStretch: 0, lipPucker: 0.96 },
  },
  TH: {
    label: 'TH',
    hint: 'Tongue forward ("th")',
    mouth: { mouthOpen: 0.28, jawOpen: 0.24, mouthWidth: 0.24, upperLipRaise: 0.22, lowerLipDrop: 0.26, lipStretch: 0.4, lipPucker: 0 },
  },
  SH: {
    label: 'SH',
    hint: 'Flared round ("sh/ch")',
    mouth: { mouthOpen: 0.38, jawOpen: 0.28, mouthWidth: -0.42, upperLipRaise: 0.24, lowerLipDrop: 0.22, lipStretch: 0, lipPucker: 0.68 },
  },
};

export const FACE_NUMERIC_KEYS: Array<keyof FacePoseData> = [
  'eyeLookX',
  'eyeLookY',
  'eyeLeftLookX',
  'eyeLeftLookY',
  'eyeRightLookX',
  'eyeRightLookY',
  'blinkLeft',
  'blinkRight',
  'eyeSquintLeft',
  'eyeSquintRight',
  'eyeWidenLeft',
  'eyeWidenRight',
  'browLeftRaise',
  'browRightRaise',
  'browLeftTilt',
  'browRightTilt',
  'browLeftX',
  'browRightX',
  'mouthOpen',
  'jawOpen',
  'mouthSmile',
  'mouthWidth',
  'upperLipRaise',
  'lowerLipDrop',
  'lipStretch',
  'lipPucker',
  'mouthCornerLeft',
  'mouthCornerRight',
  'cheekPuffLeft',
  'cheekPuffRight',
];

export const EYE_KEYS: Array<keyof FacePoseData> = [
  'eyeLookX',
  'eyeLookY',
  'eyeLeftLookX',
  'eyeLeftLookY',
  'eyeRightLookX',
  'eyeRightLookY',
  'blinkLeft',
  'blinkRight',
  'eyeSquintLeft',
  'eyeSquintRight',
  'eyeWidenLeft',
  'eyeWidenRight',
];

export const MOUTH_KEYS: Array<keyof FacePoseData> = [
  'mouthOpen',
  'jawOpen',
  'mouthSmile',
  'mouthWidth',
  'upperLipRaise',
  'lowerLipDrop',
  'lipStretch',
  'lipPucker',
  'mouthCornerLeft',
  'mouthCornerRight',
  'cheekPuffLeft',
  'cheekPuffRight',
];

export function blendFacePoses(a: FacePoseData, b: FacePoseData, t: number): FacePoseData {
  const alpha = clamp(t, 0, 1);
  const fullA = upgradeFacePose(a);
  const fullB = upgradeFacePose(b);
  const out = createDefaultFacePose();
  for (const key of FACE_NUMERIC_KEYS) {
    out[key] = lerp(fullA[key] ?? 0, fullB[key] ?? 0, alpha);
  }
  return out;
}

/**
 * Combines multiple weighted emotions smoothly relative to Neutral.
 * Example: `{ happy: 0.65, surprise: 0.35 }` gives a delighted surprised face.
 */
export function combineEmotionPoses(
  weights: Partial<Record<FaceExpressionId, number>>,
): FacePoseData {
  const neutral = FACE_EXPRESSIONS.neutral.pose;
  const accum = createDefaultFacePose();
  let totalWeight = 0;

  for (const [id, rawW] of Object.entries(weights) as Array<[FaceExpressionId, number | undefined]>) {
    const w = Math.max(0, Number(rawW ?? 0));
    const preset = FACE_EXPRESSIONS[id];
    if (!preset || w <= 1e-4) continue;
    totalWeight += w;
    for (const key of FACE_NUMERIC_KEYS) {
      const val = preset.pose[key] ?? neutral[key] ?? 0;
      const base = neutral[key] ?? 0;
      accum[key] = (accum[key] ?? 0) + (val - base) * w;
    }
  }

  if (totalWeight <= 1e-4) return cloneFacePose(neutral);

  const norm = totalWeight > 1 ? 1 / totalWeight : 1;
  const out = createDefaultFacePose();
  for (const key of FACE_NUMERIC_KEYS) {
    out[key] = (neutral[key] ?? 0) + ((accum[key] ?? 0) - (createDefaultFacePose()[key] ?? 0)) * norm;
  }
  return sanitizeFacePose(out) ?? createDefaultFacePose();
}

export function sanitizeFacePose(raw: unknown): FacePoseData | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Partial<Record<keyof FacePoseData, unknown>>;
  const num = (v: unknown, fallback: number, min: number, max: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? clamp(n, min, max) : fallback;
  };
  const eyeLookX = num(r.eyeLookX, 0, -1, 1);
  const eyeLookY = num(r.eyeLookY, 0, -1, 1);
  const mouthOpen = num(r.mouthOpen, 0, 0, 1);
  return {
    eyeLookX,
    eyeLookY,
    eyeLeftLookX: num(r.eyeLeftLookX, eyeLookX, -1, 1),
    eyeLeftLookY: num(r.eyeLeftLookY, eyeLookY, -1, 1),
    eyeRightLookX: num(r.eyeRightLookX, eyeLookX, -1, 1),
    eyeRightLookY: num(r.eyeRightLookY, eyeLookY, -1, 1),
    blinkLeft: num(r.blinkLeft, 0, 0, 1),
    blinkRight: num(r.blinkRight, 0, 0, 1),
    eyeSquintLeft: num(r.eyeSquintLeft, 0, 0, 1),
    eyeSquintRight: num(r.eyeSquintRight, 0, 0, 1),
    eyeWidenLeft: num(r.eyeWidenLeft, 0, 0, 1),
    eyeWidenRight: num(r.eyeWidenRight, 0, 0, 1),
    browLeftRaise: num(r.browLeftRaise, 0, -1, 1),
    browRightRaise: num(r.browRightRaise, 0, -1, 1),
    browLeftTilt: num(r.browLeftTilt, 0, -1, 1),
    browRightTilt: num(r.browRightTilt, 0, -1, 1),
    browLeftX: num(r.browLeftX, 0, -1, 1),
    browRightX: num(r.browRightX, 0, -1, 1),
    mouthOpen,
    jawOpen: num(r.jawOpen, mouthOpen * 0.85, 0, 1),
    mouthSmile: num(r.mouthSmile, 0.16, -1, 1),
    mouthWidth: num(r.mouthWidth, 0, -1, 1),
    upperLipRaise: num(r.upperLipRaise, 0, -1, 1),
    lowerLipDrop: num(r.lowerLipDrop, 0, 0, 1),
    lipStretch: num(r.lipStretch, 0, 0, 1),
    lipPucker: num(r.lipPucker, 0, 0, 1),
    mouthCornerLeft: num(r.mouthCornerLeft, 0, -1, 1),
    mouthCornerRight: num(r.mouthCornerRight, 0, -1, 1),
    cheekPuffLeft: num(r.cheekPuffLeft, 0, -1, 1),
    cheekPuffRight: num(r.cheekPuffRight, 0, -1, 1),
  };
}

/**
 * Evaluates a phoneme dialogue timeline with smooth attack/hold/release coarticulation.
 * Returns null if no phoneme influences the current frame.
 */
export function evaluatePhonemeTrackAtFrame(
  phonemes: PhonemeKeyframe[] | undefined,
  frame: number,
): { mouth: Partial<FacePoseData>; weight: number; activePhoneme: PhonemeId | null } | null {
  if (!phonemes || phonemes.length === 0) return null;

  let totalWeight = 0;
  let activePhoneme: PhonemeId | null = null;
  let maxW = 0;
  const accum: Partial<Record<keyof FacePoseData, number>> = {};

  for (const ev of phonemes) {
    const def = PHONEMES[ev.phoneme];
    if (!def) continue;
    const dur = Math.max(1, ev.durationFrames);
    const fade = Math.min(2.5, dur * 0.35);
    const start = ev.frame;
    const end = ev.frame + dur;
    if (frame < start - fade || frame > end + fade) continue;

    let env = 0;
    if (frame < start) {
      env = smoothstep(start - fade, start, frame);
    } else if (frame <= end) {
      env = 1;
    } else {
      env = 1 - smoothstep(end, end + fade, frame);
    }
    const w = env * clamp(ev.intensity, 0, 1);
    if (w <= 1e-4) continue;

    totalWeight += w;
    if (w > maxW) {
      maxW = w;
      activePhoneme = ev.phoneme;
    }
    for (const [k, v] of Object.entries(def.mouth) as Array<[keyof FacePoseData, number]>) {
      accum[k] = (accum[k] ?? 0) + v * w;
    }
  }

  if (totalWeight <= 1e-4) return null;

  const inv = 1 / totalWeight;
  const mouth: Partial<FacePoseData> = {};
  for (const [k, v] of Object.entries(accum) as Array<[keyof FacePoseData, number]>) {
    mouth[k] = roundNum(v * inv, 4);
  }
  return { mouth, weight: clamp(totalWeight, 0, 1), activePhoneme };
}

/**
 * Converts a short line of dialogue text into an editable PhonemeKeyframe sequence.
 */
export function parseTextToPhonemes(
  text: string,
  startFrame: number,
  fps: number,
  phonemesPerSec = 7,
): PhonemeKeyframe[] {
  const clean = text.toUpperCase().replace(/[^A-Z\s.,!?]/g, '');
  if (!clean.trim()) return [];
  const stepFrames = Math.max(2, Math.round(fps / Math.max(2, phonemesPerSec)));
  const out: PhonemeKeyframe[] = [];
  let cursor = Math.max(0, Math.round(startFrame));

  const push = (phoneme: PhonemeId, durMult = 1, intensity = 0.9) => {
    out.push({
      id: `ph_${cursor}_${out.length}_${Math.random().toString(36).slice(2, 6)}`,
      frame: cursor,
      phoneme,
      durationFrames: Math.max(2, Math.round(stepFrames * durMult)),
      intensity,
    });
    cursor += Math.max(2, Math.round(stepFrames * durMult));
  };

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    const next = clean[i + 1] ?? '';

    if (ch === ' ') {
      cursor += Math.max(1, Math.round(stepFrames * 0.45));
      continue;
    }
    if (ch === '.' || ch === '!' || ch === '?') {
      push('rest', 1.4, 0.8);
      continue;
    }
    if (ch === ',') {
      push('rest', 0.8, 0.7);
      continue;
    }
    // Digraphs
    if (ch === 'T' && next === 'H') {
      push('TH', 0.95, 0.9);
      i++;
      continue;
    }
    if ((ch === 'S' || ch === 'C') && next === 'H') {
      push('SH', 1.0, 0.92);
      i++;
      continue;
    }
    if (ch === 'O' && next === 'O') {
      push('U', 1.15, 0.95);
      i++;
      continue;
    }
    if (ch === 'E' && next === 'E') {
      push('I', 1.1, 0.95);
      i++;
      continue;
    }

    switch (ch) {
      case 'A': push('A', 1.1, 0.95); break;
      case 'E': push('E', 1.0, 0.9); break;
      case 'I':
      case 'Y': push('I', 0.95, 0.88); break;
      case 'O': push('O', 1.1, 0.95); break;
      case 'U': push('U', 1.05, 0.92); break;
      case 'M': push('M', 0.85, 0.95); break;
      case 'B': push('B', 0.75, 0.95); break;
      case 'P': push('P', 0.75, 0.96); break;
      case 'F': push('F', 0.85, 0.9); break;
      case 'V': push('V', 0.85, 0.9); break;
      case 'L': push('L', 0.8, 0.85); break;
      case 'W': push('W', 0.9, 0.92); break;
      case 'S':
      case 'Z':
      case 'C': push('S', 0.85, 0.88); break;
      case 'J': push('SH', 0.9, 0.88); break;
      case 'T':
      case 'D':
      case 'N':
      case 'R': push('E', 0.7, 0.55); break;
      case 'K':
      case 'G':
      case 'Q':
      case 'H': push('A', 0.65, 0.48); break;
      default: break;
    }
  }

  return out;
}

const _gazeLocalDir = new THREE.Vector3();
const _gazeInvQuat = new THREE.Quaternion();

/**
 * Computes clamped left/right eye look coordinates (-1..1) with natural convergence
 * so both eyes track a 3D world-space target smoothly without over-rotating.
 */
export function computeGazeLookForTarget(
  headWorldPos: Vec3,
  headWorldQuat: THREE.Quaternion,
  targetWorldPos: Vec3,
  options?: { layout?: ResolvedFaceLayout; headScale?: number },
): {
  eyeLeftLookX: number;
  eyeLeftLookY: number;
  eyeRightLookX: number;
  eyeRightLookY: number;
} {
  const layout = options?.layout ?? resolveFaceLayout();
  const hs = Number.isFinite(options?.headScale) && (options?.headScale ?? 0) > 0 ? options!.headScale! : 1;
  _gazeInvQuat.copy(headWorldQuat).invert();

  const computeOneEye = (eyeCenter: Vec3) => {
    const eyeLocalOffset = new THREE.Vector3(
      eyeCenter.x * hs,
      eyeCenter.y * hs,
      eyeCenter.z * hs,
    ).applyQuaternion(headWorldQuat);
    _gazeLocalDir.set(
      targetWorldPos.x - (headWorldPos.x + eyeLocalOffset.x),
      targetWorldPos.y - (headWorldPos.y + eyeLocalOffset.y),
      targetWorldPos.z - (headWorldPos.z + eyeLocalOffset.z),
    );
    _gazeLocalDir.applyQuaternion(_gazeInvQuat);
    const dist = Math.max(1e-4, _gazeLocalDir.length());
    // Clamp behind-head targets cleanly forward so eyes never roll backwards
    const zForward = Math.max(0.15, _gazeLocalDir.z);
    const yaw = Math.atan2(_gazeLocalDir.x, zForward);
    const pitch = Math.atan2(_gazeLocalDir.y, Math.hypot(_gazeLocalDir.x, zForward));
    // Max comfortable cartoon eye sweep ≈ 34° yaw, 24° pitch
    const maxYaw = 0.59;
    const maxPitch = 0.42;
    if (!Number.isFinite(dist)) return { x: 0, y: 0 };
    return {
      x: roundNum(clamp(yaw / maxYaw, -1, 1), 3),
      y: roundNum(clamp(pitch / maxPitch, -1, 1), 3),
    };
  };

  // Match shared anatomical eye centers: Left at +X, Right at -X
  const left = computeOneEye(layout.eyes.leftCenter);
  const right = computeOneEye(layout.eyes.rightCenter);
  return {
    eyeLeftLookX: left.x,
    eyeLeftLookY: left.y,
    eyeRightLookX: right.x,
    eyeRightLookY: right.y,
  };
}

/**
 * Deterministic, frame-accurate procedural living face offsets:
 *  - Natural blinking (fast close, slightly softer open)
 *  - Small eye micro-saccades
 *  - Gentle facial muscle breathing & slight brow/cheek life
 *  - Slight natural asymmetry
 * Scrubbing backwards/forwards always reproduces the exact same face pose (no flicker!).
 */
export function evaluateProceduralFaceOffset(
  settings: ProceduralFaceSettings | undefined,
  timeSec: number,
  seed = 1,
): Partial<FacePoseData> {
  if (!settings || !settings.enabled) return {};
  const t = Math.max(0, Number.isFinite(timeSec) ? timeSec : 0);
  const offset: Partial<FacePoseData> = {};

  if (settings.autoBlink) {
    const interval = Math.max(1.4, Math.min(10, settings.blinkIntervalSec || 3.6));
    const dur = Math.max(0.08, Math.min(0.45, settings.blinkDurationSec || 0.16));
    const cycle = Math.floor((t + seed * 0.7) / interval);
    // Subtle deterministic variation in blink timing per cycle
    const jitter = Math.sin(cycle * 12.9898 + seed * 4.141) * 0.35;
    const localT = (t + seed * 0.7) % interval;
    const blinkCenter = Math.max(dur, interval * 0.52 + jitter);
    const halfClose = dur * 0.42;
    const halfOpen = dur * 0.58;
    let blink = 0;
    if (localT >= blinkCenter - halfClose && localT <= blinkCenter) {
      blink = smoothstep(blinkCenter - halfClose, blinkCenter, localT);
    } else if (localT > blinkCenter && localT <= blinkCenter + halfOpen) {
      blink = 1 - smoothstep(blinkCenter, blinkCenter + halfOpen, localT);
    }
    if (blink > 0.001) {
      offset.blinkLeft = blink;
      offset.blinkRight = blink;
    }
  }

  if (settings.eyeSaccades) {
    const amt = clamp(settings.saccadeAmount ?? 0.35, 0, 1) * 0.16;
    const sx =
      Math.sin(t * 1.15 + seed * 2.1) * 0.55 +
      Math.sin(t * 2.83 + seed * 5.7) * 0.3 +
      Math.sin(t * 5.4 + seed) * 0.15;
    const sy =
      Math.cos(t * 0.92 + seed * 1.7) * 0.55 +
      Math.sin(t * 2.27 + seed * 3.9) * 0.35;
    offset.eyeLookX = sx * amt;
    offset.eyeLookY = sy * amt * 0.75;
  }

  if (settings.microExpression) {
    const amt = clamp(settings.microAmount ?? 0.25, 0, 1);
    const breath = Math.sin(t * 1.75 + seed) * 0.05 * amt;
    offset.browLeftRaise = breath + Math.sin(t * 0.8 + seed * 1.9) * 0.045 * amt;
    offset.browRightRaise = breath + Math.sin(t * 0.77 + seed * 2.3) * 0.045 * amt;
    offset.mouthSmile = Math.sin(t * 0.65 + seed) * 0.04 * amt;
    offset.cheekPuffLeft = Math.sin(t * 1.75 + seed) * 0.03 * amt;
    offset.cheekPuffRight = Math.sin(t * 1.75 + seed) * 0.03 * amt;
  }

  if (settings.asymmetry) {
    const asym = clamp(settings.asymmetryAmount ?? 0.25, 0, 1);
    offset.browLeftRaise = (offset.browLeftRaise ?? 0) + 0.045 * asym;
    offset.browRightTilt = (offset.browRightTilt ?? 0) + 0.05 * asym;
    offset.mouthCornerRight = (offset.mouthCornerRight ?? 0) + 0.09 * asym;
    offset.eyeSquintLeft = (offset.eyeSquintLeft ?? 0) + 0.04 * asym;
  }

  return offset;
}

/**
 * Layers base expression + optional phoneme lip-sync + optional 3D gaze target +
 * optional deterministic procedural life offsets into one final clamped FacePoseData.
 */
export function composeFinalFacePose(params: {
  basePose: FacePoseData;
  phonemeEval?: { mouth: Partial<FacePoseData>; weight: number } | null;
  gazeLook?: {
    eyeLeftLookX: number;
    eyeLeftLookY: number;
    eyeRightLookX: number;
    eyeRightLookY: number;
  } | null;
  gazeBlend?: number;
  proceduralOffset?: Partial<FacePoseData>;
}): FacePoseData {
  const out = upgradeFacePose(params.basePose);

  // Layer phoneme lip-sync smoothly over mouth/jaw/cheeks
  if (params.phonemeEval && params.phonemeEval.weight > 1e-4) {
    const pw = clamp(params.phonemeEval.weight, 0, 1);
    for (const [k, v] of Object.entries(params.phonemeEval.mouth) as Array<[keyof FacePoseData, number]>) {
      const cur = out[k] ?? 0;
      out[k] = cur + (v - cur) * pw;
    }
  }

  // Layer 3D gaze tracking cleanly over eye look channels
  if (params.gazeLook) {
    const gb = clamp(params.gazeBlend ?? 1, 0, 1);
    out.eyeLeftLookX = lerp(out.eyeLeftLookX ?? out.eyeLookX, params.gazeLook.eyeLeftLookX, gb);
    out.eyeLeftLookY = lerp(out.eyeLeftLookY ?? out.eyeLookY, params.gazeLook.eyeLeftLookY, gb);
    out.eyeRightLookX = lerp(out.eyeRightLookX ?? out.eyeLookX, params.gazeLook.eyeRightLookX, gb);
    out.eyeRightLookY = lerp(out.eyeRightLookY ?? out.eyeLookY, params.gazeLook.eyeRightLookY, gb);
    out.eyeLookX = roundNum((out.eyeLeftLookX + out.eyeRightLookX) * 0.5, 4);
    out.eyeLookY = roundNum((out.eyeLeftLookY + out.eyeRightLookY) * 0.5, 4);
  }

  // Layer procedural living offsets additively (blink uses max so manual wink isn't cancelled)
  const proc = params.proceduralOffset;
  if (proc) {
    if (proc.blinkLeft) out.blinkLeft = Math.max(out.blinkLeft, proc.blinkLeft);
    if (proc.blinkRight) out.blinkRight = Math.max(out.blinkRight, proc.blinkRight);
    if (proc.eyeLookX) {
      out.eyeLookX += proc.eyeLookX;
      out.eyeLeftLookX = (out.eyeLeftLookX ?? out.eyeLookX) + proc.eyeLookX;
      out.eyeRightLookX = (out.eyeRightLookX ?? out.eyeLookX) + proc.eyeLookX;
    }
    if (proc.eyeLookY) {
      out.eyeLookY += proc.eyeLookY;
      out.eyeLeftLookY = (out.eyeLeftLookY ?? out.eyeLookY) + proc.eyeLookY;
      out.eyeRightLookY = (out.eyeRightLookY ?? out.eyeLookY) + proc.eyeLookY;
    }
    if (proc.browLeftRaise) out.browLeftRaise += proc.browLeftRaise;
    if (proc.browRightRaise) out.browRightRaise += proc.browRightRaise;
    if (proc.browRightTilt) out.browRightTilt += proc.browRightTilt;
    if (proc.mouthSmile) out.mouthSmile += proc.mouthSmile;
    if (proc.mouthCornerRight) out.mouthCornerRight = (out.mouthCornerRight ?? 0) + proc.mouthCornerRight;
    if (proc.cheekPuffLeft) out.cheekPuffLeft = (out.cheekPuffLeft ?? 0) + proc.cheekPuffLeft;
    if (proc.cheekPuffRight) out.cheekPuffRight = (out.cheekPuffRight ?? 0) + proc.cheekPuffRight;
    if (proc.eyeSquintLeft) out.eyeSquintLeft = (out.eyeSquintLeft ?? 0) + proc.eyeSquintLeft;
  }

  return sanitizeFacePose(out) ?? createDefaultFacePose();
}

/**
 * Applies full V0.4 FacePoseData onto the Sample Humanoid facial anatomy:
 * rotating eyeballs (with irises, pupils & catchlights), spherical upper & lower eyelids,
 * curved eyebrows, hinged jaw/chin, teeth, tongue, morphable upper/lower lips,
 * mouth corners, and cheeks.
 */
export function applyFacePoseToHumanoid(
  root: THREE.Object3D,
  rawFace: FacePoseData,
  layoutOverride?: ResolvedFaceLayout,
): void {
  const face = upgradeFacePose(rawFace);
  const layout =
    layoutOverride ??
    (root.userData.faceLayout as ResolvedFaceLayout | undefined) ??
    resolveFaceLayout();

  // 1) Eyeball pivot rotation (spherical gaze tracking)
  const applyEye = (label: 'Left' | 'Right', lx: number, ly: number, blink: number, squint: number, widen: number) => {
    const pivot = root.getObjectByName(`${label} EyePivot`);
    if (pivot) {
      pivot.rotation.y = clamp(lx, -1, 1) * 0.48;
      pivot.rotation.x = -clamp(ly, -1, 1) * 0.34;
    }

    const upperLid = root.getObjectByName(`${label} UpperEyelid`);
    const lowerLid = root.getObjectByName(`${label} LowerEyelid`);
    const b = clamp(blink, 0, 1);
    const sq = clamp(squint, 0, 1);
    const wi = clamp(widen, 0, 1);

    if (upperLid) {
      // Open neutral ≈ -0.58 rad (above iris), Wide ≈ -0.90, Squint ≈ -0.24, Closed ≈ +0.04
      const baseOpen = layout.eyes.upperLidRestRotX - wi * 0.32 + sq * 0.34;
      upperLid.rotation.x = baseOpen + (0.04 - baseOpen) * b;
    }
    if (lowerLid) {
      // Open neutral ≈ +0.52 rad (below iris), Wide ≈ +0.78, Squint ≈ +0.02, Closed ≈ +0.02
      const baseLow = layout.eyes.lowerLidRestRotX + wi * 0.26 - sq * 0.5;
      lowerLid.rotation.x = baseLow + (0.02 - baseLow) * b;
    }
  };

  applyEye(
    'Left',
    face.eyeLeftLookX ?? face.eyeLookX,
    face.eyeLeftLookY ?? face.eyeLookY,
    face.blinkLeft,
    face.eyeSquintLeft ?? 0,
    face.eyeWidenLeft ?? 0,
  );
  applyEye(
    'Right',
    face.eyeRightLookX ?? face.eyeLookX,
    face.eyeRightLookY ?? face.eyeLookY,
    face.blinkRight,
    face.eyeSquintRight ?? 0,
    face.eyeWidenRight ?? 0,
  );

  // 2) Curved eyebrows (resolved anchor + animation offset)
  const leftBrow = root.getObjectByName('Left Eyebrow');
  const rightBrow = root.getObjectByName('Right Eyebrow');
  if (leftBrow) {
    const raise = clamp(face.browLeftRaise, -1, 1);
    const tilt = clamp(face.browLeftTilt, -1, 1);
    const fx = clamp(face.browLeftX ?? 0, -1, 1);
    leftBrow.position.x = layout.eyebrows.leftAnchor.x + fx * 0.015;
    leftBrow.position.y = layout.eyebrows.leftAnchor.y + raise * 0.032;
    leftBrow.rotation.z = tilt * 0.42;
  }
  if (rightBrow) {
    const raise = clamp(face.browRightRaise, -1, 1);
    const tilt = clamp(face.browRightTilt, -1, 1);
    const fx = clamp(face.browRightX ?? 0, -1, 1);
    rightBrow.position.x = layout.eyebrows.rightAnchor.x - fx * 0.015;
    rightBrow.position.y = layout.eyebrows.rightAnchor.y + raise * 0.032;
    rightBrow.rotation.z = -tilt * 0.42;
  }

  // 3) Jaw hinge, teeth & tongue (revealed smoothly only when mouth/jaw opens)
  const jawOpen = clamp(face.jawOpen ?? face.mouthOpen * 0.85, 0, 1);
  const mouthOpen = clamp(face.mouthOpen, 0, 1);
  const openAmt = Math.max(mouthOpen, jawOpen);

  const jawPivot = root.getObjectByName('Jaw Pivot');
  if (jawPivot) {
    jawPivot.rotation.x = jawOpen * 0.42;
  }
  const upperTeeth = root.getObjectByName('Upper Teeth');
  if (upperTeeth) {
    upperTeeth.visible = openAmt > 0.14;
  }
  const lowerTeeth = root.getObjectByName('Lower Teeth');
  if (lowerTeeth) {
    lowerTeeth.visible = openAmt > 0.18;
  }
  const tongue = root.getObjectByName('Tongue');
  if (tongue) {
    tongue.visible = openAmt > 0.22;
    tongue.position.y = layout.mouth.tongueAnchor.y + (mouthOpen > 0.35 ? 0.006 : 0);
  }

  // 4) Morphable Upper & Lower Lips + Mouth Corners + Mouth Cavity + Cheeks
  const smile = clamp(face.mouthSmile, -1, 1);
  const width = clamp(face.mouthWidth, -1, 1);
  const upperRaise = clamp(face.upperLipRaise ?? 0, -1, 1);
  const lowerDrop = clamp(face.lowerLipDrop ?? 0, 0, 1);
  const stretch = clamp(face.lipStretch ?? 0, 0, 1);
  const pucker = clamp(face.lipPucker ?? 0, 0, 1);
  const cornerL = clamp(face.mouthCornerLeft ?? 0, -1, 1);
  const cornerR = clamp(face.mouthCornerRight ?? 0, -1, 1);
  const press = clamp(-upperRaise, 0, 1) * (1 - mouthOpen);

  const applyLipMorphs = (mesh: THREE.Mesh | undefined) => {
    if (!mesh || !mesh.morphTargetDictionary || !mesh.morphTargetInfluences) return;
    const d = mesh.morphTargetDictionary;
    const inf = mesh.morphTargetInfluences;
    if ('Smile' in d) inf[d.Smile] = Math.max(0, smile);
    if ('Frown' in d) inf[d.Frown] = Math.max(0, -smile);
    if ('Open' in d) inf[d.Open] = Math.max(mouthOpen, jawOpen * 0.85);
    if ('Stretch' in d) inf[d.Stretch] = stretch;
    if ('Pucker' in d) inf[d.Pucker] = pucker;
    if ('CornerLeft' in d) inf[d.CornerLeft] = Math.max(0, cornerL);
    if ('CornerRight' in d) inf[d.CornerRight] = Math.max(0, cornerR);
    if ('Press' in d) inf[d.Press] = press;
  };

  const upperLip = root.getObjectByName('Upper Lip') as THREE.Mesh | undefined;
  const lowerLip = root.getObjectByName('Lower Lip') as THREE.Mesh | undefined;
  applyLipMorphs(upperLip);
  applyLipMorphs(lowerLip);

  const lipScaleX = Math.max(0.55, 1 + width * 0.22 + stretch * 0.14 - pucker * 0.3);
  if (upperLip) {
    upperLip.position.y = layout.mouth.upperLipAnchor.y + upperRaise * 0.012;
    upperLip.position.z = layout.mouth.upperLipAnchor.z + pucker * 0.01;
    upperLip.scale.set(
      lipScaleX * layout.mouth.widthScale,
      layout.mouth.upperLipThicknessScale,
      1 + pucker * 0.14,
    );
  }
  if (lowerLip) {
    lowerLip.position.y = layout.mouth.lowerLipAnchor.y - lowerDrop * 0.014 - upperRaise * 0.003;
    lowerLip.position.z = layout.mouth.lowerLipAnchor.z + pucker * 0.01;
    lowerLip.scale.set(
      lipScaleX * layout.mouth.widthScale,
      layout.mouth.lowerLipThicknessScale,
      1 + pucker * 0.14,
    );
  }

  // Subtle mouth corner anchors keep upper/lower lips joined continuously during smiles & smirks
  const leftCorner = root.getObjectByName('Left MouthCorner');
  const rightCorner = root.getObjectByName('Right MouthCorner');
  const cornerX = layout.mouth.cornerBaseX * lipScaleX * (1 + Math.max(0, smile) * 0.14 - pucker * 0.25);
  if (leftCorner) {
    leftCorner.position.set(
      cornerX,
      layout.mouth.cornerLeftAnchor.y + smile * 0.018 + cornerL * 0.02 - jawOpen * 0.01,
      layout.mouth.cornerLeftAnchor.z - Math.max(0, smile) * 0.009 + pucker * 0.008,
    );
  }
  if (rightCorner) {
    rightCorner.position.set(
      -cornerX,
      layout.mouth.cornerRightAnchor.y + smile * 0.018 + cornerR * 0.02 - jawOpen * 0.01,
      layout.mouth.cornerRightAnchor.z - Math.max(0, smile) * 0.009 + pucker * 0.008,
    );
  }

  // Dark mouth cavity opens smoothly behind teeth & lips only when mouth/jaw opens
  const cavity = root.getObjectByName('Mouth Cavity') as THREE.Mesh | undefined;
  if (cavity) {
    cavity.visible = openAmt > 0.08;
    cavity.scale.set(
      Math.max(0.45, layout.mouth.cavityRestScale.x + width * 0.24 - pucker * 0.38),
      layout.mouth.cavityRestScale.y + openAmt * 0.8,
      layout.mouth.cavityRestScale.z,
    );
    cavity.position.y = layout.mouth.cavityAnchor.y - openAmt * 0.016 + smile * 0.005;
  }

  // Opaque matte cheek cushions lift gently on smiles and puff outward smoothly
  const cheekL = root.getObjectByName('Left Cheek');
  const cheekR = root.getObjectByName('Right Cheek');
  const cL = clamp(face.cheekPuffLeft ?? 0, -1, 1);
  const cR = clamp(face.cheekPuffRight ?? 0, -1, 1);
  if (cheekL) {
    cheekL.position.y = layout.cheeks.leftAnchor.y + Math.max(0, smile) * 0.014 + cL * 0.006;
    cheekL.scale.set(
      layout.cheeks.baseScale.x + cL * 0.14,
      layout.cheeks.baseScale.y + cL * 0.08,
      layout.cheeks.baseScale.z + Math.max(0, cL) * 0.28,
    );
  }
  if (cheekR) {
    cheekR.position.y = layout.cheeks.rightAnchor.y + Math.max(0, smile) * 0.014 + cR * 0.006;
    cheekR.scale.set(
      layout.cheeks.baseScale.x + cR * 0.14,
      layout.cheeks.baseScale.y + cR * 0.08,
      layout.cheeks.baseScale.z + Math.max(0, cR) * 0.28,
    );
  }
}

/** Classifies a morph target name across ARKit, VRM/VRoid, Ready Player Me, and custom conventions. */
export function categorizeMorphTarget(name: string): MorphTargetCategory {
  const n = name.toLowerCase();
  if (/viseme|aa|oh|ih|ou|ee|pp|ff|th|ch|ss|nn|rr|kk|dd/.test(n) && (n.includes('viseme') || n.length <= 4)) {
    return 'viseme';
  }
  if (/blink|eyeclose|eyelid|wink/.test(n)) return 'blink';
  if (/eyelook|gaze|look(up|down|left|right|in|out)/.test(n)) return 'eyeGaze';
  if (/squint|widen|eyeopen/.test(n)) return 'squint';
  if (/brow|eyebrow|furrow/.test(n)) return 'brows';
  if (/jaw|mouthopen|openmouth|^open$/.test(n)) return 'jaw';
  if (/smile|happy|grin|cornerleft|cornerright/.test(n)) return 'smile';
  if (/frown|sad|scowl/.test(n)) return 'frown';
  if (/lip|pucker|funnel|stretch|press|kiss|sneer|mouth/.test(n)) return 'lips';
  if (/cheek|puff|blush/.test(n)) return 'cheeks';
  return 'other';
}

/**
 * Discovers all unique morph targets across meshes inside any Object3D hierarchy
 * (works for both imported GLB/GLTF models and procedural morph geometries).
 */
export function inspectMorphTargets(root: THREE.Object3D): MorphTargetInfo[] {
  const counts = new Map<string, number>();
  root.traverse((node) => {
    const mesh = node as THREE.Mesh;
    if (mesh.isMesh && mesh.morphTargetDictionary) {
      for (const name of Object.keys(mesh.morphTargetDictionary)) {
        counts.set(name, (counts.get(name) ?? 0) + 1);
      }
    }
  });
  return Array.from(counts.entries())
    .map(([name, meshCount]) => ({
      name,
      meshCount,
      category: categorizeMorphTarget(name),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Analyzes discovered morph targets on an imported model (or procedural rig) and maps
 * common ARKit / VRM / Ready Player Me / English blendshape names to logical face controls.
 */
export function detectFacialMorphSummary(
  morphTargets: MorphTargetInfo[],
): DetectedFacialMorphSummary {
  const names = morphTargets.map((m) => m.name);
  const match = (regex: RegExp) => names.filter((n) => regex.test(n));

  const mappings: Record<string, string[]> = {
    blinkLeft: match(/^(eyeBlinkLeft|blink_l|blinkLeft|eye_blink_l|Fcl_EYE_Close_L)$/i),
    blinkRight: match(/^(eyeBlinkRight|blink_r|blinkRight|eye_blink_r|Fcl_EYE_Close_R)$/i),
    blinkBoth: match(/^(blink|eyeBlink|eyesClosed|Fcl_EYE_Close)$/i),
    eyeLookLeft: match(/eyeLookOutLeft|eyeLookInRight|lookLeft/i),
    eyeLookRight: match(/eyeLookInLeft|eyeLookOutRight|lookRight/i),
    eyeLookUp: match(/eyeLookUp/i),
    eyeLookDown: match(/eyeLookDown/i),
    eyeSquintLeft: match(/eyeSquintLeft|squint_l/i),
    eyeSquintRight: match(/eyeSquintRight|squint_r/i),
    browUp: match(/browInnerUp|browOuterUp|browRaise|brow_up|Fcl_BRW_Surprised/i),
    browDown: match(/browDown|brow_down|Fcl_BRW_Angry/i),
    jawOpen: match(/^(jawOpen|mouthOpen|Open|viseme_aa|Fcl_MTH_A)$/i),
    smile: match(/mouthSmile|smile|happy|Fcl_MTH_Fun|Fcl_MTH_Joy/i),
    frown: match(/mouthFrown|frown|sad|Fcl_MTH_Sorrow/i),
    pucker: match(/mouthPucker|mouthFunnel|pucker|viseme_U|viseme_O|Fcl_MTH_O|Fcl_MTH_U/i),
    stretch: match(/mouthStretch|stretch|viseme_E|viseme_I|Fcl_MTH_E|Fcl_MTH_I/i),
    press: match(/mouthPress|mouthClose|press|viseme_PP/i),
    cheekPuff: match(/cheekPuff|cheekSquint|puff/i),
    visemes: match(/viseme_|Fcl_MTH_(A|I|U|E|O)/i),
  };

  const hasARKit = names.some((n) => /^(eyeBlinkLeft|jawOpen|mouthSmileLeft|browInnerUp)$/.test(n));
  const hasVRM = names.some((n) => /^Fcl_(EYE|BRW|MTH)_/.test(n));
  const hasViseme = names.some((n) => /^viseme_/i.test(n));
  const convention: DetectedFacialMorphSummary['convention'] =
    names.length === 0
      ? 'None'
      : hasARKit
        ? 'ARKit'
        : hasVRM
          ? 'VRM/VRoid'
          : hasViseme
            ? 'Viseme/RPM'
            : 'Custom';

  return {
    totalMorphs: names.length,
    supportedFeatures: {
      blink: mappings.blinkLeft.length > 0 || mappings.blinkRight.length > 0 || mappings.blinkBoth.length > 0,
      eyeGaze: mappings.eyeLookLeft.length > 0 || mappings.eyeLookRight.length > 0 || mappings.eyeLookUp.length > 0 || mappings.eyeLookDown.length > 0,
      squint: mappings.eyeSquintLeft.length > 0 || mappings.eyeSquintRight.length > 0,
      brows: mappings.browUp.length > 0 || mappings.browDown.length > 0,
      jaw: mappings.jawOpen.length > 0,
      smile: mappings.smile.length > 0,
      frown: mappings.frown.length > 0,
      lips: mappings.pucker.length > 0 || mappings.stretch.length > 0 || mappings.press.length > 0,
      cheeks: mappings.cheekPuff.length > 0,
      visemes: mappings.visemes.length > 0,
    },
    mappings,
    convention,
  };
}

/**
 * Applies FacePoseData to an imported GLB/GLTF model using ONLY the morph targets that
 * actually exist in its detected facial morph mapping. Leaves unmapped morphs untouched.
 */
export function applyMappedFaceToGLTF(
  root: THREE.Object3D,
  rawFace: FacePoseData,
  summary: DetectedFacialMorphSummary | undefined,
): void {
  if (!summary || summary.totalMorphs === 0) return;
  const face = upgradeFacePose(rawFace);
  const m = summary.mappings;
  const weights: Record<string, number> = {};
  const setAll = (list: string[] | undefined, value: number) => {
    if (!list) return;
    const clamped = clamp(value, 0, 1);
    for (const name of list) weights[name] = clamped;
  };

  setAll(m.blinkLeft, face.blinkLeft);
  setAll(m.blinkRight, face.blinkRight);
  setAll(m.blinkBoth, (face.blinkLeft + face.blinkRight) * 0.5);
  setAll(m.eyeLookLeft, Math.max(0, -face.eyeLookX));
  setAll(m.eyeLookRight, Math.max(0, face.eyeLookX));
  setAll(m.eyeLookUp, Math.max(0, face.eyeLookY));
  setAll(m.eyeLookDown, Math.max(0, -face.eyeLookY));
  setAll(m.eyeSquintLeft, face.eyeSquintLeft ?? 0);
  setAll(m.eyeSquintRight, face.eyeSquintRight ?? 0);
  setAll(m.browUp, Math.max(0, (face.browLeftRaise + face.browRightRaise) * 0.5));
  setAll(m.browDown, Math.max(0, -(face.browLeftRaise + face.browRightRaise) * 0.5));
  setAll(m.jawOpen, Math.max(face.jawOpen ?? 0, face.mouthOpen));
  setAll(m.smile, Math.max(0, face.mouthSmile));
  setAll(m.frown, Math.max(0, -face.mouthSmile));
  setAll(m.pucker, face.lipPucker ?? 0);
  setAll(m.stretch, face.lipStretch ?? 0);
  setAll(m.cheekPuff, Math.max(0, ((face.cheekPuffLeft ?? 0) + (face.cheekPuffRight ?? 0)) * 0.5));

  if (Object.keys(weights).length > 0) {
    applyMorphWeightsToObject(root, weights);
  }
}

/**
 * Applies named morph target weights (0..1) across every matching mesh in a hierarchy.
 */
export function applyMorphWeightsToObject(
  root: THREE.Object3D,
  weights: Record<string, number>,
): void {
  root.traverse((node) => {
    const mesh = node as THREE.Mesh;
    if (!mesh.isMesh || !mesh.morphTargetDictionary || !mesh.morphTargetInfluences) return;
    for (const [name, rawVal] of Object.entries(weights)) {
      const idx = mesh.morphTargetDictionary[name];
      if (idx !== undefined) {
        mesh.morphTargetInfluences[idx] = clamp(Number(rawVal) || 0, 0, 1);
      }
    }
  });
}

/** Reusable starter facial animation clips (expressions + lip-sync). */
export const BUILT_IN_FACE_CLIPS: FacialClipAsset[] = [
  {
    id: 'face_clip_happy_surprise',
    name: 'Happy → Surprise',
    durationFrames: 48,
    fps: 24,
    isBuiltIn: true,
    keyframes: [
      { frame: 0, interpolation: 'smooth', expressionName: 'happy', facePose: FACE_EXPRESSIONS.happy.pose },
      { frame: 20, interpolation: 'smooth', expressionName: 'confusion', facePose: FACE_EXPRESSIONS.confusion.pose },
      { frame: 36, interpolation: 'smooth', expressionName: 'surprise', facePose: FACE_EXPRESSIONS.surprise.pose },
      { frame: 48, interpolation: 'smooth', expressionName: 'neutral', facePose: FACE_EXPRESSIONS.neutral.pose },
    ],
  },
  {
    id: 'face_clip_glance_wink',
    name: 'Side Glance & Wink',
    durationFrames: 42,
    fps: 24,
    isBuiltIn: true,
    keyframes: [
      { frame: 0, interpolation: 'smooth', expressionName: 'neutral', facePose: FACE_EXPRESSIONS.neutral.pose },
      {
        frame: 12,
        interpolation: 'smooth',
        facePose: makeExpr({ eyeLookX: 0.72, eyeLookY: 0.08, mouthSmile: 0.55, mouthCornerRight: 0.35 }),
      },
      { frame: 26, interpolation: 'smooth', expressionName: 'wink', facePose: FACE_EXPRESSIONS.wink.pose },
      { frame: 42, interpolation: 'smooth', expressionName: 'happy', facePose: FACE_EXPRESSIONS.happy.pose },
    ],
  },
  {
    id: 'face_clip_hello',
    name: 'Greeting "Hello!"',
    durationFrames: 36,
    fps: 24,
    isBuiltIn: true,
    keyframes: [
      { frame: 0, interpolation: 'smooth', expressionName: 'happy', facePose: FACE_EXPRESSIONS.happy.pose },
      { frame: 24, interpolation: 'smooth', expressionName: 'excitement', facePose: FACE_EXPRESSIONS.excitement.pose },
      { frame: 36, interpolation: 'smooth', expressionName: 'happy', facePose: FACE_EXPRESSIONS.happy.pose },
    ],
    phonemes: parseTextToPhonemes('Hello!', 2, 24, 6),
  },
  {
    id: 'face_clip_angry_scowl',
    name: 'Angry Scowl',
    durationFrames: 48,
    fps: 24,
    isBuiltIn: true,
    keyframes: [
      { frame: 0, interpolation: 'smooth', expressionName: 'neutral', facePose: FACE_EXPRESSIONS.neutral.pose },
      { frame: 14, interpolation: 'smooth', expressionName: 'disgust', facePose: FACE_EXPRESSIONS.disgust.pose },
      { frame: 32, interpolation: 'smooth', expressionName: 'angry', facePose: FACE_EXPRESSIONS.angry.pose },
      { frame: 48, interpolation: 'smooth', expressionName: 'angry', facePose: FACE_EXPRESSIONS.angry.pose },
    ],
  },
  {
    id: 'face_clip_sad_sigh',
    name: 'Sad Sigh',
    durationFrames: 60,
    fps: 24,
    isBuiltIn: true,
    keyframes: [
      { frame: 0, interpolation: 'smooth', expressionName: 'neutral', facePose: FACE_EXPRESSIONS.neutral.pose },
      { frame: 18, interpolation: 'smooth', expressionName: 'sad', facePose: FACE_EXPRESSIONS.sad.pose },
      { frame: 36, interpolation: 'smooth', expressionName: 'sleepy', facePose: FACE_EXPRESSIONS.sleepy.pose },
      { frame: 60, interpolation: 'smooth', expressionName: 'sad', facePose: FACE_EXPRESSIONS.sad.pose },
    ],
  },
];

export function getAllFaceClips(customFaceClips?: FacialClipAsset[]): FacialClipAsset[] {
  return [...BUILT_IN_FACE_CLIPS, ...(customFaceClips ?? [])];
}
