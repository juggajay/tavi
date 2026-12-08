// A bot's question must never count as the owner's request to change looking.
const owners = new Map<string, boolean>();
// Words the app wrote itself on his behalf (his tap on Approve, an onboarding button): still a request he made, for the
// tools that ask ownerRequested, but never his own words for his PC (toolbox/turns.ts ownersOwnRequest).
const byApp = new Set<string>();
export const noteRequester = (id: string, owner: boolean, app = false) => { owners.set(id, owner); if (app) byApp.add(id); else byApp.delete(id); };
export const forgetRequester = (id: string) => { owners.delete(id); byApp.delete(id); };
export const ownerRequested = (id: string | null) => id ? owners.get(id) : undefined;
export const madeByApp = (id: string | null) => !!id && byApp.has(id);
