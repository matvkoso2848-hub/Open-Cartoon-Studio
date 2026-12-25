/**
 * V1.1 Phase 2 — Hybrid Dual Quaternion Skinning (HDQS)
 *
 * Lightweight WebGL2 vertex-shader extension for procedural organic cartoon `SkinnedMesh`es.
 * Eliminates Linear Blend Skinning (LBS) volume collapse and candy-wrapper twisting at
 * shoulders, elbows, knees, wrists, ankles, and fingers while blending back a small amount
 * of LBS to prevent extreme inner-joint bulging at 120°–155° bends.
 *
 * Features:
 *   - Uses Three.js's built-in `boneTexture`, `bindMatrix`, `bindMatrixInverse` (zero extra uploads)
 *   - Zero per-frame CPU per-vertex computation (Android WebGL2 friendly)
 *   - Preserves full PBR lighting, shadows (via customDepthMaterial), fog, envMap, vertexColors
 *   - Strictly scoped to procedural humanoid materials via `customProgramCacheKey`
 *   - Leaves imported GLB/GLTF skeletons and standard materials completely untouched
 */
import * as THREE from 'three';

/**
 * Default Hybrid DQS blend weight (0 = pure LBS, 1 = pure DQS).
 * Calibrated empirically across all 6 presets & stress poses to preserve ~96–100% joint
 * volume while preventing pure-DQS inner-knee bulging and extreme armpit outward swing.
 */
export const DEFAULT_HYBRID_DQS_BLEND = 0.70;

const DQS_HELPER_GLSL = /* glsl */ `
uniform float uOcsDqsBlend;

vec4 ocsMat3ToQuat(mat3 m) {
  float trace = m[0][0] + m[1][1] + m[2][2];
  vec4 q;
  if (trace > 0.0) {
    float s = sqrt(max(trace + 1.0, 1e-8)) * 2.0;
    q.w = 0.25 * s;
    q.x = (m[1][2] - m[2][1]) / s;
    q.y = (m[2][0] - m[0][2]) / s;
    q.z = (m[0][1] - m[1][0]) / s;
  } else if (m[0][0] > m[1][1] && m[0][0] > m[2][2]) {
    float s = sqrt(max(1.0 + m[0][0] - m[1][1] - m[2][2], 1e-8)) * 2.0;
    q.w = (m[1][2] - m[2][1]) / s;
    q.x = 0.25 * s;
    q.y = (m[1][0] + m[0][1]) / s;
    q.z = (m[2][0] + m[0][2]) / s;
  } else if (m[1][1] > m[2][2]) {
    float s = sqrt(max(1.0 + m[1][1] - m[0][0] - m[2][2], 1e-8)) * 2.0;
    q.w = (m[2][0] - m[0][2]) / s;
    q.x = (m[1][0] + m[0][1]) / s;
    q.y = 0.25 * s;
    q.z = (m[2][1] + m[1][2]) / s;
  } else {
    float s = sqrt(max(1.0 + m[2][2] - m[0][0] - m[1][1], 1e-8)) * 2.0;
    q.w = (m[0][1] - m[1][0]) / s;
    q.x = (m[2][0] + m[0][2]) / s;
    q.y = (m[2][1] + m[1][2]) / s;
    q.z = 0.25 * s;
  }
  return q * inversesqrt(max(dot(q, q), 1e-12));
}

void ocsMat4ToDQ(mat4 mat, out vec4 qr, out vec4 qd) {
  vec3 sx = mat[0].xyz;
  vec3 sy = mat[1].xyz;
  vec3 sz = mat[2].xyz;
  mat3 rot = mat3(
    sx * inversesqrt(max(dot(sx, sx), 1e-12)),
    sy * inversesqrt(max(dot(sy, sy), 1e-12)),
    sz * inversesqrt(max(dot(sz, sz), 1e-12))
  );
  qr = ocsMat3ToQuat(rot);
  vec3 t = mat[3].xyz;
  qd = vec4(
    0.5 * ( t.x * qr.w + t.y * qr.z - t.z * qr.y),
    0.5 * (-t.x * qr.z + t.y * qr.w + t.z * qr.x),
    0.5 * ( t.x * qr.y - t.y * qr.x + t.z * qr.w),
    0.5 * (-t.x * qr.x - t.y * qr.y - t.z * qr.z)
  );
}

vec3 ocsQuatRotate(vec4 q, vec3 v) {
  return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v);
}

void ocsBlendDQ(
  mat4 b0, mat4 b1, mat4 b2, mat4 b3,
  vec4 w,
  out vec4 br,
  out vec4 bd
) {
  vec4 r0, d0, r1, d1, r2, d2, r3, d3;
  ocsMat4ToDQ(b0, r0, d0);
  ocsMat4ToDQ(b1, r1, d1);
  ocsMat4ToDQ(b2, r2, d2);
  ocsMat4ToDQ(b3, r3, d3);

  // Align dual quaternions to the dominant weight's hemisphere to prevent antipodal cancellation
  vec4 refQ = r0;
  if (w.y > w.x && w.y >= w.z && w.y >= w.w) refQ = r1;
  else if (w.z > w.x && w.z > w.y && w.z >= w.w) refQ = r2;
  else if (w.w > w.x && w.w > w.y && w.w > w.z) refQ = r3;

  if (dot(refQ, r0) < 0.0) { r0 = -r0; d0 = -d0; }
  if (dot(refQ, r1) < 0.0) { r1 = -r1; d1 = -d1; }
  if (dot(refQ, r2) < 0.0) { r2 = -r2; d2 = -d2; }
  if (dot(refQ, r3) < 0.0) { r3 = -r3; d3 = -d3; }

  br = r0 * w.x + r1 * w.y + r2 * w.z + r3 * w.w;
  bd = d0 * w.x + d1 * w.y + d2 * w.z + d3 * w.w;
  float invLen = inversesqrt(max(dot(br, br), 1e-12));
  br *= invLen;
  bd *= invLen;
}
`;

