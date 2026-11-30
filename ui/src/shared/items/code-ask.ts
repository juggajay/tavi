import type { CodeAsk } from "../../../../src/logins/code-shape";
import "./code-ask.css";

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = "") => {
  const node = document.createElement(tag); node.textContent = text; node.className = cls; return node;
};
export function codeAskView(host: HTMLElement, initial: CodeAsk, id: string) {
  const root = el("section", "", "code-card"); host.append(root);
  const base = `/api/hq/bots/${encodeURIComponent(initial.bot)}/code-asks/${encodeURIComponent(id)}`;
  let state = initial, closed = false, busy = false, url = "", generation = 0;
  let field: HTMLInputElement | undefined, imageWork: AbortController | undefined;
  const picture = el("div", "", "code-picture"), message = el("p", "", "code-message"); message.role = "status";
  const actions = el("div", "", "code-actions"), form = el("form");
  const look = el("button", "Look again"); look.type = "button";
  const removePicture = () => { generation++; imageWork?.abort(); imageWork = undefined; if (url) URL.revokeObjectURL(url); url = ""; picture.replaceChildren(); };
  const clear = () => { if (field) field.value = ""; };
  const render = () => {
    clear(); form.replaceChildren(); field = undefined;
    message.textContent = state.message || (state.practice ? "Practice: nothing can be typed from this card." : "Use the code sent by this site. It goes only to this bot's browser.");
    root.classList.toggle("code-practice", state.practice);
    if (state.state === "open") {
      const label = el("label", "Code"); field = el("input"); field.type = "password";
      field.autocomplete = "one-time-code"; field.inputMode = "text"; field.minLength = 4; field.maxLength = 12;
      field.pattern = "[A-Za-z0-9]{4,12}"; field.required = true; field.spellcheck = false; field.disabled = state.practice;
      field.setAttribute("autocapitalize", "off"); field.setAttribute("aria-label", "Code"); label.append(field);
      const submit = el("button", "Type it in"); submit.type = "submit"; submit.disabled = state.practice;
      actions.replaceChildren(submit); form.append(label, actions);
    }
    look.disabled = busy || state.state === "typing";
  };
  async function readState() {
    const response = await fetch(base, { cache: "no-store", redirect: "error" });
    if (!response.ok) throw new Error();
    return await response.json() as CodeAsk;
  }
  async function showPicture(again = false) {
    removePicture(); const version = generation;
    imageWork = new AbortController(); picture.append(el("p", "Looking at the screen..."));
    try {
      const response = await fetch(base + "/picture" + (again ? "?again=1" : ""), { cache: "no-store", redirect: "error", signal: imageWork.signal });
      if (!response.ok) throw new Error();
      const blob = await response.blob();
      if (closed || generation !== version) return;
      url = URL.createObjectURL(blob); const img = el("img"); img.src = url; img.alt = `${state.botName}'s screen`; picture.replaceChildren(img);
    } catch { if (!closed && generation === version) picture.replaceChildren(el("p", "The picture could not be read. Choose Look again.")); }
  }
  root.append(el("span", initial.practice ? "PRACTICE" : "ONLY YOU TYPE THIS", "code-eyebrow"), el("h1", "Texted code"),
    el("p", `${initial.botName} is waiting at ${initial.site}.`, "code-site"), message, picture, look, form);
  render();
  look.onclick = () => { void showPicture(true); };
  form.onsubmit = event => {
    event.preventDefault();
    if (busy || state.practice || state.state !== "open" || !field?.reportValidity()) return;
    let code = field.value; clear(); removePicture(); busy = true;
    state = { ...state, state: "typing", message: "Typing your code..." }; render();
    void (async () => {
      try {
        const request = fetch(base, { method: "POST", cache: "no-store", redirect: "error", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }) });
        code = "";
        const response = await request, result = await response.json();
        if (closed) return;
        state = response.ok ? result : { ...state, state: "done", message: result.error || "The code could not be typed. Ask for a new code card." };
      } catch { state = { ...state, state: "done", message: "The reply did not arrive. Ask the bot to check before asking for a new code card." }; }
      finally { code = ""; busy = false; if (!closed) render(); }
    })();
  };
  const refresh = async (opening = false) => {
    if (closed || busy) return;
    try {
      const next = await readState(); if (closed || busy) return;
      if (next.state !== state.state || next.message !== state.message) { state = next; if (state.state !== "open") removePicture(); render(); }
      if (opening && next.state === "open") void showPicture();
    } catch { if (opening && !closed) { state = { ...state, state: "done", message: "Connect to check this code card before typing." }; render(); } }
  };
  void refresh(true);
  const timer = setInterval(() => { void refresh(); }, 2000);
  const onHide = () => { clear(); if (document.hidden) removePicture(); };
  window.addEventListener("pagehide", onHide); document.addEventListener("visibilitychange", onHide);
  return () => { closed = true; clearInterval(timer); clear(); removePicture(); window.removeEventListener("pagehide", onHide); document.removeEventListener("visibilitychange", onHide); root.remove(); };
}
export function phoneView(host: HTMLElement, payload: CodeAsk, id: string) {
  if (!host.isConnected) return;
  const destroy = codeAskView(host, payload, id);
  const observer = new MutationObserver(() => { if (!host.isConnected) { observer.disconnect(); destroy(); } });
  observer.observe(document.body, { childList: true, subtree: true });
}
