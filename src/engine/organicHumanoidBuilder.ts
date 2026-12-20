/**
 * V0.6 True Organic Character Modeling Builder
 *
 * Constructs genuinely sculpted, watertight, manifold 3D cartoon character meshes
 * directly from the live 40-bone skeleton & CharacterProportions using analytical
 * Signed Distance Fields (SDF) + polynomial smooth-min blending + Surface Nets +
 * Taubin smoothing + Newton projection.
 *
 * Eliminates primitive-based tubes/spheres/boxes/capsules across:
 *   1. Unified Body Mesh (Neck ↔ Trapezius ↔ Chest/Pecs ↔ Waist ↔ Belt ↔ Pelvis/Hips
 *      ↔ Shoulders/Deltoids ↔ Biceps/Elbows/Forearms/Wrists ↔ Thighs/Knees/Calves/Ankles)
 *   2. Unified Hand Meshes (Wrist ↔ Sculpted Palm ↔ Webbed Knuckles ↔ 5 Distinct Fingers)
 *   3. Unified Foot/Shoe Meshes (Ankle Collar ↔ Instep ↔ Toe Box ↔ Contoured Rubber Sole)
 *   4. Unified Head Base Mesh (Cranium ↔ Brow ↔ Cheekbones ↔ Integrated Nose ↔ Integrated Ears
 *      ↔ Recessed Orbital Eye Sockets ↔ Jawline/Nape)
 */
import * as THREE from 'three';
import { CharacterProportions } from '../types/studio';
import {
  distToSegment,
  extractSurfaceNetsMesh,
  sdEllipsoid,
  sdEllipticalSegment,
  sdRoundBox,
  sdSphere,
  sdTaperedCapsule,
  smin,
  ssub,
} from './sdfCharacterMesh';

function smoothstep(edge0: number, edge1: number, x: number): number {
  const span = edge1 - edge0;
  if (Math.abs(span) < 1e-6) return x >= edge0 ? 1 : 0;
  const t = Math.max(0, Math.min(1, (x - edge0) / span));
  return t * t * (3 - 2 * t);
}

/** Normalizes up to 4 bone influences so skin weights strictly sum to 1.0 */
function normalizeFourWeights(
  entries: Array<{ index: number; weight: number }>,
): { indices: [number, number, number, number]; weights: [number, number, number, number] } {
  // Accumulate duplicates by bone index
  const map = new Map<number, number>();
  for (const e of entries) {
    if (e.index >= 0 && e.weight > 1e-4) {
      map.set(e.index, (map.get(e.index) ?? 0) + e.weight);
    }
  }
  const filtered = Array.from(map.entries())
    .map(([index, weight]) => ({ index, weight }))
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 4);

  if (filtered.length === 0) {
    return { indices: [0, 0, 0, 0], weights: [1, 0, 0, 0] };
  }

  let sum = 0;
  for (const e of filtered) sum += e.weight;
  const inv = sum > 0 ? 1 / sum : 1;

  const indices: [number, number, number, number] = [0, 0, 0, 0];
  const weights: [number, number, number, number] = [0, 0, 0, 0];
  for (let i = 0; i < filtered.length; i++) {
    indices[i] = filtered[i].index;
    weights[i] = filtered[i].weight * inv;
  }
  return { indices, weights };
}

function getWorldPos(bone: THREE.Bone): THREE.Vector3 {
  const v = new THREE.Vector3();
  bone.getWorldPosition(v);
  return v;
}

export interface UnifiedBodyMaterials {
  jacketMat: THREE.Material;
  pantsMat: THREE.Material;
  skinMat: THREE.Material;
  beltMat: THREE.Material;
}

export interface UnifiedFootMaterials {
  shoeUpperMat: THREE.Material;
  shoeSoleMat: THREE.Material;
  collarMat: THREE.Material;
}

interface LimbBones {
  side: -1 | 1;
  label: 'Left' | 'Right';
  shoulder: THREE.Bone;
  upperArm: THREE.Bone;
  forearm: THREE.Bone;
  hand: THREE.Bone;
}

interface LegBones {
  side: -1 | 1;
  label: 'Left' | 'Right';
  upperLeg: THREE.Bone;
  lowerLeg: THREE.Bone;
  foot: THREE.Bone;
}

/**
 * 1) Generates ONE SINGLE, continuous, watertight, Taubin-smoothed `SkinnedMesh`
 * covering Neck, Shoulders/Deltoids, Chest/Pecs, Ribcage, Waist, Belt, Pelvis/Hips/Glutes,
 * Upper Arms/Biceps, Elbows, Forearms, Wrists, Thighs/Quads, Knees, Calves, and Ankles.
 */
