// The face check's routes for the owner's apps, under /api/hq/body/face/... (body/routes.ts runs them, with the same
// checks as every Health route: his own apps, never another website or Tavi's own browser). The face diary's dates,
// saving a check, Claude's look at a check's photo (waited for by the phone; never asked twice), the photo reading
// setting (asked once on the phone), and a check's diary photo, which only this route serves.
import type { BodyRoutes } from "./routes.js";
import { faceDiary, faceLookSetting, lookAtFace, readStill, setFaceLook, takeFace } from "./face-service.js";
import { STILL_CHARS } from "./face-shape.js";

export const FACE_ROUTES: BodyRoutes = [
  [/^\/face$/, ["GET"], (_m, c) => c.send(200, faceDiary())],
  // The photo comes as base64 inside the check, so this one route takes a little more than the usual size.
  [/^\/face\/checks$/, ["POST"], async (_m, c) => c.send(200, takeFace(await c.read(STILL_CHARS + 4 * 1024 * 1024)))],
  [/^\/face\/checks\/(body_[a-f0-9]{16})\/look$/, ["POST"], async (m, c) => c.send(200, await lookAtFace(m[1]))],
  [/^\/face\/look$/, ["GET", "PUT"], async (_m, c) => c.send(200, c.method === "GET" ? { look: faceLookSetting() } : setFaceLook(await c.read()))],
  [/^\/face\/checks\/(body_[a-f0-9]{16})\/still$/, ["GET"], (m, c) => {
    const bytes = readStill(m[1]);
    if (bytes) c.photo(bytes); else c.send(404, { error: "That photo is no longer here." });
  }],
  // Anything else under /face is not part of it.
  [/^\/face(?:\/|$)/, ["GET", "POST", "PUT", "PATCH", "DELETE"], (_m, c) => c.send(404, { error: "That isn't part of the face check." })],
];
