import * as THREE from 'three';
import { BoneInfo, RigInfo, roundNum } from '../types/studio';
import { detectFacialMorphSummary, inspectMorphTargets } from './facialRig';
import { isFingerBoneName } from './handGestures';

const RAD_TO_DEG = 180 / Math.PI;

export interface BoneRestPose {
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  rotation: THREE.Euler;
}

export interface InspectedRig {
  info: RigInfo;
  boneMap: Map<string, THREE.Bone>;
  restPoseMap: Map<string, BoneRestPose>;
  parentMap: Map<string, string | null>;
  childrenMap: Map<string, string[]>;
}

interface BoneOverlayLink {
  parentBone: THREE.Bone;
  childBone: THREE.Bone;
  parentName: string;
  childName: string;
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
}

interface BoneOverlayJoint {
  bone: THREE.Bone;
  name: string;
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  baseScale: number;
}

export interface BoneOverlayHandle {
  group: THREE.Group;
  jointMeshes: THREE.Mesh[];
  update: () => void;
  setHighlight: (selectedBoneName: string | null) => void;
  dispose: () => void;
}

const COLOR_DEFAULT_JOINT = new THREE.Color('#dbeafe');
const COLOR_DEFAULT_LINK = new THREE.Color('#94a3b8');
const COLOR_SELECTED = new THREE.Color('#f59e0b');
const COLOR_RELATED = new THREE.Color('#38bdf8');

// Zero-GC scratch objects reused during overlay matrix updates
const _upAxis = new THREE.Vector3(0, 1, 0);
const _pA = new THREE.Vector3();
const _pB = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _invRoot = new THREE.Matrix4();
const _quat = new THREE.Quaternion();

const TRANSLATABLE_NAME_HINT = /^(root|hips|pelvis|armature|skeleton)$/i;

/**
 * Normalizes a unique readable key for each THREE.Bone in a rig.
 */
function assignUniqueBoneNames(bones: THREE.Bone[]): void {
  const used = new Set<string>();
  for (let i = 0; i < bones.length; i++) {
    const bone = bones[i];
    const base = (bone.name && bone.name.trim()) || `Bone_${i + 1}`;
    if (!used.has(base)) {
      bone.name = base;
      used.add(base);
    } else {
      let suffix = 2;
      while (used.has(`${base}_${suffix}`)) suffix += 1;
      bone.name = `${base}_${suffix}`;
      used.add(bone.name);
    }
  }
}

/**
 * Inspects any Object3D hierarchy (procedural humanoid or imported GLB/GLTF)
 * and extracts its real THREE.Bone skeleton if present.
 * Returns null when no bones exist (e.g. static props or unrigged models).
 */
