import type { LoginsPayload } from "../../../../src/logins/cardShape";
import type { Login } from "../../../../src/logins/shape";
import "./home.css";
import "./logins.css";

type Screen = { bots: { id: string; name: string; logins: Login[]; error: string }[] };
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = "") => {
  const node = document.createElement(tag); node.textContent = text; node.className = cls; return node;
};
async function request<T>(method = "GET", body?: unknown, tail = ""): Promise<T> {
  const response = await fetch(`/api/hq/logins${tail}`, { method, cache: "no-store", redirect: "error", headers: { "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "Saved logins could not finish. Check the safety switch.");
  return result;
}
export function loginsView(host: HTMLElement, payload: LoginsPayload) {
  const root = el("section", "", "home-card logins-card"); host.append(root);
  const error = el("p", "", "home-error"); error.role = "alert";
  root.append(el("h1", "Saved logins"), el("p", "Opening saved logins..."), error);
  let stopped = false, password: HTMLInputElement | undefined;
  const clear = () => { if (password) { password.value = ""; password.type = "password"; } };
  const run = async (fn: () => Promise<void>) => { error.textContent = ""; try { await fn(); } catch (e) { if (!stopped) error.textContent = (e as Error).message; } };
  const render = async (open = false) => {
    const screen = await request<Screen>(); if (stopped) return;
    clear();
    root.replaceChildren(el("span", "YOUR CHOICE", "home-eyebrow"), el("h1", "Saved logins"), el("p", "Each login belongs to one bot and one site.", "home-intro"), error);
    if (!screen.bots.length) { root.append(el("p", "Give a bot a computer before saving a login.")); return; }
    if (!screen.bots.some(b => b.logins.length)) root.append(el("p", "No saved logins yet.", "logins-empty"));
    for (const bot of screen.bots) {
      const group = el("section", "", "home-group"); group.append(el("h2", bot.name));
      if (bot.error) group.append(el("p", bot.error, "home-error"));
      for (const login of bot.logins) {
        const row = el("article", "", "logins-row");
        const details = el("div");
        if (login.kind === "login") details.append(el("b", login.label), el("span", login.origin), el("span", login.identifier), el("small", `${bot.name} · Saved ${new Date(login.created_at).toLocaleDateString()}`));
        else details.append(el("b", "Not a login"));
        const remove = el("button", "Remove"); remove.type = "button"; remove.disabled = !!payload.practice;
        remove.onclick = () => {
          const question = el("div", "", "logins-question"); question.role = "group"; question.setAttribute("aria-label", "Remove this login?");
          question.append(el("p", "Remove this login? The bot will have to be signed in by you again."));
          const yes = el("button", "Remove login"), no = el("button", "Keep login"); yes.type = no.type = "button";
          no.onclick = () => { question.remove(); remove.hidden = false; remove.focus(); };
          yes.onclick = () => { question.prepend(error); yes.disabled = true; void run(async () => {
            try { await request("DELETE", undefined, `/${encodeURIComponent(bot.id)}/${login.id}`); await render(); }
            finally { yes.disabled = false; }
          }); };
          question.append(no, yes); row.append(question); remove.hidden = true; no.focus();
        };
        row.append(details, remove); group.append(row);
      }
      root.append(group);
    }
    const details = el("details", "", "logins-add"); details.open = open;
    details.append(el("summary", "Add a login"));
    const form = el("form", "", "home-settings"); form.autocomplete = "off";
    const field = (name: string, input: HTMLInputElement | HTMLSelectElement) => { const label = el("label", name); input.setAttribute("aria-label", name); label.append(input); return label; };
    const choose = (options: [string, string][]) => { const select = el("select"); for (const [value, text] of options) { const option = el("option", text); option.value = value; select.append(option); } return select; };
    const input = (type: string, max: number, value = "") => { const node = el("input"); node.type = type; node.maxLength = max; node.required = true; node.value = value; node.autocomplete = "off"; return node; };
    const bot = choose(screen.bots.map(b => [b.id, b.name])); if (screen.bots.some(b => b.id === payload.bot)) bot.value = payload.bot!;
    const origin = input("url", 2000, payload.site); origin.placeholder = "https://www.example-basket.test"; origin.autocapitalize = "none"; origin.spellcheck = false;
    const label = input("text", 80, payload.label);
    const type = choose([["email", "Email"], ["phone", "Phone number"], ["username", "User name"]]);
    const identifier = input("text", 200); identifier.autocapitalize = "none"; identifier.spellcheck = false;
    identifier.inputMode = "email"; type.onchange = () => { identifier.inputMode = type.value === "email" ? "email" : type.value === "phone" ? "tel" : "text"; };
    password = input("password", 500); password.autocomplete = "off"; password.spellcheck = false; password.autocapitalize = "none";
    const secret = password;
    const show = el("input"); show.type = "checkbox"; show.setAttribute("aria-label", "Show password"); show.onchange = () => { secret.type = show.checked ? "text" : "password"; };
    const showLabel = el("label", "Show password", "logins-show"); showLabel.append(show);
    const save = el("button", "Save"); save.type = "submit";
    const actions = el("div", "", "logins-actions"); actions.append(save);
    form.append(field("Bot", bot), field("Site address", origin), field("Label", label), field("Sign in with", type), field("Email, phone number or user name", identifier), field("Password", secret), showLabel,
      el("p", "Kept locked on your PC. The bot never sees the password; it can only have it filled in on this site.", "home-footnote"), actions);
    actions.prepend(error);
    for (const node of [bot, origin, label, type, identifier, secret, show, save]) node.disabled = !!payload.practice;
    form.onsubmit = e => {
      e.preventDefault(); if (save.disabled) return;
      actions.prepend(error);
      save.disabled = true;
      // Read once, empty the box immediately, and never retry a save automatically.
      const sending = request("POST", { bot: bot.value, origin: origin.value, label: label.value, type: type.value, identifier: identifier.value, password: secret.value });
      clear(); show.checked = false;
      void run(async () => { try { await sending; await render(true); } finally { save.disabled = false; } });
    };
    details.append(form); root.append(details);
    details.ontoggle = () => { if (!details.open) clear(); };
  };
  const onHide = () => clear(); window.addEventListener("pagehide", onHide);
  void run(() => render(!!payload.site || !!payload.label));
  return () => { stopped = true; clear(); window.removeEventListener("pagehide", onHide); root.remove(); };
}
export function phoneView(host: HTMLElement, payload: LoginsPayload) {
  if (!host.isConnected) return;
  const destroy = loginsView(host, payload);
  const observer = new MutationObserver(() => { if (!host.isConnected) { observer.disconnect(); destroy(); } });
  observer.observe(document.body, { childList: true, subtree: true });
}
