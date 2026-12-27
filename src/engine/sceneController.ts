import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  ActiveRigGizmoTarget,
  AnimationClipAsset,
  AnimationTrack,
  BoneTransformData,
  CameraPreset,
  EmbeddedClipInfo,
  EmbeddedPlaybackState,
  EmbeddedPlaybackStatus,
  FacePoseData,
  IKChainId,
  IKTargetData,
  RigInfo,
  SceneObjectData,
  TransformData,
  TransformMode,
  TransformSpace,
  Vec3,
  roundNum,
} from '../types/studio';
import {
  applyHumanoidAppearance,
  applyObjectTint,
  createContactShadowTexture,
  createPrimitiveProp,
  createSampleHumanoid,
  createStudioFloorTexture,
  disposeObjectSubtree,
  rebuildHumanoidHead,
} from './proceduralAssets';
import { parseGltfBuffer } from './gltfManager';
import {
  AnatomyDiagnosticReport,
  BoneOverlayHandle,
  CoordinateDiagnosticHandle,
  InspectedRig,
  createBoneOverlay,
  createCoordinateDiagnosticOverlay,
  getAnatomyDiagnosticReport,
  inspectSkeleton,
} from './rigInspector';
import { areProportionsEqual } from './characterProportions';
import { areAppearancesEqual } from './characterAppearance';
import { ResolvedFaceLayout, areFacesEqual } from './characterFace';
import {
  ArmClearanceReport,
  diagnoseArmTorsoClearance,
  getChainEndLocalPosition,
  solveChainOnRig,
} from './ikSolver';
import {
  CharacterPhysicsProfile,
  PhysicsDebugOverlayHandle,
  PhysicsSolverState,
  createPhysicsDebugOverlay,
  createPhysicsSolverState,
  getCharacterPhysicsProfile,
  invalidateCharacterPhysicsProfile,
  solveCharacterConstraints,
} from './characterPhysics';
import {
  SecondaryMotionProfile,
  SecondaryMotionState,
  applyBalanceAndGrounding,
  createSecondaryMotionState,
  getSecondaryMotionProfile,
  invalidateSecondaryMotionProfile,
  resetSecondaryMotionState,
  resolveSecondaryMotionSettings,
  solveSecondaryMotionAtTime,
} from './secondaryMotion';
import { HUMANOID_IK_CHAINS } from './humanoidRig';
import {
  applyFacePoseToHumanoid,
  applyMappedFaceToGLTF,
  applyMorphWeightsToObject,
  composeFinalFacePose,
  computeGazeLookForTarget,
  createDefaultFacePose,
} from './facialRig';
import {
  BlendPreviewConfig,
  CharacterEvaluationCache,
  createCharacterEvaluationCache,
  evaluateProceduralCharacterPose,
  invalidateCharacterEvaluationCache,
} from './frameEvaluator';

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
  onSelectIKHandle?: (objectId: string, chainId: IKChainId, role: 'target' | 'pole') => void;
  onIKHandleChange?: (
    objectId: string,
    chainId: IKChainId,
    role: 'target' | 'pole',
    localPosition: Vec3,
    isFinal: boolean,
  ) => void;
  onSelectGazeTarget?: (objectId: string) => void;
  onGazeTargetChange?: (objectId: string, worldPosition: Vec3, isFinal: boolean) => void;
  onContextLost: (lost: boolean) => void;
  onAssetMetaUpdate?: (objectId: string, meta: SceneObjectData['modelMeta']) => void;
  onAssetLoadError?: (objectId: string, objectName: string, reason: string) => void;
  onEmbeddedPlaybackChange?: (objectId: string, state: EmbeddedPlaybackState) => void;
}

export type TimelineEvalMode = 'play' | 'scrub' | 'pause' | 'seek' | 'pose';

export interface DeterministicEvalContext {
  frame: number;
  fps: number;
  durationFrames: number;
  loop: boolean;
  allClips: AnimationClipAsset[];
  tracks: Record<string, AnimationTrack>;
  blendPreview?: BlendPreviewConfig;
  selectedObjectId: string | null;
  objectIndices: Record<string, number>;
}

export interface TimelineEvalOptions {
  mode?: TimelineEvalMode;
  playbackSpeed?: number;
  /** Authoritative deterministic evaluation context shared by play, scrub, seek, and export */
  deterministic?: DeterministicEvalContext;
  /** Optional pose lookup used ONLY during legacy scrub/seek fallback */
  poseEvaluator?: (
    objectId: string,
    sampleTimeSec: number,
  ) => Record<string, BoneTransformData> | null;
}

export interface ExportRenderStateSnapshot {
  width: number;
  height: number;
  pixelRatio: number;
  cameraAspect: number;
  gridMajorVisible: boolean;
  gridMinorVisible: boolean;
  transformHelperVisible: boolean;
  selectionBoxVisible: boolean;
  timelineSeconds: number;
  shadowAutoUpdate: boolean;
  boneOverlayVisible: Record<string, boolean>;
  coordOverlayVisible: Record<string, boolean>;
  physicsOverlayVisible: Record<string, boolean>;
  ikMarkerVisible: Record<string, Array<[IKChainId, boolean]>>;
  ikPoleVisible: Record<string, Array<[IKChainId, boolean]>>;
  gazeMarkerVisible: Record<string, boolean>;
  embeddedStates: Record<
    string,
    {
      status: EmbeddedPlaybackStatus;
      timeSec: number;
      clipKey: string | null;
      speed: number;
      loop: boolean;
    }
  >;
}

interface PhysicsPassContext {
  mode: TimelineEvalMode;
  timeSec: number;
  isDirectManipulation?: boolean;
  poseEvaluator?: (
    objectId: string,
    sampleTimeSec: number,
  ) => Record<string, BoneTransformData> | null;
}

interface ManagedEntry {
  data: SceneObjectData;
  root: THREE.Group;
  mixer: THREE.AnimationMixer | null;
  clips: THREE.AnimationClip[];
  activeAction: THREE.AnimationAction | null;
  activeClipKey: string | null;
  embeddedStatus: EmbeddedPlaybackStatus;
  embeddedTimeSec: number;
  embeddedDurationSec: number;
  embeddedSpeed: number;
  embeddedLoop: boolean;
  lastEmbeddedEmitMs?: number;
  rig: InspectedRig | null;
  boneOverlay: BoneOverlayHandle | null;
  coordOverlay: CoordinateDiagnosticHandle | null;
  physicsProfile: CharacterPhysicsProfile | null;
  physicsState: PhysicsSolverState | null;
  physicsOverlay: PhysicsDebugOverlayHandle | null;
  secondaryProfile: SecondaryMotionProfile | null;
  secondaryState: SecondaryMotionState | null;
  evalCache: CharacterEvaluationCache;
  lastPhysicsDragMs?: number;
  ikMarkers: Map<IKChainId, THREE.Mesh>;
  ikPoleMarkers: Map<IKChainId, THREE.Mesh>;
  gazeMarker?: THREE.Mesh;
  /** Last animated bone poses applied from the timeline so manual pose refreshes remain consistent */
  lastAnimatedBonePoses: Record<string, BoneTransformData> | null;
  lastAnimatedFacePose: FacePoseData | null;
  lastPoseSource?: 'rest' | 'manual' | 'ik' | 'clip';
  lastAnimatedMorphWeights: Record<string, number> | null;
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
const _headWorldPos = new THREE.Vector3();
const _headWorldQuat = new THREE.Quaternion();
const _poseEuler = new THREE.Euler(0, 0, 0, 'XYZ');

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
  private activeGizmoTarget: ActiveRigGizmoTarget = { kind: 'object' };
  private transformMode: TransformMode = 'translate';
  private transformSpace: TransformSpace = 'world';
  private isDraggingGizmo = false;
  private suppressNextPick = false;
  private cameraGoal: CameraGoal | null = null;
  private isCoarsePointer: boolean;
  private ikMarkerGeometry: THREE.OctahedronGeometry;
  private ikPoleGeometry: THREE.SphereGeometry;
  private gazeMarkerGeometry: THREE.TorusGeometry;

  private activePointers = new Set<number>();
  private hadMultiTouch = false;
  private primaryPointerId: number | null = null;
  private pointerDownPos = { x: 0, y: 0 };
  private pointerMoved = false;

