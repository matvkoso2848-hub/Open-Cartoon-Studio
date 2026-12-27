import * as THREE from 'three';
import {
  CharacterAppearance,
  CharacterFace,
  CharacterProportions,
  ModelMetadata,
  PrimitiveKind,
  Vec3,
  roundNum,
} from '../types/studio';
import {
  applyHumanoidAppearance,
  createRiggedSampleHumanoid,
  rebuildHumanoidHead,
} from './humanoidRig';

export { applyHumanoidAppearance, rebuildHumanoidHead };

/**
 * Recursively marks all descendant meshes with the owning scene object id
 * so raycasting any limb or child mesh selects the top-level studio object.
 */
export function tagHierarchyWithObjectId(root: THREE.Object3D, objectId: string): void {
  root.userData.studioObjectId = objectId;
  root.traverse((child) => {
    child.userData.studioObjectId = objectId;
  });
}

/**
 * Disposes all geometries, materials, and textures owned by an Object3D subtree.
 */
export function disposeObjectSubtree(root: THREE.Object3D): void {
  const seenGeometries = new Set<THREE.BufferGeometry>();
  const seenMaterials = new Set<THREE.Material>();
  const seenTextures = new Set<THREE.Texture>();

  root.traverse((node) => {
    if ((node as THREE.Mesh).isMesh || (node as THREE.LineSegments).isLineSegments) {
      const renderable = node as THREE.Mesh;
      if (renderable.geometry && !seenGeometries.has(renderable.geometry)) {
        seenGeometries.add(renderable.geometry);
        renderable.geometry.dispose();
      }
      const mats = Array.isArray(renderable.material)
        ? [...renderable.material]
        : renderable.material
          ? [renderable.material]
          : [];
      if (renderable.customDepthMaterial) {
        mats.push(renderable.customDepthMaterial);
      }
      for (const mat of mats) {
        if (seenMaterials.has(mat)) continue;
        seenMaterials.add(mat);
        for (const value of Object.values(mat)) {
          if (value instanceof THREE.Texture && !seenTextures.has(value)) {
            seenTextures.add(value);
            value.dispose();
          }
        }
        mat.dispose();
      }
    }
  });
}

/**
 * Computes geometry stats for any Object3D subtree (used for both GLTF imports
 * and procedural props/characters).
 */
export function computeObjectStats(root: THREE.Object3D): {
  meshCount: number;
  materialCount: number;
  vertexCount: number;
  triangleCount: number;
  bounds: Vec3;
} {
  root.updateMatrixWorld(true);
  const materials = new Set<THREE.Material>();
  let meshCount = 0;
  let vertexCount = 0;
  let triangleCount = 0;

  root.traverse((node) => {
    if ((node as THREE.Mesh).isMesh) {
      const mesh = node as THREE.Mesh;
      meshCount += 1;
      const geom = mesh.geometry;
      const posAttr = geom.attributes?.position;
      if (posAttr) {
        vertexCount += posAttr.count;
      }
      if (geom.index) {
        triangleCount += Math.floor(geom.index.count / 3);
      } else if (posAttr) {
        triangleCount += Math.floor(posAttr.count / 3);
      }
      if (Array.isArray(mesh.material)) {
        mesh.material.forEach((m) => materials.add(m));
      } else if (mesh.material) {
        materials.add(mesh.material);
      }
    }
  });

  const box = new THREE.Box3().setFromObject(root);
  const size = new THREE.Vector3();
  if (!box.isEmpty()) {
    box.getSize(size);
  }

  return {
    meshCount,
    materialCount: materials.size,
    vertexCount,
    triangleCount,
    bounds: {
      x: roundNum(size.x, 2),
      y: roundNum(size.y, 2),
      z: roundNum(size.z, 2),
    },
  };
}