export function inspectSkeleton(
  root: THREE.Object3D,
  kind: RigInfo['kind'],
): InspectedRig | null {
  const discovered = new Set<THREE.Bone>();
  let hasSkinning = false;

  root.traverse((node) => {
    if ((node as THREE.Bone).isBone) {
      discovered.add(node as THREE.Bone);
    }
    const skinned = node as THREE.SkinnedMesh;
    if (skinned.isSkinnedMesh) {
      hasSkinning = true;
      if (skinned.skeleton?.bones) {
        for (const bone of skinned.skeleton.bones) {
          if (bone && (bone as THREE.Bone).isBone) {
            discovered.add(bone);
          }
        }
      }
    }
  });

  if (discovered.size === 0) {
    return null;
  }

  // Ensure bone names are unique before building lookup maps
  const allBones = Array.from(discovered);
  assignUniqueBoneNames(allBones);

  const boneMap = new Map<string, THREE.Bone>();
  const restPoseMap = new Map<string, BoneRestPose>();
  const parentMap = new Map<string, string | null>();
  const childrenMap = new Map<string, string[]>();

  for (const bone of allBones) {
    boneMap.set(bone.name, bone);
    childrenMap.set(bone.name, []);
    restPoseMap.set(bone.name, {
      position: bone.position.clone(),
      quaternion: bone.quaternion.clone(),
      rotation: bone.rotation.clone(),
    });
  }

  const rootBones: THREE.Bone[] = [];
  for (const bone of allBones) {
    let parentBone: THREE.Bone | null = null;
    let cursor: THREE.Object3D | null = bone.parent;
    while (cursor) {
      if ((cursor as THREE.Bone).isBone && discovered.has(cursor as THREE.Bone)) {
        parentBone = cursor as THREE.Bone;
        break;
      }
      cursor = cursor.parent;
    }

    if (parentBone) {
      parentMap.set(bone.name, parentBone.name);
      childrenMap.get(parentBone.name)!.push(bone.name);
    } else {
      parentMap.set(bone.name, null);
      rootBones.push(bone);
    }
  }

  // Build DFS-ordered BoneInfo list so the UI renders a clean tree directly
  const bonesInfo: BoneInfo[] = [];
  const visited = new Set<string>();

  const walk = (bone: THREE.Bone, depth: number) => {
    if (visited.has(bone.name)) return;
    visited.add(bone.name);

    const parentName = parentMap.get(bone.name) ?? null;
    const children = childrenMap.get(bone.name) ?? [];
    const canTranslate =
      parentName === null ||
      TRANSLATABLE_NAME_HINT.test(bone.name) ||
      (kind === 'humanoid_procedural' && (bone.name === 'Root' || bone.name === 'Hips'));

    bonesInfo.push({
      name: bone.name,
      parentName,
      depth,
      canTranslate,
      restPosition: {
        x: roundNum(bone.position.x, 4),
        y: roundNum(bone.position.y, 4),
        z: roundNum(bone.position.z, 4),
      },
      restRotation: {
        x: roundNum(bone.rotation.x * RAD_TO_DEG, 2),
        y: roundNum(bone.rotation.y * RAD_TO_DEG, 2),
        z: roundNum(bone.rotation.z * RAD_TO_DEG, 2),
      },
      childCount: children.length,
    });

    for (const childName of children) {
      const childBone = boneMap.get(childName);
      if (childBone) walk(childBone, depth + 1);
    }
  };

  for (const rb of rootBones) {
    walk(rb, 0);
  }
  // Safety pass for any disconnected bones
  for (const b of allBones) {
    if (!visited.has(b.name)) walk(b, 0);
  }

  const fingerBoneCount = bonesInfo.filter((b) => isFingerBoneName(b.name)).length;
  const morphTargets = inspectMorphTargets(root);
  const facialMorphSummary =
    morphTargets.length > 0 ? detectFacialMorphSummary(morphTargets) : undefined;

  return {
    info: {
      kind,
      boneCount: bonesInfo.length,
      bones: bonesInfo,
      hasSkinning,
      fingerBoneCount,
      ...(morphTargets.length > 0 ? { morphTargets, facialMorphSummary } : {}),
    },
    boneMap,
    restPoseMap,
    parentMap,
    childrenMap,
  };
}

/**
 * Builds an interactive X-ray 3D skeleton overlay rendered in the object's root space.
 * Features clickable joint spheres (friendly for Android touchscreens) and tapered
 * bone links pointing from each parent joint toward its children.
 */
