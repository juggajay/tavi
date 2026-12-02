import type { Drawing } from "../../../src/shared/pad-drawing";
import { readDrawing } from "../../../src/store/pad-drawing";
export const DRAFT_KEY = "tavi-pad-draft-1";
export type Draft = { drawing: Drawing; failed?: boolean };
export function loadDraft(): Draft | null {
  try { const raw = localStorage.getItem(DRAFT_KEY); if (!raw) return null; const d = JSON.parse(raw); return { drawing: readDrawing(d.drawing), failed: d.failed === true }; } catch { return null; }
}
export function keepDraft(drawing: Drawing, failed = false): boolean {
  try { readDrawing(drawing); localStorage.setItem(DRAFT_KEY, JSON.stringify({ drawing, failed })); return true; } catch { return false; }
}
export function clearDraft() { try { localStorage.removeItem(DRAFT_KEY); } catch {} }
export async function postDrawing(picture: Blob, drawing: Drawing): Promise<{ file: string; name: string }> {
  const bytes = new Uint8Array(await picture.arrayBuffer()); let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  const r = await fetch(`/api/v2/upload?as=sketch${drawing.paper.type === "photo" ? `&over=${encodeURIComponent(drawing.paper.file)}` : ""}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ drawing, picture: btoa(binary) }) });
  if (!r.ok) throw new Error("The drawing couldn't be sent.");
  return r.json();
}
export async function savedDrawings(file?: string, offset = 0): Promise<unknown> {
  const r = await fetch(`/api/v2/upload?as=sketch&action=${file ? "read" : "list"}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(file ? { file } : { offset }) });
  if (!r.ok) throw new Error("The saved drawing couldn't be opened.");
  return r.json();
}
/** One picture of the pad a bot asked to see, back to the gateway that is waiting for it. Nothing is kept here. */
export async function postPadPicture(picture: Blob, o: { req: string; n: number; of: number; kind: "screen" | "whole"; session: string; revision: number }) {
  const q = new URLSearchParams({ req: o.req, n: String(o.n), of: String(o.of), kind: o.kind, session: o.session, revision: String(o.revision) });
  const r = await fetch(`/api/v2/pad/picture?${q}`, { method: "POST", headers: { "Content-Type": picture.type || "image/png" }, body: picture });
  if (!r.ok) throw new Error("The picture couldn't be sent.");
}
/** The Show button: his screen as a picture, for the bot he is working with. The gateway holds it only until the bot has it. */
export async function postShown(picture: Blob) {
  const r = await fetch("/api/v2/pad/shown", { method: "POST", headers: { "Content-Type": picture.type || "image/png" }, body: picture });
  if (!r.ok) throw new Error("The picture couldn't be sent.");
}
