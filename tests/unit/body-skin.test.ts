// The skin spot diary on the PC: the words in every branch and the change rule, photos due after 30 days, spots, a
// photo session saved with its photo and thumbnail in the isolated data folder (the mm worked out again here), deleting
// a session or a spot with its files, the routes' sign-in checks, and the bots' tools: figures and fixed words only,
// never a photo or an outline, and a test turn saves nothing. Made-up data only: the "photos" are a few bytes shaped
// like a JPEG, and the outlines are drawn in code.
import { TEST_DIR } from "../isolate.js"; // first
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { db } from "../../src/store/db.js";
import { getSetting, setSetting } from "../../src/store/proactive.js";
import * as skin from "../../src/body/skin.js";
import { NEVER } from "../../src/body/words.js";
import { spotFigures, type Ellipse, type Pt } from "../../src/body/skin-figures.js";
import { deleteSpot, jpegSize, lastScale, newSpot, skinScreen, spotPage, takeSkin, updateSpot } from "../../src/body/skin-service.js";
import { checksScreen, readForBot, removeCheck, reworkCheck } from "../../src/body/service.js";
import { BODY_DIR, getCheck, listChecks } from "../../src/body/store.js";
import type { SkinValues } from "../../src/body/skin-shape.js";
import { rig } from "./hq-api-fixture.test.js";

setSetting("time.zone", "Australia/Sydney");

/* ---------- the words, the change rule, photos due ---------- */
const { sessionWords, CHANGE_LINE, FIRST_PHOTO } = skin;
assert.equal(sessionWords({ width: 6.1, day: "2026-12-07" }), `6.1 mm across. ${FIRST_PHOTO}`);
assert.equal(sessionWords({ width: 6.1, day: "2026-12-07", answers: { raised: true } }), `6.1 mm across. ${FIRST_PHOTO} ${CHANGE_LINE}`, "a yes on the first photo");
assert.equal(sessionWords({ width: 6.1, day: "2026-12-07", answers: { changed: false, itch_bleed: false, raised: false } }), `6.1 mm across. ${FIRST_PHOTO}`, "no to all three");
assert.equal(sessionWords({ width: 6.1, day: "2026-12-07", earlier: { width: 5.4, day: "2026-03-09" } }), `6.1 mm across. 5.4 mm in March: 0.7 mm wider. ${CHANGE_LINE}`, "the brief's own example");
assert.equal(sessionWords({ width: 6.0, day: "2026-12-07", earlier: { width: 5.6, day: "2026-11-02" } }), "6.0 mm across. 5.6 mm in November: about the same.");
assert.equal(sessionWords({ width: 5.9, day: "2026-12-07", earlier: { width: 5.4, day: "2026-11-02" } }), "5.9 mm across. 5.4 mm in November: about the same.", "exactly 0.5 mm is inside the margin");
assert.equal(sessionWords({ width: 12.0, day: "2026-12-07", earlier: { width: 11.0, day: "2026-11-02" } }), "12.0 mm across. 11.0 mm in November: about the same.", "a tenth of a larger spot is the margin");
assert.equal(sessionWords({ width: 12.3, day: "2026-12-07", earlier: { width: 11.0, day: "2026-11-02" } }), `12.3 mm across. 11.0 mm in November: 1.3 mm wider. ${CHANGE_LINE}`);
assert.equal(sessionWords({ width: 4.6, day: "2026-12-07", earlier: { width: 5.4, day: "2025-12-20" } }), "4.6 mm across. 5.4 mm in December 2025: 0.8 mm narrower.", "narrower is said plainly, from another year");
assert.equal(sessionWords({ width: 4.6, day: "2026-12-07", earlier: { width: 5.4, day: "2026-12-01" }, answers: { itch_bleed: true } }), `4.6 mm across. 5.4 mm on 1 December: 0.8 mm narrower. ${CHANGE_LINE}`, "a yes always brings the line");
assert.equal(sessionWords({ width: 5.4, day: "2026-12-07", earlier: { width: 5.4, day: "2026-11-07" }, answers: { changed: true } }), `5.4 mm across. 5.4 mm in November: about the same. ${CHANGE_LINE}`);
assert.equal(skin.change(6.0, 6.0), "same"); assert.equal(skin.change(6.7, 6.0), "wider"); assert.equal(skin.change(6.6, 6.0), "same"); assert.equal(skin.change(5.3, 6.0), "narrower");
assert.equal(skin.isDue(null, "2026-12-07"), true, "a spot with no photo");
assert.equal(skin.isDue("2026-11-07", "2026-12-07"), false, "30 days is not yet due");
assert.equal(skin.isDue("2026-11-06", "2026-12-07"), true, "31 days is");
const sentences: string[] = [...(Object.values(skin) as unknown[]).filter((v): v is string => typeof v === "string"), ...skin.QUESTIONS.map(q => q.text),
  sessionWords({ width: 6.1, day: "2026-12-07", earlier: { width: 5.4, day: "2026-03-09" }, answers: { changed: true } })];