export function createBoneOverlay(
  objectId: string,
  objectRoot: THREE.Object3D,
  rig: InspectedRig,
): BoneOverlayHandle {
  objectRoot.updateMatrixWorld(true);
  const group = new THREE.Group();
  group.name = `${objectRoot.name || 'Character'} Skeleton Overlay`;
  group.userData.isSkeletonOverlay = true;
  group.userData.studioObjectId = objectId;

  // Estimate visual scale from character bounds so GLTF rigs of any size get readable bones
  const box = new THREE.Box3().setFromObject(objectRoot);
  const size = new THREE.Vector3();
  if (!box.isEmpty()) {
    box.getSize(size);
  }
  const refHeight = Math.max(0.5, size.y || 1.8);
  const jointRadius = Math.max(0.018, Math.min(0.045, refHeight * 0.02));
  const linkRadius = jointRadius * 0.72;

  const jointGeometry = new THREE.SphereGeometry(jointRadius, 12, 10);
  // Tapered octahedral bone shape pointing along +Y from origin (0..1)
  const linkGeometry = new THREE.ConeGeometry(linkRadius, 1, 4, 1);
  linkGeometry.translate(0, 0.5, 0);

  const joints: BoneOverlayJoint[] = [];
  const jointMeshes: THREE.Mesh[] = [];
  const links: BoneOverlayLink[] = [];

  for (const info of rig.info.bones) {
    const bone = rig.boneMap.get(info.name);
    if (!bone) continue;

    const jointMat = new THREE.MeshBasicMaterial({
      color: COLOR_DEFAULT_JOINT.clone(),
      depthTest: false,
      depthWrite: false,
      transparent: true,
      opacity: 0.92,
    });

    const isKeyJoint = info.canTranslate || info.parentName === null;
    const isFinger = isFingerBoneName(info.name);
    const baseScale = isKeyJoint ? 1.25 : isFinger ? 0.52 : 1.0;

    const jointMesh = new THREE.Mesh(jointGeometry, jointMat);
    jointMesh.name = `BoneJoint_${info.name}`;
    jointMesh.renderOrder = 1000;
    jointMesh.scale.setScalar(baseScale);
    jointMesh.userData.studioObjectId = objectId;
    jointMesh.userData.studioBoneName = info.name;
    jointMesh.userData.isBoneOverlayMesh = true;
    jointMesh.frustumCulled = false;

    group.add(jointMesh);
    jointMeshes.push(jointMesh);
    joints.push({
      bone,
      name: info.name,
      mesh: jointMesh,
      material: jointMat,
      baseScale,
    });

    if (info.parentName) {
      const parentBone = rig.boneMap.get(info.parentName);
      if (parentBone) {
        const linkMat = new THREE.MeshBasicMaterial({
          color: COLOR_DEFAULT_LINK.clone(),
          depthTest: false,
          depthWrite: false,
          transparent: true,
          opacity: 0.55,
          wireframe: false,
        });
        const linkMesh = new THREE.Mesh(linkGeometry, linkMat);
        linkMesh.name = `BoneLink_${info.parentName}_${info.name}`;
        linkMesh.renderOrder = 999;
        linkMesh.frustumCulled = false;
        // Also let tapping a bone link select the parent bone it drives
        linkMesh.userData.studioObjectId = objectId;
        linkMesh.userData.studioBoneName = info.parentName;
        linkMesh.userData.isBoneOverlayMesh = true;

        group.add(linkMesh);
        jointMeshes.push(linkMesh);
        links.push({
          parentBone,
          childBone: bone,
          parentName: info.parentName,
          childName: info.name,
          mesh: linkMesh,
          material: linkMat,
        });
      }
    }
  }

  let activeSelected: string | null = null;

  const setHighlight = (selectedBoneName: string | null) => {
    activeSelected = selectedBoneName;
    const parentOfSelected = selectedBoneName
      ? rig.parentMap.get(selectedBoneName) ?? null
      : null;
    const childrenOfSelected = selectedBoneName
      ? new Set(rig.childrenMap.get(selectedBoneName) ?? [])
      : null;

    for (const j of joints) {
      if (selectedBoneName && j.name === selectedBoneName) {
        j.material.color.copy(COLOR_SELECTED);
        j.material.opacity = 1;
        j.mesh.scale.setScalar(j.baseScale * 1.48);
        j.mesh.renderOrder = 1002;
      } else if (
        selectedBoneName &&
        (j.name === parentOfSelected || childrenOfSelected?.has(j.name))
      ) {
        j.material.color.copy(COLOR_RELATED);
        j.material.opacity = 0.96;
        j.mesh.scale.setScalar(j.baseScale * 1.15);
        j.mesh.renderOrder = 1001;
      } else {
        j.material.color.copy(COLOR_DEFAULT_JOINT);
        j.material.opacity = selectedBoneName ? 0.58 : 0.9;
        j.mesh.scale.setScalar(j.baseScale);
        j.mesh.renderOrder = 1000;
      }
    }

    for (const l of links) {
      if (selectedBoneName && l.parentName === selectedBoneName) {
        l.material.color.copy(COLOR_SELECTED);
        l.material.opacity = 0.9;
        l.mesh.renderOrder = 1001;
      } else if (
        selectedBoneName &&
        (l.childName === selectedBoneName || l.parentName === parentOfSelected)
      ) {
        l.material.color.copy(COLOR_RELATED);
        l.material.opacity = 0.72;
        l.mesh.renderOrder = 1000;
      } else {
        l.material.color.copy(COLOR_DEFAULT_LINK);
        l.material.opacity = selectedBoneName ? 0.32 : 0.56;
        l.mesh.renderOrder = 999;
      }
    }
  };

  const update = () => {
    if (!group.visible) return;
    objectRoot.updateMatrixWorld(true);
    _invRoot.copy(objectRoot.matrixWorld).invert();

    for (const j of joints) {
      j.bone.getWorldPosition(_pA).applyMatrix4(_invRoot);
      j.mesh.position.copy(_pA);
    }

    for (const l of links) {
      l.parentBone.getWorldPosition(_pA).applyMatrix4(_invRoot);
      l.childBone.getWorldPosition(_pB).applyMatrix4(_invRoot);
      _dir.subVectors(_pB, _pA);
      const length = _dir.length();
      if (length < 0.004) {
        l.mesh.visible = false;
        continue;
      }
      l.mesh.visible = true;
      l.mesh.position.copy(_pA);
      _dir.divideScalar(length);
      _quat.setFromUnitVectors(_upAxis, _dir);
      l.mesh.quaternion.copy(_quat);
      const thickness = Math.max(0.45, Math.min(1.5, length * 3.2));
      const highlightBoost = activeSelected === l.parentName ? 1.25 : 1.0;
      l.mesh.scale.set(thickness * highlightBoost, length, thickness * highlightBoost);
    }
  };

  const dispose = () => {
    jointGeometry.dispose();
    linkGeometry.dispose();
    for (const j of joints) {
      j.material.dispose();
    }
    for (const l of links) {
      l.material.dispose();
    }
    group.removeFromParent();
  };

  update();
  setHighlight(null);

  return {
    group,
    jointMeshes,
    update,
    setHighlight,
    dispose,
  };
}