export function createUnifiedBodyOrganicMesh(
  skeleton: THREE.Skeleton,
  boneIndex: Map<string, number>,
  coreBones: {
    hips: THREE.Bone;
    spine: THREE.Bone;
    chest: THREE.Bone;
    neck: THREE.Bone;
    head: THREE.Bone;
  },
  arms: LimbBones[],
  legs: LegBones[],
  p: CharacterProportions,
  materials: UnifiedBodyMaterials,
): THREE.SkinnedMesh {
  const h = p.bodyHeight;
  const torsoH = 0.72 + 0.28 * h;
  const thick = p.limbThickness;
  const shW = p.shoulderWidth;
  const chS = p.chestSize;
  const waW = p.waistWidth;
  const hiW = p.hipWidth;
  const hdS = p.headScale;
  const haS = p.handSize;
  const ftS = p.footSize;

  const pHips = getWorldPos(coreBones.hips);
  const pSpine = getWorldPos(coreBones.spine);
  const pChest = getWorldPos(coreBones.chest);
  const pNeck = getWorldPos(coreBones.neck);
  const pHead = getWorldPos(coreBones.head);

  const armPts = arms.map((a) => ({
    ...a,
    pSh: getWorldPos(a.shoulder),
    pUp: getWorldPos(a.upperArm),
    pEl: getWorldPos(a.forearm),
    pHa: getWorldPos(a.hand),
    iSh: boneIndex.get(a.shoulder.name)!,
    iUp: boneIndex.get(a.upperArm.name)!,
    iLo: boneIndex.get(a.forearm.name)!,
    iHa: boneIndex.get(a.hand.name)!,
  }));

  const legPts = legs.map((l) => ({
    ...l,
    pHip: getWorldPos(l.upperLeg),
    pKn: getWorldPos(l.lowerLeg),
    pFt: getWorldPos(l.foot),
    iUL: boneIndex.get(l.upperLeg.name)!,
    iLL: boneIndex.get(l.lowerLeg.name)!,
    iFt: boneIndex.get(l.foot.name)!,
  }));

  const iHips = boneIndex.get('Hips')!;
  const iSpine = boneIndex.get('Spine')!;
  const iChest = boneIndex.get('Chest')!;
  const iNeck = boneIndex.get('Neck')!;
  const iHead = boneIndex.get('Head')!;

  const neckR = 0.072 * (0.64 + 0.36 * thick) * (0.62 + 0.38 * hdS);
  const beltY = pHips.y + 0.048 * torsoH;
  const collarY = pNeck.y + 0.026;

  // Anatomical torso radii derived directly from live proportions
  const pelvisRx = 0.212 * hiW;
  const pelvisRz = 0.142 * hiW;
  const waistRx = 0.19 * waW;
  const waistRz = 0.132 * waW;
  const chestRx = 0.236 * (0.52 * chS + 0.48 * shW);
  const chestRz = 0.16 * chS;

  // Shoulder anchor Y for graceful downward trapezius & clavicle sweep
  const shSpanX = Math.abs(armPts[0].pUp.x);

  // Full anatomical volumetric SDF in character-root local space (V0.7 refined cartoon sculpture)
  const bodySDF = (x: number, y: number, z: number): number => {
    // --- TORSO CORE (Smooth Pelvis/Glutes -> Natural Waist -> Appealing Ribcage/Chest -> Soft Back -> Sloped Traps) ---
    // Rounded pelvis bowl with smooth thigh-into-hip flow (no sharp saddlebag shelves!)
    let d = sdEllipsoid(x, y, z, 0, pHips.y - 0.02, -0.008, pelvisRx, 0.158 * torsoH, pelvisRz);
    const hipSideL = sdEllipsoid(x, y, z, -0.118 * hiW, pHips.y - 0.06, -0.002, 0.08 * hiW, 0.125 * torsoH, 0.106 * hiW);
    const hipSideR = sdEllipsoid(x, y, z, 0.118 * hiW, pHips.y - 0.06, -0.002, 0.08 * hiW, 0.125 * torsoH, 0.106 * hiW);
    d = smin(d, Math.min(hipSideL, hipSideR), 0.082);

    // Appealing rounded glutes seamlessly blended into rear pelvis & thighs
    const gluteL = sdEllipsoid(x, y, z, -0.086 * hiW, pHips.y - 0.052, -0.062 * hiW, 0.106 * hiW, 0.118 * torsoH, 0.104 * hiW);
    const gluteR = sdEllipsoid(x, y, z, 0.086 * hiW, pHips.y - 0.052, -0.062 * hiW, 0.106 * hiW, 0.118 * torsoH, 0.104 * hiW);
    d = smin(d, Math.min(gluteL, gluteR), 0.082);

    // Very subtle rear gluteal contour (never a sharp harsh groove)
    const cleftY = pHips.y - 0.062;
    if (z < -0.09 && Math.abs(x) < 0.05 && Math.abs(y - cleftY) < 0.09) {
      const dCleft = sdTaperedCapsule(x, y, z, 0, cleftY + 0.04, -0.185 * hiW, 0, cleftY - 0.06, -0.182 * hiW, 0.011, 0.013);
      d = ssub(d, dCleft, 0.032);
    }

    // Smooth tapered abdomen / waist shifted gently forward (+Z) for appealing S-curve side profile
    const dWaist = sdEllipsoid(x, y, z, 0, pSpine.y + 0.038 * torsoH, 0.012, waistRx, 0.185 * torsoH, waistRz);
    d = smin(d, dWaist, 0.128);

    // Soft oblique transitions bridging waist smoothly down into hips (eliminates horizontal belt shelf!)
    const obL = sdEllipsoid(x, y, z, -0.112 * (0.55 * waW + 0.45 * hiW), pHips.y + 0.078 * torsoH, 0.014, 0.086 * (0.55 * waW + 0.45 * hiW), 0.155 * torsoH, 0.092 * waW);
    const obR = sdEllipsoid(x, y, z, 0.112 * (0.55 * waW + 0.45 * hiW), pHips.y + 0.078 * torsoH, 0.014, 0.086 * (0.55 * waW + 0.45 * hiW), 0.155 * torsoH, 0.092 * waW);
    d = smin(d, Math.min(obL, obR), 0.088);

    // Soft stylized lower belly fullness (natural charming silhouette on all builds, esp. chibi & stocky)
    const dAb = sdEllipsoid(x, y, z, 0, pSpine.y - 0.008 * torsoH, 0.046 * waW, 0.118 * waW, 0.12 * torsoH, 0.082 * waW);
    d = smin(d, dAb, 0.082);

    // Appealing rounded barrel ribcage & subtle V-taper lats
    const dChestCore = sdEllipsoid(x, y, z, 0, pChest.y + 0.085 * torsoH, 0.006, chestRx, 0.2 * torsoH, chestRz);
    d = smin(d, dChestCore, 0.125);

    const latL = sdTaperedCapsule(
      x, y, z,
      -waistRx * 0.72, pSpine.y + 0.065 * torsoH, -0.016,
      -shSpanX * 0.54, pChest.y + 0.11 * torsoH, -0.018,
      0.078 * waW, 0.092 * (0.5 * chS + 0.5 * shW),
    );
    const latR = sdTaperedCapsule(
      x, y, z,
      waistRx * 0.72, pSpine.y + 0.065 * torsoH, -0.016,
      shSpanX * 0.54, pChest.y + 0.11 * torsoH, -0.018,
      0.078 * waW, 0.092 * (0.5 * chS + 0.5 * shW),
    );
    d = smin(d, Math.min(latL, latR), 0.095);

    // Soft stylized chest fullness (clean cartoon chest plane — NOT ripped bodybuilder cracks!)
    const pecL = sdEllipsoid(x, y, z, -0.086 * chS, pChest.y + 0.088 * torsoH, 0.078 * chS, 0.122 * chS, 0.105 * torsoH, 0.072 * chS);
    const pecR = sdEllipsoid(x, y, z, 0.086 * chS, pChest.y + 0.088 * torsoH, 0.078 * chS, 0.122 * chS, 0.105 * torsoH, 0.072 * chS);
    d = smin(d, Math.min(pecL, pecR), 0.088);

    // Smooth upper-back scapulae fullness + whisper-soft spinal flow (no harsh angular ridges!)
    const scapL = sdEllipsoid(x, y, z, -0.092 * shW, pChest.y + 0.115 * torsoH, -0.074 * chS, 0.112 * shW, 0.118 * torsoH, 0.068 * chS);
    const scapR = sdEllipsoid(x, y, z, 0.092 * shW, pChest.y + 0.115 * torsoH, -0.074 * chS, 0.112 * shW, 0.118 * torsoH, 0.068 * chS);
    d = smin(d, Math.min(scapL, scapR), 0.094);

    if (z < -0.09 && Math.abs(x) < 0.055 && y > pSpine.y + 0.04 * torsoH && y < pNeck.y - 0.02) {
      const dFurrow = sdTaperedCapsule(
        x, y, z,
        0, pChest.y + 0.16 * torsoH, -0.175 * chS,
        0, pSpine.y + 0.06 * torsoH, -0.145 * waW,
        0.011, 0.013,
      );
      d = ssub(d, dFurrow, 0.042);
    }

    // Graceful downward-sloping trapezius & clavicle sweep (ELIMINATES flat linebacker shoulder shelf!)
    const trapL = sdTaperedCapsule(
      x, y, z,
      -shSpanX * 0.72, armPts[0].pUp.y + 0.014, -0.01,
      -0.022, pNeck.y + 0.044, -0.01,
      0.068 * thick, neckR * 0.92,
    );
    const trapR = sdTaperedCapsule(
      x, y, z,
      shSpanX * 0.72, armPts[1].pUp.y + 0.014, -0.01,
      0.022, pNeck.y + 0.044, -0.01,
      0.068 * thick, neckR * 0.92,
    );
    d = smin(d, Math.min(trapL, trapR), 0.088);

    // Subtle molded belt contour strictly around the torso core (never touching sleeves!)
    const beltBandDist = Math.abs(y - beltY);
    const torsoCoreDistXZ = Math.hypot(x / Math.max(0.08, pelvisRx + 0.04), z / Math.max(0.08, pelvisRz + 0.04));
    if (beltBandDist < 0.042 && torsoCoreDistXZ < 1.24) {
      const beltBulge = smoothstep(0.028, 0.01, beltBandDist) * 0.009;
      d -= beltBulge;
    }

    // Subtle crew-neck seam lip tightly hugging the neck base
    const collarBandDist = Math.abs(y - collarY);
    const collarRadXZ = Math.hypot(x, z);
    if (collarBandDist < 0.022 && collarRadXZ < neckR * 1.38) {
      d -= smoothstep(0.016, 0.004, collarBandDist) * 0.005;
    }

    // Sturdy continuous sculpted Neck extending cleanly up into head base for ALL head sizes
    const dNeck = sdTaperedCapsule(
      x, y, z,
      0, pNeck.y - 0.08, -0.01,
      0, pHead.y + 0.135 * hdS, 0.004,
      neckR * 1.18, neckR * 1.0,
    );
    d = smin(d, dNeck, 0.072);

    // --- SOFT ROUNDED SHOULDERS, BICEPS/TRICEPS, ELBOWS, FOREARMS & TAPERED WRISTS ---
    for (const a of armPts) {
      if ((a.side < 0 && x > 0.05) || (a.side > 0 && x < -0.05)) continue;

      // Soft rounded deltoid cap sloping naturally into upper arm (no square shoulder pads!)
      const dDeltoid = sdEllipsoid(
        x, y, z,
        a.pUp.x, a.pUp.y - 0.008, a.pUp.z,
        0.086 * thick * (0.9 + 0.1 * shW),
        0.098 * thick,
        0.086 * thick,
      );
      d = smin(d, dDeltoid, 0.092);

      // Upper arm core with soft bicep/tricep taper
      const dUpperArm = sdTaperedCapsule(
        x, y, z,
        a.pUp.x, a.pUp.y, a.pUp.z,
        a.pEl.x, a.pEl.y, a.pEl.z,
        0.082 * thick, 0.058 * thick,
      );
      const midUA = {
        x: (a.pUp.x + a.pEl.x) * 0.5,
        y: (a.pUp.y + a.pEl.y) * 0.5 + 0.014,
        z: (a.pUp.z + a.pEl.z) * 0.5,
      };
      const dBicep = sdEllipsoid(x, y, z, midUA.x, midUA.y, midUA.z + 0.016 * thick, 0.062 * thick, 0.095 * p.armLength, 0.066 * thick);
      const dTricep = sdEllipsoid(x, y, z, midUA.x, midUA.y + 0.012, midUA.z - 0.014 * thick, 0.06 * thick, 0.09 * p.armLength, 0.062 * thick);
      const armTop = smin(dUpperArm, smin(dBicep, dTricep, 0.052), 0.056);

      // Soft laterally tapered elbow
      const dElbow = sdEllipsoid(x, y, z, a.pEl.x, a.pEl.y, a.pEl.z - 0.006, 0.054 * thick, 0.06 * thick, 0.06 * thick);

      // Forearm tapering smoothly from upper belly down into sleek wrist matching hand stem!
      const dForearm = sdEllipticalSegment(
        x, y, z,
        a.pEl.x, a.pEl.y, a.pEl.z,
        a.pHa.x, a.pHa.y + 0.004, a.pHa.z,
        0.06 * thick, 0.064 * thick,
        0.03 * thick * (0.74 + 0.26 * haS),
        0.042 * thick * (0.74 + 0.26 * haS),
      );
      const foreBelly = {
        x: a.pEl.x + (a.pHa.x - a.pEl.x) * 0.28,
        y: a.pEl.y + (a.pHa.y - a.pEl.y) * 0.28,
        z: a.pEl.z + (a.pHa.z - a.pEl.z) * 0.28 + 0.008,
      };
      const dForeBelly = sdEllipsoid(
        x, y, z,
        foreBelly.x, foreBelly.y, foreBelly.z,
        0.059 * thick, 0.088 * p.armLength, 0.064 * thick,
      );

      let dArm = smin(armTop, dElbow, 0.048);
      dArm = smin(dArm, smin(dForearm, dForeBelly, 0.052), 0.05);

      // Whisper-subtle sleeve cuff lip (no flat mushroom overhang over the wrist!)
      const wristDist = Math.hypot(x - a.pHa.x, y - a.pHa.y, z - a.pHa.z);
      if (wristDist < 0.092 && wristDist > 0.046) {
        dArm -= smoothstep(0.02, 0.005, Math.abs(wristDist - 0.072)) * 0.005;
      }

      d = smin(d, dArm, 0.068);
    }

    // --- THIGHS, KNEES, SLEEK CALVES & ANKLES ---
    for (const l of legPts) {
      if ((l.side < 0 && x > 0.04) || (l.side > 0 && x < -0.04)) continue;

      const dThigh = sdTaperedCapsule(
        x, y, z,
        l.pHip.x, l.pHip.y + 0.028, l.pHip.z,
        l.pKn.x, l.pKn.y, l.pKn.z,
        0.122 * thick * (0.76 + 0.24 * hiW),
        0.08 * thick,
      );
      // Soft anterior quadriceps curve & gentle rear hamstring fullness
      const quadY = l.pHip.y + (l.pKn.y - l.pHip.y) * 0.44;
      const hamY = l.pHip.y + (l.pKn.y - l.pHip.y) * 0.36;
      const dQuad = sdEllipsoid(
        x, y, z,
        l.pHip.x + l.side * 0.006, quadY, l.pHip.z + 0.02 * thick,
        0.098 * thick, 0.155 * p.legLength, 0.104 * thick,
      );
      const dHam = sdEllipsoid(
        x, y, z,
        l.pHip.x, hamY, l.pHip.z - 0.018 * thick,
        0.092 * thick, 0.145 * p.legLength, 0.092 * thick,
      );

      // Clean rounded knee flowing naturally into shin & calf (ZERO rear button-hole dimple!)
      const dKnee = sdEllipsoid(x, y, z, l.pKn.x, l.pKn.y + 0.006, l.pKn.z + 0.008, 0.074 * thick, 0.076 * thick, 0.076 * thick);
      const dShin = sdEllipticalSegment(
        x, y, z,
        l.pKn.x, l.pKn.y, l.pKn.z,
        l.pFt.x, l.pFt.y + 0.008, l.pFt.z,
        0.078 * thick, 0.082 * thick,
        0.048 * ftS * (0.78 + 0.22 * thick),
        0.056 * ftS * (0.78 + 0.22 * thick),
      );
      // High-set sleek teardrop calf tapering gracefully into Achilles & ankle
      const calfY = l.pKn.y + (l.pFt.y - l.pKn.y) * 0.28;
      const dCalf = sdEllipsoid(
        x, y, z,
        l.pKn.x, calfY, l.pKn.z - 0.02 * thick,
        0.076 * thick, 0.118 * p.legLength, 0.08 * thick,
      );

      let dLeg = smin(smin(dThigh, dQuad, 0.058), dHam, 0.058);
      dLeg = smin(dLeg, dKnee, 0.046);
      dLeg = smin(dLeg, smin(dShin, dCalf, 0.056), 0.052);

      d = smin(d, dLeg, 0.068);
    }

    return d;
  };

  // Compute padded axis-aligned bounding box so every capsule end closes cleanly (zero boundary holes!)
  const maxArmX = Math.max(Math.abs(armPts[0].pHa.x), Math.abs(armPts[1].pHa.x)) + 0.2 * thick;
  const minFootY = Math.min(legPts[0].pFt.y, legPts[1].pFt.y) - 0.135 * ftS;
  const maxNeckY = pHead.y + 0.23 * hdS + neckR;
  const maxHalfZ = Math.max(chestRz, pelvisRz, 0.22 * thick) + 0.22;

  // Helper: analytical arm vs torso/leg ownership (ELIMINATES ALL orange patches leaking onto trousers!)
  const isArmSleevePoint = (cx: number, cy: number, cz: number): { isArm: boolean; distToHand: number } => {
    let minArmDist = Infinity;
    let distToHand = Infinity;
    for (const a of armPts) {
      if ((a.side < 0 && cx > 0.02) || (a.side > 0 && cx < -0.02)) continue;
      const dUp = distToSegment(cx, cy, cz, a.pUp.x, a.pUp.y, a.pUp.z, a.pEl.x, a.pEl.y, a.pEl.z).dist;
      const dLo = distToSegment(cx, cy, cz, a.pEl.x, a.pEl.y, a.pEl.z, a.pHa.x, a.pHa.y, a.pHa.z).dist;
      const dA = Math.min(dUp, dLo);
      if (dA < minArmDist) {
        minArmDist = dA;
        distToHand = Math.hypot(cx - a.pHa.x, cy - a.pHa.y, cz - a.pHa.z);
      }
    }

    // Distance to closest lower leg / pelvis cylinder center
    let minLegDist = Infinity;
    for (const l of legPts) {
      const dU = distToSegment(cx, cy, cz, l.pHip.x, l.pHip.y, l.pHip.z, l.pKn.x, l.pKn.y, l.pKn.z).dist;
      const dL = distToSegment(cx, cy, cz, l.pKn.x, l.pKn.y, l.pKn.z, l.pFt.x, l.pFt.y, l.pFt.z).dist;
      minLegDist = Math.min(minLegDist, dU, dL);
    }
    const dPelvis = Math.hypot(cx / Math.max(0.08, pelvisRx + 0.03), (cy - (pHips.y - 0.015)) / 0.19, cz / Math.max(0.08, pelvisRz + 0.03)) - 1;
    const isBelowChest = cy < pChest.y + 0.04 * torsoH;
    const isArm =
      minArmDist < 0.118 * thick &&
      (!isBelowChest || (minArmDist < minLegDist - 0.035 && dPelvis > 0.22));
    return { isArm, distToHand };
  };

  // Multi-material garment assignment directly on the unified watertight mesh:
  // 0: jacketMat (ocs_primary_tint), 1: pantsMat, 2: skinMat (neck + wrists), 3: beltMat (belt + collar)
  const getBodyMaterial = (cx: number, cy: number, cz: number): number => {
    const own = isArmSleevePoint(cx, cy, cz);

    // 1) Arm sleeve & exposed wrist cuff skin
    if (own.isArm) {
      if (own.distToHand < 0.054) return 2;
      return 0;
    }

    // 2) Exposed skin neck above clean crew-neck seam (zero dark bow-tie patch!)
    if (cy > collarY && Math.hypot(cx, cz) < neckR * 1.55) {
      return 2;
    }

    // 3) Raised sculpted belt band wrapping entire torso/hip rim cleanly
    if (Math.abs(cy - beltY) <= 0.024 && Math.hypot(cx, cz) < pelvisRx + 0.14) {
      return 3;
    }

    // 4) Trousers strictly everywhere below the belt on pelvis/legs (0% orange leakage!)
    if (cy < beltY - 0.024) {
      return 1;
    }

    return 0; // Jacket
  };

  // Smooth boundary snapping keeps belt & neckline seams razor-clean on the torso WITHOUT pinching arms
  const snapBodySeam = (
    x: number,
    y: number,
    z: number,
    matA: number,
    matB: number,
  ): [number, number, number] | null => {
    const own = isArmSleevePoint(x, y, z);
    if (own.isArm) return null;
    const isBeltEdge = (matA === 3 || matB === 3) && (matA === 0 || matB === 0 || matA === 1 || matB === 1);
    if (isBeltEdge && Math.abs(y - beltY) < 0.05 && Math.hypot(x, z) < pelvisRx + 0.14) {
      const targetY = matA === 0 || matB === 0 ? beltY + 0.024 : beltY - 0.024;
      return [x, targetY, z];
    }
    const isNeckEdge = (matA === 2 || matB === 2) && (matA === 0 || matB === 0);
    if (isNeckEdge && Math.abs(y - collarY) < 0.042 && Math.hypot(x, z) < neckR * 1.55) {
      return [x, collarY, z];
    }
    return null;
  };

  const geo = extractSurfaceNetsMesh({
    boundsMin: [-maxArmX, minFootY, -maxHalfZ],
    boundsMax: [maxArmX, maxNeckY, maxHalfZ],
    cellSize: 0.028,
    sdf: bodySDF,
    smoothIterations: 3,
    projectIterations: 2,
    materialIndexFn: getBodyMaterial,
    materialCount: 4,
    seamSnapFn: snapBodySeam,
    sdfNormalBlend: 0.62,
  });

  // Compute smooth normalized anatomical skin weights across ALL 40-bone core limbs
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const vCount = pos.count;
  const skinIndices = new Uint16Array(vCount * 4);
  const skinWeights = new Float32Array(vCount * 4);

  for (let i = 0; i < vCount; i++) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const vz = pos.getZ(i);

    const candidates: Array<{ index: number; weight: number }> = [];

    // Distance to torso spine column segments (height-blended smoothly)
    const wSpineIn = smoothstep(pHips.y - 0.02, pSpine.y + 0.04, vy);
    const wChestIn = smoothstep(pSpine.y + 0.05, pChest.y + 0.06, vy);
    const wNeckIn = smoothstep(pChest.y + 0.2 * torsoH, pNeck.y + 0.01, vy);
    const wHeadIn = smoothstep(pNeck.y + 0.05, pHead.y + 0.01, vy);

    const dToSpineX = Math.abs(vx);
    const torsoProximity = 1 - smoothstep(chestRx * 0.65, chestRx * 1.15 + 0.08, dToSpineX);
    // Fade Hips weight smoothly down into upper thighs so knees/calves are driven purely by leg bones
    const hipsLowerFade = smoothstep(pHips.y - 0.24, pHips.y - 0.02, vy);

    if (torsoProximity > 0.01) {
      candidates.push({ index: iHips, weight: (1 - wSpineIn) * torsoProximity * hipsLowerFade });
      candidates.push({ index: iSpine, weight: wSpineIn * (1 - wChestIn) * torsoProximity });
      candidates.push({ index: iChest, weight: wChestIn * (1 - wNeckIn) * torsoProximity });
      candidates.push({ index: iNeck, weight: wNeckIn * (1 - wHeadIn) * torsoProximity });
      candidates.push({ index: iHead, weight: wHeadIn * torsoProximity });
    }

    // Arm capsule influences (smooth shoulder -> upperArm -> elbow -> forearm -> wrist)
    for (const a of armPts) {
      if ((a.side < 0 && vx > 0.02) || (a.side > 0 && vx < -0.02)) continue;
      const dSh = distToSegment(vx, vy, vz, a.pSh.x, a.pSh.y, a.pSh.z, a.pUp.x, a.pUp.y, a.pUp.z);
      const dUp = distToSegment(vx, vy, vz, a.pUp.x, a.pUp.y, a.pUp.z, a.pEl.x, a.pEl.y, a.pEl.z);
      const dLo = distToSegment(vx, vy, vz, a.pEl.x, a.pEl.y, a.pEl.z, a.pHa.x, a.pHa.y, a.pHa.z);
      const minD = Math.min(dSh.dist, dUp.dist, dLo.dist);
      const armFalloff = 1 - smoothstep(0.085 * thick, 0.16 * thick + 0.04, minD);
      if (armFalloff > 0.01) {
        // Compute dominant arm weight relative to torso near the armpit
        const armDominance = smoothstep(chestRx * 0.55, shSpanX + 0.04, Math.abs(vx));
        const scale = Math.max(armDominance, vy < pChest.y - 0.06 ? armFalloff : armDominance * 0.95);
        // Smooth inverse-distance blend along Shoulder -> Upper -> Lower -> Hand
        const wS = Math.exp(-Math.pow(dSh.dist / (0.095 * thick), 2)) * (1 - smoothstep(0.45, 0.95, dSh.t));
        const wU = Math.exp(-Math.pow(dUp.dist / (0.1 * thick), 2)) * (dUp.t < 0.85 ? 1 : 1 - smoothstep(0.85, 1.0, dUp.t));
        const wL = Math.exp(-Math.pow(dLo.dist / (0.09 * thick), 2)) * (dLo.t < 0.78 ? 1 : 1 - smoothstep(0.78, 1.0, dLo.t));
        const wH = Math.exp(-Math.pow(dLo.dist / (0.08 * thick), 2)) * smoothstep(0.8, 1.0, dLo.t);

        const armSum = wS + wU + wL + wH || 1;
        candidates.push({ index: a.iSh, weight: (wS / armSum) * scale * 2.2 });
        candidates.push({ index: a.iUp, weight: (wU / armSum) * scale * 2.2 });
        candidates.push({ index: a.iLo, weight: (wL / armSum) * scale * 2.2 });
        candidates.push({ index: a.iHa, weight: (wH / armSum) * scale * 2.2 });
      }
    }

    // Leg capsule influences (hips -> thigh -> knee -> calf -> ankle)
    for (const l of legPts) {
      if (vy > pHips.y + 0.08) continue;
      if ((l.side < 0 && vx > 0.06) || (l.side > 0 && vx < -0.06)) continue;
      const dUp = distToSegment(vx, vy, vz, l.pHip.x, l.pHip.y, l.pHip.z, l.pKn.x, l.pKn.y, l.pKn.z);
      const dLo = distToSegment(vx, vy, vz, l.pKn.x, l.pKn.y, l.pKn.z, l.pFt.x, l.pFt.y, l.pFt.z);
      const sideLock = l.side < 0 ? smoothstep(0.05, -0.04, vx) : smoothstep(-0.05, 0.04, vx);
      const hipIn = smoothstep(pHips.y + 0.04, pHips.y - 0.12, vy) * sideLock;
      if (hipIn > 0.01) {
        const wU = Math.exp(-Math.pow(dUp.dist / (0.12 * thick), 2));
        const wL = Math.exp(-Math.pow(dLo.dist / (0.11 * thick), 2)) * (dLo.t < 0.85 ? 1 : 1 - smoothstep(0.85, 1.0, dLo.t));
        const wF = Math.exp(-Math.pow(dLo.dist / (0.1 * thick), 2)) * smoothstep(0.82, 1.0, dLo.t);
        const legSum = wU + wL + wF || 1;
        candidates.push({ index: l.iUL, weight: (wU / legSum) * hipIn * 2.4 });
        candidates.push({ index: l.iLL, weight: (wL / legSum) * hipIn * 2.4 });
        candidates.push({ index: l.iFt, weight: (wF / legSum) * hipIn * 2.4 });
      }
    }

    const nw = normalizeFourWeights(candidates);
    const i4 = i * 4;
    skinIndices[i4] = nw.indices[0];
    skinIndices[i4 + 1] = nw.indices[1];
    skinIndices[i4 + 2] = nw.indices[2];
    skinIndices[i4 + 3] = nw.indices[3];
    skinWeights[i4] = nw.weights[0];
    skinWeights[i4 + 1] = nw.weights[1];
    skinWeights[i4 + 2] = nw.weights[2];
    skinWeights[i4 + 3] = nw.weights[3];
  }

  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));

  const mesh = new THREE.SkinnedMesh(geo, [
    materials.jacketMat,
    materials.pantsMat,
    materials.skinMat,
    materials.beltMat,
  ]);
  mesh.name = 'Body Organic SkinnedMesh';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  mesh.bind(skeleton);
  return mesh;
}

