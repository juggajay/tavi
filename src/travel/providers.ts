export type RouteRequest = { from: string; to: string; stops: string[]; best_order?: boolean; leave_at?: string; arrive_at?: string };
export type RouteResult = { seconds: number; metres: number; order: number[]; traffic: boolean; note?: string; source?: string; matched?: string[] };
export type RouteProvider = { route(request: RouteRequest, key: string, signal: AbortSignal): Promise<RouteResult> };
export type RouteFetch = typeof fetch;

async function reply(fetcher: RouteFetch, url: string, options: RequestInit, signal: AbortSignal) {
  const r = await fetcher(url, { ...options, redirect: "error", signal });
  if (!r.ok) throw new Error("The routing service could not return a route. Check its key and service access.");
  const text = await r.text(); if (text.length > 2_000_000) throw new Error("The routing reply was too large.");
  return JSON.parse(text);
}
const order = (r: RouteRequest) => r.stops.map((_, i) => i);

/** Fixed addresses only. Neither adapter searches the web or follows a redirect. */
export function routesProvider(fetcher: RouteFetch = fetch): RouteProvider {
  return { async route(r, key, signal) {
    const body: Record<string, unknown> = {
      origin: { address: r.from }, destination: { address: r.to }, intermediates: r.stops.map(address => ({ address })),
      travelMode: "DRIVE", routingPreference: "TRAFFIC_AWARE", optimizeWaypointOrder: !!r.best_order,
      ...(r.leave_at ? { departureTime: r.leave_at } : {}),
    };
    const call = async () => {
      const data = await reply(fetcher, "https://routes.googleapis.com/directions/v2:computeRoutes", {
        method: "POST", headers: { "Content-Type": "application/json", "X-Goog-Api-Key": key, "X-Goog-FieldMask": "routes.duration,routes.distanceMeters,routes.optimizedIntermediateWaypointIndex" }, body: JSON.stringify(body),
      }, signal);
      const first = data.routes?.[0];
      if (!first || !/^\d+(?:\.\d+)?s$/.test(first.duration)) throw new Error("The routing reply did not include a driving time.");
      if (r.best_order && r.stops.length > 1 && !Array.isArray(first.optimizedIntermediateWaypointIndex)) throw new Error("The service did not return the best stop order.");
      return { seconds: Number(first.duration.slice(0, -1)), metres: Number(first.distanceMeters), order: r.best_order ? first.optimizedIntermediateWaypointIndex ?? order(r) : order(r), traffic: true } as RouteResult;
    };
    let result = await call();
    if (r.arrive_at) {
      // Driving requests use a departure time. Refine it from the requested arrival, within three replies.
      for (let i = 0; i < 2; i++) {
        body.departureTime = new Date(Date.parse(r.arrive_at) - result.seconds * 1000).toISOString();
        result = await call();
      }
      result.note = "Arrival planning estimates when to leave from the service's predicted driving time; allow extra time.";
    }
    return result;
  } };
}
export function trafficProvider(fetcher: RouteFetch = fetch): RouteProvider {
  return { async route(r, key, signal) {
    const points: string[] = [];
    for (const address of [r.from, ...r.stops, r.to]) {
      const url = new URL(`https://api.tomtom.com/search/2/geocode/${encodeURIComponent(address)}.json`);
      url.searchParams.set("key", key); url.searchParams.set("limit", "1");
      const data = await reply(fetcher, url.href, { method: "GET" }, signal);
      const p = data.results?.[0]?.position;
      if (!p || !Number.isFinite(p.lat) || !Number.isFinite(p.lon) || Math.abs(p.lat) > 90 || Math.abs(p.lon) > 180) throw new Error("The routing service could not locate one of those addresses.");
      points.push(`${p.lat},${p.lon}`);
    }
    const url = new URL(`https://api.tomtom.com/routing/1/calculateRoute/${points.join(":")}/json`);
    for (const [k, value] of Object.entries({ key, travelMode: "car", traffic: "true", computeBestOrder: String(!!r.best_order), ...(r.leave_at ? { departAt: r.leave_at } : {}), ...(r.arrive_at ? { arriveAt: r.arrive_at } : {}) })) url.searchParams.set(k, value);
    const data = await reply(fetcher, url.href, { method: "GET" }, signal);
    const summary = data.routes?.[0]?.summary;
    if (!summary) throw new Error("The routing reply did not include a driving time.");
    const optimized = data.optimizedWaypoints;
    if (r.best_order && r.stops.length > 1 && !Array.isArray(optimized)) throw new Error("The service did not return the best stop order.");
    const sorted = Array.isArray(optimized) ? [...optimized].sort((a, b) => a.optimizedIndex - b.optimizedIndex) : [];
    const arranged = r.best_order && Array.isArray(optimized) ? sorted.length === r.stops.length ? sorted.map(p => p.providedIndex) : sorted.filter(p => p.providedIndex > 0 && p.providedIndex <= r.stops.length).map(p => p.providedIndex - 1) : order(r);
    return { seconds: Number(summary.travelTimeInSeconds), metres: Number(summary.lengthInMeters), order: arranged, traffic: true };
  } };
}

