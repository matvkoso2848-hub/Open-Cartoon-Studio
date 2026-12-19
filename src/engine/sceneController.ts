import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  BoneTransformData,
  CameraPreset,
  IKChainId,
  IKTargetData,
  RigInfo,
  SceneObjectData,
  TransformData,
  TransformMode,
  TransformSpace,
  roundNum,
} from '../types/studio';
import {
  applyObjectTint,
  createContactShadowTexture,
  createPrimitiveProp,
  createSampleHumanoid,
  createStudioFloorTexture,
  disposeObjectSubtree,
} from './proceduralAssets';
import { parseGltfBuffer } from './gltfManager';
import {
  BoneOverlayHandle,
  InspectedRig,
  createBoneOverlay,
  inspectSkeleton,
} from './rigInspector';
import { getChainEndLocalPosition, solveChainOnRig } from './ikSolver';

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

export interface SceneControllerCallbacks {
  onSelectObject: (objectId: string | null) => void;
  onSelectBone?: (objectId: string, boneName: string | null) => void;
  onRigReady?: (objectId: string, rigInfo: RigInfo | null) => void;
  onTransformChange: (objectId: string, transform: TransformData, isFinal: boolean) => void;
  onBoneTransformChange?: (
    objectId: string,
    boneName: string,
    boneTransform: BoneTransformData,
    isFinal: boolean,
  ) => void;
  onContextLost: (lost: boolean) => void;
  onAssetMetaUpdate?: (objectId: string, meta: SceneObjectData['modelMeta']) => void;
  onAssetLoadError?: (objectId: string, objectName: string, reason: string) => void;
}

interface ManagedEntry {
  data: SceneObjectData;
  root: THREE.Group;
  mixer: THREE.AnimationMixer | null;
  clips: THREE.AnimationClip[];
  activeAction: THREE.AnimationAction | null;
  activeClipKey: string | null;
  rig: InspectedRig | null;
  boneOverlay: BoneOverlayHandle | null;
  ikMarkers: Map<IKChainId, THREE.Mesh>;
  /** Last animated bone poses applied from the timeline so manual pose refreshes remain consistent */
  lastAnimatedBonePoses: Record<string, BoneTransformData> | null;
}

interface CameraGoal {
  position: THREE.Vector3;
  target: THREE.Vector3;
}

// Reusable scratch objects (zero allocations per frame)
const _pointerNdc = new THREE.Vector2();
const _raycaster = new THREE.Raycaster();
const _box = new THREE.Box3();
const _center = new THREE.Vector3();
const _size = new THREE.Vector3();