export interface FingerChainDef {
  name: 'Thumb' | 'Index' | 'Middle' | 'Ring' | 'Pinky';
  bone1: THREE.Bone;
  bone2: THREE.Bone;
  base: THREE.Vector3; // hand-local
  mid: THREE.Vector3;  // hand-local
  tip: THREE.Vector3;  // hand-local
  rBase: number;
  rTip: number;
}

/**
 * 2) Generates ONE SINGLE, continuous, watertight, organic sculpted Hand mesh per hand:
 * Wrist socket ↔ Thenar thumb pad & sculpted Palm ↔ Knuckle Webbing ↔ 5 Distinct Fingers!
 * Bound to Forearm/Hand + all 10 finger bones for smooth gesture deformation.
 */
export function createUnifiedHandOrganicMesh(
  side: -1 | 1,
  label: 'Left' | 'Right',
  skeleton: THREE.Skeleton,
  boneIndex: Map<string, number>,
  forearmBone: THREE.Bone,
  handBone: THREE.Bone,
  fingers: FingerChainDef[],
  handScale: number,
  skinMat: THREE.Material,
): THREE.SkinnedMesh {
  const s = handScale;
  const xIn = -side; // inner palm faces toward torso

  // Hand SDF in `handBone` local space -> transformed to root space right after extraction
  // so SkinMesh binds cleanly alongside Body Organic SkinnedMesh!
  const handSDF = (x: number, y: number, z: number): number => {
    // Smooth tapered wrist stem matching forearm oval so there's zero abrupt cuff overhang
    let d = sdEllipticalSegment(
      x, y, z,
      0, 0.036 * s, 0,
      xIn * 0.003 * s, -0.028 * s, 0.002 * s,
      0.027 * s, 0.037 * s,
      0.022 * s, 0.044 * s,
    );

    // Fan-shaped sculpted palm (narrower at wrist heel, broader across knuckles — never a box!)
    const dPalmUpper = sdEllipsoid(x, y, z, xIn * 0.003 * s, -0.042 * s, 0.002 * s, 0.021 * s, 0.036 * s, 0.044 * s);
    const dPalmKnuckles = sdRoundBox(
      x, y, z,
      xIn * 0.004 * s, -0.072 * s, 0.001 * s,
      0.018 * s, 0.026 * s, 0.051 * s,
      0.015 * s,
    );
    d = smin(d, smin(dPalmUpper, dPalmKnuckles, 0.019 * s), 0.018 * s);

    // Pronounced thenar (thumb) pad & subtle hypothenar (pinky) cushion
    const dThenar = sdEllipsoid(
      x, y, z,
      xIn * 0.01 * s, -0.045 * s, 0.037 * s,
      0.02 * s, 0.03 * s, 0.028 * s,
    );
    const dHypo = sdEllipsoid(
      x, y, z,
      xIn * 0.008 * s, -0.058 * s, -0.034 * s,
      0.015 * s, 0.028 * s, 0.018 * s,
    );
    d = smin(d, Math.min(dThenar, dHypo), 0.015 * s);

    // Gentle concave palmar hollow on inner side
    const dHollow = sdSphere(x, y, z, xIn * 0.038 * s, -0.058 * s, 0.002 * s, 0.025 * s);
    d = ssub(d, dHollow, 0.009 * s);

    // 5 DISTINCT, smooth sculpted fingers (subtle knuckle warmth, no bamboo-beaded joints!)
    let dFingers = Infinity;
    for (const f of fingers) {
      if (f.name !== 'Thumb') {
        const dKnuckle = sdSphere(x, y, z, f.base.x + side * 0.003 * s, f.base.y + 0.004 * s, f.base.z, f.rBase * 1.04);
        d = smin(d, dKnuckle, 0.007 * s);
      }
      const d1 = sdTaperedCapsule(
        x, y, z,
        f.base.x, f.base.y, f.base.z,
        f.mid.x, f.mid.y, f.mid.z,
        f.rBase, (f.rBase + f.rTip) * 0.51,
      );
      const d2 = sdTaperedCapsule(
        x, y, z,
        f.mid.x, f.mid.y, f.mid.z,
        f.tip.x, f.tip.y, f.tip.z,
        (f.rBase + f.rTip) * 0.51, f.rTip,
      );
      const df = smin(d1, d2, 0.006 * s);
      // Crisp separation between adjacent finger shafts!
      dFingers = Math.min(dFingers, df);
    }

    // Soft knuckle webbing ONLY where fingers meet the palm base
    return smin(d, dFingers, 0.007 * s);
  };

  const geo = extractSurfaceNetsMesh({
    boundsMin: [-0.06 * s, -0.205 * s, -0.092 * s],
    boundsMax: [0.06 * s, 0.088 * s, 0.122 * s],
    cellSize: 0.0058 * s,
    sdf: handSDF,
    smoothIterations: 2,
    projectIterations: 2,
    sdfNormalBlend: 0.58,
  });

  // Transform extracted hand-local geometry into root-local rest space for unified skeleton binding
  handBone.parent?.updateMatrixWorld(true);
  handBone.updateMatrixWorld(true);
  const handMat = handBone.matrixWorld.clone();
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const norm = geo.getAttribute('normal') as THREE.BufferAttribute;
  const normalMat = new THREE.Matrix3().getNormalMatrix(handMat);
  const tmpV = new THREE.Vector3();

  const iFore = boneIndex.get(forearmBone.name)!;
  const iHand = boneIndex.get(handBone.name)!;

  const skinIndices = new Uint16Array(pos.count * 4);
  const skinWeights = new Float32Array(pos.count * 4);

  for (let i = 0; i < pos.count; i++) {
    const lx = pos.getX(i);
    const ly = pos.getY(i);
    const lz = pos.getZ(i);

    // Distance-to-finger-capsule skinning in clean hand-local space
    const cands: Array<{ index: number; weight: number }> = [];
    const wristBlend = smoothstep(-0.008 * s, 0.025 * s, ly);
    cands.push({ index: iFore, weight: wristBlend * 0.6 });
    cands.push({ index: iHand, weight: (1 - wristBlend * 0.5) * 1.15 });

    for (const f of fingers) {
      const d1 = distToSegment(lx, ly, lz, f.base.x, f.base.y, f.base.z, f.mid.x, f.mid.y, f.mid.z);
      const d2 = distToSegment(lx, ly, lz, f.mid.x, f.mid.y, f.mid.z, f.tip.x, f.tip.y, f.tip.z);
      const b1Idx = boneIndex.get(f.bone1.name)!;
      const b2Idx = boneIndex.get(f.bone2.name)!;
      const reach = f.rBase * 2.1;
      const w1 = Math.exp(-Math.pow(d1.dist / reach, 2));
      const w2 = Math.exp(-Math.pow(d2.dist / reach, 2));
      // Gate finger influence smoothly past palm base so knuckles flex without dragging wrist
      const isThumb = f.name === 'Thumb';
      const gate = isThumb
        ? smoothstep(0.015 * s, 0.045 * s, lz)
        : smoothstep(-0.078 * s, -0.098 * s, ly);
      if (gate > 0.01) {
        cands.push({ index: b1Idx, weight: w1 * gate * 3.8 });
        cands.push({ index: b2Idx, weight: w2 * gate * 4.4 });
      }
    }

    const nw = normalizeFourWeights(cands);
    const i4 = i * 4;
    skinIndices[i4] = nw.indices[0];
    skinIndices[i4 + 1] = nw.indices[1];
    skinIndices[i4 + 2] = nw.indices[2];
    skinIndices[i4 + 3] = nw.indices[3];
    skinWeights[i4] = nw.weights[0];
    skinWeights[i4 + 1] = nw.weights[1];
    skinWeights[i4 + 2] = nw.weights[2];
    skinWeights[i4 + 3] = nw.weights[3];

    tmpV.set(lx, ly, lz).applyMatrix4(handMat);
    pos.setXYZ(i, tmpV.x, tmpV.y, tmpV.z);
    tmpV.set(norm.getX(i), norm.getY(i), norm.getZ(i)).applyMatrix3(normalMat).normalize();
    norm.setXYZ(i, tmpV.x, tmpV.y, tmpV.z);
  }
  pos.needsUpdate = true;
  norm.needsUpdate = true;

  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));

  const mesh = new THREE.SkinnedMesh(geo, skinMat);
  mesh.name = `${label} Hand Organic SkinnedMesh`;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  mesh.bind(skeleton);
  return mesh;
}

