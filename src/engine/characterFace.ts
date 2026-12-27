/**
 * Procedural Character Facial Structure & Shared Layout Resolver (V1.2 Phase 2A).
 *
 * Defines the versioned, optional `CharacterFace` data model using normalized offsets
 * (where `0` reproduces the exact pre-V1.2 default character appearance), plus the
 * single shared `resolveFaceLayout()` source of truth consumed by the head builder,
 * facial animator, gaze solver, and head-local rebuild pipeline.
 */
import type { Vec3 } from '../types/studio';

export const CHARACTER_FACE_VERSION = 1;

export interface CharacterFaceEyes {
  /** Normalized eyeball & socket scale offset (-1..1, 0 = default 0.049 m) */
  size: number;
  /** Normalized horizontal inter-ocular spacing offset (-1..1, 0 = default ±0.084 m) */
  spacing: number;
  /** Normalized vertical eye height offset (-1..1, 0 = default 0.165 m) */
  height: number;
  /** Normalized forward/back eye depth offset (-1..1, 0 = default 0.162 m) */
  depth: number;
  /** Normalized iris angular radius offset (-1..1, 0 = default 0.50 rad) */
  irisSize: number;
}

export interface CharacterFaceNose {
  /** Normalized nose width offset (-1..1) */
  width: number;
  /** Normalized nose projection/length offset (-1..1) */
  length: number;
  /** Normalized nose vertical position offset (-1..1) */
  height: number;
  /** Normalized nose tip vertical tilt/roundness offset (-1..1) */
  tip: number;
}

export interface CharacterFaceMouth {
  /** Normalized mouth width offset (-1..1) */
  width: number;
  /** Normalized upper lip thickness offset (-1..1) */
  upperLip: number;
  /** Normalized lower lip thickness offset (-1..1) */
  lowerLip: number;
}

export interface CharacterFaceJaw {
  /** Normalized jaw width offset (-1..1) */
  width: number;
  /** Normalized chin size offset (-1..1) */
  chinSize: number;
  /** Normalized chin forward projection offset (-1..1) */
  chinProjection: number;
}

export interface CharacterFaceCheeks {
  /** Normalized cheek fullness offset (-1..1) */
  fullness: number;
}

export interface CharacterFaceEars {
  /** Normalized ear scale offset (-1..1) */
  size: number;
  /** Normalized ear vertical position offset (-1..1) */
  height: number;
  /** Normalized ear backward/outward angle offset (-1..1) */
  angle: number;
  /** Normalized ear outward protrusion offset (-1..1) */
  protrusion: number;
}

export interface CharacterFaceHead {
  /** Normalized cranium width multiplier offset (-1..1) */
  width: number;
  /** Normalized cranium height multiplier offset (-1..1) */
  height: number;
}

export interface CharacterFace {
  version: 1;
  eyes: CharacterFaceEyes;
  nose: CharacterFaceNose;
  mouth: CharacterFaceMouth;
  jaw: CharacterFaceJaw;
  cheeks: CharacterFaceCheeks;
  ears: CharacterFaceEars;
  head: CharacterFaceHead;
}