export function buildProceduralMeta(root: THREE.Object3D, label: string): ModelMetadata {
  const stats = computeObjectStats(root);
  return {
    fileName: label,
    format: 'glb',
    fileSizeBytes: 0,
    meshCount: stats.meshCount,
    materialCount: stats.materialCount,
    vertexCount: stats.vertexCount,
    triangleCount: stats.triangleCount,
    bounds: stats.bounds,
    embeddedAnimations: [],
    assetGenerator: 'Open Cartoon Studio (Procedural)',
  };
}

/**
 * Generates a soft radial shadow disc texture for grounded studio contact.
 */
export function createContactShadowTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const gradient = ctx.createRadialGradient(
      size / 2,
      size / 2,
      size * 0.06,
      size / 2,
      size / 2,
      size * 0.5,
    );
    gradient.addColorStop(0, 'rgba(6, 8, 12, 0.52)');
    gradient.addColorStop(0.55, 'rgba(6, 8, 12, 0.22)');
    gradient.addColorStop(1, 'rgba(6, 8, 12, 0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, size, size);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/**
 * Generates a subtle matte studio stage surface texture with radial tonal depth
 * and faint drafting grid rules.
 */
export function createStudioFloorTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#242832';
    ctx.fillRect(0, 0, size, size);

    // Subtle micro-grain variation so the floor feels tactile under directional light
    for (let i = 0; i < 4200; i++) {
      const x = Math.random() * size;
      const y = Math.random() * size;
      const shade = Math.random() > 0.5 ? 255 : 0;
      ctx.fillStyle = `rgba(${shade}, ${shade}, ${shade}, 0.018)`;
      ctx.fillRect(x, y, 2, 2);
    }

    // Subtle tile seam
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.03)';
    ctx.lineWidth = 1;
    ctx.strokeRect(0.5, 0.5, size - 1, size - 1);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(16, 16);
  texture.anisotropy = maxAnisotropy;
  return texture;
}

/**
 * Builds the Sample Humanoid demonstration character using a real 20-bone
 * hierarchical THREE.Bone skeleton pivoted at bottom-center (y = 0).
 */
export function createSampleHumanoid(
  objectId: string,
  jacketColor = '#e07a3f',
  proportions?: CharacterProportions,
  appearance?: CharacterAppearance,
  face?: CharacterFace,
): THREE.Group {
  return createRiggedSampleHumanoid(objectId, jacketColor, proportions, appearance, face);
}

/**
 * Creates a clean procedural studio prop grounded at y = 0.
 */
export function createPrimitiveProp(
  objectId: string,
  kind: PrimitiveKind,
  color = '#5a7fa6',
): THREE.Group {
  const group = new THREE.Group();
  group.name =
    kind === 'box' ? 'Box' : kind === 'sphere' ? 'Sphere' : 'Cylinder';

  const material = new THREE.MeshStandardMaterial({
    color,
    roughness: kind === 'sphere' ? 0.36 : 0.62,
    metalness: kind === 'cylinder' ? 0.18 : 0.06,
  });
  material.name = 'ocs_primary_tint';

  let geometry: THREE.BufferGeometry;
  let yOffset = 0.5;
  if (kind === 'box') {
    geometry = new THREE.BoxGeometry(1, 1, 1);
    yOffset = 0.5;
  } else if (kind === 'sphere') {
    geometry = new THREE.SphereGeometry(0.55, 32, 24);
    yOffset = 0.55;
  } else {
    geometry = new THREE.CylinderGeometry(0.45, 0.45, 1.1, 28);
    yOffset = 0.55;
  }

  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.y = yOffset;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.name = `${group.name} Mesh`;
  group.add(mesh);

  tagHierarchyWithObjectId(group, objectId);
  return group;
}

/**
 * Updates the primary tint color on a procedural humanoid or primitive prop.
 */
export function applyObjectTint(root: THREE.Object3D, hexColor: string): void {
  root.traverse((child) => {
    if ((child as THREE.Mesh).isMesh) {
      const mesh = child as THREE.Mesh;
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const mat of mats) {
        if (mat instanceof THREE.MeshStandardMaterial && mat.name === 'ocs_primary_tint') {
          mat.color.set(hexColor);
          mat.needsUpdate = true;
        }
      }
    }
  });
}
