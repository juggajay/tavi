// Curved faces' grain (src/shared/model3d/cadMesh.ts works out the shares): a part's two materials (long grain and end
// grain; a ply face and its layers) each learn the other's pictures, so a curved face, drawn in one of them, can blend
// its own look taken two ways with the other's, corner by corner. A rounded corner then runs from the long grain of the
// side into the end grain of the end with no seam, and a round from the top into the edge. A flat face has no share of
// anything else (its shares are nought) and draws exactly as before; so do the plain blocks, whose shares are all nought.
// Both looks use it: the drawn look's materials (textures.ts) and the real look's (real-look.ts).
import * as THREE from "three";

/** The attributes a part's geometry carries for it: the second way's and the other material's coordinates, and their
 *  shares. Nought for a shape with no curved faces (the plain blocks). */
export function grainAttributes(g: THREE.BufferGeometry, d?: { uvB: Float32Array; uvO: Float32Array; grainW: Float32Array }) {
  const n = g.getAttribute("position")!.count;
  g.setAttribute("uvB", new THREE.BufferAttribute(d?.uvB ?? new Float32Array(n * 2), 2));
  g.setAttribute("uvO", new THREE.BufferAttribute(d?.uvO ?? new Float32Array(n * 2), 2));
  g.setAttribute("grainW", new THREE.BufferAttribute(d?.grainW ?? new Float32Array(n * 2), 2));
}

/** A copy of three's getTangentFrame, which is only there when the material has a normal map of its own. */
const FRAME = `
mat3 grainFrame( vec3 eye_pos, vec3 surf_norm, vec2 uv ) {
  vec3 q0 = dFdx( eye_pos.xyz );
  vec3 q1 = dFdy( eye_pos.xyz );
  vec2 st0 = dFdx( uv.st );
  vec2 st1 = dFdy( uv.st );
  vec3 N = surf_norm;
  vec3 q1perp = cross( q1, N );
  vec3 q0perp = cross( N, q0 );
  vec3 T = q1perp * st0.x + q0perp * st1.x;
  vec3 B = q1perp * st0.y + q0perp * st1.y;
  float det = max( dot( T, T ), dot( B, B ) );
  float scale = ( det == 0.0 ) ? 0.0 : inversesqrt( det );
  return mat3( T * scale, B * scale, N );
}`;

/**
 * Teach one material the other's pictures. The second way samples this material's own pictures with its colour
 * picture's tile (a face's pictures share one tile: real-look-map.ts repeatOf). Runs after any change the material
 * already makes to its shader (the real look's eased edges, which then bend the blended normal).
 */
