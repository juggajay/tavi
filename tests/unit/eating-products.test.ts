// Product lookup by barcode against recorded made-up Open Food Facts answers (NO network): his own foods first, then
// the answers kept on this PC, then the public read address with a plain User-Agent; found, not found, a 404, missing
// fields, figures that don't add up, a network failure; the 15-a-minute limit; the cache's ages; sodium from salt,
// alcohol by volume to grams, a product in mL. Made-up product names and brands only.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { db } from "../../src/store/db.js";
import { keepProduct, lookupBarcode, mayRead, offUrl, PER_MINUTE, readOff, resetReads, USER_AGENT, validBarcode } from "../../src/eating/products.js";

/** A made-up barcode with a right check digit. */
const code = (body: string) => { const d = [...body].map(Number).reverse(); const sum = d.reduce((n, x, i) => n + x * (i % 2 === 0 ? 3 : 1), 0); return body + ((10 - (sum % 10)) % 10); };
assert.ok(validBarcode(code("930000000001")) && validBarcode(code("1234567")) && validBarcode(code("12345678901")));
assert.ok(!validBarcode("9300000000011") || !validBarcode("9300000000012"), "a wrong check digit is refused");
assert.ok(!validBarcode("12345") && !validBarcode("abcdefghijklm"));

const OATS = code("930000000001"), COLA = code("930000000002"), GONE = code("930000000003"), HALF = code("930000000004"), ODD = code("930000000005"), FAIL = code("930000000006");
const answers: Record<string, { status: number; body: unknown }> = {
  [OATS]: { status: 200, body: { code: OATS, status: 1, product: { product_name: "Toasty Oat Clusters", brands: "Made-up Mills, Other", quantity: "500 g", serving_size: "45 g", serving_quantity: 45,
    nutriments: { "energy-kj_100g": 1650, proteins_100g: 10, fat_100g: 9, "saturated-fat_100g": 1.5, carbohydrates_100g: 65, sugars_100g: 18, fiber_100g: 8, salt_100g: 0.5 } } } },
  [COLA]: { status: 200, body: { code: COLA, status: 1, product: { product_name_en: "Fizz Lemon Brew", brands: "Made-up Drinks", quantity: "375 mL", serving_quantity: "375",
    nutriments: { energy_100g: 160, energy_unit: "kJ", proteins_100g: 0.3, fat_100g: 0, carbohydrates_100g: 3, sugars_100g: 2, alcohol_100g: 4.6, sodium_100g: 0.01 } } } },
  [GONE]: { status: 200, body: { code: GONE, status: 0, status_verbose: "product not found" } },
  [HALF]: { status: 200, body: { code: HALF, status: 1, product: { product_name: "Mystery Bar", nutriments: { proteins_100g: 5 } } } },
  [ODD]: { status: 200, body: { code: ODD, status: 1, product: { product_name: "Odd Crackers", nutriments: { "energy-kcal_100g": 1900, proteins_100g: 9, fat_100g: 20, carbohydrates_100g: 60 } } } },
};
const asked: { url: string; agent: string | null }[] = [];
const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input); asked.push({ url, agent: new Headers(init?.headers).get("User-Agent") });
  const barcode = /product\/(\d+)\.json/.exec(url)![1];
  if (barcode === FAIL) throw new TypeError("fetch failed");
  const a = answers[barcode];
  return a ? new Response(JSON.stringify(a.body), { status: a.status }) : new Response("{}", { status: 404 });
}) as typeof fetch;
const t0 = new Date("2026-12-07T09:00:00Z");

/* ---------- found, and kept ---------- */
const oats = await lookupBarcode(OATS, { fetcher, now: t0 });
assert.ok(oats.found && oats.from === "openfoodfacts");
assert.equal(asked[0].url, offUrl(OATS)); assert.match(asked[0].url, /^https:\/\/world\.openfoodfacts\.org\/api\/v2\/product\/\d+\.json\?fields=code,product_name/);
assert.equal(asked[0].agent, USER_AGENT); assert.match(USER_AGENT, /^Tavi\/[\d.]+ \(personal food log\)$/, "the app and its version, nothing personal");
assert.equal(oats.product.name, "Toasty Oat Clusters"); assert.equal(oats.product.brand, "Made-up Mills");
assert.equal(oats.product.per100.sodium_mg, 200, "sodium from salt (salt x 400 mg)"); assert.equal(oats.product.serve_g, 45); assert.equal(oats.product.basis, "g");
assert.match(oats.credit!, /Open Food Facts, ODbL/);
const again = await lookupBarcode(OATS, { fetcher, now: new Date(t0.getTime() + 86_400_000) });
assert.ok(again.found && again.from === "cache"); assert.equal(asked.length, 1, "kept: not asked again");
const cola = await lookupBarcode(COLA, { fetcher, now: t0 });
assert.ok(cola.found); assert.equal(cola.product.basis, "ml"); assert.equal(cola.product.per100.alcohol_g, 3.6, "4.6% by volume is 3.6 g in 100 mL");
assert.equal(cola.product.per100.kj, 160); assert.equal(cola.product.serve_g, 375); assert.equal(cola.product.per100.sodium_mg, 10);

