// The engine version this app is set up and checked against. It is written in one place, the two pin lines of
// box/install-hermes.sh (which installs exactly that commit), and read from there by the app (the version shown with
// each bot) and by setup (scripts/setup/box.mjs, its check after installing). Changing the version is changing those two
// lines; see the notes' section on the move to Hermes 1.0.3 (15 December 2026) for everything else that goes with it.
import { readFileSync } from "node:fs";

export type HermesPin = { tag: string; commit: string; version: string };

export function hermesPin(text = readFileSync(new URL("../../../box/install-hermes.sh", import.meta.url), "utf8")): HermesPin {
  const tag = /^PIN_TAG="(v\d+\.\d+\.\d+)"$/m.exec(text)?.[1];
  const commit = /^PIN_COMMIT="([0-9a-f]{40})"$/m.exec(text)?.[1];
  if (!tag || !commit) throw new Error("box/install-hermes.sh has no pinned engine version (PIN_TAG and PIN_COMMIT).");
  return { tag, commit, version: tag.slice(1) };
}