/** Exact pre-V1.2 resting facial constants (in `Head Visual Root` local meters). */
export const DEFAULT_FACE_CONSTANTS = Object.freeze({
  eyeRadius: 0.049,
  eyePosX: 0.084,
  eyePosY: 0.165,
  eyePosZ: 0.162,
  irisRadius: 0.5,
  limbalInnerRadius: 0.42,
  pupilRadius: 0.23,
  upperLidInnerOffset: 0.001,
  upperLidOuterOffset: 0.0038,
  lowerLidInnerOffset: 0.0008,
  lowerLidOuterOffset: 0.0031,
  upperLashOffset: 0.0044,
  upperLidRestRotX: -0.58,
  lowerLidRestRotX: 0.52,
  socketOffsetZ: 0.022,
  socketRx: 0.056,
  socketRy: 0.052,
  socketRz: 0.052,
  eyebrowX: 0.086,
  eyebrowY: 0.236,
  eyebrowZ: 0.194,
  noseBridgeTopY: 0.16,
  noseBridgeTopZ: 0.19,
  noseBridgeTopR: 0.014,
  noseBridgeBottomY: 0.118,
  noseBridgeBottomZ: 0.214,
  noseBridgeBottomR: 0.023,
  noseTipY: 0.114,
  noseTipZ: 0.222,
  noseTipRx: 0.026,
  noseTipRy: 0.022,
  noseTipRz: 0.025,
  noseAlaX: 0.016,
  noseAlaY: 0.11,
  noseAlaZ: 0.21,
  noseAlaRx: 0.014,
  noseAlaRy: 0.013,
  noseAlaRz: 0.016,
  jawPivotY: 0.068,
  jawPivotZ: 0.02,
  chinY: -0.072,
  chinZ: 0.082,
  chinScaleX: 1.14,
  chinScaleY: 0.72,
  chinScaleZ: 0.72,
  upperLipY: 0.059,
  upperLipZ: 0.205,
  lowerLipY: -0.011,
  lowerLipZ: 0.184,
  mouthCornerX: 0.056,
  mouthCornerY: 0.058,
  mouthCornerZ: 0.19,
  mouthCavityY: 0.056,
  mouthCavityZ: 0.172,
  mouthCavityScaleX: 1.1,
  mouthCavityScaleY: 0.08,
  mouthCavityScaleZ: 0.56,
  upperTeethY: 0.061,
  upperTeethZ: 0.156,
  lowerTeethY: -0.016,
  lowerTeethZ: 0.132,
  tongueY: -0.018,
  tongueZ: 0.136,
  cheekX: 0.122,
  cheekY: 0.105,
  cheekZ: 0.156,
  cheekRotY: 0.45,
  cheekScaleX: 1.06,
  cheekScaleY: 0.72,
  cheekScaleZ: 0.42,
  earBaseX: 0.208,
  earUpperY: 0.146,
  earUpperZ: -0.02,
  earLobeInsetX: 0.004,
  earLobeY: 0.108,
  earLobeZ: -0.012,
  headRx: 0.224,
  headRy: 0.24,
  headRz: 0.226,
});

/** Zero-offset defaults reproducing the exact existing procedural face. */
export const DEFAULT_CHARACTER_FACE: Readonly<CharacterFace> = Object.freeze({
  version: CHARACTER_FACE_VERSION,
  eyes: Object.freeze({ size: 0, spacing: 0, height: 0, depth: 0, irisSize: 0 }),
  nose: Object.freeze({ width: 0, length: 0, height: 0, tip: 0 }),
  mouth: Object.freeze({ width: 0, upperLip: 0, lowerLip: 0 }),
  jaw: Object.freeze({ width: 0, chinSize: 0, chinProjection: 0 }),
  cheeks: Object.freeze({ fullness: 0 }),
  ears: Object.freeze({ size: 0, height: 0, angle: 0, protrusion: 0 }),
  head: Object.freeze({ width: 0, height: 0 }),
});

/** Bounded normalized offset ranges (future UI sliders stay safely inside anatomical limits). */
export const FACE_OFFSET_MIN = -1;
export const FACE_OFFSET_MAX = 1;

const EPS = 1e-6;

function clampOffset(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n)) return 0;
  const clamped = Math.max(FACE_OFFSET_MIN, Math.min(FACE_OFFSET_MAX, n));
  return Math.abs(clamped) < EPS ? 0 : clamped;
}

/** Creates a fresh mutable copy of the default zero-offset `CharacterFace`. */
export function createDefaultCharacterFace(): CharacterFace {
  return {
    version: CHARACTER_FACE_VERSION,
    eyes: { size: 0, spacing: 0, height: 0, depth: 0, irisSize: 0 },
    nose: { width: 0, length: 0, height: 0, tip: 0 },
    mouth: { width: 0, upperLip: 0, lowerLip: 0 },
    jaw: { width: 0, chinSize: 0, chinProjection: 0 },
    cheeks: { fullness: 0 },
    ears: { size: 0, height: 0, angle: 0, protrusion: 0 },
    head: { width: 0, height: 0 },
  };
}

