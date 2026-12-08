// The phone's page for linking Tavi's iPhone app (served by Tavi at /link-app): one button makes a one-time link
// (POST /api/app-link/ticket, the same checks as the rest of the phone's web app) and opens it in the app. If nothing
// opens, the app isn't on this phone yet, and the page says so.
// (the shared colours and fonts only: base.css is bundled with the phone app's first pages, which this page doesn't need)
import "../shared/fonts.css";
import "../shared/tokens.css";
import "./link-app.css";

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = "") => {
  const n = document.createElement(tag);
  n.textContent = text;
  if (cls) n.className = cls;
  return n;
};

const page = el("main", "", "link-page");
const button = el("button", "Link the iPhone app", "link-button");
button.type = "button";
const said = el("p", "", "link-said");
said.setAttribute("role", "status");
page.append(
  el("h1", "Link the iPhone app"),
  el("p", "Tavi's iPhone app lets you talk to your bots hands-free, with the phone in your pocket. Tap below on this iPhone and the app links itself to Tavi.", "link-note"),
  button,
  said,
  el("p", "The link works once, for 10 minutes. You can remove the app in Settings on the PC.", "link-note"),
);
document.body.append(page);

button.onclick = async () => {
  said.textContent = "";
  button.disabled = true;
  try {
    const r = await fetch("/api/app-link/ticket", { method: "POST", credentials: "same-origin" });
    const data = (await r.json().catch(() => ({}))) as { link?: string; error?: string };
    if (!r.ok || !data.link?.startsWith("taviar://link?")) throw new Error(data.error || "The link couldn't be made. Try again.");
    let left = false;
    const gone = () => { left = true; };
    addEventListener("pagehide", gone, { once: true });
    document.addEventListener("visibilitychange", gone, { once: true });
    location.href = data.link;
    setTimeout(() => {
      if (!left && document.visibilityState === "visible") said.textContent = "The Tavi app didn't open: it isn't on this iPhone yet.";
    }, 2500);
  } catch (err) {
    said.textContent = (err as Error).message;
  } finally {
    button.disabled = false;
  }
};
