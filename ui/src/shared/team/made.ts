// "Made": everything the team has made for him, newest first and grouped by day, from one button at the top of the
// phone. A word in the box narrows it by title. A tap opens the thing in the phone's own viewer with its neighbours in
// the list beside it, so a swipe goes to the next or the one before; closing the viewer comes back to the list where
// he left it. Approval cards, sign-in and code requests, set-up cards and views of his own spaces (Health, the food in
// the house) are not things the team made, and are left out.
import type { Bot } from "../../../../src/hq/contract";
import type { Item } from "../../../../src/shared/protocol";
import { ICONS, esc, timeOf } from "../items/describe";
import { face } from "./character";

type TeamBot = Omit<Bot, "box">;
type Hooks = {
  body: HTMLElement;
  show: (title: string, mode: string) => void;
  close: () => void;
  error: (words: string) => void;
  request: (url: string) => Promise<{ items: Item[]; made_by?: Record<string, string | null> }>;
  bots: () => TeamBot[];
  fixture: () => typeof import("./fixtures") | undefined;
  /** Open things in the phone's viewer as a set to swipe through, at one page of it. */
  open: (items: Item[], at: number) => void;
  /** Whether the team's sheet is showing this mode, and whether any of it is showing. */
  showing: (mode?: string) => boolean;
};

const LEFT_OUT = new Set<Item["kind"]>(["draft", "engine_approval", "code_ask", "logins", "connections", "file_setup", "ways", "watches", "body", "home"]);
export const isMade = (item: Item) => !LEFT_OUT.has(item.kind) && !(item.kind === "list" && item.title === "Shown today");

const svg = (paths: string) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
const page = svg('<path d="M6 3.5h8l4 4V20a.5.5 0 0 1-.5.5h-11A.5.5 0 0 1 6 20z"/><path d="M14 3.5v4h4M9 12h6M9 15.5h6"/>');
const model = svg('<path d="M12 3.5 19.5 7.5v9L12 20.5 4.5 16.5v-9z"/><path d="M4.5 7.5 12 11.5l7.5-4M12 11.5v9"/>');
const answer = svg('<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8.5 10h7M8.5 14h7"/>');
const picture = svg('<rect x="3.5" y="5" width="17" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="m4 17 5-4.5 4 3.5 2.5-2 4.5 3.5"/>');
const built = svg('<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M3.5 8.5h17M6.5 6.5h.01M9 6.5h.01M9 12.5l-2.5 2.5L9 17.5M15 12.5l2.5 2.5-2.5 2.5"/>');
const pin = '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M10.6 1.6 14.4 5.4 12.9 6.1 10.7 8.3 10.9 11.4 9.8 12.5 7 9.7 3.2 13.5 2.5 12.8 6.3 9 3.5 6.2 4.6 5.1 7.7 5.3 9.9 3.1z"/></svg>';
/** A small sign of what kind of thing it is, and its word for a screen reader. */
const SIGNS: Partial<Record<Item["kind"], [string, string]>> = {
  page: ["Page", page], newsletter: ["Newsletter", page], note: ["Note", page], doc: ["File", page], legacy: ["Card", page],
  sketch: ["Sketch", ICONS.plan], sheet: ["Drawing", ICONS.plan], shopdrawing: ["Drawings", ICONS.plan], layout: ["Layout", ICONS.plan], reference: ["Book page", ICONS.plan],
  model: ["Model", model], list: ["List", ICONS.list], table: ["Table", ICONS.table], answer: ["Answer", answer], image: ["Picture", picture],
  built: ["Built page", built],
};

/** "Today", "Yesterday", then "Mon 1 Dec" (with the year when it isn't this one). */
export function dayOf(at: number, now = Date.now()) {
  const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  const d = new Date(at);
  return d.toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short", ...(d.getFullYear() !== new Date(now).getFullYear() ? { year: "numeric" } : {}) }).replace(",", "");
}

/** The pages an item takes in the viewer: a set of shop drawings is a page per sheet (phone/render.ts pagesOf). */
const pagesIn = (item: Item) => item.kind === "shopdrawing" && item.payload.sheet === undefined ? item.payload.sheets.length : 1;
/** How many things either side of the one he taps go into the viewer with it (each is drawn when the set opens). */
const NEAR = 4;

