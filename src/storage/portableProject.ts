import { strFromU8, strToU8, unzip, zip, type Zippable } from 'fflate';
import {
  CURRENT_SCHEMA_VERSION,
  StoredAssetRecord,
  StudioProject,
  createId,
} from '../types/studio';
import {
  collectProjectAssetIds,
  deleteAssetBinary,
  listProjects,
  loadAssetBinary,
  sanitizeProjectData,
  saveAssetBinary,
  saveProject,
} from './projectStore';

export const PORTABLE_PACKAGE_EXTENSION = '.cartoonstudio';
export const PORTABLE_PACKAGE_FORMAT = 'open-cartoon-studio-package';
export const PORTABLE_PACKAGE_VERSION = 1;
export const SUPPORTED_PORTABLE_PACKAGE_VERSIONS = [PORTABLE_PACKAGE_VERSION] as const;

const MANIFEST_PATH = 'manifest.json';
const PROJECT_PATH = 'project.json';
const ASSETS_DIR = 'assets/';
const MAX_TOTAL_UNCOMPRESSED_BYTES = 512 * 1024 * 1024; // 512 MB safety cap
const MAX_ZIP_ENTRIES = 1024;

export interface PortablePackageManifestAsset {
  id: string;
  path: string;
  fileName: string;
  mimeType: string;
  size: number;
  createdAt?: string;
}

export interface PortablePackageManifest {
  format: typeof PORTABLE_PACKAGE_FORMAT;
  formatVersion: number;
  application: 'Open Cartoon Studio';
  createdAt: string;
  project: {
    id: string;
    name: string;
    schemaVersion: number;
    objectCount: number;
    assetCount: number;
    updatedAt: string;
  };
  assets: PortablePackageManifestAsset[];
}

export type PortableProgressPhase =
  | 'collecting'
  | 'packaging'
  | 'reading'
  | 'validating'
  | 'storing'
  | 'done';

export interface PortableProgress {
  phase: PortableProgressPhase;
  message: string;
  current?: number;
  total?: number;
}

export interface PortablePackageBuildResult {
  bytes: Uint8Array;
  blob: Blob;
  fileName: string;
  manifest: PortablePackageManifest;
}

export interface StagedPortablePackage {
  manifest: PortablePackageManifest;
  project: StudioProject;
  assets: StoredAssetRecord[];
}

export interface ImportPortableProjectResult {
  project: StudioProject;
  manifest: PortablePackageManifest;
  importedAssetCount: number;
  reusedAssetCount: number;
  reassignedProjectId: boolean;
}

export interface ExportPortableOptions {
  loadAsset?: (assetId: string) => Promise<StoredAssetRecord | null>;
  onProgress?: (progress: PortableProgress) => void;
}

export interface ImportPortableOptions {
  loadAsset?: (assetId: string) => Promise<StoredAssetRecord | null>;
  saveAsset?: (record: StoredAssetRecord) => Promise<void>;
  deleteAsset?: (assetId: string, opts?: { force?: boolean }) => Promise<boolean>;
  saveProj?: (project: StudioProject) => Promise<StudioProject>;
  listExistingProjects?: () => Promise<Array<{ id: string }>>;
  forceNewProjectId?: boolean;
  onProgress?: (progress: PortableProgress) => void;
}

function sanitizeFileSlug(name: string): string {
  const cleaned = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || 'scene';
}

function inferExtension(fileName: string, mimeType: string): string {
  const match = fileName.trim().toLowerCase().match(/\.([a-z0-9]{1,8})$/);
  if (match) return `.${match[1]}`;
  if (mimeType.toLowerCase().includes('gltf+json')) return '.gltf';
  return '.glb';
}

function sanitizeAssetIdForPath(assetId: string): string {
  const cleaned = assetId.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
  return cleaned || 'asset';
}

function isBinaryGltfFile(fileName: string, mimeType: string): boolean {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.gltf') || mimeType.toLowerCase().includes('json')) {
    return false;
  }
  return true;
}

