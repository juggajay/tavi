// Keep the safety relay independent of the team, its tools and its saved conversations.
import type { IncomingMessage, ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Hq } from "./hq.js";
import { toolGroups } from "./team/groups.js";
import type { Duplex } from "node:stream";
import { WebSocketServer } from "ws";
import { attach, screenshot } from "./screens/index.js";
import { clientById } from "../gateway/clients.js";
import { SseDecoder } from "./engines/sse.js";
import { clearExpired, signInChanged } from "./engines/signins.js";

/** Sign-ins started from this app, by the guard's id for each: the subscription it is for. When one ends (done, given
 *  up or closed), a sign-in remembered as expired is forgotten (engines/signins.ts); the next real turn on that
 *  subscription marks it again if it is still broken. */
const signIns = new Map<string, string>();
function signInEnded(id: string) {
  const provider = signIns.get(id);
  if (!provider) return;
  signIns.delete(id); clearExpired(provider, "sign-in"); signInChanged(provider);
}

const screenSockets = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 * 1024,
  handleProtocols: protocols => protocols.has("binary") ? "binary" : false });
export function handleScreenUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, hq: Hq | undefined, helpers: Helpers): boolean {
  const url = new URL(req.url ?? "/", "http://local");
  const match = /^\/api\/hq\/bots\/([a-z0-9][a-z0-9-]{0,24})\/screen$/.exec(url.pathname);
  if (!match) return false;
  socket.on("error", () => socket.destroy());
  const refuse = () => { socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"); return true; };
  const mode = url.searchParams.get("mode");
  if (!hq || req.method !== "GET" || !req.headers.origin || !helpers.sameOrigin(req) || screenshot.isAgentRequest(req.headers) ||
    (mode !== "watch" && mode !== "control") || (mode === "control" && !helpers.isLocal(req)) || hq.guard.level() !== "open") return refuse();
  try {
    const computer = hq.computer(match[1]);
    if (!computer.has || computer.state !== "ready") return refuse();
    screenSockets.handleUpgrade(req, socket, head, ws => { hq.seen(); void attach(ws, { botId: match[1], mode }); });
  } catch { return refuse(); }
  return true;
}
/** Live words while he speaks a message (dictation-live.ts): the screen socket's own checks above (a page of his own
 *  apps at an address this gateway is served at, never a bot's browser). Like the clip's route it needs no open safety
 *  switch: it sends nothing and starts no bot work. A live part that is not ready closes the socket itself. */
export function handleLiveUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, helpers: Helpers): boolean {
  if (new URL(req.url ?? "/", "http://local").pathname !== "/api/hq/dictation/live") return false;
  socket.on("error", () => socket.destroy());
  if (req.method !== "GET" || !req.headers.origin || !helpers.sameOrigin(req) || screenshot.isAgentRequest(req.headers)) {
    socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"); return true;
  }
  void import("./dictation-live.js").then(m => m.liveDictation.upgrade(req, socket, head), () => socket.destroy());
  return true;
}
/** A second copy of the call's sound while voices are told apart (src/voices/voices.ts): the same checks as the live
 *  words above; the socket is then closed unless it carries this call's key, given only to the app on the call. */
export function handleVoicesUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, helpers: Helpers): boolean {
  if (new URL(req.url ?? "/", "http://local").pathname !== "/api/hq/voices/live") return false;
  socket.on("error", () => socket.destroy());
  if (req.method !== "GET" || !req.headers.origin || !helpers.sameOrigin(req) || screenshot.isAgentRequest(req.headers)) {
    socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"); return true;
  }
  void import("../voices/voices.js").then(m => m.voices.upgrade(req, socket, head), () => socket.destroy());
  return true;
}