  private frameId = 0;
  private renderBusy = false;
  private renderDirty = false;
  private disposed = false;
  private exporting = false;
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
    this.ikMarkerGeometry = new THREE.OctahedronGeometry(0.072, 0);
    this.ikPoleGeometry = new THREE.SphereGeometry(0.048, 12, 10);
    this.gazeMarkerGeometry = new THREE.TorusGeometry(0.065, 0.012, 8, 20);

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
          if (this.activeGizmoTarget.kind === 'gazeTarget' && entry.gazeMarker) {
            const worldPos: Vec3 = {
              x: roundNum(entry.gazeMarker.position.x, 3),
              y: roundNum(entry.gazeMarker.position.y, 3),
              z: roundNum(entry.gazeMarker.position.z, 3),
            };
            entry.data = {
              ...entry.data,
              gazeTarget: {
                enabled: true,
                target: worldPos,
                blend: entry.data.gazeTarget?.blend ?? 1,
              },
            };
            this.applyEntryFaceAndMorphs(
              entry,
              entry.lastAnimatedFacePose,
              entry.lastAnimatedMorphWeights,
            );
            this.callbacks.onGazeTargetChange?.(this.selectedId, worldPos, true);
          } else if (
            this.activeGizmoTarget.kind === 'ikTarget' ||
            this.activeGizmoTarget.kind === 'ikPole'
          ) {
            const chainId = this.activeGizmoTarget.chainId;
            const role = this.activeGizmoTarget.kind === 'ikTarget' ? 'target' : 'pole';
            const marker =
              role === 'target'
                ? entry.ikMarkers.get(chainId)
                : entry.ikPoleMarkers.get(chainId);
            if (marker) {
              const localPos: Vec3 = {
                x: roundNum(marker.position.x, 3),
                y: roundNum(marker.position.y, 3),
                z: roundNum(marker.position.z, 3),
              };
              this.applyLiveIKHandleSolve(entry, chainId, role, localPos);
              this.callbacks.onIKHandleChange?.(this.selectedId, chainId, role, localPos, true);
            }
          } else if (this.selectedBoneName && entry.rig) {
            this.applyEntryPhysics(entry, true, {
              mode: 'pose',
              timeSec: this.currentTimelineSeconds,
              isDirectManipulation: true,
            });
            entry.root.updateMatrixWorld(true);
            entry.boneOverlay?.update();
            entry.coordOverlay?.update();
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
        if (this.activeGizmoTarget.kind === 'gazeTarget' && entry.gazeMarker) {
          const worldPos: Vec3 = {
            x: roundNum(entry.gazeMarker.position.x, 3),
            y: roundNum(entry.gazeMarker.position.y, 3),
            z: roundNum(entry.gazeMarker.position.z, 3),
          };
          entry.data = {
            ...entry.data,
            gazeTarget: {
              enabled: true,
              target: worldPos,
              blend: entry.data.gazeTarget?.blend ?? 1,
            },
          };
          this.applyEntryFaceAndMorphs(
            entry,
            entry.lastAnimatedFacePose,
            entry.lastAnimatedMorphWeights,
          );
          this.callbacks.onGazeTargetChange?.(this.selectedId, worldPos, false);
        } else if (
          this.activeGizmoTarget.kind === 'ikTarget' ||
          this.activeGizmoTarget.kind === 'ikPole'
        ) {
          const chainId = this.activeGizmoTarget.chainId;
          const role = this.activeGizmoTarget.kind === 'ikTarget' ? 'target' : 'pole';
          const marker =
            role === 'target'
              ? entry.ikMarkers.get(chainId)
              : entry.ikPoleMarkers.get(chainId);
          if (marker) {
            const localPos: Vec3 = {
              x: roundNum(marker.position.x, 3),
              y: roundNum(marker.position.y, 3),
              z: roundNum(marker.position.z, 3),
            };
            this.applyLiveIKHandleSolve(entry, chainId, role, localPos);
            this.callbacks.onIKHandleChange?.(this.selectedId, chainId, role, localPos, false);
          }
        } else if (this.selectedBoneName && entry.rig) {
          const nowMs = performance.now();
          const lastMs = entry.lastPhysicsDragMs ?? 0;
          if (nowMs - lastMs >= 16) {
            entry.lastPhysicsDragMs = nowMs;
            this.applyEntryPhysics(entry, false, {
              mode: 'pose',
              timeSec: this.currentTimelineSeconds,
              isDirectManipulation: true,
            });
          }
          entry.root.updateMatrixWorld(true);
          entry.boneOverlay?.update();
          entry.coordOverlay?.update();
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
    if (this.disposed || this.exporting) return;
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

  private readBonePose(
    entry: ManagedEntry,
    boneName: string,
    captureAllTranslations = false,
  ): BoneTransformData | null {
    if (!entry.rig) return null;
    const bone = entry.rig.boneMap.get(boneName);
    const info = entry.rig.info.bones.find((b) => b.name === boneName);
    if (!bone || !info) return null;

    let rx = bone.rotation.x;
    let ry = bone.rotation.y;
    let rz = bone.rotation.z;
    if (entry.rig.info.kind === 'gltf_skeleton') {
      _poseEuler.setFromQuaternion(bone.quaternion, 'XYZ');
      rx = _poseEuler.x;
      ry = _poseEuler.y;
      rz = _poseEuler.z;
    }

    const pose: BoneTransformData = {
      rotation: {
        x: roundNum(rx * RAD_TO_DEG, 2),
        y: roundNum(ry * RAD_TO_DEG, 2),
        z: roundNum(rz * RAD_TO_DEG, 2),
      },
    };
    if (info.canTranslate || (captureAllTranslations && entry.rig.info.kind === 'gltf_skeleton')) {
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
    if (
      pose.position &&
      (info.canTranslate || entry.rig.info.kind === 'gltf_skeleton')
    ) {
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

  private applyLiveIKHandleSolve(
    entry: ManagedEntry,
    chainId: IKChainId,
    role: 'target' | 'pole',
    localPos: Vec3,
  ): void {
    if (!entry.rig || entry.rig.info.kind !== 'humanoid_procedural') return;
    const prev = entry.data.ikTargets?.[chainId];
    if (!prev) return;
    const nextCfg: IKTargetData = {
      enabled: prev.enabled,
      target: role === 'target' ? localPos : prev.target,
      poleOffset:
        role === 'pole'
          ? localPos
          : prev.poleOffset ?? HUMANOID_IK_CHAINS[chainId].defaultPole,
    };
    entry.data = {
      ...entry.data,
      ikTargets: {
        ...(entry.data.ikTargets ?? {}),
        [chainId]: nextCfg,
      },
    };
    entry.lastPoseSource = 'ik';
    solveChainOnRig(entry.root, entry.rig, chainId, nextCfg, false);
    this.applyEntryPhysics(entry, true, {
      mode: 'pose',
      timeSec: this.currentTimelineSeconds,
      isDirectManipulation: true,
    });
    entry.root.updateMatrixWorld(true);
    entry.boneOverlay?.update();
    entry.coordOverlay?.update();
    this.updateSelectionHelper();
  }

  /**
   * Applies base manual + IK + supplied animated bone poses without running physics.
   * Used exclusively by bounded scrub pre-roll so secondary-motion history is sampled cleanly.
   */
  private applyAuthoredBasePoseOnly(
    entry: ManagedEntry,
    animatedOverride: Record<string, BoneTransformData> | null,
  ): void {
    if (!entry.rig) return;
    this.resetEntryBonesToRest(entry);
    if (entry.data.bonePoses && Object.keys(entry.data.bonePoses).length > 0) {
      for (const [boneName, pose] of Object.entries(entry.data.bonePoses)) {
        this.applySingleBonePose(entry, boneName, pose);
      }
    }
    if (entry.rig.info.kind === 'humanoid_procedural' && entry.data.ikTargets) {
      entry.root.updateMatrixWorld(true);
      for (const [chainId, cfg] of Object.entries(entry.data.ikTargets) as Array<
        [IKChainId, IKTargetData | undefined]
      >) {
        if (cfg?.enabled) {
          solveChainOnRig(entry.root, entry.rig, chainId, cfg, false);
        }
      }
    }
    if (animatedOverride && Object.keys(animatedOverride).length > 0) {
      for (const [boneName, pose] of Object.entries(animatedOverride)) {
        this.applySingleBonePose(entry, boneName, pose);
      }
    }
    entry.root.updateMatrixWorld(true);
  }

  /**
   * Single authoritative physics & constraint evaluation point for procedural humanoids.
   * Pipeline order:
   *   1. V0.9 Balance & analytical foot grounding (opt-in, airborne-jump safe)
   *   2. V0.9 Gravity, inertia & damped secondary motion (opt-in, non-destructive)
   *   3. V0.8 Collision & joint-limit solver (final authority)
   * Immediately returns without touching bones for imported GLB/GLTF skeletons.
   */
  private applyEntryPhysics(
    entry: ManagedEntry,
    allowOverlayUpdate = true,
    context?: PhysicsPassContext,
  ): void {
    if (!entry.rig || entry.rig.info.kind !== 'humanoid_procedural') return;
    if (!entry.physicsProfile) {
      entry.physicsProfile = getCharacterPhysicsProfile(entry.root, entry.rig);
    }
    if (!entry.physicsState) {
      entry.physicsState = createPhysicsSolverState();
    }

    const smSettings = entry.data.secondaryMotionConfig;
    if (smSettings?.enabled) {
      if (!entry.secondaryProfile) {
        entry.secondaryProfile = getSecondaryMotionProfile(entry.root, entry.rig);
      }
      if (!entry.secondaryState) {
        entry.secondaryState = createSecondaryMotionState();
      }

      const mode: TimelineEvalMode = context?.mode ?? 'play';
      const timeSec = context?.timeSec ?? this.currentTimelineSeconds;
      const isDirect = Boolean(context?.isDirectManipulation || mode === 'pose');
      const resolved = resolveSecondaryMotionSettings(smSettings);

      // Step 4A: Stage A balance weight-shift & analytical grounding (skipped laterally while dragging)
      applyBalanceAndGrounding(
        entry.root,
        entry.rig,
        entry.secondaryProfile,
        resolved,
        entry.secondaryState,
        isDirect ? 0.0 : 1.0,
        entry.data.transform.position.y,
      );

      // Step 4B: Stage B gravity, inertia & hierarchical secondary springs
      const isScrubLike = mode === 'scrub' || mode === 'seek';
      const poseEvaluatorFn =
        isScrubLike && context?.poseEvaluator
          ? (sampleTimeSec: number) => {
              const sampleBones = context.poseEvaluator!(entry.data.id, sampleTimeSec);
              this.applyAuthoredBasePoseOnly(entry, sampleBones);
            }
          : undefined;

      solveSecondaryMotionAtTime(
        entry.root,
        entry.rig,
        entry.secondaryProfile,
        isDirect
          ? {
              ...resolved,
              inertiaEnabled: false,
              secondaryEnabled: false,
              fingerRelaxEnabled: false,
              gravityStrength: resolved.gravityStrength * 0.25,
            }
          : {
              ...resolved,
              scrubPrerollSteps: mode === 'scrub' ? 12 : 16,
            },
        entry.secondaryState,
        {
          timeSec,
          mode: isDirect ? 'reset' : isScrubLike ? 'scrub' : 'play',
          poseEvaluator: poseEvaluatorFn,
          applyToBones: true,
        },
      );
    } else if (
      entry.secondaryState &&
      (entry.secondaryState.initialized || entry.secondaryState.hasAppliedAtCurrentTime)
    ) {
      resetSecondaryMotionState(entry.secondaryState);
    }

    // Step 5: V0.8 collision & joint-limit solver ALWAYS runs last as final authority
    solveCharacterConstraints(
      entry.root,
      entry.rig,
      entry.physicsProfile,
      entry.data.physicsConfig,
      entry.physicsState,
    );
    if (allowOverlayUpdate && entry.physicsOverlay?.group.visible) {
      entry.physicsOverlay.setProfile(entry.physicsProfile);
      entry.physicsOverlay.update(entry.data.physicsConfig);
    }
  }

  private disposeEntryIKMarkers(entry: ManagedEntry): void {
    for (const marker of entry.ikMarkers.values()) {
      (marker.material as THREE.Material).dispose();
      marker.removeFromParent();
    }
    entry.ikMarkers.clear();
    for (const pole of entry.ikPoleMarkers.values()) {
      (pole.material as THREE.Material).dispose();
      pole.removeFromParent();
    }
    entry.ikPoleMarkers.clear();
    if (entry.gazeMarker) {
      (entry.gazeMarker.material as THREE.Material).dispose();
      entry.gazeMarker.removeFromParent();
      entry.gazeMarker = undefined;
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
        const isActive =
          this.selectedId === entry.data.id &&
          this.activeGizmoTarget.kind === 'ikTarget' &&
          this.activeGizmoTarget.chainId === chainId;
        marker.scale.setScalar(isActive ? 1.35 : 1.0);
        (marker.material as THREE.MeshBasicMaterial).color.setHex(
          isActive ? 0xf59e0b : 0x34d399,
        );
      }
    }

    for (const [chainId, pole] of Array.from(entry.ikPoleMarkers.entries())) {
      const cfg = targets[chainId];
      if (!cfg || !cfg.enabled) {
        pole.visible = false;
      } else {
        const p = cfg.poleOffset ?? HUMANOID_IK_CHAINS[chainId].defaultPole;
        pole.visible = showOverlay;
        pole.position.set(p.x, p.y, p.z);
        const isActive =
          this.selectedId === entry.data.id &&
          this.activeGizmoTarget.kind === 'ikPole' &&
          this.activeGizmoTarget.chainId === chainId;
        pole.scale.setScalar(isActive ? 1.35 : 1.0);
        (pole.material as THREE.MeshBasicMaterial).color.setHex(
          isActive ? 0xf59e0b : 0x22d3ee,
        );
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
          opacity: 0.94,
          wireframe: true,
        });
        marker = new THREE.Mesh(this.ikMarkerGeometry, mat);
        marker.name = `IKTarget_${chainId}`;
        marker.renderOrder = 1005;
        marker.userData.isIKMarker = true;
        marker.userData.studioObjectId = entry.data.id;
        marker.userData.studioIKChainId = chainId;
        marker.userData.studioIKRole = 'target';
        entry.root.add(marker);
        entry.ikMarkers.set(chainId, marker);
      }
      marker.position.set(cfg.target.x, cfg.target.y, cfg.target.z);
      marker.visible = showOverlay;

      let pole = entry.ikPoleMarkers.get(chainId);
      if (!pole) {
        const pMat = new THREE.MeshBasicMaterial({
          color: 0x22d3ee,
          depthTest: false,
          depthWrite: false,
          transparent: true,
          opacity: 0.88,
        });
        pole = new THREE.Mesh(this.ikPoleGeometry, pMat);
        pole.name = `IKPole_${chainId}`;
        pole.renderOrder = 1004;
        pole.userData.isIKMarker = true;
        pole.userData.studioObjectId = entry.data.id;
        pole.userData.studioIKChainId = chainId;
        pole.userData.studioIKRole = 'pole';
        entry.root.add(pole);
        entry.ikPoleMarkers.set(chainId, pole);
      }
      const p = cfg.poleOffset ?? HUMANOID_IK_CHAINS[chainId].defaultPole;
      pole.position.set(p.x, p.y, p.z);
      pole.visible = showOverlay;
    }

    // Sync world-space 3D Gaze Target ring marker
    const gaze = entry.data.gazeTarget;
    if (gaze && gaze.enabled && entry.data.visible) {
      if (!entry.gazeMarker) {
        const gMat = new THREE.MeshBasicMaterial({
          color: 0xf472b6,
          depthTest: false,
          depthWrite: false,
          transparent: true,
          opacity: 0.92,
        });
        const gMesh = new THREE.Mesh(this.gazeMarkerGeometry, gMat);
        gMesh.name = `GazeTarget_${entry.data.id}`;
        gMesh.renderOrder = 1006;
        gMesh.userData.isGazeMarker = true;
        gMesh.userData.studioObjectId = entry.data.id;
        this.scene.add(gMesh);
        entry.gazeMarker = gMesh;
      }
      entry.gazeMarker.visible = true;
      entry.gazeMarker.position.set(gaze.target.x, gaze.target.y, gaze.target.z);
      const isGazeActive =
        this.selectedId === entry.data.id && this.activeGizmoTarget.kind === 'gazeTarget';
      entry.gazeMarker.scale.setScalar(isGazeActive ? 1.35 : 1.0);
      (entry.gazeMarker.material as THREE.MeshBasicMaterial).color.setHex(
        isGazeActive ? 0xf59e0b : 0xf472b6,
      );
    } else if (entry.gazeMarker) {
      entry.gazeMarker.visible = false;
    }
  }

  private applyEntryFaceAndMorphs(
    entry: ManagedEntry,
    faceOverride: FacePoseData | null,
    morphOverride: Record<string, number> | null,
  ): void {
    const baseFace = faceOverride ?? entry.data.facePose;
    let resolvedFace = baseFace ?? null;

    // Layer live 3D gaze tracking when enabled for this character
    const gaze = entry.data.gazeTarget;
    if (gaze && gaze.enabled && entry.data.kind === 'humanoid') {
      const headNode = entry.rig?.boneMap.get('Head') ?? entry.root;
      entry.root.updateMatrixWorld(true);
      headNode.getWorldPosition(_headWorldPos);
      headNode.getWorldQuaternion(_headWorldQuat);
      const gazeLook = computeGazeLookForTarget(
        { x: _headWorldPos.x, y: _headWorldPos.y, z: _headWorldPos.z },
        _headWorldQuat,
        gaze.target,
        {
          layout: entry.root.userData.faceLayout as ResolvedFaceLayout | undefined,
          headScale: entry.data.proportions?.headScale ?? 1,
        },
      );
      resolvedFace = composeFinalFacePose({
        basePose: baseFace ?? createDefaultFacePose(),
        gazeLook,
        gazeBlend: gaze.blend ?? 1,
      });
    }

    if (entry.data.kind === 'humanoid') {
      applyFacePoseToHumanoid(entry.root, resolvedFace ?? createDefaultFacePose());
    } else if (
      entry.data.kind === 'gltf' &&
      resolvedFace &&
      entry.rig?.info.facialMorphSummary &&
      entry.embeddedStatus === 'stopped'
    ) {
      applyMappedFaceToGLTF(entry.root, resolvedFace, entry.rig.info.facialMorphSummary);
    }

    const morphs = morphOverride ?? entry.data.morphWeights;
    if (morphs && Object.keys(morphs).length > 0) {
      applyMorphWeightsToObject(entry.root, morphs);
    }
  }

  private composeEntryPose(
    entry: ManagedEntry,
    animatedOverride: Record<string, BoneTransformData> | null,
    physicsContext?: PhysicsPassContext,
  ): void {
    if (!entry.rig) return;
    // Let active or paused GLTF embedded clips hold/drive their exact pose unimpeded
    if (entry.mixer && entry.activeAction && entry.embeddedStatus !== 'stopped') {
      entry.root.updateMatrixWorld(true);
      entry.boneOverlay?.update();
      entry.coordOverlay?.update();
      return;
    }

    this.resetEntryBonesToRest(entry);
    let poseSource: 'rest' | 'manual' | 'ik' | 'clip' = 'rest';

    // 1. Base manual resting pose
    if (entry.data.bonePoses && Object.keys(entry.data.bonePoses).length > 0) {
      for (const [boneName, pose] of Object.entries(entry.data.bonePoses)) {
        this.applySingleBonePose(entry, boneName, pose);
      }
      poseSource = 'manual';
    }

    // 2. Analytical 2-bone IK targets (procedural humanoid only)
    if (entry.rig.info.kind === 'humanoid_procedural' && entry.data.ikTargets) {
      entry.root.updateMatrixWorld(true);
      let anyIK = false;
      for (const [chainId, cfg] of Object.entries(entry.data.ikTargets) as Array<
        [IKChainId, IKTargetData | undefined]
      >) {
        if (cfg?.enabled) {
          solveChainOnRig(entry.root, entry.rig, chainId, cfg, false);
          anyIK = true;
        }
      }
      if (anyIK) poseSource = 'ik';
    }

    // 3. Timeline / blended clip bone poses override base/IK pose
    if (animatedOverride && Object.keys(animatedOverride).length > 0) {
      for (const [boneName, pose] of Object.entries(animatedOverride)) {
        this.applySingleBonePose(entry, boneName, pose);
      }
      poseSource = 'clip';
    }

    // 4 & 5. Authoritative V0.9 secondary motion + V0.8 collision & joint-limit solve
    entry.lastPoseSource = poseSource;
    this.applyEntryPhysics(entry, true, physicsContext);

    // 6. Facial animation, morphs, gaze & diagnostic overlays
    this.applyEntryFaceAndMorphs(
      entry,
      entry.lastAnimatedFacePose,
      entry.lastAnimatedMorphWeights,
    );
    this.syncEntryIKMarkers(entry);
    entry.root.updateMatrixWorld(true);
    entry.boneOverlay?.update();
    entry.coordOverlay?.update();
  }

  private pickAtPointer(event: PointerEvent): void {
    const rect = this.renderer.domElement.getBoundingClientRect();
    _pointerNdc.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    _pointerNdc.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

    _raycaster.setFromCamera(_pointerNdc, this.camera);

    // 0. Highest priority pick on visible interactive IK target / pole / gaze markers
    const ikHandleTargets: THREE.Object3D[] = [];
    this.entries.forEach((entry) => {
      if (!entry.data.visible) return;
      if (entry.gazeMarker && entry.gazeMarker.visible) {
        ikHandleTargets.push(entry.gazeMarker);
      }
      if (!entry.data.showSkeleton) return;
      for (const m of entry.ikMarkers.values()) {
        if (m.visible) ikHandleTargets.push(m);
      }
      for (const p of entry.ikPoleMarkers.values()) {
        if (p.visible) ikHandleTargets.push(p);
      }
    });
    if (ikHandleTargets.length > 0) {
      const ikHits = _raycaster.intersectObjects(ikHandleTargets, false);
      if (ikHits.length > 0) {
        const hitObj = ikHits[0].object;
        const oid = hitObj.userData?.studioObjectId;
        if (hitObj.userData?.isGazeMarker && typeof oid === 'string' && this.entries.has(oid)) {
          this.callbacks.onSelectObject(oid);
          this.callbacks.onSelectGazeTarget?.(oid);
          return;
        }
        const chainId = hitObj.userData?.studioIKChainId as IKChainId | undefined;
        const role = hitObj.userData?.studioIKRole as 'target' | 'pole' | undefined;
        if (typeof oid === 'string' && chainId && role && this.entries.has(oid)) {
          this.callbacks.onSelectObject(oid);
          this.callbacks.onSelectIKHandle?.(oid, chainId, role);
          return;
        }
      }
    }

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
        if (entry.coordOverlay) {
          entry.coordOverlay.dispose();
          entry.coordOverlay = null;
        }
        if (entry.physicsOverlay) {
          entry.physicsOverlay.dispose();
          entry.physicsOverlay = null;
        }
        invalidateCharacterPhysicsProfile(entry.root);
        invalidateSecondaryMotionProfile(entry.root);
        entry.physicsProfile = null;
        entry.physicsState = null;
        entry.secondaryProfile = null;
        entry.secondaryState = null;
        this.disposeEntryIKMarkers(entry);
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
        const prevSpeed = existing.data.embeddedClipSpeed;
        const prevLoop = existing.data.embeddedClipLoop;
        const prevPoses = existing.data.bonePoses;
        const prevIK = existing.data.ikTargets;
        const prevFace = existing.data.facePose;
        const prevMorphs = existing.data.morphWeights;
        const prevGaze = existing.data.gazeTarget;
        const prevProportions = existing.data.proportions;
        const prevAppearance = existing.data.appearance;
        const prevFaceStruct = existing.data.face;
        const prevPhysics = existing.data.physicsConfig;
        const prevSecondary = existing.data.secondaryMotionConfig;

        // V0.5: Rebuild procedural humanoid geometry & skeleton live when proportions change
        if (
          objData.kind === 'humanoid' &&
          !areProportionsEqual(prevProportions, objData.proportions)
        ) {
          const savedAnimBones = existing.lastAnimatedBonePoses;
          const savedAnimFace = existing.lastAnimatedFacePose;
          const savedAnimMorphs = existing.lastAnimatedMorphWeights;
          const wasCollidersVisible = Boolean(existing.physicsOverlay?.group.visible);
          if (existing.boneOverlay) {
            existing.boneOverlay.dispose();
            existing.boneOverlay = null;
          }
          if (existing.coordOverlay) {
            existing.coordOverlay.dispose();
            existing.coordOverlay = null;
          }
          if (existing.physicsOverlay) {
            existing.physicsOverlay.dispose();
            existing.physicsOverlay = null;
          }
          invalidateCharacterPhysicsProfile(existing.root);
          invalidateSecondaryMotionProfile(existing.root);
          invalidateCharacterEvaluationCache(existing.evalCache);
          existing.secondaryProfile = null;
          existing.secondaryState = null;
          this.disposeEntryIKMarkers(existing);
          this.scene.remove(existing.root);
          disposeObjectSubtree(existing.root);
          this.entries.delete(objData.id);

          const rebuiltRoot = createSampleHumanoid(
            objData.id,
            objData.color,
            objData.proportions,
            objData.appearance,
            objData.face,
          );
          this.mountEntry(objData, rebuiltRoot, []);
          const mounted = this.entries.get(objData.id);
          if (mounted) {
            if (mounted.physicsOverlay && wasCollidersVisible) {
              mounted.physicsOverlay.group.visible = true;
            }
            mounted.lastAnimatedBonePoses = savedAnimBones;
            mounted.lastAnimatedFacePose = savedAnimFace;
            mounted.lastAnimatedMorphWeights = savedAnimMorphs;
            if (mounted.rig) {
              this.composeEntryPose(mounted, savedAnimBones, {
                mode: 'seek',
                timeSec: this.currentTimelineSeconds,
              });
            }
            this.applyEntryFaceAndMorphs(mounted, savedAnimFace, savedAnimMorphs);
          }
          continue;
        }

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
        if (objData.kind === 'humanoid') {
          if (
            prevColor !== objData.color ||
            !areAppearancesEqual(prevAppearance, objData.appearance)
          ) {
            applyHumanoidAppearance(existing.root, objData.appearance, objData.color);
          }
          if (!areFacesEqual(prevFaceStruct, objData.face)) {
            const rebuildRes = rebuildHumanoidHead(existing.root, {
              face: objData.face,
              objectId: objData.id,
            });
            if (rebuildRes.rebuilt) {
              invalidateCharacterPhysicsProfile(existing.root);
              invalidateSecondaryMotionProfile(existing.root);
              invalidateCharacterEvaluationCache(existing.evalCache);
              if (existing.rig) {
                existing.physicsProfile = getCharacterPhysicsProfile(existing.root, existing.rig);
                existing.secondaryProfile = getSecondaryMotionProfile(existing.root, existing.rig);
                if (existing.physicsOverlay) {
                  existing.physicsOverlay.setProfile(existing.physicsProfile);
                }
              } else {
                existing.physicsProfile = null;
                existing.secondaryProfile = null;
              }
              this.applyEntryFaceAndMorphs(
                existing,
                existing.lastAnimatedFacePose,
                existing.lastAnimatedMorphWeights,
              );
            }
          }
        } else if (prevColor !== objData.color && objData.kind !== 'gltf') {
          applyObjectTint(existing.root, objData.color);
        }
        if (
          prevSpeed !== objData.embeddedClipSpeed &&
          typeof objData.embeddedClipSpeed === 'number' &&
          Number.isFinite(objData.embeddedClipSpeed)
        ) {
          existing.embeddedSpeed = Math.max(0.1, Math.min(3, objData.embeddedClipSpeed));
        }
        if (
          prevLoop !== objData.embeddedClipLoop &&
          typeof objData.embeddedClipLoop === 'boolean'
        ) {
          existing.embeddedLoop = objData.embeddedClipLoop;
        }
        if (prevClip !== objData.activeClipName || prevPlay !== objData.playEmbeddedClip) {
          this.syncEmbeddedClip(existing, false);
        }
        if (
          prevSecondary !== objData.secondaryMotionConfig &&
          existing.secondaryState &&
          !objData.secondaryMotionConfig?.enabled
        ) {
          resetSecondaryMotionState(existing.secondaryState);
        }
        if (
          !this.isDraggingGizmo &&
          existing.rig &&
          (prevPoses !== objData.bonePoses ||
            prevIK !== objData.ikTargets ||
            prevPhysics !== objData.physicsConfig ||
            prevSecondary !== objData.secondaryMotionConfig)
        ) {
          this.composeEntryPose(existing, existing.lastAnimatedBonePoses, {
            mode: prevSecondary !== objData.secondaryMotionConfig ? 'seek' : 'pause',
            timeSec: this.currentTimelineSeconds,
          });
        } else if (existing.boneOverlay && prevShowSkel !== objData.showSkeleton) {
          existing.boneOverlay.update();
          this.syncEntryIKMarkers(existing);
        }
        if (prevGaze !== objData.gazeTarget) {
          this.syncEntryIKMarkers(existing);
        }
        if (
          prevFace !== objData.facePose ||
          prevMorphs !== objData.morphWeights ||
          prevGaze !== objData.gazeTarget
        ) {
          this.applyEntryFaceAndMorphs(
            existing,
            existing.lastAnimatedFacePose,
            existing.lastAnimatedMorphWeights,
          );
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
          ? createSampleHumanoid(
              objData.id,
              objData.color,
              objData.proportions,
              objData.appearance,
              objData.face,
            )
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
      if (existing.coordOverlay) {
        existing.coordOverlay.dispose();
        existing.coordOverlay = null;
      }
      if (existing.physicsOverlay) {
        existing.physicsOverlay.dispose();
        existing.physicsOverlay = null;
      }
      this.disposeEntryIKMarkers(existing);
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
    let coordOverlay: CoordinateDiagnosticHandle | null = null;
    let physicsProfile: CharacterPhysicsProfile | null = null;
    let physicsState: PhysicsSolverState | null = null;
    let physicsOverlay: PhysicsDebugOverlayHandle | null = null;
    let secondaryProfile: SecondaryMotionProfile | null = null;
    let secondaryState: SecondaryMotionState | null = null;
    if (rig) {
      boneOverlay = createBoneOverlay(objData.id, root, rig);
      boneOverlay.group.visible = Boolean(objData.showSkeleton);
      root.add(boneOverlay.group);
      coordOverlay = createCoordinateDiagnosticOverlay(objData.id, root, rig);
      coordOverlay.group.visible = false;
      root.add(coordOverlay.group);
      if (rig.info.kind === 'humanoid_procedural') {
        physicsProfile = getCharacterPhysicsProfile(root, rig);
        physicsState = createPhysicsSolverState();
        secondaryProfile = getSecondaryMotionProfile(root, rig);
        secondaryState = createSecondaryMotionState();
        physicsOverlay = createPhysicsDebugOverlay(root, rig, physicsProfile);
        physicsOverlay.group.visible = false;
        root.add(physicsOverlay.group);
      }
    }

    const initialSpeed =
      typeof objData.embeddedClipSpeed === 'number' && Number.isFinite(objData.embeddedClipSpeed)
        ? Math.max(0.1, Math.min(3, objData.embeddedClipSpeed))
        : 1;
    const initialLoop =
      typeof objData.embeddedClipLoop === 'boolean' ? objData.embeddedClipLoop : true;

    const entry: ManagedEntry = {
      data: objData,
      root,
      mixer,
      clips,
      activeAction: null,
      activeClipKey: null,
      embeddedStatus: 'stopped',
      embeddedTimeSec: 0,
      embeddedDurationSec: 0,
      embeddedSpeed: initialSpeed,
      embeddedLoop: initialLoop,
      rig,
      boneOverlay,
      coordOverlay,
      physicsProfile,
      physicsState,
      physicsOverlay,
      secondaryProfile,
      secondaryState,
      evalCache: createCharacterEvaluationCache(),
      ikMarkers: new Map(),
      ikPoleMarkers: new Map(),
      lastAnimatedBonePoses: null,
      lastAnimatedFacePose: null,
      lastAnimatedMorphWeights: null,
    };
    this.entries.set(objData.id, entry);
    this.syncEmbeddedClip(entry, true);

    if (rig) {
      this.composeEntryPose(entry, null, {
        mode: 'pause',
        timeSec: this.currentTimelineSeconds,
      });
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

  private getClipDisplayName(clip: THREE.AnimationClip): string {
    return clip.name || 'Unnamed Clip';
  }

  private findEmbeddedClip(entry: ManagedEntry, clipName: string | null): THREE.AnimationClip | null {
    if (entry.clips.length === 0) return null;
    if (!clipName) return entry.clips[0];
    return entry.clips.find((c) => this.getClipDisplayName(c) === clipName) ?? entry.clips[0];
  }

  private buildEmbeddedPlaybackState(entry: ManagedEntry): EmbeddedPlaybackState {
    return {
      status: entry.embeddedStatus,
      clipName: entry.activeClipKey ?? entry.data.activeClipName ?? null,
      timeSec: roundNum(entry.embeddedTimeSec, 3),
      durationSec: roundNum(entry.embeddedDurationSec, 3),
      speed: roundNum(entry.embeddedSpeed, 2),
      loop: entry.embeddedLoop,
    };
  }

  private emitEmbeddedPlaybackState(
    objectId: string,
    entry: ManagedEntry,
    force = false,
  ): void {
    if (!this.callbacks.onEmbeddedPlaybackChange || entry.data.kind !== 'gltf') return;
    const now = performance.now();
    if (!force && entry.lastEmbeddedEmitMs !== undefined && now - entry.lastEmbeddedEmitMs < 95) {
      return;
    }
    entry.lastEmbeddedEmitMs = now;
    this.callbacks.onEmbeddedPlaybackChange(objectId, this.buildEmbeddedPlaybackState(entry));
  }

  private syncEmbeddedClip(entry: ManagedEntry, isInitialMount = false): void {
    if (!entry.mixer || entry.clips.length === 0) {
      if (isInitialMount && entry.data.kind === 'gltf') {
        this.emitEmbeddedPlaybackState(entry.data.id, entry, true);
      }
      return;
    }

    const requestedName = entry.data.activeClipName ?? this.getClipDisplayName(entry.clips[0]);
    const shouldPlay = Boolean(entry.data.playEmbeddedClip && requestedName);

    if (!shouldPlay) {
      const hadActive = Boolean(entry.activeAction || entry.embeddedStatus !== 'stopped');
      if (entry.activeAction) {
        entry.activeAction.stop();
        entry.mixer.stopAllAction();
        entry.activeAction = null;
        entry.activeClipKey = null;
      }
      entry.embeddedStatus = 'stopped';
      entry.embeddedTimeSec = 0;
      if (hadActive || isInitialMount) {
        this.emitEmbeddedPlaybackState(entry.data.id, entry, true);
      }
      return;
    }

    const clipChanged = entry.activeClipKey !== requestedName;
    const clip = this.findEmbeddedClip(entry, requestedName);
    if (!clip) return;
    const resolvedName = this.getClipDisplayName(clip);
    const clipDuration = Number.isFinite(clip.duration) ? Math.max(0, clip.duration) : 0;

    if (clipChanged || !entry.activeAction) {
      entry.mixer.stopAllAction();
      const action = entry.mixer.clipAction(clip);
      action.setLoop(THREE.LoopRepeat, Infinity);
      action.clampWhenFinished = false;
      action.setEffectiveTimeScale(1);
      action.setEffectiveWeight(1);
      action.reset().play();
      entry.activeAction = action;
      entry.activeClipKey = resolvedName;
      entry.embeddedDurationSec = clipDuration;
      entry.embeddedTimeSec = 0;
    }

    if (isInitialMount || clipChanged || entry.embeddedStatus === 'stopped') {
      entry.embeddedStatus = 'playing';
      this.lastClockMs = performance.now();
    }

    entry.mixer.setTime(entry.embeddedTimeSec);
    entry.root.updateMatrixWorld(true);
    entry.boneOverlay?.update();
    entry.coordOverlay?.update();
    this.emitEmbeddedPlaybackState(entry.data.id, entry, true);
  }

  /**
   * Direct high-frequency transform & skeleton pose override used during timeline playback
   * without triggering full React state reconciliation on every frame.
   */
  public applyTimelineTransforms(
    transforms: Record<string, TransformData>,
    timeSeconds: number,
    bonePosesByObject?: Record<string, Record<string, BoneTransformData> | null>,
    facePosesByObject?: Record<string, FacePoseData | null>,
    morphWeightsByObject?: Record<string, Record<string, number> | null>,
    options?: TimelineEvalOptions,
  ): void {
    this.currentTimelineSeconds = timeSeconds;
    const evalMode: TimelineEvalMode = options?.mode ?? 'play';

    this.entries.forEach((entry, id) => {
      const next = transforms[id];
      const isDraggingThisObj =
        this.isDraggingGizmo &&
        this.selectedId === id &&
        this.activeGizmoTarget.kind === 'object' &&
        !this.selectedBoneName;
      if (next && !isDraggingThisObj) {
        this.applyTransformToObject(entry.root, next);
      }

      if (facePosesByObject && id in facePosesByObject) {
        entry.lastAnimatedFacePose = facePosesByObject[id] ?? null;
      }
      if (morphWeightsByObject && id in morphWeightsByObject) {
        entry.lastAnimatedMorphWeights = morphWeightsByObject[id] ?? null;
      }

      const isDraggingThisBone =
        this.isDraggingGizmo &&
        this.selectedId === id &&
        Boolean(this.selectedBoneName);

      if (entry.mixer && entry.activeAction && entry.embeddedStatus !== 'stopped') {
        // Never overwrite bones while the user is actively dragging a bone gizmo,
        // and never let the global 120-frame timeline cut off independent GLB playback.
        if (!isDraggingThisBone && (evalMode === 'scrub' || evalMode === 'seek')) {
          const clipDuration = entry.embeddedDurationSec;
          const t =
            clipDuration > 0
              ? entry.embeddedLoop
                ? ((timeSeconds % clipDuration) + clipDuration) % clipDuration
                : Math.min(clipDuration, Math.max(0, timeSeconds))
              : 0;
          entry.embeddedTimeSec = t;
          entry.mixer.setTime(t);
          entry.root.updateMatrixWorld(true);
          entry.boneOverlay?.update();
          entry.coordOverlay?.update();
          this.applyEntryFaceAndMorphs(
            entry,
            entry.lastAnimatedFacePose,
            entry.lastAnimatedMorphWeights,
          );
          this.emitEmbeddedPlaybackState(id, entry, true);
        }
      } else if (entry.rig && bonePosesByObject && id in bonePosesByObject) {
        const animatedBones = bonePosesByObject[id] ?? null;
        entry.lastAnimatedBonePoses = animatedBones;
        const isDraggingRigHandle =
          this.isDraggingGizmo &&
          this.selectedId === id &&
          (Boolean(this.selectedBoneName) ||
            this.activeGizmoTarget.kind === 'ikTarget' ||
            this.activeGizmoTarget.kind === 'ikPole');
        if (!isDraggingRigHandle) {
          const det = options?.deterministic;
          if (
            det &&
            entry.rig.info.kind === 'humanoid_procedural' &&
            entry.physicsProfile &&
            entry.physicsState
          ) {
            if (entry.data.secondaryMotionConfig?.enabled && !entry.secondaryProfile) {
              entry.secondaryProfile = getSecondaryMotionProfile(entry.root, entry.rig);
            }
            if (entry.data.secondaryMotionConfig?.enabled && !entry.secondaryState) {
              entry.secondaryState = createSecondaryMotionState();
            }
            const preEval =
              next
                ? {
                    transform: next,
                    bonePoses: animatedBones,
                    facePose: entry.lastAnimatedFacePose,
                    morphWeights: entry.lastAnimatedMorphWeights,
                  }
                : undefined;
            const detResult = evaluateProceduralCharacterPose(
              entry.root,
              entry.rig,
              entry.data,
              det.tracks[id],
              entry.physicsProfile,
              entry.physicsState,
              entry.secondaryProfile,
              entry.secondaryState,
              entry.evalCache,
              {
                frame: det.frame,
                fps: det.fps,
                durationFrames: det.durationFrames,
                loop: det.loop,
                objectIndex: det.objectIndices[id] ?? 0,
                allClips: det.allClips,
                blendPreview: det.blendPreview,
                isSelected: det.selectedObjectId === id,
                isDirectManipulation: evalMode === 'pose',
                preEvaluatedFrame: preEval,
                applyFaceAndMorphs: false,
                onPoseSource: (src) => {
                  entry.lastPoseSource = src;
                },
              },
            );
            // Apply face, gaze (against final post-physics Head), and morphs consistently
            this.applyEntryFaceAndMorphs(
              entry,
              detResult.evaluated.facePose,
              detResult.evaluated.morphWeights,
            );
            if (entry.physicsOverlay?.group.visible && entry.physicsProfile) {
              entry.physicsOverlay.setProfile(entry.physicsProfile);
              entry.physicsOverlay.update(entry.data.physicsConfig);
            }
            this.syncEntryIKMarkers(entry);
            entry.boneOverlay?.update();
            entry.coordOverlay?.update();
          } else {
            this.composeEntryPose(entry, animatedBones, {
              mode: evalMode,
              timeSec: timeSeconds,
              poseEvaluator: options?.poseEvaluator,
            });
          }
        }
      } else {
        this.applyEntryFaceAndMorphs(
          entry,
          entry.lastAnimatedFacePose,
          entry.lastAnimatedMorphWeights,
        );
        if (entry.boneOverlay && entry.data.showSkeleton) {
          entry.boneOverlay.update();
        }
        entry.coordOverlay?.update();
      }
    });

    this.updateSelectionHelper();
    this.requestRender();
  }

  public applyFacePoseImmediate(objectId: string, facePose: FacePoseData): void {
    const entry = this.entries.get(objectId);
    if (!entry) return;
    entry.lastAnimatedFacePose = facePose;
    if (entry.data.kind === 'humanoid') {
      applyFacePoseToHumanoid(entry.root, facePose);
    } else if (entry.data.kind === 'gltf' && entry.rig?.info.facialMorphSummary) {
      applyMappedFaceToGLTF(entry.root, facePose, entry.rig.info.facialMorphSummary);
    }
    this.requestRender();
  }

  public applyMorphWeightsImmediate(
    objectId: string,
    morphWeights: Record<string, number>,
  ): void {
    const entry = this.entries.get(objectId);
    if (!entry) return;
    entry.lastAnimatedMorphWeights = morphWeights;
    applyMorphWeightsToObject(entry.root, morphWeights);
    this.requestRender();
  }

  public setActiveGizmoTarget(objectId: string | null, target: ActiveRigGizmoTarget): void {
    this.activeGizmoTarget = target;
    if (this.selectedId && this.selectedId !== objectId) {
      this.entries.get(this.selectedId)?.boneOverlay?.setHighlight(null);
    }
    this.selectedId = objectId;
    const entry = objectId ? this.entries.get(objectId) : undefined;
    if (target.kind === 'bone') {
      this.selectedBoneName = target.boneName;
      entry?.boneOverlay?.setHighlight(target.boneName);
    } else {
      this.selectedBoneName = null;
      entry?.boneOverlay?.setHighlight(null);
    }
    if (entry) {
      this.syncEntryIKMarkers(entry);
      this.attachGizmo(entry);
    } else {
      this.transformControls.detach();
    }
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
    const captureAllTranslations = entry.rig.info.kind === 'gltf_skeleton';
    const out: Record<string, BoneTransformData> = {};
    for (const info of entry.rig.info.bones) {
      const pose = this.readBonePose(entry, info.name, captureAllTranslations);
      if (pose) out[info.name] = pose;
    }
    return out;
  }

  public isEmbeddedClipActive(objectId: string): boolean {
    const entry = this.entries.get(objectId);
    return Boolean(entry && entry.mixer && entry.activeAction && entry.embeddedStatus !== 'stopped');
  }

  public getEmbeddedClips(objectId: string): EmbeddedClipInfo[] {
    const entry = this.entries.get(objectId);
    if (!entry) return [];
    return entry.clips.map((clip) => ({
      name: this.getClipDisplayName(clip),
      duration: Number.isFinite(clip.duration) ? Math.max(0, roundNum(clip.duration, 3)) : 0,
    }));
  }

  public getEmbeddedPlaybackState(objectId: string): EmbeddedPlaybackState | null {
    const entry = this.entries.get(objectId);
    if (!entry || entry.data.kind !== 'gltf') return null;
    return this.buildEmbeddedPlaybackState(entry);
  }

  public playEmbeddedClip(objectId: string, clipName?: string | null): void {
    const entry = this.entries.get(objectId);
    if (!entry || !entry.mixer || entry.clips.length === 0) return;

    const targetName =
      clipName !== undefined
        ? clipName
        : entry.activeClipKey ?? entry.data.activeClipName ?? this.getClipDisplayName(entry.clips[0]);
    const clip = this.findEmbeddedClip(entry, targetName);
    if (!clip) return;
    const resolvedName = this.getClipDisplayName(clip);
    const clipDuration = Number.isFinite(clip.duration) ? Math.max(0, clip.duration) : 0;

    const isSameClip = entry.activeClipKey === resolvedName && Boolean(entry.activeAction);
    const wasPaused = isSameClip && entry.embeddedStatus === 'paused';
    const reachedEnd =
      clipDuration > 0 && entry.embeddedTimeSec >= Math.max(0, clipDuration - 1e-4);

    if (!isSameClip) {
      entry.mixer.stopAllAction();
      const action = entry.mixer.clipAction(clip);
      action.setLoop(THREE.LoopRepeat, Infinity);
      action.clampWhenFinished = false;
      action.setEffectiveTimeScale(1);
      action.setEffectiveWeight(1);
      action.reset().play();
      entry.activeAction = action;
      entry.activeClipKey = resolvedName;
      entry.embeddedDurationSec = clipDuration;
      entry.embeddedTimeSec = 0;
    } else if (!wasPaused || reachedEnd) {
      entry.embeddedTimeSec = 0;
    }

    entry.embeddedStatus = 'playing';
    entry.data = {
      ...entry.data,
      activeClipName: resolvedName,
      playEmbeddedClip: true,
    };
    entry.mixer.setTime(entry.embeddedTimeSec);
    entry.root.updateMatrixWorld(true);
    entry.boneOverlay?.update();
    entry.coordOverlay?.update();
    this.updateSelectionHelper();
    this.lastClockMs = performance.now();
    this.emitEmbeddedPlaybackState(objectId, entry, true);
    this.requestRender();
  }

  public pauseEmbeddedClip(objectId: string): void {
    const entry = this.entries.get(objectId);
    if (!entry || !entry.mixer || !entry.activeAction) return;
    if (entry.embeddedStatus === 'stopped') return;
    entry.embeddedStatus = 'paused';
    // Hold exact current mixer pose
    entry.mixer.setTime(entry.embeddedTimeSec);
    entry.root.updateMatrixWorld(true);
    entry.boneOverlay?.update();
    entry.coordOverlay?.update();
    this.emitEmbeddedPlaybackState(objectId, entry, true);
    this.requestRender();
  }

  public stopEmbeddedClip(objectId: string): void {
    const entry = this.entries.get(objectId);
    if (!entry) return;
    if (entry.activeAction) {
      entry.activeAction.stop();
      entry.mixer?.stopAllAction();
      entry.activeAction = null;
      entry.activeClipKey = null;
    }
    entry.embeddedStatus = 'stopped';
    entry.embeddedTimeSec = 0;
    entry.data = {
      ...entry.data,
      playEmbeddedClip: false,
    };
    if (entry.rig) {
      this.composeEntryPose(entry, entry.lastAnimatedBonePoses, {
        mode: 'pause',
        timeSec: this.currentTimelineSeconds,
      });
    }
    this.updateSelectionHelper();
    this.emitEmbeddedPlaybackState(objectId, entry, true);
    this.requestRender();
  }

  public seekEmbeddedClip(objectId: string, timeSec: number): void {
    const entry = this.entries.get(objectId);
    if (!entry || !entry.mixer || entry.clips.length === 0) return;

    if (!entry.activeAction) {
      const targetName =
        entry.data.activeClipName ?? this.getClipDisplayName(entry.clips[0]);
      const clip = this.findEmbeddedClip(entry, targetName);
      if (!clip) return;
      const action = entry.mixer.clipAction(clip);
      action.setLoop(THREE.LoopRepeat, Infinity);
      action.clampWhenFinished = false;
      action.setEffectiveTimeScale(1);
      action.setEffectiveWeight(1);
      action.reset().play();
      entry.activeAction = action;
      entry.activeClipKey = this.getClipDisplayName(clip);
      entry.embeddedDurationSec = Number.isFinite(clip.duration)
        ? Math.max(0, clip.duration)
        : 0;
      entry.embeddedStatus = 'paused';
      entry.data = {
        ...entry.data,
        activeClipName: entry.activeClipKey,
        playEmbeddedClip: true,
      };
    }

    const dur = entry.embeddedDurationSec;
    const clamped = Number.isFinite(timeSec)
      ? dur > 0
        ? Math.min(dur, Math.max(0, timeSec))
        : 0
      : 0;
    entry.embeddedTimeSec = clamped;
    entry.mixer.setTime(clamped);
    entry.root.updateMatrixWorld(true);
    entry.boneOverlay?.update();
    entry.coordOverlay?.update();
    this.updateSelectionHelper();
    this.emitEmbeddedPlaybackState(objectId, entry, true);
    this.requestRender();
  }

  public setEmbeddedPlaybackOptions(
    objectId: string,
    options: { speed?: number; loop?: boolean },
  ): void {
    const entry = this.entries.get(objectId);
    if (!entry || entry.data.kind !== 'gltf') return;
    if (typeof options.speed === 'number' && Number.isFinite(options.speed)) {
      entry.embeddedSpeed = Math.max(0.1, Math.min(3, options.speed));
      entry.data = { ...entry.data, embeddedClipSpeed: entry.embeddedSpeed };
    }
    if (typeof options.loop === 'boolean') {
      entry.embeddedLoop = options.loop;
      entry.data = { ...entry.data, embeddedClipLoop: entry.embeddedLoop };
    }
    this.emitEmbeddedPlaybackState(objectId, entry, true);
    this.requestRender();
  }

  /**
   * Captures the complete current pose (all rotations and translations for GLTF skeletons),
   * stops the embedded animation without snapping unedited bones to rest, and applies an
   * optional override for the bone being edited.
   */
  public captureAndStopEmbeddedClip(
    objectId: string,
    overrideBoneName?: string,
    overridePose?: BoneTransformData,
  ): Record<string, BoneTransformData> | null {
    const entry = this.entries.get(objectId);
    if (!entry || !entry.rig) return null;

    const captured = this.getAllLiveBonePoses(objectId);
    if (!captured) return null;
    if (overrideBoneName && overridePose) {
      captured[overrideBoneName] = {
        rotation: { ...overridePose.rotation },
        ...(overridePose.position ? { position: { ...overridePose.position } } : {}),
      };
    }

    if (entry.activeAction) {
      entry.activeAction.stop();
      entry.mixer?.stopAllAction();
      entry.activeAction = null;
      entry.activeClipKey = null;
    }
    entry.embeddedStatus = 'stopped';
    entry.embeddedTimeSec = 0;
    entry.data = {
      ...entry.data,
      playEmbeddedClip: false,
      bonePoses: captured,
    };

    this.composeEntryPose(entry, null, {
      mode: 'pose',
      timeSec: this.currentTimelineSeconds,
      isDirectManipulation: true,
    });
    this.updateSelectionHelper();
    this.emitEmbeddedPlaybackState(objectId, entry, true);
    this.requestRender();
    return captured;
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
    entry.lastPoseSource = 'ik';
    const solved = solveChainOnRig(entry.root, entry.rig, chainId, ikData, false);
    this.applyEntryPhysics(entry, true, {
      mode: 'pose',
      timeSec: this.currentTimelineSeconds,
      isDirectManipulation: true,
    });
    entry.root.updateMatrixWorld(true);
    entry.boneOverlay?.update();
    entry.coordOverlay?.update();
    this.requestRender();
    if (!solved) return null;
    const constrained: Record<string, BoneTransformData> = {};
    for (const boneName of Object.keys(solved)) {
      const live = this.readBonePose(entry, boneName);
      if (live) constrained[boneName] = live;
    }
    return Object.keys(constrained).length > 0 ? constrained : solved;
  }

  public diagnoseArmTorso(objectId: string): ArmClearanceReport[] | null {
    const entry = this.entries.get(objectId);
    if (!entry || !entry.rig || entry.rig.info.kind !== 'humanoid_procedural') return null;
    return diagnoseArmTorsoClearance(entry.root, entry.rig, entry.lastPoseSource ?? 'unknown');
  }

  public getAnatomyReport(objectId: string): AnatomyDiagnosticReport | null {
    const entry = this.entries.get(objectId);
    if (!entry || !entry.rig) return null;
    return getAnatomyDiagnosticReport(entry.root, entry.rig);
  }

  public setCoordinateDiagnosticsVisible(objectId: string, visible: boolean): void {
    const entry = this.entries.get(objectId);
    if (!entry || !entry.coordOverlay) return;
    entry.coordOverlay.group.visible = visible;
    if (visible) entry.coordOverlay.update();
    this.requestRender();
  }

  public setPhysicsCollidersVisible(objectId: string, visible: boolean): void {
    const entry = this.entries.get(objectId);
    if (!entry || !entry.physicsOverlay) return;
    entry.physicsOverlay.group.visible = visible;
    if (visible) {
      entry.physicsOverlay.setProfile(entry.physicsProfile);
      entry.physicsOverlay.update(entry.data.physicsConfig);
    }
    this.requestRender();
  }

  public setSelectedObject(objectId: string | null): void {
    if (this.selectedId !== objectId) {
      // Clear highlight on previous object's skeleton overlay
      const prevEntry = this.selectedId ? this.entries.get(this.selectedId) : undefined;
      prevEntry?.boneOverlay?.setHighlight(null);
      this.selectedBoneName = null;
      this.activeGizmoTarget = { kind: 'object' };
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
      this.activeGizmoTarget = { kind: 'bone', boneName };
      entry.boneOverlay?.setHighlight(boneName);
      this.syncEntryIKMarkers(entry);
      this.attachGizmo(entry);
    } else {
      this.selectedBoneName = null;
      this.activeGizmoTarget = { kind: 'object' };
      entry?.boneOverlay?.setHighlight(null);
      if (entry) {
        this.syncEntryIKMarkers(entry);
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
    entry.lastPoseSource = 'manual';
    this.applySingleBonePose(entry, boneName, pose);
    this.applyEntryPhysics(entry, true, {
      mode: 'pose',
      timeSec: this.currentTimelineSeconds,
      isDirectManipulation: true,
    });
    entry.root.updateMatrixWorld(true);
    entry.boneOverlay?.update();
    entry.coordOverlay?.update();
    this.updateSelectionHelper();
    this.requestRender();
  }

  private attachGizmo(entry: ManagedEntry): void {
    if (this.transformMode === 'select' || !entry.data.visible) {
      this.transformControls.detach();
      return;
    }

    if (this.activeGizmoTarget.kind === 'gazeTarget' && entry.gazeMarker && entry.gazeMarker.visible) {
      this.transformControls.setMode('translate');
      this.transformControls.setSpace('world');
      this.transformControls.attach(entry.gazeMarker);
      return;
    }

    if (
      this.activeGizmoTarget.kind === 'ikTarget' ||
      this.activeGizmoTarget.kind === 'ikPole'
    ) {
      const chainId = this.activeGizmoTarget.chainId;
      const marker =
        this.activeGizmoTarget.kind === 'ikTarget'
          ? entry.ikMarkers.get(chainId)
          : entry.ikPoleMarkers.get(chainId);
      if (marker && marker.visible) {
        this.transformControls.setMode('translate');
        this.transformControls.setSpace('local');
        this.transformControls.attach(marker);
        return;
      }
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

  public getRenderCanvas(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  public isMobileViewport(): boolean {
    return this.isCoarsePointer;
  }

  public isExporting(): boolean {
    return this.exporting;
  }

  /**
   * Captures the exact renderer, camera, overlay, and embedded GLB playback state
   * so offline video export can temporarily reconfigure output dimensions and
   * restore everything losslessly afterward.
   */
  public captureRenderState(): ExportRenderStateSnapshot {
    const size = new THREE.Vector2();
    this.renderer.getSize(size);
    const boneOverlayVisible: Record<string, boolean> = {};
    const coordOverlayVisible: Record<string, boolean> = {};
    const physicsOverlayVisible: Record<string, boolean> = {};
    const ikMarkerVisible: Record<string, Array<[IKChainId, boolean]>> = {};
    const ikPoleVisible: Record<string, Array<[IKChainId, boolean]>> = {};
    const gazeMarkerVisible: Record<string, boolean> = {};
    const embeddedStates: ExportRenderStateSnapshot['embeddedStates'] = {};

    this.entries.forEach((entry, id) => {
      if (entry.boneOverlay) boneOverlayVisible[id] = entry.boneOverlay.group.visible;
      if (entry.coordOverlay) coordOverlayVisible[id] = entry.coordOverlay.group.visible;
      if (entry.physicsOverlay) physicsOverlayVisible[id] = entry.physicsOverlay.group.visible;
      ikMarkerVisible[id] = Array.from(entry.ikMarkers.entries()).map(([k, m]) => [k, m.visible]);
      ikPoleVisible[id] = Array.from(entry.ikPoleMarkers.entries()).map(([k, m]) => [k, m.visible]);
      if (entry.gazeMarker) gazeMarkerVisible[id] = entry.gazeMarker.visible;
      if (entry.data.kind === 'gltf') {
        embeddedStates[id] = {
          status: entry.embeddedStatus,
          timeSec: entry.embeddedTimeSec,
          clipKey: entry.activeClipKey,
          speed: entry.embeddedSpeed,
          loop: entry.embeddedLoop,
        };
      }
    });

    return {
      width: Math.max(1, size.x),
      height: Math.max(1, size.y),
      pixelRatio: this.renderer.getPixelRatio(),
      cameraAspect: this.camera.aspect,
      gridMajorVisible: this.gridMajor.visible,
      gridMinorVisible: this.gridMinor.visible,
      transformHelperVisible: this.transformHelper.visible,
      selectionBoxVisible: this.selectionBox ? this.selectionBox.visible : false,
      timelineSeconds: this.currentTimelineSeconds,
      shadowAutoUpdate: this.renderer.shadowMap.autoUpdate,
      boneOverlayVisible,
      coordOverlayVisible,
      physicsOverlayVisible,
      ikMarkerVisible,
      ikPoleVisible,
      gazeMarkerVisible,
      embeddedStates,
    };
  }

  /**
   * Prepares the live Three.js renderer for deterministic offline frame rendering
   * at the exact output pixel dimensions (pixelRatio = 1, clean editor chrome hidden).
   * Pauses background RAF draws so nothing overwrites exported frames.
   */
  public prepareForExport(options: {
    width: number;
    height: number;
    showGrid: boolean;
    showSkeletons: boolean;
  }): void {
    this.exporting = true;
    window.cancelAnimationFrame(this.frameId);
    window.clearTimeout(this.frameId);
    this.renderBusy = false;
    this.renderDirty = false;

    const w = Math.max(2, Math.round(options.width));
    const h = Math.max(2, Math.round(options.height));

    // Set exact drawing buffer resolution without modifying CSS layout box visually more than needed
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();

    // Hide editor-only gizmos, selection outlines, and diagnostic overlays
    this.transformHelper.visible = false;
    if (this.selectionBox) this.selectionBox.visible = false;
    this.gridMajor.visible = options.showGrid;
    this.gridMinor.visible = options.showGrid;

    this.entries.forEach((entry) => {
      if (entry.boneOverlay) {
        entry.boneOverlay.group.visible = Boolean(options.showSkeletons && entry.data.showSkeleton && entry.data.visible);
      }
      if (entry.coordOverlay) entry.coordOverlay.group.visible = false;
      if (entry.physicsOverlay) entry.physicsOverlay.group.visible = false;
      for (const m of entry.ikMarkers.values()) m.visible = false;
      for (const p of entry.ikPoleMarkers.values()) p.visible = false;
      if (entry.gazeMarker) entry.gazeMarker.visible = false;
    });

    this.renderer.shadowMap.autoUpdate = true;
  }

  /**
   * Evaluates and renders ONE exact deterministic frame synchronously to the WebGL canvas.
   * - Procedural humanoid characters use the authoritative Phase 3 frameEvaluator on the 1/60s lattice.
   * - Imported GLB characters with active embedded clips sample their AnimationMixer deterministically
   *   at `exportElapsedSec * embeddedSpeed` (independent of wall-clock or RAF).
   */
  public renderDeterministicExportFrame(
    transforms: Record<string, TransformData>,
    timelineTimeSec: number,
    bonePosesByObject: Record<string, Record<string, BoneTransformData> | null>,
    facePosesByObject: Record<string, FacePoseData | null>,
    morphWeightsByObject: Record<string, Record<string, number> | null>,
    det: DeterministicEvalContext,
    exportElapsedSec: number,
    options?: { showSkeletons?: boolean },
  ): void {
    this.currentTimelineSeconds = timelineTimeSec;

    this.entries.forEach((entry, id) => {
      const next = transforms[id];
      if (next) {
        this.applyTransformToObject(entry.root, next);
      }
      entry.lastAnimatedFacePose = facePosesByObject[id] ?? null;
      entry.lastAnimatedMorphWeights = morphWeightsByObject[id] ?? null;

      // Separate pipeline for imported GLB characters with embedded animation clips
      if (entry.mixer && entry.clips.length > 0 && entry.data.kind === 'gltf') {
        const shouldSampleEmbedded =
          Boolean(entry.activeAction && entry.embeddedStatus !== 'stopped') ||
          Boolean(entry.data.playEmbeddedClip && entry.data.activeClipName);
        if (shouldSampleEmbedded) {
          if (!entry.activeAction) {
            const clip = this.findEmbeddedClip(entry, entry.data.activeClipName ?? null);
            if (clip) {
              entry.mixer.stopAllAction();
              const action = entry.mixer.clipAction(clip);
              action.setLoop(THREE.LoopRepeat, Infinity);
              action.clampWhenFinished = false;
              action.setEffectiveTimeScale(1);
              action.setEffectiveWeight(1);
              action.reset().play();
              entry.activeAction = action;
              entry.activeClipKey = this.getClipDisplayName(clip);
              entry.embeddedDurationSec = Number.isFinite(clip.duration) ? Math.max(0, clip.duration) : 0;
            }
          }
          const dur = entry.embeddedDurationSec;
          const rawT = Math.max(0, exportElapsedSec) * entry.embeddedSpeed;
          const sampleT =
            dur > 0
              ? entry.embeddedLoop
                ? rawT % dur
                : Math.min(dur, rawT)
              : rawT;
          entry.mixer.setTime(sampleT);
          entry.root.updateMatrixWorld(true);
          if (options?.showSkeletons && entry.boneOverlay?.group.visible) {
            entry.boneOverlay.update();
          }
          this.applyEntryFaceAndMorphs(
            entry,
            entry.lastAnimatedFacePose,
            entry.lastAnimatedMorphWeights,
          );
          return;
        }
      }

      if (
        entry.rig &&
        entry.rig.info.kind === 'humanoid_procedural' &&
        entry.physicsProfile &&
        entry.physicsState
      ) {
        if (entry.data.secondaryMotionConfig?.enabled && !entry.secondaryProfile) {
          entry.secondaryProfile = getSecondaryMotionProfile(entry.root, entry.rig);
        }
        if (entry.data.secondaryMotionConfig?.enabled && !entry.secondaryState) {
          entry.secondaryState = createSecondaryMotionState();
        }
        const preEval = next
          ? {
              transform: next,
              bonePoses: bonePosesByObject[id] ?? null,
              facePose: entry.lastAnimatedFacePose,
              morphWeights: entry.lastAnimatedMorphWeights,
            }
          : undefined;
        const detResult = evaluateProceduralCharacterPose(
          entry.root,
          entry.rig,
          entry.data,
          det.tracks[id],
          entry.physicsProfile,
          entry.physicsState,
          entry.secondaryProfile,
          entry.secondaryState,
          entry.evalCache,
          {
            frame: det.frame,
            fps: det.fps,
            durationFrames: det.durationFrames,
            loop: det.loop,
            objectIndex: det.objectIndices[id] ?? 0,
            allClips: det.allClips,
            blendPreview: det.blendPreview,
            isSelected: det.selectedObjectId === id,
            isDirectManipulation: false,
            preEvaluatedFrame: preEval,
            applyFaceAndMorphs: false,
            onPoseSource: (src) => {
              entry.lastPoseSource = src;
            },
          },
        );
        this.applyEntryFaceAndMorphs(
          entry,
          detResult.evaluated.facePose,
          detResult.evaluated.morphWeights,
        );
        if (options?.showSkeletons && entry.boneOverlay?.group.visible) {
          entry.boneOverlay.update();
        }
      } else {
        this.applyEntryFaceAndMorphs(
          entry,
          entry.lastAnimatedFacePose,
          entry.lastAnimatedMorphWeights,
        );
        entry.root.updateMatrixWorld(true);
        if (options?.showSkeletons && entry.boneOverlay?.group.visible) {
          entry.boneOverlay.update();
        }
      }
    });

    this.scene.updateMatrixWorld(true);
    this.renderer.render(this.scene, this.camera);
  }

  /**
   * Losslessly restores viewport renderer dimensions, pixelRatio, camera projection,
   * editor overlays, selection outline, gizmos, and embedded GLB clip playback states.
   */
  public restoreAfterExport(snapshot: ExportRenderStateSnapshot): void {
    this.exporting = false;
    this.renderer.setPixelRatio(snapshot.pixelRatio);
    this.renderer.setSize(snapshot.width, snapshot.height, true);
    this.camera.aspect = snapshot.cameraAspect;
    this.camera.updateProjectionMatrix();

    this.gridMajor.visible = snapshot.gridMajorVisible;
    this.gridMinor.visible = snapshot.gridMinorVisible;
    this.transformHelper.visible = snapshot.transformHelperVisible;
    if (this.selectionBox) {
      this.selectionBox.visible = snapshot.selectionBoxVisible;
    }
    this.renderer.shadowMap.autoUpdate = snapshot.shadowAutoUpdate;
    this.currentTimelineSeconds = snapshot.timelineSeconds;

    this.entries.forEach((entry, id) => {
      if (entry.boneOverlay && id in snapshot.boneOverlayVisible) {
        entry.boneOverlay.group.visible = snapshot.boneOverlayVisible[id];
        entry.boneOverlay.update();
      }
      if (entry.coordOverlay && id in snapshot.coordOverlayVisible) {
        entry.coordOverlay.group.visible = snapshot.coordOverlayVisible[id];
        if (entry.coordOverlay.group.visible) entry.coordOverlay.update();
      }
      if (entry.physicsOverlay && id in snapshot.physicsOverlayVisible) {
        entry.physicsOverlay.group.visible = snapshot.physicsOverlayVisible[id];
      }
      const ikVis = snapshot.ikMarkerVisible[id];
      if (ikVis) {
        for (const [k, v] of ikVis) {
          const m = entry.ikMarkers.get(k);
          if (m) m.visible = v;
        }
      }
      const poleVis = snapshot.ikPoleVisible[id];
      if (poleVis) {
        for (const [k, v] of poleVis) {
          const m = entry.ikPoleMarkers.get(k);
          if (m) m.visible = v;
        }
      }
      if (entry.gazeMarker && id in snapshot.gazeMarkerVisible) {
        entry.gazeMarker.visible = snapshot.gazeMarkerVisible[id];
      }
      const emb = snapshot.embeddedStates[id];
      if (emb && entry.mixer) {
        if (!emb.clipKey && entry.activeAction) {
          entry.activeAction.stop();
          entry.mixer.stopAllAction();
          entry.activeAction = null;
          entry.activeClipKey = null;
        }
        entry.embeddedStatus = emb.status;
        entry.embeddedTimeSec = emb.timeSec;
        entry.embeddedSpeed = emb.speed;
        entry.embeddedLoop = emb.loop;
        if (entry.activeAction) {
          entry.mixer.setTime(emb.timeSec);
        }
        entry.root.updateMatrixWorld(true);
        entry.boneOverlay?.update();
        entry.coordOverlay?.update();
      }
    });

    this.updateSelectionHelper();
    this.lastClockMs = performance.now();
    this.requestRender();
  }

  /**
   * Coalesced on-demand renderer. Draws only when state changes, camera orbits,
   * gizmo moves, or timeline playback advances.
   */
  public requestRender(): void {
    if (this.disposed || this.exporting) return;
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

      // Independent embedded GLB animation playback loop (decoupled from global timeline)
      this.entries.forEach((entry, id) => {
        if (!entry.mixer || !entry.activeAction || entry.embeddedStatus !== 'playing') {
          return;
        }
        const isDraggingThisBone =
          this.isDraggingGizmo &&
          this.selectedId === id &&
          Boolean(this.selectedBoneName);
        if (isDraggingThisBone) {
          keepAnimating = true;
          return;
        }
        const dur = entry.embeddedDurationSec;
        if (dur > 0) {
          let nextT = entry.embeddedTimeSec + dt * entry.embeddedSpeed;
          if (entry.embeddedLoop) {
            nextT = nextT % dur;
            keepAnimating = true;
          } else if (nextT >= dur) {
            nextT = dur;
            entry.embeddedStatus = 'paused';
            entry.embeddedTimeSec = nextT;
            entry.mixer.setTime(nextT);
            entry.root.updateMatrixWorld(true);
            entry.boneOverlay?.update();
            entry.coordOverlay?.update();
            this.applyEntryFaceAndMorphs(
              entry,
              entry.lastAnimatedFacePose,
              entry.lastAnimatedMorphWeights,
            );
            this.emitEmbeddedPlaybackState(id, entry, true);
            return;
          } else {
            keepAnimating = true;
          }
          entry.embeddedTimeSec = nextT;
        } else {
          entry.embeddedTimeSec += dt * entry.embeddedSpeed;
          keepAnimating = true;
        }
        entry.mixer.setTime(entry.embeddedTimeSec);
        entry.root.updateMatrixWorld(true);
        entry.boneOverlay?.update();
        entry.coordOverlay?.update();
        this.applyEntryFaceAndMorphs(
          entry,
          entry.lastAnimatedFacePose,
          entry.lastAnimatedMorphWeights,
        );
        this.emitEmbeddedPlaybackState(id, entry, false);
      });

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
      if (entry.coordOverlay) {
        entry.coordOverlay.dispose();
        entry.coordOverlay = null;
      }
      if (entry.physicsOverlay) {
        entry.physicsOverlay.dispose();
        entry.physicsOverlay = null;
      }
      invalidateCharacterPhysicsProfile(entry.root);
      invalidateSecondaryMotionProfile(entry.root);
      invalidateCharacterEvaluationCache(entry.evalCache);
      entry.physicsProfile = null;
      entry.physicsState = null;
      entry.secondaryProfile = null;
      entry.secondaryState = null;
      this.disposeEntryIKMarkers(entry);
      if (entry.mixer) entry.mixer.stopAllAction();
      this.scene.remove(entry.root);
      disposeObjectSubtree(entry.root);
    });
    this.entries.clear();
    this.ikMarkerGeometry.dispose();
    this.ikPoleGeometry.dispose();
    this.gazeMarkerGeometry.dispose();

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
