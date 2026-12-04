import type { ModelPayload } from "../../src/shared/protocol.js";
export const cabinet: ModelPayload = { parts: [
  ...[0, 1, 2, 3].map(n => ({ id: `rail-${n}`, name: `Rail ${n + 1}`, material: "pine" as const, stock: { type: "box" as const, size: [800, 90, 18] as [number, number, number] }, at: [0, n * 100, 0] as [number, number, number], apart: [0, n * 40, 50] as [number, number, number], grain: "x" as const })),
  { id: "side", name: "Shaped side", material: "ply", stock: { type: "box", size: [900, 400, 18] }, cuts: [{ type: "box", size: [50, 50, 18], at: [0, 0, 0] }], at: [0, 0, 100], apart: [0, 0, 250], grain: "x" },
] };
