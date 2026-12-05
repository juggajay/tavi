// What the project space remembers about a model it showed, so a newer version of it (the bot changed it: a new item
// that replaces the old one) opens the same way: the camera, and what was picked. A wall changed inside a set comes back
// through two items (the wall, then the set refreshed), so this follows the chain of replaced items back to the last
// one it showed. Kept in memory for this window only; small, as it is in the desktop's first load.
import type { CamState } from "../../shared/model3d-viewer/viewer";

/** picked: what the space had picked (its own shape, words.ts Picked). */
export type Kept = { camera?: CamState; picked?: unknown };
const kept = new Map<string, Kept>();

export function keep(itemId: string, value: Kept) {
  const before = kept.get(itemId);
  kept.delete(itemId); // newest last
  kept.set(itemId, { ...before, ...value });
  if (kept.size > 40) kept.delete(kept.keys().next().value!);
}

/** What was kept for this very item (the same model drawn again: a preview over it, or an earlier step of it). */
export const keptOf = (itemId: string) => kept.get(itemId);

/** What was kept for the item this one replaced, or for the one that replaced, and so on back. */
export function keptFor(itemId: string, replaced: Record<string, string>): Kept | undefined {
  for (let id = replaced[itemId], n = 0; id && n < 24; id = replaced[id], n++) {
    const found = kept.get(id);
    if (found) return found;
  }
  return undefined;
}
