// Types for the parts of three.js the model viewer uses (Stage 9.4). three ships no types of its own, and the usual
// @types/three is another package, which the rules for this stage don't allow; so this declares just what is used,
// checked against three 0.186.1's source. Add to it when the viewer uses something new.

declare module "three" {
  export const ACESFilmicToneMapping: number;
  export const SRGBColorSpace: string;
  export const PCFSoftShadowMap: number;
  export const PCFShadowMap: number;
  export const RepeatWrapping: number;
  // the real look (real-look.ts; its blending and ShaderMaterial come from ../pebble3d/three.d.ts, read with this)
  export const NeutralToneMapping: number;
  export const VSMShadowMap: number;
  export const NoColorSpace: string;

  export class Vector2 {
    x: number;
    y: number;
    constructor(x?: number, y?: number);
    set(x: number, y: number): this;
  }
  export class Vector3 {
    x: number;
    y: number;
    z: number;
    constructor(x?: number, y?: number, z?: number);
    set(x: number, y: number, z: number): this;
    setScalar(s: number): this;
    copy(v: Vector3): this;
    clone(): Vector3;
    add(v: Vector3): this;
    sub(v: Vector3): this;
    addScaledVector(v: Vector3, s: number): this;
    multiplyScalar(s: number): this;
    normalize(): this;
    length(): number;
    setLength(l: number): this;
    distanceTo(v: Vector3): number;
    lerpVectors(a: Vector3, b: Vector3, t: number): this;
    applyAxisAngle(axis: Vector3, angle: number): this;
    project(camera: Camera): this;
    setComponent(index: number, value: number): this;
    toArray(): [number, number, number];
  }
  export class Euler {
    x: number;
    y: number;
    z: number;
  }
  export class Color {
    constructor(r?: number | string, g?: number, b?: number);
    multiplyScalar(s: number): this;
    copy(c: Color): this;
    clone(): Color;
    lerp(c: Color, t: number): this;
    setRGB(r: number, g: number, b: number): this;
  }
  export class Box3 {
    min: Vector3;
    max: Vector3;
    constructor(min?: Vector3, max?: Vector3);
    expandByPoint(p: Vector3): this;
    union(b: Box3): this;
    getSize(target: Vector3): Vector3;
    getCenter(target: Vector3): Vector3;
    containsPoint(p: Vector3): boolean;
  }
  // The project space's picking and cutting (ui/src/hq/space).
  export class Plane {
    constructor(normal?: Vector3, constant?: number);
    set(normal: Vector3, constant: number): this;
    distanceToPoint(p: Vector3): number;
  }
  export class Ray {
    origin: Vector3;
    direction: Vector3;
    intersectBox(box: Box3, target: Vector3): Vector3 | null;
  }
  export type Intersection = { distance: number; point: Vector3; face?: { normal: Vector3 } | null };
  export class Raycaster {
    ray: Ray;
    setFromCamera(coords: Vector2, camera: Camera): void;
    intersectObject(o: Object3D, recursive?: boolean): Intersection[];
  }

  export class Object3D {
    name: string;
    position: Vector3;
    rotation: Euler;
    scale: Vector3;
    up: Vector3;
    children: Object3D[];
    castShadow: boolean;
    receiveShadow: boolean;
    visible: boolean;
    add(...o: Object3D[]): this;
    traverse(fn: (o: Object3D) => void): void;
    lookAt(v: Vector3): void;
    updateMatrixWorld(force?: boolean): void;
  }
  export class Group extends Object3D {}
  export class Scene extends Object3D {
    environment: Texture | null;
    environmentIntensity: number;
  }
  export class Camera extends Object3D {
    clone(): this;
  }
  export class PerspectiveCamera extends Camera {
    aspect: number;
    constructor(fov?: number, aspect?: number, near?: number, far?: number);
    updateProjectionMatrix(): void;
  }
  export class OrthographicCamera extends Camera {
    left: number;
    right: number;
    top: number;
    bottom: number;
    near: number;
    far: number;
    /** The light's shadow reach, fitted to the floor (viewer.ts fitShadow). */
    updateProjectionMatrix(): void;
  }

  export class Texture {
    name: string;
    wrapS: number;
    wrapT: number;
    colorSpace: string;
    anisotropy: number;
    repeat: Vector2;
    offset: Vector2;
    needsUpdate: boolean;
    /** Its tile as a 3 x 3 matrix (offset and repeat), for a shader that samples it itself (grain-blend.ts). */
    matrix: unknown;
    updateMatrix(): void;
    constructor(image?: HTMLImageElement | HTMLCanvasElement | ImageBitmap);
    dispose(): void;
  }
  export class CanvasTexture extends Texture {
    constructor(canvas: HTMLCanvasElement);
  }

