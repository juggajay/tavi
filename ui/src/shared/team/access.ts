// Access to his PC on the phone (src/hq/pc): a band under the top bar while it is open ("Pebble has access to your PC ·
// 42 min left", What it did, Close, and Hand back when he has taken the mouse and keyboard); a bot's ask with Open and
// No; the sheet that opens it with his PIN, from the shield or the ask; and "What it did". He opens all of it or nothing:
// the sheet asks only which bot (when more than one could have it), for how long, and his PIN.
import "./access.css";
import type { HqAccess, HqAccessRecord } from "../../../../src/shared/protocol";
import { accessWarning, askWords, backgroundNote, bandWords, LONGER_PIN, timeName, TIMES, type Minutes } from "../../../../src/hq/pc/words";
import { esc } from "../items/describe";

type Sheet = {
  show(title: string, mode: string): void; close(): void; body: HTMLElement; error(text: string): void;
  /** The team's own request: GET without data, else the method given; throws the PC's own words when refused. */
  request(url: string, data?: unknown, method?: string): Promise<any>;
  name(bot: string): string;
  /** Which sheet is open now ("" when none). */
  mode(): string;
  /** The bot he is talking to ("" when none): the sheet chooses it unless a bot asked. */
  talking(): string;
  /** Access or a bot's ask changed (the conversation shows the ask's Open and No on its line). */
  changed(): void;
};
const ROUTE = "/api/hq/pc-access";