/** Deep-clones a `CharacterFace` (or returns defaults when omitted). */
export function cloneCharacterFace(face?: CharacterFace | null): CharacterFace {
  if (!face) return createDefaultCharacterFace();
  return {
    version: CHARACTER_FACE_VERSION,
    eyes: { ...face.eyes },
    nose: { ...face.nose },
    mouth: { ...face.mouth },
    jaw: { ...face.jaw },
    cheeks: { ...face.cheeks },
    ears: { ...face.ears },
    head: { ...face.head },
  };
}

/** Returns true when every parameter in `face` is zero (matches default character). */
export function isDefaultCharacterFace(face?: CharacterFace | null): boolean {
  if (!face) return true;
  return (
    Math.abs(face.eyes.size) < EPS &&
    Math.abs(face.eyes.spacing) < EPS &&
    Math.abs(face.eyes.height) < EPS &&
    Math.abs(face.eyes.depth) < EPS &&
    Math.abs(face.eyes.irisSize) < EPS &&
    Math.abs(face.nose.width) < EPS &&
    Math.abs(face.nose.length) < EPS &&
    Math.abs(face.nose.height) < EPS &&
    Math.abs(face.nose.tip) < EPS &&
    Math.abs(face.mouth.width) < EPS &&
    Math.abs(face.mouth.upperLip) < EPS &&
    Math.abs(face.mouth.lowerLip) < EPS &&
    Math.abs(face.jaw.width) < EPS &&
    Math.abs(face.jaw.chinSize) < EPS &&
    Math.abs(face.jaw.chinProjection) < EPS &&
    Math.abs(face.cheeks.fullness) < EPS &&
    Math.abs(face.ears.size) < EPS &&
    Math.abs(face.ears.height) < EPS &&
    Math.abs(face.ears.angle) < EPS &&
    Math.abs(face.ears.protrusion) < EPS &&
    Math.abs(face.head.width) < EPS &&
    Math.abs(face.head.height) < EPS
  );
}

/**
 * Strictly sanitizes an optional persisted/imported `CharacterFace` object.
 * - Ignores malformed/unknown keys and non-finite values.
 * - Clamps all numeric offsets to `[-1, 1]`.
 * - Returns `undefined` when absent, invalid, OR identical to defaults so default
 *   characters and legacy projects never store redundant face records.
 */
export function sanitizeCharacterFace(raw: unknown): CharacterFace | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  const src = raw as Partial<Record<keyof CharacterFace, unknown>>;
  const objOf = (v: unknown): Record<string, unknown> =>
    v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

  const eyes = objOf(src.eyes);
  const nose = objOf(src.nose);
  const mouth = objOf(src.mouth);
  const jaw = objOf(src.jaw);
  const cheeks = objOf(src.cheeks);
  const ears = objOf(src.ears);
  const head = objOf(src.head);

  const sanitized: CharacterFace = {
    version: CHARACTER_FACE_VERSION,
    eyes: {
      size: clampOffset(eyes.size),
      spacing: clampOffset(eyes.spacing),
      height: clampOffset(eyes.height),
      depth: clampOffset(eyes.depth),
      irisSize: clampOffset(eyes.irisSize),
    },
    nose: {
      width: clampOffset(nose.width),
      length: clampOffset(nose.length),
      height: clampOffset(nose.height),
      tip: clampOffset(nose.tip),
    },
    mouth: {
      width: clampOffset(mouth.width),
      upperLip: clampOffset(mouth.upperLip),
      lowerLip: clampOffset(mouth.lowerLip),
    },
    jaw: {
      width: clampOffset(jaw.width),
      chinSize: clampOffset(jaw.chinSize),
      chinProjection: clampOffset(jaw.chinProjection),
    },
    cheeks: {
      fullness: clampOffset(cheeks.fullness),
    },
    ears: {
      size: clampOffset(ears.size),
      height: clampOffset(ears.height),
      angle: clampOffset(ears.angle),
      protrusion: clampOffset(ears.protrusion),
    },
    head: {
      width: clampOffset(head.width),
      height: clampOffset(head.height),
    },
  };

  return isDefaultCharacterFace(sanitized) ? undefined : sanitized;
}

/** Resolves a complete normalized `CharacterFace` for runtime calculation. */
export function resolveCharacterFace(face?: CharacterFace | null): CharacterFace {
  return sanitizeCharacterFace(face) ?? createDefaultCharacterFace();
}

