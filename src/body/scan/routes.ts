// The body scan's routes for the owner's own apps, under /api/hq/body/scans (body/routes.ts runs them with the same
// checks as the skin photos: his own apps, never another website or Tavi's own browser). The list and a scan's figures,
// its thumbnails (as pictures only his apps may show) and small model, a ticket for Tavi's iPhone app, a note, removing
// the raw recording, measuring again, and deleting. The app's own upload door is apart (door.ts).
import type { BodyRoutes } from "../routes.js";
import { makeTicket } from "./door.js";
import { deleteScan, getScan, model, queue, removeRaw, setNote, setOptions, thumb } from "./service.js";
import { scansScreen, setupState, startSetup } from "./screen.js";
import { finishUpload, putChunk, startUpload, uploadState } from "./page-upload.js";

const ID = "(scan_[a-f0-9]{16})";
const one = (id: string) => { const s = getScan(id); if (!s) throw new Error("That scan is no longer here."); return s; };
export const SCAN_ROUTES: BodyRoutes = [
  [/^\/scans$/, ["GET"], (_m, c) => c.send(200, scansScreen())],
  [/^\/scans\/ticket$/, ["POST"], async (_m, c) => {
    const data = await c.read();
    if (Object.keys(data).some(k => k !== "set_up")) throw new Error("That can't be changed here.");
    if (data.set_up !== undefined && (typeof data.set_up !== "string" || !/^setup_[a-f0-9]{12}$/.test(data.set_up))) throw new Error("That set-up test is not known.");
    c.send(200, makeTicket({ host: c.host ?? "", onPc: !!c.onPc, setUp: (data.set_up as string | undefined) ?? null }));
  }],
  // bringing a recording in from his own apps, in 4 MB pieces (page-upload.ts)
  [/^\/scans\/upload$/, ["POST"], async (_m, c) => c.send(200, startUpload(await c.read()))],
  [/^\/scans\/upload\/(up_[a-f0-9]{16})$/, ["GET", "PUT"], async (m, c) => {
    if (c.method === "GET") { c.send(200, uploadState(m[1])); return; }
    c.send(200, await putChunk(m[1], Number(c.url.searchParams.get("offset")), c.stream));
  }],
  [/^\/scans\/upload\/(up_[a-f0-9]{16})\/done$/, ["POST"], (m, c) => c.send(200, finishUpload(m[1]))],
  // the set-up test: start a new group the next scans join (three in a row, and three more another day)
  [/^\/scans\/setup$/, ["GET", "POST"], (_m, c) => c.send(200, c.method === "GET" ? setupState() : startSetup())],
  [new RegExp(`^/scans/${ID}$`), ["GET", "POST", "DELETE"], async (m, c) => {
    if (c.method === "GET") { c.send(200, { scan: one(m[1]), screen: scansScreen() }); return; }
    if (c.method === "DELETE") { c.send(200, { ...deleteScan(m[1]), screen: scansScreen() }); return; }
    const data = await c.read();
    if (Object.keys(data).some(k => k !== "note")) throw new Error("That can't be changed here.");
    c.send(200, { scan: setNote(m[1], data.note) });
  }],
  [new RegExp(`^/scans/${ID}/raw$`), ["DELETE"], (m, c) => c.send(200, { scan: removeRaw(m[1]) })],
  [new RegExp(`^/scans/${ID}/options$`), ["POST"], async (m, c) => c.send(200, { scan: setOptions(m[1], await c.read()) })],
  [new RegExp(`^/scans/${ID}/measure$`), ["POST"], (m, c) => {
    const s = one(m[1]);
    if (!s.files.raw) throw new Error("The raw recording was removed, so this scan can't be measured again.");
    queue(m[1]); c.send(200, { scan: getScan(m[1]) });
  }],
  [new RegExp(`^/scans/${ID}/thumb/(\\d)$`), ["GET"], (m, c) => { const b = thumb(m[1], Number(m[2])); if (b) c.photo(b); else c.send(404, { error: "That picture is no longer here." }); }],
  [new RegExp(`^/scans/${ID}/model$`), ["GET"], (m, c) => { const x = model(m[1]); if (x) c.send(200, x); else c.send(404, { error: "This scan has no model." }); }],
  [/^\/scans(?:\/|$)/, ["GET", "POST", "PUT", "PATCH", "DELETE"], (_m, c) => c.send(404, { error: "That isn't part of the body scans." })],
];
