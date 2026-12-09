// Sums up the bots' turn records (src/hq/turns/record.ts, "turn.usage" in the audit log) for a date range, so two
// periods can be compared: per bot, lane and model, the turns, medians and totals of tokens, steps, tool calls and time,
// the most used tools, and how many turns stopped at each limit. Counts and names only. Read-only.
//
//   node scripts/turn-usage.mjs <data folder> [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--test] [--json]
//
//   <data folder>  the folder holding harness.db
//   --from, --to   days on this PC's clock, both included (default: the last seven days, today included)
//   --test         test turns only (by default they are left out)
//   --json         the same summary as one JSON object
import { DatabaseSync } from "node:sqlite";
import path from "node:path";

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args.splice(i, 2)[1] : undefined; };
const fromArg = opt("--from"), toArg = opt("--to");
const tests = args.includes("--test"), asJson = args.includes("--json");
const folder = args.find((a) => !a.startsWith("--"));
if (!folder) { console.error("usage: node scripts/turn-usage.mjs <data folder> [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--test] [--json]"); process.exit(1); }
const day = (text, end) => {
  const at = /^\d{4}-\d{2}-\d{2}$/.test(text) ? new Date(`${text}T00:00:00`) : new Date(NaN);
  if (!Number.isFinite(at.getTime())) { console.error(`Give days as YYYY-MM-DD, not "${text}".`); process.exit(1); }
  if (end) at.setDate(at.getDate() + 1);
  return at;
};
const today = new Date(); today.setHours(0, 0, 0, 0);
const from = fromArg ? day(fromArg, false) : new Date(today.getTime() - 6 * 86_400_000);
const to = toArg ? day(toArg, true) : new Date(today.getTime() + 86_400_000);
const db = new DatabaseSync(path.join(path.resolve(folder), "harness.db"), { readOnly: true });
const rows = db.prepare("SELECT ts, ref, detail FROM audit_log WHERE event = 'turn.usage' AND ts >= ? AND ts < ? ORDER BY id").all(from.toISOString(), to.toISOString());
const records = rows.map((r) => { try { return { ref: r.ref, ...JSON.parse(r.detail) }; } catch { return null; } })
  .filter((r) => r && (r.test === true) === tests);
const problems = (() => {
  try { return db.prepare("SELECT ts, detail FROM audit_log WHERE event = 'problem.reported' AND ts >= ? AND ts < ? ORDER BY id").all(from.toISOString(), to.toISOString()).map((r) => JSON.parse(r.detail)); }
  catch { return []; }
})();
db.close();

const median = (values) => {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b), m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};
const sum = (values) => values.reduce((a, b) => a + b, 0);
const n = (v) => Math.round(v).toLocaleString("en-AU");
const secs = (ms) => ms >= 60_000 ? `${(ms / 60_000).toFixed(1)} min` : `${(ms / 1000).toFixed(1)} s`;
const count = (list, key) => list.reduce((m, r) => { const k = key(r); if (k) m[k] = (m[k] ?? 0) + 1; return m; }, {});
const sorted = (obj) => Object.fromEntries(Object.entries(obj).sort((a, b) => a[0].localeCompare(b[0])));