/** Strict numeric equality (with tolerance) for two optional `CharacterFace` records. */
export function areFacesEqual(
  a?: CharacterFace | null,
  b?: CharacterFace | null,
  tol = EPS,
): boolean {
  if (a === b) return true;
  const fa = resolveCharacterFace(a);
  const fb = resolveCharacterFace(b);
  const groups = ['eyes', 'nose', 'mouth', 'jaw', 'cheeks', 'ears', 'head'] as const;
  for (const g of groups) {
    const ga = fa[g] as unknown as Record<string, number>;
    const gb = fb[g] as unknown as Record<string, number>;
    for (const k of Object.keys(ga)) {
      if (Math.abs(ga[k] - gb[k]) > tol) return false;
    }
  }
  return true;
}

/**
 * Complete resolved facial coordinates & dimensions in `Head Visual Root` local space
 * (except jaw children, explicitly marked relative to `Jaw Pivot`).
 * Shared single source of truth for SDF head geometry, facial part assembly,
 * facial animation, and eye gaze targeting.
 */
export interface ResolvedFaceLayout {
  headRoundness: number;
  roundFactor: number;
  head: {
    rx: number;
    ry: number;
    rz: number;
    widthScale: number;
    heightScale: number;
  };
  eyes: {
    radius: number;
    irisRadius: number;
    limbalInnerRadius: number;
    pupilRadius: number;
    /** Character's anatomical left eye (`+X`). */
    leftCenter: Vec3;
    /** Character's anatomical right eye (`-X`). */
    rightCenter: Vec3;
    socketLeftCenter: Vec3;
    socketRightCenter: Vec3;
    socketRadii: Vec3;
    upperLidInnerR: number;
    upperLidOuterR: number;
    lowerLidInnerR: number;
    lowerLidOuterR: number;
    upperLashR: number;
    upperLidRestRotX: number;
    lowerLidRestRotX: number;
  };
  eyebrows: {
    leftAnchor: Vec3;
    rightAnchor: Vec3;
  };
  nose: {
    bridgeTop: Vec3;
    bridgeTopRadius: number;
    bridgeBottom: Vec3;
    bridgeBottomRadius: number;
    tipCenter: Vec3;
    tipRadii: Vec3;
    alaLeft: Vec3;
    alaRight: Vec3;
    alaRadii: Vec3;
  };
  mouth: {
    widthScale: number;
    upperLipAnchor: Vec3;
    upperLipThicknessScale: number;
    /** Relative to `Jaw Pivot` */
    lowerLipAnchor: Vec3;
    lowerLipThicknessScale: number;
    cornerBaseX: number;
    cornerLeftAnchor: Vec3;
    cornerRightAnchor: Vec3;
    cavityAnchor: Vec3;
    cavityRestScale: Vec3;
    upperTeethAnchor: Vec3;
    /** Relative to `Jaw Pivot` */
    lowerTeethAnchor: Vec3;
    /** Relative to `Jaw Pivot` */
    tongueAnchor: Vec3;
  };
  jaw: {
    pivot: Vec3;
    widthScale: number;
    /** Relative to `Jaw Pivot` */
    chinAnchor: Vec3;
    chinScale: Vec3;
    chinProjectionOffset: number;
  };
  cheeks: {
    leftAnchor: Vec3;
    rightAnchor: Vec3;
    rotY: number;
    baseScale: Vec3;
    fullnessScale: number;
  };
  ears: {
    earX: number;
    leftUpper: Vec3;
    rightUpper: Vec3;
    leftLobe: Vec3;
    rightLobe: Vec3;
    sizeScale: number;
    angleOffsetRad: number;
    protrusionOffset: number;
  };
}

/**
 * Pure shared facial layout resolver.
 * With default/omitted `face`, reproduces EVERY pre-V1.2 hard-coded coordinate verbatim.
 */
