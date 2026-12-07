// The skin spot diary's routes for the owner's apps, under /api/hq/body/skin/... (body/routes.ts runs them, with the
// same checks: his own apps, never another website or Tavi's own browser). His spots, a spot's photos, saving a photo
// session, and a session's photo and thumbnail, which only these routes serve.
import type { BodyRoutes } from "./routes.js";
import { deleteSpot, newSpot, skinScreen, spotPage, takeSkin, updateSpot } from "./skin-service.js";
import { readPhoto } from "./skin-store.js";

const SPOT = "(spot_[a-f0-9]{16})";
/** A photo session carries its photo and thumbnail, so it may be larger than the other requests. */
const SESSION_MAX = 24 * 1024 * 1024;
export const SKIN_ROUTES: BodyRoutes = [
  [/^\/skin$/, ["GET"], (_m, c) => c.send(200, skinScreen())],
  [/^\/skin\/spots$/, ["POST"], async (_m, c) => c.send(200, newSpot(await c.read()))],
  [new RegExp(`^/skin/spots/${SPOT}$`), ["GET", "POST", "DELETE"], async (m, c) => {
    if (c.method === "GET") c.send(200, spotPage(m[1]));
    else if (c.method === "DELETE") c.send(200, deleteSpot(m[1]));
    else c.send(200, updateSpot(m[1], await c.read()));
  }],
  [/^\/skin\/sessions$/, ["POST"], async (_m, c) => c.send(200, takeSkin(await c.read(SESSION_MAX)))],
  [/^\/skin\/sessions\/(body_[a-f0-9]{16})\/(photo|thumb)$/, ["GET"], (m, c) => {
    const bytes = readPhoto(m[1], m[2] as "photo" | "thumb");
    if (bytes) c.photo(bytes); else c.send(404, { error: "That photo is no longer here." });
  }],
  // Anything else under /skin is not part of it.
  [/^\/skin(?:\/|$)/, ["GET", "POST", "PUT", "PATCH", "DELETE"], (_m, c) => c.send(404, { error: "That isn't part of the skin spot photos." })],
];
