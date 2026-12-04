// Pebble in 3D: the character itself, with nothing of the page around it. A soft glazed body whose face is drawn inside
// its own material, moved by springs so nothing ever snaps: it rests (and gets up to small things of its own), listens,
// thinks, works at a job with a picture of it in a thought bubble, speaks, and hops when a job is done. It is drawn on
// a clear background so the app's own stage shows behind it. This file knows nothing about the app: stage.ts puts it on
// the phone's screen and link.ts tells it what the app is doing.
//
// Written against three 0.186.1. Colours are handed to three as plain numbers (never as names or hex text), so three's
// own colour handling has nothing to convert: the lit body gets light values, the flat pieces get the colour as shown.
import * as THREE from "three";
import { paletteFor, rgbOf, type Acting, type Scene as Doing } from "./logic";
import * as G from "./shaders";

const PI = Math.PI;
const H = G.BODY_H; // height
const EQ = 0.72; // height of the widest ring: a low centre of weight
const RX = 1.14;
const RZ = 0.95;
const EYE_X = 0.375, EYE_Y = 0.83, EYE_W = 0.12, EYE_H = 0.205, MOUTH_Y = 0.585;
const GRAVITY = 15;
const SPECKS = 9, SPARKS = 10;

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const sstep = (a: number, b: number, v: number) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const env = (t: number, a: number, b: number, c: number, d: number) => sstep(a, b, t) * (1 - sstep(c, d, t));
const rnd = (a: number, b: number) => a + Math.random() * (b - a);
const spow = (v: number, e: number) => (v < 0 ? -Math.pow(-v, e) : Math.pow(v, e));
const toLight = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
/** A colour exactly as it should look on the screen, for the pieces that write straight to the picture. */
const paint = (hex: string, into = new THREE.Color()) => { const [r, g, b] = rgbOf(hex); return into.setRGB(r, g, b); };
/** The same colour as an amount of light, for the lit body and the lamps. */
const light = (hex: string, into = new THREE.Color()) => { const [r, g, b] = rgbOf(hex); return into.setRGB(toLight(r), toLight(g), toLight(b)); };
/** Put a piece of shader text in at a named place, and stop if the place is not there (a different three.js). */
function put(text: string, at: string, becomes: string) {
  if (!text.includes(at)) throw new Error("3D Pebble: the body's shader has no " + at);
  return text.replace(at, becomes);
}

const FIXED = { cream: "#FFF1DF", creamShade: "#F0C39A", white: "#FFFFFF", tongue: "#F0694E", blush: "#FF3F52", key: "#FFF2E2", rim: "#C9D6FF", sky: "#7C86AE", room: "#1B1A20", speckWarm: "#FFC690", speckCool: "#AFC0FF" };

class Spring {
  c: number;
  cc: number;
  v = 0;
  t: number;
  constructor(public k: number, zeta: number, public x = 0) {
    this.c = 2 * zeta * Math.sqrt(k);
    this.cc = 2 * Math.sqrt(k);
    this.t = x;
  }
}

// the face: every number here has its own spring
const NEUTRAL = {
  sL: 1, sR: 1, wide: 1, tallL: 1, tallR: 1, topL: 0, topR: 0, botL: 0, botR: 0, tilt: 0, arcL: 0, arcR: 0, shut: 0,
  glint: 1, bright: 1, eyeDY: 0, mW: 0.06, mO: 0, mB: 0.5, mX: 0, mY: 0, mShow: 1, tongue: 0, blush: 0,
};
type FaceKey = keyof typeof NEUTRAL;
const EXPR = {
  happy: { arcL: 1, arcR: 1, mW: 0.085, mO: 0.026, mB: 0.5, blush: 0.9, mY: -0.016 },
  smile: { mW: 0.092, mO: 0.002, mB: 0.5, blush: 0.3 },
  sleepy: { topL: 0.56, topR: 0.56, tilt: 0.2, botL: 0.05, botR: 0.05, glint: 0.7, eyeDY: -0.02, mW: 0.034, mB: 0.25, bright: 0.9 },
  surprised: { sL: 1.2, sR: 1.2, wide: 1.2, glint: 1.5, bright: 1.15, mW: 0.04, mO: 0.04, mB: 0, mY: -0.03 },
  curious: { sL: 0.94, sR: 1.17, tallL: 0.86, topL: 0.1, mW: 0.03, mO: 0.014, mB: 0, mX: 0.03 },
  listen: { sL: 1.1, sR: 1.1, wide: 1.06, bright: 1.35, glint: 1.25, mW: 0.04, mB: 0.6 },
  think: { tallR: 0.74, topR: 0.3, sL: 1.05, mW: 0.032, mB: 0.1, mX: 0.052, mY: -0.004 },
  work: { tallL: 0.84, tallR: 0.84, topL: 0.2, topR: 0.2, mW: 0.07, mB: 0.5 },
  tongue: { mW: 0.034, mO: 0.016, mB: 0.2, mX: 0.045, tongue: 1 },
  yawn: { shut: 1, mW: 0.078, mO: 0.088, mB: 0, tongue: 1, mY: -0.05 },
} satisfies Record<string, Partial<Record<FaceKey, number>>>;
const faceKeys = Object.keys(NEUTRAL) as FaceKey[];

const IDLES = ["tilt", "hop", "stretch", "content", "wiggle", "glance", "speck"] as const;
const IDLE_DUR = { tilt: 2.7, hop: 1.5, stretch: 4.4, content: 2.3, wiggle: 1.9, glance: 2.9, speck: 3.6 };

/** Where the picture goes: its size on the page, how sharp, and the box the body should fill (all in page pixels). */
export type Frame = { w: number; h: number; ratio: number; cx: number; cy: number; bodyW: number; bodyH: number };
export type SceneOptions = { base: string; tint: string; dark: boolean; reduced: boolean };

export function createScene(canvas: HTMLCanvasElement, o: SceneOptions) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, premultipliedAlpha: true, stencil: false });
  const made: { dispose(): void }[] = [];
  const keep = <T extends { dispose(): void }>(thing: T) => (made.push(thing), thing);
  try {
    return build(renderer, o, keep, () => { for (const thing of made.splice(0)) thing.dispose(); });
  } catch (error) {
    for (const thing of made.splice(0)) thing.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
    throw error;
  }
}
export type PebbleScene = ReturnType<typeof createScene>;

