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
import { ResolvedFaceLayout, resolveFaceLayout } from './characterFace';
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

/**
 * Region-aware topological Laplacian smoothing of skin weights across shared mesh edges.
 * Smooths transitions within each valid anatomical region and across the attached
 * shoulder/deltoid junction while STRICTLY preventing:
 *  - Left <-> Right cross-side bleeding (and keeping midline anchored to core bones)
 *  - Forearm/Hand weights bleeding onto Torso, Pelvis, Hips, or Legs
 *  - Torso/Hips/Spine/Chest weights bleeding onto hanging Lower Arms / Elbows / Wrists
 *  - Arm weights bleeding onto Legs (or vice versa)
 */
function smoothMeshSkinWeights(
  geo: THREE.BufferGeometry,
  skinIndices: Uint16Array,
  skinWeights: Float32Array,
  iterations: number,
  blend = 0.5,
  allowedBoneFilter?: (vertIndex: number, boneIndex: number) => boolean,
): void {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const idx = geo.getIndex();
  if (!idx || iterations <= 0) return;

  const vCount = pos.count;
  const adj: number[][] = Array.from({ length: vCount }, () => []);
  for (let i = 0; i < idx.count; i += 3) {
    const a = idx.getX(i);
    const b = idx.getX(i + 1);
    const c = idx.getX(i + 2);
    adj[a].push(b, c);
    adj[b].push(a, c);
    adj[c].push(a, b);
  }
  const uniqueAdj: number[][] = adj.map((list) => Array.from(new Set(list)));

  let curIdx = new Uint16Array(skinIndices);
  let curW = new Float32Array(skinWeights);
  let nextIdx = new Uint16Array(vCount * 4);
  let nextW = new Float32Array(vCount * 4);

  for (let it = 0; it < iterations; it++) {
    for (let v = 0; v < vCount; v++) {
      const nbrs = uniqueAdj[v];
      const v4 = v * 4;
      if (nbrs.length === 0) {
        for (let k = 0; k < 4; k++) {
          nextIdx[v4 + k] = curIdx[v4 + k];
          nextW[v4 + k] = curW[v4 + k];
        }
        continue;
      }

      const accum = new Map<number, number>();
      const selfShare = 1 - blend;
      const nbrShare = blend / nbrs.length;

      for (let k = 0; k < 4; k++) {
        const w = curW[v4 + k];
        if (w <= 1e-6) continue;
        const b = curIdx[v4 + k];
        if (allowedBoneFilter && !allowedBoneFilter(v, b)) continue;
        accum.set(b, (accum.get(b) ?? 0) + w * selfShare);
      }
      for (let n = 0; n < nbrs.length; n++) {
        const n4 = nbrs[n] * 4;
        for (let k = 0; k < 4; k++) {
          const w = curW[n4 + k];
          if (w <= 1e-6) continue;
          const b = curIdx[n4 + k];
          if (allowedBoneFilter && !allowedBoneFilter(v, b)) continue;
          accum.set(b, (accum.get(b) ?? 0) + w * nbrShare);
        }
      }

      // If filtering rejected everything on an isolated vertex, preserve its original weights
      if (accum.size === 0) {
        for (let k = 0; k < 4; k++) {
          nextIdx[v4 + k] = curIdx[v4 + k];
          nextW[v4 + k] = curW[v4 + k];
        }
        continue;
      }

      const entries: Array<{ index: number; weight: number }> = [];
      for (const [index, weight] of accum.entries()) {
        entries.push({ index, weight });
      }
      const nw = normalizeFourWeights(entries);
      for (let k = 0; k < 4; k++) {
        nextIdx[v4 + k] = nw.indices[k];
        nextW[v4 + k] = nw.weights[k];
      }
    }
    const ti = curIdx; curIdx = nextIdx; nextIdx = ti;
    const tw = curW; curW = nextW; nextW = tw;
  }

  skinIndices.set(curIdx);
  skinWeights.set(curW);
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
  const beltHalf = 0.026;
  const wristSeamT = 0.056 * (0.78 + 0.22 * haS);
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

  // Factor torso, individual arm, and individual leg SDFs so BOTH material assignment
  // AND skin weighting share EXACT anatomical surface ownership (ZERO bat-wing spikes,
  // ZERO detached wrists, ZERO orange leakage, ZERO cross-side weight bleed!).
  const torsoSDF = (x: number, y: number, z: number): number => {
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

    return d;
  };

  const evalArmSDF = (a: (typeof armPts)[number], x: number, y: number, z: number): number => {
    // Soft rounded deltoid cap sloping naturally into upper arm (no square shoulder pads!)
    const deltoidScaleY = Math.min(1.0, 0.45 + 0.55 * p.armLength);
    const dDeltoid = sdEllipsoid(
      x, y, z,
      a.pUp.x, a.pUp.y - 0.008, a.pUp.z,
      0.086 * thick * (0.9 + 0.1 * shW),
      0.098 * thick * deltoidScaleY,
      0.086 * thick,
    );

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
    const armTop = smin(dDeltoid, smin(dUpperArm, smin(dBicep, dTricep, 0.052), 0.056), 0.062);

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

    return dArm;
  };

  const evalLegSDF = (l: (typeof legPts)[number], x: number, y: number, z: number): number => {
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

    return dLeg;
  };

  // Full combined anatomical SDF for Surface Nets extraction
  const bodySDF = (x: number, y: number, z: number): number => {
    let d = torsoSDF(x, y, z);
    for (const a of armPts) {
      if ((a.side < 0 && x > 0.05) || (a.side > 0 && x < -0.05)) continue;
      // Scale armpit blend height to actual upper-arm length so compact presets (chibi/stocky)
      // never fuse the upper arm down near the elbow!
      const uArmLen = Math.hypot(a.pEl.x - a.pUp.x, a.pEl.y - a.pUp.y, a.pEl.z - a.pUp.z);
      const shLowOff = Math.min(0.165, Math.max(0.082, 0.44 * uArmLen));
      const shHighOff = Math.min(0.032, Math.max(0.016, 0.09 * uArmLen));
      const shoulderBlend = smoothstep(a.pUp.y - shLowOff, a.pUp.y + shHighOff, y);
      // Broader armpit floor eliminates pinched V-creases that cause extreme overhead stretches & slivers
      const thickBias = Math.max(0, thick - 0.95) * 0.024 + Math.max(0, chS - 1.0) * 0.014;
      const kMin = Math.min(0.048, Math.max(0.024, 0.095 * uArmLen) + thickBias);
      const kArm = kMin + 0.044 * shoulderBlend;
      d = smin(d, evalArmSDF(a, x, y, z), kArm);
    }
    for (const l of legPts) {
      if ((l.side < 0 && x > 0.04) || (l.side > 0 && x < -0.04)) continue;
      d = smin(d, evalLegSDF(l, x, y, z), 0.068);
    }
    return d;
  };

  // Compute padded axis-aligned bounding box so every capsule end closes cleanly (zero boundary holes!)
  const maxArmX = Math.max(Math.abs(armPts[0].pHa.x), Math.abs(armPts[1].pHa.x)) + 0.2 * thick;
  const minFootY = Math.min(legPts[0].pFt.y, legPts[1].pFt.y) - 0.135 * ftS;
  const maxNeckY = pHead.y + 0.23 * hdS + neckR;
  const maxHalfZ = Math.max(chestRz, pelvisRz, 0.22 * thick) + 0.22;

  // EXACT SDF-surface arm ownership: compares true distance to each arm SDF vs torso & leg SDFs.
  // Guarantees ZERO orange patches on trousers and ZERO forearm skinning bleed onto pelvis/hips!
  const classifyBodyPoint = (
    cx: number,
    cy: number,
    cz: number,
  ): { isArm: boolean; arm: (typeof armPts)[number]; distToHand: number; dTorso: number; dArm: number; dLeg: number } => {
    const arm = cx < 0 ? armPts[0] : armPts[1];
    const leg = cx < 0 ? legPts[0] : legPts[1];
    const dTorso = torsoSDF(cx, cy, cz);
    const dArm = evalArmSDF(arm, cx, cy, cz);
    const dLeg = evalLegSDF(leg, cx, cy, cz);
    const distToHand = Math.hypot(cx - arm.pHa.x, cy - arm.pHa.y, cz - arm.pHa.z);
    const isArm = dArm < Math.min(dTorso, dLeg) + (cy > pChest.y + 0.02 * torsoH ? 0.01 : -0.008);
    return { isArm, arm, distToHand, dTorso, dArm, dLeg };
  };

  // Multi-material garment assignment directly on the unified watertight mesh:
  // 0: jacketMat (ocs_primary_tint), 1: pantsMat, 2: skinMat (neck + wrists), 3: beltMat (belt)
  const getBodyMaterial = (cx: number, cy: number, cz: number): number => {
    const own = classifyBodyPoint(cx, cy, cz);

    // 1) Arm sleeve & exposed wrist cuff skin (strictly symmetric axial plane scaled to handSize!)
    if (own.isArm) {
      if (own.distToHand < 0.095 * (0.8 + 0.2 * haS)) {
        const ax = own.arm.pEl.x - own.arm.pHa.x;
        const ay = own.arm.pEl.y - own.arm.pHa.y;
        const az = own.arm.pEl.z - own.arm.pHa.z;
        const aLen = Math.hypot(ax, ay, az) || 1;
        const curT = ((cx - own.arm.pHa.x) * ax + (cy - own.arm.pHa.y) * ay + (cz - own.arm.pHa.z) * az) / aLen;
        if (curT < wristSeamT) return 2;
      }
      return 0;
    }

    // 2) Exposed skin neck above clean crew-neck seam
    if (cy > collarY && Math.hypot(cx, cz) < neckR * 1.55) {
      return 2;
    }

    // 3) Raised sculpted belt band wrapping entire torso/hip rim cleanly
    if (Math.abs(cy - beltY) <= beltHalf && Math.hypot(cx, cz) < pelvisRx + 0.14) {
      return 3;
    }

    // 4) Trousers strictly everywhere below the belt on pelvis/legs (0% orange leakage!)
    if (cy < beltY - beltHalf) {
      return 1;
    }

    return 0; // Jacket
  };

  // Damped boundary snapping keeps belt, neckline, AND wrist sleeve cuffs crisp
  // without flattening adjacent triangles into aspect-ratio slivers.
  const clampSnap = (delta: number, maxStep = 0.011): number =>
    Math.max(-maxStep, Math.min(maxStep, delta));

  const snapBodySeam = (
    x: number,
    y: number,
    z: number,
    matA: number,
    matB: number,
  ): [number, number, number] | null => {
    const own = classifyBodyPoint(x, y, z);
    if (own.isArm) {
      const isWristEdge = (matA === 2 || matB === 2) && (matA === 0 || matB === 0);
      if (isWristEdge && own.distToHand < 0.095 * (0.8 + 0.2 * haS)) {
        const ax = own.arm.pEl.x - own.arm.pHa.x;
        const ay = own.arm.pEl.y - own.arm.pHa.y;
        const az = own.arm.pEl.z - own.arm.pHa.z;
        const aLen = Math.hypot(ax, ay, az) || 1;
        const ux = ax / aLen, uy = ay / aLen, uz = az / aLen;
        const curT = (x - own.arm.pHa.x) * ux + (y - own.arm.pHa.y) * uy + (z - own.arm.pHa.z) * uz;
        const dt = wristSeamT - curT;
        if (Math.abs(dt) < 0.036) {
          const step = clampSnap(dt * 0.58, 0.0085);
          return [x + ux * step, y + uy * step, z + uz * step];
        }
      }
      return null;
    }
    const isBeltEdge = (matA === 3 || matB === 3) && (matA === 0 || matB === 0 || matA === 1 || matB === 1);
    if (isBeltEdge && Math.abs(y - beltY) < 0.05 && Math.hypot(x, z) < pelvisRx + 0.14) {
      const targetY = matA === 0 || matB === 0 ? beltY + beltHalf : beltY - beltHalf;
      return [x, y + clampSnap((targetY - y) * 0.58, 0.0085), z];
    }
    const isNeckEdge = (matA === 2 || matB === 2) && (matA === 0 || matB === 0);
    if (isNeckEdge && Math.abs(y - collarY) < 0.042 && Math.hypot(x, z) < neckR * 1.55) {
      return [x, y + clampSnap((collarY - y) * 0.58, 0.0085), z];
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

  // Compute strict region-owned, side-locked, normalized anatomical skin weights:
  // - Below armpit, arm vertices get 100% arm weights (ZERO hip/spine drag -> ZERO detached wrists!)
  // - Pelvis/hip/leg vertices get 100% torso/leg weights (ZERO arm drag -> ZERO bat-wing spikes!)
  // - Strict side lock eliminates ALL Left/Right cross-bleeding across the centerline!
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const vCount = pos.count;
  const skinIndices = new Uint16Array(vCount * 4);
  const skinWeights = new Float32Array(vCount * 4);
  // Anatomical region tags for strict region-aware smoothing (side -1 = -X Right, +1 = +X Left):
  // 0 = Torso/Pelvis/Neck/Head, 1 = Right Shoulder/UpperArm junction, 2 = Left Shoulder/UpperArm junction,
  // 3 = Right LowerArm/Elbow/Wrist, 4 = Left LowerArm/Elbow/Wrist, 5 = Right Leg, 6 = Left Leg
  const vertRegion = new Uint8Array(vCount);
  const armLowY = armPts.map((a) => {
    const uArmLen = Math.hypot(a.pEl.x - a.pUp.x, a.pEl.y - a.pUp.y, a.pEl.z - a.pUp.z);
    return a.pUp.y - Math.min(0.165, Math.max(0.082, 0.44 * uArmLen));
  });
  const armHighY = armPts.map((a) => {
    const uArmLen = Math.hypot(a.pEl.x - a.pUp.x, a.pEl.y - a.pUp.y, a.pEl.z - a.pUp.z);
    return a.pUp.y + Math.min(0.032, Math.max(0.016, 0.09 * uArmLen));
  });

  // Compute exact live crotch bottom Y directly from the extracted mesh so the midline anchor
  // adapts automatically to EVERY proportion preset & custom slider (zero x=0 cliff, zero knee pinning!).
  const avgKneeY = (legPts[0].pKn.y + legPts[1].pKn.y) * 0.5;
  let crotchY = pHips.y - 0.16;
  for (let i = 0; i < vCount; i++) {
    const vy = pos.getY(i);
    if (vy < pHips.y - 0.05 && vy > avgKneeY && Math.abs(pos.getX(i)) < 0.025 && vy < crotchY) {
      crotchY = vy;
    }
  }
  const crotchClearance = Math.max(0.06, crotchY - avgKneeY);
  const crotchFloorY = crotchY - Math.min(0.11, 0.55 * crotchClearance);
  const beltBotY = beltY - beltHalf;
  const hipHalfSpan = 0.088 * (0.82 + 0.18 * hiW);

  for (let i = 0; i < vCount; i++) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const vz = pos.getZ(i);

    const a = vx < 0 ? armPts[0] : armPts[1];
    const l = vx < 0 ? legPts[0] : legPts[1];
    const dTorso = torsoSDF(vx, vy, vz);
    const dArm = evalArmSDF(a, vx, vy, vz);
    const dLeg = evalLegSDF(l, vx, vy, vz);

    // Pure torso column weights along Y
    const pushTorsoWeights = (entries: Array<{ index: number; weight: number }>, scale: number) => {
      if (scale <= 1e-4) return;
      const wSpineIn = smoothstep(pHips.y - 0.02, pSpine.y + 0.05, vy);
      const wChestIn = smoothstep(pSpine.y + 0.05, pChest.y + 0.06, vy);
      const wNeckIn = smoothstep(pChest.y + 0.2 * torsoH, pNeck.y + 0.01, vy);
      const wHeadIn = smoothstep(pNeck.y + 0.05, pHead.y + 0.01, vy);

      entries.push({ index: iHips, weight: (1 - wSpineIn) * scale });
      entries.push({ index: iSpine, weight: wSpineIn * (1 - wChestIn) * scale });
      entries.push({ index: iChest, weight: wChestIn * (1 - wNeckIn) * scale });
      entries.push({ index: iNeck, weight: wNeckIn * (1 - wHeadIn) * scale });
      entries.push({ index: iHead, weight: wHeadIn * scale });
    };

    // Continuous axial arm weights (Shoulder -> UpperArm -> C1-smooth Elbow bisector -> Forearm -> Wrist)
    const pushArmWeights = (entries: Array<{ index: number; weight: number }>, scale: number) => {
      if (scale <= 1e-4) return;
      const dUp = distToSegment(vx, vy, vz, a.pUp.x, a.pUp.y, a.pUp.z, a.pEl.x, a.pEl.y, a.pEl.z);
      const dLo = distToSegment(vx, vy, vz, a.pEl.x, a.pEl.y, a.pEl.z, a.pHa.x, a.pHa.y, a.pHa.z);

      const u1x = a.pEl.x - a.pUp.x;
      const u1y = a.pEl.y - a.pUp.y;
      const u1z = a.pEl.z - a.pUp.z;
      const u1Len = Math.hypot(u1x, u1y, u1z) || 1;
      const u2x = a.pHa.x - a.pEl.x;
      const u2y = a.pHa.y - a.pEl.y;
      const u2z = a.pHa.z - a.pEl.z;
      const u2Len = Math.hypot(u2x, u2y, u2z) || 1;
      const bx = u1x / u1Len + u2x / u2Len;
      const by = u1y / u1Len + u2y / u2Len;
      const bz = u1z / u1Len + u2z / u2Len;
      const bLen = Math.hypot(bx, by, bz) || 1;
      const sEl = ((vx - a.pEl.x) * bx + (vy - a.pEl.y) * by + (vz - a.pEl.z) * bz) / bLen;

      // Smooth UpperArm <-> Forearm transition scaled to actual arm length so compact builds
      // (Chibi, Stocky) never bleed forearm weights up into the chest/armpit bridge nor create a cliff.
      const elBlend = Math.min(0.072 * (0.85 + 0.15 * thick), u1Len * 0.24);
      const rawForePhase = smoothstep(-elBlend, elBlend, sEl);
      const foreClearance = scale >= 0.995 ? 1 : 0;
      const wForePhase = rawForePhase * foreClearance;
      // Keep clavicle/shoulder bridge focused inboard of the deltoid cap so raised arms retain
      // full rounded shoulder volume without collapse or sharp armpit pinch
      const wShInboard = 1 - smoothstep(0.01, 0.105, Math.abs(vx) - shSpanX * 0.78);
      const wSh = (1 - smoothstep(0.0, 0.38, dUp.t)) * wShInboard * 0.42 * (1 - wForePhase);
      // Physical wrist seam blend: reaches EXACTLY 50% Forearm / 50% Hand at pHa,
      // matching createUnifiedHandOrganicMesh so the cuff and palm move as one unit.
      const wristSpan = 0.056 * (0.82 + 0.18 * haS);
      const ux2 = u2x / u2Len;
      const uy2 = u2y / u2Len;
      const uz2 = u2z / u2Len;
      const sWrist = (vx - a.pHa.x) * ux2 + (vy - a.pHa.y) * uy2 + (vz - a.pHa.z) * uz2;
      const wHa = smoothstep(-wristSpan, wristSpan, sWrist) * wForePhase;
      const wUp = Math.max(0, 1 - wForePhase - wSh);
      const wLo = Math.max(0, wForePhase - wHa);

      entries.push({ index: a.iSh, weight: wSh * scale });
      entries.push({ index: a.iUp, weight: wUp * scale });
      entries.push({ index: a.iLo, weight: wLo * scale });
      entries.push({ index: a.iHa, weight: wHa * scale });
    };

    // Continuous axial leg weights (Hips -> UpperLeg -> C1-smooth Knee bisector -> LowerLeg -> Foot)
    const pushLegWeights = (entries: Array<{ index: number; weight: number }>, scale: number) => {
      if (scale <= 1e-4) return;
      const dUp = distToSegment(vx, vy, vz, l.pHip.x, l.pHip.y, l.pHip.z, l.pKn.x, l.pKn.y, l.pKn.z);
      const dLo = distToSegment(vx, vy, vz, l.pKn.x, l.pKn.y, l.pKn.z, l.pFt.x, l.pFt.y, l.pFt.z);

      const u1x = l.pKn.x - l.pHip.x;
      const u1y = l.pKn.y - l.pHip.y;
      const u1z = l.pKn.z - l.pHip.z;
      const u1Len = Math.hypot(u1x, u1y, u1z) || 1;
      const u2x = l.pFt.x - l.pKn.x;
      const u2y = l.pFt.y - l.pKn.y;
      const u2z = l.pFt.z - l.pKn.z;
      const u2Len = Math.hypot(u2x, u2y, u2z) || 1;
      const bx = u1x / u1Len + u2x / u2Len;
      const by = u1y / u1Len + u2y / u2Len;
      const bz = u1z / u1Len + u2z / u2Len;
      const bLen = Math.hypot(bx, by, bz) || 1;
      const sKn = ((vx - l.pKn.x) * bx + (vy - l.pKn.y) * by + (vz - l.pKn.z) * bz) / bLen;

      const knBlend = 0.082 * (0.85 + 0.15 * thick);
      const wLowerPhase = smoothstep(-knBlend, knBlend, sKn);
      // Scale hip-to-thigh falloff against the live crotch depth so compact legs (chibi/stocky)
      // still have a plush upper-hip transition without bleeding Hips past the crotch into the knee.
      const wHip = (1 - smoothstep(0.0, 0.36, dUp.t)) * 0.52 * (1 - wLowerPhase);
      // Physical ankle seam blend: reaches EXACTLY 50% LowerLeg / 50% Foot at pFt,
      // matching createUnifiedFootOrganicMesh so ankle collar and shin flex together seamlessly.
      const ankleSpan = 0.048 * (0.8 + 0.2 * ftS);
      const ux2 = u2x / u2Len;
      const uy2 = u2y / u2Len;
      const uz2 = u2z / u2Len;
      const sAnkle = (vx - l.pFt.x) * ux2 + (vy - l.pFt.y) * uy2 + (vz - l.pFt.z) * uz2;
      const wFt = smoothstep(-ankleSpan, ankleSpan, sAnkle) * wLowerPhase;
      const wUL = Math.max(0, 1 - wLowerPhase - wHip);
      const wLL = Math.max(0, wLowerPhase - wFt);

      entries.push({ index: iHips, weight: wHip * scale });
      entries.push({ index: l.iUL, weight: wUL * scale });
      entries.push({ index: l.iLL, weight: wLL * scale });
      entries.push({ index: l.iFt, weight: wFt * scale });
    };

    const candidates: Array<{ index: number; weight: number }> = [];
    const dNonArm = Math.min(dTorso, dLeg);
    const sideIdx = a.side < 0 ? 0 : 1;
    // Smooth wide blend right across the shoulder/deltoid/armpit junction scaled to upper-arm length
    const shoulderT = smoothstep(armLowY[sideIdx], armHighY[sideIdx], vy);
    const armBlendHalf = 0.068 + 0.062 * shoulderT;
    const armW = 1 - smoothstep(-armBlendHalf, armBlendHalf, dArm - dNonArm);
    // Keep leg influence strictly below the belt bottom seam (including belt-border vertices)
    // so lifting a leg never bends, stretches, or drags the belt or jacket.
    const legZone = 1 - smoothstep(pHips.y - 0.068, beltBotY - 0.018, vy);
    // Smoothly anchor the crotch midline to Hips ONLY within the live crotch bowl (from crotchFloorY upward),
    // with a wide gradual lateral ramp so there is ZERO cliff at x = 0 and ZERO Hips pinning at the knee/shin!
    const crotchMask = smoothstep(crotchFloorY, crotchY + 0.035, vy);
    const rawMidlineFade = smoothstep(0.012, hipHalfSpan, Math.abs(vx));
    const legMidlineFade = 1 - (1 - rawMidlineFade) * crotchMask;
    const legW = legZone * legMidlineFade * (1 - smoothstep(-0.068, 0.068, dLeg - dTorso));
    const nonArmW = Math.max(0, 1 - armW);

    // Assign continuous region ownership from initial armW so smoothing NEVER clamps blended
    // armpit vertices to 0% or 100%, while still blocking cross-region bleeding!
    if (armW > 0.99 && vy < armLowY[sideIdx]) {
      vertRegion[i] = a.side < 0 ? 3 : 4;
    } else if (armW >= 0.01) {
      vertRegion[i] = a.side < 0 ? 1 : 2;
    } else if (vy < pHips.y - 0.02 && Math.abs(vx) > 0.012) {
      vertRegion[i] = l.side < 0 ? 5 : 6;
    } else {
      vertRegion[i] = 0;
    }

    pushArmWeights(candidates, armW);
    pushLegWeights(candidates, nonArmW * legW);
    pushTorsoWeights(candidates, nonArmW * (1 - legW));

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

  // Precompute fast bone-category flags for region-aware smoothing filter
  const boneNames = skeleton.bones.map((b) => b.name);
  const boneSide = boneNames.map((n) => (n.startsWith('Left') ? 1 : n.startsWith('Right') ? -1 : 0));
  const isCoreBone = boneNames.map((n) => n === 'Hips' || n === 'Spine' || n === 'Chest' || n === 'Neck' || n === 'Head');
  const isForeOrHand = boneNames.map((n) => n.includes('Forearm') || n.includes('Hand'));
  const isArmBone = boneNames.map((n) => n.includes('Shoulder') || n.includes('UpperArm') || n.includes('Forearm') || n.includes('Hand'));
  const isLegBone = boneNames.map((n) => n.includes('UpperLeg') || n.includes('LowerLeg') || n.includes('Foot'));
  // Strictly bound Hips smoothing above the knee across ALL 6 presets & custom proportions
  const legHipFloorY = Math.max(avgKneeY + 0.045, crotchFloorY - 0.02);

  const allowedBodyBone = (v: number, b: number): boolean => {
    const vx = pos.getX(v);
    const vy = pos.getY(v);
    const bs = boneSide[b];
    // Strict side lock: zero Left<->Right bleeding across the midline!
    if (vx < -0.008 && bs === 1) return false;
    if (vx > 0.008 && bs === -1) return false;
    if (Math.abs(vx) <= 0.008 && bs !== 0) return false;

    const reg = vertRegion[v];
    const sideIdx = vx < 0 ? 0 : 1;
    if (reg === 0) {
      // Torso/pelvis/neck/head: never accept Forearm/Hand; block Arm below armpit and Leg at/above belt seam
      if (isForeOrHand[b]) return false;
      if (isArmBone[b] && vy < armLowY[sideIdx]) return false;
      if (isLegBone[b] && vy >= beltBotY - 0.010) return false;
      return true;
    }
    if (reg === 1 || reg === 2) {
      // Continuous shoulder/armpit/upper-arm bridge: keep Chest/Spine/Shoulder/UpperArm compatible
      // so smoothing NEVER strips a vertex's own blended weights into a 0%/100% cliff,
      // while strictly preventing Forearm/Hand weights from bleeding onto torso-shared vertices.
      if (isLegBone[b]) return false;
      if (b === iHips) return false;
      if (isForeOrHand[b]) return false;
      return true;
    }
    if (reg === 3 || reg === 4) {
      // Pure hanging lower arm / elbow / forearm / wrist: strictly arm-owned (0% Torso/Hips/Spine/Chest/Leg!)
      if (!isArmBone[b]) return false;
      return bs === (reg === 3 ? -1 : 1);
    }
    // reg 5 (Right Leg at -X) or 6 (Left Leg at +X): same-side leg bones, plus Hips strictly in the
    // upper-thigh/pelvis transition (NEVER bleeding down to knee/shin), plus Spine near hip rim only.
    if (isLegBone[b]) return bs === (reg === 5 ? -1 : 1);
    if (b === iHips) return vy >= legHipFloorY;
    return isCoreBone[b] && b === iSpine && vy > pHips.y - 0.04;
  };

  smoothMeshSkinWeights(geo, skinIndices, skinWeights, 7, 0.58, allowedBodyBone);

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
    return smin(d, dFingers, 0.0075 * s);
  };

  const geo = extractSurfaceNetsMesh({
    boundsMin: [-0.061 * s, -0.205 * s, -0.093 * s],
    boundsMax: [0.061 * s, 0.088 * s, 0.123 * s],
    cellSize: 0.0054 * s,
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

    // 1) Physical wrist seam blend: EXACTLY 50% Forearm / 50% Hand at ly=0, matching Body wrist cuff
    const wristSpan = 0.056 * (0.82 + 0.18 * s);
    const wFore = smoothstep(-wristSpan, wristSpan, ly);
    const wPalm = 1 - wFore;

    // 2) C1-smooth per-finger influence weights (NO winner-takes-all Voronoi jumps across Thumb/Index web!)
    const cands: Array<{ index: number; weight: number }> = [];
    const fingerContribs: Array<{ b1Idx: number; b2Idx: number; wB1: number; wB2: number }> = [];
    let totalFingerW = 0;

    for (const f of fingers) {
      const b1x = f.mid.x - f.base.x;
      const b1y = f.mid.y - f.base.y;
      const b1z = f.mid.z - f.base.z;
      const len1 = Math.hypot(b1x, b1y, b1z) || 1e-4;
      const u1Raw = ((lx - f.base.x) * b1x + (ly - f.base.y) * b1y + (lz - f.base.z) * b1z) / (len1 * len1);
      const d1 = distToSegment(lx, ly, lz, f.base.x, f.base.y, f.base.z, f.mid.x, f.mid.y, f.mid.z).dist;

      const b2x = f.tip.x - f.mid.x;
      const b2y = f.tip.y - f.mid.y;
      const b2z = f.tip.z - f.mid.z;
      const len2 = Math.hypot(b2x, b2y, b2z) || 1e-4;
      const d2 = distToSegment(lx, ly, lz, f.mid.x, f.mid.y, f.mid.z, f.tip.x, f.tip.y, f.tip.z).dist;

      const dShaft = Math.min(d1, d2);
      // Tight radial envelope + knuckle-anchored axial ramp keeps webbing owned smoothly by Hand
      // so adjacent fingers (esp. Ring <-> Pinky) never form sharp weight cliffs or webbing spikes.
      const outerR = f.name === 'Thumb' ? f.rBase * 1.95 : f.rBase * 1.62;
      const innerR = f.rBase * 0.96;
      const radial = 1 - smoothstep(innerR, outerR, dShaft);
      const axial = smoothstep(-0.08, 0.36, u1Raw);
      const fW = radial * axial;
      if (fW <= 1e-4) continue;

      // Continuous bisector plane split between proximal (bone1) and distal (bone2) phalanx
      const bx = b1x / len1 + b2x / len2;
      const by = b1y / len1 + b2y / len2;
      const bz = b1z / len1 + b2z / len2;
      const bLen = Math.hypot(bx, by, bz) || 1;
      const sMid = ((lx - f.mid.x) * bx + (ly - f.mid.y) * by + (lz - f.mid.z) * bz) / bLen;
      const distalBlend = smoothstep(-0.018 * s, 0.018 * s, sMid);

      fingerContribs.push({
        b1Idx: boneIndex.get(f.bone1.name)!,
        b2Idx: boneIndex.get(f.bone2.name)!,
        wB1: fW * (1 - distalBlend),
        wB2: fW * distalBlend,
      });
      totalFingerW += fW;
    }

    const fingerScale = totalFingerW > 1 ? 1 / totalFingerW : 1;
    const wRem = Math.max(0, 1 - Math.min(1, totalFingerW));

    cands.push({ index: iFore, weight: wFore * wRem });
    cands.push({ index: iHand, weight: wPalm * wRem });
    for (const fc of fingerContribs) {
      cands.push({ index: fc.b1Idx, weight: fc.wB1 * fingerScale });
      cands.push({ index: fc.b2Idx, weight: fc.wB2 * fingerScale });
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

  // Keep per-finger weights isolated from neighboring finger shafts while smoothing knuckle/phalanx blends
  const fingerBoneOwner = new Int8Array(skeleton.bones.length).fill(-1);
  fingers.forEach((f, fi) => {
    fingerBoneOwner[boneIndex.get(f.bone1.name)!] = fi;
    fingerBoneOwner[boneIndex.get(f.bone2.name)!] = fi;
  });
  const vertPrimaryFinger = new Int8Array(pos.count).fill(-1);
  for (let v = 0; v < pos.count; v++) {
    const v4 = v * 4;
    let bestF = -1;
    let bestW = 0.38;
    for (let k = 0; k < 4; k++) {
      const owner = fingerBoneOwner[skinIndices[v4 + k]];
      if (owner >= 0 && skinWeights[v4 + k] > bestW) {
        bestW = skinWeights[v4 + k];
        bestF = owner;
      }
    }
    vertPrimaryFinger[v] = bestF;
  }
  const allowedHandBone = (v: number, b: number): boolean => {
    const fOwner = fingerBoneOwner[b];
    if (fOwner < 0) return true; // Forearm/Hand always compatible
    const vf = vertPrimaryFinger[v];
    return vf < 0 || vf === fOwner;
  };
  smoothMeshSkinWeights(geo, skinIndices, skinWeights, 4, 0.52, allowedHandBone);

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
      const clampFootSnap = (dy: number): number => Math.max(-0.0045 * s, Math.min(0.0045 * s, dy));
      if ((matA === 0 || matB === 0) && (matA === 1 || matB === 1) && Math.abs(y + 0.046 * s) < 0.025 * s) {
        return [x, y + clampFootSnap((-0.046 * s - y) * 0.5), z];
      }
      if ((matA === 0 || matB === 0) && (matA === 2 || matB === 2) && Math.abs(y - 0.058 * s) < 0.025 * s) {
        return [x, y + clampFootSnap((0.058 * s - y) * 0.5), z];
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

    // Physical ankle seam blend: EXACTLY 50% LowerLeg / 50% Foot at ly=0 (matches Body ankle),
    // dropping strictly to 0% leg below -ankleSpan so the shoe sole stays crisp and rigid.
    const ankleSpan = 0.048 * (0.8 + 0.2 * s);
    const wLeg = smoothstep(-ankleSpan, ankleSpan, ly);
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
export function createOrganicSculptedHeadGeometry(
  headRoundness = 1.0,
  layoutOverride?: ResolvedFaceLayout,
): THREE.BufferGeometry {
  const layout = layoutOverride ?? resolveFaceLayout(undefined, headRoundness);
  const roundFactor = layout.roundFactor;
  const rx = layout.head.rx;
  const ry = layout.head.ry;
  const rz = layout.head.rz;
  const earX = layout.ears.earX;
  const earSize = layout.ears.sizeScale;
  const jawW = layout.jaw.widthScale;
  const cheekFull = layout.cheeks.fullnessScale;
  const chinOffZ = layout.jaw.chinProjectionOffset;
  const nose = layout.nose;
  const eyeLeft = layout.eyes.socketLeftCenter;
  const eyeRight = layout.eyes.socketRightCenter;
  const eyeSockR = layout.eyes.socketRadii;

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
    const dCheekL = sdEllipsoid(
      x, y, z,
      -0.104 * roundFactor * layout.head.widthScale,
      0.108,
      0.102,
      0.09 * roundFactor * cheekFull,
      0.072 * cheekFull,
      0.084 * cheekFull,
    );
    const dCheekR = sdEllipsoid(
      x, y, z,
      0.104 * roundFactor * layout.head.widthScale,
      0.108,
      0.102,
      0.09 * roundFactor * cheekFull,
      0.072 * cheekFull,
      0.084 * cheekFull,
    );
    const dJawL = sdTaperedCapsule(
      x, y, z,
      -0.116 * roundFactor * jawW, 0.076, 0.024,
      -0.024 * jawW, 0.016, 0.102 + chinOffZ * 0.6,
      0.052, 0.054,
    );
    const dJawR = sdTaperedCapsule(
      x, y, z,
      0.116 * roundFactor * jawW, 0.076, 0.024,
      0.024 * jawW, 0.016, 0.102 + chinOffZ * 0.6,
      0.052, 0.054,
    );
    const dChin = sdEllipsoid(x, y, z, 0, 0.014, 0.098 + chinOffZ, 0.074, 0.058, 0.08);

    d = smin(d, dFace, 0.068);
    d = smin(d, Math.min(dCheekL, dCheekR), 0.052);
    d = smin(d, Math.min(dJawL, dJawR), 0.05);
    d = smin(d, dChin, 0.058);

    // Appealing rounded button-cartoon nose (smooth bridge into soft tip — no pointed beak!)
    const dNoseBridge = sdTaperedCapsule(
      x, y, z,
      nose.bridgeTop.x, nose.bridgeTop.y, nose.bridgeTop.z,
      nose.bridgeBottom.x, nose.bridgeBottom.y, nose.bridgeBottom.z,
      nose.bridgeTopRadius, nose.bridgeBottomRadius,
    );
    const dNoseTip = sdEllipsoid(
      x, y, z,
      nose.tipCenter.x, nose.tipCenter.y, nose.tipCenter.z,
      nose.tipRadii.x, nose.tipRadii.y, nose.tipRadii.z,
    );
    const dAlaL = sdEllipsoid(
      x, y, z,
      nose.alaRight.x, nose.alaRight.y, nose.alaRight.z,
      nose.alaRadii.x, nose.alaRadii.y, nose.alaRadii.z,
    );
    const dAlaR = sdEllipsoid(
      x, y, z,
      nose.alaLeft.x, nose.alaLeft.y, nose.alaLeft.z,
      nose.alaRadii.x, nose.alaRadii.y, nose.alaRadii.z,
    );
    const dNose = smin(smin(dNoseBridge, dNoseTip, 0.018), Math.min(dAlaL, dAlaR), 0.014);
    d = smin(d, dNose, 0.024);

    // Integrated sculpted Ears tilted subtly backward with crisp helix rim & recessed concha bowl
    for (const side of [-1, 1] as const) {
      const upper = side > 0 ? layout.ears.leftUpper : layout.ears.rightUpper;
      const lobe = side > 0 ? layout.ears.leftLobe : layout.ears.rightLobe;
      const dEarUpper = sdEllipsoid(
        x, y, z,
        upper.x, upper.y, upper.z,
        0.023 * earSize, 0.042 * earSize, 0.036 * earSize,
      );
      const dEarLobe = sdEllipsoid(
        x, y, z,
        lobe.x, lobe.y, lobe.z,
        0.019 * earSize, 0.028 * earSize, 0.026 * earSize,
      );
      const dEar = smin(dEarUpper, dEarLobe, 0.016);
      const dConcha = sdSphere(
        x, y, z,
        upper.x + side * 0.017 * earSize,
        (upper.y + lobe.y) * 0.5 + 0.005,
        upper.z + 0.022,
        0.022 * earSize,
      );
      const earCarved = ssub(dEar, dConcha, 0.009);
      d = smin(d, earCarved, 0.02);
    }

    // Smoothly carve orbital eye sockets from shared layout so eyeballs & eyelids seat naturally!
    const dSockL = sdEllipsoid(
      x, y, z,
      eyeRight.x, eyeRight.y, eyeRight.z,
      eyeSockR.x, eyeSockR.y, eyeSockR.z,
    );
    const dSockR = sdEllipsoid(
      x, y, z,
      eyeLeft.x, eyeLeft.y, eyeLeft.z,
      eyeSockR.x, eyeSockR.y, eyeSockR.z,
    );
    d = ssub(d, Math.min(dSockL, dSockR), 0.026);

    return d;
  };

  const boundsPadX = earX + 0.068 + Math.max(0, earSize - 1) * 0.04;
  const boundsPadZMax = Math.max(0.305, nose.tipCenter.z + nose.tipRadii.z + 0.06, 0.178 + chinOffZ + 0.08);
  const boundsPadYMax = Math.max(0.455, 0.194 + ry * 0.87 + 0.075);

  return extractSurfaceNetsMesh({
    boundsMin: [-boundsPadX, -0.105, -0.295],
    boundsMax: [boundsPadX, boundsPadYMax, boundsPadZMax],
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