  export class BufferAttribute {
    constructor(array: ArrayLike<number>, itemSize: number);
    // a part's own corners (the real look's eased edges read them; the checks count triangles)
    readonly array: ArrayLike<number>;
    readonly count: number;
  }
  export class BufferGeometry {
    setAttribute(name: string, a: BufferAttribute): this;
    getAttribute(name: string): BufferAttribute | undefined;
    addGroup(start: number, count: number, materialIndex?: number): void;
    computeBoundingSphere(): void;
    // the room file's flat marks (room.ts)
    rotateX(angle: number): this;
    translate(x: number, y: number, z: number): this;
    dispose(): void;
  }
  export class PlaneGeometry extends BufferGeometry {
    constructor(w?: number, h?: number);
  }

  export class Material {
    userData: Record<string, unknown>;
    clippingPlanes: Plane[] | null;
    clipShadows: boolean;
    transparent: boolean;
    opacity: number;
    depthWrite: boolean;
    needsUpdate: boolean;
    /** The real look's eased edges add to the standard shader here (real-look.ts). */
    onBeforeCompile: (shader: { uniforms: Record<string, { value: unknown }>; vertexShader: string; fragmentShader: string }) => void;
    customProgramCacheKey: () => string;
    dispose(): void;
  }
  export type MeshStandardMaterialParameters = {
    color?: Color | string | number;
    map?: Texture | null;
    normalMap?: Texture | null;
    normalScale?: Vector2;
    roughnessMap?: Texture | null;
    roughness?: number;
    metalness?: number;
    polygonOffset?: boolean;
    polygonOffsetFactor?: number;
    polygonOffsetUnits?: number;
  };
  export class MeshStandardMaterial extends Material {
    color: Color;
    emissive: Color;
    map: Texture | null;
    normalMap: Texture | null;
    // what a part's other material learns of it (grain-blend.ts)
    normalScale: Vector2;
    roughnessMap: Texture | null;
    roughness: number;
    constructor(p?: MeshStandardMaterialParameters);
  }
  export class LineBasicMaterial extends Material {
    constructor(p?: { color?: Color | string | number; transparent?: boolean; opacity?: number });
    clone(): this;
  }
  export class ShadowMaterial extends Material {
    constructor(p?: { color?: Color | string | number; opacity?: number });
  }
  // the project space's box pick: each part drawn in a flat colour of its own (Viewer3D.partsIn)
  export class MeshBasicMaterial extends Material {
    color: Color;
    constructor(p?: { color?: Color | string | number; toneMapped?: boolean });
  }

  export class Mesh extends Object3D {
    readonly isMesh: true;
    geometry: BufferGeometry;
    material: Material | Material[];
    constructor(geometry?: BufferGeometry, material?: Material | Material[]);
  }
  export class LineSegments extends Object3D {
    material: Material;
    geometry: BufferGeometry;
    constructor(geometry?: BufferGeometry, material?: Material);
  }

  export class Light extends Object3D {
    intensity: number;
  }
  export class DirectionalLight extends Light {
    target: Object3D;
    shadow: { mapSize: Vector2; camera: Camera; bias: number; normalBias: number; radius: number; blurSamples: number; map: { dispose(): void } | null; updateMatrices(light: Light): void };
    constructor(color?: Color | string | number, intensity?: number);
  }
  export class HemisphereLight extends Light {
    constructor(sky?: Color | string | number, ground?: Color | string | number, intensity?: number);
  }

