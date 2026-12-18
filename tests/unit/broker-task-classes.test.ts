// One yes per task (11 December 2026): which of Tavi's own cards a yes for the whole task may cover. Never: spending or
// ordering, sending anything to anyone as him, Tavi's personality file, and a job card with all three risks; and any
// operation registered later without saying so; nor anything that lasts beyond the task (changes to the team, lessons
// kept, set-up suggestions). May: drawings brought in. Read from the running app's own list, so a new operation shows up here.
import "../isolate.js";
import assert from "node:assert/strict";
import { rig } from "./hq-api-fixture.test.js";
import { taskKinds, taskKindOf, registerOperation } from "../../src/broker/broker.js";
import "../../src/brainlink/approval.js";
import "../../src/home/orders.js";
import "../../src/drawings/bringIn.js";
import "../../src/ways/lessons.js";
import "../../src/hq/about.js";
import "../../src/hq/onboarding/tools.js";
import { connectionsService } from "../../src/connections/service.js";
import { listBots } from "../../src/hq/bots.js";
import type { JobCard } from "../../src/hq/cards/index.js";

const r = await rig();
try {
  connectionsService();
  const kinds = taskKinds();
  const named = Object.fromEntries(Object.entries(kinds).map(([name, kind]) => [name.replace(/^(team\.(?:card|computer))\..*$/, "$1.*"), kind]));
  assert.deepEqual(named, {
    "brain.start": null, "brain.answer": null,                        // spends money (US dollars)
    "home.order": null, "home.settings": null,                         // orders; widens what may be spent
    "browser.order": null,                                              // an order at any other shop, in a bot's browser: his tap each time
    "connection.change": null,                                          // a change in an outside service, as him
    "drawing.bring_in": "drawings brought in",
    "team.about": null, "team.card.*": null, "team.computer.*": null,     // what the bots may do, beyond the task
    "team.lesson": null,                                                // read by every later conversation
    "onboarding.proposal": null,                                        // a routine, useful finds, a pinned website
  });
  // The broker's own (email, outside services, the browser's submit, Tavi's personality file) are never registered here,
  // so they can never be covered.
  for (const own of ["email.send", "connector.call", "browser.submit", "soul.edit"]) {
    assert.equal(taskKindOf(own), null);
    assert.throws(() => registerOperation(own, { account: "x", declined: "x", view: () => ({ subject: "", rows: [] }), run: async () => ({ status: "verified", message: "" }), task: { kind: "x" } }));
  }
  // A job card that would give a bot outside words, his private information and sending tools at once is never covered.
  const lead = listBots()[0];
  const card = (servers: string[], privateInfo: JobCard["privateInfo"]): JobCard => ({ version: 1, purpose: "Compare choices", notFor: "Bookings", handsBack: "A short list", example: null, given: "Dates", servers,
    stopAndAsk: "When unsure", choice: lead.primary, fallbacks: [], computer: false, trials: [], privateInfo, ...(privateInfo === "named" ? { named: ["Example dates"] } : {}) });
  const cardOp = Object.keys(kinds).find(n => n.startsWith("team.card."))!;
  for (const c of [card(["calc"], "none"), card(["site", "mail"], "named"), { nonsense: true }]) assert.equal(taskKindOf(cardOp, { card: c }), null, "a job card is never covered");
  // A new operation that does not say otherwise is never covered.
  registerOperation("example.new", { account: "Example", declined: "x", view: () => ({ subject: "", rows: [] }), run: async () => ({ status: "verified", message: "" }) });
  assert.equal(taskKindOf("example.new"), null);
  console.log(JSON.stringify(named));
} finally { await r.close(); }