export interface AnatomyDiagnosticReport {
  convention: {
    up: [number, number, number];
    forward: [number, number, number];
    backward: [number, number, number];
    anatomicalLeft: [number, number, number];
    anatomicalRight: [number, number, number];
  };
  boneWorldPositions: Record<string, { x: number; y: number; z: number }>;
  sideChecks: {
    leftShoulderXPositive: boolean | null;
    rightShoulderXNegative: boolean | null;
    leftHandXPositive: boolean | null;
    rightHandXNegative: boolean | null;
    leftFootXPositive: boolean | null;
    rightFootXNegative: boolean | null;
    allValid: boolean;
  };
}

export interface CoordinateDiagnosticHandle {
  group: THREE.Group;
  update: () => void;
  dispose: () => void;
}

const DIAGNOSTIC_BONE_NAMES = [
  'Head',
  'Chest',
  'Hips',
  'LeftShoulder',
  'RightShoulder',
  'LeftHand',
  'RightHand',
  'LeftFoot',
  'RightFoot',
];

function drawLabelSprite(
  canvas: HTMLCanvasElement,
  text: string,
  accentHex: string,
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = 'rgba(15, 19, 27, 0.86)';
  ctx.strokeStyle = accentHex;
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.roundRect(4, 4, w - 8, h - 8, 12);
  ctx.fill();
  ctx.stroke();

  ctx.font = 'bold 26px monospace';
  ctx.fillStyle = accentHex;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, w * 0.5, h * 0.5);
}

