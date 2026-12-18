import { modelViewOptions } from "./options";
// The 3D model viewer (Stage 9.4), loaded the first time a model is opened and never before: three.js, soft studio
// light from three's RoomEnvironment, one key light with a soft shadow on a floor that only catches shadows, timber
// drawn with its grain, thin edge lines, and the sizes as an overlay that always faces you at a readable size. One finger
// turns it, two pinch and pan, with a glide; double-tap fits it back. Two controls: Pull apart and Sizes. It draws only
// when something changes, at most once a screen frame, and softens a little while moving if that's what it takes to stay
// smooth (9.8). It also draws pictures for the assistant (look_at_model) and makes files (save_model).
// The everyday look (real-look.ts): once the model is on screen in the drawn look above, and unless the setting
// ui.model_real_look is off, the real look's own chunk and the pictures this model's materials use are fetched, and the
// parts change over to real wood (and stone and steel) in one frame. If they can't be had it stays as it is, quietly.
// The exact shapes (cad-view.ts): a model whose parts have joints, rounded edges, holes or curved outlines opens as
// plain blocks too; then its file from the PC's CAD engine is fetched and each part's real shape swaps in, grain and
// edge lines with it. If the PC can't give it, the plain blocks stay and the reason is said once under the model.
// Pictures for the assistant wait for both. A model without those fields never fetches anything or loads that chunk.
import "./viewer.css";
import * as THREE from "three";
import { giveCopy, usingShareSheet } from "../save";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { buildModel, type BuiltModel } from "../../../../src/shared/model3d/build";
import { usesCad } from "../../../../src/shared/model3d/cadFields";
import type { CadDrawn } from "../../../../src/shared/model3d/cadMesh";
import type { Box3 } from "../../../../src/shared/model3d/math";
import type { Dim3, ModelMaterial, ModelOp, ModelPayload, ModelShot, ModelSide, SurfaceCommand } from "../../../../src/shared/protocol";
import type { ViewState } from "../sheet-viewer/viewer";
import { TextureCache, materialsFor } from "./textures";
import { grainAttributes } from "./grain-blend";
import { analyseParts } from "../../../../src/shared/drawing/parts";
import { clientId } from "../gateway";
import { supportsRoom, roomFile } from "./room";
import { openRoomSheet } from "./room-sheet";
import { makeButton, type MakeOpts } from "./make-menu";
import type { RealLook, RestShade } from "./real-look";

export const MODEL_FOOT = "Model only. Check every size before you make it.";

/** Whether the real look is wanted: the setting ui.model_real_look, on unless he turned it off. A screen that can't ask
 *  (an older gateway, a test server) keeps it on; the pack itself failing is handled where it's fetched. */
async function realLookWanted() {
  try {
    const r = await fetch("/api/settings", { cache: "no-store" });
    if (!r.ok) return true;
    const j = (await r.json()) as Record<string, unknown> & { values?: Record<string, unknown> };
    return (j.values ?? j)["ui.model_real_look"] !== false;
  } catch {
    return true;
  }
}
/** The drawn look's light (as it has been since Stage 9.4); the real look's is STAGE in real-look.ts. */
const DRAWN = { exposure: 0.92, key: 1.75, keyDir: [-0.5, -0.62, 1.9] as P3, fill: 0.25, env: 0.75 };
type Stage = { toneMapping: number; exposure: number; key: number; keyDir: P3; fill: number; env: number; shadowRadius: number; shadowSamples: number; floor: number };

/**
 * The floor that only catches shadows, fading its shade out over the last few hundredths of the light's reach. The real
 * look's soft (VSM) shadow keeps the floor's own depth in its map and blurs it; at the edge of the map the blur can only
 * repeat the last row, so just inside the far edge, where the sloping floor runs away from the light, the floor came out
 * a little behind itself and drew a thin broken line far out on the floor. No part's shadow reaches that band (the reach
 * is ±1.1 R about the model's centre, the model within ±0.87 R of it), so nothing real is faded.
 */
function floorShadow(m: THREE.ShadowMaterial) {
  m.onBeforeCompile = (s) => {
    s.fragmentShader = s.fragmentShader
      .replace(
        "void main() {",
        `float floorReach() {
        #if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
          vec3 c = vDirectionalShadowCoord[ 0 ].xyz / vDirectionalShadowCoord[ 0 ].w;
          float e = min( min( c.x, 1.0 - c.x ), min( c.y, 1.0 - c.y ) );
          return smoothstep( 0.02, 0.05, e );
        #else
          return 1.0;
        #endif
        }
        void main() {`,
      )
      .replace("opacity * ( 1.0 - getShadowMask() )", "opacity * ( 1.0 - getShadowMask() ) * floorReach()");
  };
  m.customProgramCacheKey = () => "tavi-floor-1";
  return m;
}

/** The viewer in a host, or null with a plain line in its place when this screen can't do 3D (no WebGL). */
export function open(host: HTMLElement, payload: ModelPayload, opts: ViewerOpts = {}): Viewer3D | null {
  try {
    return new Viewer3D(host, payload, opts);
  } catch {
    host.innerHTML = '<p class="m3-cant">This screen can\'t show 3D.</p>';
    opts.onError?.("This screen can't show 3D.");
    return null;
  }
}
export type CamState = { pos: [number, number, number]; target: [number, number, number] };
/** actions: more buttons for the row under the model (the desktop's Open project space); onReady: the viewer, once drawn;
 *  make: the item and the app's way of sending, for Make… on the row (make-menu.ts). */
/** realLook: false keeps the drawn look whatever the setting says. cad: false keeps the plain blocks (a change shown
 *  before it is saved, which the PC's CAD engine has no file for); otherwise a saved model (itemId) that uses the CAD
 *  fields gets its exact shapes. */
export type ViewerOpts = { title?: string; camera?: CamState; onView?: () => void; onState?: () => void; phone?: boolean; source?: string; itemId?: string; focusMark?: string; focusIndex?: number; focusParts?: number[]; focusPiece?: string; assembly?: boolean; room?: boolean; actions?: HTMLElement[]; onReady?: (v: Viewer3D) => void; onError?: (message: string) => void; make?: MakeOpts; realLook?: boolean; cad?: boolean };
type P3 = [number, number, number];
/** What the project space asks to see: parts lit (picked), one under the pointer, and parts hidden; the rest dim while any are lit. */
/** marks: a change drawn before it is saved: parts that would be new, changed, and removed (those as ghosts), each in its colour. */
export type SpaceLook = { lit?: number[]; hover?: number; hidden?: number[]; pick?: string; dim?: number; paper?: string; marks?: { added: number[]; changed: number[]; removed: number[]; colours: [string, string, string] } };
/** A cut through the model: across axis (0 x, 1 y, 2 z) at a point in mm, keeping the side below it (-1) or above it (1). */
export type SpaceClip = { axis: 0 | 1 | 2; at: number; keep: -1 | 1 };
export type SpaceHit = { index: number; id: string; point: P3; normal: P3; distance: number };

const reduce = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const V = (a: ArrayLike<number>) => new THREE.Vector3(a[0], a[1], a[2]);
/** Where the camera sits for each view, from the model's centre (z up; front is -y). */
const DIRS: Record<"hero" | ModelSide, [number, number, number]> = {
  hero: [0.53, -0.74, 0.42],
  top: [0, -0.002, 1],
  underneath: [0, -0.002, -1],
  front: [0, -1, 0.0],
  back: [0, 1, 0.0],
  side: [1, 0, 0.0],
};
const ICON_APART =
  '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="7" width="6" height="6" rx="1"/><rect x="11.5" y="7" width="6" height="6" rx="1"/><path d="M8.5 4.5 6 2.5M11.5 4.5 14 2.5M8.5 15.5 6 17.5M11.5 15.5l2.5 2"/></svg>';
const ICON_SIZES = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M3 13h14M3 10.5v5M17 10.5v5M6 13v-1.5M9 13v-2.5M12 13v-1.5M15 13v-2.5"/></svg>';
const ICON_ROOM = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 2.6 15.6 5.8v6.3L10 15.3 4.4 12.1V5.8Z"/><path d="M4.4 5.8 10 9l5.6-3.2M10 9v6.3M2.5 17.5h15"/></svg>';

/** plain: the drawn look's materials (kept for flat colour, files and when the real look isn't there); real: the real
 *  look's, once it has arrived. index: its place in the model's list; tint: its own slight shade. kinds: the materials
 *  its triangles are drawn in, two each (its own; then hardwood once its exact shape brings the dowels its joints added). */
type PartView = { group: THREE.Group; mesh: THREE.Mesh; apart: THREE.Vector3; id: string; name: string; index: number; tint: number; plain: THREE.Material[]; real?: THREE.Material[]; kinds: ModelMaterial[] };
/** Frame times while it moves: the average of the last few frames, and the whole movement's for the meter. */
type Motion = { n: number; sum: number; worst: number; last: number; recent: number[] };
/** Slower than this on average over the last RECENT frames while moving (about 45 a second): draw it softer. */
const SLOW_MS = 22,
  RECENT = 8;