function learn(m: THREE.MeshStandardMaterial, o: THREE.MeshStandardMaterial) {
  const prev = m.onBeforeCompile;
  const prevKey = m.customProgramCacheKey;
  const om = o.map, on = o.normalMap, or = o.roughnessMap;
  for (const t of [om, on, or]) t?.updateMatrix();
  const flags = `${om ? "c" : ""}${on ? "n" : ""}${or ? "r" : ""}`;
  m.onBeforeCompile = (s) => {
    prev.call(m, s);
    s.uniforms.otherMap = { value: om };
    s.uniforms.otherMapT = { value: om?.matrix ?? null };
    s.uniforms.otherNormalMap = { value: on };
    s.uniforms.otherNormalT = { value: on?.matrix ?? null };
    s.uniforms.otherNormalScale = { value: o.normalScale };
    s.uniforms.otherRoughMap = { value: or };
    s.uniforms.otherRoughT = { value: or?.matrix ?? null };
    s.uniforms.otherRoughness = { value: o.roughness };
    const defs = `${om ? "#define GRAIN_OTHER_MAP\n" : ""}${on ? "#define GRAIN_OTHER_NORMAL\n" : ""}${or ? "#define GRAIN_OTHER_ROUGH\n" : ""}`;
    s.vertexShader = s.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec2 uvB;\nattribute vec2 uvO;\nattribute vec2 grainW;\nvarying vec2 vUvB;\nvarying vec2 vUvO;\nvarying vec2 vGrainW;")
      .replace(
        "#include <uv_vertex>",
        `#include <uv_vertex>
        #ifdef USE_MAP
          vUvB = ( mapTransform * vec3( uvB, 1.0 ) ).xy;
        #else
          vUvB = uvB;
        #endif
        vUvO = uvO;
        vGrainW = grainW;`,
      );
    s.fragmentShader = s.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        ${defs}
        varying vec2 vUvB;
        varying vec2 vUvO;
        varying vec2 vGrainW;
        #ifdef GRAIN_OTHER_MAP
          uniform sampler2D otherMap;
          uniform mat3 otherMapT;
        #endif
        #ifdef GRAIN_OTHER_NORMAL
          uniform sampler2D otherNormalMap;
          uniform mat3 otherNormalT;
          uniform vec2 otherNormalScale;
        #endif
        #ifdef GRAIN_OTHER_ROUGH
          uniform sampler2D otherRoughMap;
          uniform mat3 otherRoughT;
        #endif
        uniform float otherRoughness;
        ${FRAME}`,
      )
      .replace(
        "#include <map_fragment>",
        `{
          float gwB = vGrainW.x, gwO = vGrainW.y, gwA = 1.0 - gwB - gwO;
          #ifdef USE_MAP
            vec4 gOwn = texture2D( map, vMapUv ) * gwA + texture2D( map, vUvB ) * gwB;
          #else
            vec4 gOwn = vec4( gwA + gwB );
          #endif
          #ifdef GRAIN_OTHER_MAP
            vec4 gOther = texture2D( otherMap, ( otherMapT * vec3( vUvO, 1.0 ) ).xy );
          #else
            vec4 gOther = vec4( 1.0 );
          #endif
          diffuseColor *= gOwn + gOther * gwO;
        }`,
      )
      .replace(
        "#include <roughnessmap_fragment>",
        `float roughnessFactor = roughness;
        {
          float gwB = vGrainW.x, gwO = vGrainW.y, gwA = 1.0 - gwB - gwO;
          #ifdef USE_ROUGHNESSMAP
            float gOwnR = texture2D( roughnessMap, vRoughnessMapUv ).g * gwA + texture2D( roughnessMap, vUvB ).g * gwB;
          #else
            float gOwnR = gwA + gwB;
          #endif
          float gOtherR = otherRoughness;
          #ifdef GRAIN_OTHER_ROUGH
            gOtherR *= texture2D( otherRoughMap, ( otherRoughT * vec3( vUvO, 1.0 ) ).xy ).g;
          #endif
          roughnessFactor = roughness * gOwnR + gOtherR * gwO;
        }`,
      )
      .replace(
        "#include <normal_fragment_maps>",
        `#include <normal_fragment_maps>
        {
          float gwB = vGrainW.x, gwO = vGrainW.y, gwA = 1.0 - gwB - gwO;
          vec3 gGeo = nonPerturbedNormal;
          vec3 gOwnN = normal;
          #ifdef USE_NORMALMAP_TANGENTSPACE
            vec3 gMapB = texture2D( normalMap, vUvB ).xyz * 2.0 - 1.0;
            gMapB.xy *= normalScale;
            vec3 gSum = normal * gwA + normalize( grainFrame( - vViewPosition, gGeo, vUvB ) * gMapB ) * gwB;
            gOwnN = dot( gSum, gSum ) > 1e-8 ? normalize( gSum ) : gGeo;
          #endif
          vec3 gOtherN = gGeo;
          #ifdef GRAIN_OTHER_NORMAL
            vec2 gUvN = ( otherNormalT * vec3( vUvO, 1.0 ) ).xy;
            vec3 gMapO = texture2D( otherNormalMap, gUvN ).xyz * 2.0 - 1.0;
            gMapO.xy *= otherNormalScale;
            gOtherN = normalize( grainFrame( - vViewPosition, gGeo, gUvN ) * gMapO );
          #endif
          normal = normalize( mix( gOwnN, gOtherN, gwO ) );
        }`,
      );
  };
  m.customProgramCacheKey = () => `${prevKey.call(m)}|tavi-grain-1-${flags}`;
}

/** A part's two materials, each taught the other's pictures (the same material twice when both looks are one). */
export function grainPair<T extends THREE.Material>(pair: [T, T]): [T, T] {
  const [a, b] = pair as unknown as [THREE.MeshStandardMaterial, THREE.MeshStandardMaterial];
  learn(a, b);
  if (b !== a) learn(b, a);
  return pair;
}
