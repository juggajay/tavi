// Drafts belong to conversations, including ones whose editor is not on screen.
export const drafts = new Map<string, string>();

export function restoreDrafts(saved: unknown) {
  if (!Array.isArray(saved)) return;
  for (const entry of saved) {
    if (Array.isArray(entry) && entry.length === 2 && typeof entry[0] === "string" && typeof entry[1] === "string") drafts.set(entry[0], entry[1]);
  }
}