export class Viewer3D {
  readonly root: HTMLElement;
  private stage: HTMLElement;
  private overlay: HTMLCanvasElement;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private tex: TextureCache;
  private env: THREE.Texture;
  private model = new THREE.Group();
  private parts: PartView[] = [];
  private built: BuiltModel;
  private dims: Dim3[];
  private key: THREE.DirectionalLight;
  private floor: THREE.Mesh;
  private ro: ResizeObserver;
  private raf = 0;
  private dead = false;
  private interacting = false;
  private apartT = 0;
  private apartAnim: { from: number; to: number; start: number } | null = null;
  private camAnim: { p0: THREE.Vector3; p1: THREE.Vector3; t0: THREE.Vector3; t1: THREE.Vector3; start: number; dur: number } | null = null;
  private fitDist = 1;
  private lastTap = 0;
  apartOn = false;
  sizesOn = false;
  private viewName = "hero";
  private btnApart: HTMLButtonElement;
  private btnSizes: HTMLButtonElement;
  private disposables: { dispose(): void }[] = [];
  /* Smooth turning. It draws once per screen frame while something moves and not at all otherwise. While it moves it
     times its frames; if they're slow it draws a little softer (fewer pixels), and as a last resort leaves the shadow
     out, until it's smooth. The level it settles on is kept for the rest of this viewing so it doesn't hunt. When it
     stops it draws once at full sharpness with everything on, and writes the movement's frame times to data-ms. */
  private sharp: number[];
  private level = 0;
  private plainMoving = false;
  private motion: Motion | null = null;
  private chained = false;
  private overlayOn = false;
  private ovScale = 1;
  private css: { ink: string; bg: string; family: string } | null = null;
  private marks: number[] = [];
  private assemblyStep = 0;
  private roomSheet: { close(): void } | null = null;
  private roomSaved: Promise<void> | null = null;
  /** Each part's view by its place in the model's list (a part cut away to nothing has none). */
  private byIndex: (PartView | undefined)[] = [];
  private edgeMat!: THREE.LineBasicMaterial;
  private fill: THREE.HemisphereLight;
  private lightAt!: { centre: THREE.Vector3; R: number };
  /** The real look, once it is on (its pictures and materials), and its soft shading at rest. */
  private realLook: RealLook | null = null;
  private shade: RestShade | null = null;
  /** Settles once the real look is on, or won't be (off, or its pictures couldn't be had). Pictures wait for it. */
  readonly lookReady: Promise<void>;
  /** Settles once the exact shapes are in, or won't be (a model without the CAD fields at once). Pictures wait for it. */
  readonly cadReady: Promise<void>;
  /** The real look's chunk and its pictures, from the moment they are had (before its materials are on), so a shape
   *  that swaps in meanwhile gets its eased edges and its dowels' real wood too. */
  private lookMod: typeof import("./real-look") | null = null;
  private lookMaking: RealLook | null = null;
  /** Each part's box with what its joints added, once its exact shape is in (the plain block's until then). */
  private cadBoxes: (Box3 | undefined)[] = [];
  /** The model with its exact shapes in, once they are drawn: what the GLB, STL and room file are made from. */
  private exact: BuiltModel | null = null;
  private cadAbort: AbortController | null = null;
  /** Parts faded to see-through (a part asked for by its number) or ghosts (a part a change would take away): the
   *  soft shading is left out then, as it would show through them. */
  private faded = false;
  private ghosts = false;
  private lastLook: SpaceLook | null = null;

  constructor(
    host: HTMLElement,
    readonly payload: ModelPayload,
    private opts: ViewerOpts = {},
  ) {
    opts = { ...modelViewOptions(opts.source ?? ""), ...opts };
    this.opts = opts;
    this.root = host;
    host.classList.add("m3");
    host.dataset.ready = "0";
    host.dataset.parts = String(payload.parts.length);
    host.dataset.apart = "0";
    host.dataset.sizes = "0";
    host.innerHTML = `<div class="m3-stage"><div class="m3-bar"><button class="m3-btn" type="button" data-act="apart" aria-pressed="false">${ICON_APART}<span>Pull apart</span></button><button class="m3-btn" type="button" data-act="sizes" aria-pressed="false">${ICON_SIZES}<span>Sizes</span></button></div></div><div class="m3-foot"></div>`;
    this.stage = host.querySelector(".m3-stage") as HTMLElement;
    const foot = host.querySelector(".m3-foot") as HTMLElement;
    if (payload.note) {
      const n = document.createElement("p");
      n.className = "m3-note";
      n.textContent = payload.note;
      foot.appendChild(n);
    }
    const fixed = document.createElement("p");
    fixed.className = "m3-fixed";
    fixed.textContent = MODEL_FOOT;
    foot.appendChild(fixed);
    this.btnApart = host.querySelector('[data-act="apart"]') as HTMLButtonElement;
    this.btnSizes = host.querySelector('[data-act="sizes"]') as HTMLButtonElement;
    this.btnApart.onclick = () => this.setApart(!this.apartOn);
    this.btnSizes.onclick = () => this.setSizes(!this.sizesOn);

    // Throws when this screen can't do WebGL; the stub shows a plain line instead.
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
    const full = Math.min(2, devicePixelRatio || 1);
    this.sharp = [...new Set([full, 1.5, 1.25, 1].filter((r) => r <= full))];
    this.renderer.setPixelRatio(full);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.92;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    // The light and the model stay put while the camera turns: the shadow is drawn again only when parts move.
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.setClearColor(0x000000, 0);
    const canvas = this.renderer.domElement;
    canvas.className = "m3-gl";
    this.stage.prepend(canvas);
    this.overlay = document.createElement("canvas");
    this.overlay.className = "m3-dims";
    this.overlay.style.visibility = "hidden";
    canvas.after(this.overlay);

    this.env = this.roomLight();
    this.scene.environment = this.env;
    this.scene.environmentIntensity = 0.75;
    // A phone takes a page's graphics away when it has many open or the app goes to the background, and gives them
    // back empty. Pictures are sent again by themselves, but the room's light and the shadow are made on the graphics
    // card and came back black: everything the key light doesn't reach went black (legs and aprons under a table
    // top). When the graphics come back, both are made again.
    canvas.addEventListener("webglcontextrestored", () => {
      if (this.dead) return;
      this.env.dispose();
      this.env = this.roomLight();
      this.scene.environment = this.env;
      this.renderer.shadowMap.needsUpdate = true;
      this.root.dataset.restored = String(Number(this.root.dataset.restored ?? 0) + 1);
      this.request();
    });
    this.tex = new TextureCache(Math.min(8, this.renderer.capabilities.getMaxAnisotropy()));

    // The model: one group per part (its mesh and its edge lines), so pulling apart moves both.
    this.built = buildModel(payload, { mesh: true, spread: true });
    this.dims = payload.dims ?? [];
    const edgeMat = new THREE.LineBasicMaterial({ color: 0x1a140e, transparent: true, opacity: 0.32 });
    this.disposables.push(edgeMat);
    this.built.parts.forEach((p, i) => {
      if (!p.mesh) return;
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(p.mesh.positions, 3));
      g.setAttribute("normal", new THREE.BufferAttribute(p.mesh.normals, 3));
      g.setAttribute("uv", new THREE.BufferAttribute(p.mesh.uvs, 2));
      grainAttributes(g); // a block has no curved faces: nothing blended
      for (const gr of p.mesh.groups) g.addGroup(gr.start, gr.count, gr.mat);
      g.computeBoundingSphere();
      const tint = 0.93 + 0.1 * (((i * 7919 + p.id.length * 31) % 17) / 16);
      const mats: THREE.Material[] = materialsFor(p.material, tint, this.tex);
      const mesh = new THREE.Mesh(g, mats);
      mesh.name = p.name;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      const group = new THREE.Group();
      group.name = p.name;
      group.add(mesh);
      if (p.edges?.length) {
        const eg = new THREE.BufferGeometry();
        eg.setAttribute("position", new THREE.BufferAttribute(p.edges, 3));
        const lines = new THREE.LineSegments(eg, edgeMat);
        lines.name = `${p.name} edges`;
        group.add(lines);
        this.disposables.push(eg);
      }
      this.disposables.push(g, ...new Set(mats));
      this.model.add(group);
      this.parts.push({ group, mesh, apart: V(p.apart), id: p.id, name: p.name, index: i, tint, plain: mats, kinds: [p.material] });
      this.byIndex[i] = this.parts[this.parts.length - 1];
    });
    this.edgeMat = edgeMat;
    this.scene.add(this.model);

