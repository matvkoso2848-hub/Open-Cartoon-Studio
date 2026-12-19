import * as THREE from 'three';
import { IKChainId, Vec3 } from '../types/studio';

export interface IKChainDefinition {
  id: IKChainId;
  label: string;
  upperBone: string;
  lowerBone: string;
  endBone: string;
  /** Default pole offset relative to character root local space */
  defaultPole: Vec3;
  /** Default resting target in character root local space (computed or seeded at rest) */
  defaultTarget: Vec3;
  /** Side sign for slight anatomical hints (-1 left, +1 right) */
  side: -1 | 1;
}

export const HUMANOID_IK_CHAINS: Record<IKChainId, IKChainDefinition> = {
  leftArm: {
    id: 'leftArm',
    label: 'Left Arm',
    upperBone: 'LeftUpperArm',
    lowerBone: 'LeftForearm',
    endBone: 'LeftHand',
    defaultPole: { x: -0.75, y: 1.1, z: -0.45 },
    defaultTarget: { x: -0.52, y: 0.78, z: 0.12 },
    side: -1,
  },
  rightArm: {
    id: 'rightArm',
    label: 'Right Arm',
    upperBone: 'RightUpperArm',
    lowerBone: 'RightForearm',
    endBone: 'RightHand',
    defaultPole: { x: 0.75, y: 1.1, z: -0.45 },
    defaultTarget: { x: 0.52, y: 0.78, z: 0.12 },
    side: 1,
  },
  leftLeg: {
    id: 'leftLeg',
    label: 'Left Leg',
    upperBone: 'LeftUpperLeg',
    lowerBone: 'LeftLowerLeg',
    endBone: 'LeftFoot',
    defaultPole: { x: -0.17, y: 0.45, z: 0.9 },
    defaultTarget: { x: -0.17, y: 0.08, z: 0.0 },
    side: -1,
  },
  rightLeg: {
    id: 'rightLeg',
    label: 'Right Leg',
    upperBone: 'RightUpperLeg',
    lowerBone: 'RightLowerLeg',
    endBone: 'RightFoot',
    defaultPole: { x: 0.17, y: 0.45, z: 0.9 },
    defaultTarget: { x: 0.17, y: 0.08, z: 0.0 },
    side: 1,
  },
};

function tagRecursive(node: THREE.Object3D, objectId: string): void {
  node.userData.studioObjectId = objectId;
  node.traverse((child) => {
    child.userData.studioObjectId = objectId;
  });
}

function addMesh(
  parent: THREE.Object3D,
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  name: string,
  position: [number, number, number],
  rotation?: [number, number, number],
  scale?: [number, number, number],
): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = name;
  mesh.position.set(position[0], position[1], position[2]);
  if (rotation) mesh.rotation.set(rotation[0], rotation[1], rotation[2]);
  if (scale) mesh.scale.set(scale[0], scale[1], scale[2]);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function makeBone(name: string, x: number, y: number, z: number): THREE.Bone {
  const bone = new THREE.Bone();
  bone.name = name;
  bone.position.set(x, y, z);
  return bone;
}

/**
 * Builds the Sample Humanoid character with a real 20-bone hierarchical THREE.Bone rig:
 *
 * Root
 *  └─ Hips
 *      ├─ Spine
 *      │   └─ Chest
 *      │       ├─ Neck -> Head
 *      │       ├─ LeftShoulder -> LeftUpperArm -> LeftForearm -> LeftHand
 *      │       └─ RightShoulder -> RightUpperArm -> RightForearm -> RightHand
 *      ├─ LeftUpperLeg -> LeftLowerLeg -> LeftFoot
 *      └─ RightUpperLeg -> RightLowerLeg -> RightFoot
 *
 * Meshes are parented directly to their owning THREE.Bone at exact joint pivots
 * so rotating or moving any bone drives the attached limb immediately without
 * requiring an external skinning bake.
 */
