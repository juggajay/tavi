import type { Box } from "../../../src/shared/protocol";
import type { PadOpts } from "./pad";
import type { SheetViewer } from "./sheet-viewer/viewer";
export type SheetPadOpen = (o: Pick<PadOpts, "drawing" | "over">) => Promise<void>;

export async function drawSheet(sheet: string, box: Box, open: SheetPadOpen) {
  const r = await fetch(`/api/sheets/${encodeURIComponent(sheet)}/pad?box=${box.join(",")}`);
  if (!r.ok) throw new Error("That sheet couldn't be opened for drawing.");
  const o = await r.json(); await open({ drawing: o.drawing, over: o.over });
}

export function sheetButton(v: SheetViewer, open: SheetPadOpen) {
  if (!v.host.isConnected) return;
  // a plan to tap through (show_tap_plan): its marks and cards come with this, the sheet's own extras, so the phone's
  // first load stays as it was
  if (v.sheet.taps?.length) void import("./sheet-viewer/taps").then((m) => m.tapThrough(v));
  const b = document.createElement("button"); b.type = "button"; b.className = "sv-draw"; b.textContent = "Draw on this";
  b.onpointerdown = e => e.stopPropagation(); b.onpointerup = e => e.stopPropagation();
  b.onclick = async e => {
    e.stopPropagation(); b.disabled = true;
    const w = v.host.clientWidth, h = v.host.clientHeight, s = v.s || 1;
    const clamp = (n: number) => Math.max(0, Math.min(1, n));
    const box: Box = [clamp((v.cx - w / s / 2) / 1680), clamp((v.cy - h / s / 2) / v.H), clamp((v.cx + w / s / 2) / 1680), clamp((v.cy + h / s / 2) / v.H)];
    try { await drawSheet(v.sheet.sheet_id, box, open); }
    catch { b.textContent = "Couldn't open it. Try again."; }
    finally { b.disabled = false; }
  };
  v.host.append(b);
}
