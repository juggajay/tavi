// A shared workspace as a line (src/company/client.ts LineClient): the same seam the company line's loop, inbox and
// tools use, backed by the workspace's folder instead of the line on this PC. Waiting messages are the ones in the folder
// that check and carry no receipt of his yet; "delivered" and "seen" write his signed receipts; "recent" reads what he
// sent from his own record and the other people's receipts for it.
import { db } from "../store/db.js";
import { ensureInbox, type InboxRow } from "../company/inbox.js";
import { LineRefused, type LineClient, type LineMessage, type LinePerson } from "../company/client.js";
import { current } from "./core/files.js";
import { SpacesError, type SentRecord, type Spaces, type SpaceRecord } from "./core/spaces.js";

export function spaceClient(spaces: Spaces, id: string): LineClient {
  const record = () => spaces.space(id);
  const me = (r: SpaceRecord) => r.members?.people.find((p) => p.id === r.me);
  const person = (p: { id: string; name: string; names: string[] }): LinePerson => ({ id: p.id, name: p.name, names: p.names });
  const refuse = (error: unknown): never => { throw error instanceof SpacesError ? new LineRefused(error.message, 400) : error; };
  const sentAs = (r: SpaceRecord, s: SentRecord): LineMessage[] => spaces.receiptsFor(r, s).map((x) => ({
    id: s.id, from: r.me, from_name: me(r)?.name ?? "", to: x.id, to_name: x.to?.name ?? "someone no longer in it", words: s.words, made_at: s.made_at,
    reply_to: s.reply_to, urgent: s.urgent, delivered_at: x.got, seen_at: x.told,
  }));
  return {
    async people() {
      const r = record();
      const mine = me(r);
      return { you: mine ? person(mine) : { id: r.me, name: "", names: [] }, people: current(r.members).map(person) };
    },
    async folder() { const r = record(); return r.state === "on" || r.state === "joining" ? r.path : null; },
    async waiting() {
      const r = record();
      const mine = me(r);
      return spaces.incoming(id).map(({ message: m, from }) => ({
        id: m.id, from: m.from, from_name: from.name, to: r.me, to_name: mine?.name ?? "", words: m.words, made_at: m.made_at,
        reply_to: m.reply_to, urgent: m.urgent, delivered_at: null, seen_at: null,
      }));
    },
    async delivered(ids) { return { marked: await spaces.receipt(id, ids, "got") }; },
    async seen(ids) { return { marked: await spaces.receipt(id, ids, "told") }; },
    async recent(limit = 20) {
      const r = record();
      const n = Math.max(1, Math.min(50, Math.floor(limit)));
      ensureInbox();
      const rows = db.prepare("SELECT * FROM company_inbox WHERE line = ? ORDER BY made_at DESC LIMIT ?").all(id, n) as InboxRow[];
      return {
        sent: spaces.store.sent(id, n).flatMap((s) => sentAs(r, s)).slice(0, n),
        received: rows.map((m) => ({ id: m.id, from: m.sender, from_name: m.sender_name, to: r.me, to_name: me(r)?.name ?? "", words: m.words, made_at: m.made_at, reply_to: m.reply_to, urgent: m.urgent === 1, delivered_at: m.arrived_at, seen_at: null })),
      };
    },
    async send(input) {
      try {
        const r = record();
        if (input.reply_to && !spaces.store.sentOne(input.reply_to) && !(db.prepare("SELECT 1 FROM company_inbox WHERE id = ? AND line = ?").get(input.reply_to, id))) throw new SpacesError("reply_to must be a message sent or received in that workspace.");
        const { record: s, repeated } = await spaces.send(id, { to: input.to, words: input.words, reply_to: input.reply_to ?? null, urgent: input.urgent, key: input.key });
        return { messages: sentAs(spaces.space(r.id), s), repeated };
      } catch (error) { return refuse(error); }
    },
  };
}
