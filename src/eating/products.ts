// A packet's barcode to its nutrition figures: his own foods first (anything he scanned or read from a label), then
// the answers kept on this PC, then Open Food Facts (ODbL; one product at a time over its public read address, never
// a bulk download, never a search by name). At most 15 product reads a minute, enforced here. Answers are kept in the
// data folder's database (found for 30 days, not found for 7) and never committed. Open Food Facts' figures are put
// through the same check as a label; figures that don't add up are not used ("photograph the nutrition panel").
import { readFileSync } from "node:fs";
import path from "node:path";
import { db, nowIso } from "../store/db.js";
import { checkPanel } from "./label.js";
import { empty, round, type Figures } from "./figures.js";
import { foodRow, type FoodRow } from "./find.js";
import { ROOT } from "./reference-build.js";

export const OFF_CREDIT = "Product data from Open Food Facts, ODbL";
const VERSION = (() => { try { return (JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")) as { version: string }).version; } catch { return "0"; } })();
/** Who is asking, as Open Food Facts asks apps to say: the app and its version, nothing personal. */
export const USER_AGENT = `Tavi/${VERSION} (personal food log)`;
export const OFF_FIELDS = "code,product_name,product_name_en,brands,quantity,serving_size,serving_quantity,nutriments,nutrition_data_per";
export const offUrl = (code: string) => `https://world.openfoodfacts.org/api/v2/product/${code}.json?fields=${OFF_FIELDS}`;
export const PER_MINUTE = 15;
const FOUND_DAYS = 30, MISSING_DAYS = 7;

/** An EAN-8, UPC-A, EAN-13 or GTIN-14 with a right check digit. */
export function validBarcode(code: string) {
  if (!/^(\d{8}|\d{12,14})$/.test(code)) return false;
  const digits = [...code].map(Number), check = digits.pop()!;
  const sum = digits.reverse().reduce((n, d, i) => n + d * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check;
}

export type Product = { barcode: string; name: string; brand: string; basis: "g" | "ml"; per100: Figures; serve_g: number | null; serve_name: string; quantity: string };
export type Lookup =
  | { found: true; from: "his" | "cache" | "openfoodfacts"; product: Product; food: string | null; credit: string | null }
  | { found: false; reason: "bad_code" | "not_found" | "incomplete" | "busy" | "offline"; words: string; wait_s?: number };
const NOT_FOUND = "Not found. Photograph the nutrition panel.";

/* ---------- the 15-a-minute limit ---------- */
let reads: number[] = [];
/** May another product be read from Open Food Facts now? When not, how many seconds until one may. */
export function mayRead(now = Date.now()): { ok: true } | { ok: false; wait_s: number } {
  reads = reads.filter(t => now - t < 60_000);
  if (reads.length >= PER_MINUTE) return { ok: false, wait_s: Math.max(1, Math.ceil((reads[0] + 60_000 - now) / 1000)) };
  reads.push(now);
  return { ok: true };
}
export const resetReads = () => { reads = []; };

/* ---------- Open Food Facts' answer to our shape ---------- */
type Off = { status?: number; product?: { product_name?: string; product_name_en?: string; brands?: string; quantity?: string; serving_size?: string; serving_quantity?: number | string; nutriments?: Record<string, number | string> } };
const n = (v: unknown) => { const x = typeof v === "string" ? Number(v) : v; return typeof x === "number" && Number.isFinite(x) && x >= 0 ? x : null; };
/** A found product with every figure we need, or why not. */
export function readOff(code: string, body: Off): { status: "found"; product: Product } | { status: "not_found" | "incomplete"; why: string } {
  const p = body.product;
  if (body.status !== 1 || !p) return { status: "not_found", why: "Open Food Facts doesn't have it" };
  const name = (p.product_name_en || p.product_name || "").trim();
  const k = p.nutriments ?? {};
  const kj = n(k["energy-kj_100g"]) ?? (String(k.energy_unit ?? "kJ").toLowerCase() === "kj" ? n(k.energy_100g) : null) ?? (n(k["energy-kcal_100g"]) !== null ? Math.round(n(k["energy-kcal_100g"])! * 4.184) : null);
  const sodium = n(k.sodium_100g) !== null ? n(k.sodium_100g)! * 1000 : n(k.salt_100g) !== null ? n(k.salt_100g)! * 400 : null;
  const alcoholVol = n(k.alcohol_100g); // % by volume
  const quantity = (p.quantity ?? "").trim();
  const basis: Product["basis"] = /\d\s*(ml|cl|l)\b/i.test(quantity) ? "ml" : "g";
  const per100: Figures = { ...empty(), kj, protein_g: n(k.proteins_100g), fat_g: n(k.fat_100g), sat_fat_g: n(k["saturated-fat_100g"]), carb_g: n(k.carbohydrates_100g),
    sugars_g: n(k.sugars_100g), fibre_g: n(k.fiber_100g), sodium_mg: sodium === null ? null : Math.round(sodium), alcohol_g: alcoholVol === null ? null : round(alcoholVol * 0.789, 1) };
  if (!name) return { status: "incomplete", why: "it has no name" };
  if (kj === null || per100.protein_g === null || per100.fat_g === null || per100.carb_g === null) return { status: "incomplete", why: "its energy, protein, fat or carbohydrate is missing" };
  const check = checkPanel({ per_100: Object.fromEntries(Object.entries(per100).filter(([, v]) => v !== null)) as never, basis });
  if (!check.ok) return { status: "incomplete", why: `its figures don't add up (${check.problems[0]})` };
  const serve = n(p.serving_quantity);
  return { status: "found", product: { barcode: code, name, brand: (p.brands ?? "").split(",")[0].trim(), basis, per100, serve_g: serve && serve > 0 ? round(serve, 1) : null, serve_name: (p.serving_size ?? "").trim().slice(0, 60), quantity: quantity.slice(0, 60) } };
}

const fromFood = (f: FoodRow): Product => ({ barcode: f.barcode!, name: f.name, brand: f.brand, basis: f.basis === "ml" ? "ml" : "g",
  per100: { kj: f.kj, protein_g: f.protein_g, fat_g: f.fat_g, sat_fat_g: f.sat_fat_g, carb_g: f.carb_g, sugars_g: f.sugars_g, fibre_g: f.fibre_g, sodium_mg: f.sodium_mg, alcohol_g: f.alcohol_g },
  serve_g: f.serve_g, serve_name: f.serve_name, quantity: "" });
type CacheRow = { barcode: string; status: string; fetched_at: string; body_json: string };

/** Look a barcode up: his foods, the answers kept here, then Open Food Facts. */
export async function lookupBarcode(code: string, o: { fetcher?: typeof fetch; now?: Date } = {}): Promise<Lookup> {
  const now = o.now ?? new Date();
  const clean = code.replace(/\s/g, "");
  if (!validBarcode(clean)) return { found: false, reason: "bad_code", words: "That barcode didn't read right. Try again, or type the numbers under it." };
  const mine = db.prepare("SELECT * FROM eating_foods WHERE barcode = ?").get(clean) as FoodRow | undefined;
  if (mine) return { found: true, from: "his", product: fromFood(mine), food: mine.id, credit: mine.source === "openfoodfacts" ? OFF_CREDIT : null };
  const kept = db.prepare("SELECT * FROM eating_product_cache WHERE barcode = ?").get(clean) as CacheRow | undefined;
  if (kept) {
    const age = (now.getTime() - Date.parse(kept.fetched_at)) / 86_400_000;
    if (kept.status === "found" && age < FOUND_DAYS) return { found: true, from: "cache", product: JSON.parse(kept.body_json) as Product, food: null, credit: OFF_CREDIT };
    if (kept.status !== "found" && age < MISSING_DAYS) return { found: false, reason: kept.status === "incomplete" ? "incomplete" : "not_found", words: NOT_FOUND };
  }
  const may = mayRead(now.getTime());
  if (!may.ok) return { found: false, reason: "busy", words: `Too many product look-ups this minute. Try again in ${may.wait_s} seconds.`, wait_s: may.wait_s };
  let body: Off;
  try {
    const r = await (o.fetcher ?? fetch)(offUrl(clean), { headers: { "User-Agent": USER_AGENT, Accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
    if (r.status === 404) body = { status: 0 };
    else if (!r.ok) return { found: false, reason: "offline", words: "Open Food Facts didn't answer just now. Try again in a minute, or photograph the nutrition panel." };
    else body = await r.json() as Off;
  } catch {
    return { found: false, reason: "offline", words: "Can't reach Open Food Facts just now. Try again in a minute, or photograph the nutrition panel." };
  }
  const read = readOff(clean, body);
  const keep = (status: string, value: unknown) => db.prepare("INSERT INTO eating_product_cache(barcode,status,fetched_at,body_json) VALUES (?,?,?,?) ON CONFLICT(barcode) DO UPDATE SET status=excluded.status, fetched_at=excluded.fetched_at, body_json=excluded.body_json").run(clean, status, now.toISOString(), JSON.stringify(value));
  if (read.status !== "found") { keep(read.status, { why: read.why }); return { found: false, reason: read.status, words: NOT_FOUND }; }
  keep("found", read.product);
  return { found: true, from: "openfoodfacts", product: read.product, food: null, credit: OFF_CREDIT };
}
/** Keep a product he logged among his foods (one row a barcode). */
export function keepProduct(p: Product, source: "openfoodfacts" | "label" = "openfoodfacts"): FoodRow {
  const now = nowIso(), f = p.per100;
  const id = (db.prepare("SELECT id FROM eating_foods WHERE barcode = ?").get(p.barcode) as { id: string } | undefined)?.id ?? `food_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  db.prepare(`INSERT INTO eating_foods(id,kind,name,brand,basis,kj,protein_g,fat_g,sat_fat_g,carb_g,sugars_g,fibre_g,sodium_mg,alcohol_g,serve_g,serve_name,source,source_id,barcode,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, brand=excluded.brand, basis=excluded.basis, kj=excluded.kj, protein_g=excluded.protein_g,
    fat_g=excluded.fat_g, sat_fat_g=excluded.sat_fat_g, carb_g=excluded.carb_g, sugars_g=excluded.sugars_g, fibre_g=excluded.fibre_g, sodium_mg=excluded.sodium_mg, alcohol_g=excluded.alcohol_g,
    serve_g=excluded.serve_g, serve_name=excluded.serve_name, source=excluded.source, updated_at=excluded.updated_at`)
    .run(id, "product", p.name.slice(0, 120), p.brand.slice(0, 80), p.basis, f.kj, f.protein_g, f.fat_g, f.sat_fat_g, f.carb_g, f.sugars_g, f.fibre_g, f.sodium_mg, f.alcohol_g, p.serve_g, p.serve_name, source, p.barcode, p.barcode, now, now);
  return foodRow(id)!;
}