export function createPhoneAccess(root: HTMLElement, app: HTMLElement, s: Sheet) {
  const band = document.createElement("div"); band.className = "team-access"; band.hidden = true;
  root.querySelector(".team-band")!.after(band);
  let access: HqAccess | null = null, ticking: ReturnType<typeof setInterval> | undefined, shownRecord = "";
  // Counted from what the PC says is left when it said it, not the phone's own clock (which may differ from the PC's).
  let until: number | null = null;
  const words = () => access?.grant ? bandWords(s.name(access.grant.bot), { until, finishing: access.grant.finishing }, Date.now()) : "";

  function paint() {
    const grant = access?.grant, asked = access?.asked;
    band.hidden = !grant && !asked;
    app.classList.toggle("team-accessing", !band.hidden);
    clearInterval(ticking); ticking = undefined;
    if (band.hidden) { band.replaceChildren(); return; }
    band.dataset.state = grant ? "open" : "ask";
    // Cua Driver's hands work in the background: moving the mouse does not stop everything, so the band says what does.
    const note = grant && access!.cuaReady ? backgroundNote(access!.handsMode) : "";
    band.innerHTML = (asked ? `<div class="team-access-row" data-ask><p role="status">${esc(askWords(s.name(asked.bot), asked))}</p><div class="team-access-acts"><button type="button" data-open-ask>Open</button><button type="button" data-no>No</button></div></div>` : "")
      + (grant ? `<div class="team-access-row" data-grant><p role="status" aria-label="Access to your PC">${esc(words())}</p><div class="team-access-acts">${access!.hands.ownerHasControl ? '<button type="button" data-hand-back>Hand back</button>' : ""}<button type="button" data-record>What it did</button><button type="button" data-close>Close</button></div>${note ? `<small class="team-access-note" data-background>${esc(note)}</small>` : ""}</div>` : "");
    band.querySelector<HTMLButtonElement>("[data-open-ask]")?.addEventListener("click", () => asked && sheet({ bot: asked.bot, minutes: asked.minutes }));
    band.querySelector<HTMLButtonElement>("[data-no]")?.addEventListener("click", () => void act("/decline", "POST"));
    band.querySelector<HTMLButtonElement>("[data-hand-back]")?.addEventListener("click", () => void act("/hand-back", "POST"));
    band.querySelector<HTMLButtonElement>("[data-record]")?.addEventListener("click", () => grant && void record(grant.id));
    band.querySelector<HTMLButtonElement>("[data-close]")?.addEventListener("click", () => void act("", "DELETE"));
    // The time left counts down here; the PC closes it when the time is up.
    if (until !== null) ticking = setInterval(() => { const line = band.querySelector<HTMLElement>("[data-grant] p"); if (line && access?.grant) line.textContent = words(); }, 1000);
  }
  async function act(path: string, method: string) {
    band.querySelectorAll("button").forEach(b => b.disabled = true);
    try { accept(await s.request(ROUTE + path, {}, method)); }
    catch (e) { if (!s.mode()) s.show("Access to your PC", "access-error"); s.error((e as Error).message); paint(); }
  }
  function accept(value: unknown) {
    if (!value || typeof value !== "object" || !("grant" in value)) return;
    const before = access?.recorded;
    access = value as HqAccess;
    until = access.grant && typeof access.left === "number" ? Date.now() + access.left : null;
    paint();
    s.changed();
    if (s.mode() === "access-record" && shownRecord && access.recorded !== before) void record(shownRecord, true);
  }

  /** The sheet that opens access: which bot (only when more than one could have it), for how long, and his PIN. */
  async function sheet(start: { bot?: string; minutes?: Minutes } = {}) {
    s.show("Open access to your PC", "access");
    s.body.innerHTML = `<p class="team-muted">Checking…</p>`;
    let state: HqAccess & { bots: { id: string; name: string }[] };
    try { state = await s.request(ROUTE); }
    catch (e) { s.body.replaceChildren(); s.error((e as Error).message); return; }
    if (s.mode() !== "access") return;
    if (!state.pinSet) { s.body.innerHTML = `<p>Choose a PIN first: access to your PC opens only with your PIN. On the PC, tap the shield and choose Open access to this PC. It asks you to choose one there.</p>`; return; }
    if (!state.bots.length) { s.body.innerHTML = `<p>No bot has the PC tools yet. Ask the main bot to add This PC to a bot's job card.</p>`; return; }
    // The bot that asked; else the one he is talking to; else the first that can have it.
    const can = (id?: string) => !!id && state.bots.some(b => b.id === id);
    const bot = can(start.bot) ? start.bot! : can(s.talking()) ? s.talking() : state.bots[0].id, minutes = start.minutes === undefined ? 15 : start.minutes;
    const named = (id: string) => state.bots.find(b => b.id === id)?.name ?? "The bot";
    const option = (name: string, value: string, on: boolean, title: string) => `<label class="team-access-option"><input type="radio" name="${name}" value="${esc(value)}" ${on ? "checked" : ""}><span><b>${esc(title)}</b></span></label>`;
    s.body.innerHTML = `<form class="team-access-form">`
      + (state.bots.length > 1 ? `<fieldset><legend>Which bot</legend>${state.bots.map(b => option("bot", b.id, b.id === bot, b.name)).join("")}</fieldset>` : "")
      + `<p class="team-warning" data-warning>${esc(accessWarning(named(bot)))}</p>`
      + `<fieldset><legend>For how long</legend><div class="team-access-times">${TIMES.map(m => option("minutes", String(m), m === minutes, timeName(m))).join("")}</div></fieldset>`
      + `<label for="team-access-pin">PIN</label><input id="team-access-pin" type="password" inputmode="numeric" autocomplete="off" maxlength="12" required>`
      + `<p class="team-muted" data-longer hidden>${esc(LONGER_PIN)}</p>`
      + `<button class="team-primary">Open access</button></form>`;
    const form = s.body.querySelector<HTMLFormElement>("form")!, pin = form.querySelector<HTMLInputElement>("#team-access-pin")!;
    const chosen = (name: string) => form.querySelector<HTMLInputElement>(`input[name="${name}"]:checked`)?.value ?? "";
    const which = () => chosen("bot") || bot;
    const hints = () => {
      form.querySelector<HTMLElement>("[data-warning]")!.textContent = accessWarning(named(which()));
      form.querySelector<HTMLElement>("[data-longer]")!.hidden = !/^\d{4,7}$/.test(pin.value);
    };
    form.addEventListener("change", hints); pin.addEventListener("input", hints); hints();
    form.onsubmit = async e => {
      e.preventDefault();
      const value = pin.value; pin.value = ""; hints();
      const button = form.querySelector<HTMLButtonElement>(".team-primary")!; button.disabled = true;
      try {
        // All of it: files, commands, his screen, mouse and keyboard, with every set of hands that is set up.
        accept(await s.request(ROUTE, { bot: which(), level: 3, minutes: chosen("minutes") === "null" ? null : Number(chosen("minutes")), pin: value }));
        s.close();
      } catch (err) { s.error((err as Error).message); pin.focus(); }
      finally { button.disabled = false; }
    };
  }

  /** "What it did": one time access was open, or the last few. */
  async function record(which: string, again = false) {
    if (!again) s.show("What it did", "access-record");
    shownRecord = which;
    let records: HqAccessRecord[];
    try {
      const value = await s.request(which === "recent" ? `${ROUTE}/record` : `${ROUTE}/record?access=${encodeURIComponent(which)}`);
      records = value.access ? [value.access] : value.accesses ?? [];
    } catch (e) { if (s.mode() === "access-record") s.error((e as Error).message); return; }
    if (s.mode() !== "access-record" || shownRecord !== which) return;
    const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    s.body.innerHTML = records.length ? records.map(r => `<section class="team-access-record"><h3>${esc(`${r.botName} · opened ${time(r.openedAt)} from ${r.from === "phone" ? "the phone" : "the PC"}${r.closedAt ? ` · closed ${time(r.closedAt)}${r.closedWords ? `: ${r.closedWords.toLowerCase()}` : ""}` : " · open now"}`)}</h3>`
      + (r.lines.length ? `<ol>${r.lines.map(l => `<li data-state="${esc(l.state)}" data-kind="${esc(l.kind)}"><time>${esc(time(l.ts))}</time><span>${esc(l.words + (l.state === "failed" ? " (didn't finish)" : l.state === "running" ? " (doing it now)" : ""))}</span></li>`).join("")}</ol>` : `<p class="team-muted">Nothing done on your PC yet.</p>`) + `</section>`).join("")
      : `<p class="team-muted">No bot has used your PC yet.</p>`;
  }
  return { accept, sheet, record,
    /** A bot's ask waiting for him, as its line in the conversation reads. */
    pending: () => access?.asked ? { bot: access.asked.bot, text: askWords(s.name(access.asked.bot), access.asked) } : null,
    /** Open from the ask's line: the sheet filled in from the ask. */
    openAsk() { const a = access?.asked; if (a) void sheet({ bot: a.bot, minutes: a.minutes }); },
    decline: () => act("/decline", "POST"),
  };
}
export type PhoneAccess = ReturnType<typeof createPhoneAccess>;
