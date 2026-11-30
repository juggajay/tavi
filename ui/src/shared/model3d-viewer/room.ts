import * as THREE from "three";
import { buildModel } from "../../../../src/shared/model3d/build.js";
import type { ModelPayload } from "../../../../src/shared/protocol.js";

export const supportsRoom = (nav: Pick<Navigator, "userAgent" | "maxTouchPoints"> = navigator) => /iPhone|iPad|iPod/.test(nav.userAgent) || (/Macintosh/.test(nav.userAgent) && nav.maxTouchPoints > 1);
const colours: Record<string, number> = { pine: 0xe3c48f, hardwood: 0xb07250, oak: 0xcba779, walnut: 0x6f4b33, ply: 0xddc79f, mdf: 0xb08a60, steel: 0xa9afb5, concrete: 0xa3a19b, plain: 0xd9d5cd };
export async function roomFile(payload: ModelPayload): Promise<Blob> {
  const built = buildModel(payload, { mesh: true }), root = new THREE.Group();
  const centreX = (built.bbox.min[0] + built.bbox.max[0]) / 2, centreY = (built.bbox.min[1] + built.bbox.max[1]) / 2;
  const dispose: { dispose(): void }[] = [];
  try {
    for (const p of built.parts) {
      if (!p.mesh) continue;
      const positions = new Float32Array(p.mesh.positions.length), normals = new Float32Array(p.mesh.normals.length);
      for (let n = 0; n < positions.length; n += 3) {
        positions[n] = (p.mesh.positions[n] - centreX) / 1000;
        positions[n + 1] = (p.mesh.positions[n + 2] - built.bbox.min[2]) / 1000;
        positions[n + 2] = -(p.mesh.positions[n + 1] - centreY) / 1000;
        normals[n] = p.mesh.normals[n]; normals[n + 1] = p.mesh.normals[n + 2]; normals[n + 2] = -p.mesh.normals[n + 1];
      }
      const geometry = new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(positions, 3)).setAttribute("normal", new THREE.BufferAttribute(normals, 3));
      const material = new THREE.MeshStandardMaterial({ color: colours[p.material], roughness: 0.7, metalness: p.material === "steel" ? 0.3 : 0 });
      const mesh = new THREE.Mesh(geometry, material); mesh.name = p.id; root.add(mesh);
      dispose.push(geometry, material);
    }
    root.updateMatrixWorld(true);
    const { USDZExporter } = await import("three/addons/exporters/USDZExporter.js");
    const out = await new USDZExporter().parseAsync(root, { quickLookCompatible: true });
    return new Blob([out], { type: "model/vnd.usdz+zip" });
  } finally { for (const d of dispose) d.dispose(); }
}