export function resolveFaceLayout(
  face?: CharacterFace | null,
  headRoundness = 1.0,
): ResolvedFaceLayout {
  const f = resolveCharacterFace(face);
  const c = DEFAULT_FACE_CONSTANTS;
  const roundFactor = 0.86 + 0.14 * headRoundness;

  const headWidthScale = 1 + f.head.width * 0.16;
  const headHeightScale = 1 + f.head.height * 0.14;
  const rx = c.headRx * roundFactor * headWidthScale;
  const ry = c.headRy * (1 / Math.sqrt(0.92 + 0.08 * headRoundness)) * headHeightScale;
  const rz = c.headRz;

  // Eyes
  const eyeScale = 1 + f.eyes.size * 0.22;
  const eyeRadius = c.eyeRadius * eyeScale;
  const eyeX = c.eyePosX + f.eyes.spacing * 0.018;
  const eyeY = c.eyePosY + f.eyes.height * 0.022;
  const eyeZ = c.eyePosZ + f.eyes.depth * 0.018;

  const irisScale = 1 + f.eyes.irisSize * 0.2;
  const irisRadius = Math.max(0.32, Math.min(0.68, c.irisRadius * irisScale));
  const limbalInnerRadius = c.limbalInnerRadius * (irisRadius / c.irisRadius);
  const pupilRadius = Math.max(0.14, Math.min(irisRadius - 0.08, c.pupilRadius * (1 + f.eyes.irisSize * 0.1)));

  const socketZ = eyeZ + c.socketOffsetZ;
  const socketRx = c.socketRx * eyeScale;
  const socketRy = c.socketRy * eyeScale;
  const socketRz = c.socketRz * eyeScale;

  // Eyebrows follow eye height & spacing smoothly
  const browX = c.eyebrowX + f.eyes.spacing * 0.016;
  const browY = c.eyebrowY + f.eyes.height * 0.022 + (eyeScale - 1) * 0.022;
  const browZ = c.eyebrowZ + f.eyes.depth * 0.014;

  // Nose
  const noseWScale = 1 + f.nose.width * 0.28;
  const noseLenOff = f.nose.length * 0.026;
  const noseHeightOff = f.nose.height * 0.022;
  const noseTipOff = f.nose.tip * 0.016;

  // Mouth & lips
  const mouthWidthScale = 1 + f.mouth.width * 0.24;
  const upperLipThicknessScale = 1 + f.mouth.upperLip * 0.35;
  const lowerLipThicknessScale = 1 + f.mouth.lowerLip * 0.35;
  const cornerBaseX = c.mouthCornerX * mouthWidthScale;

  // Jaw & chin
  const jawWidthScale = 1 + f.jaw.width * 0.2;
  const chinScaleMult = 1 + f.jaw.chinSize * 0.28;
  const chinProjOff = f.jaw.chinProjection * 0.028;

  // Cheeks
  const cheekFullScale = 1 + f.cheeks.fullness * 0.22;
  const cheekX = c.cheekX * headWidthScale;

  // Ears
  const earSizeScale = 1 + f.ears.size * 0.3;
  const earHeightOff = f.ears.height * 0.024;
  const earProtrusionOff = f.ears.protrusion * 0.018;
  const earX = c.earBaseX * roundFactor * headWidthScale + earProtrusionOff;

  return {
    headRoundness,
    roundFactor,
    head: {
      rx,
      ry,
      rz,
      widthScale: headWidthScale,
      heightScale: headHeightScale,
    },
    eyes: {
      radius: eyeRadius,
      irisRadius,
      limbalInnerRadius,
      pupilRadius,
      leftCenter: { x: eyeX, y: eyeY, z: eyeZ },
      rightCenter: { x: -eyeX, y: eyeY, z: eyeZ },
      socketLeftCenter: { x: eyeX, y: eyeY, z: socketZ },
      socketRightCenter: { x: -eyeX, y: eyeY, z: socketZ },
      socketRadii: { x: socketRx, y: socketRy, z: socketRz },
      upperLidInnerR: eyeRadius + c.upperLidInnerOffset,
      upperLidOuterR: eyeRadius + c.upperLidOuterOffset,
      lowerLidInnerR: eyeRadius + c.lowerLidInnerOffset,
      lowerLidOuterR: eyeRadius + c.lowerLidOuterOffset,
      upperLashR: eyeRadius + c.upperLashOffset,
      upperLidRestRotX: c.upperLidRestRotX,
      lowerLidRestRotX: c.lowerLidRestRotX,
    },
    eyebrows: {
      leftAnchor: { x: browX, y: browY, z: browZ },
      rightAnchor: { x: -browX, y: browY, z: browZ },
    },
    nose: {
      bridgeTop: { x: 0, y: c.noseBridgeTopY + noseHeightOff, z: c.noseBridgeTopZ },
      bridgeTopRadius: c.noseBridgeTopR * noseWScale,
      bridgeBottom: {
        x: 0,
        y: c.noseBridgeBottomY + noseHeightOff,
        z: c.noseBridgeBottomZ + noseLenOff * 0.65,
      },
      bridgeBottomRadius: c.noseBridgeBottomR * noseWScale,
      tipCenter: {
        x: 0,
        y: c.noseTipY + noseHeightOff + noseTipOff,
        z: c.noseTipZ + noseLenOff,
      },
      tipRadii: {
        x: c.noseTipRx * noseWScale,
        y: c.noseTipRy,
        z: c.noseTipRz * (1 + f.nose.length * 0.16),
      },
      alaLeft: {
        x: c.noseAlaX * noseWScale,
        y: c.noseAlaY + noseHeightOff,
        z: c.noseAlaZ + noseLenOff * 0.55,
      },
      alaRight: {
        x: -c.noseAlaX * noseWScale,
        y: c.noseAlaY + noseHeightOff,
        z: c.noseAlaZ + noseLenOff * 0.55,
      },
      alaRadii: {
        x: c.noseAlaRx * noseWScale,
        y: c.noseAlaRy,
        z: c.noseAlaRz,
      },
    },
    mouth: {
      widthScale: mouthWidthScale,
      upperLipAnchor: { x: 0, y: c.upperLipY, z: c.upperLipZ },
      upperLipThicknessScale,
      lowerLipAnchor: { x: 0, y: c.lowerLipY, z: c.lowerLipZ },
      lowerLipThicknessScale,
      cornerBaseX,
      cornerLeftAnchor: { x: cornerBaseX, y: c.mouthCornerY, z: c.mouthCornerZ },
      cornerRightAnchor: { x: -cornerBaseX, y: c.mouthCornerY, z: c.mouthCornerZ },
      cavityAnchor: { x: 0, y: c.mouthCavityY, z: c.mouthCavityZ },
      cavityRestScale: {
        x: c.mouthCavityScaleX * mouthWidthScale,
        y: c.mouthCavityScaleY,
        z: c.mouthCavityScaleZ,
      },
      upperTeethAnchor: { x: 0, y: c.upperTeethY, z: c.upperTeethZ },
      lowerTeethAnchor: { x: 0, y: c.lowerTeethY, z: c.lowerTeethZ },
      tongueAnchor: { x: 0, y: c.tongueY, z: c.tongueZ },
    },
    jaw: {
      pivot: { x: 0, y: c.jawPivotY, z: c.jawPivotZ },
      widthScale: jawWidthScale,
      chinAnchor: { x: 0, y: c.chinY, z: c.chinZ + chinProjOff },
      chinScale: {
        x: c.chinScaleX * chinScaleMult,
        y: c.chinScaleY * chinScaleMult,
        z: c.chinScaleZ * chinScaleMult,
      },
      chinProjectionOffset: chinProjOff,
    },
    cheeks: {
      leftAnchor: { x: cheekX, y: c.cheekY, z: c.cheekZ },
      rightAnchor: { x: -cheekX, y: c.cheekY, z: c.cheekZ },
      rotY: c.cheekRotY,
      baseScale: {
        x: c.cheekScaleX * cheekFullScale,
        y: c.cheekScaleY * cheekFullScale,
        z: c.cheekScaleZ * cheekFullScale,
      },
      fullnessScale: cheekFullScale,
    },
    ears: {
      earX,
      leftUpper: { x: earX, y: c.earUpperY + earHeightOff, z: c.earUpperZ },
      rightUpper: { x: -earX, y: c.earUpperY + earHeightOff, z: c.earUpperZ },
      leftLobe: { x: earX - c.earLobeInsetX, y: c.earLobeY + earHeightOff, z: c.earLobeZ },
      rightLobe: { x: -(earX - c.earLobeInsetX), y: c.earLobeY + earHeightOff, z: c.earLobeZ },
      sizeScale: earSizeScale,
      angleOffsetRad: f.ears.angle * 0.35,
      protrusionOffset: earProtrusionOff,
    },
  };
}