/**
 * 3) Generates ONE SINGLE, continuous, watertight, contoured Sneaker/Foot mesh per foot:
 * Grounded sole (flat bottom, arch waist, upturned toe spring) ↔ Rounded toe box & instep
 * ↔ Padded ankle collar seamlessly receiving the leg ankle!
 */
export function createUnifiedFootOrganicMesh(
  label: 'Left' | 'Right',
  skeleton: THREE.Skeleton,
  boneIndex: Map<string, number>,
  lowerLegBone: THREE.Bone,
  footBone: THREE.Bone,
  footScale: number,
  materials: UnifiedFootMaterials,
  side: -1 | 1 = -1,
): THREE.SkinnedMesh {
  const s = footScale;
  const bigToeDir = -side; // Inner big-toe side faces toward center X=0

  const footSDF = (x: number, y: number, z: number): number => {
    // Sleek anatomical footprint: narrower heel cup, arch waist, wider ball of foot,
    // gentle big-toe asymmetry & natural upturned toe spring
    const nz = (z - 0.062 * s) / (0.172 * s);
    const archPinch = Math.exp(-Math.pow((nz + 0.1) / 0.34, 2)) * 0.017 * s;
    const heelTaper = nz < -0.25 ? Math.min(1, (-nz - 0.25) / 0.75) * 0.018 * s : 0;
    const toeTaper = nz > 0.45 ? Math.pow((nz - 0.45) / 0.55, 1.4) * 0.02 * s : 0;
    const toeSpring = nz > 0.58 ? Math.pow((nz - 0.58) / 0.42, 2) * 0.016 * s : 0;
    const asymShift = nz > 0.25 ? bigToeDir * (nz - 0.25) * 0.014 * s : 0;
    const ax = x - asymShift;

    // Slim contoured rubber sole base (-0.08*s bottom)
    const soleHalfW = Math.max(0.044 * s, 0.082 * s - archPinch - heelTaper - toeTaper);
    const dSole = sdRoundBox(
      ax, y - toeSpring, z,
      0, -0.058 * s, 0.062 * s,
      soleHalfW,
      0.021 * s,
      0.164 * s,
      0.019 * s,
    );

    // Smooth sleek sneaker upper (rounded asymmetrical toe box sweeping cleanly up the instep)
    const dToe = sdEllipsoid(ax, y - toeSpring, z, bigToeDir * 0.006 * s, -0.022 * s, 0.132 * s, 0.072 * s, 0.044 * s, 0.104 * s);
    const dVamp = sdEllipsoid(ax, y, z, 0, 0.006 * s, 0.048 * s, 0.071 * s, 0.062 * s, 0.114 * s);
    const dHeel = sdEllipsoid(x, y, z, 0, 0.016 * s, -0.032 * s, 0.061 * s, 0.07 * s, 0.074 * s);
    // Snug padded ankle collar hugging the slender ankle cleanly
    const dCollar = sdEllipticalSegment(
      x, y, z,
      0, 0.016 * s, -0.008 * s,
      0, 0.072 * s, -0.008 * s,
      0.062 * s, 0.066 * s,
      0.053 * s, 0.059 * s,
    );

    let dUpper = smin(dToe, dVamp, 0.05 * s);
    dUpper = smin(dUpper, dHeel, 0.048 * s);
    dUpper = smin(dUpper, dCollar, 0.044 * s);

    return smin(dSole, dUpper, 0.028 * s);
  };

  // Multi-material: 0 = shoeUpperMat, 1 = shoeSoleMat, 2 = collarMat
  const getFootMat = (_cx: number, cy: number, _cz: number): number => {
    if (cy < -0.046 * s) return 1;
    if (cy > 0.058 * s) return 2;
    return 0;
  };

  const geo = extractSurfaceNetsMesh({
    boundsMin: [-0.145 * s, -0.115 * s, -0.155 * s],
    boundsMax: [0.145 * s, 0.188 * s, 0.285 * s],
    cellSize: 0.0135 * s,
    sdf: footSDF,
    smoothIterations: 3,
    projectIterations: 2,
    materialIndexFn: getFootMat,
    materialCount: 3,
    seamSnapFn: (x, y, z, matA, matB) => {
      if ((matA === 0 || matB === 0) && (matA === 1 || matB === 1) && Math.abs(y + 0.046 * s) < 0.025 * s) {
        return [x, -0.046 * s, z];
      }
      if ((matA === 0 || matB === 0) && (matA === 2 || matB === 2) && Math.abs(y - 0.058 * s) < 0.025 * s) {
        return [x, 0.058 * s, z];
      }
      return null;
    },
    sdfNormalBlend: 0.62,
  });

  // Transform foot-local geometry into root-local rest space and bind cleanly
  footBone.updateMatrixWorld(true);
  const footMat = footBone.matrixWorld.clone();
  const normalMat = new THREE.Matrix3().getNormalMatrix(footMat);
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const norm = geo.getAttribute('normal') as THREE.BufferAttribute;
  const tmpV = new THREE.Vector3();

  const iLL = boneIndex.get(lowerLegBone.name)!;
  const iFt = boneIndex.get(footBone.name)!;
  const skinIndices = new Uint16Array(pos.count * 4);
  const skinWeights = new Float32Array(pos.count * 4);

  for (let i = 0; i < pos.count; i++) {
    const lx = pos.getX(i);
    const ly = pos.getY(i);
    const lz = pos.getZ(i);

    const wLeg = smoothstep(0.032 * s, 0.075 * s, ly) * 0.48;
    const nw = normalizeFourWeights([
      { index: iLL, weight: wLeg },
      { index: iFt, weight: 1 - wLeg },
    ]);
    const i4 = i * 4;
    skinIndices[i4] = nw.indices[0];
    skinIndices[i4 + 1] = nw.indices[1];
    skinIndices[i4 + 2] = nw.indices[2];
    skinIndices[i4 + 3] = nw.indices[3];
    skinWeights[i4] = nw.weights[0];
    skinWeights[i4 + 1] = nw.weights[1];
    skinWeights[i4 + 2] = nw.weights[2];
    skinWeights[i4 + 3] = nw.weights[3];

    tmpV.set(lx, ly, lz).applyMatrix4(footMat);
    pos.setXYZ(i, tmpV.x, tmpV.y, tmpV.z);
    tmpV.set(norm.getX(i), norm.getY(i), norm.getZ(i)).applyMatrix3(normalMat).normalize();
    norm.setXYZ(i, tmpV.x, tmpV.y, tmpV.z);
  }
  pos.needsUpdate = true;
  norm.needsUpdate = true;

  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));

  const mesh = new THREE.SkinnedMesh(geo, [
    materials.shoeUpperMat,
    materials.shoeSoleMat,
    materials.collarMat,
  ]);
  mesh.name = `${label} Foot Organic SkinnedMesh`;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  mesh.bind(skeleton);
  return mesh;
}

