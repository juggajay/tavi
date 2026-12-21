// The mailbox for an invite's hello (src/spaces, 21 December 2026): the public service ntfy.sh, used with plain fetch and
// no account. A note is posted to a topic drawn from the invite code (unguessable) and read back for up to 12 hours; it
// only ever carries sealed bytes (codes.ts). Behind a small interface so tests use a fake and never touch the network.
// Nothing here opens Tavi's data.

export interface Mailbox {
  /** Posts sealed text to a topic. Throws MailboxDown when the mailbox cannot be reached. */
  post(topic: string, text: string): Promise<void>;
  /** The texts on a topic from the last 12 hours, oldest first. Throws MailboxDown when it cannot be reached. */
  read(topic: string): Promise<string[]>;
}
export class MailboxDown extends Error {}
export const MAILBOX_HOST = "https://ntfy.sh";
const TOPIC = /^[a-f0-9]{40}$/;

export function ntfyMailbox(o: { fetch?: typeof fetch; host?: string; timeoutMs?: number } = {}): Mailbox {
  const host = o.host ?? MAILBOX_HOST;
  const go = async (url: string, init: RequestInit) => {
    try {
      const res = await (o.fetch ?? fetch)(url, { ...init, signal: AbortSignal.timeout(o.timeoutMs ?? 10_000) });
      if (!res.ok) throw new MailboxDown(`The mailbox answered ${res.status}.`);
      return await res.text();
    } catch (error) { throw error instanceof MailboxDown ? error : new MailboxDown("The mailbox could not be reached."); }
  };
  return {
    async post(topic, text) {
      if (!TOPIC.test(topic)) throw new Error("Not a topic.");
      await go(`${host}/${topic}`, { method: "POST", body: text, headers: { "content-type": "text/plain" } });
    },
    async read(topic) {
      if (!TOPIC.test(topic)) throw new Error("Not a topic.");
      const text = await go(`${host}/${topic}/json?poll=1&since=12h`, { method: "GET" });
      const out: string[] = [];
      for (const line of text.split("\n")) {
        try { const e = JSON.parse(line) as { event?: unknown; message?: unknown }; if (e.event === "message" && typeof e.message === "string") out.push(e.message); } catch { /* not a note */ }
      }
      return out;
    },
  };
}

/** A mailbox in memory, for tests (and shared by the people a test plays). down: it cannot be reached. */
export function fakeMailbox() {
  const topics = new Map<string, string[]>();
  let calls = 0;
  const box = {
    down: false,
    get calls() { return calls; },
    topics,
    async post(topic: string, text: string) { calls++; if (box.down) throw new MailboxDown("The mailbox could not be reached."); topics.set(topic, [...(topics.get(topic) ?? []), text]); },
    async read(topic: string) { calls++; if (box.down) throw new MailboxDown("The mailbox could not be reached."); return [...(topics.get(topic) ?? [])]; },
  };
  return box;
}
