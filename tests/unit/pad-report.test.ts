import "../isolate.js";
import assert from "node:assert/strict";
import { startGateway } from "../gateway.js";
import { clientById } from "../../src/gateway/clients.js";
import { blankDrawing } from "../../src/shared/pad-drawing.js";

const gw = await startGateway({ seed: false }); let code = 1;
const wait = () => new Promise(r => setTimeout(r, 50));
try {
  const phone = await gw.client({ hello: { v: 2, client: "phone", id: "pad-report" } }); await phone.waitFor(m => m.type === "hello");
  const report = { session: "report-one", revision: 1, drawing: blankDrawing() };
  phone.send({ type: "screen", item_id: null, pad: true, pad_drawing: report }); await wait();
  assert.deepEqual(clientById("pad-report")?.screen?.pad_drawing, report);
  const desk = await gw.client({ hello: { v: 2, client: "desktop", id: "pad-desk" } }); await desk.waitFor(m => m.type === "hello");
  assert.equal(clientById("pad-desk")?.screen?.pad_drawing, undefined, "a report belongs to its screen");
  phone.send({ type: "screen", item_id: null, pad: true, pad_drawing: { ...report, drawing: { ...report.drawing, scale: -1 } } }); await wait();
  assert.equal(clientById("pad-report")?.screen?.pad_drawing, undefined, "an invalid report cannot linger as a valid drawing");
  phone.send({ type: "screen", item_id: null, pad: true, pad_drawing: report }); await wait();
  phone.send({ type: "screen", item_id: null }); await wait();
  assert.equal(clientById("pad-report")?.screen?.pad_drawing, undefined, "close forgets the drawing");
  phone.send({ type: "screen", item_id: null, pad: true, pad_drawing: report }); await wait(); phone.close(); await wait();
  assert.equal(clientById("pad-report"), undefined, "disconnect forgets the drawing");
  code = 0; console.log("Pad reports are checked, kept on one screen and forgotten on close or disconnect.");
} catch (error) { console.error(error); }
finally { await gw.stop(code); }