export function createMade(h: Hooks) {
  const { body } = h;
  let items: Item[] = [], by: Record<string, string | null> = {}, shown: Item[] = [];
  /** Where he was in the list when he opened something from it: the viewer closing brings him back there. */
  let back: { find: string; scroll: number } | null = null;

  async function open(again: { find: string; scroll: number } | null = null) {
    back = null;
    h.show("Made", "made");
    body.innerHTML = `<div class="team-made-find"><input type="search" aria-label="Find by name" placeholder="Find by name" enterkeyhint="search" autocomplete="off" autocapitalize="off" spellcheck="false"></div><div class="team-made-list"><p class="team-made-empty">Getting what the team has made…</p></div>`;
    const input = body.querySelector("input")!, list = body.querySelector<HTMLElement>(".team-made-list")!;
    input.value = again?.find ?? "";
    try {
      const fixture = h.fixture();
      const reply = fixture ? { items: [fixture.plan], made_by: { [fixture.plan.id]: "pebble" } } : await h.request("/api/items?limit=200");
      if (!h.showing("made")) return;
      items = reply.items.filter(isMade).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.seq - a.seq);
      by = reply.made_by ?? {};
    } catch { if (h.showing("made")) { list.replaceChildren(); h.error("Couldn't get what the team has made. Close this and try again."); } return; }
    const paint = () => {
      const words = input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      shown = items.filter(item => words.every(word => item.title.toLowerCase().includes(word)));
      if (!shown.length) { list.innerHTML = `<p class="team-made-empty">${items.length ? "Nothing with that name." : "Nothing made yet."}</p>`; return; }
      let html = "", day = "";
      shown.forEach((item, at) => {
        const made = Date.parse(item.created_at), heading = dayOf(made);
        if (heading !== day) { html += `${day ? "</ul>" : ""}<h3 class="team-made-day">${esc(heading)}</h3><ul class="team-made-rows">`; day = heading; }
        const [word, sign] = SIGNS[item.kind] ?? ["Thing", page], maker = h.bots().find(b => b.id === by[item.id]);
        html += `<li><button type="button" class="team-made-row" data-at="${at}"><span class="team-made-sign" aria-hidden="true">${sign}</span><span class="team-made-words"><b>${esc(item.title)}</b><small><span class="team-hidden">${esc(word)}, </span>${maker ? `<span class="team-made-face" aria-hidden="true">${face(maker.look)}</span>${esc(maker.name)} · ` : ""}${esc(timeOf(item.created_at))}</small></span>${item.pinned ? `<span class="team-made-pin" role="img" aria-label="Pinned">${pin}</span>` : ""}</button></li>`;
      });
      list.innerHTML = html + "</ul>";
      list.querySelectorAll<HTMLButtonElement>("[data-at]").forEach(row => row.onclick = () => go(Number(row.dataset.at), input.value));
    };
    input.oninput = () => { paint(); body.scrollTop = 0; };
    paint();
    if (again) body.scrollTop = again.scroll;
  }

  function go(at: number, find: string) {
    back = { find, scroll: body.scrollTop };
    // A page a bot built opens on its own: it takes every touch, so there is no swiping on from it; and none is put
    // beside other things (each would start running as the set opens).
    if (shown[at].kind === "built") { h.close(); h.open([shown[at]], 0); return; }
    const near = shown.filter((item, i) => i === at || item.kind !== "built"), here = near.indexOf(shown[at]);
    const from = Math.max(0, Math.min(here - NEAR, near.length - (NEAR * 2 + 1))), set = near.slice(from, from + NEAR * 2 + 1);
    const index = set.slice(0, here - from).reduce((n, item) => n + pagesIn(item), 0);
    h.close(); h.open(set, index);
  }

  // The viewer closing (by a swipe down, its close button, or being asked): back to the list where he was, unless
  // something else of the team's is open by then.
  const pull = document.getElementById("pull");
  if (pull) new MutationObserver(() => {
    if (!back || pull.classList.contains("open")) return;
    const again = back; back = null;
    if (!h.showing()) void open(again);
  }).observe(pull, { attributes: true, attributeFilter: ["class"] });

  return { open };
}
