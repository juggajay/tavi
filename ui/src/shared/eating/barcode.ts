// Reading a barcode from a camera frame, behind one function. The browser's own barcode reader (the BarcodeDetector
// API) where it has one for packet barcodes; everywhere else (iPhone Safari) the barcode-detector library with its
// ZXing engine (both MIT). The engine's .wasm is one of the app's own built files (Vite's ?url import), so nothing is
// fetched from anywhere else; this file is part of the Scan page, so the library and its .wasm load only when that page
// opens. Test-only hook: globalThis.__taviBarcode(frame) stands in for the reader.
export type Reading = string | null | "not available";
type Detector = { detect(source: CanvasImageSource): Promise<{ rawValue: string }[]> };
const FORMATS = ["ean_13", "ean_8", "upc_a", "upc_e"] as const;
let reader: Promise<Detector | null> | null = null;

async function native(): Promise<Detector | null> {
  const Api = (globalThis as unknown as { BarcodeDetector?: { new (o: { formats: string[] }): Detector; getSupportedFormats?: () => Promise<string[]> } }).BarcodeDetector;
  if (!Api) return null;
  try {
    const supported = await Api.getSupportedFormats?.() ?? [];
    const formats = FORMATS.filter(f => supported.includes(f));
    return formats.length ? new Api({ formats }) : null;
  } catch { return null; }
}
async function library(): Promise<Detector | null> {
  try {
    const [{ BarcodeDetector, prepareZXingModule }, { default: wasm }] = await Promise.all([
      import("barcode-detector/ponyfill"), import("zxing-wasm/reader/zxing_reader.wasm?url"),
    ]);
    // the engine's .wasm from the app itself, never the library's default CDN address; fetched now, while the camera starts
    await prepareZXingModule({ overrides: { locateFile: (path: string, prefix: string) => path.endsWith(".wasm") ? wasm : prefix + path }, fireImmediately: true });
    return new BarcodeDetector({ formats: [...FORMATS] });
  } catch { return null; }
}
/** The reader for this phone, made once (the library is loaded the first time it is asked for). */
const ready = () => (reader ??= native().then(d => d ?? library()));

/** Whether this phone can read a barcode from the camera (and, on the library, load it now). */
export async function canRead() {
  if (typeof (globalThis as { __taviBarcode?: unknown }).__taviBarcode === "function") return true;
  return !!(await ready());
}
/** The barcode in a frame (its digits), null when none is seen, or "not available" when no reader could be loaded. */
export async function readBarcode(frame: CanvasImageSource): Promise<Reading> {
  const stub = (globalThis as { __taviBarcode?: (f: CanvasImageSource) => Reading | Promise<Reading> }).__taviBarcode;
  if (typeof stub === "function") return stub(frame);
  const d = await ready();
  if (!d) return "not available";
  try {
    const found = await d.detect(frame);
    return found.map(f => f.rawValue.replace(/\s/g, "")).find(v => /^\d{8,14}$/.test(v)) ?? null;
  } catch { return null; }
}