function build(renderer: THREE.WebGLRenderer, o: SceneOptions, keep: <T extends { dispose(): void }>(thing: T) => T, disposeAll: () => void) {
  let reduced = o.reduced;
  let dark = o.dark;
  let colours = paletteFor(o.base, o.tint);

  // ------------------------------------------------------------------ renderer, scene, camera
  renderer.toneMapping = THREE.NoToneMapping; // the body has its own gentle shoulder (pbTone)
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setClearColor(0x000000, 0);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 1, 60);
  const CAM_POS = new THREE.Vector3(0, 3.95, 10.6);
  const CAM_AIM = new THREE.Vector3(0, 0.95, 0);
  const CAM_DIST = CAM_POS.distanceTo(CAM_AIM);
  camera.position.copy(CAM_POS);
  camera.lookAt(CAM_AIM);
  camera.updateMatrixWorld(true);

  // ------------------------------------------------------------------ the studio: a made-up room, for reflections
  const studioU = { uKey: { value: light(FIXED.key) }, uRim: { value: light(FIXED.rim) }, uBounce: { value: light(colours.bounce) }, uRoom: { value: light(FIXED.room) } };
  const studio = new THREE.Scene();
  const studioMaterial = keep(new THREE.ShaderMaterial({ side: THREE.BackSide, depthWrite: false, toneMapped: false, uniforms: studioU, vertexShader: G.STUDIO_VERT, fragmentShader: G.STUDIO_FRAG }));
  studio.add(new THREE.Mesh(keep(new THREE.SphereGeometry(20, 32, 20)), studioMaterial));
  let studioTarget: THREE.WebGLRenderTarget | null = null;
  function lightStudio() {
    const pmrem = new THREE.PMREMGenerator(renderer);
    const next = pmrem.fromScene(studio, 0.03, 0.1, 60);
    scene.environment = next.texture;
    pmrem.dispose();
    studioTarget?.dispose();
    studioTarget = next;
  }
  lightStudio();

  // three's lamps are now measured the physical way; these strengths were chosen under the older measure, which was
  // brighter by pi, so they are multiplied back up to stay the same
  const keyLight = new THREE.DirectionalLight(light(FIXED.key), 1.55 * PI);
  keyLight.position.set(-4.5, 7, 5.5);
  scene.add(keyLight);
  const RIM_DIR = new THREE.Vector3(0.82, 0.3, -0.5).normalize();
  const groundColour = light(colours.ground);
  const fill = new THREE.HemisphereLight(light(FIXED.sky), groundColour, 0.4 * PI);
  scene.add(fill);

  // ------------------------------------------------------------------ the pebble's shape
  // Maps a direction on the unit sphere to a point on the pebble (origin at the floor, under its middle).
  function shapeAt(dx: number, dy: number, dz: number, out: THREE.Vector3) {
    const rho = Math.sqrt(dx * dx + dz * dz);
    const e = dy >= 0 ? 0.86 : 0.74; // rounder above, flatter underneath
    const cy = spow(dy, e);
    const cr = Math.pow(rho, e);
    const ux = rho > 1e-6 ? dx / rho : 0;
    const uz = rho > 1e-6 ? dz / rho : 1;
    const y = dy >= 0 ? EQ + (H - EQ) * cy : EQ + EQ * cy;
    const yn = y / H;
    let x = RX * cr * ux;
    let z = RZ * cr * uz;
    x *= 1 + 0.035 * ux * (0.55 - yn); // one hip a little fuller, the other shoulder a little fuller
    x += -0.05 * yn * yn; // the top leans a touch towards the light
    z += 0.08 * yn * yn - 0.02; // and the face leans forward
    return out.set(x, y, z);
  }
  const sA = new THREE.Vector3(), sB = new THREE.Vector3(), sC = new THREE.Vector3();
  const sT1 = new THREE.Vector3(), sT2 = new THREE.Vector3(), sD = new THREE.Vector3();
  function shapeNormalAt(dx: number, dy: number, dz: number, outPoint: THREE.Vector3, outNormal: THREE.Vector3) {
    const eps = 0.004;
    sD.set(dx, dy, dz);
    if (Math.abs(dy) < 0.9) sT1.set(0, 1, 0);
    else sT1.set(1, 0, 0);
    sT1.cross(sD).normalize();
    sT2.crossVectors(sD, sT1).normalize();
    shapeAt(dx, dy, dz, sA);
    sC.copy(sD).addScaledVector(sT1, eps).normalize();
    shapeAt(sC.x, sC.y, sC.z, sB);
    sC.copy(sD).addScaledVector(sT2, eps).normalize();
    shapeAt(sC.x, sC.y, sC.z, sC);
    sB.sub(sA);
    sC.sub(sA);
    outNormal.crossVectors(sB, sC).normalize();
    if (outNormal.x * sA.x + outNormal.y * (sA.y - EQ) + outNormal.z * sA.z < 0) outNormal.negate();
    outPoint.copy(sA);
  }

  const bodyGeometry = keep(new THREE.BoxGeometry(2, 2, 2, 36, 36, 36));
  // The body at rest as the camera sees it, as slopes away from the line of sight: lets the picture be framed so the
  // body fills a given box on the page whatever the picture's size.
  const seen = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
  {
    const pos = bodyGeometry.attributes.position, nor = bodyGeometry.attributes.normal;
    const p = new THREE.Vector3(), n = new THREE.Vector3(), d = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      d.set(pos.getX(i), pos.getY(i), pos.getZ(i)).normalize();
      shapeNormalAt(d.x, d.y, d.z, p, n);
      pos.setXYZ(i, p.x, p.y, p.z);
      nor.setXYZ(i, n.x, n.y, n.z);
      p.applyMatrix4(camera.matrixWorldInverse);
      const sx = p.x / -p.z, sy = p.y / -p.z;
      seen.x0 = Math.min(seen.x0, sx); seen.x1 = Math.max(seen.x1, sx);
      seen.y0 = Math.min(seen.y0, sy); seen.y1 = Math.max(seen.y1, sy);
    }
    bodyGeometry.deleteAttribute("uv");
    bodyGeometry.computeBoundingSphere();
  }

  // ------------------------------------------------------------------ the pebble's material (glazed ceramic over something warm)
  const eyes = [new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4()];
  const U = {
    uBodyA: { value: new THREE.Vector4(1, 0, 0, 0) }, // squash, twist, breath, -
    uBodyB: { value: new THREE.Vector4(0, 0, 0, 0) }, // roll, pitch, shear x, shear z
    uDentA: { value: new THREE.Vector4(0, 1, 1, 0) }, // dent centre, depth
    uDentB: { value: new THREE.Vector4(0, 0, -1, 0.42) }, // dent direction, radius
    uEye: { value: eyes },
    uMouth: { value: new THREE.Vector4(0, MOUTH_Y, 0.055, 0) }, // x, y, half width, open
    uMouth2: { value: new THREE.Vector4(0.5, 1, 0, 0) }, // bend, show, tongue, -
    uCheek: { value: new THREE.Vector4(0, 0.56, 0.64, 0) }, // face shift x, y, half spacing, amount
    uFaceFx: { value: new THREE.Vector4(1, 0, 0, 0) }, // eye brightness, -, glint shift x, y
    uBump: { value: new THREE.Vector4(0.022, 0.004, 0.45, 0) }, // eye dome, mouth groove, how much the glaze follows
    uGlow: { value: new THREE.Vector4(0.8, 0.65, 0.22, 2.2) }, // edge glow, scatter, eye self light, glint
    uKeyDirV: { value: new THREE.Vector3(0, 1, 0) },
    uExposure: { value: 1.0 },
    uRimDirV: { value: new THREE.Vector3(1, 0, 0) },
    uRimCol: { value: light(FIXED.rim) },
    uLook: { value: new THREE.Vector4(0.12, 0.7, 0.5, 0.62) }, // direct shine kept, cool rim, eye paint, eye self light
    uCoat: { value: new THREE.Vector4(0, 0, 0, 0) }, // how much the glaze hides what is under it at a glancing angle
    uCream: { value: light(FIXED.cream) },
    uCreamShade: { value: light(FIXED.creamShade) },
    uMouthCol: { value: light(colours.mouth) },
    uTongueCol: { value: light(FIXED.tongue) },
    uBlushCol: { value: light(FIXED.blush) },
    uUnderCol: { value: light(colours.underside) },
    uTopCol: { value: light(colours.top) },
    uGlowCol: { value: light(colours.glow) },
    uScatterCol: { value: light(colours.scatter) },
  };
  const bodyMaterial = keep(new THREE.MeshPhysicalMaterial({ color: light(colours.body), roughness: 0.5, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.06, dithering: true }));
  bodyMaterial.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, U);
    let v = shader.vertexShader;
    v = put(v, "#include <common>", "#include <common>\n" + G.DEFORM_GLSL);
    v = put(v, "#include <beginnormal_vertex>", "vec3 objectNormal = pebNormal(position, normal);");
    v = put(v, "#include <begin_vertex>", "vec3 transformed = pebDeform(position);\nvRest = position;\nvRestN = normal;");
    shader.vertexShader = v;
    let f = shader.fragmentShader;
    f = put(f, "#include <common>", "#include <common>\n" + G.FACE_PARS_GLSL);
    f = put(f, "#include <color_fragment>", "#include <color_fragment>\n" + G.FACE_COLOR_GLSL);
    f = put(f, "#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.3, pbEyeMask);\nroughnessFactor = mix(roughnessFactor, 0.7, pbMouthMask);");
    f = put(f, "#include <normal_fragment_maps>", "#include <normal_fragment_maps>\nnormal = pbPerturb(-vViewPosition, normal, vec2(dFdx(pbHeight), dFdy(pbHeight)));");
    f = put(f, "#include <clearcoat_normal_fragment_begin>", "#include <clearcoat_normal_fragment_begin>\nclearcoatNormal = normalize(mix(nonPerturbedNormal, normal, uBump.z));");
    f = put(f, "#include <emissivemap_fragment>", "#include <emissivemap_fragment>\n" + G.FACE_GLOW_GLSL);
    f = put(f, "#include <lights_physical_fragment>", "#include <lights_physical_fragment>\nmaterial.clearcoat *= 1.0 - 0.7 * pbMouthMask;");
    // the lamp's own hard highlight is mostly taken out, on the body and on the glaze: the softbox reflection is the shine
    f = put(f, "#include <lights_fragment_end>", "#include <lights_fragment_end>\nreflectedLight.directSpecular *= uLook.x;\nclearcoatSpecularDirect *= uLook.x;");
    // three now dims everything under a clear coat towards its edges. The look was made without that (the glowing edge
    // is the point of it), so the dimming is a number here, and nought.
    f = put(f, "outgoingLight * ( 1.0 - material.clearcoat * Fcc )", "outgoingLight * ( 1.0 - material.clearcoat * mix( vec3( 0.04 ), Fcc, uCoat.x ) )");
    f = put(f, "#include <tonemapping_fragment>", "gl_FragColor.rgb = pbTone(gl_FragColor.rgb);");
    shader.fragmentShader = f;
  };

  const pebble = new THREE.Group();
  scene.add(pebble);
  const body = new THREE.Mesh(bodyGeometry, bodyMaterial);
  body.frustumCulled = false;
  pebble.add(body);

  // ------------------------------------------------------------------ floor: contact shadow, the body's colour bounced, listening rings
  const floorU = {
    uBody: { value: new THREE.Vector4(0, 0, 0, 1) }, // x, z, lift, spread
    uRing: { value: new THREE.Vector4(0, 0, 0, 2.45) }, // phase a, phase b, strength, how far the rings spread
    uFloor: { value: new THREE.Vector4(0.96, 0.11, 0, 0) }, // shadow strength, bounce, rings laid over, rings not added
    uRes: { value: new THREE.Vector2(1, 1) },
    uBounce: { value: paint(colours.bounce) },
    uRingCol: { value: paint(colours.top) },
  };
  const floor = new THREE.Mesh(keep(new THREE.PlaneGeometry(9, 9)), keep(new THREE.ShaderMaterial({
    uniforms: floorU, transparent: true, depthWrite: false, toneMapped: false,
    blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    vertexShader: G.FLOOR_VERT, fragmentShader: G.FLOOR_FRAG,
  })));
  floor.rotation.x = -PI / 2;
  floor.renderOrder = -5;
  floor.frustumCulled = false;
  scene.add(floor);

  // ------------------------------------------------------------------ small sprites (sparkles, far specks of light)
  class SpriteBatch {
    centers: Float32Array;
    params: Float32Array;
    centerAttr: THREE.BufferAttribute;
    paramAttr: THREE.BufferAttribute;
    uniforms: { uA: { value: THREE.Color }; uB: { value: THREE.Color }; uGain: { value: number } };
    mesh: THREE.Mesh;
    constructor(count: number, fragmentShader: string, a: THREE.Color, b: THREE.Color, added: boolean) {
      const geometry = keep(new THREE.BufferGeometry());
      this.centers = new Float32Array(count * 12);
      this.params = new Float32Array(count * 16);
      const corners = new Float32Array(count * 8), index = new Uint16Array(count * 6), quad = [-1, -1, 1, -1, 1, 1, -1, 1];
      for (let i = 0; i < count; i++) {
        for (let j = 0; j < 8; j++) corners[i * 8 + j] = quad[j];
        index.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3], i * 6);
      }
      this.centerAttr = new THREE.BufferAttribute(this.centers, 3);
      this.paramAttr = new THREE.BufferAttribute(this.params, 4);
      geometry.setAttribute("position", this.centerAttr);
      geometry.setAttribute("aParam", this.paramAttr);
      geometry.setAttribute("aCorner", new THREE.BufferAttribute(corners, 2));
      geometry.setIndex(new THREE.BufferAttribute(index, 1));
      this.uniforms = { uA: { value: a }, uB: { value: b }, uGain: { value: 1 } };
      // added: pure light, which leaves the page under it as it is. Otherwise laid over the page like paint.
      this.mesh = new THREE.Mesh(geometry, keep(new THREE.ShaderMaterial({
        uniforms: this.uniforms, vertexShader: G.SPRITE_VERT, fragmentShader, transparent: true, depthWrite: false, toneMapped: false,
        ...(added ? { blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor } : { blending: THREE.NormalBlending }),
      })));
      this.mesh.frustumCulled = false;
    }
    place(i: number, x: number, y: number, z: number, size: number, alpha: number, rot: number, seed: number) {
      const c = this.centers, p = this.params, a = i * 12, b = i * 16;
      for (let k = 0; k < 4; k++) {
        c[a + k * 3] = x; c[a + k * 3 + 1] = y; c[a + k * 3 + 2] = z;
        p[b + k * 4] = size; p[b + k * 4 + 1] = alpha; p[b + k * 4 + 2] = rot; p[b + k * 4 + 3] = seed;
      }
    }
    flush() {
      this.centerAttr.needsUpdate = true;
      this.paramAttr.needsUpdate = true;
    }
  }
  const speckBatch = new SpriteBatch(SPECKS, G.SPECK_FRAG, paint(FIXED.speckWarm), paint(FIXED.speckCool), true);
  speckBatch.mesh.renderOrder = -8;
  scene.add(speckBatch.mesh);
  const specks = Array.from({ length: SPECKS }, () => ({
    x: rnd(-4.2, 4.2), y: rnd(0.6, 6.0), z: rnd(-11, -5), vx: rnd(-0.05, 0.05), vy: rnd(0.035, 0.1), sway: rnd(0, 6.28), swaySpeed: rnd(0.2, 0.5),
    size: rnd(0.18, 0.5), alpha: rnd(0.03, 0.075), seed: Math.random() < 0.6 ? rnd(0, 0.3) : rnd(0.7, 1), wx: 0, wy: 0,
  }));
  const sparkBatch = new SpriteBatch(SPARKS, G.SPARK_FRAG, paint(FIXED.cream), paint(colours.top), false);
  sparkBatch.mesh.renderOrder = 6;
  sparkBatch.mesh.visible = false;
  scene.add(sparkBatch.mesh);
  const sparks = Array.from({ length: SPARKS }, () => ({ born: -99, life: 1, x: 0, y: 0, vx: 0, vy: 0, size: 0.2, rot: 0, spin: 0, seed: 0 }));

  // ------------------------------------------------------------------ the thought bubble, drawn in the same world
  const bubbleU = {
    uS: { value: new THREE.Vector3(0, 0, 0) },
    uTail: { value: new THREE.Vector2(-0.46, -1.02) },
    uIcon: { value: new THREE.Vector3(0, 0, 1) }, // from, to, mix
    uT: { value: new THREE.Vector2(0, 0) }, // time, job time
    uEdge: { value: 0 },
    uCream: { value: paint(FIXED.cream) },
    uShade: { value: paint(FIXED.creamShade) },
    uInk: { value: paint(colours.ink) },
    uWhite: { value: paint(FIXED.white) },
  };
  const bubble = new THREE.Mesh(keep(new THREE.PlaneGeometry(3.4, 3.4)), keep(new THREE.ShaderMaterial({ uniforms: bubbleU, transparent: true, depthWrite: false, toneMapped: false, vertexShader: G.BUBBLE_VERT, fragmentShader: G.BUBBLE_FRAG })));
  bubble.renderOrder = 4;
  bubble.frustumCulled = false;
  bubble.visible = false;
  scene.add(bubble);

  // ------------------------------------------------------------------ colours that follow the bot's look and the page's theme
  function applyColours() {
    light(colours.body, bodyMaterial.color);
    light(colours.mouth, U.uMouthCol.value);
    light(colours.underside, U.uUnderCol.value);
    light(colours.top, U.uTopCol.value);
    light(colours.glow, U.uGlowCol.value);
    light(colours.scatter, U.uScatterCol.value);
    light(colours.ground, groundColour);
    paint(colours.bounce, floorU.uBounce.value);
    paint(colours.ink, bubbleU.uInk.value);
    applyTheme();
  }
  function applyTheme() {
    // On the dark stage the rings and sparkles are light, as they were drawn. On the light stage light does not show,
    // so the shadow is gentler, and the rings and sparkles are laid on in the body's own colours.
    floorU.uFloor.value.set(dark ? 0.96 : 0.3, dark ? 0.11 : 0, dark ? 0 : 0.42, dark ? 0 : 1);
    paint(dark ? colours.top : colours.body, floorU.uRingCol.value);
    paint(dark ? FIXED.cream : colours.glow, sparkBatch.uniforms.uA.value);
    paint(dark ? colours.top : colours.body, sparkBatch.uniforms.uB.value);
    speckBatch.uniforms.uGain.value = dark ? 0.8 : 0;
    bubbleU.uEdge.value = dark ? 0 : 0.2;
  }
  applyTheme();

  // ------------------------------------------------------------------ springs
  function stepSpring(s: Spring, h: number) {
    s.v += ((s.t - s.x) * s.k - s.v * (reduced ? s.cc : s.c)) * h;
    s.x += s.v * h;
  }
  const S = {
    yaw: new Spring(60, 0.42), roll: new Spring(95, 0.42), pitch: new Spring(95, 0.48),
    x: new Spring(80, 0.6), z: new Spring(80, 0.7), sq: new Spring(420, 0.2, 1),
    shx: new Spring(300, 0.19), shz: new Spring(300, 0.19), twist: new Spring(230, 0.22),
    dent: new Spring(520, 0.3),
    gx: new Spring(380, 0.72), gy: new Spring(380, 0.72), bx: new Spring(34, 0.85), by: new Spring(34, 0.85),
    bubX: new Spring(70, 0.6), bubY: new Spring(70, 0.55),
    b1: new Spring(340, 0.42), b2: new Spring(320, 0.42), b3: new Spring(300, 0.44),
  };
  const bodySprings = Object.values(S);
  const F = {} as Record<FaceKey, Spring>;
  const T = { ...NEUTRAL };
  for (const key of faceKeys) {
    const fast = key === "mO" || key === "mW";
    const smooth = key === "arcL" || key === "arcR" || key === "shut" || key === "blush" || key === "topL" || key === "topR" || key === "botL" || key === "botR";
    F[key] = new Spring(fast ? 700 : smooth ? 360 : 300, fast ? 0.72 : smooth ? 0.85 : 0.58, NEUTRAL[key]);
  }
  const faceSprings = Object.values(F);
  function expr(name: keyof typeof EXPR, w: number) {
    const e: Partial<Record<FaceKey, number>> = EXPR[name];
    for (const key of faceKeys) { const to = e[key]; if (to !== undefined) T[key] += (to - T[key]) * w; }
  }
  function swapEyes() {
    let a = T.sL; T.sL = T.sR; T.sR = a;
    a = T.topL; T.topL = T.topR; T.topR = a;
    a = T.tallL; T.tallL = T.tallR; T.tallR = a;
    a = T.botL; T.botL = T.botR; T.botR = a;
    T.mX = -T.mX;
  }

  // ------------------------------------------------------------------ what it is doing
  let time = 0;
  let state: Acting = "resting";
  let goal: Acting = "resting"; // what the app last asked for; "done" sits in front of it for a moment
  let still = false; // stopped by safety: held in a plain pose
  let stateT = 0;
  let job = 0; // 0 searching, 1 reading, 2 writing, 3 online, 4 at a computer
  let jobT = 0;
  const B = { yaw: 0, roll: 0, pitch: 0, x: 0, z: 0, sq: 1 };
  const Bd = { yaw: 0, roll: 0, pitch: 0, x: 0, z: 0, sq: 1 };
  const look = { x: 0, y: 0 };
  let breathAmp = 1;
  let ringOn = 0, ringLevel = 0, ringGain = 1;
  let bubbleWant = 0, bubbleContent = 0, bubbleFrom = 0, bubbleTo = 0, bubbleMix = 1, bubbleT = 0, bubbleOut = 9;
  let hopY = 0, hopV = 0, airborne = false;
  let lastBusy = 0;
  let liveLevel = 0, levelSeen = -9;

  const blink = { t: 9, close: 0.06, hold: 0.035, open: 0.12, next: 1.6, queue: 0 };
  function blinkNow(slow: boolean) {
    blink.t = 0;
    blink.close = slow ? 0.17 : 0.06;
    blink.hold = slow ? 0.2 : 0.035;
    blink.open = slow ? 0.3 : 0.12;
  }
  function blinkValue() {
    let t = blink.t;
    if (t < blink.close) return sstep(0, 1, t / blink.close);
    t -= blink.close;
    if (t < blink.hold) return 1;
    t -= blink.hold;
    if (t < blink.open) return 1 - sstep(0, 1, t / blink.open);
    return 0;
  }

  // Speech as the mouth needs it: how loud, how round, and where the stresses and pauses fall. Made up when there is
  // nothing to hear (phrases of syllables with pauses between them), or followed from the real sound of the voice.
  class Voice {
    loud = 0; goal = 0; phrase = 0; pause = 0.35; syl = 0; sylDur = 0.2; peak = 0;
    vowel = 0.5; vowelTo = 0.5; emph = 0; strong = false; newPhrase = false; endPhrase = false;
    quiet = 9; lastStrong = -9;
    update(dt: number) {
      this.strong = this.newPhrase = this.endPhrase = false;
      if (this.pause > 0) {
        this.pause -= dt;
        this.goal = 0;
        if (this.pause <= 0) { this.phrase = rnd(0.9, 2.6); this.syl = 0; this.newPhrase = true; }
      } else {
        this.phrase -= dt;
        this.syl -= dt;
        if (this.syl <= 0) {
          this.strong = Math.random() < 0.27;
          this.peak = this.strong ? rnd(0.85, 1) : rnd(0.35, 0.72);
          if (this.strong) this.emph = 1;
          this.sylDur = rnd(0.14, 0.27);
          this.syl = this.sylDur;
          this.vowelTo = Math.random();
        }
        this.goal = this.peak * Math.pow(Math.sin(PI * clamp(1 - this.syl / this.sylDur, 0, 1)), 0.7);
        if (this.phrase <= 0) { this.pause = rnd(0.3, 0.75); this.endPhrase = true; }
      }
      this.settle(dt);
    }
    /** level: the size of the real sound, as the call measures it (about 0.03 is the quietest speech, 0.15 is loud). */
    follow(level: number, dt: number) {
      this.strong = this.newPhrase = this.endPhrase = false;
      const goal = Math.pow(clamp(level * 7, 0, 1), 0.8);
      if (goal > 0.1) {
        if (this.quiet > 0.28) this.newPhrase = true;
        this.quiet = 0;
      } else {
        const was = this.quiet;
        this.quiet += dt;
        if (was <= 0.28 && this.quiet > 0.28) this.endPhrase = true;
      }
      if (goal > 0.72 && this.goal <= 0.72 && time - this.lastStrong > 0.35) { this.strong = true; this.emph = 1; this.lastStrong = time; }
      this.syl -= dt;
      if (this.syl <= 0) { this.syl = rnd(0.14, 0.27); this.vowelTo = Math.random(); }
      this.goal = goal;
      this.settle(dt);
    }
    private settle(dt: number) {
      this.loud += (this.goal - this.loud) * (1 - Math.exp(-(this.goal > this.loud ? 32 : 17) * dt));
      this.vowel += (this.vowelTo - this.vowel) * (1 - Math.exp(-14 * dt));
      this.emph *= Math.exp(-6 * dt);
    }
  }
  const voice = new Voice();
  const hear = new Voice();

  const wander = { x: 0, y: 0, t: 1.2 };
  const shift = { roll: 0, x: 0, t: 2.5 };
  const think = { mode: 0, t: 0 };
  const talkLook = { x: 0, y: 0.04 };
  const doneFlags = { launched: false, sparked: false };
  let readPage = -1;
  const idle = { i: -1, last: -1, t: 0, dur: 0, dir: 1, flags: 0, wait: 3.2, speck: 0 };
  const react = { on: false, t: 0 };
  const press = { active: false, t0: 0, moved: 0, ox: 0, oy: 0, dir: 0, lastTurn: -9, turns: 0, lastMove: -9, vx: 0, fx: 0, dragging: false };
  const pointer = { x: 0, y: 0, seen: -9, weight: 0 };
  let strokeAmt = 0, dragYaw = 0, dragPitch = 0;

  const once = (bit: number) => { if (idle.flags & bit) return false; idle.flags |= bit; return true; };

  function launch(speed: number) {
    if (reduced) return;
    hopV = speed;
    airborne = true;
    S.sq.v += speed * 0.3;
  }

  function burst(cx: number, cy: number) {
    for (let i = 0; i < SPARKS; i++) {
      const s = sparks[i];
      const a = mix(0.12, 0.88, (i + 0.5) / SPARKS) * PI + rnd(-0.1, 0.1);
      const far = (i % 2 ? 1.55 : 1.95) + rnd(-0.1, 0.1);
      // (kept clear of the picture's edges, with room for their drift and their own size)
      s.x = clamp(cx + Math.cos(a) * far * 1.05, -(viewHalfW - 0.75), viewHalfW - 0.75);
      s.y = Math.min(cy + 0.1 + Math.sin(a) * far * 0.9, viewTop - 0.62);
      s.vx = Math.cos(a) * 0.3;
      s.vy = Math.sin(a) * 0.3 + 0.12;
      s.size = (i % 3 === 0 ? 0.25 : i % 3 === 1 ? 0.15 : 0.1) * rnd(0.9, 1.1);
      s.rot = rnd(-0.3, 0.3);
      s.spin = rnd(-1.2, 1.2);
      s.seed = i % 3 === 1 ? 0.75 : 0.1;
      s.life = rnd(0.75, 1.15);
      s.born = time + (i % 4) * 0.055;
    }
  }

  function setState(next: Acting, nextJob = job) {
    if (next === "working" && state === "working") {
      if (nextJob !== job) { // the job changed: the picture swaps with a small bounce
        job = nextJob;
        jobT = 0;
        S.b3.v -= 3.2;
        if (!reduced) S.sq.v -= 0.5;
      }
    } else if (next !== state) {
      state = next;
      job = nextJob;
      stateT = 0;
      jobT = 0;
      idle.i = -1;
      idle.wait = rnd(5, 9);
      doneFlags.launched = doneFlags.sparked = false;
      think.mode = 0;
      think.t = rnd(1.4, 2.2);
      readPage = -1;
      if (next !== "done") blinkNow(false); // a blink covers every change of mind
      if (!reduced) S.sq.v += next === "listening" ? 1.0 : -0.8;
    } else if (next === "done") {
      stateT = 0;
      doneFlags.launched = doneFlags.sparked = false;
    }
  }

  // ---- idle behaviours: each has an anticipation, an action and a settle
  function startIdle(pick = -1) {
    const list = reduced ? [0, 3, 5, 6] : [0, 1, 2, 3, 4, 5, 6];
    if (pick < 0) do pick = list[Math.floor(Math.random() * list.length)]; while (pick === idle.last || (!dark && IDLES[pick] === "speck"));
    idle.i = idle.last = pick;
    idle.t = 0;
    idle.flags = 0;
    idle.dir = Math.random() < 0.5 ? -1 : 1;
    idle.dur = IDLE_DUR[IDLES[pick]];
    if (IDLES[pick] === "speck") {
      let best = 0, bestScore = -1;
      for (let i = 0; i < SPECKS; i++) {
        const sp = specks[i];
        const score = (Math.abs(sp.wx) > 0.25 && Math.abs(sp.wx) < 0.95 ? 1 : 0) + (sp.wy > 0.1 && sp.wy < 0.9 ? 1 : 0) + Math.random() * 0.5;
        if (score > bestScore) { bestScore = score; best = i; }
      }
      idle.speck = best;
    }
  }
  function runIdle(dt: number) {
    idle.t += dt;
    const t = idle.t, d = idle.dir;
    let a: number, b: number;
    switch (IDLES[idle.i]) {
      case "tilt":
        a = env(t, 0.18, 0.5, 1.9, 2.45);
        b = env(t, 0, 0.12, 0.16, 0.3);
        if (once(1)) blinkNow(false);
        expr("curious", a);
        if (d < 0) swapEyes();
        B.roll += d * (0.21 * a - 0.04 * b);
        B.x += -d * 0.05 * a;
        look.x = mix(look.x, -d * 0.4, a);
        look.y = mix(look.y, 0.3, a);
        break;
      case "hop":
        if (t < 0.26) {
          B.sq = mix(1, 0.84, sstep(0, 0.2, t));
          T.sL = T.sR = 1.07;
          look.x = 0; look.y = 0.2;
        } else if (once(1)) launch(3.6);
        if (t >= 0.26) expr("happy", env(t, 0.75, 0.9, 1.15, 1.45));
        break;
      case "stretch":
        a = env(t, 0.1, 0.7, 2.2, 2.9);
        B.sq += 0.12 * a;
        B.pitch -= 0.09 * a;
        look.x = mix(look.x, 0, a); look.y = mix(look.y, 0.3, a);
        T.shut = Math.max(T.shut, env(t, 0.25, 0.7, 2.3, 2.75));
        expr("yawn", env(t, 0.5, 1.0, 2.0, 2.5));
        b = env(t, 2.6, 2.9, 3.5, 4.2);
        expr("sleepy", b);
        B.sq -= 0.03 * b;
        break;
      case "content":
        a = env(t, 0.15, 0.6, 1.45, 1.95);
        T.arcL = T.arcR = a;
        T.mW = mix(T.mW, 0.085, a);
        T.blush = Math.max(T.blush, 0.4 * a);
        B.sq -= 0.028 * a;
        look.x = mix(look.x, 0, a); look.y = mix(look.y, 0.04, a);
        break;
      case "wiggle":
        a = env(t, 0.1, 0.3, 1.15, 1.6);
        B.roll += 0.16 * a * Math.sin((t - 0.2) * 16);
        B.x += 0.05 * a * Math.sin((t - 0.2) * 16 - 0.6);
        B.sq -= 0.035 * a;
        expr("happy", a);
        break;
      case "glance":
        a = env(t, 0.2, 0.42, 1.4, 1.52);
        look.x = mix(look.x, 0.14 * d, a);
        look.y = mix(look.y, -1, a);
        B.pitch += 0.1 * a;
        T.sL += 0.05 * a; T.sR += 0.05 * a;
        if (t > 1.45 && once(1)) blinkNow(false);
        b = env(t, 1.5, 1.75, 2.35, 2.85);
        look.x = mix(look.x, 0, b); look.y = mix(look.y, 0.1, b);
        expr("smile", b);
        break;
      case "speck": {
        a = env(t, 0.15, 0.4, 2.75, 3.05);
        const sp = specks[idle.speck];
        look.x = mix(look.x, clamp(sp.wx * 1.5, -1, 1), a);
        look.y = mix(look.y, clamp(sp.wy * 1.3, -0.4, 1), a);
        expr("curious", 0.55 * a);
        if (sp.wx < 0) swapEyes();
        T.sL += 0.05 * a; T.sR += 0.05 * a;
        if (t > 2.8 && once(1)) blinkNow(false);
        break;
      }
    }
    if (t >= idle.dur) { idle.i = -1; idle.wait = rnd(6, 12); }
  }

  // ---- the states: acted, not posed
  function actResting(dt: number) {
    wander.t -= dt;
    if (wander.t <= 0) {
      const away = Math.random() < 0.42;
      const nx = away ? rnd(-0.7, 0.7) : rnd(-0.12, 0.12);
      const ny = away ? rnd(-0.25, 0.5) : rnd(-0.05, 0.1);
      if (Math.abs(nx - wander.x) > 0.45 && Math.random() < 0.5) blinkNow(false);
      wander.x = nx; wander.y = ny;
      wander.t = away ? rnd(0.7, 1.9) : rnd(1.5, 3.6);
    }
    look.x = wander.x; look.y = wander.y;
    shift.t -= dt;
    if (shift.t <= 0) { shift.roll = rnd(-0.035, 0.035); shift.x = rnd(-0.05, 0.05); shift.t = rnd(3, 6.5); }
    B.roll += shift.roll; B.x += shift.x;
    if (idle.i < 0 && !react.on && !press.active && stateT > 0.5) {
      idle.wait -= dt;
      if (idle.wait <= 0) startIdle();
    }
    if (idle.i >= 0) runIdle(dt);
  }

  function actListening(dt: number) {
    hear.update(dt);
    breathAmp = 0.35;
    look.x = 0; look.y = 0.06;
    expr("listen", 1);
    B.pitch += 0.17 + 0.05 * hear.loud;
    B.z += 0.24;
    B.sq += 0.03;
    B.roll += 0.04;
    T.sL += 0.04 * hear.emph; T.sR += 0.04 * hear.emph;
    if (hear.endPhrase && !reduced) S.pitch.v += 1.1; // a small "mm-hm"
    ringOn = 1;
    ringGain = 0.6 + 0.4 * hear.loud;
  }

  function actThinking(dt: number) {
    think.t -= dt;
    if (think.t <= 0) {
      think.mode = think.mode === 0 ? (Math.random() < 0.6 ? 1 : 2) : 0;
      think.t = think.mode === 0 ? rnd(1.6, 2.8) : think.mode === 1 ? rnd(0.65, 0.95) : rnd(1.0, 1.6);
      if (Math.random() < 0.5) blinkNow(false);
    }
    expr("think", 1);
    if (think.mode === 0) { look.x = 0.45; look.y = 0.62; }
    else if (think.mode === 1) { look.x = 0.74; look.y = 0.96; }
    else { look.x = -0.42; look.y = 0.5; swapEyes(); }
    B.roll += 0.085 + 0.04 * Math.sin(stateT * 1.05);
    B.x += 0.05 * Math.sin(stateT * 1.05 - 0.7);
    B.pitch -= 0.05;
    T.mX += 0.008 * Math.sin(stateT * 2.3);
    bubbleWant = 1; bubbleContent = 0;
  }

  function actWorking() {
    const t = jobT;
    let s: number, ph: number;
    expr("work", 1);
    if (job === 0) { // searching: eyes follow the glass from side to side
      s = Math.sin(t * 1.7);
      look.x = 0.12 + 0.5 * s; look.y = 0.32;
      B.yaw += 0.1 * s; B.roll += 0.025 * s;
    } else if (job === 1) { // reading: line by line, then the page turns
      ph = (t % 2.4) / 2.4;
      if (ph < 0.74) {
        const line = Math.floor(ph / 0.2467);
        look.x = -0.34 + 0.68 * ((ph % 0.2467) / 0.2467);
        look.y = -0.12 - 0.09 * line;
        B.pitch += 0.05;
      } else {
        look.x = -0.3; look.y = 0.02;
        if (Math.floor(t / 2.4) !== readPage) {
          readPage = Math.floor(t / 2.4);
          blinkNow(false);
          if (!reduced) S.pitch.v += 0.9;
        }
      }
    } else if (job === 2) { // writing: scribble, then admire it
      ph = (t % 1.5) / 1.5;
      if (ph < 0.67) {
        look.x = 0.2 + 0.1 * Math.sin(t * 9.5); look.y = -0.42;
        B.pitch += 0.07;
        if (!reduced) { B.roll += 0.02 * Math.sin(t * 19); B.x += 0.012 * Math.sin(t * 19 + 1); }
        expr("tongue", 1);
      } else {
        look.x = 0.5; look.y = 0.75;
        expr("smile", 0.8);
      }
    } else if (job === 3) { // online: the eyes ride the turning globe
      ph = (t % 2.2) / 2.2;
      look.x = -0.42 + 0.84 * ph; look.y = 0.3;
      B.roll += 0.045 * Math.sin(t * 0.9);
      B.yaw += 0.12 * Math.sin(t * 0.9 + 0.5);
    } else { // at a computer: the eyes follow the pointer over the screen, with a small nod at each click
      look.x = 0.1 + 0.44 * Math.sin(t * 1.3); look.y = 0.34 + 0.2 * Math.sin(t * 2.1 + 1);
      B.yaw += 0.08 * Math.sin(t * 1.3);
      if (Math.floor(t / 1.9) !== readPage) {
        readPage = Math.floor(t / 1.9);
        if (!reduced && t > 0.3) S.pitch.v += 0.7;
      }
    }
    bubbleWant = 1; bubbleContent = job + 1;
  }

  function actSpeaking(dt: number) {
    if (time - levelSeen < 0.6) voice.follow(liveLevel, dt);
    else voice.update(dt);
    const L = voice.loud;
    T.mO = 0.003 + 0.07 * L;
    T.mW = mix(0.09, 0.055, voice.vowel) * (0.85 + 0.25 * L);
    T.mB = mix(0.5, 0.16, L);
    T.mY = -0.032 * L;
    T.tongue = sstep(0.3, 0.8, L) * 0.8;
    B.sq += 0.04 * L;
    B.pitch += 0.05 + 0.03 * L;
    B.roll += 0.03 * Math.sin(stateT * 0.8);
    T.sL += 0.06 * voice.emph; T.sR += 0.06 * voice.emph;
    if (voice.strong && !reduced) S.pitch.v += 0.5;
    if (voice.newPhrase) { talkLook.x = rnd(-0.16, 0.16); talkLook.y = rnd(-0.02, 0.1); if (Math.random() < 0.5) blinkNow(false); }
    if (voice.endPhrase && !reduced && Math.random() < 0.5) S.pitch.v += 1.0;
    look.x = talkLook.x; look.y = talkLook.y;
  }

  function actDone() {
    const t = stateT;
    if (reduced) {
      expr("happy", env(t, 0.1, 0.35, 2.2, 2.7));
    } else if (t < 0.3) {
      B.sq = mix(1, 0.8, sstep(0, 0.24, t)); // the anticipation crouch
      T.sL = T.sR = 1.1; T.mW = 0.035; T.mO = 0.018; T.mB = 0;
      look.x = 0; look.y = 0.25;
    } else {
      if (!doneFlags.launched) { doneFlags.launched = true; launch(4.9); }
      expr("happy", env(t, 0.3, 0.42, 2.3, 2.8));
      B.sq += 0.15 * clamp(hopY / 0.75, 0, 1); // a stretch at the top
      B.roll += 0.08 * Math.sin((t - 0.3) * 7) * clamp(hopY / 0.5, 0, 1);
      if (!doneFlags.sparked && hopV < 1.5) { doneFlags.sparked = true; burst(S.x.x, 0.95 + hopY); }
    }
    // Back to whatever the app wants: at once after the hop has landed if it has something to do, else after the smile.
    if (t > 3.0 || (goal !== "resting" && t > 1.7)) setState(goal, job);
  }
  const ACT: Record<Acting, (dt: number) => void> = { resting: actResting, listening: actListening, thinking: actThinking, working: actWorking, speaking: actSpeaking, done: actDone };

  // ------------------------------------------------------------------ one step of acting: decide every target
  function act(dt: number) {
    for (const key of faceKeys) T[key] = NEUTRAL[key];
    B.yaw = 0; B.roll = 0; B.pitch = 0; B.x = 0; B.z = 0; B.sq = 1;
    look.x = 0; look.y = 0;
    breathAmp = 1; ringOn = 0; bubbleWant = 0;
    if (still) breathAmp = 0;
    else ACT[state](dt);

    // reactions to touch sit on top of whatever it is doing
    if (react.on) {
      react.t += dt;
      expr("surprised", 1 - sstep(0.26, 0.42, react.t));
      expr("happy", env(react.t, 0.3, 0.46, 1.5, 1.95));
      if (react.t > 2) react.on = false;
    }
    const stroking = press.active && press.turns >= 2 && time - press.lastTurn < 1.3 && time - press.lastMove < 0.5;
    strokeAmt += ((stroking ? 1 : 0) - strokeAmt) * (1 - Math.exp(-(stroking ? 9 : 3.5) * dt));
    if (strokeAmt > 0.01) {
      expr("happy", strokeAmt);
      B.roll += -0.12 * press.fx * strokeAmt; // it leans into the hand
      B.sq -= 0.04 * strokeAmt;
    }
    if (press.active && !press.dragging) { T.sL += 0.07; T.sR += 0.07; }
    if (!press.active) S.dent.t = react.on && react.t < 0.12 ? 0.2 : 0; // the dent lingers a moment, then pops back
    B.yaw += dragYaw * (1 - 0.7 * strokeAmt);
    B.pitch += dragPitch;

    // it watches the finger or the mouse
    const watching = !still && (press.active || time - pointer.seen < 2.4);
    pointer.weight += ((watching ? 1 : 0) - pointer.weight) * (1 - Math.exp(-(watching ? 14 : 4) * dt));
    if (pointer.weight > 0.01) {
      const pw = pointer.weight * (state === "resting" ? (idle.i >= 0 ? 0.35 : 1) : 0.45);
      look.x = mix(look.x, pointer.x, pw);
      look.y = mix(look.y, pointer.y, pw);
    }

    // blinks at uneven intervals
    blink.t += dt;
    if (!still) {
      blink.next -= dt;
      if (blink.next <= 0) {
        blinkNow(false);
        blink.next = rnd(1.6, 5.6);
        blink.queue = Math.random() < 0.18 ? 1 : 0;
      }
      if (blink.queue && blink.t > blink.close + blink.hold + blink.open + 0.05) { blink.queue = 0; blinkNow(false); }
    }

    // breathing
    B.sq += 0.012 * breathAmp * Math.sin(time * 1.6);
    U.uBodyA.value.z = 0.011 * breathAmp * Math.sin(time * 1.6 + 0.9);

    // the eyes lead; the body follows a beat later
    S.gx.t = look.x; S.gy.t = look.y;
    S.bx.t = look.x; S.by.t = look.y;
    B.yaw += S.bx.x * 0.24;
    B.pitch += -S.by.x * 0.07;
    B.roll += -S.bx.x * 0.03;
    const lag = 1 - Math.exp(-dt / 0.085);
    Bd.yaw += (B.yaw - Bd.yaw) * lag; Bd.roll += (B.roll - Bd.roll) * lag; Bd.pitch += (B.pitch - Bd.pitch) * lag;
    Bd.x += (B.x - Bd.x) * lag; Bd.z += (B.z - Bd.z) * lag; Bd.sq += (B.sq - Bd.sq) * lag;
    S.yaw.t = Bd.yaw; S.roll.t = Bd.roll; S.pitch.t = Bd.pitch; S.x.t = Bd.x; S.z.t = Bd.z;
    S.sq.t = Bd.sq;
    for (const key of faceKeys) F[key].t = T[key];

    // floor rings, bubble
    ringLevel += (ringOn - ringLevel) * (1 - Math.exp(-5 * dt));
    if (bubbleWant) { // in: small circle, bigger circle, bubble
      bubbleOut = 0;
      S.b1.t = stateT > 0.1 ? 1 : 0;
      S.b2.t = stateT > 0.2 ? 1 : 0;
      S.b3.t = stateT > 0.3 ? 1 : 0;
    } else { // out: a little swell, then the same in reverse
      if (bubbleOut === 0 && S.b3.x > 0.5 && !reduced) S.b3.v += 2.4;
      bubbleOut += dt;
      S.b3.t = 0;
      if (bubbleOut > 0.09) S.b2.t = 0;
      if (bubbleOut > 0.17) S.b1.t = 0;
    }
    if (bubbleWant && bubbleContent !== bubbleTo) { bubbleFrom = bubbleTo; bubbleTo = bubbleContent; bubbleMix = 0; }
    bubbleMix = Math.min(1, bubbleMix + dt / 0.22);
    bubbleT += dt;
  }

  // ------------------------------------------------------------------ physics: springs with fixed small steps, jelly follow-through, hops
  function simulate(dt: number) {
    const n = Math.max(1, Math.ceil(dt * 120 - 0.001));
    const h = dt / n;
    const jelly = reduced ? 0 : 1;
    for (let step = 0; step < n; step++) {
      const vx = S.x.v, vz = S.z.v, vr = S.roll.v, vp = S.pitch.v, vy = S.yaw.v;
      for (const s of bodySprings) stepSpring(s, h);
      for (const s of faceSprings) stepSpring(s, h);
      // the top of the body lags behind whatever the base does
      S.shx.v += (-(S.x.v - vx) * 0.9 + (S.roll.v - vr) * H * 0.42) * jelly;
      S.shz.v += (-(S.z.v - vz) * 0.9 - (S.pitch.v - vp) * H * 0.42) * jelly;
      S.twist.v += -(S.yaw.v - vy) * 0.55 * jelly;
      if (airborne) {
        hopV -= GRAVITY * h;
        hopY += hopV * h;
        if (hopY <= 0) {
          const impact = -hopV;
          hopY = 0;
          S.sq.v -= impact * 0.5; // landing squash, then the jelly rings
          S.shx.v += impact * rnd(-0.08, 0.08);
          if (impact > 2.2) hopV = impact * 0.24;
          else { hopV = 0; airborne = false; }
        }
      }
    }
    for (const s of [S.b1, S.b2, S.b3]) if (s.t === 0 && s.x < 0) { s.x = 0; s.v = 0; } // a popped bubble stays popped
    if (S.sq.x < 0.55) { S.sq.x = 0.55; S.sq.v = 0; }
    if (S.sq.x > 1.5) { S.sq.x = 1.5; S.sq.v = 0; }
  }

  // The same bending as the body's shader, for points the scene needs to follow (the bubble's anchor).
  function deformPoint(p: THREE.Vector3) {
    const hn = clamp(p.y / H, 0, 1), sy = S.sq.x, sxz = 1 / Math.sqrt(Math.max(sy, 0.2));
    const bulge = 1 + (sxz - 1) * (1.3 - 0.6 * hn);
    p.x *= bulge; p.z *= bulge; p.y *= sy;
    let a = S.twist.x * hn, c = Math.cos(a), s = Math.sin(a), x = p.x, y: number, z = p.z;
    p.x = c * x + s * z; p.z = -s * x + c * z;
    const w = sstep(0, 0.75, hn), py = 0.35 * H * sy;
    a = S.roll.x * w; c = Math.cos(a); s = Math.sin(a); x = p.x; y = p.y - py;
    p.x = c * x - s * y; p.y = s * x + c * y + py;
    a = S.pitch.x * w; c = Math.cos(a); s = Math.sin(a); y = p.y - py; z = p.z;
    p.y = c * y - s * z + py; p.z = s * y + c * z;
    p.x += S.shx.x * hn * hn; p.z += S.shz.x * hn * hn;
    return p;
  }

  // ------------------------------------------------------------------ write everything to the picture
  let viewW = 1, viewH = 1, viewHalfW = 2.2, viewHalfH = 2.6, viewTop = 4.4;
  const faceN = new THREE.Vector3();
  const tmp = new THREE.Vector3(), tmp2 = new THREE.Vector3();
  let anySpark = false;

  function present(dt: number) {
    const gx = S.gx.x, gy = S.gy.x;
    const ox = (gx - 0.5 * S.bx.x) * 0.09;
    const oy = (gy - 0.5 * S.by.x) * (gy < 0 ? 0.085 : 0.066);
    const blinkAmt = blinkValue();
    for (let side = -1; side <= 1; side += 2) {
      const at = side < 0 ? 0 : 3;
      const scale = side < 0 ? F.sL.x : F.sR.x;
      const arc = clamp(side < 0 ? F.arcL.x : F.arcR.x, 0, 1);
      const near = 1 - 0.1 * Math.max(0, side * gx); // the eye it looks past narrows a little
      eyes[at].set(side * EYE_X + ox, EYE_Y + oy + F.eyeDY.x, EYE_W * scale * F.wide.x * near, EYE_H * scale * (side < 0 ? F.tallL.x : F.tallR.x));
      eyes[at + 1].set(clamp(side < 0 ? F.topL.x : F.topR.x, 0, 1), clamp(side < 0 ? F.botL.x : F.botR.x, 0, 1), F.tilt.x, arc);
      eyes[at + 2].set(clamp(Math.max(blinkAmt, F.shut.x), 0, 1) * (1 - arc), Math.max(0.3, F.glint.x), 0, 0);
    }
    U.uMouth.value.set(F.mX.x + ox * 0.9, MOUTH_Y + F.mY.x + oy * 0.9, Math.max(0.012, F.mW.x), Math.max(0, F.mO.x));
    U.uMouth2.value.set(F.mB.x, clamp(F.mShow.x, 0, 1), clamp(F.tongue.x, 0, 1), 0);
    U.uCheek.value.set(ox * 0.7, 0.63 + oy * 0.7, 0.6, clamp(F.blush.x, 0, 1));
    U.uFaceFx.value.set(F.bright.x, 0, -gx * 0.011, -gy * 0.011);
    U.uBodyA.value.x = S.sq.x;
    U.uBodyA.value.y = S.twist.x;
    U.uBodyB.value.set(S.roll.x, S.pitch.x, S.shx.x, S.shz.x);
    U.uDentA.value.w = S.dent.x;

    pebble.position.set(S.x.x, hopY + 0.004, S.z.x);
    pebble.rotation.y = S.yaw.x;
    pebble.updateMatrixWorld(true);

    floorU.uBody.value.set(S.x.x, S.z.x, hopY, 1 / Math.sqrt(Math.max(0.3, S.sq.x)));
    floorU.uRing.value.set((time * 0.42) % 1, (time * 0.42 + 0.5) % 1, ringLevel * ringGain, clamp(viewHalfW * 0.93, 1.5, 2.45));

    // where the face is in the picture (for looking at things)
    tmp.set(0, EYE_Y, 0.8);
    pebble.localToWorld(tmp).project(camera);
    faceN.copy(tmp);

    // thought bubble: sprung to a point above the head, so it trails the body
    const showing = S.b1.x > 0.004 || S.b2.x > 0.004 || S.b3.x > 0.004 || !!bubbleWant;
    tmp.set(0.4, H - 0.02, 0);
    deformPoint(tmp);
    pebble.localToWorld(tmp);
    const bx = Math.min(tmp.x + 0.4, viewHalfW - 0.8);
    const by = Math.min(tmp.y + 1.02, viewTop - 0.62);
    if (!bubble.visible) { S.bubX.x = bx; S.bubY.x = by; S.bubX.v = S.bubY.v = 0; }
    S.bubX.t = bx; S.bubY.t = by;
    bubble.visible = showing;
    if (showing) {
      const bob = reduced ? 0 : 0.028 * Math.sin(time * 1.3);
      bubble.position.set(S.bubX.x, S.bubY.x + bob, -0.3);
      bubble.quaternion.copy(camera.quaternion);
      bubbleU.uTail.value.set(tmp.x - S.bubX.x, tmp.y - (S.bubY.x + bob));
      bubbleU.uS.value.set(Math.max(0, S.b1.x), Math.max(0, S.b2.x), Math.max(0, S.b3.x));
      bubbleU.uIcon.value.set(bubbleFrom, bubbleTo, sstep(0, 1, bubbleMix));
      bubbleU.uT.value.set(bubbleT, jobT);
    }

    // sparkles
    anySpark = false;
    for (let i = 0; i < SPARKS; i++) {
      const s = sparks[i];
      const age = time - s.born;
      if (age <= 0 || age >= s.life) { sparkBatch.place(i, 0, -50, 0, 0, 0, 0, 0); continue; }
      anySpark = true;
      const u = age / s.life;
      const pop = age < 0.16 ? 1.25 * sstep(0, 1, age / 0.16) : 1 + 0.25 * Math.exp(-(age - 0.16) * 14);
      sparkBatch.place(i, s.x + s.vx * age, s.y + s.vy * age - 0.25 * age * age, 0.9, s.size * pop * (1 - 0.5 * sstep(0.5, 1, u)), 1 - sstep(0.45, 1, u), s.rot + s.spin * age, s.seed);
    }
    if (anySpark || sparkBatch.mesh.visible) sparkBatch.flush();
    sparkBatch.mesh.visible = anySpark;

    // far specks of light, drifting
    for (let i = 0; i < SPECKS; i++) {
      const s = specks[i];
      s.y += s.vy * dt;
      s.x += (s.vx + 0.05 * Math.sin(time * s.swaySpeed + s.sway)) * dt;
      if (s.y > 7.2) { s.y = 0.2; s.x = rnd(-4.2, 4.2); }
      const fadeY = sstep(0.2, 1.4, s.y) * (1 - sstep(5.6, 7.2, s.y));
      speckBatch.place(i, s.x, s.y, s.z, s.size, s.alpha * fadeY * (0.8 + 0.2 * Math.sin(time * 0.7 + s.sway)), 0, s.seed);
      tmp2.set(s.x, s.y, s.z).project(camera);
      s.wx = (tmp2.x - faceN.x) * viewHalfW / 1.5;
      s.wy = (tmp2.y - faceN.y) * viewHalfH / 1.5;
    }
    speckBatch.flush();
  }

  // ------------------------------------------------------------------ framing: the body fills the box it is given
  function frame(f: Frame) {
    viewW = Math.max(1, f.w);
    viewH = Math.max(1, f.h);
    renderer.setPixelRatio(f.ratio);
    renderer.setSize(viewW, viewH, false);
    floorU.uRes.value.set(viewW * f.ratio, viewH * f.ratio);
    // q: page pixels for a slope of one. The body's box as seen (seen) is made as big, in area, as the box asked for.
    const q = Math.sqrt((f.bodyW * f.bodyH) / ((seen.x1 - seen.x0) * (seen.y1 - seen.y0)));
    const tan = viewH / 2 / q;
    camera.fov = (2 * Math.atan(tan) * 180) / PI;
    camera.aspect = viewW / viewH;
    const ox = f.cx - (viewW / 2 + ((seen.x0 + seen.x1) / 2) * q);
    const oy = f.cy - (viewH / 2 - ((seen.y0 + seen.y1) / 2) * q);
    camera.setViewOffset(viewW, viewH, -ox, -oy, viewW, viewH);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);
    const ppu = q / CAM_DIST; // page pixels for one of the scene's units, at the character
    viewHalfW = viewW / 2 / ppu;
    viewHalfH = viewH / 2 / ppu;
    tmp.copy(keyLight.position).normalize().transformDirection(camera.matrixWorldInverse);
    U.uKeyDirV.value.copy(tmp);
    U.uRimDirV.value.copy(RIM_DIR).transformDirection(camera.matrixWorldInverse);
    // how high the picture reaches where the bubble floats, so the bubble and the sparkles stay inside it
    tmp.set(0, 1, 0.5).unproject(camera).sub(camera.position);
    viewTop = camera.position.y + (tmp.y * (-0.3 - camera.position.z)) / tmp.z;
  }

  // ------------------------------------------------------------------ touch
  const inverse = new THREE.Matrix4();
  const rayO = new THREE.Vector3(), rayD = new THREE.Vector3(), hit = new THREE.Vector3();
  const dentPoint = new THREE.Vector3(), dentNormal = new THREE.Vector3();
  /** Where a point of the picture (-1..1 each way, up is positive) meets the body, taken as a rounded lump. */
  function hitBody(nx: number, ny: number) {
    rayO.copy(camera.position);
    rayD.set(nx, ny, 0.5).unproject(camera).sub(rayO).normalize();
    inverse.copy(pebble.matrixWorld).invert();
    rayO.applyMatrix4(inverse);
    rayD.transformDirection(inverse);
    const cy = 0.88 * S.sq.x;
    const ox = rayO.x / 1.14, oy = (rayO.y - cy) / (0.93 * S.sq.x), oz = rayO.z / 0.95;
    const dx = rayD.x / 1.14, dy = rayD.y / (0.93 * S.sq.x), dz = rayD.z / 0.95;
    const a = dx * dx + dy * dy + dz * dz, b = 2 * (ox * dx + oy * dy + oz * dz), c = ox * ox + oy * oy + oz * oz - 1;
    const disc = b * b - 4 * a * c;
    if (disc < 0) return false;
    const t = (-b - Math.sqrt(disc)) / (2 * a);
    hit.set(ox + dx * t, oy + dy * t, oz + dz * t).normalize();
    return true;
  }
  function setDentAtHit() {
    shapeNormalAt(hit.x, hit.y, hit.z, dentPoint, dentNormal);
    U.uDentA.value.set(dentPoint.x, dentPoint.y, dentPoint.z, S.dent.x);
    U.uDentB.value.set(-dentNormal.x, -dentNormal.y, -dentNormal.z, 0.42);
  }

  function tick(dt: number) {
    time += dt;
    stateT += dt;
    if (state === "working") jobT += dt;
    act(dt);
    simulate(dt);
  }
  function step(dt: number) {
    dt = clamp(dt, 0.001, 0.1); // a pause must not explode the springs
    tick(dt);
    present(dt);
    if (!restful()) lastBusy = time;
  }
  /** Nothing is happening but breathing, blinking and a wandering eye. */
  function restful() {
    return state === "resting" && idle.i < 0 && !react.on && !press.active && pointer.weight < 0.02 && strokeAmt < 0.02 && !airborne && !anySpark && !bubble.visible && Math.abs(S.sq.v) < 0.25 && Math.abs(S.shx.v) < 0.25;
  }

  frame({ w: 300, h: 460, ratio: 1, cx: 150, cy: 280, bodyW: 200, bodyH: 180 });
  present(1 / 60);

  return {
    /** What the app is doing now. */
    act(doing: Doing) {
      still = doing.still;
      goal = doing.acting;
      const nextJob = doing.acting === "working" ? Math.max(0, doing.picture - 1) : job;
      if (state === "done" && !still && !reduced && stateT < 1.7) { job = nextJob; return; } // let the hop land first
      setState(still ? "resting" : goal, nextJob);
    },
    /** The hop and sparkles of a finished job, once. */
    celebrate() {
      if (!still) setState("done");
    },
    /** A small hop to say "over here". */
    hop() {
      if (still || reduced || state !== "resting" || airborne) return;
      startIdle(1);
    },
    colours(base: string, tint: string) {
      colours = paletteFor(base, tint);
      applyColours();
      light(colours.bounce, studioU.uBounce.value);
      lightStudio();
    },
    theme(nowDark: boolean) {
      dark = nowDark;
      applyTheme();
    },
    reduced(on: boolean) {
      reduced = on;
      // With motion reduced there is no hop to land before showing fresh work.
      if (on && state === "done" && goal !== "resting") setState(goal, job);
    },
    /** The size of the voice's real sound right now (nought when there is none to hear). */
    level(v: number) {
      liveLevel = v;
      if (v > 0.01) levelSeen = time;
    },
    /** Where a finger or the mouse is, from the middle of the character: -1..1 each way, down is positive. */
    look(x: number, y: number) {
      pointer.x = clamp(x * 2.8, -1, 1);
      pointer.y = clamp(-y * 2.6, -1, 1);
      pointer.seen = time;
    },
    /** A finger came down at this point of the picture. False when it missed the body. */
    touchStart(nx: number, ny: number) {
      if (still || press.active || !hitBody(nx, ny)) return false;
      press.active = true;
      press.t0 = time; press.moved = 0; press.ox = 0; press.oy = 0; press.dir = 0; press.turns = 0; press.lastTurn = -9; press.lastMove = time; press.vx = 0;
      press.dragging = false;
      press.fx = clamp(hit.x * 1.3, -1, 1);
      setDentAtHit();
      S.dent.t = 0.15;
      idle.i = -1;
      idle.wait = Math.max(idle.wait, 5);
      return true;
    },
    /** The finger moved to this point, by this many page pixels. */
    touchMove(nx: number, ny: number, dx: number, dy: number) {
      if (!press.active) return;
      press.ox += dx; press.oy += dy;
      press.moved += Math.abs(dx) + Math.abs(dy);
      press.vx = mix(press.vx, dx, 0.5);
      if (Math.abs(dx) > 1.2) {
        const dir = dx > 0 ? 1 : -1;
        if (press.dir !== 0 && dir !== press.dir) { press.turns++; press.lastTurn = time; }
        press.dir = dir;
      }
      press.lastMove = time;
      if (press.moved > 10) {
        press.dragging = true;
        S.dent.t = 0.07;
        dragYaw = clamp((press.ox / viewW) * 3.4, -1.15, 1.15);
        dragPitch = clamp((press.oy / (viewW * 2.17)) * 1.7, -0.3, 0.34);
      }
      if (hitBody(nx, ny)) { // the dimple follows the finger
        press.fx = clamp(hit.x * 1.3, -1, 1);
        setDentAtHit();
      }
    },
    /** How many times the stroke has changed direction (a stroke goes to and fro; a swipe does not). */
    get turns() {
      return press.turns;
    },
    /** The finger lifted. tap: a poke. let-go: it springs back, and a flick sets it wobbling. yield: the page took the
     *  gesture, so it lets go quietly. */
    touchEnd(how: "tap" | "let-go" | "yield") {
      if (!press.active) return;
      press.active = false;
      S.dent.t = 0;
      if (how === "tap") {
        react.on = true;
        react.t = 0;
        if (!reduced) {
          S.dent.x = Math.max(S.dent.x, 0.13);
          S.sq.v -= 2.3;
          S.shx.v += -press.fx * 3.4;
          S.shz.v += -2.4;
        }
      } else if (how === "let-go" && press.dragging && !reduced) {
        const flick = clamp(press.vx / 14, -2.5, 2.5);
        S.twist.v += flick * 1.6;
        S.shx.v += flick * 1.4;
        S.sq.v -= Math.abs(flick) * 0.6;
      }
      dragYaw = 0;
      dragPitch = 0;
    },
    frame,
    step,
    /** Run the acting on without drawing, so the first picture shows it settled into what it is doing. */
    settle(seconds: number) {
      for (let left = seconds; left > 1e-6; left -= 1 / 60) step(Math.min(1 / 60, left));
    },
    /** It has just come on: no antics of its own for the first few seconds. */
    arrive() {
      idle.i = -1;
      idle.wait = rnd(4.5, 7.5);
    },
    draw() {
      renderer.render(scene, camera);
    },
    /** True when it has been doing nothing much for a moment: fewer pictures a second will do. */
    calm() {
      return restful() && time - lastBusy > 0.7;
    },
    /** Build every program now, without holding up the page where the browser can, so nothing catches later. */
    async warm() {
      const hidden = [bubble, sparkBatch.mesh].filter(m => !m.visible);
      for (const m of hidden) m.visible = true;
      try {
        await renderer.compileAsync(scene, camera);
      } finally {
        for (const m of hidden) m.visible = false;
        present(1 / 60);
      }
    },
    /** For the checks: what it is doing. */
    info() {
      return { acting: state, wanted: goal, still, job, picture: bubbleWant ? bubbleContent : -1, bubble: Math.max(0, S.b3.x), hop: hopY, sparks: anySpark, level: voice.loud, time };
    },
    dispose() {
      studioTarget?.dispose();
      disposeAll();
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}