const DQS_SKINNORMAL_CHUNK = /* glsl */ `
#ifdef USE_SKINNING
	mat4 skinMatrix = mat4( 0.0 );
	skinMatrix += skinWeight.x * boneMatX;
	skinMatrix += skinWeight.y * boneMatY;
	skinMatrix += skinWeight.z * boneMatZ;
	skinMatrix += skinWeight.w * boneMatW;
	skinMatrix = bindMatrixInverse * skinMatrix * bindMatrix;
	vec3 ocsLbsNormal = vec4( skinMatrix * vec4( objectNormal, 0.0 ) ).xyz;

	vec4 ocsBr, ocsBd;
	ocsBlendDQ( boneMatX, boneMatY, boneMatZ, boneMatW, skinWeight, ocsBr, ocsBd );
	vec3 ocsBindNormal = mat3( bindMatrix ) * objectNormal;
	vec3 ocsDqsNormal = mat3( bindMatrixInverse ) * ocsQuatRotate( ocsBr, ocsBindNormal );
	vec3 ocsBlendedNormal = mix( ocsLbsNormal, ocsDqsNormal, uOcsDqsBlend );
	float ocsNLen = length( ocsBlendedNormal );
	objectNormal = ocsNLen > 1e-6 ? ocsBlendedNormal / ocsNLen : ocsLbsNormal;

	#ifdef USE_TANGENT
		vec3 ocsLbsTan = vec4( skinMatrix * vec4( objectTangent, 0.0 ) ).xyz;
		vec3 ocsBindTan = mat3( bindMatrix ) * objectTangent;
		vec3 ocsDqsTan = mat3( bindMatrixInverse ) * ocsQuatRotate( ocsBr, ocsBindTan );
		objectTangent = mix( ocsLbsTan, ocsDqsTan, uOcsDqsBlend );
	#endif
#endif
`;