export function createRiggedSampleHumanoid(
  objectId: string,
  jacketColor = '#e07a3f',
): THREE.Group {
  const root = new THREE.Group();
  root.name = 'Sample Humanoid';

  // Calibrated PBR material palette with clear matte vs glossy roughness contrast
  const jacketMat = new THREE.MeshStandardMaterial({
    color: jacketColor,
    roughness: 0.72,
    metalness: 0.04,
  });
  jacketMat.name = 'ocs_primary_tint';

  const skinMat = new THREE.MeshStandardMaterial({
    color: '#f2c6a0',
    roughness: 0.56,
    metalness: 0.0,
  });

  const pantsMat = new THREE.MeshStandardMaterial({
    color: '#2e3a4e',
    roughness: 0.82,
    metalness: 0.02,
  });

  const beltMat = new THREE.MeshStandardMaterial({
    color: '#1e222b',
    roughness: 0.45,
    metalness: 0.15,
  });

  const buckleMat = new THREE.MeshStandardMaterial({
    color: '#e5b85c',
    roughness: 0.22,
    metalness: 0.9,
  });

  const hairMat = new THREE.MeshStandardMaterial({
    color: '#322925',
    roughness: 0.78,
    metalness: 0.05,
  });

  const shoeUpperMat = new THREE.MeshStandardMaterial({
    color: '#d9dfe9',
    roughness: 0.48,
    metalness: 0.08,
  });

  const shoeSoleMat = new THREE.MeshStandardMaterial({
    color: '#262b36',
    roughness: 0.85,
    metalness: 0.0,
  });

  const eyeWhiteMat = new THREE.MeshPhysicalMaterial({
    color: '#f8fafc',
    roughness: 0.12,
    metalness: 0.0,
    clearcoat: 0.9,
  });

  const pupilMat = new THREE.MeshStandardMaterial({
    color: '#1b2029',
    roughness: 0.1,
    metalness: 0.1,
  });

  const jointMat = new THREE.MeshStandardMaterial({
    color: '#465063',
    roughness: 0.42,
    metalness: 0.35,
  });

  // --- REAL HUMANOID BONE HIERARCHY (20 bones) ---
  const rootBone = makeBone('Root', 0, 0, 0);
  root.add(rootBone);

  const hips = makeBone('Hips', 0, 0.86, 0);
  rootBone.add(hips);

  const spine = makeBone('Spine', 0, 0.16, 0);
  hips.add(spine);

  const chest = makeBone('Chest', 0, 0.24, 0);
  spine.add(chest);

  const neck = makeBone('Neck', 0, 0.30, 0);
  chest.add(neck);

  const head = makeBone('Head', 0, 0.16, 0);
  neck.add(head);

  // Pelvis & belt geometry on Hips
  addMesh(
    hips,
    new THREE.CylinderGeometry(0.24, 0.22, 0.16, 20),
    pantsMat,
    'Pelvis Mesh',
    [0, 0, 0],
    undefined,
    [1.12, 1, 0.78],
  );
  addMesh(
    hips,
    new THREE.CylinderGeometry(0.248, 0.248, 0.055, 20),
    beltMat,
    'Belt',
    [0, 0.065, 0],
    undefined,
    [1.12, 1, 0.79],
  );
  addMesh(
    hips,
    new THREE.BoxGeometry(0.09, 0.065, 0.04),
    buckleMat,
    'Belt Buckle',
    [0, 0.065, 0.195],
  );

  // Lower torso bridge on Spine so bending forward/back looks solid
  addMesh(
    spine,
    new THREE.CylinderGeometry(0.225, 0.205, 0.24, 18),
    jacketMat,
    'Waist Jacket',
    [0, 0.09, 0],
    undefined,
    [1.08, 1, 0.76],
  );

  // Upper torso / jacket body on Chest
  addMesh(
    chest,
    new THREE.CapsuleGeometry(0.255, 0.26, 10, 22),
    jacketMat,
    'Jacket Body',
    [0, 0.02, 0],
    undefined,
    [1.14, 1, 0.76],
  );
  addMesh(
    chest,
    new THREE.TorusGeometry(0.145, 0.036, 10, 24),
    beltMat,
    'Collar',
    [0, 0.265, 0],
    [Math.PI / 2, 0, 0],
  );

  // Neck mesh on Neck bone
  addMesh(
    neck,
    new THREE.CylinderGeometry(0.078, 0.09, 0.16, 16),
    skinMat,
    'Neck Mesh',
    [0, 0.05, 0],
  );

  // Head & expressive face details on Head bone
  addMesh(
    head,
    new THREE.SphereGeometry(0.265, 28, 22),
    skinMat,
    'Cranium',
    [0, 0.12, 0],
    undefined,
    [1.04, 1.0, 0.98],
  );
  addMesh(
    head,
    new THREE.SphereGeometry(0.062, 12, 10),
    skinMat,
    'Left Ear',
    [-0.275, 0.11, -0.01],
    undefined,
    [0.55, 1.0, 0.85],
  );
  addMesh(
    head,
    new THREE.SphereGeometry(0.062, 12, 10),
    skinMat,
    'Right Ear',
    [0.275, 0.11, -0.01],
    undefined,
    [0.55, 1.0, 0.85],
  );
  addMesh(
    head,
    new THREE.SphereGeometry(0.042, 12, 10),
    skinMat,
    'Nose',
    [0, 0.095, 0.258],
    undefined,
    [0.9, 0.78, 1.15],
  );

  for (const side of [-1, 1] as const) {
    const label = side < 0 ? 'Left' : 'Right';
    addMesh(
      head,
      new THREE.SphereGeometry(0.056, 16, 12),
      eyeWhiteMat,
      `${label} Eye`,
      [side * 0.095, 0.155, 0.228],
      undefined,
      [0.95, 1.12, 0.55],
    );
    addMesh(
      head,
      new THREE.SphereGeometry(0.028, 12, 10),
      pupilMat,
      `${label} Pupil`,
      [side * 0.095, 0.152, 0.252],
      undefined,
      [1, 1.08, 0.55],
    );
    addMesh(
      head,
      new THREE.CapsuleGeometry(0.016, 0.072, 6, 8),
      hairMat,
      `${label} Eyebrow`,
      [side * 0.098, 0.245, 0.228],
      [0, 0, Math.PI / 2 - side * 0.12],
    );
  }

  const smileCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.075, 0.032, 0.236),
    new THREE.Vector3(0, 0.012, 0.252),
    new THREE.Vector3(0.075, 0.032, 0.236),
  ]);
  addMesh(head, new THREE.TubeGeometry(smileCurve, 14, 0.011, 8, false), hairMat, 'Mouth', [0, 0, 0]);
  addMesh(
    head,
    new THREE.SphereGeometry(0.278, 24, 16, 0, Math.PI * 2, 0, Math.PI * 0.54),
    hairMat,
    'Hair Cap',
    [0, 0.145, -0.025],
    [-0.18, 0, 0],
    [1.04, 0.98, 1.02],
  );
  addMesh(
    head,
    new THREE.ConeGeometry(0.095, 0.18, 12),
    hairMat,
    'Hair Tuft',
    [0.05, 0.42, 0.08],
    [0.32, 0, -0.22],
  );

  // --- ARMS (LeftShoulder -> LeftUpperArm -> LeftForearm -> LeftHand, and Right) ---
  const buildArm = (side: -1 | 1) => {
    const label = side < 0 ? 'Left' : 'Right';
    const shoulder = makeBone(`${label}Shoulder`, side * 0.20, 0.18, 0);
    chest.add(shoulder);

    const upperArm = makeBone(`${label}UpperArm`, side * 0.18, -0.01, 0);
    // Natural relaxed A-pose
    upperArm.rotation.z = side * 0.14;
    shoulder.add(upperArm);

    addMesh(
      upperArm,
      new THREE.SphereGeometry(0.108, 16, 12),
      jacketMat,
      `${label} Shoulder Cap`,
      [0, 0, 0],
    );
    addMesh(
      upperArm,
      new THREE.CapsuleGeometry(0.082, 0.22, 8, 14),
      jacketMat,
      `${label} Upper Arm Mesh`,
      [0, -0.17, 0],
    );

    const forearm = makeBone(`${label}Forearm`, 0, -0.34, 0);
    upperArm.add(forearm);

    addMesh(
      forearm,
      new THREE.SphereGeometry(0.075, 14, 10),
      jointMat,
      `${label} Elbow`,
      [0, 0, 0],
    );
    addMesh(
      forearm,
      new THREE.CapsuleGeometry(0.072, 0.21, 8, 14),
      jacketMat,
      `${label} Forearm Mesh`,
      [0, -0.16, 0],
    );
    addMesh(
      forearm,
      new THREE.CylinderGeometry(0.068, 0.062, 0.05, 14),
      shoeUpperMat,
      `${label} Cuff`,
      [0, -0.295, 0],
    );

    const hand = makeBone(`${label}Hand`, 0, -0.36, 0);
    forearm.add(hand);

    addMesh(
      hand,
      new THREE.SphereGeometry(0.082, 16, 12),
      skinMat,
      `${label} Hand Mesh`,
      [0, -0.02, 0],
      undefined,
      [0.92, 1.12, 0.78],
    );
  };

  buildArm(-1);
  buildArm(1);

  // --- LEGS (LeftUpperLeg -> LeftLowerLeg -> LeftFoot, and Right) ---
  const buildLeg = (side: -1 | 1) => {
    const label = side < 0 ? 'Left' : 'Right';
    const upperLeg = makeBone(`${label}UpperLeg`, side * 0.17, -0.04, 0);
    hips.add(upperLeg);

    addMesh(
      upperLeg,
      new THREE.SphereGeometry(0.115, 16, 12),
      jointMat,
      `${label} Hip Joint`,
      [0, 0, 0],
    );
    addMesh(
      upperLeg,
      new THREE.CapsuleGeometry(0.105, 0.28, 8, 16),
      pantsMat,
      `${label} Thigh Mesh`,
      [0, -0.21, 0],
    );

    const lowerLeg = makeBone(`${label}LowerLeg`, 0, -0.41, 0);
    upperLeg.add(lowerLeg);

    addMesh(
      lowerLeg,
      new THREE.SphereGeometry(0.098, 14, 10),
      jointMat,
      `${label} Knee Joint`,
      [0, 0, 0],
    );
    addMesh(
      lowerLeg,
      new THREE.CapsuleGeometry(0.092, 0.24, 8, 16),
      pantsMat,
      `${label} Shin Mesh`,
      [0, -0.17, 0],
    );

    const foot = makeBone(`${label}Foot`, 0, -0.33, 0);
    lowerLeg.add(foot);

    // Sneaker sole sits flush at world y = 0 (0.86 - 0.04 - 0.41 - 0.33 - 0.05 - 0.03 = 0.00)
    addMesh(
      foot,
      new THREE.BoxGeometry(0.19, 0.06, 0.34),
      shoeSoleMat,
      `${label} Sole`,
      [0, -0.05, 0.055],
    );
    addMesh(
      foot,
      new THREE.CapsuleGeometry(0.092, 0.14, 8, 16),
      shoeUpperMat,
      `${label} Shoe`,
      [0, 0.025, 0.045],
      [Math.PI / 2, 0, 0],
      [1, 1, 0.72],
    );
  };

  buildLeg(-1);
  buildLeg(1);

  // Precisely seat the character on floor y = 0 by shifting Hips rather than Root
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  if (!box.isEmpty() && Math.abs(box.min.y) > 0.0005) {
    hips.position.y -= box.min.y;
    root.updateMatrixWorld(true);
  }

  tagRecursive(root, objectId);
  return root;
}