function toExactArrayBuffer(view: Uint8Array): ArrayBuffer {
  const out = new ArrayBuffer(view.byteLength);
  new Uint8Array(out).set(view);
  return out;
}

function buffersEqual(a: ArrayBuffer, b: ArrayBuffer): boolean {
  if (a.byteLength !== b.byteLength) return false;
  const va = new Uint8Array(a);
  const vb = new Uint8Array(b);
  for (let i = 0; i < va.length; i++) {
    if (va[i] !== vb[i]) return false;
  }
  return true;
}

/**
 * Validates that a ZIP entry path is strictly relative, normalized, and safe from traversal.
 */
export function isSafeZipPath(entryPath: string): boolean {
  if (typeof entryPath !== 'string' || !entryPath) return false;
  if (entryPath.startsWith('/') || entryPath.endsWith('/')) return false;
  if (entryPath.includes('\\') || entryPath.includes('\0')) return false;
  if (/^[a-zA-Z]:/.test(entryPath)) return false;
  if (/[\x00-\x1f\x7f]/.test(entryPath)) return false;

  const segments = entryPath.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') return false;
  }
  return true;
}

function isSafeAssetPath(entryPath: string): boolean {
  if (!isSafeZipPath(entryPath)) return false;
  if (!entryPath.startsWith(ASSETS_DIR)) return false;
  const rest = entryPath.slice(ASSETS_DIR.length);
  return rest.length > 0 && !rest.includes('/');
}

/**
 * Scans the ZIP Central Directory (when non-ZIP64) to reject duplicate entry names,
 * unsafe paths, excessive entry counts, and declared zip-bomb sizes before inflating.
 */
function prevalidateZipCentralDirectory(bytes: Uint8Array): void {
  if (bytes.byteLength < 22) {
    throw new Error('The selected file is not a valid ZIP-based .cartoonstudio package.');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minEocdOffset = Math.max(0, bytes.byteLength - 65557);
  let eocdOffset = -1;
  for (let i = bytes.byteLength - 22; i >= minEocdOffset; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('The .cartoonstudio archive is corrupted or missing its ZIP directory.');
  }

  const entryCount = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);

  // Skip strict 32-bit pre-scan if ZIP64 sentinel values are present; fflate filter still validates.
  if (entryCount === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    return;
  }
  if (entryCount > MAX_ZIP_ENTRIES) {
    throw new Error(`Package contains too many files (${entryCount}). Maximum supported is ${MAX_ZIP_ENTRIES}.`);
  }
  if (cdOffset + cdSize > bytes.byteLength) {
    throw new Error('The .cartoonstudio archive directory is truncated or corrupted.');
  }

  const decoder = new TextDecoder('utf-8', { fatal: false });
  const seenPaths = new Set<string>();
  let totalDeclaredBytes = 0;
  let cursor = cdOffset;

  for (let i = 0; i < entryCount; i++) {
    if (cursor + 46 > bytes.byteLength || view.getUint32(cursor, true) !== 0x02014b50) {
      throw new Error('The .cartoonstudio archive contains a corrupted file entry header.');
    }
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const fileNameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);

    const nameStart = cursor + 46;
    const nameEnd = nameStart + fileNameLen;
    if (nameEnd > bytes.byteLength) {
      throw new Error('The .cartoonstudio archive entry filename is truncated.');
    }

    const rawName = decoder.decode(bytes.subarray(nameStart, nameEnd));
    // Allow explicit directory marker entries (e.g., "assets/") if a tool created them.
    const isDirectoryMarker = rawName.endsWith('/');
    if (isDirectoryMarker) {
      const trimmed = rawName.slice(0, -1);
      if (!isSafeZipPath(trimmed)) {
        throw new Error(`Package contains an invalid directory path: "${rawName}".`);
      }
    } else {
      if (!isSafeZipPath(rawName)) {
        throw new Error(`Package contains an invalid or unsafe file path: "${rawName}".`);
      }
      if (seenPaths.has(rawName)) {
        throw new Error(`Package contains duplicate archive entry: "${rawName}".`);
      }
      seenPaths.add(rawName);
      totalDeclaredBytes += uncompressedSize;
      if (totalDeclaredBytes > MAX_TOTAL_UNCOMPRESSED_BYTES) {
        throw new Error('Package exceeds the maximum supported uncompressed size (512 MB).');
      }
    }

    cursor = nameEnd + extraLen + commentLen;
  }
}