/**
 * Returns a structured report verifying that anatomical Left/Right bones sit on
 * the correct local side (+X = Left, -X = Right, +Z = Front, +Y = Up).
 */
export function getAnatomyDiagnosticReport(
  objectRoot: THREE.Object3D,
  rig: InspectedRig,
): AnatomyDiagnosticReport {
  objectRoot.updateMatrixWorld(true);
  const invRoot = objectRoot.matrixWorld.clone().invert();
  const tmp = new THREE.Vector3();
  const positions: Record<string, { x: number; y: number; z: number }> = {};
  const localX: Record<string, number> = {};

  for (const name of DIAGNOSTIC_BONE_NAMES) {
    const bone = rig.boneMap.get(name);
    if (!bone) continue;
    bone.getWorldPosition(tmp);
    positions[name] = {
      x: roundNum(tmp.x, 3),
      y: roundNum(tmp.y, 3),
      z: roundNum(tmp.z, 3),
    };
    tmp.applyMatrix4(invRoot);
    localX[name] = tmp.x;
  }

  const leftShoulderXPositive = 'LeftShoulder' in localX ? localX.LeftShoulder > 0 : null;
  const rightShoulderXNegative = 'RightShoulder' in localX ? localX.RightShoulder < 0 : null;
  const leftHandXPositive = 'LeftHand' in localX ? localX.LeftHand > 0 : null;
  const rightHandXNegative = 'RightHand' in localX ? localX.RightHand < 0 : null;
  const leftFootXPositive = 'LeftFoot' in localX ? localX.LeftFoot > 0 : null;
  const rightFootXNegative = 'RightFoot' in localX ? localX.RightFoot < 0 : null;

  const checks = [
    leftShoulderXPositive,
    rightShoulderXNegative,
    leftHandXPositive,
    rightHandXNegative,
    leftFootXPositive,
    rightFootXNegative,
  ].filter((c): c is boolean => c !== null);

  return {
    convention: {
      up: [0, 1, 0],
      forward: [0, 0, 1],
      backward: [0, 0, -1],
      anatomicalLeft: [1, 0, 0],
      anatomicalRight: [-1, 0, 0],
    },
    boneWorldPositions: positions,
    sideChecks: {
      leftShoulderXPositive,
      rightShoulderXNegative,
      leftHandXPositive,
      rightHandXNegative,
      leftFootXPositive,
      rightFootXNegative,
      allValid: checks.length > 0 && checks.every(Boolean),
    },
  };
}

/**
 * Builds a toggleable 3D coordinate & anatomy diagnostic overlay anchored to `objectRoot`:
 *  - Forward (+Z) cyan arrow
 *  - Backward (-Z) purple arrow
 *  - Anatomical Left (+X) green arrow
 *  - Anatomical Right (-X) red arrow
 *  - Up (+Y) amber arrow
 *  - Live bone name + world coordinate sprites for key anatomical joints
 */