/** The region this PC is set to, as the two letters a map search can be kept to (for example "au"); empty when unknown. */
export function homeRegion(options: { locale?: string; timeZone?: string } = Intl.DateTimeFormat().resolvedOptions()): string {
  const zone = options.timeZone ?? "";
  if (zone.startsWith("Australia/")) return "au";
  const known: Record<string, string> = { "Pacific/Auckland": "nz", "Europe/London": "gb", "Europe/Dublin": "ie", "Asia/Singapore": "sg", "Asia/Tokyo": "jp", "Asia/Kolkata": "in" };
  if (known[zone]) return known[zone];
  try { return (new Intl.Locale(options.locale ?? "").maximize().region ?? "").toLowerCase(); } catch { return ""; }
}
/**
 * Free public map services that need no key or account: an address is found with OpenStreetMap's search and the drive
 * is timed by the open routing project's public server. Ordinary driving times only: no live traffic, and a time to
 * leave or arrive at is not taken into account. Their fair-use rules are one search a second and no bulk use, so the
 * searches are spaced out. Two fixed hosts; no redirect is followed.
 */
/** The plainer ways of writing one address, fullest first: as given, without a country or postcode, its first and last parts, its first part. */
export function plainer(address: string): string[] {
  const parts = address.split(",").map(s => s.trim()).filter(Boolean);
  const trimmed = parts.filter((s, i) => !(i > 0 && i === parts.length - 1 && /^[A-Za-z .]{4,30}$/.test(s) && parts.length > 2)).map((s, i) => (i ? s.replace(/\b\d{4,5}\b/g, "") : s).replace(/\s+/g, " ").trim()).filter(Boolean);
  const forms = [address.trim(), trimmed.join(", "), trimmed.length > 2 ? trimmed[0] + ", " + trimmed[trimmed.length - 1] : "", trimmed.length > 1 ? trimmed[0] : ""];
  return forms.filter((s, i) => s && forms.indexOf(s) === i);
}
export function openProvider(fetcher: RouteFetch = fetch, pause = 1100, region = homeRegion()): RouteProvider {
  const headers = { "User-Agent": "Tavi personal assistant", Accept: "application/json" };
  return { async route(r, _key, signal) {
    const points: string[] = [], matched: string[] = [];
    const all = [r.from, ...r.stops, r.to];
    let asked = 0, loose = false;
    const wait = async () => { if (asked++ && pause) await new Promise<void>((resolve, reject) => { const t = setTimeout(resolve, pause); signal.addEventListener("abort", () => { clearTimeout(t); reject(new Error()); }, { once: true }); }); };
    const good = (lat: number, lon: number) => Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && !(lat === 0 && lon === 0);
    const find = async (address: string): Promise<{ lat: number; lon: number; name: string }> => {
      // the careful search first, in plainer and plainer words, kept to the home region and then anywhere
      const forms = plainer(address);
      for (const within of region ? [region, ""] : [""]) for (const q of forms) {
        if (!within && region && q !== forms[0]) continue; // anywhere in the world is only tried with the full address
        await wait();
        const url = new URL("https://nominatim.openstreetmap.org/search");
        for (const [k, v] of Object.entries({ format: "jsonv2", limit: "1", q, ...(within ? { countrycodes: within } : {}) })) url.searchParams.set(k, v);
        const data = await reply(fetcher, url.href, { method: "GET", headers }, signal);
        const lat = Number(data?.[0]?.lat), lon = Number(data?.[0]?.lon);
        if (Array.isArray(data) && data.length && good(lat, lon)) { if (q !== forms[0]) loose = true; return { lat, lon, name: String(data[0].display_name ?? q).slice(0, 160) }; }
      }
      // then the forgiving search, which copes with an over-full address but can settle on a near miss
      await wait();
      const url = new URL("https://photon.komoot.io/api/");
      url.searchParams.set("limit", "5"); url.searchParams.set("q", address);
      const data = await reply(fetcher, url.href, { method: "GET", headers }, signal);
      const hit = (Array.isArray(data?.features) ? data.features : []).find((f: any) => Array.isArray(f?.geometry?.coordinates) && good(Number(f.geometry.coordinates[1]), Number(f.geometry.coordinates[0])) && (!region || String(f.properties?.countrycode ?? "").toLowerCase() === region));
      if (!hit) throw new Error("The routing service could not locate one of those addresses.");
      loose = true;
      const about = hit.properties ?? {};
      return { lat: Number(hit.geometry.coordinates[1]), lon: Number(hit.geometry.coordinates[0]), name: [about.name, about.street, about.city ?? about.district, about.state].filter(Boolean).join(", ").slice(0, 160) || address };
    };
    for (const address of all) { const place = await find(address); points.push(place.lon + "," + place.lat); matched.push(place.name); }
    const best = !!r.best_order && r.stops.length > 1;
    const url = new URL("https://router.project-osrm.org/" + (best ? "trip" : "route") + "/v1/driving/" + points.join(";"));
    url.searchParams.set("overview", "false");
    if (best) for (const [k, v] of Object.entries({ source: "first", destination: "last", roundtrip: "false" })) url.searchParams.set(k, v);
    const data = await reply(fetcher, url.href, { method: "GET", headers }, signal);
    const found = (best ? data?.trips : data?.routes)?.[0];
    if (data?.code !== "Ok" || !found || !Number.isFinite(found.duration) || !Number.isFinite(found.distance)) throw new Error("The routing reply did not include a driving time.");
    let arranged = order(r);
    if (best) {
      // each place comes back with its position in the best trip; the stops are the ones between the first and the last
      const places = data.waypoints;
      if (!Array.isArray(places) || places.length !== all.length || places.some((p: { waypoint_index?: unknown }) => !Number.isInteger(p?.waypoint_index))) throw new Error("The service did not return the best stop order.");
      arranged = r.stops.map((_, i) => i).sort((a, b) => places[a + 1].waypoint_index - places[b + 1].waypoint_index);
    }
    const timed = r.leave_at || r.arrive_at ? " A time to leave or arrive at is not taken into account by this free service." : "";
    return { seconds: Number(found.duration), metres: Number(found.distance), order: arranged, traffic: false, matched, source: "Map data from OpenStreetMap contributors; driving time from the open routing project's public server", note: "An ordinary driving time from public map data, with no live traffic: allow more in busy hours." + timed + (loose ? " An address was not found as written and was matched to the nearest fit: check the places under Details." : "") };
  } };
}