function zipAsync(entries: Zippable): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    zip(entries, (err, data) => {
      if (err) {
        reject(new Error(`Failed to compress portable project archive: ${err.message}`));
        return;
      }
      resolve(data);
    });
  });
}

function unzipAsync(bytes: Uint8Array): Promise<Record<string, Uint8Array>> {
  return new Promise((resolve, reject) => {
    let totalBytes = 0;
    let entryCount = 0;
    unzip(
      bytes,
      {
        filter(file) {
          if (file.name.endsWith('/')) {
            return false;
          }
          if (!isSafeZipPath(file.name)) {
            throw new Error(`Package contains an invalid or unsafe file path: "${file.name}".`);
          }
          entryCount += 1;
          if (entryCount > MAX_ZIP_ENTRIES) {
            throw new Error(`Package contains too many files (${entryCount}).`);
          }
          totalBytes += file.originalSize;
          if (totalBytes > MAX_TOTAL_UNCOMPRESSED_BYTES) {
            throw new Error('Package exceeds the maximum supported uncompressed size (512 MB).');
          }
          return true;
        },
      },
      (err, data) => {
        if (err) {
          reject(
            err instanceof Error && err.message.startsWith('Package ')
              ? err
              : new Error('The selected file is corrupted or is not a valid .cartoonstudio archive.'),
          );
          return;
        }
        resolve(data);
      },
    );
  });
}

/**
 * Packages a StudioProject and every binary asset it references into a single
 * self-contained `.cartoonstudio` ZIP archive.
 * Throws if any required binary asset is missing, empty, or unreadable.
 */
