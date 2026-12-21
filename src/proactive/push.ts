// Phone push notifications (Web Push). Works on iPhone when the app is added to the Home Screen.
import webpush from "web-push";
import { db, nowIso } from "../store/db.js";
import { audit } from "../store/log.js";
import { getSecret, putSecret } from "../store/secrets.js";
import { devAllows } from "../dev.js";

type Vapid = { publicKey: string; privateKey: string };
type Sub = { endpoint: string; keys: { p256dh: string; auth: string } };

let subject = "https://tavi.invalid";
export const setPushSubject = (url: string | null) => {
  if (url) subject = url; // Apple requires a real https URL or mailto: subject
};

function vapid(): Vapid {
  let v = getSecret<Vapid>("push.vapid");
  if (!v) {
    v = webpush.generateVAPIDKeys();
    putSecret("push.vapid", v);
  }
  return v;
}

export const vapidPublicKey = () => vapid().publicKey;

export function saveSubscription(sub: Sub) {
  if (typeof sub?.endpoint !== "string" || !sub.endpoint.startsWith("https://") || !sub.keys?.p256dh || !sub.keys?.auth) {
    throw new Error("Not a valid push subscription.");
  }
  db.prepare("INSERT INTO push_subscriptions (endpoint, keys_json, created_at) VALUES (?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET keys_json = excluded.keys_json").run(
    sub.endpoint,
    JSON.stringify(sub.keys),
    nowIso(),
  );
  audit("user", "push.subscribed", null, { service: new URL(sub.endpoint).host });
}

export function pushDeviceCount() {
  return (db.prepare("SELECT COUNT(*) n FROM push_subscriptions").get() as { n: number }).n;
}

/**
 * What a push carries (21 December 2026). One payload two ways: Declarative Web Push (WebKit; web_push 8030, with
 * "mutable", so a service worker still gets the push and shows the alert itself, and the phone shows this one only if
 * the worker fails), and the fields web/sw.js has always read, so an older phone, another browser or a worker not yet
 * updated shows it as before. url: where a tap opens (proactive/place.ts), a place in the app only.
 *
 * A push service refuses a message over 4096 bytes once encrypted (aes128gcm adds 103; two alerts came back 413 on 21
 * December 2026), and the words are in it twice: so the title and words are cut, with an ellipsis, until the whole
 * payload is at most PAYLOAD_MOST bytes, for every alert.
 */
export const PAYLOAD_MOST = 3000;
const cut = (s: string, most: number) => { const c = [...s]; return c.length <= most ? s : `${c.slice(0, Math.max(1, most - 1)).join("").trimEnd()}…`; };
export function pushPayload(title: string, body: string, o: { tag?: string; url?: string } = {}): string {
  const url = o.url && /^\/(?!\/)/.test(o.url) ? o.url : "/";
  const t = cut(title, 120) || "Tavi";
  for (let most = 600; ; most = Math.floor(most / 2)) {
    const b = cut(body, most);
    const tag = o.tag ? { tag: o.tag.slice(0, 64) } : {};
    const json = JSON.stringify({ web_push: 8030, mutable: true, notification: { title: t, body: b, navigate: url, ...tag, silent: false }, title: t, body: b, ...tag, url });
    if (Buffer.byteLength(json) <= PAYLOAD_MOST || most <= 16) return json;
  }
}

export async function pushToAll(title: string, body: string, opts: { urgent?: boolean; tag?: string; url?: string } = {}) {
  if (!devAllows("PUSH")) {
    console.log(`[push] dev: not sent: ${title}: ${body.slice(0, 120)}`);
    return 0;
  }
  const subs = db.prepare("SELECT endpoint, keys_json FROM push_subscriptions").all() as { endpoint: string; keys_json: string }[];
  if (!subs.length) return 0;
  const v = vapid();
  webpush.setVapidDetails(subject, v.publicKey, v.privateKey);
  const payload = pushPayload(title, body, { tag: opts.tag, url: opts.url });
  let sent = 0;
  for (const s of subs) {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: JSON.parse(s.keys_json) }, payload, {
        TTL: 6 * 3600,
        urgency: opts.urgent ? "high" : "normal",
      });
      sent++;
    } catch (err) {
      const code = (err as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) {
        db.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").run(s.endpoint); // phone unsubscribed
        audit("system", "push.subscription_removed", null, { status: code });
      } else {
        console.warn("[push] failed:", code ?? "", err instanceof Error ? err.message : err);
      }
    }
  }
  return sent;
}
