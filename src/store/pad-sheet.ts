import { cropSheet, findSheet } from "../drawings/library.js";
import { sheetById } from "../drawings/tiles.js";
import { readDrawing } from "./pad-drawing.js";
import type { SheetPaper } from "../shared/pad-drawing.js";
import type { Box } from "../shared/protocol.js";

export function checkSheetPaper(p: SheetPaper) {
  const s = sheetById(p.sheet);
  if (!s || s.file_hash !== p.file || s.page !== p.page) throw new Error("The original sheet isn't available. Your drawing is still kept on this device.");
  if (p.number !== (s.sheet_no || undefined) || p.title !== (s.title || undefined) || p.revision !== (s.revision || undefined)) throw new Error("The sheet's number, title or revision doesn't match the library.");
  return s;
}

export async function sheetForPad(id: string, box: Box, expected?: { file: string; page: number }) {
  const s = sheetById(id);
  if (!s) throw new Error("That sheet isn't available for drawing.");
  const paper: SheetPaper = { type: "sheet", sheet: s.id, file: s.file_hash, page: s.page, box, w: 1, h: 1, ...(s.sheet_no ? { number: s.sheet_no } : {}), ...(s.title ? { title: s.title } : {}), ...(s.revision ? { revision: s.revision } : {}) };
  readDrawing({ version: 1, paper, things: [] });
  if (expected && (expected.file !== paper.file || expected.page !== paper.page)) throw new Error("The original sheet has changed. Your marks haven't been moved to another sheet.");
  const crop = await cropSheet(s, box, 2560).catch(() => { throw new Error("The sheet picture couldn't be opened. Your marks are still kept."); });
  paper.w = crop.width; paper.h = crop.height;
  const newer = s.superseded_by ? findSheet(s.superseded_by) : undefined;
  const warning = s.status === "superseded" ? `This sheet is revision ${s.revision ?? "unknown"}. The library has a newer revision${newer?.revision ? `, ${newer.revision}` : ""}.` : undefined;
  return { drawing: readDrawing({ version: 1, paper, things: [] }), over: { file: s.id, src: `/api/drawings/crop/${crop.id}.png`, w: paper.w, h: paper.h }, warning, crop };
}