/* ---------- not found, missing fields, figures that don't add up, a failure ---------- */
const gone = await lookupBarcode(GONE, { fetcher, now: t0 });
assert.ok(!gone.found && gone.reason === "not_found"); assert.equal(gone.words, "Not found. Photograph the nutrition panel.");
const nowhere = await lookupBarcode(code("930000000099"), { fetcher, now: t0 });
assert.ok(!nowhere.found && nowhere.reason === "not_found", "a 404 is not found");
const half = await lookupBarcode(HALF, { fetcher, now: t0 });
assert.ok(!half.found && half.reason === "incomplete" && /Photograph the nutrition panel/.test(half.words), "missing figures: the panel is needed");
const odd = await lookupBarcode(ODD, { fetcher, now: t0 });
assert.ok(!odd.found && odd.reason === "incomplete", "figures that don't add up are not used");
assert.match(readOff(ODD, answers[ODD].body as never).status === "incomplete" ? (readOff(ODD, answers[ODD].body as never) as { why: string }).why : "", /don't add up/);
const fail = await lookupBarcode(FAIL, { fetcher, now: t0 });
assert.ok(!fail.found && fail.reason === "offline");
assert.equal(db.prepare("SELECT COUNT(*) n FROM eating_product_cache WHERE barcode = ?").get(FAIL)!.n, 0, "a failure is not kept");
const n = asked.length;
assert.ok(!(await lookupBarcode(GONE, { fetcher, now: new Date(t0.getTime() + 6 * 86_400_000) })).found); assert.equal(asked.length, n, "not found is kept for a week");
await lookupBarcode(GONE, { fetcher, now: new Date(t0.getTime() + 8 * 86_400_000) }); assert.equal(asked.length, n + 1, "then asked again");
const bad = await lookupBarcode("9300000000000", { fetcher, now: t0 });
assert.ok(!bad.found && bad.reason === "bad_code" && /didn't read right/.test(bad.words)); assert.equal(asked.length, n + 1, "a bad code is never sent");

/* ---------- his own product first ---------- */
const kept = keepProduct(oats.product);
assert.equal(kept.barcode, OATS); assert.equal(kept.source, "openfoodfacts");
const mine = await lookupBarcode(OATS, { fetcher: (async () => { throw new Error("must not be asked"); }) as typeof fetch, now: new Date(t0.getTime() + 90 * 86_400_000) });
assert.ok(mine.found && mine.from === "his" && mine.food === kept.id);
assert.equal(keepProduct(oats.product).id, kept.id, "one row a barcode");

/* ---------- at most 15 product reads a minute ---------- */
resetReads();
const base = t0.getTime() + 1000 * 86_400_000;
for (let i = 0; i < PER_MINUTE; i++) assert.ok(mayRead(base + i * 1000).ok);
const sixteenth = mayRead(base + 20_000);
assert.ok(!sixteenth.ok && sixteenth.wait_s === 40, JSON.stringify(sixteenth));
assert.ok(mayRead(base + 60_001).ok, "a minute after the first, one more may go");
resetReads();
for (let i = 0; i < PER_MINUTE; i++) answers[code(`9310000000${String(i).padStart(2, "0")}`)] = answers[GONE];
for (let i = 0; i < PER_MINUTE; i++) await lookupBarcode(code(`9310000000${String(i).padStart(2, "0")}`), { fetcher, now: new Date(base) });
const busy = await lookupBarcode(code("931000000099"), { fetcher, now: new Date(base + 5000) });
assert.ok(!busy.found && busy.reason === "busy" && /Too many product look-ups this minute. Try again in 55 seconds/.test(busy.words));
console.log("eating-products ok");