type Helpers = { isLocal(req: IncomingMessage): boolean; sameOrigin(req: IncomingMessage): boolean };
export type RelayOptions = { baseUrl?: string; secretPath?: string; timeoutMs?: number };
export const guardFolder = () => path.join(process.env.LH_V3_DATA ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../data-v3"), "guard");
export async function guardRequest(route: string, method = "GET", body?: unknown, options: RelayOptions = {}, local = false, signal?: AbortSignal) {
  const secret = (await readFile(local ? path.join(guardFolder(), "secret-local") : options.secretPath ?? path.join(guardFolder(), "secret-relay"), "utf8")).trim();
  if (!/^[a-f\d]{64}$/i.test(secret)) throw new Error("The safety switch's access key is not available.");
  return fetch((options.baseUrl ?? "http://127.0.0.1:3091") + route, {
    method, redirect: "error", headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: signal ?? AbortSignal.timeout(options.timeoutMs ?? 5000),
  });
}
function send(res: ServerResponse, status: number, value: unknown) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(JSON.stringify(value));
}
async function body(req: IncomingMessage, max = 4 * 1024 * 1024): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []; let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) throw new Error("That request is too large. Send fewer pictures or words.");
    chunks.push(Buffer.from(chunk));
  }
  let value: unknown;
  try { value = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); }
  catch { throw new Error("Send the request as a plain JSON object."); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Send the request as a plain JSON object.");
  return value as Record<string, unknown>;
}
function only(data: Record<string, unknown>, keys: string[]) {
  if (Object.keys(data).some((k) => !keys.includes(k))) throw new Error("That setting cannot be changed here.");
}
function message(data: Record<string, unknown>) {
  only(data, ["text", "images", "test", "client_id", "by_app"]);
  if (typeof data.text !== "string" || !data.text.trim() || data.text.length > 50000) throw new Error("Write a message of up to 50000 letters.");
  if (data.test !== undefined && typeof data.test !== "boolean") throw new Error("The test setting must be true or false.");
  if (data.images !== undefined && (!Array.isArray(data.images) || data.images.length > 4 || data.images.some((s) => typeof s !== "string" || !/^(?:https:\/\/|data:image\/(?:png|jpeg|webp);base64,)/i.test(s))))
    throw new Error("Send up to four pictures as secure addresses or picture data.");
  // by_app: words a button wrote (a work line's Quick version, Make…), not his own typing: never his own words for his PC
  return { text: data.text.trim(), images: data.images as string[] | undefined, test: data.test === true, ...(data.by_app === true ? { byApp: true } : {}) };
}
export async function handleHq(req: IncomingMessage, res: ServerResponse, url: URL, hq: Hq | undefined, helpers: Helpers, relay: RelayOptions = {}): Promise<boolean> {
  if (!url.pathname.startsWith("/api/hq/") && url.pathname !== "/api/hq") return false;
  if ((await import("../browser/sites.js")).isAgentRequest(req.headers) || !helpers.sameOrigin(req)) { send(res, 403, { error: "This page cannot use the bot team." }); return true; }
  const route = url.pathname.slice(7);
  const method = req.method ?? "GET";
  const local = helpers.isLocal(req);
  const pc = () => { if (!local) { send(res, 403, { error: "Do that on this PC." }); return false; } return true; };
  try {
    if (route === "/dictation") { await (await import("./dictation.js")).dictation.handle(req, res); return true; }
    // Nothing above this branch loads bots, tools, turns or the database.
    if ((route === "/safety" && method === "POST") || (route === "/safety/pin" && method === "POST")) {
      const pin = route.endsWith("/pin");
      if (pin && !pc()) return true;
      const data = await body(req);
      let response: Response;
      try { response = await guardRequest(pin ? "/pin" : "/level", method, data, relay, pin); }
      catch {
        // Closing this side never pretends to have stopped Linux.
        await hq?.emergencyStop().catch(() => undefined);
        send(res, 503, { ok: false, guard: "down", did: "stopped everything on this side",
          warning: "The Linux space may still be running. On this PC run npm run guard -- kill." });
        return true;
      }
      const result = await response.json();
      if (response.ok) {
        // The relay's success does not wait for the team. Its event connection reads the new level.
        void hq?.refreshSafety();
      }
      send(res, response.status, result); return true;
    }
    if (route === "/safety" && method === "GET") {
      const response = await guardRequest("/state", "GET", undefined, relay);
      if (!response.ok) { send(res, response.status, await response.json()); return true; }
      const state = await response.json();
      send(res, 200, { level: state.level, until: state.until, pinSet: state.pinSet, ownerUbuntuRunning: state.ownerUbuntuRunning }); return true;
    }
    if (route === "/file-setup" && (method === "GET" || method === "POST")) {
      const setup = await import("../files/setup.js");
      if (method === "POST" && !pc()) return true;
      send(res, 200, method === "GET" ? setup.fileSetupState() : setup.saveFileSetup(await body(req))); return true;
    }
    // X search's key, allowance and key check: read anywhere, changed and checked only on this PC, like the routing key.
    if ((route === "/x-setup" && (method === "GET" || method === "POST")) || (route === "/x-setup/check" && method === "POST")) {
      const x = await import("../x/setup.js");
      if (method === "POST" && !pc()) return true;
      send(res, 200, method === "GET" ? x.xSetupState() : route === "/x-setup" ? x.saveXSetup(await body(req)) : await x.checkXKey()); return true;
    }
    if (route === "/recordings" && method === "POST") { send(res, 200, await (await import("../recordings/upload.js")).keepRecording(req)); return true; }
    const recording = /^\/recordings\/(doc_[a-f0-9]{16}|job_[a-f0-9]{16})\/(type|stop)$/.exec(route);
    if (recording && method === "POST") {
      const service = await import("../recordings/service.js");
      if (recording[2] === "type") {
        const data = await body(req), card = typeof data.card === "string" ? (await import("../store/items.js")).getItem(data.card) : null;
        if (card?.kind !== "file_setup" || card.payload.practice) throw new Error("Open File and travel settings from a real turn first.");
        const bot = (await import("./ownership.js")).itemBot(card) ?? undefined;
        send(res, 200, await service.typeRecording((await import("../brain/turn.js")).newTurn({ bot, origin: card.payload.origin ?? null }), recording[1]));
      } else {
        if (!service.recordingJobs().some(j => j.id === recording[1])) throw new Error("Choose a recording job to stop.");
        send(res, 200, { stopped: (await import("../brain/tasks.js")).cancelJob(recording[1], "user") });
      }
      return true;
    }
    // Body checks need no team: they are worked out here, in code, and kept in this PC's database.
    if (route === "/body" && method === "GET") { send(res, 200, (await import("../body/service.js")).checksScreen()); return true; }
    if (route === "/body/checks" && (method === "GET" || method === "POST")) {
      const checks = await import("../body/service.js");
      if (method === "POST") { send(res, 200, checks.takeCheck(await body(req))); return true; }
      const kind = url.searchParams.get("kind"), limit = url.searchParams.get("limit");
      const { KINDS } = await import("../body/shape.js");
      if (kind !== null && !(KINDS as readonly string[]).includes(kind)) throw new Error("Choose the morning check, the alertness test, the eye check, the face check, the vision test or the skin spot photos.");
      if (limit !== null && !/^\d{1,3}$/.test(limit)) throw new Error("Choose how many checks to list, up to 200.");
      send(res, 200, { checks: checks.listFor((kind ?? undefined) as (typeof KINDS)[number] | undefined, limit === null ? undefined : Number(limit)) }); return true;
    }
    const bodyCheck = /^\/body\/checks\/(body_[a-f0-9]{16})$/.exec(route);
    if (bodyCheck && (method === "GET" || method === "DELETE")) {
      const checks = await import("../body/service.js");
      send(res, 200, method === "GET" ? checks.oneCheck(bodyCheck[1]) : checks.removeCheck(bodyCheck[1])); return true;
    }
    // The rest of Health (the day, weight, the vision test's phone set-up, the gym, the skin spot diary, the face check):
    // the same, in body/routes.ts. A skin spot session's photo and thumbnail, and a face check's diary photo, go out only
    // from there, as a picture only his own apps may show.
    if (route.startsWith("/body/")) {
      const photo = (bytes: Buffer) => {
        res.writeHead(200, { "Content-Type": "image/jpeg", "Content-Length": bytes.length, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Cross-Origin-Resource-Policy": "same-origin", "Content-Security-Policy": "default-src 'none'" });
        res.end(bytes);
      };
      if (await (await import("../body/routes.js")).bodyRoute(route, method, url, (max) => body(req, max), (status, value) => send(res, status, value), photo, { stream: req, onPc: local, host: String(req.headers["x-forwarded-host"] ?? req.headers.host ?? "") })) return true;
    }
    // A picture of his PC a bot sent him (pc_send_screenshot, pc/pictures.ts), by its unguessable name: only to a page
    // of his own apps (the checks at the top: never a bot's own browser, never another site's page), on the PC or phone.
    const pcPicture = /^\/screenshots\/(pcp_[a-f0-9]{32}\.(?:jpg|png))$/.exec(route);
    if (pcPicture && (method === "GET" || method === "HEAD")) {
      const picture = (await import("./pc/pictures.js")).readPicture(pcPicture[1]);
      if (!picture) { send(res, 404, { error: "That picture of the PC is no longer kept." }); return true; }
      res.writeHead(200, { "Content-Type": picture.type, "Content-Length": picture.bytes.length, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Cross-Origin-Resource-Policy": "same-origin", "Content-Security-Policy": "default-src 'none'" });
      res.end(method === "HEAD" ? undefined : picture.bytes);
      return true;
    }
    // His own photos with his messages, by file id: small for the conversation, large to look at, only to a page of his
    // own apps (the checks at the top, as for the pictures of his PC above), and only a photo or sketch he sent himself
    // and did not take back. The cross on a waiting photo takes it back: it is kept, but never goes to a bot.
    const photo = /^\/photos\/(doc_[a-f0-9]{16})\/(small\.jpg|large\.jpg|withdraw)$/.exec(route);
    if (photo && (photo[2] === "withdraw" ? method === "POST" : method === "GET" || method === "HEAD")) {
      const library = await import("../files/library.js");
      if (photo[2] === "withdraw") { if (library.withdrawPhoto(photo[1])) send(res, 200, { ok: true }); else send(res, 404, { error: "That photo is not kept any more." }); return true; }
      const d = library.ownPicture(photo[1]);
      if (!d) { send(res, 404, { error: "That photo is not kept any more." }); return true; }
      const { fileImage } = await import("../brain/fileTools.js");
      const bytes = await readFile(await fileImage(d, photo[2] === "small.jpg" ? 384 : 2048));
      // (a photo's file never changes under its id, so the phone keeps it rather than fetching it on every redraw)
      res.writeHead(200, { "Content-Type": "image/jpeg", "Content-Length": bytes.length, "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff", "Cross-Origin-Resource-Policy": "same-origin", "Content-Security-Policy": "default-src 'none'" });
      res.end(method === "HEAD" ? undefined : bytes);
      return true;
    }
    if (!hq) { send(res, 503, { error: "The team could not start. The safety switch is still available." }); return true; }
    // Access to his PC (pc/routes.ts): opened from either app with his PIN, which goes straight to the safety switch.
    if (route === "/pc-access" || route.startsWith("/pc-access/")) {
      if (method !== "GET") hq.seen();
      await (await import("./pc/routes.js")).pcRoute({ route, method, url, local, hq, body: () => body(req), send: (status, value) => send(res, status, value),
        guard: (data) => guardRequest("/access", "POST", data, relay) });
      return true;
    }
    if (await (await import("./screens/code-asks.js")).codeRoute(req, res, route)) return true;
    if (await (await import("./engines/approvals.js")).engineApprovalRoute(req, res, route)) return true;
    // the desktop project space: his answer to a checked change, a model's steps, and going back to one
    if (route.startsWith("/space/")) { if (method !== "GET") hq.seen(); return (await import("./space-route.js")).spaceRoute(req, res, route, url, hq); }
    if (route === "/engine-route" && (method === "GET" || method === "POST")) {
      const { getSettings, updateSettings } = await import("../store/settings.js");
      if (method === "POST") { if (!pc()) return true; const data = await body(req); only(data, ["route"]); updateSettings({ "engine.route": data.route }, "local"); }
      send(res, 200, { route: getSettings()["engine.route"] }); return true;
    }
    if (route === "/watches" && method === "GET") {
      const { watchesService } = await import("../watches/service.js");
      const { getBot } = await import("./bots.js");
      send(res, 200, { watches: watchesService().list().map(w => ({ ...w, bot_name: getBot(w.bot)?.name ?? "Former bot" })), zone: (await import("../time.js")).zone() }); return true;
    }
    const watchRoute = /^\/watches\/(watch_[a-f0-9]{16})$/.exec(route);
    if (watchRoute && method === "POST") {
      const data = await body(req); only(data, ["action"]);
      const { watchesService } = await import("../watches/service.js");
      if (data.action === "look") send(res, 200, await watchesService().look(watchRoute[1]));
      else if (["pause", "resume", "stop", "restart"].includes(String(data.action))) send(res, 200, await watchesService().action(watchRoute[1], data.action as "pause" | "resume" | "stop" | "restart"));
      else throw new Error("Choose Pause, Resume, Look now, Stop or Start again.");
      return true;
    }
    if (route === "/ways" && method === "GET") { send(res, 200, await (await import("../ways/service.js")).waysScreen()); return true; }
    const lessonRoute = /^\/ways\/lessons\/([a-z0-9][a-z0-9-]{0,24})\/(lesson_[a-f0-9]{16})$/.exec(route);
    if (lessonRoute && method === "DELETE") { send(res, 200, (await import("../ways/lessons.js")).removeLesson(lessonRoute[1], lessonRoute[2])); return true; }
    const wayRoute = /^\/ways\/([a-z0-9][a-z0-9-]{0,24})\/([a-z0-9][a-z0-9-]{0,63})$/.exec(route);
    if (wayRoute && (method === "GET" || method === "POST")) {
      const ways = await import("../ways/service.js");
      if (method === "GET") send(res, 200, await ways.readWay(wayRoute[1], wayRoute[2]));
      else { const data = await body(req); only(data, ["action"]); send(res, 200, await ways.changeWay(wayRoute[1], wayRoute[2], data.action)); }
      return true;
    }
    if (route === "/logins" && (method === "GET" || method === "POST")) {
      const logins = await import("../logins/service.js");
      send(res, 200, method === "GET" ? await logins.loginsScreen() : await logins.saveLogin(await body(req))); return true;
    }
    if (method === "DELETE" && /^\/logins\/[a-z0-9][a-z0-9-]{0,24}\/vault_[a-f0-9]{12}$/.test(route)) {
      const parts = route.split("/");
      send(res, 200, await (await import("../logins/service.js")).removeLogin(parts[2], parts[3])); return true;
    }
    if (route === "/home/pantry" && method === "GET") {
      send(res, 200, (await import("../home/store.js")).lookPantry([], url.searchParams.get("practice") !== "1")); return true;
    }
    if (route === "/home/pantry" && method === "POST") {
      send(res, 200, (await import("../home/api.js")).editPantry(await body(req))); return true;
    }
    if (route === "/home/settings" && method === "POST") {
      send(res, 200, (await import("../home/api.js")).changeHomeSettings(await body(req))); return true;
    }
    if (method === "POST" && /^\/home\/reviews\/[a-z0-9_]+\/approval$/.test(route)) {
      only(await body(req), []);
      send(res, 200, (await import("../home/orders.js")).requestOrderTap(route.split("/")[3])); return true;
    }
    if (method === "GET" && /^\/home\/reviews\/[a-z0-9_]+\/pictures\/\d{1,3}$/.test(route)) {
      const parts = route.split("/"), picture = await (await import("../home/orders.js")).reviewPicture(parts[3], Number(parts[5]));
      if (!picture) { send(res, 404, { error: "There is no picture for that line." }); return true; }
      res.writeHead(200, { "Content-Type": picture.type, "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff" }); res.end(picture.bytes); return true;
    }
    if (method === "GET" && /^\/home\/trolleys\/[a-z0-9_]+\/pictures\/\d{1,3}$/.test(route)) {
      const parts = route.split("/"), picture = await (await import("../home/orders.js")).trolleyPicture(parts[3], Number(parts[5]));
      if (!picture) { send(res, 404, { error: "There is no picture for that line." }); return true; }
      res.writeHead(200, { "Content-Type": picture.type, "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff" }); res.end(picture.bytes); return true;
    }
    if (method === "GET" && (route === "/home/settings" || /^\/home\/reviews\/[a-z0-9_]+$/.test(route))) {
      send(res, 200, (await import("../home/api.js")).homeScreen(route === "/home/settings" ? "settings" : route.split("/").at(-1)!)); return true;
    }
    const { cardHistory, currentCard } = await import("./cards/index.js");
    const { isActive } = await import("./team/state.js");
    const { db } = await import("../store/db.js");
    if (method !== "GET" && method !== "HEAD") hq.seen();
    if (route === "/onboarding" && method === "GET") {
      const { welcomeState } = await import("./onboarding/api.js");
      send(res, 200, welcomeState()); return true;
    }
    if (route === "/onboarding" && method === "POST") {
      if (!pc()) return true;
      const { onboardingAction } = await import("./onboarding/api.js");
      send(res, 200, await onboardingAction(hq, await body(req), async () => {
        const response = await guardRequest("/state", "GET", undefined, relay);
        if (!response.ok) throw new Error("The safety switch is not answering. Try again.");
        return (await response.json()).pinSet === true;
      })); return true;
    }
    if (route === "/onboarding/review" && method === "GET") {
      if (!pc()) return true;
      const { reviewState } = await import("./onboarding/api.js"); send(res, 200, reviewState(hq, url.searchParams.get("session") ?? undefined)); return true;
    }
    if (route === "/onboarding/review" && method === "POST") {
      if (!pc()) return true;
      const { reviewTurn } = await import("./onboarding/api.js"); send(res, 202, await reviewTurn(hq, await body(req))); return true;
    }
    if ((route === "/onboarding/conversation" || route === "/onboarding/material") && method === "POST") {
      if (!pc()) return true;
      const { conversationAction, bringMaterial } = await import("./onboarding/api.js");
      send(res, 200, route.endsWith("/material") ? bringMaterial(hq, await body(req)) : conversationAction(hq, await body(req))); return true;
    }
    if (route === "/state" && method === "GET") { send(res, 200, await hq.snapshot()); return true; }
    if (route === "/tool-groups" && method === "GET") { send(res, 200, toolGroups.map(g => ({ ...g, description: g.what }))); return true; }
    if (route === "/handovers" && method === "GET") { send(res, 200, hq.team().handovers()); return true; }
    // The problems the bots reported this week (report_problem): read only, a plain list.
    if (route === "/problems" && method === "GET") { send(res, 200, { problems: (await import("../store/problems.js")).listProblems() }); return true; }
    if (route === "/about" && (method === "GET" || method === "PUT")) {
      if (method === "PUT") {
        if (!pc()) return true;
        const data = await body(req); only(data, ["text"]);
        if (typeof data.text !== "string" || data.text.trim().length > 1500) throw new Error("Write an about card of up to 1,500 characters.");
        db.prepare("UPDATE about_card SET text=?, revision=revision+1 WHERE id=1").run(data.text.trim());
      }
      send(res, 200, db.prepare("SELECT text, revision FROM about_card WHERE id=1").get()); return true;
    }
    if (route === "/subscriptions" && method === "GET") { send(res, 200, await hq.subscriptions()); return true; }
    const subscription = /^\/subscriptions\/(anthropic|openai-codex)(\/sign-in)?$/.exec(route);
    if (subscription && ((method === "POST" && subscription[2]) || (method === "DELETE" && !subscription[2]))) {
      if (!pc()) return true;
      // Starting a sign-in first re-runs the guard's lock-down check, which takes about eight seconds on the real
      // space. With the usual five-second limit this side gave up while the guard carried on and opened the session,
      // leaving a sign-in nobody could see (found on the real server). So: a long limit here.
      const response = await guardRequest(route, method, method === "POST" ? {} : undefined, { ...relay, timeoutMs: Math.max(relay.timeoutMs ?? 0, 120_000) });
      const result = await response.json() as { session?: unknown };
      // (which subscription a sign-in is for, so its end can forget a sign-in found expired; signing out is said by the
      // engine's own flag from then on)
      if (response.ok && method === "POST" && typeof result?.session === "string") signIns.set(result.session, subscription[1]);
      if (response.ok && method === "DELETE") { clearExpired(subscription[1], "sign-out"); signInChanged(subscription[1]); }
      send(res, response.status, result); return true;
    }
    const signin = /^\/sign-in\/([a-zA-Z0-9_-]{1,100})(?:\/(events|input))?$/.exec(route);
    if (signin) {
      if (!pc()) return true;
      if (method === "GET" && signin[2] === "events") {
        const controller = new AbortController();
        res.once("close", () => controller.abort());
        const firstByte = setTimeout(() => controller.abort(), relay.timeoutMs ?? 5000);
        let response: Response;
        try { response = await guardRequest(route, "GET", undefined, relay, false, controller.signal); }
        finally { clearTimeout(firstByte); }
        if (!response.ok || !response.body) { send(res, response.status, { error: "The sign-in window is not available." }); return true; }
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
        res.flushHeaders();
        const reader = response.body.getReader();
        // Only the frames' names are read, to see the guard's "ended" (never the sign-in's own lines, which pass as they are).
        const frames = new SseDecoder();
        try {
          while (!controller.signal.aborted) {
            const { done, value } = await reader.read(); if (done) break;
            if (res.writableLength > 512 * 1024) { controller.abort(); break; }
            if (frames.push(value).some((frame) => frame.event === "ended")) signInEnded(signin[1]);
            res.write(value);
          }
        } finally { controller.abort(); await reader.cancel().catch(() => undefined); res.end(); }
        return true;
      }
      if ((method === "POST" && signin[2] === "input") || (method === "DELETE" && !signin[2])) {
        const data = method === "POST" ? await body(req) : undefined;
        // These words go straight to the guard and are never recorded here.
        const response = await guardRequest(route, method, data, relay);
        if (response.ok && method === "DELETE") signInEnded(signin[1]);
        send(res, response.status, await response.json()); return true;
      }
    }
    if (route === "/rooms/ask" && method === "POST") {
      const data = await body(req); only(data, ["bots", "text"]);
      if (!Array.isArray(data.bots) || !data.bots.length || data.bots.some((id) => typeof id !== "string") || typeof data.text !== "string" || !data.text.trim()) throw new Error("Choose the bots and write their question.");
      if (data.bots.some((id) => !isActive(id as string))) throw new Error("That bot is still waiting for its trials to pass.");
      send(res, 200, await hq.turns.askRoom(data.bots as string[], data.text)); return true;
    }
    const bots = await import("./bots.js");
    if (route === "/bots" && method === "POST") {
      if (!pc()) return true;
      const data = await body(req); only(data, ["id", "name", "look", "card"]);
      const result = await hq.team().create(data);
      send(res, result.status === "refused" ? 409 : 201, result); return true;
    }
    const match = /^\/bots\/([a-z0-9][a-z0-9-]{0,24})(?:\/(rows|messages|stop|fresh|engine|computer|screen\.png|card(?:\/restore)?))?$/.exec(route);
    if (!match) { send(res, 404, { error: "That team page was not found." }); return true; }
    const bot = bots.getBot(match[1]);
    if (!bot) { send(res, 404, { error: "That bot is no longer on the team." }); return true; }
    const action = match[2];
    if (action === "computer" && method === "GET") { send(res, 200, hq.computer(bot.id)); return true; }
    if (action === "computer" && method === "POST") {
      if (!pc()) return true;
      if (hq.guard.level() !== "open") { send(res, 409, { error: "The safety switch is on." }); return true; }
      const data = await body(req);
      if (data.action === "check") { only(data, ["action"]); send(res, 200, await hq.checkComputer(bot.id)); return true; }
      only(data, ["on"]);
      if (typeof data.on !== "boolean") throw new Error("Choose whether its computer is on or off.");
      send(res, 202, await hq.setComputer(bot.id, data.on)); return true;
    }
    if (action === "screen.png" && method === "GET") {
      if (!bot.computer) { send(res, 404, { error: "This bot has no computer." }); return true; }
      if (hq.guard.level() !== "open") { send(res, 409, { error: "The safety switch is on." }); return true; }
      try {
        const picture = await screenshot(bot.id);
        if (hq.guard.level() !== "open") { send(res, 409, { error: "The safety switch is on." }); return true; }
        res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }); res.end(picture);
      } catch { send(res, hq.guard.level() === "open" ? 503 : 409, { error: "Its screen is not ready. Wait a moment and try again." }); }
      return true;
    }
    if (action === "card" && method === "GET") { send(res, 200, { card: currentCard(bot.id), versions: cardHistory(bot.id) }); return true; }
    if ((action === "card" && method === "PUT") || (action === "card/restore" && method === "POST")) {
      if (!pc()) return true;
      const data = await body(req);
      let result;
      if (action === "card/restore") {
        only(data, ["version"]);
        if (!Number.isSafeInteger(data.version) || Number(data.version) < 1) throw new Error("Choose a saved card version.");
        result = await hq.team().restore(bot.id, Number(data.version));
      } else result = await hq.team().change(bot.id, data);
      send(res, result.status === "refused" ? 409 : 200, result); return true;
    }
    if (!isActive(bot.id) && action !== "rows" && !(method === "DELETE" && !action)) { send(res, 409, { error: "That bot is still waiting for its trials to pass." }); return true; }
    if (action === "rows" && method === "GET") {
      const { rowsOf, changedSince } = await import("./rows.js");
      const n = (name: string, fallback: number) => {
        const value = url.searchParams.get(name); if (value === null) return fallback;
        if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error("Choose a whole conversation number from zero.");
        return Number(value);
      };
      const generation = n("generation", bot.generation), after = n("after", 0);
      const job = url.searchParams.get("job");
      const all = job === null ? rowsOf(bot.id, generation) : hq.testRows(bot.id, job);
      const rows = url.searchParams.has("after") ? (job === null ? changedSince(bot.id, after).filter((r) => r.generation === generation) : all.filter((r) => r.rev > after)) : all.slice(-200);
      send(res, 200, { generation, rev: Math.max(after, ...all.map((r) => r.rev), 0), rows }); return true;
    }
    if (action === "messages" && method === "POST") {
      const data = await body(req);
      const client = typeof data.client_id === "string" ? clientById(data.client_id) : undefined;
      const origin = client?.v === 2 ? { client: client.kind, id: client.id } : null;
      send(res, 202, hq.ask(bot.id, { ...message(data), via: "typed", origin })); return true;
    }
    if (action === "stop" && method === "POST") { hq.stopBot(bot.id); send(res, 200, { ok: true }); return true; }
    if (action === "fresh" && method === "POST") { (await import("../gateway/preview.js")).dropPreviewsOf(bot.id); send(res, 200, hq.fresh(bot.id)); return true; }
    if (action === "engine" && method === "GET") { send(res, 200, await hq.engineState(bot)); return true; }
    if ((action === "engine" || !action) && method === "PATCH") {
      const data = await body(req);
      const allowed = action === "engine" ? ["primary", "fallbacks"] : local ? ["name", "role", "soul", "look", "computer", "voice", "primary", "fallbacks", "servers", "engine", "lead"] : ["name", "role", "look", "voice"];
      if (action === "engine" && !pc()) return true;
      if (!local && Object.keys(data).some((k) => !allowed.includes(k))) { send(res, 403, { error: "Change those bot settings on this PC." }); return true; }
      only(data, allowed);
      const next = bots.updateBot(bot.id, data); hq.ensure(next); hq.botsChanged();
      send(res, 200, action === "engine" ? await hq.engineState(next) : (await import("./hq.js")).publicBot(next)); return true;
    }
    if (!action && method === "DELETE") {
      if (!pc()) return true;
      if (hq.members().length <= 1) { send(res, 409, { error: "Keep at least one bot on the team." }); return true; }
      if (bot.lead) bots.updateBot(hq.members().find((member) => member.id !== bot.id)!.id, { lead: true });
      hq.stopBot(bot.id); await hq.hermes.remove(bot); await hq.guard.removeBotProfile(bot.id); bots.removeBot(bot.id); hq.botsChanged(); send(res, 200, { ok: true }); return true;
    }
    send(res, 405, { error: "That action is not available on this team page." }); return true;
  } catch (error) {
    if (res.headersSent) res.end();
    else send(res, 400, { error: error instanceof Error && !(error instanceof TypeError) && !("code" in error) ? error.message : "That request could not finish. Check that the safety switch is running." });
    return true;
  }
}
