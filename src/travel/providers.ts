export type RouteRequest = { from: string; to: string; stops: string[]; best_order?: boolean; leave_at?: string; arrive_at?: string };
export type RouteResult = { seconds: number; metres: number; order: number[]; traffic: boolean; note?: string };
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
