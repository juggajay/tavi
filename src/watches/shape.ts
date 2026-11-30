import { z } from "zod";

export const PICK = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("text"), phrase: z.string().trim().min(1).max(200), characters: z.number().int().min(1).max(300) }).strict(),
  z.object({ kind: z.literal("number"), phrase: z.string().trim().min(1).max(200) }).strict(),
  z.object({ kind: z.literal("page") }).strict(),
]);
export const NEWS = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("change") }).strict(),
  z.object({ kind: z.literal("contains"), words: z.string().trim().min(1).max(200) }).strict(),
  z.object({ kind: z.literal("missing"), words: z.string().trim().min(1).max(200) }).strict(),
  z.object({ kind: z.literal("below"), figure: z.number().finite() }).strict(),
  z.object({ kind: z.literal("above"), figure: z.number().finite() }).strict(),
]);
export const WATCH_INPUT = z.object({
  name: z.string().trim().min(1).max(100), url: z.string().url().max(400), pick: PICK, news: NEWS,
  minutes: z.number().int().min(30).max(10080), ignore_quiet: z.boolean().default(false),
  end_day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), instruction: z.string().trim().min(1).max(500).optional(),
}).strict();
export type WatchInput = z.input<typeof WATCH_INPUT>;
export type WatchConfig = z.output<typeof WATCH_INPUT>;
export type Value = { text: string; number?: number; hash: string; matched?: boolean };
export type Watch = WatchConfig & {
  id: string; bot: string; status: "active" | "paused" | "ended" | "stopped"; created_at: string; ends_at: string;
  ended_at: string | null; next_at: string; last_at: string | null; last_news_at: string | null;
  value: Value; reported: Value; failures: number; failure_told: boolean; phrase_gone: boolean; phrase_told?: boolean;
  pending: { old: Value; value: Value } | null;
};
export const WATCHES_PAYLOAD = z.object({ practice: z.boolean().optional(), notice: z.string().max(7000).optional() }).strict();
export type WatchesPayload = z.infer<typeof WATCHES_PAYLOAD>;
export type WatchesScreen = { watches: (Watch & { bot_name: string })[]; zone: string };
export const describesPick = (w: WatchConfig) => w.pick.kind === "page" ? "The whole readable page" : `${w.pick.kind === "number" ? "The first number" : `${w.pick.characters} characters`} after “${w.pick.phrase}”`;
export const describesNews = (w: WatchConfig) => w.news.kind === "change" ? "any change" : w.news.kind === "contains" ? `it now contains “${w.news.words}”` : w.news.kind === "missing" ? `it no longer contains “${w.news.words}”` : `the number goes ${w.news.kind} ${w.news.figure}`;
