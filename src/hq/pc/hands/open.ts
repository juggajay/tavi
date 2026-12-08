// What pc_open may open, as if he double-clicked it: a file or folder by its full path (asked of the protected places
// first, after the real path is found), a program by name, or a web address. Tavi's own pages (../own.ts: loopback in
// any form, this PC's own Tailscale name and addresses, Tavi's ports), network and device paths, and password managers
// stay closed. A script or shortcut, and a shell or interpreter given words to run, go to pc_run instead: what pc_open
// starts is outside any job and would keep running after access closes, while pc_run's stops with it.
import { realpathSync } from "node:fs";
import path from "node:path";
import { pcProtect } from "../contract.js";
import { isTaviUrl } from "../own.js";

export type OpenTarget = { kind: "file" | "program" | "web"; target: string; shown: string; record: string };

/** Finding a file's real path, replaceable in tests (which never look outside their own folder). */
export const openDeps = { real: (p: string) => realpathSync.native(p) };

const PASSWORD_PROGRAMS = /keepass|bitwarden|1password|lastpass|dashlane|keeper|enpass|roboform|nordpass/i;
const WHAT = "I can open a file or folder by its full path (like C:\\Users\\...\\Quote.docx), a program by name (notepad, excel), or a web address (https://...). Nothing was opened.";

/** Scripts and shortcuts: a double-click runs them (or what they point at, with its own words). */
const SCRIPT = /\.(bat|cmd|vbs|vbe|js|jse|wsf|wsh|hta|ps1|psm1|lnk|url|pif|scf)$/i;
/** Shells and interpreters: with words after the name they run a command; on their own they just open. */
const SHELLS = new Set(["powershell", "powershell_ise", "pwsh", "cmd", "wsl", "bash", "sh", "wscript", "cscript", "mshta", "python", "python3", "pythonw", "py", "pyw", "node", "wt", "conhost", "rundll32"]);
const TO_RUN = "Use pc_run for that, so it stops when access closes. Nothing was opened.";
const scriptWords = (name: string) => `${name} is a script or a shortcut: opened this way, it and whatever it starts would keep running after access closes. ${TO_RUN}`;
const shellWords = (name: string) => `${name} with words after its name runs a command, which would keep running after access closes (${name} on its own still opens). ${TO_RUN}`;

/** "Quote.docx (Documents\Quotes)": the name and its folder, under his home folder when it is there. */
export function placeWords(real: string): string {
  const name = path.win32.basename(real) || real;
  const dir = path.win32.dirname(real);
  const home = process.env.USERPROFILE ?? "";
  if (home && (dir.toLowerCase() === home.toLowerCase() || dir.toLowerCase().startsWith(`${home.toLowerCase()}\\`)))
    return `${name} (${dir.slice(home.length + 1) || "his home folder"})`;
  return dir && dir !== real ? `${name} (${dir})` : name;
}

/** What to open, or plain words saying why not and what will work. */
export function openTarget(raw: string): OpenTarget | string {
  const t = raw.trim();
  if (!t || t.length > 2000 || /[\u0000-\u001f]/.test(t)) return WHAT;

  // A web address, an email or Windows' own settings.
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(t);
  if (scheme && !/^[a-z]:[\\/]/i.test(t)) {
    const s = scheme[1].toLowerCase();
    if (s === "http" || s === "https") {
      let url: URL;
      try { url = new URL(t); } catch { return `That web address is not complete. ${WHAT}`; }
      if (isTaviUrl(url))
        return "Tavi's own pages stay closed to the hands, even with access open. Nothing was opened.";
      return { kind: "web", target: url.href, shown: url.href, record: `${url.origin}${url.pathname}` };
    }
    if (s === "mailto") return { kind: "web", target: t, shown: "a new email", record: "a new email" };
    if (s === "ms-settings") return { kind: "web", target: t, shown: `Windows settings (${t.slice(12) || "home"})`, record: "Windows settings" };
    if (s === "file") {
      let url: URL;
      try { url = new URL(t); } catch { return WHAT; }
      if (url.host) return "Network and device paths stay closed to the hands. Open a file on this PC by its full path. Nothing was opened.";
      let p: string;
      try { p = decodeURIComponent(url.pathname).replace(/^\/([a-z]:)/i, "$1").replace(/\//g, "\\"); } catch { return WHAT; }
      return /^[a-z]:\\/i.test(p) ? openPath(p) : WHAT;
    }
    return `I can open web addresses (http, https), email (mailto) and Windows settings (ms-settings), not ${s}: addresses. ${WHAT}`;
  }

  if (/^[\\/]{2}/.test(t)) return "Network and device paths stay closed to the hands. Open a file on this PC by its full path. Nothing was opened.";
  // A shell or interpreter by name, with words after it ("cmd /c ...", "python -m ..."): that is a command.
  const first = t.split(/\s+/)[0];
  if (first !== t && SHELLS.has(first.toLowerCase().replace(/\.exe$/, ""))) return shellWords(first);
  // Paths and names: no wildcards, quotes or environment variables (%USERPROFILE%), which Windows would read its own way.
  if (/["%<>|*?]/.test(t)) return `That has characters a path or name cannot have. ${WHAT}`;
  if (/^[a-z]:[\\/]/i.test(t)) return openPath(t.replace(/\//g, "\\"));
  if (/[\\/:]/.test(t)) return `Give the full path, starting with the drive (like C:\\). ${WHAT}`;

  // A program by name: Windows finds it.
  if (!/^[a-z0-9][a-z0-9 ._+-]{0,63}$/i.test(t)) return WHAT;
  if (/^tavi(\.exe)?$/i.test(t)) return "Tavi is already open; the hands keep off its window. Nothing was opened.";
  if (PASSWORD_PROGRAMS.test(t)) return "Password managers stay closed, even with access open. Ask him to do that himself. Nothing was opened.";
  if (SCRIPT.test(t)) return scriptWords(t);
  return { kind: "program", target: t, shown: t, record: t };
}

function openPath(p: string): OpenTarget | string {
  // Alternate streams ("file.txt:secret") are refused; the only colon allowed is the drive's.
  if (p.indexOf(":", 2) >= 0) return "That path names a hidden part of a file, which stays closed. Nothing was opened.";
  let real: string;
  try { real = openDeps.real(p); } catch { return `There is no ${p} on his PC. Check the path, or find it with pc_find. Nothing was opened.`; }
  if (/^[\\/]{2}/.test(real)) return "That path leads to a network or device path, which stays closed to the hands. Nothing was opened.";
  const refused = pcProtect()(real, false);
  if (refused) return refused;
  // Asked as a script, or leading to one (a link named notes.txt can lead to a .bat).
  if (SCRIPT.test(p) || SCRIPT.test(real)) return scriptWords(path.win32.basename(SCRIPT.test(real) ? real : p));
  return { kind: "file", target: real, shown: real, record: placeWords(real) };
}