for (const s of sentences) for (const word of [...NEVER, ...skin.SKIN_NEVER]) assert.ok(!word.test(s), `"${s}" must not say ${word}`);

/* ---------- spots ---------- */
const forearm = newSpot({ name: "Left forearm, near the elbow", area: "forearm", side: "left" }, new Date("2026-09-01T00:00:00Z"));
assert.match(forearm.id, /^spot_[a-f0-9]{16}$/); assert.equal(forearm.notes, ""); assert.equal(forearm.due, true); assert.equal(forearm.last, null);
assert.throws(() => newSpot({ name: " ", area: "forearm" }), /Give the spot a name/);
assert.throws(() => newSpot({ name: "Somewhere", area: "elbow pit" }), /choose where it is/);
assert.throws(() => newSpot({ name: "Somewhere", area: "back", photo: "x" }), /choose where it is/);
const shoulder = newSpot({ name: "Right shoulder blade", area: "back", side: "right", notes: "Under the strap" });
assert.equal(updateSpot(shoulder.id, { name: "Right shoulder blade, top" }).name, "Right shoulder blade, top");
assert.throws(() => updateSpot(shoulder.id, { colour: "red" }), /could not be read/);
assert.throws(() => updateSpot("spot_0000000000000000", { name: "x" }), /no longer here/);

/* ---------- a photo session ---------- */
/** A few bytes shaped like a JPEG of this size: the start, a JFIF header, a frame header, filler, the end. */
const jpeg = (w: number, h: number) => Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]),
  Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01]),
  Buffer.alloc(200, 7), Buffer.from([0xff, 0xd9]),
]);
assert.deepEqual(jpegSize(jpeg(1200, 900)), { w: 1200, h: 900 }); assert.equal(jpegSize(Buffer.from("not a picture")), null);
const ring = (cx: number, cy: number, a: number, b: number, n = 120): Pt[] => Array.from({ length: n }, (_, i) => [cx + a * Math.cos(2 * Math.PI * i / n), cy + b * Math.sin(2 * Math.PI * i / n)]);
const coin = { cx: 400, cy: 500, a: 118, b: 118, angle: 0, made: "auto" as const };
function session(spot: string, half: number, o: { answers?: Record<string, boolean>; scale?: { kind: string; mm: number }; coin?: typeof coin; tamper?: number; photo?: Buffer; w?: number } = {}) {
  const c = o.coin ?? coin, outline = ring(800, 480, half, 20), { made: _made, ...ellipse } = c;
  // The phone works its figures out with the coin's size from the same table the PC uses.
  const kind = o.scale?.kind ?? "10c", f = spotFigures(outline, ellipse as Ellipse, kind in skin.COINS ? skin.COINS[kind as skin.CoinKind].mm : o.scale!.mm);
  return {
    kind: "skin", spot, scale: o.scale ?? { kind: "10c", mm: 23.6 }, coin: c, outline, made: "auto", answers: o.answers ?? {},
    figures: { px_per_mm: f.px_per_mm, width_mm: f.width_mm + (o.tamper ?? 0), across_mm: f.across_mm, area_mm2: f.area_mm2 },
    photo: { w: o.w ?? 1200, h: 900, jpeg: (o.photo ?? jpeg(1200, 900)).toString("base64") },
    thumb: { x: 650, y: 330, side: 300, px: 480, jpeg: jpeg(480, 480).toString("base64") }, device: "Test phone",
  };
}
assert.equal(lastScale().kind, "10c", "a 10 cent coin until he has used something");
const first = takeSkin(session(forearm.id, 27, { scale: { kind: "20c", mm: 30 } }), new Date("2026-09-10T00:00:00Z"));
let v = first.values as SkinValues;
assert.equal(first.kind, "skin"); assert.equal(first.quality, "good"); assert.equal(first.local_day, "2026-09-10");
assert.deepEqual(v.scale, { kind: "20c", mm: 28.65 }, "a coin's size comes from the PC's own table");
assert.equal(lastScale().kind, "20c", "the scale is remembered on the PC"); assert.match(getSetting("body.skin_scale"), /20c/);
assert.equal(v.width_mm, Math.round(54 / (236 / 28.65) * 10) / 10, "worked out again with the coin's true size");
assert.equal(first.words, `${v.width_mm.toFixed(1)} mm across. ${FIRST_PHOTO}`);
assert.deepEqual(readdirSync(BODY_DIR).sort(), [`${first.id}.jpg`, `${first.id}.json.gz`, `${first.id}.thumb.jpg`].sort(), "the photo, its thumbnail and what was sent, in the data folder");
assert.equal(BODY_DIR, path.join(TEST_DIR, "body"));
removeCheck(first.id);
assert.ok(!existsSync(path.join(BODY_DIR, `${first.id}.jpg`)) && !existsSync(path.join(BODY_DIR, `${first.id}.thumb.jpg`)), "deleting a session takes its files");

