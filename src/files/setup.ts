import { putSecret, deleteSecret } from "../store/secrets.js";
import { getSettings, updateSettings } from "../store/settings.js";
import { createItem, publishItem } from "../store/items.js";
import { z } from "zod";
import type { TurnCtx } from "../brain/turn.js";
import { recordingJobs } from "../recordings/service.js";
import { db } from "../store/db.js";

export function showFileSetup(ctx: TurnCtx) {
  const turn = ctx.test ? { ...ctx.turn, persist: false } : ctx.turn;
  const origin = turn.origin && "client" in turn.origin ? turn.origin : undefined;
  const item = createItem(turn, { kind: "file_setup", title: "File and travel settings", source: "Settings on this PC", payload: { practice: ctx.test || !turn.persist, origin } });
  publishItem(item, turn); return item;
}
export function fileSetupState() {
  const s = getSettings();
  const provider = s["travel.provider"];
  return { provider, has_key: provider !== "none" && provider !== "open" && !!db.prepare("SELECT 1 FROM secrets WHERE name=?").get(`travel.${provider}`), program: s["recordings.program"], model: s["recordings.model"], jobs: recordingJobs() };
}
const change = z.object({ provider: z.enum(["none", "open", "routes", "traffic"]), key: z.string().max(500).regex(/^[^\s\x00-\x1f]*$/).optional(), remove_key: z.boolean().optional(), program: z.string().max(500), model: z.string().max(500) }).strict();
export function saveFileSetup(raw: unknown) {
  const a = change.parse(raw);
  if (a.key && (a.provider === "none" || a.provider === "open")) throw new Error("Choose a routing service that uses a key before adding one.");
  updateSettings({ "travel.provider": a.provider, "recordings.program": a.program.trim(), "recordings.model": a.model.trim() }, "local");
  if (a.provider !== "none" && a.provider !== "open") {
    if (a.remove_key) deleteSecret(`travel.${a.provider}`);
    else if (a.key) { try { putSecret(`travel.${a.provider}`, a.key); } catch { throw new Error("The key could not be kept in the protected secrets store. Check Windows access and try again."); } }
  }
  return fileSetupState();
}
