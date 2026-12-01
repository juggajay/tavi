// More of three.js's types, for the 3D Pebble. three ships none of its own and the model viewer's file beside it
// (../model3d-viewer/three.d.ts) declares only what that viewer uses; this adds what the character uses, checked against
// three 0.186.1's source. The two files describe the same module and are read together.

declare module "three" {
  export const NoToneMapping: number;
  export const BackSide: number;
  export const NormalBlending: number;
  export const CustomBlending: number;
  export const AddEquation: number;
  export const ZeroFactor: number;
  export const OneFactor: number;
  export const SrcAlphaFactor: number;
  export const OneMinusSrcAlphaFactor: number;

  export class Vector4 {
    x: number;
    y: number;
    z: number;
    w: number;
    constructor(x?: number, y?: number, z?: number, w?: number);
    set(x: number, y: number, z: number, w: number): this;
  }
  export class Quaternion {
    copy(q: Quaternion): this;
  }
  export class Matrix4 {
    copy(m: Matrix4): this;
    invert(): this;
  }
  interface Vector3 {
    dot(v: Vector3): number;
    cross(v: Vector3): this;
    crossVectors(a: Vector3, b: Vector3): this;
    negate(): this;
    applyMatrix4(m: Matrix4): this;
    transformDirection(m: Matrix4): this;
    unproject(camera: Camera): this;
  }
  interface Color {
    r: number;
    g: number;
    b: number;
    /** No colour space given: the numbers are kept exactly as they are. */
    setRGB(r: number, g: number, b: number): this;
    copy(c: Color): this;
  }
  interface Object3D {
    quaternion: Quaternion;
    matrixWorld: Matrix4;
    frustumCulled: boolean;
    renderOrder: number;
    localToWorld(v: Vector3): Vector3;
  }
  interface Camera {
    matrixWorldInverse: Matrix4;
  }
  interface PerspectiveCamera {
    fov: number;
    setViewOffset(fullWidth: number, fullHeight: number, x: number, y: number, width: number, height: number): void;
  }
  interface BufferAttribute {
    count: number;
    needsUpdate: boolean;
    getX(i: number): number;
    getY(i: number): number;
    getZ(i: number): number;
    setXYZ(i: number, x: number, y: number, z: number): this;
  }
  interface BufferGeometry {
    attributes: Record<string, BufferAttribute>;
    deleteAttribute(name: string): this;
    setIndex(index: BufferAttribute): this;
  }
  export class BoxGeometry extends BufferGeometry {
    constructor(w?: number, h?: number, d?: number, ws?: number, hs?: number, ds?: number);
  }
  export class SphereGeometry extends BufferGeometry {
    constructor(radius?: number, widthSegments?: number, heightSegments?: number);
  }

  export type Uniforms = Record<string, { value: unknown }>;
  export type ShaderMaterialParameters = {
    uniforms?: Uniforms;
    vertexShader?: string;
    fragmentShader?: string;
    side?: number;
    transparent?: boolean;
    depthWrite?: boolean;
    depthTest?: boolean;
    toneMapped?: boolean;
    blending?: number;
    blendEquation?: number;
    blendSrc?: number;
    blendDst?: number;
    blendSrcAlpha?: number | null;
    blendDstAlpha?: number | null;
  };
  export class ShaderMaterial extends Material {
    uniforms: Uniforms;
    constructor(p?: ShaderMaterialParameters);
  }
  /** What onBeforeCompile is handed: the program's text before it is built, and its values. */
  export type ShaderText = { uniforms: Uniforms; vertexShader: string; fragmentShader: string };
  export class MeshPhysicalMaterial extends Material {
    color: Color;
    onBeforeCompile: (shader: ShaderText) => void;
    constructor(p?: { color?: Color | string | number; roughness?: number; metalness?: number; clearcoat?: number; clearcoatRoughness?: number; dithering?: boolean });
  }
  interface WebGLRenderer {
    /** Builds every program the scene needs without holding up the page where the browser can (0.186: WebGLRenderer.compileAsync). */
    compileAsync(scene: Object3D, camera: Camera): Promise<unknown>;
  }
}