function detectSoftwareWebGL(): boolean {
  try {
    const probeCanvas = document.createElement('canvas');
    const gl = probeCanvas.getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

export class SceneController {
  private container: HTMLElement;
  private callbacks: SceneControllerCallbacks;
  private isSoftwareGl: boolean;

  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private renderer: THREE.WebGLRenderer;
  private orbit: OrbitControls;
  private transformControls: TransformControls;
  private transformHelper: THREE.Object3D;
  private selectionBox: THREE.BoxHelper | null = null;

  private gridMajor: THREE.GridHelper;
  private gridMinor: THREE.GridHelper;
  private floorMesh: THREE.Mesh;
  private contactShadowMesh: THREE.Mesh;
  private floorTexture: THREE.CanvasTexture;
  private contactTexture: THREE.CanvasTexture;
  private envRenderTarget: THREE.WebGLRenderTarget;

  private entries = new Map<string, ManagedEntry>();
  private latestObjectsMap = new Map<string, SceneObjectData>();
  private loadingAssets = new Set<string>();
  private failedAssets = new Set<string>();
  private selectedId: string | null = null;
  private selectedBoneName: string | null = null;
  private transformMode: TransformMode = 'translate';
  private transformSpace: TransformSpace = 'world';
  private isDraggingGizmo = false;
  private suppressNextPick = false;
  private cameraGoal: CameraGoal | null = null;
  private isCoarsePointer: boolean;
  private ikMarkerGeometry: THREE.OctahedronGeometry;

  private activePointers = new Set<number>();
  private hadMultiTouch = false;
  private primaryPointerId: number | null = null;
  private pointerDownPos = { x: 0, y: 0 };
  private pointerMoved = false;

  private frameId = 0;
  private renderBusy = false;
  private renderDirty = false;
  private disposed = false;
  private lastClockMs = performance.now();

  private resizeObserver: ResizeObserver;
  private boundPointerDown: (e: PointerEvent) => void;
  private boundPointerMove: (e: PointerEvent) => void;
  private boundPointerUp: (e: PointerEvent) => void;
  private boundPointerCancel: (e: PointerEvent) => void;
  private boundContextLost: (e: Event) => void;
  private boundContextRestored: () => void;

  private currentTimelineSeconds = 0;

  constructor(container: HTMLElement, callbacks: SceneControllerCallbacks) {
    this.container = container;
    this.callbacks = callbacks;
    this.isSoftwareGl = detectSoftwareWebGL();
    this.isCoarsePointer =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(pointer: coarse)').matches;
    this.ikMarkerGeometry = new THREE.OctahedronGeometry(0.068, 0);

    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);

    // 1. Scene & Studio Atmosphere
    this.scene = new THREE.Scene();
    const bgHex = 0x171a21;
    this.scene.background = new THREE.Color(bgHex);
    this.scene.fog = new THREE.Fog(bgHex, 20, 62);

    // 2. Perspective Camera
    this.camera = new THREE.PerspectiveCamera(44, width / height, 0.05, 160);
    this.camera.position.set(3.8, 2.75, 5.2);

    // 3. Renderer (software WebGL safe + mobile GPU tuned)
    const maxPixelRatio = this.isSoftwareGl ? 1 : this.isCoarsePointer ? 1.5 : 2;
    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxPixelRatio));
    this.renderer.setSize(width, height);
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.style.touchAction = 'none';
    container.appendChild(this.renderer.domElement);

    // 4. Studio Environment Map (RoomEnvironment on every device, cleanly disposed)
    const pmremGenerator = new THREE.PMREMGenerator(this.renderer);
    const roomEnv = new RoomEnvironment();
    this.envRenderTarget = pmremGenerator.fromScene(roomEnv, 0.04);
    this.scene.environment = this.envRenderTarget.texture;
    roomEnv.dispose();
    pmremGenerator.dispose();

    // 5. Three-Point Warm/Cool Studio Lighting Rig
    const hemiLight = new THREE.HemisphereLight(0xc8daf0, 0x262933, 0.95);
    hemiLight.position.set(0, 12, 0);
    this.scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xfff1dc, 2.25);
    keyLight.position.set(5.5, 9.5, 6.2);
    keyLight.castShadow = true;
    // Use 1024x1024 shadow map on touch/mobile GPUs to reduce memory & fill-rate overhead
    const shadowSize = this.isCoarsePointer ? 1024 : 2048;
    keyLight.shadow.mapSize.set(shadowSize, shadowSize);
    keyLight.shadow.camera.near = 1;
    keyLight.shadow.camera.far = 30;
    keyLight.shadow.camera.left = -7;
    keyLight.shadow.camera.right = 7;
    keyLight.shadow.camera.top = 7;
    keyLight.shadow.camera.bottom = -7;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.025;
    this.scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x9bc4f2, 0.95);
    rimLight.position.set(-5.8, 4.8, -5.2);
    this.scene.add(rimLight);

    // 6. Ground Plane, Soft Contact Shadow & Dual-Scale Grid
    const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
    this.floorTexture = createStudioFloorTexture(maxAniso);
    const floorMat = new THREE.MeshStandardMaterial({
      map: this.floorTexture,
      roughness: 0.92,
      metalness: 0.02,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });
    this.floorMesh = new THREE.Mesh(new THREE.CircleGeometry(32, 64), floorMat);
    this.floorMesh.rotation.x = -Math.PI / 2;
    this.floorMesh.position.y = -0.004;
    this.floorMesh.receiveShadow = true;
    this.floorMesh.name = 'StudioGround';
    this.scene.add(this.floorMesh);

    this.contactTexture = createContactShadowTexture();
    const contactMat = new THREE.MeshBasicMaterial({
      map: this.contactTexture,
      transparent: true,
      depthWrite: false,
      opacity: 0.52,
    });
    this.contactShadowMesh = new THREE.Mesh(new THREE.PlaneGeometry(5.8, 5.8), contactMat);
    this.contactShadowMesh.rotation.x = -Math.PI / 2;
    this.contactShadowMesh.position.y = -0.001;
    this.contactShadowMesh.name = 'ContactShadow';
    this.scene.add(this.contactShadowMesh);

    this.gridMinor = new THREE.GridHelper(24, 48, 0x2d3340, 0x252a35);
    this.gridMinor.position.y = 0.001;
    const minorMats = Array.isArray(this.gridMinor.material)
      ? this.gridMinor.material
      : [this.gridMinor.material];
    minorMats.forEach((m) => {
      m.transparent = true;
      m.opacity = 0.45;
    });
    this.scene.add(this.gridMinor);

    this.gridMajor = new THREE.GridHelper(24, 12, 0x4b5568, 0x343b4a);
    this.gridMajor.position.y = 0.002;
    this.scene.add(this.gridMajor);

    // 7. OrbitControls (desktop + Android touch friendly)
    this.orbit = new OrbitControls(this.camera, this.renderer.domElement);
    this.orbit.target.set(0, 1.0, 0);
    this.orbit.enableDamping = !this.isSoftwareGl;
    this.orbit.dampingFactor = 0.075;
    this.orbit.enableRotate = true;
    this.orbit.enableZoom = true;
    this.orbit.enablePan = true;
    this.orbit.minDistance = 1.2;
    this.orbit.maxDistance = 32;
    this.orbit.maxPolarAngle = Math.PI * 0.495;
    this.orbit.touches = {
      ONE: THREE.TOUCH.ROTATE,
      TWO: THREE.TOUCH.DOLLY_PAN,
    };
    this.orbit.update();

    this.orbit.addEventListener('change', () => {
      this.requestRender();
    });
    this.orbit.addEventListener('start', () => {
      this.cameraGoal = null;
    });

    // 8. TransformControls (move, rotate, scale gizmo; larger handle size on touch screens)
    this.transformControls = new TransformControls(this.camera, this.renderer.domElement);
    this.transformControls.setSize(this.isCoarsePointer ? 1.28 : 0.95);
    this.transformControls.setSpace(this.transformSpace);
    this.transformControls.setMode('translate');
    // Three.js r169+ exposes getHelper() for scene attachment
    this.transformHelper =
      typeof (this.transformControls as unknown as { getHelper?: () => THREE.Object3D }).getHelper ===
      'function'
        ? (this.transformControls as unknown as { getHelper: () => THREE.Object3D }).getHelper()
        : (this.transformControls as unknown as THREE.Object3D);
    this.scene.add(this.transformHelper);

    this.transformControls.addEventListener('dragging-changed', (event) => {
      const dragging = Boolean(event.value);
      this.isDraggingGizmo = dragging;
      this.orbit.enabled = !dragging;
      if (dragging) {
        this.suppressNextPick = true;
      } else if (this.selectedId) {
        const entry = this.entries.get(this.selectedId);
        if (entry) {
          if (this.selectedBoneName && entry.rig) {
            const bonePose = this.readBonePose(entry, this.selectedBoneName);
            if (bonePose) {
              this.callbacks.onBoneTransformChange?.(
                this.selectedId,
                this.selectedBoneName,
                bonePose,
                true,
              );
            }
          } else {
            this.clampObjectScale(entry.root);
            this.callbacks.onTransformChange(
              this.selectedId,
              this.readObjectTransform(entry.root),
              true,
            );
          }
        }
      }
      this.requestRender();
    });

    this.transformControls.addEventListener('objectChange', () => {
      if (!this.isDraggingGizmo || !this.selectedId) return;
      const entry = this.entries.get(this.selectedId);
      if (entry) {
        if (this.selectedBoneName && entry.rig) {
          entry.boneOverlay?.update();
          this.updateSelectionHelper();
          const bonePose = this.readBonePose(entry, this.selectedBoneName);
          if (bonePose) {
            this.callbacks.onBoneTransformChange?.(
              this.selectedId,
              this.selectedBoneName,
              bonePose,
              false,
            );
          }
        } else {
          this.clampObjectScale(entry.root);
          entry.boneOverlay?.update();
          this.updateSelectionHelper();
          this.callbacks.onTransformChange(
            this.selectedId,
            this.readObjectTransform(entry.root),
            false,
          );
        }
      }
      this.requestRender();
    });

    // 9. Multi-touch-safe Pointer Events for Selection (prevents pinch/pan from firing tap-select on Android)
    const dom = this.renderer.domElement;
    this.boundPointerDown = (e: PointerEvent) => {
      this.activePointers.add(e.pointerId);
      if (this.activePointers.size > 1) {
        this.hadMultiTouch = true;
        return;
      }
      this.hadMultiTouch = false;
      this.primaryPointerId = e.pointerId;
      this.pointerDownPos = { x: e.clientX, y: e.clientY };
      this.pointerMoved = false;
      this.suppressNextPick = false;
    };
    this.boundPointerMove = (e: PointerEvent) => {
      if (this.activePointers.size > 1) {
        this.hadMultiTouch = true;
        return;
      }
      if (e.pointerId !== this.primaryPointerId) return;
      const moveThreshold = e.pointerType === 'touch' ? 10 : 6;
      if (
        Math.hypot(e.clientX - this.pointerDownPos.x, e.clientY - this.pointerDownPos.y) >
        moveThreshold
      ) {
        this.pointerMoved = true;
      }
    };
    this.boundPointerUp = (e: PointerEvent) => {
      const wasOnlyPointer = this.activePointers.size === 1 && e.pointerId === this.primaryPointerId;
      this.activePointers.delete(e.pointerId);
      if (this.activePointers.size === 0) {
        const shouldPick =
          wasOnlyPointer &&
          !this.hadMultiTouch &&
          !this.pointerMoved &&
          !this.isDraggingGizmo &&
          !this.suppressNextPick &&
          this.transformControls.axis === null;
        this.hadMultiTouch = false;
        this.primaryPointerId = null;
        this.suppressNextPick = false;
        if (shouldPick) {
          this.pickAtPointer(e);
        }
      }
    };
    this.boundPointerCancel = (e: PointerEvent) => {
      this.activePointers.delete(e.pointerId);
      if (this.activePointers.size === 0) {
        this.hadMultiTouch = false;
        this.primaryPointerId = null;
        this.suppressNextPick = false;
      }
    };
    this.boundContextLost = (e: Event) => {
      e.preventDefault();
      this.callbacks.onContextLost(true);
    };
    this.boundContextRestored = () => {
      this.callbacks.onContextLost(false);
      this.requestRender();
    };

    dom.addEventListener('pointerdown', this.boundPointerDown);
    dom.addEventListener('pointermove', this.boundPointerMove);
    dom.addEventListener('pointerup', this.boundPointerUp);
    dom.addEventListener('pointercancel', this.boundPointerCancel);
    dom.addEventListener('webglcontextlost', this.boundContextLost);
    dom.addEventListener('webglcontextrestored', this.boundContextRestored);

    // 10. Resize Observer for responsive desktop & mobile panels
    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }

    this.requestRender();
  }

  private clampObjectScale(obj: THREE.Object3D): void {
    obj.scale.x = Math.max(0.01, obj.scale.x);
    obj.scale.y = Math.max(0.01, obj.scale.y);
    obj.scale.z = Math.max(0.01, obj.scale.z);
  }

  private handleResize(): void {
    if (this.disposed) return;
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    const maxPixelRatio = this.isSoftwareGl ? 1 : this.isCoarsePointer ? 1.5 : 2;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxPixelRatio));
    this.requestRender();
  }

  private readObjectTransform(obj: THREE.Object3D): TransformData {
    return {
      position: {
        x: roundNum(obj.position.x, 3),
        y: roundNum(obj.position.y, 3),
        z: roundNum(obj.position.z, 3),
      },
      rotation: {
        x: roundNum(obj.rotation.x * RAD_TO_DEG, 2),
        y: roundNum(obj.rotation.y * RAD_TO_DEG, 2),
        z: roundNum(obj.rotation.z * RAD_TO_DEG, 2),
      },
      scale: {
        x: roundNum(obj.scale.x, 3),
        y: roundNum(obj.scale.y, 3),
        z: roundNum(obj.scale.z, 3),
      },
    };
  }

  private applyTransformToObject(obj: THREE.Object3D, transform: TransformData): void {
    obj.position.set(transform.position.x, transform.position.y, transform.position.z);
    obj.rotation.order = 'XYZ';
    obj.rotation.set(
      transform.rotation.x * DEG_TO_RAD,
      transform.rotation.y * DEG_TO_RAD,
      transform.rotation.z * DEG_TO_RAD,
    );
    obj.scale.set(
      Math.max(0.01, transform.scale.x),
      Math.max(0.01, transform.scale.y),
      Math.max(0.01, transform.scale.z),
    );
  }

  private readBonePose(entry: ManagedEntry, boneName: string): BoneTransformData | null {
    if (!entry.rig) return null;
    const bone = entry.rig.boneMap.get(boneName);
    const info = entry.rig.info.bones.find((b) => b.name === boneName);
    if (!bone || !info) return null;

    const pose: BoneTransformData = {
      rotation: {
        x: roundNum(bone.rotation.x * RAD_TO_DEG, 2),
        y: roundNum(bone.rotation.y * RAD_TO_DEG, 2),
        z: roundNum(bone.rotation.z * RAD_TO_DEG, 2),
      },
    };
    if (info.canTranslate) {
      pose.position = {
        x: roundNum(bone.position.x, 4),
        y: roundNum(bone.position.y, 4),
        z: roundNum(bone.position.z, 4),
      };
    }
    return pose;
  }

  private applySingleBonePose(
    entry: ManagedEntry,
    boneName: string,
    pose: BoneTransformData,
  ): void {
    if (!entry.rig) return;
    const bone = entry.rig.boneMap.get(boneName);
    const info = entry.rig.info.bones.find((b) => b.name === boneName);
    if (!bone || !info) return;

    bone.rotation.order = 'XYZ';
    bone.rotation.set(
      pose.rotation.x * DEG_TO_RAD,
      pose.rotation.y * DEG_TO_RAD,
      pose.rotation.z * DEG_TO_RAD,
    );
    if (pose.position && info.canTranslate) {
      bone.position.set(pose.position.x, pose.position.y, pose.position.z);
    }
  }

  private resetEntryBonesToRest(entry: ManagedEntry): void {
    if (!entry.rig) return;
    for (const [name, rest] of entry.rig.restPoseMap.entries()) {
      const bone = entry.rig.boneMap.get(name);
      if (!bone) continue;
      bone.position.copy(rest.position);
      bone.quaternion.copy(rest.quaternion);
      bone.rotation.order = 'XYZ';
    }
  }

  private syncEntryIKMarkers(entry: ManagedEntry): void {
    const showOverlay = Boolean(entry.data.showSkeleton && entry.data.visible);
    const targets = entry.data.ikTargets ?? {};

    for (const [chainId, marker] of Array.from(entry.ikMarkers.entries())) {
      const cfg = targets[chainId];
      if (!cfg || !cfg.enabled) {
        marker.visible = false;
      } else {
        marker.visible = showOverlay;
        marker.position.set(cfg.target.x, cfg.target.y, cfg.target.z);
      }
    }

    for (const [chainId, cfg] of Object.entries(targets) as Array<[IKChainId, IKTargetData | undefined]>) {
      if (!cfg || !cfg.enabled) continue;
      let marker = entry.ikMarkers.get(chainId);
      if (!marker) {
        const mat = new THREE.MeshBasicMaterial({
          color: 0x34d399,
          depthTest: false,
          depthWrite: false,
          transparent: true,
          opacity: 0.9,
          wireframe: true,
        });
        marker = new THREE.Mesh(this.ikMarkerGeometry, mat);
        marker.name = `IKTarget_${chainId}`;
        marker.renderOrder = 1005;
        marker.userData.isIKMarker = true;
        entry.root.add(marker);
        entry.ikMarkers.set(chainId, marker);
      }
      marker.position.set(cfg.target.x, cfg.target.y, cfg.target.z);
      marker.visible = showOverlay;
    }
  }

  private composeEntryPose(
    entry: ManagedEntry,
    animatedOverride: Record<string, BoneTransformData> | null,
  ): void {
    if (!entry.rig) return;
    // Let active GLTF embedded clips drive bones unimpeded
    if (entry.mixer && entry.activeAction && entry.data.playEmbeddedClip) {
      entry.boneOverlay?.update();
      return;
    }

    this.resetEntryBonesToRest(entry);

    // 1. Base manual resting pose
    if (entry.data.bonePoses) {
      for (const [boneName, pose] of Object.entries(entry.data.bonePoses)) {
        this.applySingleBonePose(entry, boneName, pose);
      }
    }

    // 2. Analytical 2-bone IK targets (procedural humanoid only)
    if (entry.rig.info.kind === 'humanoid_procedural' && entry.data.ikTargets) {
      entry.root.updateMatrixWorld(true);
      for (const [chainId, cfg] of Object.entries(entry.data.ikTargets) as Array<
        [IKChainId, IKTargetData | undefined]
      >) {
        if (cfg?.enabled) {
          solveChainOnRig(entry.root, entry.rig, chainId, cfg);
        }
      }
    }

    // 3. Timeline animated bone keyframes override base/IK pose
    if (animatedOverride) {
      for (const [boneName, pose] of Object.entries(animatedOverride)) {
        this.applySingleBonePose(entry, boneName, pose);
      }
    }

    this.syncEntryIKMarkers(entry);
    entry.root.updateMatrixWorld(true);
    entry.boneOverlay?.update();
  }

  private pickAtPointer(event: PointerEvent): void {
    const rect = this.renderer.domElement.getBoundingClientRect();
    _pointerNdc.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    _pointerNdc.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

    _raycaster.setFromCamera(_pointerNdc, this.camera);

    // 1. Priority pick on visible skeleton bone joints/links (easy X-ray tapping on Android)
    const boneTargets: THREE.Object3D[] = [];
    this.entries.forEach((entry) => {
      if (entry.data.visible && entry.data.showSkeleton && entry.boneOverlay) {
        boneTargets.push(...entry.boneOverlay.jointMeshes);
      }
    });

    if (boneTargets.length > 0) {
      const boneHits = _raycaster.intersectObjects(boneTargets, false);
      if (boneHits.length > 0) {
        // Prefer direct joint spheres over bone link cones when both are under the tap
        const sphereHit =
          boneHits.find((h) => h.object.name.startsWith('BoneJoint_')) ?? boneHits[0];
        const oid = sphereHit.object.userData?.studioObjectId;
        const boneName = sphereHit.object.userData?.studioBoneName;
        if (typeof oid === 'string' && typeof boneName === 'string' && this.entries.has(oid)) {
          this.callbacks.onSelectObject(oid);
          this.callbacks.onSelectBone?.(oid, boneName);
          return;
        }
      }
    }

    // 2. Fallback to regular scene object mesh picking (exclude overlays/markers)
    const meshTargets: THREE.Object3D[] = [];
    this.entries.forEach((entry) => {
      if (!entry.data.visible) return;
      entry.root.traverse((node) => {
        if (
          (node as THREE.Mesh).isMesh &&
          !node.userData?.isBoneOverlayMesh &&
          !node.userData?.isIKMarker
        ) {
          meshTargets.push(node);
        }
      });
    });

    const hits = _raycaster.intersectObjects(meshTargets, false);
    if (hits.length > 0) {
      let current: THREE.Object3D | null = hits[0].object;
      while (current) {
        const oid = current.userData?.studioObjectId;
        if (typeof oid === 'string' && this.entries.has(oid)) {
          this.callbacks.onSelectObject(oid);
          this.callbacks.onSelectBone?.(oid, null);
          return;
        }
        current = current.parent;
      }
    }

    this.callbacks.onSelectObject(null);
  }

  /**
   * Synchronizes the declarative React scene list with Three.js objects.
   * For `gltf` objects, callers can supply `getAssetBuffer` to lazily restore binaries from IndexedDB.
   */
  public syncObjects(
    objects: SceneObjectData[],
    getAssetBuffer?: (assetId: string) => Promise<ArrayBuffer | null>,
  ): void {
    const incomingIds = new Set(objects.map((o) => o.id));
    this.latestObjectsMap.clear();
    for (const o of objects) {
      this.latestObjectsMap.set(o.id, o);
    }

    // Remove deleted objects cleanly and clear failed-asset tracking for removed objects
    for (const id of Array.from(this.failedAssets)) {
      if (!incomingIds.has(id)) {
        this.failedAssets.delete(id);
      }
    }
    for (const [id, entry] of Array.from(this.entries.entries())) {
      if (!incomingIds.has(id)) {
        if (this.selectedId === id) {
          this.setSelectedObject(null);
        }
        if (entry.boneOverlay) {
          entry.boneOverlay.dispose();
          entry.boneOverlay = null;
        }
        for (const marker of entry.ikMarkers.values()) {
          (marker.material as THREE.Material).dispose();
          marker.removeFromParent();
        }
        entry.ikMarkers.clear();
        if (entry.mixer) {
          entry.mixer.stopAllAction();
        }
        this.scene.remove(entry.root);
        disposeObjectSubtree(entry.root);
        this.entries.delete(id);
        this.callbacks.onRigReady?.(id, null);
      }
    }

    // Add or update existing objects
    for (const objData of objects) {
      const existing = this.entries.get(objData.id);
      if (existing) {
        const prevColor = existing.data.color;
        const prevVisible = existing.data.visible;
        const prevShowSkel = existing.data.showSkeleton;
        const prevClip = existing.data.activeClipName;
        const prevPlay = existing.data.playEmbeddedClip;
        const prevPoses = existing.data.bonePoses;
        const prevIK = existing.data.ikTargets;
        existing.data = objData;
        existing.root.visible = objData.visible;
        existing.root.name = objData.name;
        if (!this.isDraggingGizmo) {
          this.applyTransformToObject(existing.root, objData.transform);
        }
        if (existing.boneOverlay && prevShowSkel !== objData.showSkeleton) {
          existing.boneOverlay.group.visible = Boolean(objData.showSkeleton);
        }
        if (prevVisible !== objData.visible && this.selectedId === objData.id) {
          this.attachGizmo(existing);
        }
        if (prevColor !== objData.color && objData.kind !== 'gltf') {
          applyObjectTint(existing.root, objData.color);
        }
        if (prevClip !== objData.activeClipName || prevPlay !== objData.playEmbeddedClip) {
          this.syncEmbeddedClip(existing);
        }
        if (
          !this.isDraggingGizmo &&
          existing.rig &&
          (prevPoses !== objData.bonePoses || prevIK !== objData.ikTargets)
        ) {
          this.composeEntryPose(existing, existing.lastAnimatedBonePoses);
        } else if (existing.boneOverlay && prevShowSkel !== objData.showSkeleton) {
          existing.boneOverlay.update();
          this.syncEntryIKMarkers(existing);
        }
        continue;
      }

      if (objData.kind === 'gltf') {
        if (this.failedAssets.has(objData.id) || this.loadingAssets.has(objData.id)) {
          continue;
        }
        if (!objData.assetId || !getAssetBuffer) {
          this.failedAssets.add(objData.id);
          this.callbacks.onAssetLoadError?.(
            objData.id,
            objData.name,
            '3D model binary is not stored in this browser. Re-import the GLB/GLTF file.',
          );
          continue;
        }
        this.loadingAssets.add(objData.id);
        getAssetBuffer(objData.assetId)
          .then(async (buffer) => {
            if (this.disposed) return;
            if (!this.latestObjectsMap.has(objData.id)) return;
            if (!buffer) {
              this.failedAssets.add(objData.id);
              this.callbacks.onAssetLoadError?.(
                objData.id,
                objData.name,
                'Model binary was not found in browser IndexedDB. Re-import the GLB/GLTF file.',
              );
              return;
            }
            const loaded = await parseGltfBuffer(
              buffer,
              objData.modelMeta?.fileName ?? objData.name,
              objData.id,
            );
            const latestData = this.latestObjectsMap.get(objData.id);
            if (this.disposed || !latestData) {
              disposeObjectSubtree(loaded.root);
              return;
            }
            this.mountEntry(latestData, loaded.root, loaded.clips);
            if (this.callbacks.onAssetMetaUpdate) {
              this.callbacks.onAssetMetaUpdate(objData.id, loaded.meta);
            }
          })
          .catch((err) => {
            this.failedAssets.add(objData.id);
            const msg =
              err instanceof Error ? err.message : 'Failed to parse stored GLB/GLTF asset.';
            this.callbacks.onAssetLoadError?.(objData.id, objData.name, msg);
          })
          .finally(() => {
            this.loadingAssets.delete(objData.id);
          });
        continue;
      }

      const root =
        objData.kind === 'humanoid'
          ? createSampleHumanoid(objData.id, objData.color)
          : createPrimitiveProp(objData.id, objData.kind, objData.color);

      this.mountEntry(objData, root, []);
    }

    this.updateSelectionHelper();
    this.requestRender();
  }

  /**
   * Immediately adds an already-parsed GLTF asset into the viewport (zero duplicate parsing on import).
   */
  public mountParsedGltf(
    objData: SceneObjectData,
    root: THREE.Group,
    clips: THREE.AnimationClip[],
  ): void {
    const existing = this.entries.get(objData.id);
    if (existing) {
      if (existing.boneOverlay) {
        existing.boneOverlay.dispose();
        existing.boneOverlay = null;
      }
      for (const marker of existing.ikMarkers.values()) {
        (marker.material as THREE.Material).dispose();
        marker.removeFromParent();
      }
      existing.ikMarkers.clear();
      this.scene.remove(existing.root);
      disposeObjectSubtree(existing.root);
      this.entries.delete(objData.id);
    }
    this.mountEntry(objData, root, clips);
    this.requestRender();
  }

  private mountEntry(
    objData: SceneObjectData,
    root: THREE.Group,
    clips: THREE.AnimationClip[],
  ): void {
    root.name = objData.name;
    root.visible = objData.visible;
    this.applyTransformToObject(root, objData.transform);
    this.scene.add(root);

    const mixer = clips.length > 0 ? new THREE.AnimationMixer(root) : null;
    const rigKind =
      objData.kind === 'humanoid' ? 'humanoid_procedural' : 'gltf_skeleton';
    const rig =
      objData.kind === 'humanoid' || objData.kind === 'gltf'
        ? inspectSkeleton(root, rigKind)
        : null;

    let boneOverlay: BoneOverlayHandle | null = null;
    if (rig) {
      boneOverlay = createBoneOverlay(objData.id, root, rig);
      boneOverlay.group.visible = Boolean(objData.showSkeleton);
      root.add(boneOverlay.group);
    }

    const entry: ManagedEntry = {
      data: objData,
      root,
      mixer,
      clips,
      activeAction: null,
      activeClipKey: null,
      rig,
      boneOverlay,
      ikMarkers: new Map(),
      lastAnimatedBonePoses: null,
    };
    this.entries.set(objData.id, entry);
    this.syncEmbeddedClip(entry);

    if (rig) {
      this.composeEntryPose(entry, null);
      if (this.selectedId === objData.id && this.selectedBoneName) {
        entry.boneOverlay?.setHighlight(this.selectedBoneName);
      }
    }
    this.callbacks.onRigReady?.(objData.id, rig ? rig.info : null);

    if (this.selectedId === objData.id) {
      this.attachGizmo(entry);
    }
    this.updateSelectionHelper();
  }

  private syncEmbeddedClip(entry: ManagedEntry): void {
    if (!entry.mixer || entry.clips.length === 0) return;

    const clipName = entry.data.activeClipName ?? entry.clips[0]?.name ?? null;
    const shouldPlay = Boolean(entry.data.playEmbeddedClip && clipName);

    if (!shouldPlay) {
      if (entry.activeAction) {
        entry.activeAction.stop();
        entry.activeAction = null;
        entry.activeClipKey = null;
      }
      return;
    }

    if (entry.activeClipKey !== clipName) {
      entry.mixer.stopAllAction();
      const clip =
        entry.clips.find((c) => (c.name || 'Unnamed Clip') === clipName) ?? entry.clips[0];
      if (!clip) return;
      const action = entry.mixer.clipAction(clip);
      action.reset().play();
      entry.activeAction = action;
      entry.activeClipKey = clipName;
    }

    if (entry.mixer && entry.activeAction) {
      entry.mixer.setTime(this.currentTimelineSeconds);
    }
  }

  /**
   * Direct high-frequency transform & skeleton pose override used during timeline playback
   * without triggering full React state reconciliation on every frame.
   */
  public applyTimelineTransforms(
    transforms: Record<string, TransformData>,
    timeSeconds: number,
    bonePosesByObject?: Record<string, Record<string, BoneTransformData> | null>,
  ): void {
    this.currentTimelineSeconds = timeSeconds;

    this.entries.forEach((entry, id) => {
      const next = transforms[id];
      const isDraggingThisObj = this.isDraggingGizmo && this.selectedId === id && !this.selectedBoneName;
      if (next && !isDraggingThisObj) {
        this.applyTransformToObject(entry.root, next);
      }

      if (entry.mixer && entry.activeAction && entry.data.playEmbeddedClip) {
        const clipDuration = entry.activeAction.getClip().duration;
        const t = clipDuration > 0 ? timeSeconds % clipDuration : 0;
        entry.mixer.setTime(t);
        entry.boneOverlay?.update();
      } else if (entry.rig && bonePosesByObject && id in bonePosesByObject) {
        const animatedBones = bonePosesByObject[id] ?? null;
        entry.lastAnimatedBonePoses = animatedBones;
        const isDraggingThisBone =
          this.isDraggingGizmo && this.selectedId === id && Boolean(this.selectedBoneName);
        if (!isDraggingThisBone) {
          this.composeEntryPose(entry, animatedBones);
        }
      } else if (entry.boneOverlay && entry.data.showSkeleton) {
        entry.boneOverlay.update();
      }
    });

    this.updateSelectionHelper();
    this.requestRender();
  }

  public getLiveTransform(objectId: string): TransformData | null {
    const entry = this.entries.get(objectId);
    if (!entry) return null;
    return this.readObjectTransform(entry.root);
  }

  public getLiveBonePose(objectId: string, boneName: string): BoneTransformData | null {
    const entry = this.entries.get(objectId);
    if (!entry) return null;
    return this.readBonePose(entry, boneName);
  }

  public getAllLiveBonePoses(objectId: string): Record<string, BoneTransformData> | null {
    const entry = this.entries.get(objectId);
    if (!entry || !entry.rig) return null;
    const out: Record<string, BoneTransformData> = {};
    for (const info of entry.rig.info.bones) {
      const pose = this.readBonePose(entry, info.name);
      if (pose) out[info.name] = pose;
    }
    return out;
  }

  public getBoneRestPose(objectId: string, boneName: string): BoneTransformData | null {
    const entry = this.entries.get(objectId);
    if (!entry || !entry.rig) return null;
    const info = entry.rig.info.bones.find((b) => b.name === boneName);
    if (!info) return null;
    return {
      rotation: { ...info.restRotation },
      ...(info.canTranslate ? { position: { ...info.restPosition } } : {}),
    };
  }

  public getChainEndPosition(objectId: string, chainId: IKChainId): { x: number; y: number; z: number } | null {
    const entry = this.entries.get(objectId);
    if (!entry || !entry.rig) return null;
    return getChainEndLocalPosition(entry.root, entry.rig, chainId);
  }

  public solveAndReadIKPose(
    objectId: string,
    chainId: IKChainId,
    ikData: IKTargetData,
  ): Record<string, BoneTransformData> | null {
    const entry = this.entries.get(objectId);
    if (!entry || !entry.rig || entry.rig.info.kind !== 'humanoid_procedural') return null;
    const solved = solveChainOnRig(entry.root, entry.rig, chainId, ikData);
    entry.root.updateMatrixWorld(true);
    entry.boneOverlay?.update();
    this.requestRender();
    return solved;
  }

  public setSelectedObject(objectId: string | null): void {
    if (this.selectedId !== objectId) {
      // Clear highlight on previous object's skeleton overlay
      const prevEntry = this.selectedId ? this.entries.get(this.selectedId) : undefined;
      prevEntry?.boneOverlay?.setHighlight(null);
      this.selectedBoneName = null;
    }
    this.selectedId = objectId;
    const entry = objectId ? this.entries.get(objectId) : undefined;
    if (entry) {
      this.attachGizmo(entry);
    } else {
      this.transformControls.detach();
    }
    this.updateSelectionHelper();
    this.requestRender();
  }

  public setSelectedBone(objectId: string | null, boneName: string | null): void {
    // Clear highlight on any previously selected entry
    if (this.selectedId && this.selectedId !== objectId) {
      this.entries.get(this.selectedId)?.boneOverlay?.setHighlight(null);
    }
    this.selectedId = objectId;
    const entry = objectId ? this.entries.get(objectId) : undefined;
    if (entry && entry.rig && boneName && entry.rig.boneMap.has(boneName)) {
      this.selectedBoneName = boneName;
      entry.boneOverlay?.setHighlight(boneName);
      this.attachGizmo(entry);
    } else {
      this.selectedBoneName = null;
      entry?.boneOverlay?.setHighlight(null);
      if (entry) {
        this.attachGizmo(entry);
      } else {
        this.transformControls.detach();
      }
    }
    this.updateSelectionHelper();
    this.requestRender();
  }

  public setSkeletonVisible(objectId: string, visible: boolean): void {
    const entry = this.entries.get(objectId);
    if (!entry) return;
    entry.data = { ...entry.data, showSkeleton: visible };
    if (entry.boneOverlay) {
      entry.boneOverlay.group.visible = visible;
      if (visible) entry.boneOverlay.update();
    }
    this.syncEntryIKMarkers(entry);
    this.requestRender();
  }

  public setBonePoseImmediate(
    objectId: string,
    boneName: string,
    pose: BoneTransformData,
  ): void {
    const entry = this.entries.get(objectId);
    if (!entry || !entry.rig) return;
    this.applySingleBonePose(entry, boneName, pose);
    entry.root.updateMatrixWorld(true);
    entry.boneOverlay?.update();
    this.updateSelectionHelper();
    this.requestRender();
  }

  private attachGizmo(entry: ManagedEntry): void {
    if (this.transformMode === 'select' || !entry.data.visible) {
      this.transformControls.detach();
      return;
    }

    if (this.selectedBoneName && entry.rig) {
      const bone = entry.rig.boneMap.get(this.selectedBoneName);
      const info = entry.rig.info.bones.find((b) => b.name === this.selectedBoneName);
      if (bone && info) {
        // Default non-translatable joints to Rotate so limbs stay anatomically attached
        const effectiveMode =
          this.transformMode === 'translate' && info.canTranslate ? 'translate' : 'rotate';
        this.transformControls.setMode(effectiveMode);
        this.transformControls.setSpace(effectiveMode === 'rotate' ? 'local' : this.transformSpace);
        this.transformControls.attach(bone);
        return;
      }
    }

    this.transformControls.setMode(this.transformMode);
    this.transformControls.setSpace(this.transformSpace);
    this.transformControls.attach(entry.root);
  }

  public setTransformMode(mode: TransformMode): void {
    this.transformMode = mode;
    if (mode === 'select') {
      this.transformControls.detach();
    } else if (this.selectedId) {
      const entry = this.entries.get(this.selectedId);
      if (entry) this.attachGizmo(entry);
    }
    this.requestRender();
  }

  public setTransformSpace(space: TransformSpace): void {
    this.transformSpace = space;
    if (!this.selectedBoneName) {
      this.transformControls.setSpace(space);
    }
    this.requestRender();
  }

  public setGridVisible(visible: boolean): void {
    this.gridMajor.visible = visible;
    this.gridMinor.visible = visible;
    this.requestRender();
  }

  public setCameraPreset(preset: CameraPreset): void {
    const target = new THREE.Vector3(0, 1.0, 0);
    if (this.selectedId) {
      const entry = this.entries.get(this.selectedId);
      if (entry) {
        _box.setFromObject(entry.root);
        if (!_box.isEmpty()) {
          _box.getCenter(target);
        }
      }
    }

    const pos = new THREE.Vector3();
    switch (preset) {
      case 'front':
        pos.set(target.x, target.y + 0.25, target.z + 5.6);
        break;
      case 'side':
        pos.set(target.x + 5.6, target.y + 0.25, target.z);
        break;
      case 'top':
        pos.set(target.x, target.y + 6.8, target.z + 0.08);
        break;
      case 'perspective':
      default:
        pos.set(target.x + 3.8, target.y + 1.75, target.z + 5.2);
        break;
    }

    this.cameraGoal = { position: pos, target };
    this.requestRender();
  }

  public focusSelected(): void {
    if (!this.selectedId) {
      this.setCameraPreset('perspective');
      return;
    }
    const entry = this.entries.get(this.selectedId);
    if (!entry) return;

    _box.setFromObject(entry.root);
    if (_box.isEmpty()) {
      this.setCameraPreset('perspective');
      return;
    }

    _box.getCenter(_center);
    _box.getSize(_size);
    const maxDim = Math.max(_size.x, _size.y, _size.z, 0.8);
    const dist = maxDim * 2.5;
    const dir = new THREE.Vector3()
      .subVectors(this.camera.position, this.orbit.target)
      .normalize();
    if (dir.lengthSq() < 0.001) dir.set(0.6, 0.4, 0.8).normalize();

    this.cameraGoal = {
      target: _center.clone(),
      position: _center.clone().addScaledVector(dir, dist),
    };
    this.requestRender();
  }

  private updateSelectionHelper(): void {
    const entry = this.selectedId ? this.entries.get(this.selectedId) : undefined;
    if (!entry || !entry.data.visible) {
      if (this.selectionBox) {
        this.scene.remove(this.selectionBox);
        this.selectionBox.dispose();
        this.selectionBox = null;
      }
      return;
    }

    if (!this.selectionBox) {
      this.selectionBox = new THREE.BoxHelper(entry.root, 0xf59e0b);
      this.selectionBox.name = 'SelectionOutline';
      const mat = this.selectionBox.material as THREE.LineBasicMaterial;
      mat.transparent = true;
      mat.opacity = 0.85;
      this.scene.add(this.selectionBox);
    } else {
      this.selectionBox.setFromObject(entry.root);
    }
    this.selectionBox.update();
  }

  private afterDraw(cb: () => void): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (typeof gl.fenceSync !== 'function') {
      this.frameId = window.setTimeout(cb, 80);
      return;
    }
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (this.disposed) {
        if (sync) gl.deleteSync(sync);
        return;
      }
      const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (state === gl.UNSIGNALED) {
        this.frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        this.frameId = window.setTimeout(cb, 80);
      }
    };
    this.frameId = window.setTimeout(poll, 5);
  }

  /**
   * Coalesced on-demand renderer. Draws only when state changes, camera orbits,
   * gizmo moves, or timeline playback advances.
   */
  public requestRender(): void {
    if (this.disposed) return;
    if (this.renderBusy) {
      this.renderDirty = true;
      return;
    }
    this.renderBusy = true;

    this.frameId = window.requestAnimationFrame(() => {
      if (this.disposed) {
        this.renderBusy = false;
        return;
      }
      this.renderDirty = false;
      const now = performance.now();
      const dt = Math.min(0.05, Math.max(0.001, (now - this.lastClockMs) / 1000));
      this.lastClockMs = now;

      let keepAnimating = false;

      if (this.cameraGoal) {
        if (this.isSoftwareGl) {
          this.camera.position.copy(this.cameraGoal.position);
          this.orbit.target.copy(this.cameraGoal.target);
          this.cameraGoal = null;
        } else {
          const factor = 1 - Math.exp(-8 * dt);
          this.camera.position.lerp(this.cameraGoal.position, factor);
          this.orbit.target.lerp(this.cameraGoal.target, factor);
          if (
            this.camera.position.distanceTo(this.cameraGoal.position) < 0.015 &&
            this.orbit.target.distanceTo(this.cameraGoal.target) < 0.015
          ) {
            this.camera.position.copy(this.cameraGoal.position);
            this.orbit.target.copy(this.cameraGoal.target);
            this.cameraGoal = null;
          } else {
            keepAnimating = true;
          }
        }
      }

      this.orbit.update();

      this.renderer.render(this.scene, this.camera);

      const done = () => {
        this.renderBusy = false;
        if (this.renderDirty || keepAnimating) {
          this.requestRender();
        }
      };

      if (this.isSoftwareGl) {
        this.afterDraw(done);
      } else {
        done();
      }
    });
  }

  public dispose(): void {
    this.disposed = true;
    window.cancelAnimationFrame(this.frameId);
    window.clearTimeout(this.frameId);
    this.resizeObserver.disconnect();

    const dom = this.renderer.domElement;
    dom.removeEventListener('pointerdown', this.boundPointerDown);
    dom.removeEventListener('pointermove', this.boundPointerMove);
    dom.removeEventListener('pointerup', this.boundPointerUp);
    dom.removeEventListener('pointercancel', this.boundPointerCancel);
    dom.removeEventListener('webglcontextlost', this.boundContextLost);
    dom.removeEventListener('webglcontextrestored', this.boundContextRestored);

    this.entries.forEach((entry) => {
      if (entry.boneOverlay) {
        entry.boneOverlay.dispose();
        entry.boneOverlay = null;
      }
      for (const marker of entry.ikMarkers.values()) {
        (marker.material as THREE.Material).dispose();
        marker.removeFromParent();
      }
      entry.ikMarkers.clear();
      if (entry.mixer) entry.mixer.stopAllAction();
      this.scene.remove(entry.root);
      disposeObjectSubtree(entry.root);
    });
    this.entries.clear();
    this.ikMarkerGeometry.dispose();

    if (this.selectionBox) {
      this.scene.remove(this.selectionBox);
      this.selectionBox.dispose();
    }

    this.transformControls.detach();
    this.transformControls.dispose();
    this.orbit.dispose();

    this.floorMesh.geometry.dispose();
    (this.floorMesh.material as THREE.Material).dispose();
    this.floorTexture.dispose();

    this.contactShadowMesh.geometry.dispose();
    (this.contactShadowMesh.material as THREE.Material).dispose();
    this.contactTexture.dispose();

    this.gridMajor.dispose();
    this.gridMinor.dispose();
    this.envRenderTarget.dispose();

    this.renderer.dispose();
    if (dom.parentElement === this.container) {
      this.container.removeChild(dom);
    }
  }
}
