import type { FileSetupPayload } from "./setup-shape.js";
import { xSettingsForm } from "../x/setup-view.js";

/** All returned words go into text nodes, including errors and recording names. */
export function fileSetupView(host: HTMLElement, payload: FileSetupPayload, card: string) {
  const controller = new AbortController(); let closed = false;
  const el = <K extends keyof HTMLElementTagNameMap>(kind: K, text?: string) => { const n = document.createElement(kind); if (text) n.textContent = text; return n; };
  const action = (text: string) => { const n = el("button", text); n.style.cssText = "padding:10px 16px;border:1px solid #28546a;border-radius:10px;min-height:44px;cursor:pointer;justify-self:start;background:#28546a;color:white"; return n; };
  const form = el("form"), status = el("p"), list = el("div");
  form.style.cssText = "display:grid;gap:12px;max-width:640px;margin:auto;padding:16px";
  const heading = el("h2", "File and travel settings"); form.append(heading);
  const help = el("p", "Travel stays off until you choose a service. The free public maps need no key and give ordinary driving times without live traffic; the other two need your own key and know the traffic. Recordings stay on this PC and need an installed speech program and model. Nothing is downloaded."); form.append(help);
  const field = (label: string, input: HTMLElement) => { const wrap = el("label", label); wrap.style.cssText = "display:grid;gap:6px"; input.setAttribute("aria-label", label); input.style.cssText = "font:inherit;padding:10px;width:100%;box-sizing:border-box"; if (input instanceof HTMLInputElement && input.type === "checkbox") { input.style.cssText = "width:20px;height:20px;flex-shrink:0"; wrap.style.cssText = "display:flex;flex-direction:row;gap:10px;align-items:center;justify-content:flex-start;text-align:left"; wrap.prepend(input); } else wrap.append(input); form.append(wrap); return wrap; };
  const provider = el("select"); for (const [value, label] of [["none", "None"], ["open", "Free public maps (no key, no live traffic)"], ["routes", "Routes API"], ["traffic", "Traffic API"]]) { const option = el("option", label); option.value = value; provider.append(option); } field("Routing service", provider);
  const key = el("input"); key.type = "password"; key.autocomplete = "off"; field("Your routing key (leave empty to keep it)", key);
  const keyState = el("p"); form.append(keyState);
  const remove = el("input"); remove.type = "checkbox"; field("Remove the selected service's saved key", remove);
  const program = el("input"); program.autocomplete = "off"; field("Installed speech program (.exe or .py)", program);
  const model = el("input"); model.autocomplete = "off"; field("Speech model file on this PC", model);
  const contract = el("p", "The speech program must accept one JSON spec path and return one timed JSON piece per line: start and end in seconds, and text. It must read m4a, mp3 and wav locally without downloads."); form.append(contract);
  const save = action("Save settings"); save.type = "submit"; form.append(save, status);
  const recordingHeading = el("h3", "Recordings"); form.append(recordingHeading);
  const input = el("input"); input.type = "file"; input.accept = ".m4a,.mp3,.wav"; field("Choose or drop a recording", input);
  const chosen = el("p"); form.append(chosen);
  const type = action("Type up recording"); type.type = "button"; type.disabled = true; form.append(type, list);
  let file = "";
  const api = async (url: string, init?: RequestInit) => {
    const r = await fetch(url, { ...init, signal: controller.signal });
    const data = await r.json(); if (!r.ok) throw new Error(data.error || "This request could not finish."); return data;
  };
  const error = (e: unknown) => { if (!closed) status.textContent = e instanceof Error ? e.message : "This request could not finish."; };
  const showJobs = (jobs: { id: string; source?: string; status: string; progress: string; error?: string }[]) => {
    list.replaceChildren();
    for (const job of jobs) {
      const row = el("p", `${job.source ? job.source + ": " : ""}${job.status}: ${job.progress || job.error || "Waiting"}`);
      if (["queued", "running"].includes(job.status)) { const stop = action("Stop"); stop.type = "button"; stop.disabled = payload.practice; stop.onclick = () => { void api(`/api/hq/recordings/${encodeURIComponent(job.id)}/stop`, { method: "POST" }).then(refresh).catch(error); }; row.append(" ", stop); }
      list.append(row);
    }
  };
  const refresh = async () => { const data = await api("/api/hq/file-setup"); if (!closed) showJobs(data.jobs); return data; };
  form.onsubmit = event => {
    event.preventDefault(); if (payload.practice) return;
    const entered = key.value; key.value = "";
    save.disabled = true;
    void api("/api/hq/file-setup", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ provider: provider.value, key: entered, remove_key: remove.checked, program: program.value, model: model.value }) }).then(data => { status.textContent = "Settings saved."; keyState.textContent = data.has_key ? "A key is kept in the protected secrets store." : "No routing key is saved for this service."; remove.checked = false; }).catch(error).finally(() => { if (!closed) save.disabled = false; });
  };
  const upload = async (selected: File) => {
    if (payload.practice) return;
    status.textContent = "Keeping the recording on this PC";
    const data = await api("/api/hq/recordings", { method: "POST", headers: { "x-file-name": encodeURIComponent(selected.name), "Content-Type": "application/octet-stream" }, body: selected });
    file = data.file; chosen.textContent = data.name; type.disabled = false; status.textContent = "Recording kept. Choose Type up recording when ready."; input.value = "";
  };
  input.onchange = () => { if (input.files?.[0]) void upload(input.files[0]).catch(error); };
  form.ondragover = event => { event.preventDefault(); };
  form.ondrop = event => { event.preventDefault(); if (event.dataTransfer?.files[0]) void upload(event.dataTransfer.files[0]).catch(error); };
  type.onclick = () => { type.disabled = true; void api(`/api/hq/recordings/${file}/type`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ card }) }).then(data => { status.textContent = data.message; return refresh(); }).catch(error).finally(() => { if (!closed) type.disabled = false; }); };
  const x = xSettingsForm(payload, controller.signal);
  host.replaceChildren(form, x.form);
  if (payload.practice) { for (const control of [provider, key, remove, program, model, save, input]) control.disabled = true; status.textContent = "Practice card: settings and files cannot be changed."; }
  void refresh().then(data => { if (closed) return; provider.value = data.provider; program.value = data.program; model.value = data.model; keyState.textContent = data.has_key ? "A key is kept in the protected secrets store." : "No routing key is saved for this service."; }).catch(error);
  const timer = setInterval(() => { void refresh().catch(error); }, 2000);
  const destroy = () => { closed = true; key.value = ""; x.close(); controller.abort(); clearInterval(timer); observer.disconnect(); form.remove(); x.form.remove(); };
  const observer = new MutationObserver(() => { if (!host.isConnected) destroy(); }); observer.observe(document.body, { childList: true, subtree: true });
  return destroy;
}