const march = takeSkin(session(forearm.id, 27), new Date("2026-03-09T00:00:00Z"));
v = march.values as SkinValues;
assert.equal(v.width_mm, 5.4); assert.equal(v.across_mm, 4); assert.equal(v.px_per_mm, 10); assert.equal(v.flat, 1); assert.equal(v.made, "auto");
assert.equal(v.photo.file, `${march.id}.jpg`); assert.equal(v.thumb.px, 480);
assert.equal(march.words, `5.4 mm across. ${FIRST_PHOTO}`);
const april = takeSkin(session(forearm.id, 28, { answers: { changed: false } }), new Date("2026-04-09T00:00:00Z"));
assert.equal(april.words, "5.6 mm across. 5.4 mm in March: about the same.");
const may = takeSkin(session(forearm.id, 30.5, { answers: { itch_bleed: false } }), new Date("2026-05-09T00:00:00Z"));
assert.equal(may.words, `6.1 mm across. 5.6 mm in April: about the same.`, "0.5 mm is inside the margin");
assert.equal(takeSkin(session(forearm.id, 33.5), new Date("2026-06-01T00:00:00Z")).words, "6.7 mm across. 6.1 mm in May: about the same.", "0.6 is inside a tenth of 6.1");
removeCheck(listChecks({ kind: "skin" })[0].id);
const june = takeSkin(session(forearm.id, 34), new Date("2026-06-10T00:00:00Z"));
assert.equal(june.words, `6.8 mm across. 6.1 mm in May: 0.7 mm wider. ${CHANGE_LINE}`);
// Refused: figures that don't add up, not a JPEG, a size that isn't the photo's, an unknown or put-away spot, an outline off the photo.
const refused = (input: unknown, why: RegExp) => assert.throws(() => takeSkin(input, new Date("2026-06-11T00:00:00Z")), why);
refused(session(forearm.id, 30, { tamper: 0.4 }), /didn't add up/);
refused(session(forearm.id, 30, { photo: Buffer.from("plain words, not a picture") }), /could not be read/);
refused(session(forearm.id, 30, { photo: jpeg(1000, 900) }), /could not be read/);
refused(session(forearm.id, 30, { photo: jpeg(2400, 900), w: 2400 }), /could not be read/);
refused(session("spot_0000000000000000", 30), /no longer here/);
refused({ ...session(forearm.id, 30), outline: ring(1300, 480, 30, 20) }, /off the photo/);
refused({ ...session(forearm.id, 30), coin: { ...coin, b: 40 } }, /could not be read/);
refused({ ...session(forearm.id, 30), extra: true }, /could not be read/);
assert.equal(listChecks({ kind: "skin" }).length, 4, "nothing refused was kept");

/* ---------- the Checks page, a spot's page, due ---------- */
let screen = skinScreen(new Date("2026-07-05T00:00:00Z"));
assert.deepEqual(screen.spots.map(s => s.name), ["Left forearm, near the elbow", "Right shoulder blade, top"]);
const fa = screen.spots[0];
assert.equal(fa.sessions, 4); assert.equal(fa.last?.id, june.id); assert.equal(fa.last?.width_mm, 6.8); assert.equal(fa.due, false, "25 days after the last photo");
assert.equal(screen.spots[1].due, true, "no photo yet");
assert.equal(skinScreen(new Date("2026-07-20T00:00:00Z")).spots[0].due, true, "40 days after");
assert.deepEqual(checksScreen(new Date("2026-07-05T00:00:00Z")).skin.spots.map(s => s.id), screen.spots.map(s => s.id), "on the Checks page");
const page = spotPage(forearm.id);
assert.deepEqual(page.sessions.map(s => s.id), [march.id, april.id, may.id, june.id], "oldest first");
updateSpot(shoulder.id, { archived: true }, new Date("2026-07-05T00:00:00Z"));
screen = skinScreen(new Date("2026-07-05T00:00:00Z"));
assert.deepEqual(screen.archived.map(s => s.id), [shoulder.id]); assert.equal(screen.archived[0].due, false, "a put-away spot is never due");
assert.throws(() => takeSkin(session(shoulder.id, 30), new Date()), /put away/);
updateSpot(shoulder.id, { archived: false });
assert.equal(skinScreen().spots.length, 2);

// Deleting a session: its files go, and the next one's words compare with the one before it.
removeCheck(april.id);
assert.equal(getCheck(may.id)?.words, `6.1 mm across. 5.4 mm in March: 0.7 mm wider. ${CHANGE_LINE}`);
// Worked out again from its own outline, coin and scale: the same figures.
db.prepare("UPDATE body_checks SET values_json = json_set(values_json, '$.width_mm', 99) WHERE id = ?").run(may.id);
assert.equal((reworkCheck(may.id).values as SkinValues).width_mm, 6.1);

/* ---------- the owner's routes ---------- */
const r = await rig();
let outsider = "";
try {
  const list = await r.request("/body/skin", "GET", undefined, true);
  assert.equal(list.status, 200); assert.equal(list.data.spots.length, 2); assert.equal(list.data.scale.kind, "10c");
  const made = await r.request("/body/skin/spots", "POST", { name: "Back of the neck", area: "neck" }, true);
  assert.equal(made.status, 200, made.text); outsider = made.data.id;
  assert.equal((await r.request("/body/skin/spots", "POST", { name: "Back of the neck", area: "neck" }, false, { origin: "https://elsewhere.invalid" })).status, 403);
  const sent = await r.request("/body/skin/sessions", "POST", session(outsider, 25), true);
  assert.equal(sent.status, 200, sent.text); assert.equal(sent.data.words, `5.0 mm across. ${FIRST_PHOTO}`);
  const photo = await fetch(`${r.base}/api/hq/body/skin/sessions/${sent.data.id}/photo`, { headers: { "x-forwarded-for": "100.64.0.0" } });
  assert.equal(photo.status, 200); assert.equal(photo.headers.get("content-type"), "image/jpeg"); assert.equal(photo.headers.get("cross-origin-resource-policy"), "same-origin");
  assert.deepEqual(Buffer.from(await photo.arrayBuffer()), jpeg(1200, 900), "the photo as it was sent");
  const thumb = await fetch(`${r.base}/api/hq/body/skin/sessions/${sent.data.id}/thumb`);
  assert.deepEqual(Buffer.from(await thumb.arrayBuffer()), jpeg(480, 480));
  // Another website and Tavi's own browser get nothing: not the photo, the list, a save or a delete.
  for (const headers of [{ origin: "https://elsewhere.invalid" }, { "x-tavi-agent": "1" }] as Record<string, string>[]) {
    assert.equal((await fetch(`${r.base}/api/hq/body/skin/sessions/${sent.data.id}/photo`, { headers })).status, 403);
    assert.equal((await r.request("/body/skin", "GET", undefined, false, headers)).status, 403);
    assert.equal((await r.request("/body/skin/sessions", "POST", session(outsider, 25), false, headers)).status, 403);
    assert.equal((await r.request(`/body/skin/spots/${outsider}`, "DELETE", undefined, false, headers)).status, 403);
  }
  assert.equal((await r.request("/body/skin/sessions/body_0000000000000000/photo")).status, 404);
  assert.equal((await r.request("/body/skin/sessions/../../harness.db/photo")).status, 404);
  assert.equal((await r.request("/body/skin/sessions/body_0000000000000000/photo.jpg")).status, 404);
  const spotView = await r.request(`/body/skin/spots/${outsider}`, "GET", undefined, true);
  assert.equal(spotView.data.sessions.length, 1); assert.equal(spotView.data.spot.name, "Back of the neck");
  assert.equal((await r.request(`/body/skin/spots/${outsider}`, "POST", { name: "Back of the neck, left" }, true)).data.name, "Back of the neck, left");
  assert.equal((await r.request("/body/checks?kind=skin", "GET", undefined, true)).data.checks.length, 4);
  const bad = await r.request("/body/skin/sessions", "POST", { kind: "skin", spot: outsider }, true);
  assert.equal(bad.status, 400); assert.equal(bad.data.error, "That photo could not be read. Take it again.");
  // A spot deleted takes every session and file with it.
  const gone = await r.request(`/body/skin/spots/${outsider}`, "DELETE", undefined, true);
  assert.equal(gone.status, 200); assert.deepEqual(gone.data, { deleted: outsider, photos: 1 });
  assert.ok(!readdirSync(BODY_DIR).some(name => name.startsWith(sent.data.id)), "its files are gone");
  assert.equal((await r.request(`/body/skin/spots/${outsider}`)).status, 400);
} finally { await r.close(); }

/* ---------- the bots' tools ---------- */
const { fakeAccountProtection } = await import("../fake-hermes.js");
const { createBot, getBot, leadBot } = await import("../../src/hq/bots.js");
const { newTurnCtx } = await import("../../src/brain/turn.js");
const { noteRequester } = await import("../../src/hq/turns/requester.js");
const { bodyTools } = await import("../../src/hq/toolbox/body.js");
const { bus } = await import("../../src/events.js");
fakeAccountProtection();
const lead = leadBot()!, other = createBot({ id: "fern", name: "Fern", servers: ["calc"] });
assert.ok(getBot(lead.id));
let job = 0;
const turn = (bot: string, o: { asked?: boolean; test?: boolean; client?: "phone" | "desktop" } = {}) => {
  const ctx = newTurnCtx(); ctx.bot = bot; ctx.turn.bot = bot; ctx.turn.job_id = `skin-job-${++job}`;
  if (o.asked !== undefined) noteRequester(ctx.turn.job_id, o.asked);
  if (o.test) ctx.test = true;
  if (o.client) ctx.turn.origin = { client: o.client, id: `${o.client}-1` };
  return ctx;
};
const call = async (ctx: ReturnType<typeof turn>, name: string, args: Record<string, unknown> = {}) => {
  const result = await bodyTools(ctx).find(t => t.name === name)!.handler(args as never, {});
  return { error: result.isError === true, value: JSON.parse((result.content[0] as { text: string }).text), text: (result.content[0] as { text: string }).text };
};
// Every body tool that opens the skin spot photos or reads a spot's figures carries the rules (open_health and
// log_body_weight never give a spot's figures).
const skinTools = bodyTools(turn(lead.id)).filter(t => ["open_body_check", "read_body_checks", "read_day"].includes(t.name));
assert.equal(skinTools.length, 3);
for (const t of skinTools) {
  assert.match(t.description, /Never comment on what a spot is or looks like, never say it is harmless, normal or nothing to worry about, never reassure/);
  assert.ok(t.description.includes(CHANGE_LINE), "the fixed line, word for word");
}
const shown: { item: { kind: string; title: string; payload: unknown } }[] = [];
const onItem = (e: { item: { kind: string; title: string; payload: unknown } }) => shown.push(e);
bus.on("item", onItem);
const opened = await call(turn(lead.id, { asked: true, client: "phone" }), "open_body_check", { kind: "skin" });
assert.ok(!opened.error, opened.text); assert.equal(opened.value.shown, "Skin spot photos"); assert.match(opened.value.message, /waiting for him to choose the spot and take the photo/);
assert.deepEqual(shown.at(-1)!.item.payload, { open: "skin" });
const rows = () => [(db.prepare("SELECT COUNT(*) n FROM items").get() as { n: number }).n, (db.prepare("SELECT COUNT(*) n FROM body_checks").get() as { n: number }).n, (db.prepare("SELECT COUNT(*) n FROM body_spots").get() as { n: number }).n];
const before = rows();
const practice = await call(turn(lead.id, { asked: true, test: true, client: "phone" }), "open_body_check", { kind: "skin" });
assert.match(practice.value.message, /test turn: a practice card was shown and nothing is saved/);
assert.deepEqual(shown.at(-1)!.item.payload, { open: "skin", practice: true });
assert.deepEqual(rows(), before, "a test turn saves nothing");
bus.off("item", onItem);
assert.match((await call(turn(other.id, { asked: true }), "read_body_checks", { kind: "skin" })).value.error, /does not grant/);
// A photo two days ago, about the same as June's but raised: the fixed line.
const lately = takeSkin(session(forearm.id, 37, { answers: { raised: true } }), new Date(Date.now() - 2 * 86_400_000));
assert.match(lately.words, new RegExp(`^7\\.4 mm across\\. 6\\.8 mm in June( 2026)?: about the same\\. ${CHANGE_LINE.replace(/\./g, "\\.")}$`));
// The daily record's checks part has that day's spot as its width, and the session's own words: never a photo.
const { daySummary } = await import("../../src/body/day-parts.js");
const dayPart = daySummary(lately.local_day).parts.checks;
assert.ok(dayPart); assert.match(dayPart.words, /Skin spot photos: 1 spot\./);
assert.deepEqual(dayPart.figures.at(-1), { label: "Left forearm, near the elbow", value: 7.4, unit: "mm" });
assert.ok(dayPart.lines?.includes(lately.words)); assert.ok(!/\.jpg|outline|thumb/.test(JSON.stringify(dayPart)));
for (const ctx of [turn(lead.id, { asked: true }), turn(lead.id, { asked: true, test: true })]) {
  const read = await call(ctx, "read_body_checks", { kind: "skin", days: 90 });
  assert.ok(!read.error, read.text);
  const spots = read.value.skin_spots as { spot: string; photos: number; photos_due: boolean; last_width_mm?: number; last_words?: string }[];
  assert.deepEqual(spots.map(s => s.spot), ["Left forearm, near the elbow", "Right shoulder blade, top"]);
  assert.equal(spots[0].photos, 4); assert.equal(spots[0].last_width_mm, 7.4); assert.equal(spots[0].photos_due, false); assert.equal(spots[0].last_words, lately.words);
  assert.equal(spots[1].photos, 0); assert.equal(spots[1].last_width_mm, undefined); assert.equal(spots[1].photos_due, true);
  const [one] = read.value.checks;
  assert.equal(read.value.checks.length, 1); assert.equal(one.kind, "skin"); assert.equal(one.words, lately.words);
  assert.deepEqual(one.figures, { spot: "Left forearm, near the elbow", width_mm: 7.4, across_mm: 4, area_mm2: (lately.values as SkinValues).area_mm2, scale: "10 cent coin", marked: "found by the app", phone_tilted: false,
    answers: { changed_since_last_time: "not answered", itches_or_bleeds: "not answered", raised_or_firm: "yes" }, any_yes: true });
  // Figures and words only: never a photo, its file, the outline, the coin's place or any list of points.
  assert.ok(!/\.jpg|outline"|"coin"|"long"|"short"|"thumb"|"photo"|body\/|base64/.test(read.text), read.text);
  const arrays: unknown[][] = []; JSON.parse(read.text, (_k, value) => (Array.isArray(value) && arrays.push(value), value));
  assert.ok(arrays.every(a => a.every(x => typeof x !== "number" && !Array.isArray(x))), "no points or series of numbers");
  assert.ok(!("morning_check" in read.value.normal) && !("alertness_test" in read.value.normal), "only the skin when asked for skin");
}
assert.equal((db.prepare("SELECT COUNT(*) n FROM body_checks").get() as { n: number }).n, 4, "reading changes nothing");
// Sessions older than the days asked for are left out, but every spot is still listed.
const recent = readForBot("skin", 14, new Date("2026-06-20T00:00:00Z"));
assert.deepEqual(recent.checks.map(c => c.local_day), [lately.local_day, "2026-06-10"], "from 7 June on: March and May are left out");
const figures = recent.checks[1].figures as { width_mm: number; marked: string; any_yes: boolean };
assert.equal(figures.width_mm, 6.8); assert.equal(figures.marked, "found by the app"); assert.equal(figures.any_yes, false);
assert.equal(recent.skin_spots!.length, 2);
assert.ok(!("skin_spots" in readForBot("pulse", 14)), "a pulse reading leaves the spots out");

// A spot deleted here: its sessions and files are gone.
deleteSpot(forearm.id);
assert.equal(listChecks({ kind: "skin" }).length, 0); assert.ok(!readdirSync(BODY_DIR).some(n => n.endsWith(".jpg")), "no photos left");
console.log("Skin spot diary: the words and change rule in every branch, due after 30 days, spots, sessions kept and checked with their files, deletes take the files, the routes refuse other sites and Tavi's browser, and the tools give figures and words only.");
