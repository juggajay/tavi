import * as THREE from "three";
import { buildModel, buildPart } from "../../../../src/shared/model3d/build.js";
import type { ModelPart, ModelPayload } from "../../../../src/shared/protocol.js";

export const supportsRoom = (nav: Pick<Navigator, "userAgent" | "maxTouchPoints"> = navigator) => /iPhone|iPad|iPod/.test(nav.userAgent) || (/Macintosh/.test(nav.userAgent) && nav.maxTouchPoints > 1);
const colours: Record<string, number> = { pine: 0xe3c48f, hardwood: 0xb07250, oak: 0xcba779, walnut: 0x6f4b33, ply: 0xddc79f, mdf: 0xb08a60, steel: 0xa9afb5, concrete: 0xa3a19b, plain: 0xd9d5cd };
const OUTLINE = 0xfff0a0;
/** A base's outline on the floor: a strip 30 mm wide and 2 mm high just inside each edge, so it lines up with the real one. */
function outline([length, width]: number[]): ModelPart[] {
  const w = Math.min(30, length / 4, width / 4);
  const strip = (n: number, size: [number, number, number], at: [number, number, number]): ModelPart => ({ id: `outline-${n}`, name: "Outline", material: "plain", stock: { type: "box", size, at } });
  return [strip(1, [length, w, 2], [0, 0, 0]), strip(2, [length, w, 2], [0, width - w, 0]), strip(3, [w, width - 2 * w, 2], [0, w, 0]), strip(4, [w, width - 2 * w, 2], [length - w, w, 0])];
}
export async function roomFile(payload: ModelPayload): Promise<Blob> {
  // An arrangement on a base goes down on the real floor: the slab is left out, its outline is drawn on the floor to
  // line up with the real edges, and the floor is the base's top. Anything else stands on its lowest point.
  const base = payload.arrangement?.base;
  const built = buildModel(payload, { mesh: true }), root = new THREE.Group();
  const centreX = (built.bbox.min[0] + built.bbox.max[0]) / 2, centreY = (built.bbox.min[1] + built.bbox.max[1]) / 2, floor = base ? 0 : built.bbox.min[2];
  const lines = base ? outline(base.size).map((p) => buildPart(p, { mesh: true })) : [];
  const dispose: { dispose(): void }[] = [];
  try {
    for (const p of [...built.parts.filter((p) => p.id !== base?.part), ...lines]) {
      if (!p.mesh) continue;
      const positions = new Float32Array(p.mesh.positions.length), normals = new Float32Array(p.mesh.normals.length);
      for (let n = 0; n < positions.length; n += 3) {
        positions[n] = (p.mesh.positions[n] - centreX) / 1000;
        positions[n + 1] = (p.mesh.positions[n + 2] - floor) / 1000;
        positions[n + 2] = -(p.mesh.positions[n + 1] - centreY) / 1000;
        normals[n] = p.mesh.normals[n]; normals[n + 1] = p.mesh.normals[n + 2]; normals[n + 2] = -p.mesh.normals[n + 1];
      }
      const geometry = new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(positions, 3)).setAttribute("normal", new THREE.BufferAttribute(normals, 3));
      const line = lines.includes(p);
      const material = new THREE.MeshStandardMaterial({ color: line ? OUTLINE : colours[p.material], roughness: line ? 0.5 : 0.7, metalness: p.material === "steel" ? 0.3 : 0 });
      const mesh = new THREE.Mesh(geometry, material); mesh.name = line ? "Outline" : p.id; root.add(mesh);
      dispose.push(geometry, material);
    }
    root.updateMatrixWorld(true);
    const { USDZExporter } = await import("three/addons/exporters/USDZExporter.js");
    const out = await new USDZExporter().parseAsync(root, { quickLookCompatible: true });
    return new Blob([out], { type: "model/vnd.usdz+zip" });
  } finally { for (const d of dispose) d.dispose(); }
}
