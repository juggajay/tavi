import * as THREE from "three";
import { buildModel, buildPart } from "../../../../src/shared/model3d/build.js";
import type { ModelPart, ModelPayload } from "../../../../src/shared/protocol.js";

export const supportsRoom = (nav: Pick<Navigator, "userAgent" | "maxTouchPoints"> = navigator) => /iPhone|iPad|iPod/.test(nav.userAgent) || (/Macintosh/.test(nav.userAgent) && nav.maxTouchPoints > 1);
const colours: Record<string, number> = { pine: 0xe3c48f, hardwood: 0xb07250, oak: 0xcba779, walnut: 0x6f4b33, ply: 0xddc79f, mdf: 0xb08a60, steel: 0xa9afb5, concrete: 0xa3a19b, plain: 0xd9d5cd };
const OUTLINE = 0xfff0a0, HANDLE = 0xff7a1a;
/** Offered beside the full-size view when a model is this long or longer: the same thing small enough to walk around. */
export const SMALL_FROM = 2500, SMALL_SCALE = 1 / 20, SIGHT = 1000;
export const longest = (payload: ModelPayload) => { const b = buildModel(payload).bbox; return Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]); };
/** A base's outline on the floor: a strip 30 mm wide and 2 mm high just inside each edge, so it lines up with the real one. */
function outline([length, width]: number[]): ModelPart[] {
  const w = Math.min(30, length / 4, width / 4);
  const strip = (n: number, size: [number, number, number], at: [number, number, number]): ModelPart => ({ id: `outline-${n}`, name: "Outline", material: "plain", stock: { type: "box", size, at } });
  return [strip(1, [length, w, 2], [0, 0, 0]), strip(2, [length, w, 2], [0, width - w, 0]), strip(3, [w, width - 2 * w, 2], [0, w, 0]), strip(4, [w, width - 2 * w, 2], [length - w, w, 0])];
}
/** Each edge of the base carried on past its corners, a thin strip a metre long, so an edge can be sighted along the
 *  real one from a distance and each corner is a cross on the floor. The two at the first corner are the handle's. */
function sights([length, width]: number[]): ModelPart[] {
  const w = 20, s = SIGHT;
  const strip = (id: string, size: [number, number, number], at: [number, number, number]): ModelPart => ({ id, name: "Sight", material: "plain", stock: { type: "box", size, at } });
  return [
    strip("handle-1", [s, w, 2], [-s, 0, 0]), strip("handle-2", [w, s, 2], [0, -s, 0]),
    strip("sight-1", [s, w, 2], [length, 0, 0]), strip("sight-2", [w, s, 2], [length - w, -s, 0]),
    strip("sight-3", [s, w, 2], [-s, width - w, 0]), strip("sight-4", [w, s, 2], [0, width, 0]),
    strip("sight-5", [s, w, 2], [length, width - w, 0]), strip("sight-6", [w, s, 2], [length - w, width, 0]),
  ];
}
/** small: the whole thing at 1:20 with its slab, to walk around on a floor or a table. */
export async function roomFile(payload: ModelPayload, opts: { small?: boolean } = {}): Promise<Blob> {
  // An arrangement on a base goes down on the real floor: the slab is left out, its outline is drawn on the floor to
  // line up with the real edges, and the floor is the base's top. Anything else stands on its lowest point.
  // At full size on a base the handle is the base's first corner (where its two orange strips cross), so the file's
  // own zero point is a real corner; everything else is held by its middle.
  const base = opts.small ? undefined : payload.arrangement?.base, k = opts.small ? SMALL_SCALE : 1;
  const built = buildModel(payload, { mesh: true }), root = new THREE.Group();
  const centreX = base ? 0 : (built.bbox.min[0] + built.bbox.max[0]) / 2, centreY = base ? 0 : (built.bbox.min[1] + built.bbox.max[1]) / 2, floor = base ? 0 : built.bbox.min[2];
  const lines = base ? [...outline(base.size), ...sights(base.size)].map((p) => buildPart(p, { mesh: true })) : [];
  const dispose: { dispose(): void }[] = [];
  try {
    for (const p of [...built.parts.filter((p) => p.id !== base?.part), ...lines]) {
      if (!p.mesh) continue;
      const positions = new Float32Array(p.mesh.positions.length), normals = new Float32Array(p.mesh.normals.length);
      for (let n = 0; n < positions.length; n += 3) {
        positions[n] = ((p.mesh.positions[n] - centreX) / 1000) * k;
        positions[n + 1] = ((p.mesh.positions[n + 2] - floor) / 1000) * k;
        positions[n + 2] = (-(p.mesh.positions[n + 1] - centreY) / 1000) * k;
        normals[n] = p.mesh.normals[n]; normals[n + 1] = p.mesh.normals[n + 2]; normals[n + 2] = -p.mesh.normals[n + 1];
      }
      const geometry = new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(positions, 3)).setAttribute("normal", new THREE.BufferAttribute(normals, 3));
      const line = lines.includes(p);
      const handle = line && p.id.startsWith("handle");
      const material = new THREE.MeshStandardMaterial({ color: handle ? HANDLE : line ? OUTLINE : colours[p.material], roughness: line ? 0.5 : 0.7, metalness: p.material === "steel" ? 0.3 : 0 });
      const mesh = new THREE.Mesh(geometry, material); mesh.name = handle ? "Handle" : line ? (p.id.startsWith("sight") ? "Sight" : "Outline") : p.id; root.add(mesh);
      dispose.push(geometry, material);
    }
    root.updateMatrixWorld(true);
    const { USDZExporter } = await import("three/addons/exporters/USDZExporter.js");
    const out = await new USDZExporter().parseAsync(root, { quickLookCompatible: true });
    return new Blob([out], { type: "model/vnd.usdz+zip" });
  } finally { for (const d of dispose) d.dispose(); }
}
