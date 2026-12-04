import "../isolate.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Chair, isEcho } from "../../src/guest/chair.js";

const fixture = () => {
  let requests = 0;
  const delivered: string[] = [];
  const chair = new Chair({
    names: () => ({ guest: "Echo", pebble: "Pebble" }), rounds: () => 2,
    pebble: async () => "He is choosing a made-up violet door.",
    guest: async () => { requests++; return { ok: true, text: "A made-up opinion.", ms: 0 }; },
    deliver: async line => { delivered.push(line.text); },
  });
  return { chair, delivered, get requests() { return requests; } };
};

await test("negations and corrections reach the discussion while actual echoes are rejected", async () => {
  for (const text of ["Don't order the violet doors.", "Don’t order the violet doors.", "Do not order the violet doors.", "Never order the violet doors.", "Cannot order the violet doors.", "No, order the amber doors instead.", "Actually, order the amber doors."]) {
    const { chair } = fixture();
    try {
      chair.add("guest", "Order the violet doors.");
      assert.notEqual(chair.owner(text).kind, "echo", text);
      await chair.settled();
      assert.equal(chair.lines.filter(l => l.speaker === "owner").at(-1)?.text, text);
    } finally { chair.stop(); }
  }
  assert.equal(isEcho("Order the violet doors.", "Don't order the violet doors."), false);
  assert.equal(isEcho("Don't order the violet doors.", "Don't order the violet doors."), true);
  assert.equal(isEcho("order the violet doors", "I would order the violet doors for this room."), true);
  const { chair } = fixture();
  chair.add("guest", "Order the violet doors.");
  assert.equal(chair.owner("Order the violet doors.").kind, "echo");
  assert.equal(chair.lines.filter(l => l.speaker === "owner").length, 0);
});

await test("preparing a brief does not claim it has already been sent", async () => {
  const f = fixture();
  try {
    f.chair.begin("Bring in Echo");
    await f.chair.settled();
    assert.equal(f.requests, 0);
    assert.equal(f.chair.brief, "He is choosing a made-up violet door.");
    assert.deepEqual(f.delivered, ["Echo's here, and I've prepared the brief."]);
  } finally { f.chair.stop(); }
});