/**
 * 4) Generates ONE SINGLE, watertight, organically sculpted Head Base geometry integrating:
 *    Cranium + Cheekbones + Brow + Jawline + Nape + Integrated Nose + Integrated Ears
 *    + Carved Orbital Eye Sockets (matching V0.4.1 eyeball/eyelid coordinates exactly!).
 */
export function createOrganicSculptedHeadGeometry(headRoundness = 1.0): THREE.BufferGeometry {
  const roundFactor = 0.86 + 0.14 * headRoundness;
  const rx = 0.224 * roundFactor;
  const ry = 0.24 * (1 / Math.sqrt(0.92 + 0.08 * headRoundness));
  const rz = 0.226;
  const earX = 0.208 * roundFactor;

  const headSDF = (x: number, y: number, z: number): number => {
    // Upper cranium dome + balanced occipital curve nested cleanly inside the fitted Hair Cap!
    const dCranium = sdEllipsoid(x, y, z, 0, 0.194, -0.008, rx, ry * 0.87, rz * 0.96);
    const dOcciput = sdEllipsoid(x, y, z, 0, 0.158, -0.068, rx * 0.8, ry * 0.56, rz * 0.56);
    let d = smin(dCranium, dOcciput, 0.062);

    // Subtle rounded brow/forehead transition framing the upper eye sockets
    const dBrow = sdEllipsoid(x, y, z, 0, 0.218, 0.094, rx * 0.78, 0.068, 0.114);
    d = smin(d, dBrow, 0.052);

    // Appealing rounded midface, soft cheekbones & smooth jaw/chin sweep
    const dFace = sdEllipsoid(x, y, z, 0, 0.118, 0.036, rx * 0.86, ry * 0.59, rz * 0.84);
    const dCheekL = sdEllipsoid(x, y, z, -0.104 * roundFactor, 0.108, 0.102, 0.09 * roundFactor, 0.072, 0.084);
    const dCheekR = sdEllipsoid(x, y, z, 0.104 * roundFactor, 0.108, 0.102, 0.09 * roundFactor, 0.072, 0.084);
    const dJawL = sdTaperedCapsule(x, y, z, -0.116 * roundFactor, 0.076, 0.024, -0.024, 0.016, 0.102, 0.052, 0.054);
    const dJawR = sdTaperedCapsule(x, y, z, 0.116 * roundFactor, 0.076, 0.024, 0.024, 0.016, 0.102, 0.052, 0.054);
    const dChin = sdEllipsoid(x, y, z, 0, 0.014, 0.098, 0.074, 0.058, 0.08);

    d = smin(d, dFace, 0.068);
    d = smin(d, Math.min(dCheekL, dCheekR), 0.052);
    d = smin(d, Math.min(dJawL, dJawR), 0.05);
    d = smin(d, dChin, 0.058);

    // Appealing rounded button-cartoon nose (smooth bridge into soft tip — no pointed beak!)
    const dNoseBridge = sdTaperedCapsule(x, y, z, 0, 0.16, 0.19, 0, 0.118, 0.214, 0.014, 0.023);
    const dNoseTip = sdEllipsoid(x, y, z, 0, 0.114, 0.222, 0.026, 0.022, 0.025);
    const dAlaL = sdEllipsoid(x, y, z, -0.016, 0.11, 0.21, 0.014, 0.013, 0.016);
    const dAlaR = sdEllipsoid(x, y, z, 0.016, 0.11, 0.21, 0.014, 0.013, 0.016);
    const dNose = smin(smin(dNoseBridge, dNoseTip, 0.018), Math.min(dAlaL, dAlaR), 0.014);
    d = smin(d, dNose, 0.024);

    // Integrated sculpted Ears tilted subtly backward with crisp helix rim & recessed concha bowl
    for (const side of [-1, 1] as const) {
      const ex = side * earX;
      const dEarUpper = sdEllipsoid(x, y, z, ex, 0.146, -0.02, 0.023, 0.042, 0.036);
      const dEarLobe = sdEllipsoid(x, y, z, ex - side * 0.004, 0.108, -0.012, 0.019, 0.028, 0.026);
      const dEar = smin(dEarUpper, dEarLobe, 0.016);
      const dConcha = sdSphere(x, y, z, ex + side * 0.017, 0.132, 0.002, 0.022);
      const earCarved = ssub(dEar, dConcha, 0.009);
      d = smin(d, earCarved, 0.02);
    }

    // Smoothly carve orbital eye sockets at EXACT V0.4.1 eyeball anchors (±0.084, 0.165, 0.162)
    // so spherical eyeballs and watertight curved eyelids seat inside naturally!
    const dSockL = sdEllipsoid(x, y, z, -0.084, 0.165, 0.184, 0.056, 0.052, 0.052);
    const dSockR = sdEllipsoid(x, y, z, 0.084, 0.165, 0.184, 0.056, 0.052, 0.052);
    d = ssub(d, Math.min(dSockL, dSockR), 0.026);

    return d;
  };

  return extractSurfaceNetsMesh({
    boundsMin: [-(earX + 0.068), -0.105, -0.295],
    boundsMax: [earX + 0.068, 0.455, 0.305],
    cellSize: 0.0185,
    sdf: headSDF,
    smoothIterations: 3,
    projectIterations: 2,
    sdfNormalBlend: 0.65,
    vertexColorFn: (x, y, z) => {
      let r = 1.0;
      let g = 1.0;
      let b = 1.0;

      if (z > 0.08) {
        const ax = Math.abs(x);
        // Subtle rosy cheek warmth
        const cD = Math.pow((ax - 0.118 * roundFactor) / 0.058, 2) + Math.pow((y - 0.105) / 0.048, 2);
        const blush = Math.exp(-cD) * 0.62;
        r += blush * 0.04;
        g -= blush * 0.11;
        b -= blush * 0.09;

        // Soft nose tip warmth
        const nD = Math.pow(x / 0.036, 2) + Math.pow((y - 0.112) / 0.032, 2);
        const nWarm = Math.exp(-nD) * smoothstep(0.18, 0.24, z) * 0.45;
        r += nWarm * 0.03;
        g -= nWarm * 0.07;
        b -= nWarm * 0.06;

        // Soft ambient shading deep inside carved eye sockets
        const eD = Math.pow((ax - 0.084) / 0.052, 2) + Math.pow((y - 0.165) / 0.048, 2);
        const sAO = Math.exp(-eD) * smoothstep(0.12, 0.18, z) * 0.12;
        r -= sAO * 0.7;
        g -= sAO * 1.0;
        b -= sAO * 0.9;
      }

      // Soft warm ear concha tint
      const earDist = Math.abs(Math.abs(x) - earX);
      if (earDist < 0.04 && y > 0.08 && y < 0.19 && z > -0.04 && z < 0.03) {
        const eWarm = smoothstep(0.035, 0.005, earDist) * 0.45;
        r -= eWarm * 0.04;
        g -= eWarm * 0.12;
        b -= eWarm * 0.1;
      }

      // Subtle under-chin AO grounding head into neck
      if (y < 0.04) {
        const ao = smoothstep(0.04, -0.05, y) * 0.11;
        r -= ao * 0.75;
        g -= ao * 0.95;
        b -= ao * 0.9;
      }

      return [
        Math.min(1.04, Math.max(0.62, r)),
        Math.min(1.04, Math.max(0.58, g)),
        Math.min(1.04, Math.max(0.58, b)),
      ];
    },
  });
}