export async function buildPortableProjectPackage(
  project: StudioProject,
  options: ExportPortableOptions = {},
): Promise<PortablePackageBuildResult> {
  const loadAsset = options.loadAsset ?? loadAssetBinary;
  const report = options.onProgress;

  if (!project || !Array.isArray(project.objects) || !project.timeline) {
    throw new Error('Cannot export an invalid project object.');
  }

  // Ensure every GLTF object carries a valid asset reference before packaging.
  const gltfMissingRef = project.objects.filter(
    (o) => o.kind === 'gltf' && (!o.assetId || !o.assetId.trim()),
  );
  if (gltfMissingRef.length > 0) {
    const names = gltfMissingRef.map((o) => `"${o.name}"`).join(', ');
    throw new Error(
      `Cannot create portable package: imported model${gltfMissingRef.length === 1 ? '' : 's'} missing stored binary data (${names}). Re-import the model before exporting.`,
    );
  }

  const assetIds = Array.from(collectProjectAssetIds(project));
  const totalAssets = assetIds.length;

  const manifestAssets: PortablePackageManifestAsset[] = [];
  const zipEntries: Zippable = {};
  const usedPaths = new Set<string>();
  const missingDetails: string[] = [];

  for (let i = 0; i < totalAssets; i++) {
    const assetId = assetIds[i];
    report?.({
      phase: 'collecting',
      message: `Collecting 3D model ${i + 1} of ${totalAssets}...`,
      current: i + 1,
      total: totalAssets,
    });

    const record = await loadAsset(assetId);
    if (!record || !(record.data instanceof ArrayBuffer) || record.data.byteLength === 0) {
      const referencingNames = project.objects
        .filter((o) => o.assetId === assetId)
        .map((o) => o.name)
        .join(', ');
      missingDetails.push(referencingNames ? `"${referencingNames}" (${assetId})` : assetId);
      continue;
    }

    const fileName =
      typeof record.fileName === 'string' && record.fileName.trim()
        ? record.fileName.trim()
        : `${assetId}.glb`;
    const mimeType =
      typeof record.mimeType === 'string' && record.mimeType.trim()
        ? record.mimeType.trim()
        : inferExtension(fileName, '') === '.gltf'
          ? 'model/gltf+json'
          : 'model/gltf-binary';
    const ext = inferExtension(fileName, mimeType);
    const baseSlug = sanitizeAssetIdForPath(assetId);

    let assetPath = `${ASSETS_DIR}${baseSlug}${ext}`;
    let suffix = 2;
    while (usedPaths.has(assetPath)) {
      assetPath = `${ASSETS_DIR}${baseSlug}_${suffix}${ext}`;
      suffix += 1;
    }
    usedPaths.add(assetPath);

    const binaryBytes = new Uint8Array(record.data.slice(0));
    const compressionLevel = isBinaryGltfFile(fileName, mimeType) ? 0 : 6;
    zipEntries[assetPath] = [binaryBytes, { level: compressionLevel }];

    manifestAssets.push({
      id: assetId,
      path: assetPath,
      fileName,
      mimeType,
      size: binaryBytes.byteLength,
      ...(typeof record.createdAt === 'string' && record.createdAt ? { createdAt: record.createdAt } : {}),
    });
  }

  if (missingDetails.length > 0) {
    throw new Error(
      `Cannot create portable package because required model binaries are missing or unreadable: ${missingDetails.join(', ')}.`,
    );
  }

  const schemaVersion =
    typeof project.schemaVersion === 'number' && Number.isFinite(project.schemaVersion)
      ? Math.max(project.schemaVersion, CURRENT_SCHEMA_VERSION)
      : CURRENT_SCHEMA_VERSION;
  const exportedProject: StudioProject = {
    ...project,
    schemaVersion,
  };

  const manifest: PortablePackageManifest = {
    format: PORTABLE_PACKAGE_FORMAT,
    formatVersion: PORTABLE_PACKAGE_VERSION,
    application: 'Open Cartoon Studio',
    createdAt: new Date().toISOString(),
    project: {
      id: exportedProject.id,
      name: exportedProject.name,
      schemaVersion,
      objectCount: exportedProject.objects.length,
      assetCount: manifestAssets.length,
      updatedAt: exportedProject.updatedAt,
    },
    assets: manifestAssets,
  };

  zipEntries[MANIFEST_PATH] = [strToU8(JSON.stringify(manifest, null, 2)), { level: 6 }];
  zipEntries[PROJECT_PATH] = [strToU8(JSON.stringify(exportedProject, null, 2)), { level: 6 }];

  report?.({
    phase: 'packaging',
    message: 'Creating .cartoonstudio archive...',
  });

  const bytes = await zipAsync(zipEntries);
  const blobBuffer = toExactArrayBuffer(bytes);
  const blob = new Blob([blobBuffer], { type: 'application/octet-stream' });
  const fileName = `${sanitizeFileSlug(exportedProject.name)}${PORTABLE_PACKAGE_EXTENSION}`;

  report?.({
    phase: 'done',
    message: `Exported ${fileName}.`,
  });

  return { bytes, blob, fileName, manifest };
}

/**
 * Triggers a browser download for a generated `.cartoonstudio` package (Android-safe delayed revoke).
 */
