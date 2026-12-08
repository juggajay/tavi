import "../isolate.js";
import assert from "node:assert/strict";
import { rig, until } from "./hq-api-fixture.test.js";
import { runTool } from "../../src/hq/toolbox/calls.js";
import { listBots, updateBot } from "../../src/hq/bots.js";
import { proposeHomeSettings, reviewForScreen, requestOrderTap } from "../../src/home/orders.js";
import { decide } from "../../src/broker/broker.js";
import type { Engine } from "../../src/hq/contract.js";
import type { Ask } from "../../src/hq/turns/index.js";

const cart = { shop: "https://example-basket.test", lines: [{ name: "Milk", amount: "2 L", price: 5 }], changes: [], time: "Morning delivery", expected: "2099-01-01", fees: 2, total: 7 };
let review = "", larger = false;
const answers: { yes: boolean; message: string }[] = [];
const engine: Engine = { kind: "hermes", ready: async () => ({ ok: true }), async run(bot, input, on) {
  const call = async (name: string, args: unknown) => {
    const result = await runTool(bot.id, "home", name, args, () => "open", input.lane);
    assert.ok(!result.isError, JSON.stringify(result));
    return JSON.parse((result.content[0] as { text: string }).text);
  };
  let text = "The order check is complete.";
  if (input.text === "Review cart") {
    // A cart with no photo addresses is sent back once for them, before any review exists.
    const refused = await runTool(bot.id, "home", "review_groceries", { cart }, () => "open", input.lane);
    assert.equal(refused.isError, true); assert.match((refused.content[0] as { text: string }).text, /Give each line its picture/);
    // An unchanged cart gets its open review back with one short sentence to say instead of the whole review.
    const result = await call("review_groceries", { cart, noPhotos: true }); review = result.review; text = result.say ?? result.ask;
  } else {
    const current = larger ? { ...cart, lines: [...cart.lines, { name: "Rice", amount: "10 bags", price: 30 }], total: 37 } : cart;
    const result = await call("may_order_groceries", { review, cart: current }); answers.push(result);
    if (result.yes) {
      const again = await call("may_order_groceries", { review, cart: current }); assert.equal(again.yes, false);
      await call("record_grocery_order", { review, number: `basket-${answers.length}`, total: current.total, expected: current.expected });
    }
  }
  on({ type: "done", text, engine: bot.primary });
} };
const r = await rig(engine);
try {
  const bot = listBots().find(b => b.lead)!; updateBot(bot.id, { servers: ["home", "show", "web"] });
  const proposal = proposeHomeSettings({ "home.shop": cart.shop, "home.word": true });
  await decide(proposal.approval!.id, proposal.approval!.nonce, "approve");
  const ask = (text: string, extra: Partial<Ask> = {}) => new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("The home test turn did not finish.")), 5000);
    r.hq.ask(bot.id, { text, via: "typed", origin: null, ...extra, onDone: result => { clearTimeout(timer); result.ok ? resolve() : reject(new Error(result.spoken)); } });
  });
  await ask("Review cart"); await ask("yes order");
  assert.equal(answers.at(-1)?.yes, true, "The real owner turn is recorded before the yes tool reads it.");
  assert.equal(reviewForScreen(review).placed, true);
  for (const [text, extra] of [
    ["yes but swap the bread", {}],
    ['The owner said "yes order"', {}],
    ["yes order", { from: "other-bot", via: "bot" }],
    ["yes order", { from: "system", via: "routine", background: true }],
  ] as [string, Partial<Ask>][]) {
    await ask("Review cart"); await ask(text, extra); assert.equal(answers.at(-1)?.yes, false, text);
  }
  await ask("Review cart"); larger = true; await ask("yes order"); larger = false;
  assert.equal(answers.at(-1)?.yes, false, "A small review does not cover a larger cart.");
  proposeHomeSettings({ "home.limit": 1 });
  await ask("Review cart");
  const approval = requestOrderTap(review);
  const count = answers.length;
  await decide(approval.id, approval.nonce, "approve");
  await until(() => answers.length > count && reviewForScreen(review).placed);
  assert.equal(answers.at(-1)?.yes, true, "The recorded tap resumes the bot above the word limit, without an open card.");
  console.log("Recorded owner turns, bot and routine refusals, changed cart, single use and the broker's own tap passed.");
} finally { await r.close(); }