    // Light: the room for soft fill and reflections, one key light for shape and a soft shadow on the floor.
    const all = this.built.bboxApart.min[0] <= this.built.bboxApart.max[0] ? this.unionBox() : new THREE.Box3(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1));
    const size = all.getSize(new THREE.Vector3());
    const centre = all.getCenter(new THREE.Vector3());
    const R = Math.max(size.x, size.y, size.z, 1);
    this.key = new THREE.DirectionalLight(0xfff8ee, DRAWN.key);
    this.lightAt = { centre: centre.clone(), R };
    this.key.position.copy(centre).add(V(DRAWN.keyDir).multiplyScalar(R * 1.6));
    this.key.target.position.copy(centre);
    this.key.castShadow = true;
    const sm = opts.phone ? 1024 : 2048;
    this.key.shadow.mapSize.set(sm, sm);
    const sc = this.key.shadow.camera as THREE.OrthographicCamera;
    sc.left = sc.bottom = -R * 1.1;
    sc.right = sc.top = R * 1.1;
    sc.near = R * 0.2;
    sc.far = R * 5;
    this.key.shadow.bias = -0.0004;
    this.key.shadow.normalBias = R * 0.0015;
    this.key.shadow.radius = 6;
    this.scene.add(this.key, this.key.target);
    this.renderer.shadowMap.needsUpdate = true; // drawn with the first frame
    const fill = (this.fill = new THREE.HemisphereLight(0xfff6ea, 0x8a8478, DRAWN.fill));
    fill.position.set(0, 0, 1);
    this.scene.add(fill);
    const floorGeo = new THREE.PlaneGeometry(R * 12, R * 12);
    const floorMat = floorShadow(new THREE.ShadowMaterial({ opacity: 0.17, color: 0x1b1611 }));
    this.floor = new THREE.Mesh(floorGeo, floorMat);
    this.floor.position.set(centre.x, centre.y, all.min.z - R * 0.002);
    this.floor.receiveShadow = true;
    this.scene.add(this.floor);
    this.disposables.push(floorGeo, floorMat);
    this.fitShadow();

    this.camera = new THREE.PerspectiveCamera(30, 1, R * 0.01, R * 40);
    this.camera.up.set(0, 0, 1);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.09;
    this.controls.rotateSpeed = 0.9;
    this.controls.screenSpacePanning = true;
    this.controls.addEventListener("change", () => this.request());
    this.controls.addEventListener("start", () => {
      this.interacting = true;
      this.moved = true;
      this.camAnim = null;
      if (this.viewName !== "free") (this.viewName = "free"), (this.root.dataset.view = "free");
      this.request();
    });
    this.controls.addEventListener("end", () => {
      this.interacting = false;
      this.request();
      opts.onView?.();
    });
    canvas.addEventListener("pointerdown", (e) => this.tap(e));
    canvas.addEventListener("dblclick", () => this.dblFits && this.reset());

    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(this.stage);
    this.resize(true);
    if (opts.camera) this.setCameraState(opts.camera);
    else {
      this.place(this.fit("hero", false, this.aspect()), false);
      this.root.dataset.view = "hero";
    }
    this.draw();
    this.root.dataset.ready = "1";
    this.marks = analyseParts(payload, this.built).parts.map(p => p.mark);
    const piece = opts.focusPiece ? new Set(payload.arrangement?.pieces.find((p) => p.name === opts.focusPiece)?.parts) : null;
    const named = opts.focusParts;
    const lights = opts.focusMark ? (n: number) => named ? named.includes(n) : String(this.marks[n]) === opts.focusMark && (opts.focusIndex === undefined || opts.focusIndex === n)
      : piece?.size ? (n: number) => piece.has(this.parts[n].id) // a piece of an arrangement, by its name
      : null;
    if (lights) {
      this.lightParts(lights);
      // one part or piece is lit and the rest faded: say so, with the way back to the whole model
      const whole = document.createElement("button"); whole.className = "m3-btn"; whole.type = "button"; whole.dataset.act = "whole";
      const just = opts.focusMark ? "Show just that part" : "Show just that piece";
      whole.setAttribute("aria-pressed", "false"); whole.textContent = "Show the whole model";
      whole.onclick = () => {
        const on = whole.getAttribute("aria-pressed") !== "true";
        whole.setAttribute("aria-pressed", String(on)); whole.textContent = on ? just : "Show the whole model";
        this.lightParts(on ? () => true : lights);
      };
      this.stage.querySelector(".m3-bar")!.prepend(whole);
    }
    if (opts.assembly) {
      const span = Math.max(...this.built.bbox.max.map((v, i) => v - this.built.bbox.min[i]));
      this.parts.forEach((p, i) => { if (p.apart.length() === 0) p.apart.set(0, 0, (i + 1) * span / 3); });
      this.assemblyStep = 0;
      this.setApart(true, false);
      const step = document.createElement("button"); step.className = "m3-btn"; step.type = "button";
      step.textContent = "Next part together";
      step.onclick = () => {
        this.assemblyStep++;
        this.root.dataset.assemblyStep = String(this.assemblyStep);
        if (this.assemblyStep >= this.parts.length) { this.setApart(false, false); step.disabled = true; }
        this.applyApart(); this.request();
      };
      this.stage.querySelector(".m3-bar")!.append(step);
    }
    const supported = supportsRoom();
    if (opts.itemId) void fetch("/api/v2/workshop-device", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ client: clientId(opts.phone ? "phone" : "desktop"), supported }) }).catch(() => undefined);
    if (supported) this.addRoomButton();
    const make = opts.make ? makeButton(opts.make) : null;
    if (make) (this.stage.querySelector(".m3-bar")!.append(make.button), this.disposables.push({ dispose: make.off }));
    if (opts.actions?.length) this.stage.querySelector(".m3-bar")!.append(...opts.actions);
    host.dataset.realLook = "drawn";
    host.dataset.triangles = String(this.triangles());
    this.lookReady = opts.realLook === false ? Promise.resolve() : this.startLook().catch(() => { if (!this.dead) this.root.dataset.realLook = "drawn"; });
    // the exact shapes: only a saved model whose parts use the CAD fields (the rest never ask, nor load cad-view.ts)
    this.cadReady = this.wantsCad() ? this.startCad(opts.itemId!).catch(() => { if (!this.dead) this.root.dataset.cad = "plain"; }) : Promise.resolve();
    // the checks (a page opened with ?test) reach the newest viewer here, to read its materials and time its frames
    if (/[?&]test(?:[&=]|$)/.test(location.search)) (window as unknown as { __m3?: Viewer3D }).__m3 = this;
    opts.onState?.();
    opts.onReady?.(this);
  }

  /* ---------- the real look: fetched after the model is on screen, swapped in in one frame ---------- */
  /** Every material a part has (the drawn look's and the real look's), for changes that apply to both. */
  private mats(v: PartView) {
    return [...new Set([...v.plain, ...(v.real ?? [])])];
  }
  /** The light, tone and shadow for the drawn look or the real one (real: STAGE from real-look.ts). */
  private stageFor(real: Stage | null, lightsToo = true) {
    const r = this.renderer;
    r.toneMapping = real ? real.toneMapping : THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = real ? real.exposure : DRAWN.exposure;
    r.shadowMap.type = real ? THREE.VSMShadowMap : THREE.PCFShadowMap;
    if (!lightsToo) return;
    this.key.intensity = real ? real.key : DRAWN.key;
    // the same distance away, from its own direction (the real look's comes more from the front, so fronts aren't dark)
    const { centre, R } = this.lightAt;
    this.key.position.copy(centre).add(V(real ? real.keyDir : DRAWN.keyDir).normalize().multiplyScalar(R * 1.6 * V(DRAWN.keyDir).length()));
    (this.floor.material as THREE.Material).opacity = real ? real.floor : 0.17;
    this.key.shadow.radius = real ? real.shadowRadius : 6;
    this.key.shadow.blurSamples = real ? real.shadowSamples : 8;
    this.fill.intensity = real ? real.fill : DRAWN.fill;
    this.scene.environmentIntensity = real ? real.env : DRAWN.env;
    this.fitShadow();
  }
  /** The room's soft light and reflections: three's RoomEnvironment, worked out once on the graphics card. */
  private roomLight(): THREE.Texture {
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const room = new RoomEnvironment();
    const env = pmrem.fromScene(room, 0.04).texture;
    room.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) (m.geometry.dispose(), (m.material as THREE.Material).dispose());
    });
    pmrem.dispose();
    return env;
  }
  /** The key light's shadow reaches ±1.1 R about the model's centre (the whole model, from any side) and far enough that
   *  the floor within that reach never meets its far end (R 5 unless the light is low enough to need more): the real
   *  look's soft shadow drew a thin line on the floor where it did. */
  private fitShadow() {
    const { R } = this.lightAt;
    const sc = this.key.shadow.camera as THREE.OrthographicCamera;
    this.key.updateMatrixWorld();
    this.key.target.updateMatrixWorld();
    this.key.shadow.updateMatrices(this.key);
    const d = this.key.target.position.clone().sub(this.key.position).normalize();
    let far = R * 5;
    if (d.z < -1e-3)
      for (const x of [sc.left, sc.right])
        for (const y of [sc.bottom, sc.top]) {
          // the corner of the light's reach (on the plane through the light, square to it), followed down to the floor
          const p = new THREE.Vector3(x, y, 0).applyMatrix4(sc.matrixWorld);
          far = Math.max(far, (this.floor.position.z - p.z) / d.z + R * 0.3);
        }
    if (far !== sc.far) {
      sc.far = far;
      sc.updateProjectionMatrix();
      this.renderer.shadowMap.needsUpdate = true;
    }
  }
  private async startLook() {
    if (!(await realLookWanted())) return void (this.root.dataset.realLook = "off");
    if (this.dead) return;
    this.root.dataset.realLook = "loading";
    const mod = await import("./real-look");
    if (this.dead) return;
    const phone = !!this.opts.phone;
    const look = new mod.RealLook(this.renderer, phone ? "phone" : "desktop", Math.min(8, this.renderer.capabilities.getMaxAnisotropy()));
    // (the dowels a joint adds, a mitre's too, come with the exact shapes, in hardwood: its pictures are fetched with the rest)
    const dowels = this.wantsCad() && this.payload.parts.some((p) => p.joints?.some((j) => j.kind === "dowels" || (j.kind === "mitre" && j.dowels !== undefined)));
    const used = [...new Set([...this.parts.flatMap((v) => v.kinds), ...(dowels ? (["hardwood"] as const) : [])])];
    if (!(await look.load(used)) || this.dead) {
      look.dispose();
      if (!this.dead) this.root.dataset.realLook = "drawn"; // the pack couldn't be had: the drawn look stays, nothing said
      return;
    }
    this.lookMod = mod;
    this.lookMaking = look;
    // the new materials (each part's state copied over: faded, cut), eased edges on the shapes, and everything the first
    // frame will draw compiled while the drawn look stays on screen, so the change is one frame with no stall
    const temp = new THREE.Group();
    for (const v of this.parts) {
      mod.easeGeometry(v.mesh.geometry);
      v.real = v.kinds.flatMap((k) => look.materials(k, v.tint));
      v.real.forEach((m, k) => this.copyState(v.plain[k] ?? v.plain[0], m));
      temp.add(new THREE.Mesh(v.mesh.geometry, v.real), new THREE.Mesh(v.mesh.geometry, v.plain));
    }
    temp.add(new THREE.Mesh(this.floor.geometry, this.floor.material));
    const lines = this.parts.flatMap((v) => v.group.children.filter((c) => c !== v.mesh))[0] as THREE.LineSegments | undefined;
    if (lines) for (const m of [this.edgeMat, ...(this.edgeDim ? [this.edgeDim] : [])]) temp.add(new THREE.LineSegments(lines.geometry, m));
    look.upload();
    this.stageFor(mod.STAGE, false);
    const compiled = this.renderer.compileAsync(temp, this.camera, this.scene);
    this.stageFor(null, false); // back as it was until the swap: a frame drawn meanwhile needs nothing new
    await compiled;
    if (this.dead) return look.dispose();
    this.realLook = look;
    const size = this.built.bbox.max.map((v, i) => v - this.built.bbox.min[i]);
    this.shade = new mod.RestShade(this.scene, this.camera, Math.max(...size, 1), phone);
    this.stageFor(mod.STAGE);
    for (const v of this.parts) v.mesh.material = v.real!;
    if (this.lastLook) {
      this.lookKey = ""; // marks, steps and a picked part go back to flat colour on the parts that have them
      this.setLook(this.lastLook);
    }
    this.renderer.shadowMap.needsUpdate = true;
    this.root.dataset.realLook = "real";
    this.root.dataset.realLookFiles = String(look.files.length);
    // for the checks: how many of the parts' materials now carry a picture, and how many of those a normal map too
    const real = new Set(this.parts.flatMap((v) => v.real!)) as Set<THREE.MeshStandardMaterial>;
    this.root.dataset.realLookMaps = `${[...real].filter((m) => m.map).length},${[...real].filter((m) => m.normalMap).length},${real.size}`;
    this.request();
  }
  /** A part's state carried to a material that takes over from it: faded, a ghost, cut. */
  private copyState(from: THREE.Material, m: THREE.Material) {
    m.transparent = from.transparent;
    m.opacity = from.opacity;
    m.depthWrite = from.depthWrite;
    m.clippingPlanes = from.clippingPlanes;
    m.clipShadows = from.clipShadows;
  }
  /** Pictures wait for the real look and the exact shapes to settle (a few seconds at most), so the assistant sees what
   *  he sees. */
  private settled() {
    return Promise.race([Promise.all([this.lookReady, this.cadReady]), new Promise<void>((r) => setTimeout(r, 6000))]);
  }

  /* ---------- the exact shapes: fetched after the model is on screen, swapped in part by part in one frame ---------- */
  private wantsCad() {
    return !!this.opts.itemId && this.opts.cad !== false && usesCad(this.payload);
  }
  /** How many triangles are drawn now (for the checks: the exact shapes have more than the plain blocks). */
  private triangles() {
    return this.parts.reduce((n, v) => n + (v.mesh.geometry.getAttribute("position")?.count ?? 0) / 3, 0);
  }
  /** The part's box as drawn now: with what its joints added once its exact shape is in. */
  private boxOf(n: number): Box3 {
    return this.cadBoxes[n] ?? this.built.parts[n].bbox;
  }
  private async startCad(itemId: string) {
    this.root.dataset.cad = "loading";
    this.cadAbort = new AbortController();
    let r: Awaited<ReturnType<typeof import("./cad-view")["fetchCad"]>>;
    let mod: typeof import("./cad-view") | undefined;
    try {
      mod = await import("./cad-view");
      if (this.dead) return;
      r = await mod.fetchCad(itemId, this.payload, this.cadAbort.signal);
    } catch {
      // the chunk itself couldn't be had (an app still on screens from before an update)
      r = { ok: false, error: "The exact shapes couldn't be loaded. Close the app fully and open it again." };
    }
    if (this.dead) return;
    if (!r.ok) {
      this.root.dataset.cad = "plain";
      if (!r.quiet) this.say(`${r.error} For now the parts are shown as plain blocks.`);
      return;
    }
    this.useCad(r.parts);
    this.exact = mod!.withCadMeshes(this.built, r.parts);
    this.root.dataset.cadBytes = String(r.bytes);
  }
  /** One plain line under the model (where its note is), once. */
  private say(text: string) {
    if (this.root.querySelector(".m3-cadnote")) return;
    const p = document.createElement("p");
    p.className = "m3-note m3-cadnote";
    p.textContent = text;
    this.root.querySelector(".m3-foot")?.prepend(p);
  }
  /** Each part's exact shape in place of its plain block (the block's geometry let go, so nothing is drawn twice), its
   *  edge lines with it, and the dowels its joints added in hardwood; then drawn once, shadow and all. */
  private useCad(parts: CadDrawn[]) {
    const look = this.realLook ?? this.lookMaking;
    for (const d of parts) {
      const v = this.byIndex[d.index];
      if (!v) continue;
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(d.positions, 3));
      g.setAttribute("normal", new THREE.BufferAttribute(d.normals, 3));
      g.setAttribute("uv", new THREE.BufferAttribute(d.uvs, 2));
      grainAttributes(g, d); // curved faces: the long grain running into the end grain, corner by corner
      for (const gr of d.groups) g.addGroup(gr.start, gr.count, gr.mat);
      g.computeBoundingSphere();
      // more materials (the dowels'): added to the same lists, so whichever the part is drawn in now has them
      for (const kind of d.materials.slice(v.kinds.length)) {
        const plain = materialsFor(kind, v.tint, this.tex);
        plain.forEach((m) => this.copyState(v.plain[0], m));
        v.plain.push(...plain);
        this.disposables.push(...plain);
        if (v.real && look) {
          const real = look.materials(kind, v.tint);
          real.forEach((m) => this.copyState(v.real![0], m));
          v.real.push(...real);
        }
        v.kinds.push(kind);
      }
      this.lookMod?.easeGeometry(g);
      const old = v.mesh.geometry;
      v.mesh.geometry = g;
      old.dispose();
      this.disposables.push(g);
      const eg = new THREE.BufferGeometry();
      eg.setAttribute("position", new THREE.BufferAttribute(d.edges, 3));
      this.disposables.push(eg);
      const lines = v.group.children.find((c) => c !== v.mesh) as THREE.LineSegments | undefined;
      if (lines) {
        lines.geometry.dispose();
        lines.geometry = eg;
      } else {
        const l = new THREE.LineSegments(eg, this.edgeMat);
        l.name = `${v.name} edges`;
        v.group.add(l);
      }
      this.cadBoxes[d.index] = d.bbox;
    }
    // marks, steps and a picked part: painted again so any new materials take their colour
    if (this.lastLook) {
      this.lookKey = "";
      this.setLook(this.lastLook);
    }
    this.root.dataset.triangles = String(this.triangles());
    this.root.dataset.cad = "real";
    this.renderer.shadowMap.needsUpdate = true;
    this.request();
  }

  private lightParts(lights: (n: number) => boolean) {
    const lit: string[] = [];
    this.faded = false;
    this.parts.forEach((p, n) => {
      const on = lights(n);
      if (on) lit.push(p.id);
      else this.faded = true;
      p.mesh.castShadow = on;
      p.mesh.receiveShadow = on;
      for (const material of this.mats(p)) {
        material.transparent = !on; material.opacity = on ? 1 : 0.12; material.depthWrite = on; material.needsUpdate = true;
      }
      for (const edge of p.group.children) if (edge !== p.mesh) edge.visible = on;
    });
    this.root.dataset.lit = lit.join(","); this.renderer.shadowMap.needsUpdate = true; this.request();
  }

  /** What the files are made from: the exact shapes once they are drawn, else the plain blocks. */
  private drawnBuild() { return this.exact ?? this.built; }
  /** The true-size room file (the one saved on the PC), of what is drawn. */
  async usdz() { return roomFile(this.payload, {}, this.drawnBuild()); }
  /** See it in the room: one button, which opens the sheet of choices (room-sheet.ts) with the link into Apple's viewer
   *  at its foot. The first time it opens, the true-size file is saved on the PC and offered, as before the sheet. */
  private addRoomButton() {
    const button = document.createElement("button"); button.className = "m3-btn m3-room"; button.type = "button";
    button.innerHTML = `${ICON_ROOM}<span>See it in the room</span>`;
    button.setAttribute("aria-haspopup", "dialog"); button.setAttribute("aria-expanded", "false");
    if (this.opts.room) button.classList.add("m3-room-lit");
    button.onclick = () => {
      if (this.roomSheet) return this.roomSheet.close();
      button.setAttribute("aria-expanded", "true");
      this.roomSheet = openRoomSheet(this.root, {
        payload: this.payload,
        built: this.drawnBuild(),
        looking: () => { const v = this.camera.position.clone().sub(this.controls.target); return [v.x, v.y]; },
        picture: () => this.blob(this.shoot(192, 192, null, false)),
        file: (o) => roomFile(this.payload, o, this.drawnBuild()),
        save: () => (this.roomSaved ??= this.saveRoom().catch((e) => { this.roomSaved = null; throw e; })),
      }, () => {
        this.roomSheet = null;
        button.setAttribute("aria-expanded", "false");
        if (!this.dead && button.isConnected) button.focus({ preventScroll: true });
      });
    };
    this.stage.querySelector(".m3-bar")!.append(button);
  }
  private async saveRoom() {
    if (!this.opts.itemId) return;
    const blob = await this.usdz();
    if (this.dead) return;
    const response = await fetch(`/api/v2/upload?as=model&item=${encodeURIComponent(this.opts.itemId)}&format=usdz`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: blob });
    if (!response.ok) throw new Error("The room file could not be saved on the PC.");
    const saved = (await response.json()) as { name: string };
    if (!this.dead) this.offer(blob, saved.name);
  }

  /* ---------- size and fit ---------- */
  private aspect() {
    const r = this.stage.getBoundingClientRect();
    return r.width && r.height ? r.width / r.height : 1;
  }
  private resize(first = false) {
    if (this.dead) return;
    // its laid-out size, not its size on screen: a page still growing in as it opens would leave it slightly soft
    const w = Math.max(1, this.stage.clientWidth),
      h = Math.max(1, this.stage.clientHeight);
    this.renderer.setSize(w, h, false);
    const dpr = Math.min(2, devicePixelRatio || 1);
    this.overlay.width = Math.round(w * dpr);
    this.overlay.height = Math.round(h * dpr);
    this.ovScale = this.overlay.width / w;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    // until they've moved it themselves, a named view stays fitted to the screen as it settles or turns
    if (!first && !this.moved && !this.camAnim && this.viewName !== "turned") this.place(this.fit(this.viewName === "kept" || this.viewName === "free" ? this.camera.position.clone().sub(this.controls.target) : (this.viewName as ModelSide | "hero"), this.apartOn, w / h), false);
    if (!first) this.request();
  }
  private moved = false;
  private refitIfOut() {
    if (!this.inView(this.apartT)) this.place(this.fit(this.camera.position.clone().sub(this.controls.target), this.apartOn, this.aspect()), true);
  }
  /** The box the parts take up at a given amount pulled apart (0 together, 1 apart), and the sizes too while they show. */
  private boxAt(t: number, sizes = this.sizesOn) {
    const b = new THREE.Box3();
    this.built.parts.forEach((p, i) => {
      if (!p.mesh) return;
      const d = this.parts[i]?.apart ?? V(p.apart), box = this.boxOf(i);
      b.expandByPoint(V(box.min).addScaledVector(d, t));
      b.expandByPoint(V(box.max).addScaledVector(d, t));
    });
    if (sizes)
      for (const dm of this.dims) {
        if (dm.show && (dm.show === "apart") !== t > 0.5) continue;
        const d = (dm.part && this.parts.find((p) => p.id === dm.part)?.apart) || new THREE.Vector3();
        b.expandByPoint(V(dm.a).addScaledVector(d, t));
        b.expandByPoint(V(dm.b).addScaledVector(d, t));
      }
    return b;
  }
  private unionBox() {
    return this.boxAt(0, false).union(this.boxAt(1, false));
  }
  /** A camera place looking at the model from a direction, as close as it can be with everything in view and a margin. */
  private fit(dir: "hero" | ModelSide | THREE.Vector3, apart: boolean, aspect: number, margin = 0.84) {
    const box = this.boxAt(apart ? 1 : 0);
    const target = box.getCenter(new THREE.Vector3());
    const d = dir instanceof THREE.Vector3 ? dir.clone().normalize() : V(DIRS[dir]).normalize();
    const corners: THREE.Vector3[] = [];
    for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) corners.push(new THREE.Vector3(x, y, z));
    const cam = this.camera.clone();
    cam.aspect = aspect;
    cam.updateProjectionMatrix();
    const fits = (dist: number) => {
      cam.position.copy(target).addScaledVector(d, dist);
      cam.up.set(0, 0, 1);
      cam.lookAt(target);
      cam.updateMatrixWorld(true);
      return corners.every((c) => {
        const p = c.clone().project(cam);
        return p.z < 1 && Math.abs(p.x) <= margin && Math.abs(p.y) <= margin;
      });
    };
    const R = box.getSize(new THREE.Vector3()).length() || 1;
    let lo = R * 0.05,
      hi = R * 12;
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      if (fits(mid)) hi = mid;
      else lo = mid;
    }
    return { pos: target.clone().addScaledVector(d, hi), target, dist: hi };
  }
  private place(f: { pos: THREE.Vector3; target: THREE.Vector3; dist?: number }, glide: boolean) {
    if (f.dist) {
      this.fitDist = f.dist;
      this.controls.minDistance = f.dist * 0.12;
      this.controls.maxDistance = f.dist * 4;
    }
    if (!glide || reduce()) {
      this.camAnim = null;
      this.camera.position.copy(f.pos);
      this.controls.target.copy(f.target);
      this.camera.lookAt(f.target);
      this.controls.update();
      this.request();
      return;
    }
    this.camAnim = { p0: this.camera.position.clone(), p1: f.pos.clone(), t0: this.controls.target.clone(), t1: f.target.clone(), start: performance.now(), dur: 520 };
    this.request();
  }
  /** Whether the model, at a given amount apart, is wholly in view from where the camera is now. */
  private inView(t: number) {
    const box = this.boxAt(t);
    this.camera.updateMatrixWorld(true);
    for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) {
      const p = new THREE.Vector3(x, y, z).project(this.camera);
      if (p.z >= 1 || Math.abs(p.x) > 0.88 || Math.abs(p.y) > 0.88) return false;
    }
    return true;
  }

  /* ---------- the two controls and the view commands ---------- */
  setApart(on: boolean, animate = true) {
    if (on === this.apartOn && !this.apartAnim) return;
    this.apartOn = on;
    this.root.dataset.apart = on ? "1" : "0";
    this.btnApart.setAttribute("aria-pressed", String(on));
    this.btnApart.querySelector("span")!.textContent = on ? "Put together" : "Pull apart";
    if (!animate || reduce()) {
      this.apartAnim = null;
      this.apartT = on ? 1 : 0;
      this.applyApart();
    } else this.apartAnim = { from: this.apartT, to: on ? 1 : 0, start: performance.now() };
    // pulled apart it takes more room: move back so it all stays in view
    if (on && !this.inView(1)) this.place(this.fit(this.camera.position.clone().sub(this.controls.target), true, this.aspect()), animate);
    this.request();
    this.opts.onState?.();
  }
  setSizes(on: boolean) {
    this.sizesOn = on;
    // the sizes sit outside the parts: move back if they'd run off the screen
    if (on && !this.apartAnim) this.refitIfOut();
    this.root.dataset.sizes = on ? "1" : "0";
    this.btnSizes.setAttribute("aria-pressed", String(on));
    this.request();
    this.opts.onState?.();
  }
  look(side: ModelSide | "hero") {
    this.moved = false;
    this.viewName = side;
    this.root.dataset.view = side;
    this.place(this.fit(side, this.apartOn, this.aspect()), true);
  }
  turn() {
    const off = this.camera.position.clone().sub(this.controls.target);
    off.applyAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI);
    this.viewName = "turned";
    this.root.dataset.view = "turned";
    this.place({ pos: this.controls.target.clone().add(off), target: this.controls.target.clone() }, true);
  }
  reset() {
    this.look("hero");
  }
  command(op: ModelOp, side?: ModelSide) {
    if (op === "apart") this.setApart(true);
    else if (op === "together") this.setApart(false);
    else if (op === "sizes") this.setSizes(true);
    else if (op === "no_sizes") this.setSizes(false);
    else if (op === "look" && side) this.look(side);
    else if (op === "turn") this.turn();
    else if (op === "reset") this.reset();
  }

  /* ---------- the same names as the sheet viewer, so the apps treat it alike ---------- */
  get zoomPct() {
    return Math.round((this.fitDist / Math.max(1e-6, this.camera.position.distanceTo(this.controls.target))) * 100);
  }
  get cx() {
    return this.controls.target.x;
  }
  get cy() {
    return this.controls.target.y;
  }
  getView(): ViewState {
    return { s: this.zoomPct / 100, cx: this.cx, cy: this.cy };
  }
  setView(v: ViewState) {
    if (v.s > 0) this.zoomTo(this.fitDist / v.s);
  }
  private zoomTo(dist: number) {
    const off = this.camera.position.clone().sub(this.controls.target).setLength(Math.min(this.controls.maxDistance, Math.max(this.controls.minDistance, dist)));
    this.place({ pos: this.controls.target.clone().add(off), target: this.controls.target.clone() }, true);
  }
  zoomBy(f: number) {
    this.zoomTo(this.camera.position.distanceTo(this.controls.target) / f);
  }
  zoomIn() {
    this.zoomBy(1.6);
  }
  zoomOut() {
    this.place(this.fit(this.camera.position.clone().sub(this.controls.target), this.apartOn, this.aspect()), true);
  }
  cameraState(): CamState {
    const p = this.camera.position,
      t = this.controls.target;
    return { pos: [p.x, p.y, p.z], target: [t.x, t.y, t.z] };
  }
  /** keep: hold it there when the screen changes size (as if they'd moved it themselves), not fit it to the new shape. */
  setCameraState(s: CamState, keep = false) {
    const fit = this.fit("hero", false, this.aspect());
    this.fitDist = fit.dist;
    this.controls.minDistance = fit.dist * 0.12;
    this.controls.maxDistance = fit.dist * 4;
    this.viewName = "kept";
    this.root.dataset.view = "kept";
    if (keep) this.moved = true;
    this.place({ pos: V(s.pos), target: V(s.target) }, false);
  }

  /* ---------- drawing, only when something changes, at most once a frame ---------- */
  private request() {
    if (!this.raf && !this.dead) this.raf = requestAnimationFrame(this.frame);
  }
  private frame = (t: number) => {
    this.raf = 0;
    if (this.dead) return;
    const chained = this.chained;
    this.chained = false;
    const now = performance.now();
    let busy = false;
    if (this.apartAnim) {
      const k = Math.min(1, (now - this.apartAnim.start) / 500);
      this.apartT = this.apartAnim.from + (this.apartAnim.to - this.apartAnim.from) * ease(k);
      this.applyApart();
      if (k >= 1) {
        this.apartAnim = null;
        if (this.sizesOn && !this.camAnim) this.refitIfOut(); // the sizes may sit further out once it's apart
      } else busy = true;
    }
    if (this.camAnim) {
      const a = this.camAnim;
      const k = Math.min(1, (now - a.start) / a.dur);
      const e = ease(k);
      this.camera.position.lerpVectors(a.p0, a.p1, e);
      this.controls.target.lerpVectors(a.t0, a.t1, e);
      if (k >= 1) this.camAnim = null;
      else busy = true;
    }
    // (a change the controls report asks for the next frame itself, so this never asks twice)
    if (this.controls.update()) busy = true;
    if (busy) {
      // moving: draw at the moving sharpness, and ask for the next frame
      this.moving(t, chained);
      this.draw();
      this.chained = true;
      this.request();
      return;
    }
    if (this.interacting) return void this.draw(); // a finger on it, held still: as it is, nothing more until it moves
    // at rest: one frame at full sharpness with everything on; where it's looked at from, for the tests
    this.still();
    this.draw();
    const c = this.camera.position.clone().sub(this.controls.target).normalize();
    this.root.dataset.cam = `${c.x.toFixed(2)},${c.y.toFixed(2)},${c.z.toFixed(2)}`;
    // a part lit or hidden in the project space is not the view moving: only tell the app when the camera did
    const key = [...this.camera.position.toArray(), ...this.controls.target.toArray()].map((v) => v.toFixed(1)).join(",");
    if (!this.lookOnly || key !== this.viewKey) this.opts.onView?.();
    this.viewKey = key;
    this.lookOnly = false;
  };
  /** One more frame of a movement: time it (only frames that follow straight on from the last), and soften if slow. */
  private moving(t: number, chained: boolean) {
    const m = this.motion;
    if (!m) {
      this.motion = { n: 0, sum: 0, worst: 0, last: t, recent: [] };
      this.quality(true);
      return;
    }
    const dt = t - m.last;
    m.last = t;
    if (!chained) return; // after a pause (a finger held still), not a frame time
    m.n++;
    m.sum += dt;
    m.worst = Math.max(m.worst, dt);
    m.recent.push(dt);
    if (m.recent.length > RECENT) m.recent.shift();
    if (m.recent.length < RECENT || m.recent.reduce((a, b) => a + b, 0) / RECENT <= SLOW_MS) return;
    if (this.level < this.sharp.length - 1) this.level++;
    else if (!this.plainMoving) this.plainMoving = true;
    else return;
    m.recent.length = 0; // judge the new level on its own frames
    this.quality(true);
  }
  /** The movement is over: its frame times for the meter, and everything back to full. */
  private still() {
    const m = this.motion;
    this.css = null; // the colours are read again at rest (the day's colour, light or dark)
    if (!m) return;
    this.motion = null;
    if (m.n) {
      this.root.dataset.ms = `${(m.sum / m.n).toFixed(1)},${m.worst.toFixed(1)}`;
      this.root.dataset.sharp = `${this.sharp[this.level]}${this.plainMoving ? ",no-shadow" : ""}`;
    }
    this.quality(false);
  }
  /** Sharpness and shadow for moving (the level it has settled on) or at rest (full). */
  private quality(moving: boolean) {
    const pr = moving ? this.sharp[this.level] : this.sharp[0];
    if (this.renderer.getPixelRatio() !== pr) this.renderer.setPixelRatio(pr);
    // the shadow left out without changing any shader: the floor that catches it hidden, the parts not looking it up
    const plain = moving && this.plainMoving;
    if (this.floor.visible === plain) {
      this.floor.visible = !plain;
      for (const p of this.parts) p.mesh.receiveShadow = !plain;
    }
  }
  private applyApart() {
    this.parts.forEach((p, i) => p.group.position.copy(p.apart).multiplyScalar(this.opts.assembly && i < this.assemblyStep ? 0 : this.apartT));
    this.renderer.shadowMap.needsUpdate = true;
  }
  /** The real look's soft shading: only at rest, and not through see-through parts or a cut. */
  private shadeOn() {
    return !!this.shade && !this.faded && !this.ghosts && !this.clipPlane && this.floor.visible;
  }
  private draw() {
    this.renderer.render(this.scene, this.camera);
    if (this.shadeOn() && !this.motion && !this.interacting && !this.camAnim && !this.apartAnim) {
      const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
      const k = this.opts.phone ? 0.5 : 1; // the phone works it out at half size; it's soft anyway
      this.shade!.draw(this.renderer, Math.max(1, Math.round(size.x * k)), Math.max(1, Math.round(size.y * k)));
    }
    for (const f of this.frameHooks) f();
    // the sizes: drawn each frame only while they're on; cleared and hidden once when they go off
    // No part numbers are drawn on the 3D model, in any view: the owner does not want them there (they covered an
    // ordinary pull-apart, and then the putting-together view). The numbers live on the cut list, the labels and the
    // drawings; a part asked for by its number is lit instead.
    if (!this.sizesOn && !this.overlayOn) return;
    const ctx = this.overlay.getContext("2d")!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.overlay.width, this.overlay.height);
    if (this.overlayOn !== this.sizesOn) {
      this.overlayOn = this.sizesOn;
      this.overlay.style.visibility = this.overlayOn ? "visible" : "hidden";
    }
    if (this.sizesOn) {
      const k = this.ovScale;
      ctx.scale(k, k);
      this.drawDims(ctx, this.overlay.width / k, this.overlay.height / k, 1, this.camera, this.styles());
    }
  }
  /** The colours and font for the sizes, read once and kept while it moves. */
  private styles() {
    if (!this.css) {
      const css = getComputedStyle(this.root);
      this.css = {
        ink: css.getPropertyValue("--accent-ink").trim() || "#B64C14",
        bg: css.getPropertyValue("--bg").trim() || "#F3F4F2",
        family: css.getPropertyValue("--f-ui").trim() || "system-ui",
      };
    }
    return this.css;
  }
  private tap(e: PointerEvent) {
    if (e.pointerType !== "touch") return;
    const now = performance.now();
    if (now - this.lastTap < 300) {
      this.lastTap = 0;
      this.reset();
    } else this.lastTap = now;
  }

  /* ---------- the sizes: a thin line with ticks and a label that faces you, kept clear of each other ---------- */
  private dimsVisible() {
    const apart = this.apartT > 0.5;
    return this.dims.filter((d) => !d.show || (d.show === "apart" ? apart : !apart));
  }
  private drawDims(ctx: CanvasRenderingContext2D, w: number, h: number, scale: number, cam: THREE.PerspectiveCamera, st: { ink: string; bg: string; family: string }) {
    const { ink, bg } = st;
    const font = `600 ${12.5 * scale}px ${st.family}`;
    cam.updateMatrixWorld(true);
    const toScreen = (p: THREE.Vector3) => {
      const q = p.clone().project(cam);
      return q.z < 1 ? { x: ((q.x + 1) / 2) * w, y: ((1 - q.y) / 2) * h } : null;
    };
    const placed: { x0: number; y0: number; x1: number; y1: number }[] = [];
    const hits = (r: (typeof placed)[number]) => placed.some((p) => r.x0 < p.x1 && p.x0 < r.x1 && r.y0 < p.y1 && p.y0 < r.y1);
    ctx.font = font;
    ctx.lineCap = "round";
    const lines: { a: { x: number; y: number }; b: { x: number; y: number }; text: string; nx: number; ny: number }[] = [];
    for (const d of this.dimsVisible()) {
      const off = new THREE.Vector3();
      if (d.part) {
        const p = this.parts.find((x) => x.id === d.part);
        if (p) off.copy(p.apart).multiplyScalar(this.apartT);
      }
      const A = V(d.a).add(off),
        B = V(d.b).add(off);
      const a = toScreen(A),
        b = toScreen(B);
      if (!a || !b) continue;
      const L = Math.hypot(b.x - a.x, b.y - a.y);
      if (L < 6 * scale) continue; // seen end-on: nothing to show
      const text = d.text ?? String(Math.round(A.distanceTo(B)));
      lines.push({ a, b, text, nx: -(b.y - a.y) / L, ny: (b.x - a.x) / L });
    }
    // lines and ticks first, then labels on top, longest first so the overall sizes win a tight spot
    ctx.strokeStyle = ink;
    for (const l of lines) {
      ctx.lineWidth = 1.25 * scale;
      ctx.beginPath();
      ctx.moveTo(l.a.x, l.a.y);
      ctx.lineTo(l.b.x, l.b.y);
      ctx.stroke();
      ctx.lineWidth = 1.6 * scale;
      const t = 5 * scale;
      for (const p of [l.a, l.b]) {
        ctx.beginPath();
        ctx.moveTo(p.x - l.nx * t, p.y - l.ny * t);
        ctx.lineTo(p.x + l.nx * t, p.y + l.ny * t);
        ctx.stroke();
      }
    }
    lines.sort((p, q) => Math.hypot(q.b.x - q.a.x, q.b.y - q.a.y) - Math.hypot(p.b.x - p.a.x, p.b.y - p.a.y));
    for (const l of lines) {
      const tw = ctx.measureText(l.text).width + 10 * scale,
        th = 18 * scale;
      const mx = (l.a.x + l.b.x) / 2,
        my = (l.a.y + l.b.y) / 2;
      let spot: (typeof placed)[number] | null = null;
      for (const k of [0, 1, -1, 2, -2, 3, -3]) {
        for (const s of [0, 0.3, -0.3]) {
          const cx = mx + l.nx * k * (th * 0.9) + (l.b.x - l.a.x) * s * 0.5,
            cy = my + l.ny * k * (th * 0.9) + (l.b.y - l.a.y) * s * 0.5;
          const r = { x0: cx - tw / 2, y0: cy - th / 2, x1: cx + tw / 2, y1: cy + th / 2 };
          if (r.x0 < 2 || r.y0 < 2 || r.x1 > w - 2 || r.y1 > h - 2) continue;
          if (!hits(r)) {
            spot = r;
            break;
          }
        }
        if (spot) break;
      }
      if (!spot) continue; // nowhere clear: the line shows, the label waits for a closer look
      placed.push(spot);
      ctx.fillStyle = bg;
      ctx.globalAlpha = 0.9;
      const rr = th / 2;
      ctx.beginPath();
      ctx.roundRect(spot.x0, spot.y0, spot.x1 - spot.x0, th, rr);
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.fillStyle = ink;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(l.text, (spot.x0 + spot.x1) / 2, (spot.y0 + spot.y1) / 2 + 0.5 * scale);
    }
  }

  /* ---------- pictures and files ---------- */
  /** The background the app shows, painted onto a picture's canvas (pictures aren't see-through). */
  private paintBackground(ctx: CanvasRenderingContext2D, w: number, h: number) {
    const css = getComputedStyle(this.root);
    const top = css.getPropertyValue("--raised").trim() || "#ffffff",
      bot = css.getPropertyValue("--bg").trim() || "#f3f4f2";
    const g = ctx.createRadialGradient(w / 2, h * 0.38, 0, w / 2, h * 0.38, Math.max(w, h) * 0.85);
    g.addColorStop(0, top);
    g.addColorStop(1, bot);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }
  /** Draw one picture at w × h: a named shot (hero, apart, top...), or the view as it is now. */
  private shoot(w: number, h: number, shot: ModelShot | null, sizes: boolean): HTMLCanvasElement {
    const moving = !!this.motion; // a picture always has everything on, even if it's asked for mid-turn
    if (moving) this.quality(false);
    const saved = { pos: this.camera.position.clone(), target: this.controls.target.clone(), t: this.apartT, aspect: this.camera.aspect, pr: this.renderer.getPixelRatio(), size: this.renderer.getSize(new THREE.Vector2()) };
    const cam = this.camera;
    if (shot) {
      this.apartT = shot === "apart" ? 1 : 0;
      this.applyApart();
      const f = this.fit(shot === "apart" || shot === "hero" ? "hero" : shot, shot === "apart", w / h, 0.86);
      cam.position.copy(f.pos);
      cam.up.set(0, 0, 1);
      cam.lookAt(f.target);
    }
    cam.aspect = w / h;
    cam.updateProjectionMatrix();
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(w, h, false);
    this.renderer.render(this.scene, cam);
    if (this.shadeOn()) this.shade!.draw(this.renderer, w, h);
    const out = document.createElement("canvas");
    out.width = w;
    out.height = h;
    const ctx = out.getContext("2d")!;
    this.paintBackground(ctx, w, h);
    ctx.drawImage(this.renderer.domElement, 0, 0, w, h);
    const sizesWas = this.sizesOn;
    this.css = null;
    if (sizes && this.dims.length) this.drawDims(ctx, w, h, Math.max(1, Math.min(w, h) / 560), cam, this.styles());
    this.sizesOn = sizesWas;
    // put everything back as it was on screen
    this.renderer.setPixelRatio(saved.pr);
    this.renderer.setSize(saved.size.x, saved.size.y, false);
    cam.aspect = saved.aspect;
    cam.updateProjectionMatrix();
    cam.position.copy(saved.pos);
    this.controls.target.copy(saved.target);
    cam.lookAt(saved.target);
    this.apartT = saved.t;
    this.applyApart();
    if (moving) this.quality(true);
    this.draw();
    return out;
  }
  private blob(c: HTMLCanvasElement, type = "image/png") {
    return new Promise<Blob>((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error("no picture"))), type));
  }
  /** Pictures for the assistant, 1024 px square, sizes shown when the model has them. */
  async pictures(views: ModelShot[]): Promise<Blob[]> {
    await this.settled();
    const out: Blob[] = [];
    for (const v of views) out.push(await this.blob(this.shoot(1024, 1024, v, true)));
    return out;
  }
  /** The view on screen as a picture to keep: twice the screen's size, at most 2048 on its long side. */
  async picture(): Promise<Blob> {
    await this.settled();
    const r = this.stage.getBoundingClientRect();
    const k = Math.min(2048 / Math.max(r.width, r.height, 1), 2);
    return this.blob(this.shoot(Math.round(r.width * k), Math.round(r.height * k), null, this.sizesOn));
  }
  /** The model put together, its meshes only, for a 3D file. glb: metres and y up, as glTF wants; stl: millimetres, z up.
   *  The files keep the drawn look's materials, as before the real look, and the shapes drawn: the exact ones once in. */
  private exportRoot(gltf: boolean) {
    const root = new THREE.Group();
    root.name = this.opts.title ?? "Model";
    const holder = new THREE.Group();
    if (gltf) {
      holder.rotation.x = -Math.PI / 2;
      holder.scale.setScalar(0.001);
    }
    root.add(holder);
    for (const p of this.parts) {
      const mesh = p.group.children.find((c) => (c as THREE.Mesh).isMesh) as THREE.Mesh | undefined;
      if (!mesh) continue;
      // the shape's own attributes only (the real look's eased-edge ones stay out of the file)
      const src = this.drawnBuild().parts[p.index].mesh!, g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(src.positions, 3));
      g.setAttribute("normal", new THREE.BufferAttribute(src.normals, 3));
      g.setAttribute("uv", new THREE.BufferAttribute(src.uvs, 2));
      for (const gr of src.groups) g.addGroup(gr.start, gr.count, gr.mat);
      const m = new THREE.Mesh(g, p.plain);
      m.name = p.name;
      holder.add(m);
    }
    root.updateMatrixWorld(true);
    return root;
  }
  async glb(): Promise<Blob> {
    const { GLTFExporter } = await import("three/addons/exporters/GLTFExporter.js");
    const out = (await new GLTFExporter().parseAsync(this.exportRoot(true), { binary: true })) as ArrayBuffer;
    return new Blob([out], { type: "model/gltf-binary" });
  }
  async stl(): Promise<Blob> {
    const { STLExporter } = await import("three/addons/exporters/STLExporter.js");
    const dv = new STLExporter().parse(this.exportRoot(false), { binary: true }) as DataView;
    return new Blob([new Uint8Array(dv.buffer as ArrayBuffer, dv.byteOffset, dv.byteLength)], { type: "model/stl" });
  }

  /** A request from the gateway for this model: pictures for the assistant, or a file to keep. */
  async handle(cmd: SurfaceCommand, itemId: string) {
    if (cmd.cmd === "model") return this.command(cmd.op, cmd.side);
    if (cmd.cmd === "model_pictures") {
      const pics = await this.pictures(cmd.views);
      await Promise.all(
        pics.map((b, n) => fetch(`/api/v2/model/${encodeURIComponent(itemId)}/pictures?req=${encodeURIComponent(cmd.req)}&n=${n}&view=${cmd.views[n]}`, { method: "POST", headers: { "Content-Type": "image/png" }, body: b })),
      );
      return;
    }
    if (cmd.cmd === "model_offer") {
      // a file kept on the PC (a STEP file from the CAD engine): a copy offered as the ones made here are
      const r = await fetch(`/api/v2/model/${encodeURIComponent(itemId)}/step`).catch(() => null);
      if (r?.ok && !this.dead) this.offer(await r.blob(), cmd.name);
      return;
    }
    if (cmd.cmd === "model_save") {
      const blob = cmd.as === "glb" ? await this.glb() : cmd.as === "stl" ? await this.stl() : await this.picture();
      const format = cmd.as === "picture" ? "png" : cmd.as;
      const r = await fetch(`/api/v2/upload?as=model&item=${encodeURIComponent(itemId)}&format=${format}&req=${encodeURIComponent(cmd.req)}`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: blob }).catch(() => null);
      const saved = r?.ok ? ((await r.json()) as { name: string }) : null;
      if (saved) this.offer(blob, saved.name);
    }
  }
  /** After saving: a copy for the owner too. The phone's share sheet (it needs a tap), or the PC's own Save as. */
  private offer(blob: Blob, name: string) {
    this.root.querySelector(".m3-offer")?.remove();
    const b = document.createElement("button");
    b.type = "button";
    b.className = "m3-offer";
    const file = new File([blob], name, { type: blob.type });
    // (the phone: its share sheet, never a download, which has no way back in the installed app: shared/save.ts)
    const canShare = usingShareSheet() && !!navigator.canShare?.({ files: [file] });
    b.textContent = canShare ? `Saved. Tap to share ${name}` : `Saved. Save a copy of ${name}`;
    b.onclick = async () => {
      const done = await giveCopy(file);
      if (done === "again") { b.textContent = `Tap again to share ${name}`; return; }
      if (done !== "shared" && done !== "cancelled" && done !== "saved") { b.textContent = done; setTimeout(() => b.remove(), 6000); return; }
      b.remove();
    };
    this.stage.appendChild(b);
    setTimeout(() => b.remove(), 12_000);
  }

  /* ---------- for the desktop's project space (ui/src/hq/space): pick, light, hide and cut parts, and draw beside it ---------- */
  /** Double-click fits the whole model back into view; the project space turns this off, as there it picks a whole piece. */
  dblFits = true;
  private frameHooks = new Set<() => void>();
  private lookOnly = false;
  private viewKey = "";
  private looks: Uint8Array | null = null;
  private lookKey = "";
  private hiddenSet = new Set<number>();
  private clipPlane: THREE.Plane | null = null;
  private edgeDim: THREE.LineBasicMaterial | null = null;
  private caster = new THREE.Raycaster();
  private corners = new Map<number, Float32Array>();
  private tmp = new THREE.Vector3();

  get canvas() {
    return this.renderer.domElement;
  }
  /** The model's solids as built: each part's size, box, triangles and sharp edges, in its own mm, put together. */
  get shapes() {
    return this.built;
  }
  /** How far part n has moved out while pulled apart ([0, 0, 0] together). */
  offsetOf(n: number): P3 {
    const p = this.byIndex[n]?.group.position;
    return p ? [p.x, p.y, p.z] : [0, 0, 0];
  }
  /** Called each time the model is drawn on screen, so things drawn beside it keep in step; returns its remover. */
  onFrame(fn: () => void) {
    this.frameHooks.add(fn);
    return () => void this.frameHooks.delete(fn);
  }
  /** Draw it again for something that isn't the view moving (a part lit, a label moved). */
  redraw() {
    this.lookOnly = true;
    this.request();
  }
  private ndc(x: number, y: number) {
    const r = this.canvas.getBoundingClientRect();
    this.camera.updateMatrixWorld();
    return new THREE.Vector2(((x - r.left) / Math.max(1, r.width)) * 2 - 1, -((y - r.top) / Math.max(1, r.height)) * 2 + 1);
  }
  /** The line of sight under a point on the screen (client px), in the model's mm: where it starts and its way. */
  rayAt(x: number, y: number): { origin: P3; dir: P3 } {
    this.caster.setFromCamera(this.ndc(x, y), this.camera);
    const { origin: o, direction: d } = this.caster.ray;
    return { origin: [o.x, o.y, o.z], dir: [d.x, d.y, d.z] };
  }
  /**
   * The part under a point on the screen (client px), skipping hidden parts and the side a cut hides: its place in the
   * model's list, its id, and where it was hit, in the model's own mm as if put together (a pulled-apart part's offset
   * taken off), with the face's outward way. Boxes first: only parts whose box the line of sight passes through are tried
   * triangle by triangle, nearest box first, stopping once the next box is further than the nearest hit.
   */
  pickAt(x: number, y: number): SpaceHit | null {
    this.caster.setFromCamera(this.ndc(x, y), this.camera);
    this.model.updateMatrixWorld();
    const ray = this.caster.ray, box = new THREE.Box3(), at = new THREE.Vector3(), near: [number, number][] = [];
    this.byIndex.forEach((v, n) => {
      if (!v || this.hiddenSet.has(n)) return;
      const b = this.boxOf(n), o = v.group.position;
      box.min.set(b.min[0] + o.x, b.min[1] + o.y, b.min[2] + o.z);
      box.max.set(b.max[0] + o.x, b.max[1] + o.y, b.max[2] + o.z);
      if (box.containsPoint(ray.origin)) near.push([0, n]);
      else if (ray.intersectBox(box, at)) near.push([at.distanceTo(ray.origin), n]);
    });
    near.sort((a, b) => a[0] - b[0]);
    let best: SpaceHit | null = null;
    for (const [d, n] of near) {
      if (best && d > best.distance) break;
      const v = this.byIndex[n]!;
      for (const h of this.caster.intersectObject(v.mesh, false)) {
        if (this.clipPlane && this.clipPlane.distanceToPoint(h.point) < 0) continue;
        if (!best || h.distance < best.distance) {
          const o = v.group.position, f = h.face?.normal;
          best = { index: n, id: v.id, point: [h.point.x - o.x, h.point.y - o.y, h.point.z - o.z], normal: f ? [f.x, f.y, f.z] : [0, 0, 1], distance: h.distance };
        }
        break;
      }
    }
    return best;
  }
  /** Where a point in the model's own mm is on the canvas (css px), moved with part n when pulled apart; null behind the eye. */
  toScreen(p: P3, part = -1): { x: number; y: number } | null {
    const v = this.tmp.set(p[0], p[1], p[2]), o = part >= 0 ? this.byIndex[part]?.group.position : undefined;
    if (o) v.add(o);
    this.camera.updateMatrixWorld();
    v.project(this.camera);
    if (v.z >= 1 || v.z <= -1) return null;
    const c = this.canvas;
    return { x: ((v.x + 1) / 2) * c.clientWidth, y: ((1 - v.y) / 2) * c.clientHeight };
  }
  /** Part n's corners: every point its faces meet at, each once, in the model's own mm (cached). */
  cornersOf(n: number): Float32Array {
    let c = this.corners.get(n);
    if (!c) {
      const pos = this.built.parts[n]?.mesh?.positions ?? new Float32Array(0), seen = new Set<string>(), out: number[] = [];
      for (let i = 0; i < pos.length; i += 3) {
        const k = `${Math.round(pos[i] * 100)},${Math.round(pos[i + 1] * 100)},${Math.round(pos[i + 2] * 100)}`;
        if (!seen.has(k)) (seen.add(k), out.push(pos[i], pos[i + 1], pos[i + 2]));
      }
      this.corners.set(n, (c = new Float32Array(out)));
    }
    return c;
  }
  /**
   * Parts lit (picked: in the pick colour), one under the pointer (a soft glow), hidden ones, and the rest dimmed toward
   * the paper while any are lit. Only parts whose look changed are touched; colours only, so no drawing code changes.
   */
  setLook(look: SpaceLook) {
    this.lastLook = look;
    const lit = new Set(look.lit ?? []), hidden = new Set(look.hidden ?? []);
    const pick = new THREE.Color(look.pick ?? "#2E7FD6"), paper = new THREE.Color(look.paper ?? "#F5EEE5"), dim = look.dim ?? 0.35;
    const m = look.marks, marked = m ? [new Set(m.added), new Set(m.changed), new Set(m.removed)] : null, tints = m ? m.colours.map((c) => new THREE.Color(c)) : [];
    const key = `${look.pick}|${look.paper}|${dim}|${m?.colours.join()}`, all = key !== this.lookKey || !this.looks;
    this.lookKey = key;
    this.looks ??= new Uint8Array(this.built.parts.length);
    let shadows = false;
    this.byIndex.forEach((v, n) => {
      if (!v) return;
      const hide = hidden.has(n);
      if (hide !== this.hiddenSet.has(n)) (v.group.visible = !hide), (shadows = true);
      // (4 new, 5 changed, 6 removed: a change drawn before it is saved; the rest dims a little so they stand out)
      const mark = marked ? (marked[0].has(n) ? 4 : marked[1].has(n) ? 5 : marked[2].has(n) ? 6 : 0) : 0;
      const state = lit.has(n) ? 2 : mark || (n === look.hover ? 3 : lit.size || marked ? 1 : 0);
      if (!all && state === this.looks![n]) return;
      if ((state === 6) !== (this.looks![n] === 6)) shadows = true;
      this.looks![n] = state;
      this.paint(v, state, state >= 4 ? tints[state - 4] : pick, paper, dim);
    });
    this.hiddenSet = hidden;
    this.ghosts = this.looks!.includes(6);
    if (shadows) this.renderer.shadowMap.needsUpdate = true;
    this.root.dataset.lit = [...lit].map((n) => this.byIndex[n]?.id).filter(Boolean).join(",");
    this.root.dataset.hidden = String(hidden.size);
    this.root.dataset.marks = m ? `${m.added.length},${m.changed.length},${m.removed.length}` : "";
    this.root.dataset.hover = String(look.hover ?? -1);
    this.redraw();
  }
  private paint(v: PartView, state: number, pick: THREE.Color, paper: THREE.Color, dim: number) {
    // with the real look on, a picked part, marks and steps (and ghosts) are drawn in the drawn look's flat colour as
    // before, so they read clearly; hovered and dimmed parts keep their real wood
    if (v.real) {
      const want = state === 2 || state >= 4 ? v.plain : v.real;
      if (v.mesh.material !== want) (v.mesh.material = want), (v.mesh.castShadow = state !== 6);
    }
    const mats = new Set(Array.isArray(v.mesh.material) ? v.mesh.material : [v.mesh.material]) as Set<THREE.MeshStandardMaterial>;
    for (const m of mats) {
      const base = (m.userData.base ??= m.color.clone()) as THREE.Color;
      // a removed part is a ghost: see-through, in its colour, casting no shadow
      const ghost = state === 6;
      if (ghost !== !!m.userData.ghost) (m.userData.ghost = ghost), (m.transparent = ghost), (m.opacity = ghost ? 0.45 : 1), (m.depthWrite = !ghost), (m.needsUpdate = true), (v.mesh.castShadow = !ghost);
      if (state === 2 || state === 4 || state === 5) (m.color.copy(base).lerp(pick, 0.8), m.emissive.copy(pick).multiplyScalar(0.3));
      else if (ghost) (m.color.copy(pick), m.emissive.copy(pick).multiplyScalar(0.25));
      else if (state === 3) (m.color.copy(base).lerp(pick, 0.3), m.emissive.copy(pick).multiplyScalar(0.12));
      else if (state === 1) (m.color.copy(base).multiplyScalar(1 - dim * 0.45), m.emissive.copy(paper).multiplyScalar(dim * 0.5));
      else (m.color.copy(base), m.emissive.setRGB(0, 0, 0));
    }
    if (!this.edgeDim) {
      this.edgeDim = this.edgeMat.clone();
      this.edgeDim.opacity = 0.1;
      this.edgeDim.clippingPlanes = this.clipPlane ? [this.clipPlane] : null; // a copy would keep its own plane
      this.disposables.push(this.edgeDim);
    }
    for (const e of v.group.children) if (e !== v.mesh) (e as THREE.LineSegments).material = state === 1 ? this.edgeDim : this.edgeMat;
  }
  /** Cut the model across one axis and hide one side (three's clipping planes; the cut face is left open). null: no cut. */
  setClip(clip: SpaceClip | null) {
    const was = !!this.clipPlane;
    if (clip) {
      const n = new THREE.Vector3();
      n.setComponent(clip.axis, clip.keep);
      (this.clipPlane ??= new THREE.Plane()).set(n, -clip.keep * clip.at);
    } else this.clipPlane = null;
    if (!!clip !== was) {
      // turning it on or off changes how the parts are drawn (once); moving it only moves the plane
      this.renderer.localClippingEnabled = !!clip;
      const planes = clip ? [this.clipPlane!] : null;
      const all = new Set<THREE.Material>([this.edgeMat, ...(this.edgeDim ? [this.edgeDim] : [])]);
      for (const v of this.parts) for (const m of this.mats(v)) all.add(m);
      for (const m of all) (m.clippingPlanes = planes), (m.clipShadows = true), (m.needsUpdate = true);
    }
    this.renderer.shadowMap.needsUpdate = true;
    this.root.dataset.clip = clip ? `${"xyz"[clip.axis]},${Math.round(clip.at)},${clip.keep}` : "";
    this.redraw();
  }
  /** Turning and panning with the pointer on or off (the project space's Shift-drag box takes the drag instead). */
  setOrbit(on: boolean) {
    this.controls.enabled = on;
  }
  private idTarget: THREE.WebGLRenderTarget | null = null;
  private idMats: THREE.MeshBasicMaterial[] = [];
  /**
   * The parts that can be seen inside a box on the screen (client px), for the project space's box pick: the model is
   * drawn once more, off screen, each part in a flat colour of its own and nothing else (no light, edges, floor or
   * shadow), as large as the canvas; then every `step`th pixel of the box each way is read, as a grid of lines of sight,
   * and a part met by at least `min` of them counts (a sliver showing past another part counts; one wholly behind
   * another never does). Hidden parts and the side a cut hides aren't drawn, so they are never found. Pulled apart, the
   * parts are found where they are on the screen. Most seen first.
   */
  partsIn(rect: { left: number; top: number; right: number; bottom: number }, step = 2, min = 2): { index: number; id: string; seen: number }[] {
    const c = this.canvas,
      r = c.getBoundingClientRect();
    const W = Math.max(1, c.clientWidth),
      H = Math.max(1, c.clientHeight);
    const x0 = Math.max(0, Math.floor(rect.left - r.left)),
      x1 = Math.min(W, Math.ceil(rect.right - r.left));
    const y0 = Math.max(0, Math.floor(rect.top - r.top)),
      y1 = Math.min(H, Math.ceil(rect.bottom - r.top));
    if (x1 - x0 < 1 || y1 - y0 < 1) return [];
    const target = (this.idTarget ??= new THREE.WebGLRenderTarget(W, H));
    target.setSize(W, H);
    // each part in its own colour: its place in the model's list plus one, in the red, green and blue bytes (0: nothing)
    const swapped: [PartView, THREE.Material | THREE.Material[]][] = [];
    const lines: THREE.Object3D[] = [];
    for (const v of this.parts) {
      if (!v.group.visible) continue;
      let m = this.idMats[v.index];
      if (!m) {
        const k = v.index + 1;
        m = this.idMats[v.index] = new THREE.MeshBasicMaterial({ color: new THREE.Color(((k >> 16) & 255) / 255, ((k >> 8) & 255) / 255, (k & 255) / 255), toneMapped: false });
        this.disposables.push(m);
      }
      const planes = this.clipPlane ? [this.clipPlane] : null;
      if (!!m.clippingPlanes !== !!planes) (m.clippingPlanes = planes), (m.needsUpdate = true);
      swapped.push([v, v.mesh.material]);
      v.mesh.material = m;
      for (const e of v.group.children) if (e !== v.mesh && e.visible) (e.visible = false), lines.push(e);
    }
    const floor = this.floor.visible,
      shadows = this.renderer.shadowMap.needsUpdate;
    this.floor.visible = false;
    this.renderer.shadowMap.needsUpdate = false;
    const w = x1 - x0,
      h = y1 - y0,
      px = new Uint8Array(w * h * 4);
    try {
      this.renderer.setRenderTarget(target);
      this.renderer.render(this.scene, this.camera);
      // (a picture's rows run from the bottom up)
      this.renderer.readRenderTargetPixels(target, x0, H - y1, w, h, px);
    } finally {
      this.renderer.setRenderTarget(null);
      for (const [v, m] of swapped) v.mesh.material = m;
      for (const e of lines) e.visible = true;
      this.floor.visible = floor;
      this.renderer.shadowMap.needsUpdate = shadows;
    }
    const seen = new Map<number, number>();
    for (let y = Math.floor(step / 2); y < h; y += step)
      for (let x = Math.floor(step / 2); x < w; x += step) {
        const k = (y * w + x) * 4,
          id = (px[k] << 16) | (px[k + 1] << 8) | px[k + 2];
        if (id) seen.set(id - 1, (seen.get(id - 1) ?? 0) + 1);
      }
    return [...seen]
      .filter(([n, s]) => s >= min && this.byIndex[n])
      .sort((a, b) => b[1] - a[1])
      .map(([n, s]) => ({ index: n, id: this.byIndex[n]!.id, seen: s }));
  }
  /** Glide to a camera place kept earlier (a saved view), and hold it there. */
  glideTo(s: CamState) {
    this.moved = true;
    this.viewName = "free";
    this.root.dataset.view = "saved";
    this.place({ pos: V(s.pos), target: V(s.target) }, true);
  }

  destroy() {
    if (this.dead) return;
    this.dead = true;
    this.cadAbort?.abort();
    this.frameHooks.clear();
    this.roomSheet?.close();
    if (this.raf) cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    this.controls.dispose();
    for (const d of this.disposables) d.dispose();
    this.realLook?.dispose();
    this.shade?.dispose();
    this.idTarget?.dispose();
    this.tex.dispose();
    this.env.dispose();
    this.key.shadow.map?.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.renderer.domElement.remove();
    this.overlay.remove();
    this.root.dataset.ready = "0";
  }
}
