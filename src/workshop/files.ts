import path from "node:path";
import { mkdir, writeFile, realpath } from "node:fs/promises";
import { MODELS_DIR, registerMadeFile } from "../files/library.js";
import { createItem, publishItem } from "../store/items.js";
import { db, newId } from "../store/db.js";
import { cleanOfficeName } from "../office/service.js";
import type { TurnInfo } from "../brain/turn.js";

export async function keepWorkshopFile(turn: TurnInfo, title: string, bytes: Uint8Array) {
  if (!turn.persist) return { test: true, message: "Nothing was saved on this test turn." };
  const dir = path.join(MODELS_DIR, "workshop", newId("file"));
  await mkdir(dir, { recursive: true });
  if ((await realpath(dir)).toLowerCase() !== path.resolve(dir).toLowerCase()) throw new Error("The made-files folder cannot be a link.");
  const name = `${cleanOfficeName(title)}.pdf`, file = path.join(dir, name);
  await writeFile(file, bytes, { flag: "wx" });
  const doc = await registerMadeFile(file, { kind: "part-labels", format: "pdf", made_by_bot: turn.bot ?? null });
  const item = createItem(turn, { kind: "doc", title: name, payload: { file_id: doc.id, name, part_label: "Labels", text: "Print at actual size on A4. Check a blank sheet against the label stock first.", more: false } });
  db.prepare("UPDATE docs SET meta_json=json_set(meta_json, '$.item', ?) WHERE id=?").run(item.id, doc.id);
  publishItem(item, turn);
  return { file: doc.id, name, download: `/api/v2/everything/${doc.id}/file` };
}
