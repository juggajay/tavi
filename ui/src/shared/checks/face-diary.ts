// The face diary: one still photo a face check, every one on the same template (eyes at the same place and scale), so
// two dates can be set side by side or flipped between. The dates come from /api/hq/body/face and each photo from its
// own route, which serves only his own apps; the photos stay on his PC and are never sent to a bot (each goes once to
// Claude to be read while photo reading is on, and the line at the foot says so). On the phone and on the desktop alike.
// Photos from before photo reading are 360 x 450, the newer 720 x 900: the same template, shown the same size.
import "./checks.css";
import "./face.css";
import type { FaceDiary } from "../../../../src/body/face-shape";
import { FACE_STILL } from "../../../../src/body/face-words";
import { el } from "./common";
import { DIARY_STAYS } from "../../../../src/body/face-look-words";

/** A short date and time; the year only when it isn't this year. */
const when = (at: string, zone: string) => {
  const d = new Date(at), year = (x: Date) => x.toLocaleString("en", { timeZone: zone, year: "numeric" });
  return d.toLocaleString(undefined, { timeZone: zone, day: "numeric", month: "short", ...(year(d) === year(new Date()) ? {} : { year: "numeric" }), hour: "numeric", minute: "2-digit" });
};

export function openFaceDiary(o: { phone: boolean; onClose?: () => void }) {
  const root = el("div", "", "check-screen face-diary");
  root.setAttribute("role", "dialog"); root.setAttribute("aria-modal", "true"); root.setAttribute("aria-label", "Face diary");
  root.dataset.where = o.phone ? "phone" : "desktop";
  const top = el("header", "", "check-top"), shut = el("button", "Close", "check-cancel"); shut.type = "button";
  top.append(el("h2", "Face diary"), shut);
  const body = el("div", "", "face-diary-body"), status = el("p", "Opening your face diary…", "check-status");
  status.setAttribute("role", "status");
  const stays = el("p", DIARY_STAYS.never, "check-small");
  root.append(top, status, body, stays);
  document.body.append(root);
  let closed = false;
  const close = () => { if (closed) return; closed = true; removeEventListener("keydown", key); root.remove(); o.onClose?.(); };
  const key = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
  shut.onclick = close; addEventListener("keydown", key);
  shut.focus();

  void fetch("/api/hq/body/face", { cache: "no-store", redirect: "error" }).then(async response => {
    const value = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(value.error ?? "The face diary couldn't open. Connect and try again.");
    return value as FaceDiary;
  }).then(diary => { if (!closed) show(diary); }, e => { if (!closed) status.textContent = (e as Error).message; });

  function show(diary: FaceDiary) {
    status.textContent = ""; if (diary.stays) stays.textContent = diary.stays;
    const list = diary.entries;
    if (!list.length) { body.replaceChildren(el("p", "No photos yet. Each face check adds one.", "face-empty")); return; }
    // Then: the oldest; now: the newest. Either can be changed.
    let then = list[list.length - 1].id, now = list[0].id, mode: "pair" | "flip" = "pair", showing: "then" | "now" = "now";
    const pick = (label: string, chosen: () => string, set: (id: string) => void) => {
      const field = el("label", "", "face-pick-field"), select = el("select");
      for (const e of list) { const option = el("option", when(e.taken_at, diary.zone)); option.value = e.id; select.append(option); }
      select.value = chosen(); select.onchange = () => { set(select.value); draw(); };
      field.append(el("span", label), select);
      return field;
    };
    const picks = el("div", "", "face-pick");
    if (list.length > 1) picks.append(pick("Then", () => then, id => { then = id; }), pick("Now", () => now, id => { now = id; }));
    const pair = el("div", "", "face-pair"), tools = el("div", "", "check-actions");
    const figure = (which: "then" | "now") => {
      const id = which === "then" ? then : now, entry = list.find(e => e.id === id)!;
      const f = el("figure", "", "face-figure"); f.dataset.which = which;
      const img = el("img"); img.src = `/api/hq/body/face/checks/${encodeURIComponent(id)}/still`; img.width = FACE_STILL.w; img.height = FACE_STILL.h;
      img.alt = `Your face check photo, ${when(entry.taken_at, diary.zone)}`; img.decoding = "async";
      // Side by side, the dates are in the choices above; one at a time, the caption says which it is.
      f.append(img);
      if (mode === "flip" || list.length < 2) f.append(el("figcaption", `${list.length < 2 ? "" : which === "then" ? "Then · " : "Now · "}${when(entry.taken_at, diary.zone)}`));
      if (mode === "flip") f.onclick = flip;
      return f;
    };
    const flip = () => { showing = showing === "now" ? "then" : "now"; draw(); };
    const draw = () => {
      pair.dataset.mode = mode;
      if (list.length < 2) { pair.replaceChildren(figure("now")); tools.replaceChildren(); return; }
      pair.replaceChildren(...(mode === "pair" ? [figure("then"), figure("now")] : [figure(showing)]));
      const swap = el("button", mode === "pair" ? "Flip between them" : "Flip", "check-main"); swap.type = "button";
      swap.onclick = () => { if (mode === "pair") { mode = "flip"; showing = "then"; } else flip(); draw(); };
      const back = el("button", "Side by side", "check-second"); back.type = "button"; back.onclick = () => { mode = "pair"; draw(); };
      tools.replaceChildren(swap, ...(mode === "flip" ? [back] : []));
    };
    body.replaceChildren(picks, pair, tools);
    draw();
  }
  return { close };
}