const groups = new Map();
for (const r of records) {
  const key = `${r.bot}|${r.lane}|${r.provider}|${r.model}`;
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key).push(r);
}
const summary = {
  from: from.toISOString(), to: to.toISOString(), test: tests, turns: records.length,
  groups: [...groups.values()].map((list) => {
    const cachedList = list.filter((r) => typeof r.cached === "number").map((r) => r.cached);
    return {
      bot: list[0].bot, lane: list[0].lane, provider: list[0].provider, model: list[0].model, turns: list.length,
      input: { median: median(list.map((r) => r.input)), total: sum(list.map((r) => r.input)) },
      output: { median: median(list.map((r) => r.output)), total: sum(list.map((r) => r.output)) },
      cached: { median: median(cachedList), total: sum(cachedList), reported: cachedList.length },
      steps: { median: median(list.map((r) => r.steps)), total: sum(list.map((r) => r.steps)) },
      tool_calls: { median: median(list.map((r) => r.tool_calls)), total: sum(list.map((r) => r.tool_calls)) },
      ms: { median: median(list.map((r) => r.ms)), total: sum(list.map((r) => r.ms)) },
      ended: sorted(count(list, (r) => r.ended)), limits: sorted(count(list, (r) => r.limit)),
    };
  }).sort((a, b) => a.bot.localeCompare(b.bot) || a.lane.localeCompare(b.lane) || a.model.localeCompare(b.model)),
  tools: Object.entries(records.reduce((m, r) => { for (const [k, v] of Object.entries(r.tools ?? {})) m[k] = (m[k] ?? 0) + v; return m; }, {}))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 25).map(([name, calls]) => ({ name, calls })),
  limits: sorted(count(records, (r) => r.limit)),
  ended: sorted(count(records, (r) => r.ended)),
  work: (() => {
    const jobs = new Map();
    for (const r of records.filter((r) => r.lane === "work" && r.ref)) jobs.set(r.ref, Math.max(jobs.get(r.ref) ?? 0, r.round ?? 1));
    const rounds = [...jobs.values()];
    return { jobs: rounds.length, rounds: { median: median(rounds), most: rounds.length ? Math.max(...rounds) : null } };
  })(),
  problems: problems.length ? Object.values(problems.reduce((m, p) => {
    const k = `${p.bot}|${p.kind}|${p.tool ?? ""}`;
    m[k] ??= { bot: p.bot, kind: p.kind, tool: p.tool ?? null, days: 0, count: 0 };
    m[k].days++; m[k].count += p.count ?? 1; return m;
  }, {})) : [],
};

if (asJson) { console.log(JSON.stringify(summary, null, 1)); process.exit(0); }
const lines = [];
const range = `${fromArg ?? from.toISOString().slice(0, 10)} to ${toArg ?? new Date(to.getTime() - 1).toISOString().slice(0, 10)}`;
if (!records.length) lines.push(`No turns recorded from ${range}${tests ? " (test turns only)" : ""}.`);
else {
  lines.push(`${records.length} ${records.length === 1 ? "turn" : "turns"} from ${range} (${tests ? "test turns only" : "real turns; test turns left out"}).`, "");
  for (const g of summary.groups) {
    lines.push(`${g.bot}  ${g.lane}  ${g.provider} ${g.model}: turns ${g.turns}`);
    lines.push(`  input median ${n(g.input.median)}, total ${n(g.input.total)}; output median ${n(g.output.median)}, total ${n(g.output.total)}`);
    lines.push(`  cached ${g.cached.reported ? `median ${n(g.cached.median)}, total ${n(g.cached.total)} (${g.cached.reported} of ${g.turns} turns reported it)` : "not reported"}`);
    lines.push(`  steps median ${g.steps.median}, tool calls median ${g.tool_calls.median}, total ${g.tool_calls.total}; time median ${secs(g.ms.median)}, total ${secs(g.ms.total)}`);
    lines.push(`  ended: ${Object.entries(g.ended).map(([k, v]) => `${k} ${v}`).join(", ")}${Object.keys(g.limits).length ? `; limits: ${Object.entries(g.limits).map(([k, v]) => `${k} ${v}`).join(", ")}` : ""}`);
  }
  lines.push("");
  if (summary.work.jobs) lines.push(`Longer work: ${summary.work.jobs} ${summary.work.jobs === 1 ? "job" : "jobs"}, rounds per job median ${summary.work.rounds.median}, most ${summary.work.rounds.most}.`);
  lines.push(`Top tools: ${summary.tools.map((t) => `${t.name} ${t.calls}`).join(", ") || "none"}.`);
  lines.push(`Stopped at a limit: ${Object.entries(summary.limits).map(([k, v]) => `${k} ${v}`).join(", ") || "none"}.`);
  lines.push(`Ended: ${Object.entries(summary.ended).map(([k, v]) => `${k} ${v}`).join(", ")}.`);
}
if (summary.problems.length) {
  lines.push("", "Problems reported by the bots (each kind, tool and bot counted once a day):");
  for (const p of summary.problems) lines.push(`  ${p.bot}: ${p.kind}${p.tool ? ` (${p.tool})` : ""}, on ${p.days} ${p.days === 1 ? "day" : "days"}, ${p.count} ${p.count === 1 ? "time" : "times"}`);
}
console.log(lines.join("\n"));