export function createCoordinateDiagnosticOverlay(
  objectId: string,
  objectRoot: THREE.Object3D,
  rig: InspectedRig,
): CoordinateDiagnosticHandle {
  const group = new THREE.Group();
  group.name = `${objectRoot.name || 'Character'} Coordinate Diagnostic`;
  group.userData.isCoordinateDiagnostic = true;
  group.userData.studioObjectId = objectId;

  const origin = new THREE.Vector3(0, 0.04, 0);
  const axisSpecs: Array<{ dir: THREE.Vector3; len: number; color: number; hex: string; label: string }> = [
    { dir: new THREE.Vector3(0, 0, 1), len: 0.72, color: 0x38bdf8, hex: '#38bdf8', label: 'FWD +Z' },
    { dir: new THREE.Vector3(0, 0, -1), len: 0.56, color: 0xa78bfa, hex: '#a78bfa', label: 'BACK -Z' },
    { dir: new THREE.Vector3(1, 0, 0), len: 0.68, color: 0x4ade80, hex: '#4ade80', label: 'LEFT +X' },
    { dir: new THREE.Vector3(-1, 0, 0), len: 0.68, color: 0xf87171, hex: '#f87171', label: 'RIGHT -X' },
    { dir: new THREE.Vector3(0, 1, 0), len: 0.68, color: 0xfbbf24, hex: '#fbbf24', label: 'UP +Y' },
  ];

  const textures: THREE.CanvasTexture[] = [];
  const materials: THREE.SpriteMaterial[] = [];
  const arrows: THREE.ArrowHelper[] = [];

  for (const spec of axisSpecs) {
    const arrow = new THREE.ArrowHelper(spec.dir, origin, spec.len, spec.color, 0.12, 0.075);
    arrow.renderOrder = 1090;
    arrow.traverse((child) => {
      const m = (child as THREE.Mesh | THREE.Line).material as THREE.Material | undefined;
      if (m) {
        m.depthTest = false;
        m.depthWrite = false;
        m.transparent = true;
      }
      child.renderOrder = 1090;
    });
    group.add(arrow);
    arrows.push(arrow);

    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 64;
    drawLabelSprite(canvas, spec.label, spec.hex);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.SpriteMaterial({
      map: tex,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    const sprite = new THREE.Sprite(mat);
    sprite.position.copy(origin).addScaledVector(spec.dir, spec.len + 0.11);
    sprite.scale.set(0.36, 0.09, 1);
    sprite.renderOrder = 1100;
    group.add(sprite);
    textures.push(tex);
    materials.push(mat);
  }

  interface BoneLabelEntry {
    bone: THREE.Bone;
    name: string;
    hex: string;
    canvas: HTMLCanvasElement;
    tex: THREE.CanvasTexture;
    sprite: THREE.Sprite;
    lastText: string;
  }

  const boneLabels: BoneLabelEntry[] = [];
  for (const name of DIAGNOSTIC_BONE_NAMES) {
    const bone = rig.boneMap.get(name);
    if (!bone) continue;
    const hex = name.startsWith('Left')
      ? '#4ade80'
      : name.startsWith('Right')
        ? '#f87171'
        : '#fbbf24';
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 64;
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.SpriteMaterial({
      map: tex,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    const sprite = new THREE.Sprite(mat);
    sprite.scale.set(0.56, 0.07, 1);
    sprite.renderOrder = 1105;
    group.add(sprite);
    textures.push(tex);
    materials.push(mat);
    boneLabels.push({ bone, name, hex, canvas, tex, sprite, lastText: '' });
  }

  const worldPos = new THREE.Vector3();
  const localPos = new THREE.Vector3();
  const invRoot = new THREE.Matrix4();

  const update = () => {
    if (!group.visible) return;
    objectRoot.updateMatrixWorld(true);
    invRoot.copy(objectRoot.matrixWorld).invert();
    for (const entry of boneLabels) {
      entry.bone.getWorldPosition(worldPos);
      localPos.copy(worldPos).applyMatrix4(invRoot);
      const yOffset = entry.name === 'Head' ? 0.24 : entry.name.endsWith('Shoulder') ? 0.1 : 0.0;
      entry.sprite.position.set(localPos.x, localPos.y + yOffset, localPos.z + 0.08);
      const text = `${entry.name} (${worldPos.x.toFixed(2)},${worldPos.y.toFixed(2)},${worldPos.z.toFixed(2)})`;
      if (text !== entry.lastText) {
        drawLabelSprite(entry.canvas, text, entry.hex);
        entry.tex.needsUpdate = true;
        entry.lastText = text;
      }
    }
  };

  const dispose = () => {
    for (const a of arrows) {
      a.dispose();
    }
    for (const t of textures) t.dispose();
    for (const m of materials) m.dispose();
    group.removeFromParent();
  };

  return { group, update, dispose };
}