export function downloadPortablePackage(pkg: PortablePackageBuildResult): void {
  const url = URL.createObjectURL(pkg.blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = pkg.fileName;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/**
 * Validates raw manifest JSON and checks format version, asset metadata, and uniqueness.
 */
export function validatePortableManifest(raw: unknown): PortablePackageManifest {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Package manifest.json is invalid or empty.');
  }

  const m = raw as Partial<PortablePackageManifest>;
  if (m.format !== PORTABLE_PACKAGE_FORMAT) {
    throw new Error('Invalid portable package format identifier in manifest.json.');
  }
  if (
    typeof m.formatVersion !== 'number' ||
    !Number.isInteger(m.formatVersion) ||
    !SUPPORTED_PORTABLE_PACKAGE_VERSIONS.includes(m.formatVersion as typeof PORTABLE_PACKAGE_VERSION)
  ) {
    throw new Error(
      `Unsupported portable package version (${String(m.formatVersion)}). This version of Open Cartoon Studio supports format version ${PORTABLE_PACKAGE_VERSION}.`,
    );
  }
  if (!m.project || typeof m.project !== 'object' || typeof m.project.name !== 'string') {
    throw new Error('Package manifest.json is missing valid project metadata.');
  }
  if (!Array.isArray(m.assets)) {
    throw new Error('Package manifest.json is missing a valid assets list.');
  }

  const seenIds = new Set<string>();
  const seenPaths = new Set<string>();
  const validatedAssets: PortablePackageManifestAsset[] = [];

  for (const rawAsset of m.assets) {
    if (!rawAsset || typeof rawAsset !== 'object') {
      throw new Error('Package manifest.json contains a malformed asset entry.');
    }
    const a = rawAsset as Partial<PortablePackageManifestAsset>;
    if (typeof a.id !== 'string' || !a.id.trim()) {
      throw new Error('Package manifest.json contains an asset entry without a valid ID.');
    }
    const assetId = a.id.trim();
    if (seenIds.has(assetId)) {
      throw new Error(`Package manifest.json contains duplicate asset ID "${assetId}".`);
    }
    seenIds.add(assetId);

    if (typeof a.path !== 'string' || !isSafeAssetPath(a.path)) {
      throw new Error(`Package manifest.json contains an invalid asset path: "${String(a.path)}".`);
    }
    if (seenPaths.has(a.path)) {
      throw new Error(`Package manifest.json contains duplicate asset path "${a.path}".`);
    }
    seenPaths.add(a.path);

    if (typeof a.fileName !== 'string' || !a.fileName.trim()) {
      throw new Error(`Asset "${assetId}" is missing a valid filename in manifest.json.`);
    }
    if (typeof a.mimeType !== 'string' || !a.mimeType.trim()) {
      throw new Error(`Asset "${assetId}" is missing a valid MIME type in manifest.json.`);
    }
    if (typeof a.size !== 'number' || !Number.isInteger(a.size) || a.size <= 0) {
      throw new Error(`Asset "${assetId}" has an invalid byte size in manifest.json.`);
    }

    validatedAssets.push({
      id: assetId,
      path: a.path,
      fileName: a.fileName.trim(),
      mimeType: a.mimeType.trim(),
      size: a.size,
      ...(typeof a.createdAt === 'string' && a.createdAt ? { createdAt: a.createdAt } : {}),
    });
  }

  return {
    format: PORTABLE_PACKAGE_FORMAT,
    formatVersion: m.formatVersion,
    application: 'Open Cartoon Studio',
    createdAt: typeof m.createdAt === 'string' ? m.createdAt : new Date().toISOString(),
    project: {
      id: typeof m.project.id === 'string' && m.project.id.trim() ? m.project.id.trim() : '',
      name: m.project.name,
      schemaVersion:
        typeof m.project.schemaVersion === 'number' && Number.isFinite(m.project.schemaVersion)
          ? m.project.schemaVersion
          : CURRENT_SCHEMA_VERSION,
      objectCount:
        typeof m.project.objectCount === 'number' && Number.isFinite(m.project.objectCount)
          ? m.project.objectCount
          : 0,
      assetCount: validatedAssets.length,
      updatedAt:
        typeof m.project.updatedAt === 'string' ? m.project.updatedAt : new Date().toISOString(),
    },
    assets: validatedAssets,
  };
}

/**
 * Unzips, stages, and fully validates a `.cartoonstudio` package in memory before touching IndexedDB.
 */
export async function parseAndValidatePortablePackage(
  input: ArrayBuffer | Uint8Array,
  onProgress?: (progress: PortableProgress) => void,
): Promise<StagedPortablePackage> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength === 0) {
    throw new Error('The selected .cartoonstudio file is empty.');
  }

  onProgress?.({ phase: 'reading', message: 'Reading .cartoonstudio archive...' });
  prevalidateZipCentralDirectory(bytes);

  const entries = await unzipAsync(bytes);

  onProgress?.({ phase: 'validating', message: 'Validating manifest and assets...' });

  const manifestBytes = entries[MANIFEST_PATH];
  if (!manifestBytes) {
    throw new Error('Portable package is missing required manifest.json.');
  }
  const projectBytes = entries[PROJECT_PATH];
  if (!projectBytes) {
    throw new Error('Portable package is missing required project.json.');
  }

  let rawManifest: unknown;
  try {
    rawManifest = JSON.parse(strFromU8(manifestBytes));
  } catch {
    throw new Error('Package manifest.json is not valid JSON.');
  }
  const manifest = validatePortableManifest(rawManifest);

  let rawProject: unknown;
  try {
    rawProject = JSON.parse(strFromU8(projectBytes));
  } catch {
    throw new Error('Package project.json is not valid JSON.');
  }
  if (!rawProject || typeof rawProject !== 'object') {
    throw new Error('Package project.json does not contain a valid project object.');
  }
  const rawCandidate = rawProject as Partial<StudioProject>;
  if (
    !Array.isArray(rawCandidate.objects) ||
    !rawCandidate.timeline ||
    typeof rawCandidate.timeline !== 'object' ||
    typeof rawCandidate.name !== 'string'
  ) {
    throw new Error('Package project.json is missing required fields (name, objects, timeline).');
  }

  // Validate all manifest binaries exist in the archive with exact byte lengths.
  const manifestAssetMap = new Map<string, PortablePackageManifestAsset>();
  const stagedAssets: StoredAssetRecord[] = [];

  for (const assetMeta of manifest.assets) {
    const fileBytes = entries[assetMeta.path];
    if (!fileBytes) {
      throw new Error(
        `Portable package is missing binary file "${assetMeta.path}" for asset "${assetMeta.id}".`,
      );
    }
    if (fileBytes.byteLength !== assetMeta.size) {
      throw new Error(
        `Asset "${assetMeta.id}" size mismatch (expected ${assetMeta.size} bytes, got ${fileBytes.byteLength} bytes).`,
      );
    }

    manifestAssetMap.set(assetMeta.id, assetMeta);
    stagedAssets.push({
      id: assetMeta.id,
      fileName: assetMeta.fileName,
      mimeType: assetMeta.mimeType,
      data: toExactArrayBuffer(fileBytes),
      createdAt: assetMeta.createdAt ?? manifest.createdAt,
    });
  }

  // Verify every GLTF object and every assetId reference in the raw project resolves inside the package.
  const seenObjectIds = new Set<string>();
  for (const rawObj of rawCandidate.objects) {
    if (!rawObj || typeof rawObj !== 'object') continue;
    const obj = rawObj as Partial<StudioProject['objects'][number]>;
    if (typeof obj.id === 'string' && obj.id.trim()) {
      if (seenObjectIds.has(obj.id.trim())) {
        throw new Error(`Package project.json contains duplicate object ID "${obj.id.trim()}".`);
      }
      seenObjectIds.add(obj.id.trim());
    }
    const objName = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : 'Unnamed Model';
    const rawAssetId = typeof obj.assetId === 'string' ? obj.assetId.trim() : '';
    if (obj.kind === 'gltf' && !rawAssetId) {
      throw new Error(`Imported model "${objName}" is missing a required asset reference.`);
    }
    if (rawAssetId && !manifestAssetMap.has(rawAssetId)) {
      throw new Error(
        `Object "${objName}" references missing binary asset "${rawAssetId}" not included in the package.`,
      );
    }
  }

  const project = sanitizeProjectData({
    ...rawCandidate,
    updatedAt: new Date().toISOString(),
  });

  return { manifest, project, assets: stagedAssets };
}

