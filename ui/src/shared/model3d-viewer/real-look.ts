// The everyday look for 3D models (real-look-map.ts has the table): pictures from the baked pack instead of the drawn
// grain, eased edges, a neutral tone and one soft key light, and soft shading where parts meet (ambient occlusion) once
// the view is at rest. A chunk of its own, fetched by the viewer after the model is already on screen in the drawn look,
// and only when the setting is on; the pictures are fetched only for the materials the model uses, once per visit.
import * as THREE from "three";
import { GTAOPass } from "three/addons/postprocessing/GTAOPass.js";
import { FullScreenQuad } from "three/addons/postprocessing/Pass.js";
import type { ModelMaterial } from "../../../../src/shared/protocol";
import { grainPair } from "./grain-blend";
import { EASE_MM, LOOKS, packFile, packFiles, repeatOf, edgeEase, type Face, type MapKind, type PackSize } from "./real-look-map";

/** The pictures, decoded, kept for the visit: a model opened again (or changed) doesn't fetch or decode them again. */
const pictures = new Map<string, Promise<HTMLImageElement>>();
function picture(url: string) {
  let p = pictures.get(url);
  if (!p) {
    p = (async () => {
      const img = new Image();
      img.decoding = "async";
      img.src = url;
      await img.decode();
      return img;
    })();
    p.catch(() => pictures.delete(url)); // not kept: a later model tries again
    pictures.set(url, p);
  }
  return p;
}

/** The light and finish for the real look, next to the drawn look's (viewer.ts). */
export const STAGE = { toneMapping: THREE.NeutralToneMapping, exposure: 0.95, key: 2.8, keyDir: [-0.5, -1.0, 1.1] as [number, number, number], fill: 0.1, env: 0.55, shadowRadius: 10, shadowSamples: 16, floor: 0.2 };

/** Eased edges: the shading normal bends towards the two faces' bisector within EASE_MM of a sharp convex edge (at least
 *  about a pixel and a half on screen), using the attributes edgeEase() gives each part. The shape doesn't change. */
function ease(m: THREE.MeshStandardMaterial) {
  m.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec3 easeD;\nattribute vec3 easeA;\nattribute vec3 easeB;\nattribute vec3 easeC;\nvarying vec3 vEaseD;\nvarying vec3 vEaseA;\nvarying vec3 vEaseB;\nvarying vec3 vEaseC;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvEaseD = easeD;\nvEaseA = normalMatrix * easeA;\nvEaseB = normalMatrix * easeB;\nvEaseC = normalMatrix * easeC;");
    s.fragmentShader = s.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vEaseD;\nvarying vec3 vEaseA;\nvarying vec3 vEaseB;\nvarying vec3 vEaseC;")
      .replace(
        "#include <normal_fragment_maps>",
        `#include <normal_fragment_maps>
        {
          vec3 easeW = max(vec3(${EASE_MM.toFixed(2)}), fwidth(vEaseD) * 1.5);
          vec3 easeT = 1.0 - smoothstep(vec3(0.0), easeW, vEaseD);
          normal = normalize(mix(normal, normalize(vEaseA), easeT.x));
          normal = normalize(mix(normal, normalize(vEaseB), easeT.y));
          normal = normalize(mix(normal, normalize(vEaseC), easeT.z));
        }`,
      );
  };
  m.customProgramCacheKey = () => "tavi-ease-1";
  return m;
}
/** The eased-edge attributes on a part's geometry (once), from its own corners: a plain board's, or the CAD engine's
 *  exact shape once it has swapped in (three corners a triangle either way). */
export function easeGeometry(g: THREE.BufferGeometry) {
  if (g.getAttribute("easeD")) return;
  const e = edgeEase(g.getAttribute("position")!.array as Float32Array, g.getAttribute("normal")!.array as Float32Array);
  g.setAttribute("easeD", new THREE.BufferAttribute(e.d, 3));
  g.setAttribute("easeA", new THREE.BufferAttribute(e.a, 3));
  g.setAttribute("easeB", new THREE.BufferAttribute(e.b, 3));
  g.setAttribute("easeC", new THREE.BufferAttribute(e.c, 3));
}

/** One viewer's real look: its textures (its own, as each viewer has its own drawing context) and its materials. */
export class RealLook {
  private tex = new Map<string, THREE.Texture>();
  private made: THREE.Material[] = [];
  files: string[] = [];
  constructor(private renderer: THREE.WebGLRenderer, private size: PackSize, private aniso: number) {}

