// Putting the sync program on this PC (scripts/tavi-spaces.mjs install): exactly Syncthing 2.2.0 for 64-bit Windows,
// from its own GitHub release, checked against a sha256 pinned here; anything else is refused. It goes in Tavi's saved
// folder outside the data folder (src/shared/savedFolder.ts), not in any folder the bots can change. Nothing here opens
// Tavi's data.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { savedFolder } from "../../shared/savedFolder.js";

export const SYNC_VERSION = "2.2.0";
export const SYNC_URL = "https://github.com/syncthing/syncthing/releases/download/v2.2.0/syncthing-windows-amd64-v2.2.0.zip";
export const SYNC_SHA256 = "b1d231de3656f3f0160f0cac88c6652da8e568827971a7b418b2c07de3184315";
const INSIDE = "syncthing-windows-amd64-v2.2.0";
/** The program inside that release: checked before every start (sync/manager.ts), so a changed file is never run. */
export const SYNC_EXE_SHA256 = "e844a794eb7698dd2b9e315117cb3bdf90f79bdd8126badb77d6dd0e1a047ce8";

/** Where Tavi keeps the program. */
export const syncExePath = (base = process.env.LOCALAPPDATA ?? homedir()) => path.join(savedFolder(base, "sync"), `syncthing-${SYNC_VERSION}`, "syncthing.exe");

/** Refuses a download that is not exactly the pinned release. */
export function checkZip(bytes: Buffer) {
  const got = createHash("sha256").update(bytes).digest("hex");
  if (got !== SYNC_SHA256) throw new Error(`Refused: that file is not the Syncthing ${SYNC_VERSION} release Tavi expects (its checksum does not match). Nothing was installed.`);
}

/** Downloads (or takes a local copy of) the release, checks it, and unpacks the program into place. */
export async function installSync(o: { zip?: string; base?: string; fetch?: typeof fetch; print?: (line: string) => void } = {}): Promise<string> {
  const print = o.print ?? ((line: string) => console.log(line));
  const exe = syncExePath(o.base);
  let bytes: Buffer;
  if (o.zip) bytes = readFileSync(o.zip);
  else {
    print(`Downloading ${SYNC_URL}`);
    const res = await (o.fetch ?? fetch)(SYNC_URL, { redirect: "follow", signal: AbortSignal.timeout(300_000) });
    if (!res.ok) throw new Error(`The download failed (${res.status}). Nothing was installed.`);
    bytes = Buffer.from(await res.arrayBuffer());
  }
  checkZip(bytes);
  mkdirSync(path.dirname(path.dirname(exe)), { recursive: true });
  const work = mkdtempSync(path.join(path.dirname(path.dirname(exe)), "unpack-"));
  try {
    const zip = path.join(work, `${INSIDE}.zip`);
    writeFileSync(zip, bytes);
    execFileSync(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe"), ["-xf", zip, "-C", work], { windowsHide: true, stdio: "ignore" });
    const from = path.join(work, INSIDE);
    if (!existsSync(path.join(from, "syncthing.exe"))) throw new Error("The release did not hold syncthing.exe. Nothing was installed.");
    mkdirSync(path.dirname(exe), { recursive: true });
    for (const name of ["syncthing.exe", "LICENSE.txt", "AUTHORS.txt", "README.txt"]) if (existsSync(path.join(from, name))) copyFileSync(path.join(from, name), path.join(path.dirname(exe), name));
  } finally { rmSync(work, { recursive: true, force: true }); }
  print(`Installed Syncthing ${SYNC_VERSION} at ${exe}`);
  return exe;
}
