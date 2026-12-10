// The CAD engine's exact shapes in the 3D viewer: a chunk of its own, fetched only for a model that uses joints, rounded
// edges, holes or curved outlines, and only once that model is already on screen as plain blocks. It fetches the
// model's file from the PC (src/cad/route.ts; the browser keeps it and asks again with its ETag, so a model opened again
// costs a 304), checks the file is for the very parts on screen (the route sends their hash), and turns it into what
// the viewer swaps in (src/shared/model3d/cadMesh.ts). Anything that goes wrong comes back as one plain sentence, or
// quietly when the file is for another version of the model (a change shown before it's saved stays plain) or the PC
// has no such model.
import type { CadDrawn } from "../../../../src/shared/model3d/cadMesh";
import { cadDrawn } from "../../../../src/shared/model3d/cadMesh";
// (the files made from what is drawn take the exact shapes too: the GLB, STL and room file, viewer.ts exportRoot)
export { withCadMeshes } from "../../../../src/shared/model3d/cadMesh";
import { decodeCad, partsText } from "../../../../src/shared/model3d/cadWire";
import type { ModelPayload } from "../../../../src/shared/protocol";

export type CadFetch = { ok: true; parts: CadDrawn[]; bytes: number } | { ok: false; error: string; quiet?: boolean };

/** Said when the PC couldn't be asked (the connection dropped) or the file couldn't be read. */
export const CAD_UNREACHABLE = "The exact shapes couldn't be fetched from the PC just now.";

/** SHA-256 of the text, as hex; null where the page can't (a page that isn't https or this PC's own). */
async function sha256(text: string) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return null;
  const h = new Uint8Array(await subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return [...h].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function fetchCad(itemId: string, payload: ModelPayload, signal?: AbortSignal): Promise<CadFetch> {
  let r: Response;
  try {
    r = await fetch(`/api/v2/model/${encodeURIComponent(itemId)}/cad`, { signal });
  } catch {
    return { ok: false, error: CAD_UNREACHABLE, quiet: !!signal?.aborted };
  }
  if (!r.ok) {
    const j = (await r.json().catch(() => null)) as { error?: unknown } | null;
    // (404: the PC has no such model now, or its saved parts use none of the fields: the blocks are right, said nothing)
    return { ok: false, error: typeof j?.error === "string" ? j.error : CAD_UNREACHABLE, quiet: r.status === 404 };
  }
  try {
    const bytes = new Uint8Array(await r.arrayBuffer());
    const theirs = r.headers.get("X-Model-Parts"),
      mine = theirs ? await sha256(partsText(payload.parts)) : null;
    if (theirs && mine && theirs !== mine) return { ok: false, error: "", quiet: true };
    const { info, arrays } = decodeCad(bytes);
    const parts = cadDrawn(payload, info, arrays);
    return typeof parts === "string" ? { ok: false, error: parts, quiet: true } : { ok: true, parts, bytes: bytes.byteLength };
  } catch (e) {
    return { ok: false, error: e instanceof Error && /CAD model/.test(e.message) ? e.message : CAD_UNREACHABLE, quiet: !!signal?.aborted };
  }
}