/**
 * Stages, validates, and atomically commits a portable `.cartoonstudio` package into IndexedDB.
 * Preserves all original asset IDs and internal references.
 * Assigns a safe unique project ID if a project with the same ID already exists (or when requested).
 * Rolls back any newly written binaries if storage fails mid-import.
 */
export async function importPortableProjectPackage(
  input: ArrayBuffer | Uint8Array | File,
  options: ImportPortableOptions = {},
): Promise<ImportPortableProjectResult> {
  const loadAsset = options.loadAsset ?? loadAssetBinary;
  const saveAsset = options.saveAsset ?? saveAssetBinary;
  const deleteAsset = options.deleteAsset ?? deleteAssetBinary;
  const saveProj = options.saveProj ?? saveProject;
  const listExisting = options.listExistingProjects ?? listProjects;
  const report = options.onProgress;

  const rawBuffer = input instanceof ArrayBuffer || input instanceof Uint8Array
    ? input
    : await input.arrayBuffer();

  const staged = await parseAndValidatePortablePackage(rawBuffer, report);

  // Determine whether the project needs a unique ID to avoid overwriting an existing saved project.
  const existingProjects = await listExisting();
  const existingIds = new Set(existingProjects.map((p) => p.id));
  let finalProjectId = staged.project.id;
  let reassignedProjectId = false;

  if (options.forceNewProjectId || existingIds.has(finalProjectId)) {
    do {
      finalProjectId = createId('proj');
    } while (existingIds.has(finalProjectId));
    reassignedProjectId = true;
  }

  const projectToSave: StudioProject = {
    ...staged.project,
    id: finalProjectId,
    updatedAt: new Date().toISOString(),
  };

  // Pre-check existing assets to avoid overwriting conflicting unrelated assets and to track rollback scope.
  const assetsToWrite: StoredAssetRecord[] = [];
  let reusedAssetCount = 0;

  for (let i = 0; i < staged.assets.length; i++) {
    const asset = staged.assets[i];
    const existing = await loadAsset(asset.id);
    if (existing) {
      if (existing.data instanceof ArrayBuffer && buffersEqual(existing.data, asset.data)) {
        reusedAssetCount += 1;
        continue;
      }
      throw new Error(
        `Cannot import package: asset ID "${asset.id}" already exists in browser storage with different binary data.`,
      );
    }
    assetsToWrite.push(asset);
  }

  // Commit new binary assets first, rolling back ONLY newly inserted assets if any write fails.
  const newlyCreatedAssetIds: string[] = [];
  try {
    for (let i = 0; i < assetsToWrite.length; i++) {
      const asset = assetsToWrite[i];
      report?.({
        phase: 'storing',
        message: `Restoring 3D model ${i + 1} of ${assetsToWrite.length}...`,
        current: i + 1,
        total: assetsToWrite.length,
      });
      await saveAsset(asset);
      newlyCreatedAssetIds.push(asset.id);
    }

    report?.({
      phase: 'storing',
      message: 'Saving imported project...',
    });
    const savedProject = await saveProj(projectToSave);

    report?.({
      phase: 'done',
      message: `Imported "${savedProject.name}".`,
    });

    return {
      project: savedProject,
      manifest: staged.manifest,
      importedAssetCount: newlyCreatedAssetIds.length,
      reusedAssetCount,
      reassignedProjectId,
    };
  } catch (err) {
    // Roll back only the assets inserted during this failed import so existing projects stay intact.
    for (const insertedId of newlyCreatedAssetIds) {
      try {
        await deleteAsset(insertedId, { force: true });
      } catch {
        // Ignore rollback cleanup errors so the original failure reason is preserved.
      }
    }
    throw err;
  }
}
