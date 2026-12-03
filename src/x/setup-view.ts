import type { FileSetupPayload } from "../files/setup-shape.js";

type XState = { has_key: boolean; allowance: number; read_today: number; left_today: number; price_each: number };

/** The X part of File and travel settings. The key goes only to this PC's own route and leaves the field at once;
 *  afterwards the card shows only whether one is kept. All returned words go into text nodes. */
export function xSettingsForm(payload: FileSetupPayload, signal: AbortSignal) {
  let closed = false;
  const el = <K extends keyof HTMLElementTagNameMap>(kind: K, text?: string) => { const n = document.createElement(kind); if (text) n.textContent = text; return n; };
  const action = (text: string) => { const n = el("button", text); n.style.cssText = "padding:10px 16px;border:1px solid #28546a;border-radius:10px;min-height:44px;cursor:pointer;justify-self:start;background:#28546a;color:white"; return n; };
  const form = el("form");
  form.style.cssText = "display:grid;gap:12px;max-width:640px;margin:auto;padding:16px";
  const field = (label: string, input: HTMLInputElement) => { const wrap = el("label", label); input.setAttribute("aria-label", label); if (input.type === "checkbox") { input.style.cssText = "width:20px;height:20px;flex-shrink:0"; wrap.style.cssText = "display:flex;flex-direction:row;gap:10px;align-items:center;justify-content:flex-start;text-align:left"; wrap.prepend(input); } else { wrap.style.cssText = "display:grid;gap:6px"; input.style.cssText = "font:inherit;padding:10px;width:100%;box-sizing:border-box"; wrap.append(input); } form.append(wrap); };
  form.append(el("h3", "X search"), el("p", "Lets your bots search X for what people and organisations are saying. It needs your own X key: the bearer key of an app in X's developer console. Type it here yourself and never give it to a bot. X charges for every post read, so set how many may be read in a day."));
  const key = el("input"); key.type = "password"; key.autocomplete = "off"; field("Your X key (leave empty to keep it)", key);
  const keyState = el("p"); form.append(keyState);
  const remove = el("input"); remove.type = "checkbox"; field("Remove the saved X key", remove);
  const allowance = el("input"); allowance.type = "number"; allowance.min = "50"; allowance.max = "2000"; allowance.step = "10"; field("Posts read a day, at most (50 to 2,000)", allowance);
  const cost = el("p"), today = el("p"), status = el("p");
  const save = action("Save X settings"); save.type = "submit";
  const check = action("Check the key"); check.type = "button";
  form.append(cost, today, save, check, status);
  let price = 0;
  const showCost = () => { const n = Number(allowance.value); cost.textContent = price && n > 0 ? `About US$${(n * price).toFixed(2)} a day at most for posts, at X's listed price of about US$${price} for each post read. X may also charge for account details, about twice a post each. X sets the prices and may change them: the usage page in X's developer console is the true figure.` : ""; };
  const show = (s: XState) => {
    if (closed) return;
    price = s.price_each; allowance.value = String(s.allowance); showCost();
    keyState.textContent = s.has_key ? "An X key is kept in the protected secrets store." : "No X key is saved.";
    today.textContent = `Read today: ${s.read_today.toLocaleString("en-AU")} of ${s.allowance.toLocaleString("en-AU")} posts. The count starts again at midnight.`;
  };
  const api = async (url: string, init?: RequestInit) => {
    const r = await fetch(url, { ...init, signal });
    const data = await r.json(); if (!r.ok) throw new Error(data.error || "This request could not finish."); return data;
  };
  const error = (e: unknown) => { if (!closed) status.textContent = e instanceof Error ? e.message : "This request could not finish."; };
  allowance.oninput = showCost;
  form.onsubmit = event => {
    event.preventDefault(); if (payload.practice) return;
    const entered = key.value; key.value = "";
    save.disabled = true;
    void api("/api/hq/x-setup", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: entered, remove_key: remove.checked, allowance: Number(allowance.value) }) })
      .then(data => { show(data); status.textContent = "X settings saved."; remove.checked = false; }).catch(error).finally(() => { if (!closed) save.disabled = false; });
  };
  check.onclick = () => {
    if (payload.practice) return;
    check.disabled = true; status.textContent = "Asking X for ten posts to check the key";
    void api("/api/hq/x-setup/check", { method: "POST" }).then(data => { if (!closed) status.textContent = data.message; return api("/api/hq/x-setup").then(show); })
      .catch(error).finally(() => { if (!closed) check.disabled = false; });
  };
  if (payload.practice) for (const control of [key, remove, allowance, save, check]) control.disabled = true;
  void api("/api/hq/x-setup").then(show).catch(error);
  return { form, close: () => { closed = true; key.value = ""; } };
}
