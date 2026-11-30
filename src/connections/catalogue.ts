import entries from "./catalogue.json" with { type: "json" };

export type Entry = { id: string; title: string; what: string; from: string; url: string; sign_in: "oauth" | "none"; leave_off?: string[]; held?: boolean };
export const catalogue = Object.freeze(entries.map(e => Object.freeze({ ...e, sign_in: e.sign_in as Entry["sign_in"] })));
export function entryFor(id: string): Entry {
  const e = catalogue.find(e => e.id === id);
  if (!e) throw new Error("That connection is not in the list.");
  const u = new URL(e.url);
  if (u.protocol !== "https:" || u.username || u.password || u.hash) throw new Error("This connection has no supported address.");
  return e;
}
