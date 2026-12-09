import "../isolate.js";
import assert from "node:assert/strict";
import { decide, onBrokerEvent, type ApprovalView } from "../../src/broker/broker.js";
import { createBot } from "../../src/hq/bots.js";
import { currentCard, saveCard, type JobCard } from "../../src/hq/cards/index.js";
import { newTurnCtx } from "../../src/brain/turn.js";
import { createTeam, type TeamDeps } from "../../src/hq/team/index.js";
import { fakeAccountProtection } from "../fake-hermes.js";

// On 9 December 2026 an approved job card sat on "sending" for minutes while its trial ran, the owner tapped approve
// again, and a second trial started beside the first: two trial copies of one bot, and with them six screens, which ran
// the safety switch's check between screens out of time and walled the bots. Now one run of a bot's trials goes at a
// time: the same card asked for again joins the run already going and gets its result, and a different card for that
// bot is answered in plain words that a trial is already running. Nothing else about approving changes.
fakeAccountProtection();
const lead = createBot({ id: "main", name: "Main" });
const helper = createBot({ id: "helper", name: "Helper" });
const card: JobCard = { version: 1, purpose: "Compare travel choices", notFor: "Booking or paying", handsBack: "A sourced comparison", example: "Two choices and their costs", given: "Dates and places", servers: ["calc", "show"], stopAndAsk: "When dates are missing", choice: lead.primary, fallbacks: [], computer: false, trials: [{ ask: "Compare two short trips", goodAnswer: "Clear choices with costs" }], privateInfo: "none" };
saveCard(helper.id, card, "owner", "First card.");
const ctx = newTurnCtx(); ctx.bot = lead.id;
const views = new Map<string, ApprovalView>();
const off = onBrokerEvent((e) => { if (e.type === "approval") views.set(e.approval.id, e.approval); });
const messages: string[] = [], made: string[] = [];
let runs = 0;
let hold: { promise: Promise<void>; open: () => void };
const held = () => { let open!: () => void; const promise = new Promise<void>((r) => { open = r; }); return { promise, open }; };
hold = held();
const deps: TeamDeps = {
  makeBot: async ({ trialOnly: _trial, ...input }) => { made.push(input.id); return createBot(input); },
  activateBot: async () => {},
  runTrial: async (input) => { runs++; await hold.promise; return { ok: true, answer: input.card.purpose, usage: 10, ms: 5 }; },
  startHandOver: async () => {}, message: (_bot, text) => { messages.push(text); }, askOwner: async () => {}, live: () => ({ busy: false, queued: 0 }),
};
const team = createTeam(deps);
const call = async (name: string, args: Record<string, unknown>) => {
  const tool = team.tools(ctx).find((t) => t.name === name)!;
  return JSON.parse(((await tool.handler(args, {})).content[0] as { text: string }).text);
};
const approve = (id: string) => decide(id, views.get(id)!.nonce, "approve");
const rail = { ...card, purpose: "Compare rail choices" };
const coach = { ...card, purpose: "Compare coach choices" };
try {
  // The same change asked for twice on the PC while its trials run: one run, one answer for both, one message.
  const first = team.change(helper.id, rail);
  assert.equal(runs, 1, "its trials have started");
  const second = team.change(helper.id, rail);
  const other = await team.change(helper.id, coach);
  assert.equal(other.status, "refused", "a different card for the same bot waits its turn");
  assert.match(other.message, /^Helper's job card is already being tried\. Its result comes back when that trial finishes/);
  assert.equal(runs, 1, "no second trial was started");
  hold.open();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a, b, "the second request is given the first one's result");
  assert.equal(a.status, "verified");
  assert.equal(runs, 2, "the old card and the new one were each tried once (not twice)");
  assert.equal(messages.length, 1, "the lead hears the result once");
  assert.equal(currentCard(helper.id)?.purpose, rail.purpose);

  // Two approvals of the same change (the lead asked again while the first was being tried): the second tap joins.
  hold = held(); runs = 0; messages.length = 0;
  const p1 = await call("change_job_card", { bot: helper.id, card: coach, why: "Coach trips" });
  const p2 = await call("change_job_card", { bot: helper.id, card: coach, why: "Asked again" });
  const d1 = approve(p1.approval);
  const d2 = approve(p2.approval);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(runs, 1, "one trial for the two taps");
  hold.open();
  const [o1, o2] = await Promise.all([d1, d2]);
  assert.equal(o1.status, "verified"); assert.equal(o2.status, "verified");
  assert.equal(o1.message, o2.message);
  assert.equal(runs, 2); assert.equal(messages.length, 1);
  assert.equal(currentCard(helper.id)?.purpose, coach.purpose);
  // A second tap on the same approval is still refused by the approvals themselves, as before.
  assert.equal((await approve(p1.approval)).status, "refused");

  // Once a run has finished, the next change runs as usual.
  runs = 0;
  const after = await team.change(helper.id, rail);
  assert.equal(after.status, "verified"); assert.equal(runs, 2);

  // A new bot asked for twice while its trials run: made once, tried once.
  hold = held(); runs = 0; messages.length = 0;
  const m1 = team.create({ id: "scout", name: "Scout", look: { shape: "moon", colour: "blue" }, card });
  const m2 = team.create({ id: "scout", name: "Scout", look: { shape: "moon", colour: "blue" }, card });
  hold.open();
  const [n1, n2] = await Promise.all([m1, m2]);
  assert.equal(n1, n2); assert.deepEqual(made, ["scout"]); assert.equal(runs, 1);

  // A trial copy's kind of name is kept for trial copies: a real bot cannot have one, so their clean-up never takes one.
  const reserved = await team.create({ id: "try-0123456789abcdef0123", name: "Copycat", look: { shape: "moon", colour: "blue" }, card });
  assert.equal(reserved.status, "refused"); assert.match(reserved.message, /kept for Tavi's own trial copies/);
  assert.match((await call("propose_bot", { id: "try-0123456789abcdef0123", name: "Copycat", look: { shape: "moon", colour: "blue" }, card })).error, /kept for Tavi's own trial copies/);
  assert.deepEqual(made, ["scout"]);
} finally { off(); team.close(); }
console.log("Team: one run of a bot's trials at a time; asking again joins it, and a different card is told a trial is already running.");