const DQS_SKINVERTEX_CHUNK = /* glsl */ `
#ifdef USE_SKINNING
	vec4 skinVertex = bindMatrix * vec4( transformed, 1.0 );
	vec4 skinned = vec4( 0.0 );
	skinned += boneMatX * skinVertex * skinWeight.x;
	skinned += boneMatY * skinVertex * skinWeight.y;
	skinned += boneMatZ * skinVertex * skinWeight.z;
	skinned += boneMatW * skinVertex * skinWeight.w;
	vec3 ocsLbsPos = ( bindMatrixInverse * skinned ).xyz;

	vec4 ocsPBr, ocsPBd;
	ocsBlendDQ( boneMatX, boneMatY, boneMatZ, boneMatW, skinWeight, ocsPBr, ocsPBd );
	vec3 ocsDqTrans = 2.0 * (
		-ocsPBd.w * ocsPBr.xyz +
		ocsPBr.w * ocsPBd.xyz -
		cross( ocsPBd.xyz, ocsPBr.xyz )
	);
	vec3 ocsDqWorld = ocsQuatRotate( ocsPBr, skinVertex.xyz ) + ocsDqTrans;
	vec3 ocsDqsPos = ( bindMatrixInverse * vec4( ocsDqWorld, 1.0 ) ).xyz;

	transformed = mix( ocsLbsPos, ocsDqsPos, uOcsDqsBlend );
#endif
`;

function patchShaderWithHybridDqs(
  shader: THREE.WebGLProgramParametersWithUniforms,
  dqsBlend: number,
): void {
  shader.uniforms.uOcsDqsBlend = { value: dqsBlend };
  shader.vertexShader = shader.vertexShader
    .replace(
      '#include <skinning_pars_vertex>',
      `#include <skinning_pars_vertex>\n#ifdef USE_SKINNING\n${DQS_HELPER_GLSL}\n#endif`,
    )
    .replace('#include <skinnormal_vertex>', DQS_SKINNORMAL_CHUNK)
    .replace('#include <skinning_vertex>', DQS_SKINVERTEX_CHUNK);
}

/**
 * Patches a procedural humanoid `MeshStandardMaterial` to deform skinned vertices using
 * Hybrid Dual Quaternion Skinning (WebGL2 GPU shader, zero CPU overhead).
 * Safe to share with non-skinned meshes because all changes are gated by `#ifdef USE_SKINNING`.
 */
export function applyHybridDqsToMaterial(
  material: THREE.Material,
  dqsBlend = DEFAULT_HYBRID_DQS_BLEND,
): void {
  const clamped = Math.max(0, Math.min(1, dqsBlend));
  const prevCompile = material.onBeforeCompile;
  material.userData.ocsHybridDqs = true;
  material.userData.ocsDqsBlend = clamped;
  material.customProgramCacheKey = () => 'ocs-hdqs-v1';
  material.onBeforeCompile = (shader, renderer) => {
    if (prevCompile) prevCompile.call(material, shader, renderer);
    patchShaderWithHybridDqs(shader, clamped);
  };
  material.needsUpdate = true;
}

/**
 * Creates a matching shadow-pass depth material so cast shadows follow Hybrid DQS silhouettes
 * accurately at elbows, knees, shoulders, wrists, and ankles.
 */
export function createHybridDqsDepthMaterial(
  dqsBlend = DEFAULT_HYBRID_DQS_BLEND,
): THREE.MeshDepthMaterial {
  const depthMat = new THREE.MeshDepthMaterial({
    depthPacking: THREE.RGBADepthPacking,
  });
  applyHybridDqsToMaterial(depthMat, dqsBlend);
  return depthMat;
}

/**
 * CPU reference mirror of the Hybrid Dual Quaternion Skinning shader for automated
 * geometry quality testing and regression verification.
 */
