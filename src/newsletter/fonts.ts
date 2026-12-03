// The newsletter's labels and dates are set in Geist, the font the apps already ship (SIL Open Font License 1.1,
// ui/src/shared/fonts/LICENSES.md). Its Latin files are about 13 KB each, so three weights travel inside the saved file
// and the PDF looks the same on every device. The files come from the apps' own font package; if that package is not
// there, the newsletter quietly uses the device's own sans-serif instead.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const FILES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../ui/node_modules/@fontsource/geist/files");
let cached: string | undefined;
export function newsletterFonts(dir = FILES): string {
  if (dir === FILES && cached !== undefined) return cached;
  let css = "";
  try {
    for (const weight of [400, 600, 800]) {
      const bytes = readFileSync(path.join(dir, `geist-latin-${weight}-normal.woff2`));
      if (bytes.length > 60_000 || bytes.toString("ascii", 0, 4) !== "wOF2") throw new Error("not a font");
      css += `@font-face{font-family:"NL Sans";font-style:normal;font-weight:${weight};font-display:block;src:url(data:font/woff2;base64,${bytes.toString("base64")}) format("woff2")}`;
    }
  } catch { css = ""; }
  if (dir === FILES) cached = css;
  return css;
}
