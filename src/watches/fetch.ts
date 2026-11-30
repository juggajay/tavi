import { publicPage } from "../web/backends.js";
import { privateWords, privacyReason, type PrivateWords } from "../web/privacy.js";
import type { WatchConfig } from "./shape.js";
import type { Resolve } from "../web/addresses.js";
import type { request } from "node:http";

export function checkPrivacy(config: WatchConfig, known: PrivateWords) {
  const words = [config.name, config.pick.kind === "page" ? "" : config.pick.phrase,
    "words" in config.news ? config.news.words : "", config.instruction ?? ""].join(" ");
  const reason = privacyReason(config.url, known, "address") ?? privacyReason(words, known);
  if (reason) throw new Error(reason);
}
export async function fetchWatch(url: string, signal: AbortSignal, known = privateWords(), test: { resolve?: Resolve; request?: typeof request } = {}): Promise<string> {
  // The existing reader pins connections, checks redirects and sends no cookies. There is no model fallback.
  return (await publicPage(url, signal, known, test.resolve, 0, test.request)).text;
}
