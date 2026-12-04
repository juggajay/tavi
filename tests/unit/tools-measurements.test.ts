import "../isolate.js";
import assert from "node:assert/strict";
import test from "node:test";
import { inMm, imperialFigures } from "../../src/shared/calc/units.js";
import { quantityCalc } from "../../src/shared/calc/quantity.js";

await test("quoted feet and inches are consumed as one length", () => {
  for (const figure of [`3' 6"`, "3′ 6″", "3’ 6”", "3 ft. 6 in.", `3'6"`]) {
    const phrase = `Cut the rail ${figure} long.`;
    assert.equal(inMm(phrase)?.mm, 1066.8, figure);
    assert.deepEqual(imperialFigures(phrase).map(c => c.mm), [1066.8], figure);
  }
  assert.equal(inMm("3′")?.mm, 914.4);
  assert.equal(inMm(`1' 1 1/2"`)?.mm, 342.9);
  assert.equal(inMm("Meet at 3 in the morning"), null);
  assert.deepEqual(imperialFigures(`Rails 3' 6" and 2' 4".`).map(c => c.mm), [1066.8, 711.2]);
});

await test("deck rows cover the width with gaps only between boards", () => {
  for (const [width, gap, expected] of [[1000, 10, 11], [990, 10, 10], [990.01, 10, 11], [90, 10, 1], [91, 10, 2], [1000, 0, 12]]) {
    const r = quantityCalc({ kind: "decking", length_mm: 4800, width_mm: width, board_mm: 90, gap_mm: gap, waste_pct: 0 });
    const rows = Number(r.answer.rows);
    assert.equal(rows, expected);
    assert.ok(rows * 90 + (rows - 1) * gap >= width);
    assert.ok(rows === 1 || (rows - 1) * 90 + (rows - 2) * gap < width);
    assert.ok(r.checks.every(c => c.ok));
    assert.ok(Math.abs(Number(r.answer.lineal_m) - rows * 4.8) < 1e-10);
  }
});

await test("concrete order precision survives the answer, title, working and speech", () => {
  for (const [depth, step, expected] of [[104, 0.001, 0.104], [104.1, 0.001, 0.105], [104, 0.0025, 0.105], [104.01, 0.00001, 0.10401], [104, 0.2, 0.2], [600, 0.2, 0.6]]) {
    const r = quantityCalc({ kind: "concrete", pours: [{ shape: "slab", length_mm: 1000, width_mm: 1000, depth_mm: depth }], waste_pct: 0, order_step_m3: step });
    assert.equal(r.answer.order_m3, expected);
    assert.ok(Number(r.answer.order_m3) >= depth / 1000);
    assert.ok(r.say.includes(`order ${expected} `));
    assert.ok(r.title.includes(`${expected} `));
    assert.ok(r.steps.at(-1)?.endsWith(`${expected} m³.`));
    assert.ok(r.checks.every(c => c.ok));
    assert.equal(r.checks.find(c => c.what === "Order volume")?.first, r.answer.order_m3);
  }
});
