import "./callbar.css";
import type { Voice, VoiceState } from "./voice";

export function callWord(state: VoiceState | string) {
  const words: Record<string, string> = { connecting: "Connecting", listening: "Listening", thinking: "Working", speaking: "Speaking", muted: "Muted", reconnecting: "Reconnecting", tap: "Tap to talk" };
  return words[state] ?? state;
}

/** One bar outside the phone's panels. Its own space keeps every bottom control reachable. */
export function createCallbar(voice: Voice, words?: { on: () => boolean; open: () => void }) {
  const bar = document.createElement("section");
  bar.className = "callbar";
  bar.setAttribute("aria-label", "Call");
  bar.hidden = true;
  bar.innerHTML = '<button type="button" data-call="face" aria-label="Talk"><span></span></button><span class="callbar-word" role="status" aria-live="polite"></span><button type="button" data-call="words" aria-label="Read the conversation" hidden><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 5.5h14a1.5 1.5 0 0 1 1.5 1.5v8.5A1.5 1.5 0 0 1 19 17h-6.2L8.5 20.5V17H5a1.5 1.5 0 0 1-1.5-1.5V7A1.5 1.5 0 0 1 5 5.5z"/></svg></button><button type="button" data-call="talk">Talk</button><button type="button" data-call="mute" aria-label="Mute">Mute</button><button type="button" data-call="stop" aria-label="Stop">Stop</button><button type="button" data-call="end" aria-label="End">End</button>';
  document.body.append(bar);
  const button = (name: string) => bar.querySelector<HTMLButtonElement>(`[data-call="${name}"]`)!;
  const status = bar.querySelector<HTMLElement>(".callbar-word")!;
  let faceKey = "";
  function render() {
    bar.hidden = !voice.on;
    document.body.classList.toggle("call-open", voice.on);
    document.dispatchEvent(new CustomEvent("call-presence", { detail: voice.on }));
    if (!voice.on) {
      if (bar.contains(document.activeElement)) (document.querySelector<HTMLElement>('.team-panel:not([hidden])') ?? document.getElementById("charBtn"))?.focus({ preventScroll: true });
      return;
    }
    bar.dataset.state = voice.state;
    status.textContent = callWord(voice.state) + (voice.state === "thinking" && voice.progress ? ` · ${voice.progress}` : "");
    button("words").hidden = !words?.on();
    button("mute").hidden = voice.tapToTalk;
    button("mute").setAttribute("aria-pressed", String(voice.muted));
    button("talk").hidden = !voice.tapToTalk;
    button("talk").textContent = voice.inputOpen ? "Finish" : "Talk";
    button("talk").setAttribute("aria-label", voice.inputOpen ? "Finish talking" : "Tap to talk");
    button("talk").setAttribute("aria-pressed", String(voice.inputOpen));
    const ready = !["connecting", "reconnecting"].includes(voice.state);
    for (const name of ["face", "mute", "talk", "stop"]) button(name).disabled = !ready;
    const chosen = document.querySelector<HTMLElement>('.team-face[aria-checked="true"]');
    const name = chosen?.getAttribute("aria-label")?.replace(/^Talk to /, "") ?? "Tavi";
    button("face").setAttribute("aria-label", `Talk to ${name}`);
    const svg = chosen?.querySelector("svg") ?? document.querySelector("#charStage svg");
    const key = chosen?.dataset.bot ?? "main";
    if (svg && (key !== faceKey || !button("face").querySelector("svg"))) {
      const copy = svg.cloneNode(true) as SVGElement;
      // Each face has its own paint ids, even when the same bot appears twice.
      const prefix = `call-face-${Date.now()}-`;
      for (const element of [copy, ...copy.querySelectorAll("*")]) {
        for (const attribute of [...element.attributes]) {
          if (attribute.name === "id") element.setAttribute("id", prefix + attribute.value);
          else if (attribute.value.includes("url(#")) element.setAttribute(attribute.name, attribute.value.replaceAll("url(#", `url(#${prefix}`));
        }
      }
      copy.setAttribute("aria-hidden", "true");
      button("face").firstElementChild!.replaceChildren(copy);
      faceKey = key;
    }
  }
  bar.addEventListener("click", event => {
    const action = (event.target as Element).closest<HTMLElement>("[data-call]")?.dataset.call;
    if (action === "words") { words?.open(); return; }
    if (action === "end") voice.end();
    else if (action === "stop") voice.stop();
    else if (action) voice.tap();
    render();
  });
  document.addEventListener("call-bot", render);
  render();
  return { render, destroy() { document.removeEventListener("call-bot", render); bar.remove(); document.body.classList.remove("call-open"); } };
}