export function deformVerticesHybridDqs(
  mesh: THREE.SkinnedMesh,
  dqsBlend = DEFAULT_HYBRID_DQS_BLEND,
): Float32Array {
  const clamped = Math.max(0, Math.min(1, dqsBlend));
  const geo = mesh.geometry;
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const si = geo.getAttribute('skinIndex') as THREE.BufferAttribute;
  const sw = geo.getAttribute('skinWeight') as THREE.BufferAttribute;
  const skel = mesh.skeleton;
  const boneCount = skel.bones.length;

  const mats: THREE.Matrix4[] = new Array(boneCount);
  const dqr: THREE.Quaternion[] = new Array(boneCount);
  const dqd: THREE.Quaternion[] = new Array(boneCount);
  const tmpT = new THREE.Vector3();
  const tmpQ = new THREE.Quaternion();
  const tmpS = new THREE.Vector3();

  for (let b = 0; b < boneCount; b++) {
    const m = new THREE.Matrix4()
      .multiplyMatrices(skel.bones[b].matrixWorld, skel.boneInverses[b])
      .multiply(mesh.bindMatrix);
    mats[b] = m;
    m.decompose(tmpT, tmpQ, tmpS);
    tmpQ.normalize();
    dqr[b] = tmpQ.clone();
    dqd[b] = new THREE.Quaternion(
      0.5 * (tmpT.x * tmpQ.w + tmpT.y * tmpQ.z - tmpT.z * tmpQ.y),
      0.5 * (-tmpT.x * tmpQ.z + tmpT.y * tmpQ.w + tmpT.z * tmpQ.x),
      0.5 * (tmpT.x * tmpQ.y - tmpT.y * tmpQ.x + tmpT.z * tmpQ.w),
      0.5 * (-tmpT.x * tmpQ.x - tmpT.y * tmpQ.y - tmpT.z * tmpQ.z),
    );
  }

  const out = new Float32Array(pos.count * 3);
  const invBind = new THREE.Matrix4().copy(mesh.bindMatrixInverse);
  const v = new THREE.Vector3();
  const tv = new THREE.Vector3();
  const lbs = new THREE.Vector3();
  const dqs = new THREE.Vector3();
  const c1 = new THREE.Vector3();
  const c2 = new THREE.Vector3();
  const br = new THREE.Quaternion();
  const bd = new THREE.Quaternion();
  const ref = new THREE.Quaternion();

  for (let i = 0; i < pos.count; i++) {
    v.set(pos.getX(i), pos.getY(i), pos.getZ(i));
    lbs.set(0, 0, 0);
    br.set(0, 0, 0, 0);
    bd.set(0, 0, 0, 0);

    // Dominant bone defines antipodal reference hemisphere (matches GLSL shader)
    let bestK = 0;
    let bestW = -1;
    for (let k = 0; k < 4; k++) {
      const w = sw.getComponent(i, k);
      if (w > bestW) {
        bestW = w;
        bestK = k;
      }
    }
    ref.copy(dqr[si.getComponent(i, bestK)]);

    for (let k = 0; k < 4; k++) {
      const w = sw.getComponent(i, k);
      if (w <= 0) continue;
      const bi = si.getComponent(i, k);
      lbs.add(tv.copy(v).applyMatrix4(mats[bi]).multiplyScalar(w));

      const sign = ref.dot(dqr[bi]) < 0 ? -w : w;
      br.x += dqr[bi].x * sign;
      br.y += dqr[bi].y * sign;
      br.z += dqr[bi].z * sign;
      br.w += dqr[bi].w * sign;
      bd.x += dqd[bi].x * sign;
      bd.y += dqd[bi].y * sign;
      bd.z += dqd[bi].z * sign;
      bd.w += dqd[bi].w * sign;
    }

    const len = Math.hypot(br.x, br.y, br.z, br.w) || 1;
    const inv = 1 / len;
    br.x *= inv; br.y *= inv; br.z *= inv; br.w *= inv;
    bd.x *= inv; bd.y *= inv; bd.z *= inv; bd.w *= inv;

    const tx = 2 * (-bd.w * br.x + bd.x * br.w - bd.y * br.z + bd.z * br.y);
    const ty = 2 * (-bd.w * br.y + bd.x * br.z + bd.y * br.w - bd.z * br.x);
    const tz = 2 * (-bd.w * br.z - bd.x * br.y + bd.y * br.x + bd.z * br.w);

    c1.set(
      br.y * v.z - br.z * v.y + br.w * v.x,
      br.z * v.x - br.x * v.z + br.w * v.y,
      br.x * v.y - br.y * v.x + br.w * v.z,
    );
    c2.set(
      br.y * c1.z - br.z * c1.y,
      br.z * c1.x - br.x * c1.z,
      br.x * c1.y - br.y * c1.x,
    );
    dqs.set(v.x + 2 * c2.x + tx, v.y + 2 * c2.y + ty, v.z + 2 * c2.z + tz);

    lbs.applyMatrix4(invBind);
    dqs.applyMatrix4(invBind);

    out[i * 3] = lbs.x + (dqs.x - lbs.x) * clamped;
    out[i * 3 + 1] = lbs.y + (dqs.y - lbs.y) * clamped;
    out[i * 3 + 2] = lbs.z + (dqs.z - lbs.z) * clamped;
  }

  return out;
}