  /** Fetch and decode the pictures these materials use. False if any can't be had (then nothing changes). */
  async load(materials: ModelMaterial[]) {
    this.files = packFiles(materials, this.size);
    try {
      const imgs = await Promise.all(this.files.map((f) => picture(f)));
      for (const m of materials)
        for (const face of [LOOKS[m].side, LOOKS[m].end])
          for (const [kind, id] of Object.entries(face.maps ?? {})) {
            const url = packFile(this.size, id!, kind as MapKind);
            if (this.tex.has(url)) continue;
            const t = new THREE.Texture(imgs[this.files.indexOf(url)]);
            t.wrapS = t.wrapT = THREE.RepeatWrapping;
            t.colorSpace = kind === "color" ? THREE.SRGBColorSpace : THREE.NoColorSpace;
            t.anisotropy = this.aniso;
            const [rx, ry] = repeatOf(face);
            t.repeat.set(rx, ry);
            if (face.offset) t.offset.set(face.offset[0], face.offset[1]);
            t.needsUpdate = true;
            this.tex.set(url, t);
          }
      return true;
    } catch {
      return false;
    }
  }
  /** Put every texture on the graphics card now, before the frame that first draws it. */
  upload() {
    for (const t of this.tex.values()) this.renderer.initTexture(t);
  }
  private map(face: Face, kind: MapKind) {
    const id = face.maps?.[kind];
    return id ? (this.tex.get(packFile(this.size, id, kind)) ?? null) : null;
  }
  /** A part's two materials (group 0, group 1), with its own slight tint so two boards aren't copies. */
  materials(m: ModelMaterial, tint: number): [THREE.Material, THREE.Material] {
    const one = (f: Face) => {
      const c = f.flat ? new THREE.Color(f.flat).multiplyScalar(tint) : new THREE.Color(tint, tint, tint * 0.99);
      const n = f.normalScale ?? 1;
      const mat = ease(
        new THREE.MeshStandardMaterial({
          color: c,
          map: this.map(f, "color"),
          normalMap: this.map(f, "normal"),
          normalScale: new THREE.Vector2(n, n),
          roughnessMap: this.map(f, "rough"),
          roughness: f.roughness,
          metalness: f.metalness ?? 0,
          polygonOffset: true,
          polygonOffsetFactor: 1,
          polygonOffsetUnits: 1,
        }),
      );
      this.made.push(mat);
      return mat;
    };
    const look = LOOKS[m];
    // each taught the other's pictures, for curved faces (grain-blend.ts)
    return grainPair([one(look.side), one(look.end)]);
  }
  dispose() {
    for (const t of this.tex.values()) t.dispose();
    for (const m of this.made) m.dispose();
    this.tex.clear();
    this.made.length = 0;
  }
}

/**
 * Soft shading where parts meet and in corners, drawn once the view is at rest (never while it moves): three's GTAO
 * works out how open each pixel is, then the drawing on the canvas is darkened by it. Where the floor shows through
 * (the canvas is see-through there), a little shade is added beside the model, like a soft contact shadow.
 */
export class RestShade {
  private pass: GTAOPass;
  private quad: FullScreenQuad;
  private blend: THREE.ShaderMaterial;
  private w = 0;
  private h = 0;
  constructor(scene: THREE.Scene, camera: THREE.PerspectiveCamera, private R: number, phone: boolean, public strength = 0.55) {
    this.pass = new GTAOPass(scene, camera, 64, 64);
    this.pass.output = GTAOPass.OUTPUT.Off;
    this.pass.updateGtaoMaterial({ radius: R * 0.06, distanceExponent: 1.4, thickness: R * 0.02, scale: 1, samples: phone ? 8 : 16 });
    this.pass.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: phone ? 8 : 16 });
    this.blend = new THREE.ShaderMaterial({
      uniforms: { tAO: { value: null }, strength: { value: strength } },
      vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
      fragmentShader: "uniform sampler2D tAO; uniform float strength; varying vec2 vUv; void main() { float s = (1.0 - texture2D(tAO, vUv).r) * strength; gl_FragColor = vec4(0.0, 0.0, 0.0, s); }",
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    });
    this.quad = new FullScreenQuad(this.blend);
  }
  /** Shade what has just been drawn on the canvas (w × h device pixels). */
  draw(renderer: THREE.WebGLRenderer, w: number, h: number) {
    if (w !== this.w || h !== this.h) {
      this.pass.setSize(w, h);
      this.w = w;
      this.h = h;
    }
    this.pass.render(renderer, null, null);
    renderer.setRenderTarget(null);
    this.blend.uniforms.tAO.value = this.pass.gtaoMap;
    this.blend.uniforms.strength.value = this.strength;
    const auto = renderer.autoClear;
    renderer.autoClear = false;
    this.quad.render(renderer);
    renderer.autoClear = auto;
  }
  dispose() {
    this.pass.dispose();
    this.blend.dispose();
    this.quad.dispose();
  }
}
