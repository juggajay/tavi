// Make… beside a 3D model: one button and one small menu of what can be made from the model on screen (shop drawings,
// cut list, cutting layout, labels, the pulled-apart view). Choosing one sends the bot that made the model a plain
// request naming this exact item, through the app's own way of sending his messages (the host's send), so it shows in
// the conversation as his and waits its turn like any message. Which entries show, and the words, come from
// src/shared/model3d/make.ts. Used on the model's own bar (desktop and phone, opening above it) and in the desktop's
// project space (with its tools, opening beside them). Loaded with the viewer or the space, never in the phone's first load.
import "./make-menu.css";
import { MAKE_LABEL, makeAsked, makeChoices, makeRequest, modelMaker, type MakeKind, type MakeModel } from "../../../../src/shared/model3d/make";

/** Who gets the request (a bot's id and name; neither when there is no team, for the one assistant), or why it can't go. */
export type MakeTarget = { bot?: string; name?: string } | { refusal: string };
export type MakeHost = {
  /** Asked when the menu opens and again on choosing: the model's maker if it is on the team, else the bot he is with. */
  target(maker: string | null): MakeTarget;
  /** Send the words as his message to that bot. Rejects with a plain sentence when it was not taken. */
  send(text: string, bot?: string): Promise<void>;
};
export type MakeOpts = { item: MakeModel; host: MakeHost };

/** A sheet with lines: things made from the model. The bar's own size and stroke. */
export const MAKE_ICON = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11.5 2.5H5.5a1.5 1.5 0 0 0-1.5 1.5v12a1.5 1.5 0 0 0 1.5 1.5h9a1.5 1.5 0 0 0 1.5-1.5V7Z"/><path d="M11.5 2.5V7H16M7 10.5h6M7 13.5h4"/></svg>';

let count = 0;
/** The button for the model's bar, ready to use, and what takes it away; null when nothing can be made from this model. */
export function makeButton(o: MakeOpts): { button: HTMLButtonElement; off: () => void } | null {
  if (!makeChoices(o.item).length) return null;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "m3-btn mk-btn";
  button.innerHTML = `${MAKE_ICON}<span>Make…</span>`;
  return { button, off: attachMake(button, o, "above") };
}

/**
 * Give a button the menu. above: the menu opens over the button (the bar under the model); beside: it opens to the right
 * of the column of tools the button is in (the project space). Returns what takes it away again.
 */
