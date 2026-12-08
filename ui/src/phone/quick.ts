import { DAYS } from "../shared/palette";
import type { Settings, Item } from "../../../src/shared/protocol";
import type { Voice } from "../shared/voice";

// The options sheet is only needed after a long press.
export function quickHtml(settings: Settings, onCall: boolean, alerts: boolean) {
  const sound = settings["ui.sound"] !== false;
  const mode = settings["ui.pebble_colour_mode"] === "fixed" ? String(settings["ui.pebble_fixed_colour"]) : "daily";
  const override = settings["ui.colour_override"] as { colour: string; until: string } | null;
  const active = override && new Date(override.until) > new Date() ? override.colour : mode;
  return `${onCall ? '<button class="quick-row end" type="button" data-q="end">End call</button>' : ""}
    <button class="quick-row" type="button" data-q="sound">Sound<span class="v">${sound ? "On" : "Off"}</span></button>
    <button class="quick-row" type="button" data-q="talk" aria-pressed="${settings["ui.tap_to_talk"] === true}">Tap to talk<span class="v">${settings["ui.tap_to_talk"] === true ? "On" : "Off"}</span></button>
    <button class="quick-row" type="button" data-q="pebble3d" aria-pressed="${settings["ui.pebble_3d"] !== false}">3D Pebble<span class="v">${settings["ui.pebble_3d"] !== false ? "On" : "Off"}</span></button>
    <button class="quick-row" type="button" data-q="reallook" aria-pressed="${settings["ui.model_real_look"] !== false}">Real wood in 3D<span class="v">${settings["ui.model_real_look"] !== false ? "On" : "Off"}</span></button>
    <button class="quick-row" type="button" data-q="groceries">Grocery settings</button>
    ${alerts ? '<button class="quick-row" type="button" data-q="alerts">Turn on alerts</button>' : ""}
    <div class="quick-label" id="quick-theme">Light or dark</div><div class="quick-theme" role="group" aria-labelledby="quick-theme">${([["system", "Auto"], ["light", "Light"], ["dark", "Dark"]] as const).map(([value, words]) => `<button type="button" data-theme-choice="${value}" aria-pressed="${String(settings["ui.theme"] ?? "system") === value}">${words}</button>`).join("")}</div>
    <div class="quick-label">Pebble's colour</div><div class="swatches">
    <button class="swatch-daily" type="button" data-colour="daily" aria-pressed="${active === "daily"}">Changes each day</button>
    ${[1,2,3,4,5,6,0].map(i => DAYS[i]).map(d => `<button class="swatch" type="button" data-colour="${d.name.toLowerCase()}" aria-label="${d.name}" aria-pressed="${active === d.name.toLowerCase()}" style="background:${d.base}"></button>`).join("")}</div>`;
}

const bound = new WeakSet<HTMLElement>();
export function bindQuick(body: HTMLElement, h: { settings: () => Settings; voice: Voice; close: () => void; save: (patch: Settings) => Promise<unknown>; alerts: () => Promise<void>; refresh: () => void; show: (items: Item[]) => void }) {
  if (bound.has(body)) return;
  bound.add(body);
  body.addEventListener("click", async e => {
    const b = (e.target as Element).closest<HTMLButtonElement>("button"); if (!b) return;
    if (b.dataset.q === "end") { h.voice.end("Bye for now. Tap me when you need me."); h.close(); }
    else if (b.dataset.q === "sound") { await h.save({ "ui.sound": h.settings()["ui.sound"] === false }); h.refresh(); }
    else if (b.dataset.q === "talk") { await h.save({ "ui.tap_to_talk": h.settings()["ui.tap_to_talk"] !== true }); h.refresh(); }
    else if (b.dataset.q === "pebble3d") { await h.save({ "ui.pebble_3d": h.settings()["ui.pebble_3d"] === false }); h.refresh(); }
    else if (b.dataset.q === "reallook") { await h.save({ "ui.model_real_look": h.settings()["ui.model_real_look"] === false }); h.refresh(); }
    else if (b.dataset.q === "alerts") { await h.alerts(); h.close(); }
    else if (b.dataset.themeChoice) { await h.save({ "ui.theme": b.dataset.themeChoice }); h.refresh(); }
    else if (b.dataset.q === "groceries") {
      h.close(); const now = new Date().toISOString();
      h.show([{ id: "home-settings", kind: "home", title: "Grocery settings", source: "Your choice", payload: { view: "settings" }, origin: "answer", job_id: null, seq: 0, created_at: now, shown_at: now, pinned: false }]);
    }
    else if (b.dataset.colour) {
      const colour = b.dataset.colour;
      await h.save(colour === "daily" ? { "ui.pebble_colour_mode": "daily", "ui.colour_override": null } : { "ui.pebble_colour_mode": "fixed", "ui.pebble_fixed_colour": colour, "ui.colour_override": null });
      h.refresh();
    }
  });
}