  export class WebGLRenderTarget {
    texture: Texture;
    constructor(width?: number, height?: number);
    setSize(width: number, height: number): void;
    dispose(): void;
  }
  export class WebGLRenderer {
    domElement: HTMLCanvasElement;
    toneMapping: number;
    toneMappingExposure: number;
    outputColorSpace: string;
    shadowMap: { enabled: boolean; type: number; autoUpdate: boolean; needsUpdate: boolean };
    localClippingEnabled: boolean;
    autoClear: boolean;
    capabilities: { getMaxAnisotropy(): number };
    // the real look: its programs compiled before it is swapped in, its textures uploaded, its shading pass
    compileAsync(scene: Object3D, camera: Camera, targetScene?: Scene | null): Promise<unknown>;
    initTexture(texture: Texture): void;
    getDrawingBufferSize(target: Vector2): Vector2;
    setRenderTarget(target: WebGLRenderTarget | null): void;
    readRenderTargetPixels(target: WebGLRenderTarget, x: number, y: number, width: number, height: number, buffer: Uint8Array): void;
    constructor(p?: { canvas?: HTMLCanvasElement; antialias?: boolean; alpha?: boolean; premultipliedAlpha?: boolean; stencil?: boolean; powerPreference?: string; preserveDrawingBuffer?: boolean });
    setPixelRatio(r: number): void;
    getPixelRatio(): number;
    setSize(w: number, h: number, updateStyle?: boolean): void;
    getSize(target: Vector2): Vector2;
    setClearColor(c: number | string, alpha?: number): void;
    render(scene: Object3D, camera: Camera): void;
    dispose(): void;
    forceContextLoss(): void;
  }
  export class PMREMGenerator {
    constructor(renderer: WebGLRenderer);
    fromScene(scene: Scene, sigma?: number, near?: number, far?: number): WebGLRenderTarget;
    dispose(): void;
  }
}

declare module "three/addons/controls/OrbitControls.js" {
  import type { Camera, Vector3 } from "three";
  export class OrbitControls {
    target: Vector3;
    enabled: boolean;
    enableDamping: boolean;
    dampingFactor: number;
    rotateSpeed: number;
    screenSpacePanning: boolean;
    minDistance: number;
    maxDistance: number;
    constructor(camera: Camera, dom: HTMLElement);
    addEventListener(type: "change" | "start" | "end", fn: () => void): void;
    update(): boolean;
    dispose(): void;
  }
}

// The real look's soft shading at rest (real-look.ts): GTAO worked out by three's pass, drawn with a quad of our own.
declare module "three/addons/postprocessing/GTAOPass.js" {
  import type { Camera, Scene, Texture, WebGLRenderer, WebGLRenderTarget } from "three";
  export class GTAOPass {
    static OUTPUT: { Off: number; Default: number; Diffuse: number; Depth: number; Normal: number; AO: number; Denoise: number };
    output: number;
    readonly gtaoMap: Texture;
    constructor(scene: Scene, camera: Camera, width?: number, height?: number);
    setSize(width: number, height: number): void;
    render(renderer: WebGLRenderer, writeBuffer: WebGLRenderTarget | null, readBuffer: WebGLRenderTarget | null): void;
    updateGtaoMaterial(p: { radius?: number; distanceExponent?: number; thickness?: number; distanceFallOff?: number; scale?: number; samples?: number; screenSpaceRadius?: boolean }): void;
    updatePdMaterial(p: { lumaPhi?: number; depthPhi?: number; normalPhi?: number; radius?: number; radiusExponent?: number; rings?: number; samples?: number }): void;
    dispose(): void;
  }
}
declare module "three/addons/postprocessing/Pass.js" {
  import type { Material, WebGLRenderer } from "three";
  export class FullScreenQuad {
    material: Material;
    constructor(material?: Material);
    render(renderer: WebGLRenderer): void;
    dispose(): void;
  }
}

declare module "three/addons/environments/RoomEnvironment.js" {
  import { Scene } from "three";
  export class RoomEnvironment extends Scene {}
}

declare module "three/addons/exporters/GLTFExporter.js" {
  import type { Object3D } from "three";
  export class GLTFExporter {
    parseAsync(input: Object3D, options?: { binary?: boolean }): Promise<ArrayBuffer | object>;
  }
}

declare module "three/addons/exporters/STLExporter.js" {
  import type { Object3D } from "three";
  export class STLExporter {
    parse(input: Object3D, options?: { binary?: boolean }): DataView | string;
  }
}

declare module "three/addons/exporters/USDZExporter.js" {
  import type { Object3D } from "three";
  export class USDZExporter {
    parseAsync(input: Object3D, options?: { quickLookCompatible?: boolean }): Promise<Uint8Array<ArrayBuffer>>;
  }
}

// The zip library three ships (its USDZ exporter packs with it): the room file's trial opens and repacks one.
declare module "three/addons/libs/fflate.module.js" {
  export function unzipSync(data: Uint8Array): Record<string, Uint8Array>;
  export function zipSync(data: Record<string, Uint8Array | [Uint8Array, { extra?: Record<number, Uint8Array> }]>, opts?: { level?: number; mtime?: Date }): Uint8Array<ArrayBuffer>;
  export function strToU8(s: string): Uint8Array;
  export function strFromU8(d: Uint8Array): string;
}
