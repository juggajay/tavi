// The desktop project space's own requests, from the owner's app only (handleHq has already refused a bot's browser and
// any other site's page before this is reached, as it does for the owner's messages):
//   GET  /space/preview?item=&client=     the checked change waiting on that screen, if any
//   POST /space/preview/<id>              { answer: "apply" | "no", client_id }: his answer, sent on to the bot as his message
//   GET  /space/steps/<item>              that model's steps, newest first
//   POST /space/steps/<item>/back         { to, client_id }: go back to an earlier step, as a new step
// No tool reaches any of these: a bot's tools arrive on the toolbox listener, which has no such routes.
import type { IncomingMessage, ServerResponse } from "node:http";
import { clientById } from "../gateway/clients.js";
import { describeScreen } from "../gateway/surface.js";
import { getItem } from "../store/items.js";
import { STEPS_SHOWN, goBack, stepsOf } from "../store/steps.js";
import { answerPreview, previewFor } from "../gateway/preview.js";
import type { Ask } from "./turns/index.js";

type Asker = { ask(bot: string, ask: Ask): unknown };
const ITEM = "itm_[\\w]{1,40}";

function send(res: ServerResponse, status: number, value: unknown) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(JSON.stringify(value));
}
async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  let raw = "";
  for await (const chunk of req) { raw += chunk; if (raw.length > 4096) throw new Error("That request is too large."); }
  const value: unknown = JSON.parse(raw || "{}");
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Send the request as a plain JSON object.");
  return value as Record<string, unknown>;
}
const desktop = (id: unknown) => {
  const c = typeof id === "string" ? clientById(id) : undefined;
  return c?.v === 2 && c.kind === "desktop" ? c : null;
};

export async function spaceRoute(req: IncomingMessage, res: ServerResponse, route: string, url: URL, hq: Asker): Promise<boolean> {
  if (!route.startsWith("/space/")) return false;
  const method = req.method ?? "GET";
  try {
    if (route === "/space/preview" && method === "GET") {
      const item = url.searchParams.get("item") ?? "", client = url.searchParams.get("client") ?? "";
      send(res, 200, { preview: previewFor(client, item) }); return true;
    }
    const answer = /^\/space\/preview\/(prv_[a-z0-9]{1,24})$/.exec(route);
    if (answer && method === "POST") {
      const data = await body(req), client = desktop(data.client_id);
      if (data.answer !== "apply" && data.answer !== "no") throw new Error("Choose Apply or Not this.");
      if (!client) throw new Error("Open the project space again, then answer the change.");
      const said = answerPreview({ id: answer[1], client: client.id, answer: data.answer });
      if (!said.bot) throw new Error("The bot that checked that change is no longer here. Ask for it again.");
      // his answer goes to the bot the way his typed words do, with what he tapped said beside what is on his screen; the
      // words are the app's (byApp): his request, but never his own words for his PC (turns/requester.ts madeByApp)
      send(res, 202, hq.ask(said.bot, { text: said.text, via: "typed", origin: { client: client.kind, id: client.id }, onScreen: (describeScreen(client.id) ?? "") + said.note, byApp: true })); return true;
    }
    const steps = new RegExp(`^/space/steps/(${ITEM})(/back)?$`).exec(route);
    if (steps && !steps[2] && method === "GET") {
      if (getItem(steps[1])?.kind !== "model") { send(res, 404, { error: "That model is no longer kept." }); return true; }
      send(res, 200, { ...stepsOf(steps[1]), shown: STEPS_SHOWN }); return true;
    }
    if (steps && steps[2] && method === "POST") {
      const data = await body(req), client = desktop(data.client_id);
      if (typeof data.to !== "string" || !new RegExp(`^${ITEM}$`).test(data.to)) throw new Error("Choose the step to go back to.");
      if (!client || client.screen?.item_id !== steps[1]) throw new Error("Open that model in the project space, then go back from there.");
      const item = goBack({ current: steps[1], to: data.to, origin: { client: client.kind, id: client.id } });
      send(res, 200, { item: item.id }); return true;
    }
    send(res, 404, { error: "That project space page was not found." }); return true;
  } catch (error) {
    send(res, 400, { error: error instanceof Error && !(error instanceof SyntaxError) ? error.message : "That request could not be read." }); return true;
  }
}
