// The CAD engine's 23 MB of WebAssembly stays out of the app and out of start-up: nothing the app's build pulls in
// (everything under ui/src and whatever it imports, src/shared included) imports Replicad, OpenCascade or src/cad;
// on the PC side only src/cad's worker loads them, through src/cad/oc.ts, on the first job; and the gateway's
// start-up imports never reach the worker, the loader or the engine. Reads the source only; a made-up tree proves the
// reader catches a planted import.
import { TEST_DIR } from "../isolate.js"; // first
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const ENGINE_PACKAGES = /^(?:replicad|replicad-opencascadejs|opentype\.js|flatbush)(?:\/|$)/;

type Use = { spec: string; typeOnly: boolean; dynamic: boolean };
/** Every import in a file: its specifier, whether it is for types only (erased), and whether it is import(). */
function usesIn(text: string): Use[] {
  const code = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
  const out: Use[] = [];
  for (const m of code.matchAll(/(?:^|[;\n}])\s*(import|export)\s+(type\s+)?([^"'`;]*?\bfrom\s*)?["']([^"']+)["']/g)) out.push({ spec: m[4], typeOnly: !!m[2], dynamic: false });
  for (const m of code.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)) out.push({ spec: m[1], typeOnly: false, dynamic: true });
  return out;
}
function resolve(from: string, spec: string): string | null {
  if (!spec.startsWith(".")) return null;
  const bare = path.resolve(path.dirname(from), spec.replace(/\?.*$/, ""));
  for (const c of [bare, bare.replace(/\.js$/, ".ts"), bare.replace(/\.js$/, ".tsx"), `${bare}.ts`, `${bare}.tsx`, path.join(bare, "index.ts")]) if (existsSync(c) && statSync(c).isFile()) return c;
  return null;
}
const walkDir = (dir: string): string[] => readdirSync(dir).flatMap((n) => (statSync(path.join(dir, n)).isDirectory() ? walkDir(path.join(dir, n)) : /\.(tsx?|mts)$/.test(n) ? [path.join(dir, n)] : []));
/** Everything reachable from the starts: each file, and the packages it names. */
function reach(starts: string[], follow: (u: Use) => boolean) {
  const seen = new Map<string, Use[]>();
  const todo = [...starts];
  while (todo.length) {
    const f = todo.pop()!;
    if (seen.has(f)) continue;
    const uses = usesIn(readFileSync(f, "utf8"));
    seen.set(f, uses);
    for (const u of uses) {
      if (!follow(u)) continue;
      const next = resolve(f, u.spec);
      if (next && /\.(tsx?|mts)$/.test(next)) todo.push(next);
    }
  }
  return seen;
}
/** What in the app's build reaches the engine: a package or a file under src/cad. */
function appProblems(root: string) {
  const files = reach(walkDir(path.join(root, "ui", "src")), () => true);
  const cad = path.join(root, "src", "cad") + path.sep;
  const problems: string[] = [];
  const rel = (f: string) => path.relative(root, f).replaceAll(path.sep, "/");
  for (const [f, uses] of files) {
    if (f.startsWith(cad)) problems.push(`${rel(f)} is under src/cad`);
    for (const u of uses) if (ENGINE_PACKAGES.test(u.spec)) problems.push(`${rel(f)} imports ${u.spec}`);
  }
  return { problems, count: files.size };
}

// The reader itself: a made-up app that reaches the engine through a shared file is caught.
const fake = path.join(TEST_DIR, "made-up-app");
const put = (name: string, text: string) => (mkdirSync(path.dirname(path.join(fake, name)), { recursive: true }), writeFileSync(path.join(fake, name), text));
put("ui/src/viewer.ts", 'import { shape } from "../../src/shared/shape.js";\nexport const v = shape;\n');
put("src/shared/shape.ts", '// a comment naming "replicad" is not an import\nexport { build as shape } from "../cad/engine.js";\n');
put("src/cad/engine.ts", 'import * as R from "replicad";\nexport const build = R;\n');
assert.deepEqual(appProblems(fake).problems.sort(), ["src/cad/engine.ts imports replicad", "src/cad/engine.ts is under src/cad"]);

// The real app: none of it.
const app = appProblems(repo);
assert.ok(app.count > 200, `the reader followed the app's imports (${app.count} files)`);
assert.deepEqual(app.problems, [], "nothing the app builds reaches the CAD engine");
const uiPackage = JSON.parse(readFileSync(path.join(repo, "ui", "package.json"), "utf8"));
for (const k of ["dependencies", "devDependencies"]) for (const name of Object.keys(uiPackage[k] ?? {})) assert.ok(!ENGINE_PACKAGES.test(name), `the app's package list has ${name}`);
// the engine's packages are the PC's own (the root package list), at exact versions
const rootPackage = JSON.parse(readFileSync(path.join(repo, "package.json"), "utf8"));
assert.equal(rootPackage.dependencies.replicad, "1.2.1");
assert.equal(rootPackage.dependencies["replicad-opencascadejs"], "1.2.1");

// The PC side: only src/cad names the engine's packages, and only for types or through the loader (src/cad/oc.ts).
const cadDir = path.join(repo, "src", "cad");
for (const f of ["service.ts", "worker.ts", "oc.ts", "engine.ts"]) assert.ok(existsSync(path.join(cadDir, f)), `src/cad/${f}`);
for (const f of walkDir(path.join(repo, "src"))) {
  const named = usesIn(readFileSync(f, "utf8")).filter((u) => ENGINE_PACKAGES.test(u.spec));
  if (!f.startsWith(cadDir + path.sep)) assert.deepEqual(named, [], `${path.relative(repo, f)} imports the engine's packages`);
  else for (const u of named) assert.ok(u.typeOnly, `${path.relative(repo, f)} imports ${u.spec} for more than its types`);
}
const loader = readFileSync(path.join(cadDir, "oc.ts"), "utf8");
assert.match(loader, /await import\(/, "the loader imports the packages only when asked");
// the worker is started by its address, never imported; the loader and the engine only by the worker
for (const f of walkDir(path.join(repo, "src"))) {
  for (const u of usesIn(readFileSync(f, "utf8"))) {
    const to = resolve(f, u.spec);
    if (!to || u.typeOnly) continue;
    if (to === path.join(cadDir, "worker.ts")) assert.fail(`${path.relative(repo, f)} imports the worker`);
    if ((to === path.join(cadDir, "oc.ts") || to === path.join(cadDir, "engine.ts")) && f !== path.join(cadDir, "worker.ts")) assert.fail(`${path.relative(repo, f)} imports ${path.relative(repo, to)}`);
  }
}
assert.match(readFileSync(path.join(cadDir, "service.ts"), "utf8"), /new Worker\(new URL\("\.\/worker\.ts", import\.meta\.url\)/);

// The gateway's start-up (its static imports, types aside) never reaches the worker, the loader or the engine.
const startup = reach([path.join(repo, "src", "gateway", "server.ts")], (u) => !u.typeOnly && !u.dynamic);
assert.ok(startup.size > 100, `the reader followed the gateway's imports (${startup.size} files)`);
for (const f of ["worker.ts", "oc.ts", "engine.ts"]) assert.ok(!startup.has(path.join(cadDir, f)), `start-up reaches src/cad/${f}`);
assert.ok(startup.has(path.join(cadDir, "service.ts")), "the model tools reach the service (it starts nothing by itself)");

// And at run time: loading the model tools and the service starts no engine.
const { cadEngineState } = await import("../../src/cad/service.js");
await import("../../src/brain/modelTools.js");
assert.equal(cadEngineState().started, false);

console.log(`CAD guard: the app's ${app.count} files and the gateway's ${startup.size} start-up files never reach the engine; only its worker loads it, on the first job.`);
