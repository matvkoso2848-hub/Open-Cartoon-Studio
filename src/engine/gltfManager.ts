import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { ModelMetadata } from '../types/studio';
import { computeObjectStats, tagHierarchyWithObjectId } from './proceduralAssets';
import { inspectSkeleton } from './rigInspector';

export interface LoadedGltfAsset {
  root: THREE.Group;
  clips: THREE.AnimationClip[];
  meta: ModelMetadata;
}

/**
 * Parses a GLB or self-contained GLTF ArrayBuffer via Three.js GLTFLoader.
 * Centers X/Z, grounds bottom at y = 0, enables shadows on all meshes,
 * and auto-normalizes extreme model scales so the imported model is immediately
 * usable inside the studio viewport.
 */
export async function parseGltfBuffer(
  buffer: ArrayBuffer,
  fileName: string,
  objectId: string,
): Promise<LoadedGltfAsset> {
  const isJsonGltf = fileName.toLowerCase().endsWith('.gltf');
  if (isJsonGltf) {
    let gltfJson: {
      buffers?: Array<{ uri?: string }>;
      images?: Array<{ uri?: string }>;
    };
    try {
      const text = new TextDecoder('utf-8').decode(buffer);
      gltfJson = JSON.parse(text);
    } catch {
      throw new Error('The .gltf file is not valid JSON. Export it as .glb or embedded .gltf.');
    }

    const isExternalUri = (uri?: string) =>
      typeof uri === 'string' &&
      uri.length > 0 &&
      !uri.startsWith('data:') &&
      !uri.startsWith('blob:');

    const externalBuf = gltfJson.buffers?.find((b) => isExternalUri(b.uri));
    if (externalBuf?.uri) {
      throw new Error(
        `This .gltf file references external binary "${externalBuf.uri}". Please re-export as a single .glb or embedded .gltf file.`,
      );
    }
    const externalImg = gltfJson.images?.find((img) => isExternalUri(img.uri));
    if (externalImg?.uri) {
      throw new Error(
        `This .gltf file references external texture "${externalImg.uri}". Please pack textures and export as .glb or embedded .gltf.`,
      );
    }
  }

  const loader = new GLTFLoader();

  const gltf = await new Promise<GLTF>((resolve, reject) => {
    loader.parse(
      buffer.slice(0),
      '',
      (result) => resolve(result),
      (err) =>
        reject(
          err instanceof Error
            ? err
            : new Error('Unable to parse GLB/GLTF file. Make sure embedded buffers are valid.'),
        ),
    );
  });

  const wrapper = new THREE.Group();
  wrapper.name = fileName.replace(/\.(glb|gltf)$/i, '') || 'Imported Model';

  const modelScene = gltf.scene || gltf.scenes[0];
  if (!modelScene) {
    throw new Error('The imported GLB/GLTF file contains no scene data.');
  }

  modelScene.traverse((node) => {
    if ((node as THREE.Mesh).isMesh) {
      const mesh = node as THREE.Mesh;
      mesh.castShadow = true;
      mesh.receiveShadow = true;

      // Ensure proper double-sided lighting safety is not overly dark on open meshes
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats) {
        if (m instanceof THREE.MeshStandardMaterial) {
          m.envMapIntensity = 0.85;
        }
      }
    }
  });

  wrapper.add(modelScene);
  wrapper.updateMatrixWorld(true);

  // Measure bounds and normalize extreme sizes while grounding at y = 0
  const box = new THREE.Box3().setFromObject(modelScene);
  if (!box.isEmpty()) {
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);

    const maxDim = Math.max(size.x, size.y, size.z);
    let scaleFactor = 1;
    if (maxDim > 8) {
      scaleFactor = 2.4 / maxDim;
    } else if (maxDim > 0 && maxDim < 0.25) {
      scaleFactor = 1.6 / maxDim;
    }

    if (scaleFactor !== 1) {
      modelScene.scale.multiplyScalar(scaleFactor);
      modelScene.updateMatrixWorld(true);
      box.setFromObject(modelScene);
      box.getCenter(center);
    }

    // Center horizontally and rest bottom flush on ground plane y = 0
    modelScene.position.x -= center.x;
    modelScene.position.z -= center.z;
    modelScene.position.y -= box.min.y;
  }

  wrapper.updateMatrixWorld(true);
  tagHierarchyWithObjectId(wrapper, objectId);

  const stats = computeObjectStats(wrapper);
  const inspectedRig = inspectSkeleton(wrapper, 'gltf_skeleton');
  const ext = fileName.toLowerCase().endsWith('.gltf') ? 'gltf' : 'glb';
  const assetInfo = (gltf.asset ?? {}) as { generator?: string };

  const clips = gltf.animations ?? [];
  const meta: ModelMetadata = {
    fileName,
    format: ext,
    fileSizeBytes: buffer.byteLength,
    meshCount: stats.meshCount,
    materialCount: stats.materialCount,
    vertexCount: stats.vertexCount,
    triangleCount: stats.triangleCount,
    bounds: stats.bounds,
    embeddedAnimations: clips.map((clip) => clip.name || 'Unnamed Clip'),
    embeddedClipInfos: clips.map((clip) => ({
      name: clip.name || 'Unnamed Clip',
      duration: Number.isFinite(clip.duration) ? Math.max(0, clip.duration) : 0,
    })),
    assetGenerator: assetInfo.generator,
    hasSkeleton: Boolean(inspectedRig),
    boneCount: inspectedRig?.info.boneCount ?? 0,
    hasSkinning: inspectedRig?.info.hasSkinning ?? false,
    morphTargetCount: inspectedRig?.info.morphTargets?.length ?? 0,
  };

  return {
    root: wrapper,
    clips: gltf.animations ?? [],
    meta,
  };
}