export function attachMake(button: HTMLButtonElement, o: MakeOpts, place: "above" | "beside" = "above"): () => void {
  const kinds = makeChoices(o.item), id = `mk-menu-${++count}`;
  let menu: HTMLElement | null = null, said: HTMLElement | null = null, saidTimer: ReturnType<typeof setTimeout> | undefined;
  button.setAttribute("aria-haspopup", "menu");
  button.setAttribute("aria-expanded", "false");
  button.setAttribute("aria-label", "Make from this model");
  // what the menu and the line after it sit in: the viewer, or the project space over it
  const layer = () => button.closest<HTMLElement>(".space, .m3") ?? button.parentElement ?? document.body;
  const items = () => [...(menu?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])];

  /** Put a box over the button (or beside its column), inside the layer, never past its edges. */
  function placeBox(box: HTMLElement) {
    const host = layer().getBoundingClientRect(), b = button.getBoundingClientRect(), w = box.offsetWidth, h = box.offsetHeight;
    let left: number, top: number;
    if (place === "beside") {
      // level with the button's foot, growing upward beside the column: clear of the pick card under the column
      const column = (button.closest(".space-rail") ?? button).getBoundingClientRect();
      left = column.right - host.left + 8;
      top = Math.min(b.bottom - host.top - h, host.height - h - 12);
    } else {
      // over the whole row of buttons (on a narrow phone it wraps), so none of the others is covered
      const row = (button.closest(".m3-bar") ?? button).getBoundingClientRect();
      left = b.left - host.left + b.width / 2 - w / 2;
      top = Math.min(b.top, row.top) - host.top - h - 8;
      if (top < 8) top = b.bottom - host.top + 8; // no room above: under it
    }
    box.style.left = `${Math.round(Math.max(8, Math.min(left, host.width - w - 8)))}px`;
    box.style.top = `${Math.round(Math.max(8, top))}px`;
  }

  function open(focus: "first" | "last" = "first") {
    if (menu) return;
    hideSaid();
    const to = o.host.target(modelMaker(o.item));
    // nothing can be asked from here just now: say why straight away, rather than offer what can't go
    if ("refusal" in to) return showSaid(to.refusal, true);
    const name = to.name;
    menu = document.createElement("div");
    menu.className = "mk-menu";
    menu.id = id;
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", name ? `Ask ${name} to make` : "Make from this model");
    menu.innerHTML = `${name ? `<p class="mk-head" aria-hidden="true">Ask ${esc(name)} to make</p>` : ""}${kinds.map((k) => `<button type="button" role="menuitem" class="mk-item" data-make="${k}">${MAKE_LABEL[k]}</button>`).join("")}`;
    menu.addEventListener("click", (e) => {
      const pick = (e.target as Element).closest<HTMLElement>("[data-make]");
      if (pick) void choose(pick.dataset.make as MakeKind);
    });
    menu.addEventListener("keydown", onMenuKey);
    menu.addEventListener("focusout", (e) => {
      const next = e.relatedTarget as Node | null;
      if (next && !menu?.contains(next) && next !== button) close(false);
    });
    layer().append(menu);
    placeBox(menu);
    button.setAttribute("aria-expanded", "true");
    button.setAttribute("aria-controls", id);
    button.classList.add("is-open");
    addEventListener("keydown", onEscape, true);
    document.addEventListener("pointerdown", onOutside, true);
    addEventListener("resize", onResize);
    const all = items();
    (focus === "last" ? all.at(-1) : all[0])?.focus({ preventScroll: true });
  }
  function close(refocus = true) {
    if (!menu) return;
    menu.remove();
    menu = null;
    button.setAttribute("aria-expanded", "false");
    button.removeAttribute("aria-controls");
    button.classList.remove("is-open");
    removeEventListener("keydown", onEscape, true);
    document.removeEventListener("pointerdown", onOutside, true);
    removeEventListener("resize", onResize);
    if (refocus && button.isConnected) button.focus({ preventScroll: true });
  }
  // Escape closes the menu and nothing else: not the viewer, not the project space, not the page under it.
  function onEscape(e: KeyboardEvent) {
    if (e.key !== "Escape") return;
    if (!button.isConnected) return close(false);
    e.preventDefault();
    e.stopPropagation();
    close();
  }
  function onOutside(e: PointerEvent) {
    const t = e.target as Node;
    if (!button.isConnected || (!menu?.contains(t) && !button.contains(t))) close(false);
  }
  const onResize = () => close(false);
  // Up and down (and Tab) go through the entries, round and round; Home and End to the ends; Enter or Space chooses.
  function onMenuKey(e: KeyboardEvent) {
    const all = items(), at = all.indexOf(document.activeElement as HTMLButtonElement);
    let next = -1;
    if (e.key === "ArrowDown" || (e.key === "Tab" && !e.shiftKey)) next = (at + 1) % all.length;
    else if (e.key === "ArrowUp" || (e.key === "Tab" && e.shiftKey)) next = (at - 1 + all.length) % all.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = all.length - 1;
    if (next < 0) return;
    e.preventDefault();
    all[next]?.focus({ preventScroll: true });
  }

  async function choose(kind: MakeKind) {
    close();
    const to = o.host.target(modelMaker(o.item));
    if ("refusal" in to) return showSaid(to.refusal, true);
    try {
      await o.host.send(makeRequest(kind, o.item), to.bot);
      showSaid(makeAsked(kind, to.name), false);
    } catch (e) {
      showSaid(e instanceof Error && e.message ? e.message : "That didn't go through. Please try again.", true);
    }
  }
  /** One short line by the button: what was asked, or plainly why it couldn't be. */
  function showSaid(text: string, problem: boolean) {
    hideSaid();
    if (!button.isConnected) return;
    said = document.createElement("p");
    said.className = `mk-said${problem ? " is-problem" : ""}`;
    said.setAttribute("role", problem ? "alert" : "status");
    said.textContent = text;
    layer().append(said);
    placeBox(said);
    saidTimer = setTimeout(hideSaid, problem ? 7000 : 4000);
  }
  function hideSaid() {
    clearTimeout(saidTimer);
    said?.remove();
    said = null;
  }

  const onClick = () => (menu ? close() : open());
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    if (menu) items().at(e.key === "ArrowUp" ? -1 : 0)?.focus({ preventScroll: true });
    else open(e.key === "ArrowUp" ? "last" : "first");
  };
  button.addEventListener("click", onClick);
  button.addEventListener("keydown", onKey);
  return () => {
    close(false);
    hideSaid();
    button.removeEventListener("click", onClick);
    button.removeEventListener("keydown", onKey);
  };
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
