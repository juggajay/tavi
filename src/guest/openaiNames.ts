// The OpenAI model names Tavi starts from and the words for them, with nothing else imported, so the settings, the
// engine's failure reading and the tests can all use them. What to use at a given moment is src/guest/openaiModels.ts.

/** The everyday OpenAI model: the bots' OpenAI choice, the round table's guest, web look-ups and page pictures. */
export const OPENAI_MODEL = "gpt-6-luna";
/**
 * The careful one, for "sleep on it" reviews. On 11 December the plan offered gpt-6-luna and gpt-5.6-luna for picking
 * (and, hidden, gpt-reserve, gpt-5.6-terra and codex-auto-review, which are not for choosing). gpt-6-luna is the newest
 * of those and the only one tried and answering, so the review uses it too; what makes it careful is its effort
 * (guest.deep_effort, xhigh by default), not the name.
 */
export const OPENAI_DEEP_MODEL = "gpt-6-luna";

export const MODEL_NAME = /^[\w.-]{1,80}$/;

/** The plan's catalog as `codex debug models` prints it ({"models":[{slug, visibility, priority, …}]}), read leniently:
 *  models for picking (visibility "list", or none given) first, then hidden ones, each in priority order (lowest
 *  first) and otherwise as printed. Null when nothing usable is in it. */
export function readCatalog(text: string): { listed: string[]; hidden: string[] } | null {
  let data: unknown;
  try {
    const start = text.search(/[[{]/);
    if (start < 0) return null;
    data = JSON.parse(text.slice(start));
  } catch { return null; }
  const rows = Array.isArray(data) ? data : data && typeof data === "object" ? ((data as { models?: unknown; data?: unknown }).models ?? (data as { data?: unknown }).data) : undefined;
  if (!Array.isArray(rows)) return null;
  const seen = new Set<string>();
  const models = rows.flatMap((row, index) => {
    const o = typeof row === "string" ? { slug: row } : row && typeof row === "object" ? row as Record<string, unknown> : null;
    const slug = o && [o.slug, o.id, o.model, o.name].find((v): v is string => typeof v === "string" && MODEL_NAME.test(v));
    if (!o || !slug || seen.has(slug)) return [];
    seen.add(slug);
    const priority = typeof o.priority === "number" && Number.isFinite(o.priority) ? o.priority : Infinity;
    return [{ slug, index, priority, listed: o.visibility === undefined || o.visibility === "list" }];
  });
  if (!models.length) return null;
  const order = (a: typeof models[number], b: typeof models[number]) => a.priority - b.priority || a.index - b.index;
  return { listed: models.filter((m) => m.listed).sort(order).map((m) => m.slug), hidden: models.filter((m) => !m.listed).sort(order).map((m) => m.slug) };
}

/** The model a refusal names: OpenAI's "The 'gpt-6.1-sol' model is not supported when using Codex with a ChatGPT
 *  account." (code model_not_found, subreason model_not_in_accessible_catalog), however the engine or the Codex program
 *  wrapped it. Null for anything else: a limit, a sign-in, an outage. */
export function refusedModel(text: string): string | null {
  // A model's name has a digit or a hyphen in it, so a sentence's own words ("the model is …") are never taken for one.
  const name = (found: RegExpExecArray | null) => found && found[1].length <= 80 ? found[1] : null;
  const said = name(/['"‘’`]([\w.-]*[\d-][\w.-]*)['"‘’`]\s+model\s+is\s+not\s+supported\s+when\s+using\s+Codex\s+with\s+a\s+ChatGPT\s+account/i.exec(text))
    ?? name(/\bmodel\s+['"‘’`]([\w.-]*[\d-][\w.-]*)['"‘’`]\s+does\s+not\s+exist\s+or\s+you\s+do\s+not\s+have\s+access/i.exec(text));
  if (said) return said;
  // the error's code alone: only a name shaped like one of OpenAI's (not a request id or another field's value)
  if (/model_not_in_accessible_catalog|model_not_found/i.test(text)) return name(/['"‘’`]((?:gpt|chatgpt|codex|o\d)-?[\w.-]*)['"‘’`]/i.exec(text));
  return null;
}

/** The plain words for the owner, the one time a model is refused. */
export function refusedWords(model: string, insteadOf: string | null): string {
  return insteadOf
    ? `OpenAI stopped offering the model ${model} on your ChatGPT plan, so it refused the work. Tavi now uses ${insteadOf} in its place, the model your plan offers, and carries on. Nothing else changed; you can choose another OpenAI model for a bot by asking.`
    : `OpenAI stopped offering the model ${model} on your ChatGPT plan, so it refused the work, and Tavi could not find out which models your plan offers now. Work on OpenAI will fail until a model is chosen that your plan offers; ask for a list of the models it offers.`;
}

