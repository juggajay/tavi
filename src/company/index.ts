// The company line in a person's Tavi (21 December 2026). Each person has their own complete, separate Tavi; the only
// thing joining them is the line (src/company/hub), which carries their messages, and one shared folder of files.
// Off unless the company.line setting names the line and this person: then nothing here runs at all.
import type { Bot, Row, RowBody } from "../hq/contract.js";
import { appendRow } from "../hq/rows.js";
import { getBot } from "../hq/bots.js";
import { deliverDue } from "../proactive/notify.js";
import { companyLine } from "./config.js";
import { lineClient, type LineClient } from "./client.js";
import { createCompanyLoop, type CompanyLoop } from "./loop.js";
import { startHub } from "./hub/server.js";

export const LOOK_EVERY_MS = 4000;
type Installed = { client: LineClient; post: (bot: string, body: RowBody) => Row | null; loop: CompanyLoop };
let installed: Installed | undefined;
/** The turn layer's post, given by the shared workspaces (src/spaces) when they are installed and the company line is not. */
let poster: ((bot: string, body: RowBody) => Row | null) | undefined;
export const setPoster = (post: typeof poster) => { poster = post; };

/** A line in a bot's conversation that starts no turn: through the installed loop's turn layer (so the apps hear of it
 *  at once), or straight into the conversation when none is installed. */
export function postLine(bot: string, body: RowBody): Row | null {
  if (installed) return installed.post(bot, body);
  if (poster) return poster(bot, body);
  const b = getBot(bot);
  return b ? appendRow(b.id, b.generation, body) : null;
}
/** The client for this Tavi's line, or null when the company is off. */
export function companyClient(): LineClient | null {
  const line = companyLine();
  if (!line) return null;
  return installed?.client ?? lineClient(line);
}

/**
 * Starts the loop when the company is on (otherwise nothing: no loop, no timer, no request). test: the client and how
 * often it looks, for tests. Returns its stop, which waits for a look under way.
 */
export function installCompany(deps: { lead(): Bot | undefined; post(bot: string, body: RowBody): Row | null; deliver?: () => Promise<void> }, test: { client?: LineClient; everyMs?: number } = {}): { on: boolean; loop?: CompanyLoop; close: () => Promise<void> } {
  const line = companyLine();
  if (!line) return { on: false, close: async () => undefined };
  // The one Tavi that runs the line (company.line runs: the line's own folder) starts it here and stops it with itself.
  // The line already running (started by hand, or this Tavi started twice) is not a fault: the loop just uses it. While
  // it is not up, the loop keeps trying, as it does for any Tavi whose line is away.
  const port = Number(new URL(line.hub).port);
  const running = line.runs && !test.client ? startHub({ dir: line.runs, port }).catch((error: unknown) => { console.warn(`[company] This Tavi could not start the company line: ${error instanceof Error ? error.message : String(error)}`); return null; }) : null;
  const client = test.client ?? lineClient(line);
  const loop = createCompanyLoop({ client, lead: deps.lead, post: deps.post, deliver: deps.deliver ?? (() => deliverDue()) });
  const mine: Installed = { client, post: deps.post, loop };
  installed = mine;
  const timer = setInterval(() => { void loop.tick(); }, test.everyMs ?? LOOK_EVERY_MS);
  timer.unref();
  void loop.tick();
  return { on: true, loop, close: async () => { clearInterval(timer); await loop.idle(); if (installed === mine) installed = undefined; await (await running)?.close(); } };
}
