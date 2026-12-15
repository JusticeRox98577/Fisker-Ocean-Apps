/**
 * The map gateway for Nova's turn-by-turn navigation: /api/maps/* on hardware.oceanlive.org.
 *
 * Nova runs on the Ocean's slow Intel Atom centre screen, so the heavy work happens here and the car gets compact,
 * ready-to-use JSON: one call per route (maneuvers, lanes, voice lines, speed limits and elevation together), one per
 * search, one per corridor of chargers, one for the weather.
 *
 *   POST /api/maps/route           { from:{lat,lon}, to:{lat,lon}|{query}, via?:[{lat,lon}] (stops, up to 5),
 *                                    heading?:0..359 (the car's heading at "from"), costing:"auto",
 *                                    units:"km"|"mi", locale?, alternates?:0..2 (only without via),
 *                                    profile?:"fastest"|"eco" (default "fastest"; "Routing profiles" below) }
 *   GET  /api/maps/geocode         ?q=&near=lat,lon&limit=1..5&lang=     place search: addresses through Nominatim,
 *                                  businesses through the smart search ("Place search" below)
 *   GET  /api/maps/reverse         ?lat=&lon=&lang=                      address of a point (Nominatim)
 *   POST /api/maps/chargers-along  { polyline (precision 6), corridor_km?:0.5..25 (5), min_kw?, dc_only? }   (Overpass, OCM)
 *   GET  /api/maps/weather         ?lat=&lon=&units=metric|imperial      now + next 12 hours (Open-Meteo)
 *   GET  /api/maps/tiles           the map style list, Ocean Live's own style first (public, no sign-in; "Tiles" below)
 *   GET  /api/maps/tiles/v1/{z}/{x}/{y}.mvt, /api/maps/tiles/v1.json, /api/maps/styles/oceanlive-dark.json
 *                                  our own vector tiles, TileJSON and map style (public; maptiles.ts, mapstyle.ts)
 *
 * Only on SITE_URL's host: the same paths on workers.dev (where the edge cache stores nothing) or preorder.* are 404.
 * Off unless MAPS is "true" (404 like any unknown path).
 *
 * Auth (the same identity as Nova's copilot on api.oceanlive.org, ask-proxy/src/copilot.ts): the car sends its Ocean
 * Live session, "Authorization: Bearer <session token>" (the email-code / Apple / Google sign-in in Nova). This Worker
 * has no copy of the accounts, so it asks the account server: GET /account with the same header, through the
 * ACCOUNTS service binding (the ask-proxy Worker) or else ACCOUNTS_URL. The answer (account id or "no") is kept in
 * the edge cache under the token's SHA-256 for AUTH_CACHE_SECONDS (300; 60 for a "no"), so a signed-out or deleted
 * account keeps map access for at most 5 minutes. Without a valid session: 401 { error, code: "signin_required" }.
 * Any email can make an Ocean Live account, so a session alone is not enough: the account id must also be in the
 * secret MAPS_ACCOUNTS (comma-separated ids of the cars' accounts, or "*" for every signed-in account). Unset, nobody
 * gets maps: 403 { code: "not_enabled" }.
 *
 * Limits (D1 counters that stop counting at their cap; 429 { error, code: "rate_limited", reason } with Retry-After).
 * Defaults sized for ~20 cars; all are vars:
 *   per network (hashed IP, IPv6 per /64), before sign-in: MAPS_IP_PER_MINUTE 120, failed sign-ins
 *     MAPS_AUTH_FAIL_PER_MINUTE 20 (each failure costs the account server a lookup)
 *   per account: MAPS_PER_MINUTE 30, MAPS_DAILY 2000; per kind per day MAPS_ROUTE_DAILY 300,
 *     MAPS_GEOCODE_DAILY 500 (also a route's {query}), MAPS_REVERSE_DAILY 100, MAPS_CHARGERS_DAILY 200,
 *     MAPS_WEATHER_DAILY 500
 *   per network per day: MAPS_IP_DAILY 5000 (cars share carrier NAT)
 *   all cars together: MAPS_GLOBAL_DAILY 5000, counted only once every other check passed, so one account
 *     can't use it up with refused requests
 *   Open-Meteo calls (weather + elevation) for all cars: MAPS_METEO_DAILY 8000 (its free tier is 10 000/day)
 * Days are UTC days. Every request that passes counts, cached or not. Each request is also held to one deadline,
 * MAPS_DEADLINE_MS (25 000): gate waits and upstream timeouts share it, so the car's HTTP timeout isn't hit first.
 *
 * Upstreams and their costs (all free, all shared; we are a polite guest). Every call carries
 * User-Agent "OceanLive-Nova/1.0 (+https://oceanlive.org)":
 *   Routing   ROUTING_URL (default the FOSSGIS demo https://valhalla1.openstreetmap.de: max 1 request/s, one server,
 *             no availability promise; running a product's live navigation on it is a grey area, so self-hosting
 *             (hardware/valhalla) is required before launch). A route is 1 call to /route + 1 to /trace_attributes
 *             per ~190 km of route (speed limits; Valhalla's default trace limit is 200 km; off with
 *             MAPS_SPEED_LIMITS "false"). Our own Valhalla wants the X-Routing-Key header: set the secret ROUTING_KEY.
 *             It is never sent to the public FOSSGIS host, and with ROUTING_KEY_HOST set only to that host.
 *   Search    GEOCODE_URL (default https://nominatim.openstreetmap.org: max 1 request/s, cache results, no
 *             search-as-you-type, no systematic or periodic lookups). Nova must call /geocode and /reverse only on a
 *             driver action (pressing search, tapping the map), never on a timer while driving.
 *   Chargers  OVERPASS_URLS (comma list, tried in order on 429/5xx/timeout; OVERPASS_TIMEOUT_MS 20000). One query
 *             covers up to 16 tiles of 0.25 degrees, at most 48 tiles per request; results are cached per tile for a
 *             day. If time runs out or a query fails, the chargers found so far come back with partial: true.
 *             dc_only: true keeps stations with 40 kW or more, a DC socket, or no power and no sockets tagged (US
 *             DC networks are often mapped with a name only), before the MAX_CHARGERS cut. With the secret
 *             OPEN_CHARGE_MAP_KEY, Open Charge Map's DC (level 3) sites along the same line are asked at the same time
 *             (one polyline query, cached a day; OCM_URL) and merged: a site within 60 m of an OSM one fills its power
 *             and sockets, the rest are added as "ocm/<id>". The answer's sources says what each gave. The car's own
 *             OCM key is never sent here.
 *             Overpass asks apps for the general public to run their own server; plan one (or a charger dataset)
 *             before the fleet grows.
 *   Weather   OPEN_METEO_URL. The free tier is non-commercial only (10 000 calls/day); for commercial use set the
 *             secret OPEN_METEO_KEY (the paid API, customer-api.open-meteo.com, is then the default).
 *   Elevation MAPS_ELEVATION: "open-meteo" (default; 100 points per call, a route samples about every km, at most
 *             400 points), "valhalla" (our own server's /height, needs BUILD_ELEVATION in the kit) or "false".
 *   Own tiles {ROUTING_URL}/tiles/na.pmtiles on our routing server (hardware/valhalla/tiles.sh): North America from
 *             Protomaps' OpenStreetMap build, read with Range requests and cached at the edge (maptiles.ts). The style
 *             list puts the Ocean Live style first while it answers (OWN_TILES "auto"; "true" / "false" to force).
 *   Tiles     TILES_URL (default OpenFreeMap), the fallback. Its terms forbid collecting data in automated ways, so this server does
 *             not proxy tiles: /api/maps/tiles returns the style URLs, which the car loads straight from OpenFreeMap's
 *             CDN (no key, no limit for normal map use). Offline downloads: at most 3000 tiles / 50 MB each, at most 4
 *             parallel requests, started by the user, with Nova's own User-Agent. Only for a self-hosted TILES_URL can
 *             TILES_PROXY "true" turn on a caching proxy at /api/maps/tiles/<path> (signed-in cars only; per network
 *             MAPS_TILES_IP_PER_MINUTE 1200, per account MAPS_TILES_DAILY 20000).
 *
 * 1 request/s gates: a D1 row per upstream host (counters table, key "gate:<name>") holds the earliest time of the
 * next call; a request waits for its turn (at most GATE_MAX_WAIT_MS, 4000, and never past its deadline) or gets 503
 * "busy" with Retry-After. Enough at 20 cars, and it holds across all Worker instances. ROUTING_MIN_INTERVAL_MS /
 * GEOCODE_MIN_INTERVAL_MS / OVERPASS_MIN_INTERVAL_MS override the interval; the routing and search defaults are
 * 1000/1100 ms only on the public servers above and 0 on any other (self-hosted) host.
 *
 * Caching (caches.default, keys normalised so nearby requests share, and the upstreams get the same rounded values):
 * route 15 min (coordinates rounded to 4 decimals, ~11 m; heading to 15 degrees; 60 s when speed limits or elevation
 * are missing), search 7 days (lower-case query, "near" rounded to 0.1 degree), reverse 7 days (4 decimals), charger
 * tiles 1 day, weather 15 min (2 decimals, ~1 km), style 1 day. Answers say X-Cache: hit|miss.
 *
 * Plan: a chargers request can make ~100 cache calls plus D1 gate queries, and each request writes ~6 counters, so
 * this needs Workers Paid (1000 subrequests per request; the Free plan's 50 and 100k D1 writes/day are too few).
 *
 * Place search (GET /api/maps/geocode). classifyQuery() decides: coordinates are answered as they are; postcodes and
 * street addresses go to Nominatim's free-text search, first bounded to about NEAR_BOX_KM around "near" and widened
 * only when that finds nothing; results nearest first. A house number and street is also asked spelled the other way
 * (addressVariant: "455 S Grand Ave" <-> "455 South Grand Avenue", one more call), since the two can find different
 * points; points for the same house number and street within ADDRESS_CONFLICT_M are kept once (the more exact by
 * rankAddressPrecision: address nodes and buildings above interpolated guesses), and far-apart ones all come back
 * with conflict: true and the answer's note ADDRESS_CONFLICT_NOTE, for Nova to ask. Anything else (business names, chains, kinds of places) with
 * a "near" goes to the smart search: Nominatim's own hits near the car, plus the account server's POST
 * /places/resolve (ask-proxy/src/places.ts: Claude with web search names the actual businesses and their street
 * addresses; about 5 to 15 US cents each, capped there per account, network and month; reached only through the
 * PLACES_API service binding), each address geocoded with
 * Nominatim's structured search; ones that don't geocode are dropped, the same place within SAME_PLACE_M is kept
 * once, and rankPlaces() orders them: everything within FAR_KM first (closer and more certain first), then far ones.
 * An address search that finds nothing also tries the smart search. Smart answers are cached a day per (query, near
 * rounded to 0.1 degree, lang), MAPS_PLACES_DAILY smart searches per car per day (cache misses only), and every
 * search counts against MAPS_GEOCODE_DAILY as before. If the smart search can't be used, the Nominatim results come
 * back with smart_unavailable: "<reason>". Each result carries km, far, source ("smart" | "address"), confidence
 * (0..1) and address (one line); smart ones may carry phone and why. The answer's mode says which search it was.
 * Nova shows the list and the owner picks one: it never routes to the first result by itself.
 *
 * Routing profiles (POST /api/maps/route "profile"). "fastest" is Valhalla's plain auto costing. "eco" asks for an
 * energy-friendly route with auto costing_options ECO_COSTING: top_speed 105 km/h (Valhalla's range 10..252, auto
 * default 140; it also caps the speeds Valhalla times the route with, so an eco route's min assumes driving at most
 * 105) and use_highways 0.3 (range 0..1, default 0.5). Valhalla has no hill option for auto (use_hills is bicycle /
 * motor_scooter / pedestrian only), so hills are left to the car: every route (the main one and each alternate) comes
 * with its own elevation profile and speeds (per maneuver, km/h from Valhalla's length and time), and the main route
 * also with edge_speeds (Valhalla's edge speeds from the same /trace_attributes calls as the speed limits). Nova scores
 * each candidate with its own consumption model and decides which one to label Eco. Valhalla can't give alternates for
 * a route with via points ("not yet supported on multipoint routes"): then alternates is [] and alternates_skipped is
 * "via"; asking for profile "fastest" and "eco" separately still gives two candidates. The profile is part of the cache
 * key. The answer echoes profile.
 *
 * Privacy: nothing is logged or stored. Positions only go to the upstreams above; the counters hold hashes.
 * Map data © OpenStreetMap contributors (ODbL); every answer carries the attribution for Nova to show.
 */
import { bump, bumpCapped, json, sha256 } from "./util";
import { ARCHIVE_PATH, ArchiveError, TILE_CLIENT_TTL, archiveHeader, parseTilePath, readTile, tileJson, type ArchiveDeps } from "./maptiles";
import { STYLE_NAMES, TILES_ATTRIBUTION, oceanLiveStyle, styleVersion, type StyleName } from "./mapstyle";

export interface MapsEnv {
  /** "true" turns /api/maps/* on. Anything else: 404. */
  MAPS?: string;
  /** Secret: comma-separated Ocean Live account ids allowed to use maps, or "*" for any signed-in account. */
  MAPS_ACCOUNTS?: string;
  /** The account server (ask-proxy), for GET /account. Preferred over ACCOUNTS_URL. */
  ACCOUNTS?: Fetcher;
  /** Where GET /account is when there is no ACCOUNTS binding. Default https://api.oceanlive.org. */
  ACCOUNTS_URL?: string;
  /**
   * The account server's smart place search: a service binding to ask-proxy's `Places` entrypoint (POST
   * /places/resolve). It is not on ask-proxy's public routes, so MAPS_ACCOUNTS and MAPS_PLACES_DAILY can't be skipped.
   * Without it every search goes to Nominatim (smart_unavailable "not_configured").
   */
  PLACES_API?: Fetcher;
  AUTH_CACHE_SECONDS?: string;
  ROUTING_URL?: string;
  /** Secret: sent as X-Routing-Key to ROUTING_URL (our own Valhalla behind Caddy), never to the public host. */
  ROUTING_KEY?: string;
  /** Optional: the only host ROUTING_KEY is sent to (e.g. routing.oceanlive.org). */
  ROUTING_KEY_HOST?: string;
  GEOCODE_URL?: string;
  /** Comma-separated Overpass interpreter URLs, tried in order. */
  OVERPASS_URLS?: string;
  /** Secret: Ocean Live's own Open Charge Map key; with it chargers-along also asks OCM (sent only to OCM_URL). */
  OPEN_CHARGE_MAP_KEY?: string;
  OCM_URL?: string;
  OVERPASS_TIMEOUT_MS?: string;
  OPEN_METEO_URL?: string;
  /** Secret: Open-Meteo's commercial API key (sent as apikey, only to *.open-meteo.com). */
  OPEN_METEO_KEY?: string;
  /** "open-meteo" (default), "valhalla" (ROUTING_URL's /height) or "false". */
  MAPS_ELEVATION?: string;
  TILES_URL?: string;
  /** Our own tiles from ROUTING_URL's /tiles/na.pmtiles: "auto" (default: first while they answer), "true", "false". */
  OWN_TILES?: string;
  /** "true": proxy /api/maps/tiles/<path> to TILES_URL. Only for a self-hosted tile server (see above). */
  TILES_PROXY?: string;
  /** "false": no speed limits in routes (saves the /trace_attributes calls). */
  MAPS_SPEED_LIMITS?: string;
  MAPS_DEADLINE_MS?: string;
  MAPS_PER_MINUTE?: string;
  MAPS_DAILY?: string;
  MAPS_ROUTE_DAILY?: string;
  MAPS_GEOCODE_DAILY?: string;
  MAPS_REVERSE_DAILY?: string;
  MAPS_CHARGERS_DAILY?: string;
  MAPS_WEATHER_DAILY?: string;
  MAPS_TILES_DAILY?: string;
  MAPS_IP_PER_MINUTE?: string;
  MAPS_TILES_IP_PER_MINUTE?: string;
  MAPS_AUTH_FAIL_PER_MINUTE?: string;
  MAPS_IP_DAILY?: string;
  MAPS_GLOBAL_DAILY?: string;
  MAPS_METEO_DAILY?: string;
  ROUTING_MIN_INTERVAL_MS?: string;
  GEOCODE_MIN_INTERVAL_MS?: string;
  OVERPASS_MIN_INTERVAL_MS?: string;
  GATE_MAX_WAIT_MS?: string;
  ROUTE_CACHE_SECONDS?: string;
  GEOCODE_CACHE_SECONDS?: string;
  /** "false": no smart search; every query goes to Nominatim. Default on. */
  MAPS_SMART?: string;
  /** Smart searches (cache misses that ask the account server) per car per day. Default 60. */
  MAPS_PLACES_DAILY?: string;
  /** One smart search's time budget, ms (Claude + web search + geocoding the addresses). Default 45 000. */
  MAPS_SMART_DEADLINE_MS?: string;
  /** Seconds a smart search's result is cached (per query and ~10 km). Default 86 400. */
  PLACES_CACHE_SECONDS?: string;
  CHARGERS_CACHE_SECONDS?: string;
  WEATHER_CACHE_SECONDS?: string;
}

/** What maps.ts needs from the Worker's Env. */
export interface Env extends MapsEnv {
  DB: D1Database;
  SITE_URL: string;
}

export const USER_AGENT = "OceanLive-Nova/1.0 (+https://oceanlive.org)";
export const ATTRIBUTION = "© OpenStreetMap contributors";

const DEFAULTS = {
  ACCOUNTS_URL: "https://api.oceanlive.org",
  ROUTING_URL: "https://valhalla1.openstreetmap.de",
  GEOCODE_URL: "https://nominatim.openstreetmap.org",
  OVERPASS_URLS:
    "https://overpass-api.de/api/interpreter,https://overpass.private.coffee/api/interpreter," +
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter,https://overpass.kumi.systems/api/interpreter",
  OCM_URL: "https://api.openchargemap.io",
  OPEN_METEO_URL: "https://api.open-meteo.com",
  OPEN_METEO_PAID_URL: "https://customer-api.open-meteo.com",
  TILES_URL: "https://tiles.openfreemap.org",
};
const PUBLIC_ROUTING_HOST = "valhalla1.openstreetmap.de";
const PUBLIC_GEOCODE_HOST = "nominatim.openstreetmap.org";

const MINUTE = 60_000;
const KM_PER_MI = 1.609344;
/** Charger search: decoded points, total length and tiles per request. */
export const MAX_POLYLINE_POINTS = 50_000;
export const MAX_CORRIDOR_ROUTE_KM = 2000;
export const MAX_CHARGER_TILES = 48;
const MAX_CHARGERS = 300;
/** Speed limits: one /trace_attributes call per piece of at most this many km / points (Valhalla: 200 km, 16 000). */
export const TRACE_MAX_KM = 190;
export const TRACE_MAX_POINTS = 15_000;
const TRACE_MAX_PIECES = 12;
/** Seconds a route is cached when its speed limits or elevation are missing. */
const DEGRADED_TTL = 60;

// ── Small helpers ────────────────────────────────────────────────

function n(v: string | undefined, fallback: number): number {
  const x = Number(v);
  return v !== undefined && v !== "" && Number.isFinite(x) && x >= 0 ? x : fallback;
}
const base = (v: string | undefined, d: string) => (v && v.trim() ? v.trim() : d).replace(/\/+$/, "");
const round = (x: number, d: number) => Math.round(x * 10 ** d) / 10 ** d;
/** Fixed decimals for cache keys, never "-0.0000". */
const fix = (x: number, d: number) => (Object.is(round(x, d), -0) ? 0 : round(x, d)).toFixed(d);
/** A point rounded the way its cache key is, so the upstream answers exactly what the key says. */
const roundPoint = (p: LatLon, d = 4): LatLon => ({ lat: Number(fix(p.lat, d)), lon: Number(fix(p.lon, d)) });

class HttpError extends Error {
  constructor(readonly status: number, message: string, readonly extra: Record<string, unknown> = {}, readonly headers: Record<string, string> = {}) {
    super(message);
  }
}
const bad = (message: string): never => {
  throw new HttpError(400, message, { code: "bad_request" });
};
const unavailable = (): never => {
  throw new HttpError(502, "The map service didn't answer. Try again in a minute.", { code: "upstream" });
};
const tooSlow = (): never => {
  throw new HttpError(504, "The map service is slow right now. Try again in a minute.", { code: "timeout" });
};

/** One time budget for a whole request: gate waits and upstream timeouts all come out of it. */
export class Deadline {
  readonly at: number;
  constructor(ms: number) {
    this.at = Date.now() + ms;
  }
  left(): number {
    return this.at - Date.now();
  }
}

export interface LatLon {
  lat: number;
  lon: number;
}

function latLon(v: unknown, what: string): LatLon {
  const o = v as Record<string, unknown> | null;
  const lat = Number(o?.lat);
  const lon = Number(o?.lon ?? o?.lng);
  if (!o || typeof o !== "object" || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    bad(`Give ${what} as {lat, lon}.`);
  }
  return { lat, lon };
}

function pointParam(url: URL, latName: string, lonName: string, what: string): LatLon {
  const lat = url.searchParams.get(latName);
  const lon = url.searchParams.get(lonName);
  if (lat === null || lon === null || lat === "" || lon === "") bad(`Give ${what} as ${latName}= and ${lonName}=.`);
  return latLon({ lat, lon }, what);
}

const LOCALE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
function locale(v: unknown, fallback = "en-US"): string {
  const s = typeof v === "string" ? v.trim() : "";
  return s && s.length <= 35 && LOCALE.test(s) ? s : fallback;
}

/** Great-circle distance in km. */
export function haversineKm(a: LatLon, b: LatLon): number {
  const r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r;
  const dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371.0088 * Math.asin(Math.min(1, Math.sqrt(h)));
}

// ── Encoded polylines (Google format; Valhalla uses precision 6) ──

export function decodePolyline(s: string, precision = 6): LatLon[] {
  const f = 10 ** precision;
  const out: LatLon[] = [];
  let i = 0;
  let lat = 0;
  let lon = 0;
  const next = (): number => {
    let shift = 0;
    let result = 0;
    let b: number;
    do {
      if (i >= s.length) throw new Error("polyline");
      b = s.charCodeAt(i++) - 63;
      if (b < 0 || b > 63) throw new Error("polyline");
      result |= (b & 0x1f) << shift;
      shift += 5;
      if (shift > 35) throw new Error("polyline");
    } while (b >= 0x20);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (i < s.length) {
    lat += next();
    lon += next();
    out.push({ lat: lat / f, lon: lon / f });
  }
  return out;
}

export function encodePolyline(points: LatLon[], precision = 6): string {
  const f = 10 ** precision;
  let out = "";
  let pLat = 0;
  let pLon = 0;
  const put = (v: number) => {
    let x = v < 0 ? ~(v << 1) : v << 1;
    while (x >= 0x20) {
      out += String.fromCharCode((0x20 | (x & 0x1f)) + 63);
      x >>= 5;
    }
    out += String.fromCharCode(x + 63);
  };
  for (const p of points) {
    const lat = Math.round(p.lat * f);
    const lon = Math.round(p.lon * f);
    put(lat - pLat);
    put(lon - pLon);
    pLat = lat;
    pLon = lon;
  }
  return out;
}

/** Cumulative km at each point. */
function cumulativeKm(points: LatLon[]): number[] {
  const out = [0];
  for (let i = 1; i < points.length; i++) out.push(out[i - 1] + haversineKm(points[i - 1], points[i]));
  return out;
}

/** Points every stepKm along the line (first and last included). Callers bound the line's length first. */
export function sampleAlong(points: LatLon[], stepKm: number): LatLon[] {
  if (points.length === 0) return [];
  const cum = cumulativeKm(points);
  const total = cum[cum.length - 1];
  const out: LatLon[] = [];
  let j = 1;
  for (let d = 0; d < total; d += stepKm) {
    while (j < points.length - 1 && cum[j] < d) j++;
    const seg = cum[j] - cum[j - 1];
    const t = seg > 0 ? Math.min(1, Math.max(0, (d - cum[j - 1]) / seg)) : 0;
    const a = points[j - 1] ?? points[0];
    const b = points[j] ?? points[0];
    out.push({ lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t });
  }
  out.push(points[points.length - 1]);
  return out;
}

// ── Upstream calls ───────────────────────────────────────────────

async function upstream(
  url: string,
  init: { method?: string; body?: string; headers?: Record<string, string>; timeoutMs?: number; deadline?: Deadline } = {},
): Promise<Response> {
  const timeoutMs = Math.min(init.timeoutMs ?? 20_000, init.deadline ? init.deadline.left() : Infinity);
  if (timeoutMs < 250) tooSlow();
  try {
    return await fetch(url, {
      method: init.method ?? "GET",
      body: init.body,
      headers: { "User-Agent": USER_AGENT, Accept: "application/json", ...init.headers },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return unavailable();
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const GATE_SQL = `INSERT INTO counters (key, count, reset_at) VALUES (?1, 1, ?2)
  ON CONFLICT(key) DO UPDATE SET count = count + 1, reset_at = ?2 WHERE counters.reset_at <= ?3
  RETURNING reset_at`;

/**
 * Waits for this upstream's turn: at most one call per intervalMs across every instance of the Worker. Throws 503
 * when the turn doesn't come within GATE_MAX_WAIT_MS (or before the request's deadline).
 */
export async function gate(env: Env, name: string, intervalMs: number, deadline?: Deadline): Promise<void> {
  if (intervalMs <= 0) return;
  const maxWait = Math.min(n(env.GATE_MAX_WAIT_MS, 4000), deadline ? deadline.left() - 1000 : Infinity);
  const until = Date.now() + Math.max(0, maxWait);
  const key = `gate:${name}`;
  for (;;) {
    const now = Date.now();
    const got = await env.DB.prepare(GATE_SQL).bind(key, now + intervalMs, now).first();
    if (got) return;
    const row = await env.DB.prepare("SELECT reset_at FROM counters WHERE key = ?1").bind(key).first<{ reset_at: number }>();
    const wait = Math.max(5, (row?.reset_at ?? now) - now) + Math.floor(Math.random() * 25);
    if (now + wait > until) {
      throw new HttpError(503, "The map service is busy. Try again in a few seconds.", { code: "busy" }, { "Retry-After": "5" });
    }
    await sleep(wait);
  }
}

function hostOf(u: string): string {
  try {
    return new URL(u).hostname.toLowerCase();
  } catch {
    return "";
  }
}
const routingInterval = (env: Env, url: string) =>
  n(env.ROUTING_MIN_INTERVAL_MS, hostOf(url) === PUBLIC_ROUTING_HOST ? 1000 : 0);
const geocodeInterval = (env: Env, url: string) =>
  n(env.GEOCODE_MIN_INTERVAL_MS, hostOf(url) === PUBLIC_GEOCODE_HOST ? 1100 : 0);

// ── Edge cache ───────────────────────────────────────────────────

/** The cache key URL for a normalised key like "route/v1/...". */
export function cacheUrl(env: Env, key: string): string {
  return `${base(env.SITE_URL, "https://hardware.oceanlive.org")}/__maps-cache/${key}`;
}

/** Read-through cache. ttlFor lets an answer pick a shorter life (e.g. a route missing its speed limits). */
async function cached<T>(
  env: Env,
  ctx: ExecutionContext,
  key: string,
  ttl: number,
  make: () => Promise<T>,
  ttlFor: (data: T) => number = () => ttl,
): Promise<{ data: T; hit: boolean; ttl: number }> {
  const url = cacheUrl(env, key);
  if (ttl > 0) {
    const hit = await caches.default.match(url);
    if (hit) {
      const data = (await hit.json()) as T;
      return { data, hit: true, ttl: Math.min(ttl, ttlFor(data)) };
    }
  }
  const data = await make();
  const life = Math.min(ttl, ttlFor(data));
  if (life > 0) {
    const res = new Response(JSON.stringify(data), {
      headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${Math.floor(life)}` },
    });
    ctx.waitUntil(caches.default.put(url, res).catch(() => {}));
  }
  return { data, hit: false, ttl: life };
}

const normQuery = (q: string) => q.trim().toLowerCase().replace(/\s+/g, " ");
/** A heading bucketed to 15 degrees (0..345), or null. */
const headingBucket = (h: number | null) => (h === null ? null : (Math.round(h / 15) * 15) % 360);

export const keys = {
  auth: (tokenHash: string) => `auth/v1/${tokenHash}`,
  route: (o: { from: LatLon; to: LatLon; via: LatLon[]; units: string; locale: string; alternates: number; speed: boolean; heading?: number | null; profile?: RouteProfile }) =>
    `route/v3/${o.profile ?? "fastest"}/${fix(o.from.lat, 4)},${fix(o.from.lon, 4)}/${fix(o.to.lat, 4)},${fix(o.to.lon, 4)}/` +
    `${o.via.map((p) => `${fix(p.lat, 4)},${fix(p.lon, 4)}`).join(";") || "-"}/${o.units}/${encodeURIComponent(o.locale.toLowerCase())}/${o.alternates}/${o.speed ? 1 : 0}/` +
    `${headingBucket(o.heading ?? null) ?? "-"}`,
  geocode: (q: string, near: LatLon | null, limit: number, lang: string) =>
    `geocode/v3/${encodeURIComponent(normQuery(q))}/${near ? `${fix(near.lat, 1)},${fix(near.lon, 1)}` : "-"}/${limit}/${encodeURIComponent(lang.toLowerCase())}`,
  /** Smart search (businesses): per query, near rounded to 0.1 degree and language; the limit is applied after. */
  places: (q: string, near: LatLon, lang: string) =>
    `places/v1/${encodeURIComponent(normQuery(q))}/${fix(near.lat, 1)},${fix(near.lon, 1)}/${encodeURIComponent(lang.toLowerCase())}`,
  /** Nominatim structured search for one street address. */
  structured: (street: string, city: string, region: string, postcode: string, cc: string, lang: string) =>
    `geocode-s/v1/${[street, city, region, postcode, cc, lang].map((v) => encodeURIComponent(normQuery(v))).join("/")}`,
  reverse: (p: LatLon, lang: string) => `reverse/v1/${fix(p.lat, 4)},${fix(p.lon, 4)}/${encodeURIComponent(lang.toLowerCase())}`,
  chargerTile: (t: Tile) => `chargers/v1/${t.lat.toFixed(2)},${t.lon.toFixed(2)}`,
  weather: (p: LatLon, units: string) => `weather/v1/${fix(p.lat, 2)},${fix(p.lon, 2)}/${units}`,
};

// ── Limits ───────────────────────────────────────────────────────

interface Check {
  key: string;
  windowMs: number;
  cap: number;
  reason: string;
  retry: string;
  msg: string;
}

function dayInfo(now: number) {
  const day = new Date(now).toISOString().slice(0, 10);
  const toMidnight = Date.parse(`${day}T00:00:00Z`) + 24 * 60 * MINUTE - now;
  return { day, toMidnight, retry: String(Math.ceil(toMidnight / 1000)) };
}

/** Counts the checks (each only while under its cap) and throws 429 for the first one over. */
async function enforce(env: Env, checks: Check[], now: number): Promise<void> {
  const over = await bumpCapped(env.DB, checks, now);
  if (over >= 0) {
    const c = checks[over];
    throw new HttpError(429, c.msg, { code: "rate_limited", reason: c.reason }, { "Retry-After": c.retry });
  }
}

/** IPv4 as is, IPv6 by its /64 (one household or phone), like ask-proxy's ipNetwork. */
export function network(ip: string): string {
  const s = ip.trim().toLowerCase().split("%")[0];
  if (!s.includes(":")) return s;
  const v4 = /::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (v4) return v4[1];
  const parts = s.split("::");
  if (parts.length > 2) return s;
  const head = parts[0] ? parts[0].split(":") : [];
  const tail = parts.length === 2 && parts[1] ? parts[1].split(":") : [];
  const groups = parts.length === 2 ? [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill("0"), ...tail] : head;
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return s;
  return `${groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(":")}::/64`;
}

const netHash = async (req: Request) =>
  (await sha256(`hardware:maps:net:${network(req.headers.get("CF-Connecting-IP") ?? "unknown")}`)).slice(0, 32);

type Kind = "route" | "geocode" | "reverse" | "chargers" | "weather" | "tiles";
const KIND_WORDS: Record<Kind, string> = {
  route: "route", geocode: "place search", reverse: "address lookup", chargers: "charger search", weather: "weather", tiles: "map tile",
};

/** Before sign-in: requests per network per minute (tiles have their own, larger window). */
async function checkNetwork(env: Env, net: string, kind: Kind, now: number): Promise<void> {
  const tiles = kind === "tiles";
  await enforce(env, [{
    key: tiles ? `maps:m:nt:${net}` : `maps:m:n:${net}`,
    windowMs: MINUTE,
    cap: tiles ? n(env.MAPS_TILES_IP_PER_MINUTE, 1200) : n(env.MAPS_IP_PER_MINUTE, 120),
    reason: "network", retry: "60",
    msg: "Too many map requests from this network. Wait a minute and try again.",
  }], now);
}

function kindCheck(env: Env, a: string, kind: Kind, now: number): Check {
  const { day, toMidnight, retry } = dayInfo(now);
  const cap = {
    route: n(env.MAPS_ROUTE_DAILY, 300),
    geocode: n(env.MAPS_GEOCODE_DAILY, 500),
    reverse: n(env.MAPS_REVERSE_DAILY, 100),
    chargers: n(env.MAPS_CHARGERS_DAILY, 200),
    weather: n(env.MAPS_WEATHER_DAILY, 500),
    tiles: n(env.MAPS_TILES_DAILY, 20_000),
  }[kind];
  return { key: `maps:d:a:${a}:${kind}:${day}`, windowMs: toMidnight, cap, reason: `daily_${kind}`, retry,
    msg: `This car has used today's ${KIND_WORDS[kind]} requests. They reset at midnight UTC.` };
}

/** After sign-in: the account's and network's own limits first; the shared daily cap only once they pass. */
async function checkAccount(env: Env, account: string, net: string, kind: Kind, now: number): Promise<void> {
  const { day, toMidnight, retry } = dayInfo(now);
  const a = await accountHash(account);
  if (kind === "tiles") {
    await enforce(env, [kindCheck(env, a, kind, now)], now);
    return;
  }
  await enforce(env, [
    { key: `maps:m:a:${a}`, windowMs: MINUTE, cap: n(env.MAPS_PER_MINUTE, 30), reason: "per_minute", retry: "60",
      msg: "Too many map requests from this car. Wait a minute and try again." },
    { key: `maps:d:a:${a}:${day}`, windowMs: toMidnight, cap: n(env.MAPS_DAILY, 2000), reason: "daily_limit", retry,
      msg: "This car has used today's map requests. They reset at midnight UTC." },
    kindCheck(env, a, kind, now),
    { key: `maps:d:n:${net}:${day}`, windowMs: toMidnight, cap: n(env.MAPS_IP_DAILY, 5000), reason: "network_daily", retry,
      msg: "Too many map requests from this network today. They reset at midnight UTC." },
  ], now);
  await enforce(env, [
    { key: `maps:d:all:${day}`, windowMs: toMidnight, cap: n(env.MAPS_GLOBAL_DAILY, 5000), reason: "global", retry,
      msg: "The map service has reached today's limit for all cars. It resets at midnight UTC." },
  ], now);
}

const accountHash = async (account: string) => (await sha256(`hardware:maps:account:${account}`)).slice(0, 32);

/** One more Open-Meteo call for all cars today, or false when MAPS_METEO_DAILY is used up. */
async function meteoBudget(env: Env, calls = 1): Promise<boolean> {
  const now = Date.now();
  const { day, toMidnight } = dayInfo(now);
  const cap = n(env.MAPS_METEO_DAILY, 8000);
  const checks = Array.from({ length: calls }, () => ({ key: `maps:d:meteo:${day}`, windowMs: toMidnight, cap }));
  // one statement per call, in one batch: each counts only while under the cap
  return (await bumpCapped(env.DB, checks, now)) < 0;
}

// ── Car auth ─────────────────────────────────────────────────────

/** The session token, in the same shape ask-proxy accepts (auth.ts bearer()). */
function bearer(req: Request): string | null {
  const m = /^Bearer ([A-Za-z0-9_-]{20,200})$/.exec(req.headers.get("Authorization") ?? "");
  return m ? m[1] : null;
}

/**
 * The car's Ocean Live account id, or a 401/429/503 to send back. Failed sign-ins are counted per network, and once
 * a network has MAPS_AUTH_FAIL_PER_MINUTE of them the account server isn't asked again until the minute is over.
 */
async function carAccount(req: Request, env: Env, ctx: ExecutionContext, net: string, now: number): Promise<string> {
  const token = bearer(req);
  const signIn = () => new HttpError(401, "Sign in to Ocean Live in Driftwood to use maps.", { code: "signin_required" });
  if (!token) throw signIn();
  const hash = await sha256(token);
  const url = cacheUrl(env, keys.auth(hash));
  const hit = await caches.default.match(url);
  let id: string | null;
  if (hit) {
    id = ((await hit.json()) as { id: string | null }).id;
  } else {
    const failKey = `maps:f:n:${net}`;
    const failCap = n(env.MAPS_AUTH_FAIL_PER_MINUTE, 20);
    const fails = await env.DB.prepare("SELECT count FROM counters WHERE key = ?1 AND reset_at > ?2").bind(failKey, now).first<{ count: number }>();
    if ((fails?.count ?? 0) >= failCap) {
      throw new HttpError(429, "Too many failed sign-ins from this network. Wait a minute and try again.",
        { code: "rate_limited", reason: "signin_failures" }, { "Retry-After": "60" });
    }
    const ask = new Request(`${base(env.ACCOUNTS_URL, DEFAULTS.ACCOUNTS_URL)}/account`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json", "User-Agent": USER_AGENT },
    });
    let res: Response;
    try {
      res = env.ACCOUNTS ? await env.ACCOUNTS.fetch(ask) : await fetch(ask);
    } catch {
      throw new HttpError(503, "Can't check the sign-in right now. Try again in a minute.", { code: "auth_unavailable" });
    }
    if (res.status === 401 || res.status === 404) id = null;
    else if (res.ok) {
      const body = (await res.json().catch(() => null)) as { id?: unknown } | null;
      id = typeof body?.id === "string" && body.id ? body.id : null;
    } else throw new HttpError(503, "Can't check the sign-in right now. Try again in a minute.", { code: "auth_unavailable" });
    if (!id) await bump(env.DB, failKey, MINUTE, now);
    const ttl = id ? n(env.AUTH_CACHE_SECONDS, 300) : 60;
    if (ttl > 0) {
      ctx.waitUntil(
        caches.default
          .put(url, new Response(JSON.stringify({ id }), { headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${ttl}` } }))
          .catch(() => {}),
      );
    }
  }
  if (!id) throw signIn();
  return id;
}

/** Only the cars' accounts (MAPS_ACCOUNTS) may use maps; any Ocean Live account can be made with an email. */
function allowed(env: Env, account: string): boolean {
  const list = (env.MAPS_ACCOUNTS ?? "").split(/[\s,]+/).filter(Boolean);
  return list.includes("*") || list.includes(account);
}

// ── Geocoding (Nominatim) ────────────────────────────────────────

export interface Place {
  name: string;
  label: string;
  lat: number;
  lon: number;
  category: string;
  type: string;
  /** Distance from "near", km (search results only). */
  km?: number;
  /** Search results: "smart" (a business found by the smart search, address geocoded) or "address" (Nominatim). */
  source?: "smart" | "address";
  /** Search results: 0..1, how sure the search is that this is the place meant. */
  confidence?: number;
  /** Search results: the full address as one line ("1320 N Route 59, Naperville, IL 60563"). */
  address?: string;
  /** Search results: more than FAR_KM from "near" (Nova labels these clearly). */
  far?: boolean;
  /** Search results: this house number and street has more than one point on the map, far apart; Nova lists them
   *  all with the answer's note and never picks one by itself. */
  conflict?: boolean;
  /** Smart results, when known. */
  phone?: string;
  why?: string;
}

interface NominatimPlace {
  osm_type?: string;
  osm_id?: number | string;
  addresstype?: string;
  name?: string;
  display_name?: string;
  lat?: string | number;
  lon?: string | number;
  category?: string;
  class?: string;
  type?: string;
  importance?: number | string;
  error?: unknown;
  address?: Record<string, string>;
}

/** Results farther than this from the car are "far": ranked after every nearer one and labelled. */
export const FAR_KM = 50;
/** The first, bounded search covers about this many km around the car (each way). */
export const NEAR_BOX_KM = 80;
/** Two results closer than this are the same place. */
export const SAME_PLACE_M = 100;

function place(r: NominatimPlace, near: LatLon | null): Place {
  const a = r.address ?? {};
  const street = [a.house_number, a.road ?? a.pedestrian ?? a.footway].filter(Boolean).join(" ");
  const town = a.city ?? a.town ?? a.village ?? a.hamlet ?? a.municipality ?? a.suburb ?? "";
  const name = String(r.name || street || town || String(r.display_name ?? "").split(",")[0] || "").trim();
  const label = [name !== street ? street : "", town, a.state && !town ? a.state : "", a.country_code ? a.country_code.toUpperCase() : ""]
    .filter((s, i, all) => s && s !== name && all.indexOf(s) === i)
    .join(", ");
  const p: Place = {
    name,
    label: label || String(r.display_name ?? ""),
    lat: round(Number(r.lat), 6),
    lon: round(Number(r.lon), 6),
    category: String(r.category ?? r.class ?? ""),
    type: String(r.type ?? ""),
  };
  if (near) p.km = round(haversineKm(near, p), 1);
  return p;
}

/** One-line address of a Nominatim result: "12 Main St, Springfield, IL 62701, US". */
function addressLine(r: NominatimPlace): string {
  const a = r.address ?? {};
  const street = [a.house_number, a.road ?? a.pedestrian ?? a.footway].filter(Boolean).join(" ");
  const town = a.city ?? a.town ?? a.village ?? a.hamlet ?? a.municipality ?? a.suburb ?? "";
  const statePost = [a.state, a.postcode].filter(Boolean).join(" ");
  const line = [street, town, statePost, a.country_code ? a.country_code.toUpperCase() : ""].filter(Boolean).join(", ");
  return line || String(r.display_name ?? "");
}

/** A Nominatim hit as a search result (source "address"). */
function addressResult(r: NominatimPlace, near: LatLon | null): Place {
  const p = place(r, near);
  const imp = Number(r.importance);
  p.source = "address";
  p.confidence = Number.isFinite(imp) ? round(Math.min(1, Math.max(0, imp)), 2) : 0.5;
  p.address = addressLine(r);
  return p;
}

async function nominatim(env: Env, path: string, params: Record<string, string>, deadline: Deadline): Promise<unknown> {
  const root = base(env.GEOCODE_URL, DEFAULTS.GEOCODE_URL);
  await gate(env, `geocode:${hostOf(root)}`, geocodeInterval(env, root), deadline);
  const res = await upstream(`${root}${path}?${new URLSearchParams(params)}`, { timeoutMs: 10_000, deadline });
  if (!res.ok) unavailable();
  return res.json().catch(unavailable);
}

/** viewbox (lon1,lat1,lon2,lat2) of about km each way around p. */
function viewbox(p: LatLon, km: number): string {
  const dLat = km / 111.32;
  const dLon = km / (111.32 * Math.max(0.15, Math.cos((p.lat * Math.PI) / 180)));
  const f = (x: number) => round(x, 3);
  return `${f(Math.max(-180, p.lon - dLon))},${f(Math.min(90, p.lat + dLat))},${f(Math.min(180, p.lon + dLon))},${f(Math.max(-90, p.lat - dLat))}`;
}

/** Nearest first (stable: Nominatim's order among equals). */
const byDistance = (a: Place, b: Place) => (a.km ?? Infinity) - (b.km ?? Infinity);

// ── Same address, different points ───────────────────────────────

/**
 * Street words with their short forms. OpenStreetMap spells streets out ("South Grand Avenue"); people and
 * Nominatim's matcher don't always, and the two spellings can find different points for the same address (one
 * an exact address, the other a guess from a range of house numbers), so an address search asks both ways.
 */
const DIRECTIONS: Record<string, string> = { n: "north", s: "south", e: "east", w: "west", ne: "northeast", nw: "northwest", se: "southeast", sw: "southwest" };
const STREET_TYPES: Record<string, string> = {
  ave: "avenue", av: "avenue", st: "street", dr: "drive", rd: "road", blvd: "boulevard", ln: "lane", ct: "court", pl: "place", hwy: "highway",
};
const invert = (m: Record<string, string>) => {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(m)) if (!(v in out)) out[v] = k;
  return out;
};
const DIRECTIONS_SHORT = invert(DIRECTIONS);
const STREET_TYPES_SHORT = invert(STREET_TYPES);

/**
 * The street part of a query spelled the other way: short forms spelled out when it has any ("455 S Grand Ave" ->
 * "455 South Grand Avenue"), else long forms shortened ("455 South Grand Avenue" -> "455 S Grand Ave"); the rest of
 * the query (after the first comma) as it is. A direction only right after the house number or after a street
 * type ("Main St N"); a street type only after a name word, so "12 St Johns Rd" keeps its "St". Null when there is
 * nothing to change. Pure.
 */
export function addressVariant(q: string): string | null {
  const s = q.trim().replace(/\s+/g, " ");
  const comma = s.indexOf(",");
  const street = comma < 0 ? s : s.slice(0, comma);
  const rest = comma < 0 ? "" : s.slice(comma);
  const words = street.split(" ");
  const bare = (w: string) => w.toLowerCase().replace(/\.$/, "");
  const isNumber = (w: string) => /^\d+[A-Za-z]?([-/]\d+[A-Za-z]?)?$/.test(w);
  const isType = (w: string) => bare(w) in STREET_TYPES || bare(w) in STREET_TYPES_SHORT;
  const role = (i: number): "dir" | "type" | null => {
    const w = bare(words[i]);
    const prev = i > 0 ? words[i - 1] : "";
    if ((w in DIRECTIONS || w in DIRECTIONS_SHORT) && i > 0 && (isNumber(prev) || isType(prev)) && i < words.length - (isNumber(prev) ? 1 : 0)) return "dir";
    if ((w in STREET_TYPES || w in STREET_TYPES_SHORT) && i > 0 && !isNumber(prev) && !(bare(prev) in DIRECTIONS)) return "type";
    return null;
  };
  const roles = words.map((_, i) => role(i));
  const short = roles.some((r, i) => (r === "dir" ? bare(words[i]) in DIRECTIONS : r === "type" ? bare(words[i]) in STREET_TYPES : false));
  const cap = (orig: string, w: string) => (orig[0] === orig[0].toUpperCase() ? w[0].toUpperCase() + w.slice(1) : w);
  const out = words.map((orig, i) => {
    const w = bare(orig);
    if (roles[i] === "dir") {
      const to = short ? DIRECTIONS[w] : DIRECTIONS_SHORT[w];
      return to ? (short ? cap(orig, to) : to.toUpperCase()) : orig;
    }
    if (roles[i] === "type") {
      const to = short ? STREET_TYPES[w] : STREET_TYPES_SHORT[w];
      return to ? cap(orig, to) : orig;
    }
    return orig;
  });
  const v = out.join(" ") + rest;
  return v === s ? null : v;
}

/** A street name for comparing: lower case, short forms spelled out ("S Grand Ave" = "south grand avenue"). */
export function canonicalStreet(road: string): string {
  return road
    .toLowerCase()
    .replace(/[.,]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => DIRECTIONS[w] ?? STREET_TYPES[w] ?? w)
    .join(" ");
}

/** How exactly a Nominatim hit marks its address: higher is better. */
export const PRECISION = { EXACT: 3, POI: 2, INTERPOLATED: 1, OTHER: 0 } as const;

/**
 * How exact a Nominatim result's point is (pure). An address node (class place, type house, osm_type node) or a
 * building (class building, or addresstype building) is EXACT. Nominatim answers a house number it only knows
 * from a range (an addr:interpolation line, or the US TIGER ranges on a street) as class place, type house with
 * osm_type "way" (the line or the street itself): INTERPOLATED, a guess that can be well off. Another feature
 * that carries the house number (a shop, an office) is POI; anything else (a street, a town) OTHER.
 */
export function rankAddressPrecision(r: { osm_type?: string; category?: string; class?: string; type?: string; addresstype?: string; address?: Record<string, string> }): number {
  const cls = String(r.category ?? r.class ?? "");
  const type = String(r.type ?? "");
  const osm = String(r.osm_type ?? "");
  if (cls === "building" || r.addresstype === "building") return PRECISION.EXACT;
  if (cls === "place" && type === "house") return osm === "node" ? PRECISION.EXACT : osm === "way" ? PRECISION.INTERPOLATED : PRECISION.POI;
  if (r.address?.house_number && cls !== "highway" && cls !== "boundary" && cls !== "place") return PRECISION.POI;
  return PRECISION.OTHER;
}

/** Two points for the same house number and street farther apart than this are a conflict. */
export const ADDRESS_CONFLICT_M = 250;
export const ADDRESS_CONFLICT_NOTE = "This address has more than one map point. Pick the right one.";

/** A search result with what flagAddressConflicts needs (dropped before answering). */
export type RankedPlace = Place & { precision: number; addressKey?: string };

/**
 * Results that share a house number and street (addressKey): points within ADDRESS_CONFLICT_M of a more exact
 * one (or an earlier equal one) are the same place, kept once; if two or more far-apart points remain, each gets
 * conflict: true and they are put together where the first of them was, most exact first, so Nova shows them side
 * by side and asks. Everything else keeps its order. Pure.
 */
export function flagAddressConflicts(list: RankedPlace[]): { results: RankedPlace[]; conflict: boolean } {
  const groups = new Map<string, RankedPlace[]>();
  for (const p of list) if (p.addressKey) groups.set(p.addressKey, [...(groups.get(p.addressKey) ?? []), p]);
  const keep = new Set<RankedPlace>(list.filter((p) => !p.addressKey));
  const conflicted = new Map<string, RankedPlace[]>();
  for (const [key, members] of groups) {
    const kept: RankedPlace[] = [];
    for (const p of [...members].sort((a, b) => b.precision - a.precision)) {
      if (!kept.some((k) => haversineKm(k, p) * 1000 <= ADDRESS_CONFLICT_M)) kept.push(p);
    }
    for (const p of kept) keep.add(p);
    if (kept.length >= 2) conflicted.set(key, kept);
  }
  const out: RankedPlace[] = [];
  const placed = new Set<string>();
  for (const p of list) {
    if (!keep.has(p)) continue;
    const group = p.addressKey ? conflicted.get(p.addressKey) : undefined;
    if (!group) {
      out.push(p);
      continue;
    }
    if (placed.has(p.addressKey!)) continue;
    placed.add(p.addressKey!);
    for (const g of group) out.push({ ...g, conflict: true });
  }
  return { results: out, conflict: conflicted.size > 0 };
}

/** Cuts the list to limit, but never in the middle of a conflict group (Nova must see every point). */
function sliceKeepingConflicts(list: RankedPlace[], limit: number): RankedPlace[] {
  let end = Math.min(limit, list.length);
  while (end > 0 && end < list.length && list[end].conflict && list[end - 1].conflict && list[end].addressKey === list[end - 1].addressKey) end++;
  return list.slice(0, end);
}

/**
 * Plain place search (Nominatim's free-text search). With "near": first bounded to about NEAR_BOX_KM around the
 * car, and only if that finds nothing, anywhere (the car's area still preferred). Results nearest first, so a far
 * namesake never comes above a near match. Distances from the rounded point (the cache key's), so every car sharing
 * an entry gets the same answer.
 */
export async function search(env: Env, ctx: ExecutionContext, q: string, near: LatLon | null, limit: number, lang: string, deadline: Deadline) {
  const ttl = n(env.GEOCODE_CACHE_SECONDS, 7 * 24 * 3600);
  // the other spelling couldn't be asked (busy, failed): the answer is kept only briefly
  let partial = false;
  return cached(env, ctx, keys.geocode(q, near, limit, lang), ttl, async () => {
    const coords = parseCoordinates(q);
    if (coords) return { results: [coordinateResult(coords, near)], attribution: ATTRIBUTION, mode: "address" as const };
    const from = near ? roundPoint(near, 1) : null;
    const params: Record<string, string> = { q: normQuery(q), format: "jsonv2", limit: String(Math.max(limit, 8)), addressdetails: "1", "accept-language": lang };
    const bounded: Record<string, string> = from ? { viewbox: viewbox(from, NEAR_BOX_KM), bounded: "1" } : {};
    const wide: Record<string, string> = from ? { viewbox: viewbox(from, 400), bounded: "0" } : {};
    const ask = async (text: string, area: Record<string, string>) => {
      const got = (await nominatim(env, "/search", { ...params, q: normQuery(text), ...area }, deadline)) as NominatimPlace[];
      return Array.isArray(got) ? got : [];
    };
    let rows = await ask(q, bounded);
    let area = bounded;
    if (from && !rows.length) {
      // nothing near the car: widen (anywhere, the wider area preferred)
      area = wide;
      rows = await ask(q, wide);
    }
    // a house number and street: the same address spelled the other way too (one more call, same area), since
    // "455 S Grand Ave" and "455 South Grand Avenue" can find different points
    const variant = classifyQuery(q) === "address" && /\d/.test(q) ? addressVariant(q) : null;
    if (variant && normQuery(variant) !== normQuery(q)) {
      try {
        const more = await ask(variant, area);
        const seen = new Set(rows.map(rowId));
        rows = [...rows, ...more.filter((r) => !seen.has(rowId(r)))];
      } catch {
        partial = true;
      }
    }
    let results: RankedPlace[] = rows.map((r) => {
      const a = r.address ?? {};
      const road = a.road ?? a.pedestrian ?? a.footway;
      return {
        ...addressResult(r, from),
        precision: rankAddressPrecision(r),
        ...(a.house_number && road ? { addressKey: `${a.house_number.toLowerCase().replace(/\s+/g, "")}|${canonicalStreet(road)}|${(a.city ?? a.town ?? a.village ?? a.hamlet ?? a.municipality ?? a.county ?? "").toLowerCase()}` } : {}),
      };
    });
    if (from) {
      results.sort(byDistance);
      for (const r of results) r.far = (r.km ?? 0) > FAR_KM;
    }
    const flagged = flagAddressConflicts(results);
    results = sliceKeepingConflicts(flagged.results, limit);
    const conflict = results.some((r) => r.conflict);
    return {
      results: results.map(({ precision: _p, addressKey: _k, ...p }) => p as Place),
      attribution: ATTRIBUTION,
      mode: "address" as const,
      ...(conflict ? { note: ADDRESS_CONFLICT_NOTE } : {}),
    };
  }, () => (partial ? Math.min(ttl, 300) : ttl));
}

/** The same Nominatim hit, whichever spelling found it. */
const rowId = (r: NominatimPlace) => `${r.osm_type ?? ""}${r.osm_id ?? ""}@${Number(r.lat).toFixed(5)},${Number(r.lon).toFixed(5)}`;

// ── What kind of search ──────────────────────────────────────────

export type QueryKind = "coordinates" | "postcode" | "address" | "place";

const COORDS = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/;
export function parseCoordinates(q: string): LatLon | null {
  const m = COORDS.exec(q);
  if (!m) return null;
  const lat = Number(m[1]);
  const lon = Number(m[2]);
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  // two bare integers ("12 34") are more likely a house number than coordinates
  if (!m[1].includes(".") && !m[2].includes(".")) return null;
  return { lat, lon };
}

function coordinateResult(p: LatLon, near: LatLon | null): Place {
  const r: Place = {
    name: `${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}`,
    label: "Coordinates",
    lat: round(p.lat, 6),
    lon: round(p.lon, 6),
    category: "coordinates",
    type: "point",
    source: "address",
    confidence: 1,
    address: `${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}`,
  };
  if (near) {
    r.km = round(haversineKm(roundPoint(near, 1), r), 1);
    r.far = r.km > FAR_KM;
  }
  return r;
}

const POSTCODES = [
  /^\d{5}(-\d{4})?$/, // US ZIP
  /^[A-Za-z]\d[A-Za-z][ -]?\d[A-Za-z]\d$/, // Canada
  /^[A-Za-z]{1,2}\d[A-Za-z\d]?\s*\d[A-Za-z]{2}$/, // UK
  /^\d{4}\s?[A-Za-z]{2}$/, // Netherlands
  /^\d{3}[ -]?\d{2,3}$/, // Sweden, Poland, ...
  /^\d{4,6}$/, // most of Europe
];

/** Words that make a query a street address ("Main St", "Hauptstraße", "rue de ..."). */
const STREET_WORDS = new RegExp(
  "(^|[\\s,])(" +
    [
      "street", "st", "avenue", "ave", "av", "road", "rd", "boulevard", "blvd", "drive", "dr", "lane", "ln", "way", "court", "ct",
      "place", "pl", "terrace", "highway", "hwy", "parkway", "pkwy", "freeway", "route", "rte", "circle", "cir", "trail", "trl",
      "square", "sq", "crescent", "close", "pike", "turnpike", "expressway", "expy",
      "strasse", "straße", "str", "weg", "allee", "platz", "gasse", "ring", "damm", "chaussee",
      "rue", "chemin", "boulevard", "quai", "impasse", "allée",
      "calle", "avenida", "carrera", "via", "viale", "piazza", "corso", "rua", "praça",
      "laan", "straat", "gracht", "plein", "kade", "vej", "gade", "gata", "gatan", "vägen", "veien", "katu", "tie", "ulica", "ul",
    ].join("|") +
    ")\\.?($|[\\s,])",
  "i",
);

/**
 * Which search a query needs. "coordinates", "postcode" and "address" (a house number and street, or a street, or
 * "street, town") go to Nominatim, which is good at those. Everything else ("place": business names, chains, kinds
 * of places, descriptions) goes to the smart search. Pure, so Nova and the tests can rely on it.
 */
export function classifyQuery(q: string): QueryKind {
  const s = q.trim().replace(/\s+/g, " ");
  if (parseCoordinates(s)) return "coordinates";
  if (POSTCODES.some((r) => r.test(s))) return "postcode";
  // a house number first: "1600 Amphitheatre Pkwy", "221B Baker Street", "12-14 rue X"
  if (/^\d+[A-Za-z]?([-/]\d+[A-Za-z]?)?,?\s+\p{L}/u.test(s)) return "address";
  // or last, as in much of Europe: "Hauptstraße 5", "Calle Mayor 10, Madrid"
  if (/\p{L}{3,}\s+\d+[A-Za-z]?(\s*[-/]\s*\d+)?(,|$)/u.test(s) && STREET_WORDS.test(s.replace(/\d+/g, " "))) return "address";
  // "Unter den Linden 12", "Avenida da Liberdade 5, Lisboa": two or more words, then a house number
  if (/^(\p{L}[\p{L}'.-]*\s+){2,}\d+[A-Za-z]?(\s*[-/]\s*\d+)?(,|$)/u.test(s)) return "address";
  const glued = /(strasse|straße|str\.|weg|allee|platz|gasse|straat|laan|gatan|vägen|veien|katu|vej|gade)\b/i.test(s);
  if (STREET_WORDS.test(s) || glued) {
    const words = s.split(/[\s,]+/).filter(Boolean).length;
    // "Main Street", "Main St, Springfield", "Elm St & 5th Ave"; not "Starbucks on Main Street"
    if (s.includes(",") || /\d/.test(s) || /&| and | at /i.test(s) || words <= 3) return "address";
  }
  return "place";
}

// ── Smart place search (businesses) ──────────────────────────────

/** A candidate from ask-proxy's POST /places/resolve (places.ts). */
export interface PlaceCandidate {
  name: string;
  street: string;
  city: string;
  region: string;
  postcode: string;
  country: string;
  phone?: string;
  category?: string;
  confidence: number;
  why: string;
}

/** What one smart search found, before distances (cached for every car near the same point). */
interface SmartData {
  results: Place[];
  note: string;
  /** false: the smart search wasn't used (shortcut, limit, failure): never cached under the smart key. */
  smart: boolean;
  unavailable?: string;
}

const PLACE_CLASSES = new Set(["place", "boundary"]);

/** The query is a town or region Nominatim already found by name: no need to ask for businesses. */
function isTownHit(q: string, r: Place | undefined): boolean {
  if (!r || !PLACE_CLASSES.has(r.category)) return false;
  const a = normQuery(q).replace(/[^\p{L}\p{N} ]/gu, "");
  const b = normQuery(r.name).replace(/[^\p{L}\p{N} ]/gu, "");
  return !!a && (a === b || a.startsWith(`${b} `));
}

/** Drops later results within SAME_PLACE_M of an earlier one (the list is in priority order). */
export function dedupePlaces(list: Place[]): Place[] {
  const out: Place[] = [];
  for (const p of list) if (!out.some((o) => haversineKm(o, p) * 1000 < SAME_PLACE_M)) out.push(p);
  return out;
}

/**
 * Distances from the car and the order Nova shows: everything within FAR_KM first, then far ones (labelled far).
 * Among the near ones, closer and more certain first: (km + 1) / (0.1 + confidence)^2, so a sure match a few km
 * away comes above an unsure one next door. Far ones by distance only.
 */
export function rankPlaces(list: Place[], near: LatLon, limit: number): Place[] {
  const withKm = list.map((p) => {
    const km = round(haversineKm(near, p), 1);
    return { ...p, km, far: km > FAR_KM };
  });
  const score = (p: Place) => ((p.km ?? 0) + 1) / (0.1 + (p.confidence ?? 0.5)) ** 2;
  withKm.sort((a, b) => (a.far !== b.far ? (a.far ? 1 : -1) : a.far ? (a.km ?? 0) - (b.km ?? 0) : score(a) - score(b)));
  return withKm.slice(0, limit);
}

/** One line: "1320 N Route 59, Naperville, IL 60563". */
function candidateAddress(c: PlaceCandidate): string {
  return [c.street, c.city, [c.region, c.postcode].filter(Boolean).join(" ")].filter(Boolean).join(", ");
}

/** A candidate's street address through Nominatim's structured search (cached like any search). */
async function geocodeAddress(env: Env, ctx: ExecutionContext, c: PlaceCandidate, country: string, lang: string, deadline: Deadline): Promise<NominatimPlace | null> {
  const ttl = n(env.GEOCODE_CACHE_SECONDS, 7 * 24 * 3600);
  const cc = (c.country || country).toLowerCase();
  const got = await cached(env, ctx, keys.structured(c.street, c.city, c.region, c.postcode, cc, lang), ttl, async () => {
    const params: Record<string, string> = { street: c.street, format: "jsonv2", limit: "1", addressdetails: "1", "accept-language": lang };
    if (c.city) params.city = c.city;
    if (c.region) params.state = c.region;
    if (c.postcode) params.postalcode = c.postcode;
    if (/^[a-z]{2}$/.test(cc)) params.countrycodes = cc;
    let rows = (await nominatim(env, "/search", params, deadline)) as NominatimPlace[];
    if ((!Array.isArray(rows) || !rows.length) && c.postcode && deadline.left() > 6000) {
      // a postcode that doesn't match OSM's is the usual reason: once more without it
      delete params.postalcode;
      rows = (await nominatim(env, "/search", params, deadline)) as NominatimPlace[];
    }
    return { row: Array.isArray(rows) && rows.length ? rows[0] : null };
  });
  return got.data.row;
}

/** The account server's smart search for these candidates, or why not. */
async function resolvePlaces(
  env: Env,
  req: Request,
  q: string,
  near: LatLon,
  lang: string,
  area: { city?: string; region?: string; country?: string } | null,
  deadline: Deadline,
): Promise<{ candidates: PlaceCandidate[]; note: string } | { unavailable: string }> {
  const token = bearer(req);
  if (!token) return { unavailable: "signin_required" };
  if (!env.PLACES_API) return { unavailable: "not_configured" };
  const timeout = Math.min(PLACES_TIMEOUT_MS, deadline.left() - SMART_GEOCODE_RESERVE_MS);
  if (timeout < 5000) return { unavailable: "timeout" };
  // The binding's URL is only a label: the request goes to the bound entrypoint, never the internet.
  const ask = new Request("https://places.internal/places/resolve", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json",
      "User-Agent": USER_AGENT,
      // the car's network, for the account server's per-network cap
      "CF-Connecting-IP": req.headers.get("CF-Connecting-IP") ?? "unknown",
      // how long this waits: ask-proxy answers (and counts the cost) a little before
      "X-Places-Deadline-Ms": String(timeout - PLACES_ANSWER_MARGIN_MS),
    },
    body: JSON.stringify({ query: q.trim(), near: { lat: round(near.lat, 2), lon: round(near.lon, 2) }, lang, ...(area ? { area } : {}) }),
    signal: AbortSignal.timeout(timeout),
  });
  let res: Response;
  try {
    res = await env.PLACES_API.fetch(ask);
  } catch {
    return { unavailable: "timeout" };
  }
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok || !body) return { unavailable: String(body?.reason ?? body?.error ?? `status_${res.status}`).slice(0, 40) };
  const list = Array.isArray(body.candidates) ? body.candidates : [];
  const s = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
  const candidates: PlaceCandidate[] = [];
  for (const raw of list.slice(0, 5)) {
    const c = raw as Record<string, unknown>;
    if (!c || typeof c !== "object" || !s(c.name, 120) || !s(c.street, 160)) continue;
    const conf = Number(c.confidence);
    candidates.push({
      name: s(c.name, 120),
      street: s(c.street, 160),
      city: s(c.city, 80),
      region: s(c.region, 80),
      postcode: s(c.postcode, 20),
      country: /^[A-Za-z]{2}$/.test(s(c.country, 2)) ? s(c.country, 2).toUpperCase() : "",
      ...(s(c.phone, 40) ? { phone: s(c.phone, 40) } : {}),
      ...(s(c.category, 60) ? { category: s(c.category, 60) } : {}),
      confidence: Number.isFinite(conf) ? Math.min(1, Math.max(0, conf)) : 0,
      why: s(c.why, 160),
    });
  }
  return { candidates, note: s(body.note, 240) };
}

/** Time kept back for geocoding the candidates' addresses after the smart call. */
const SMART_GEOCODE_RESERVE_MS = 9_000;
/** Longest wait for the account server's smart search (Claude + web search). */
const PLACES_TIMEOUT_MS = 35_000;
/** ask-proxy is told to answer this much before the gateway stops waiting. */
const PLACES_ANSWER_MARGIN_MS = 2_000;

/**
 * Smart search for a business-like query near the car: Nominatim's own hits for the query near the car (the plain
 * search, also the backup), then, unless those already name the town asked for, ask-proxy's POST /places/resolve
 * (Claude + web search: the actual businesses, name + street address), each address geocoded with Nominatim's
 * structured search; ones that don't geocode are dropped. Same place within SAME_PLACE_M: kept once (smart first).
 * Cached a day per (query, near rounded to 0.1 degree, lang) without distances; ranked per request from the car's
 * own point (rankPlaces). If the smart search can't be used (off, limits, budget, failure), the plain results come
 * back with smart_unavailable set.
 */
async function smartSearch(env: Env, ctx: ExecutionContext, req: Request, q: string, near: LatLon, limit: number, lang: string, accountKey: string, now: number, deadline: Deadline) {
  const ttl = n(env.PLACES_CACHE_SECONDS, 24 * 3600);
  const got = await cached<SmartData>(env, ctx, keys.places(q, near, lang), ttl, async () => {
    // Nominatim's own hits near the car: the backup, and the answer when the smart search can't be used
    let backup: Place[] = [];
    let backupError: unknown = null;
    try {
      backup = (await search(env, ctx, q, near, 5, lang, deadline)).data.results;
    } catch (e) {
      backupError = e;
    }
    const plain = (unavailable?: string): SmartData => {
      if (backupError) throw backupError;
      return { results: backup, note: "", smart: false, ...(unavailable ? { unavailable } : {}) };
    };
    if (backup.some((r) => isTownHit(q, r))) return plain();
    // the gateway's own cap on smart searches per car per day (ask-proxy has its own, per account and network)
    const { day, toMidnight } = dayInfo(now);
    const over = await bumpCapped(env.DB, [{ key: `maps:d:a:${accountKey}:places:${day}`, windowMs: toMidnight, cap: n(env.MAPS_PLACES_DAILY, 60) }], now);
    if (over >= 0) return plain("daily_limit");

    // the car's town for web search's user_location (best effort; cached per ~10 m of the rounded point)
    let area: { city?: string; region?: string; country?: string } | null = null;
    try {
      const r = (await reverse(env, ctx, roundPoint(near, 2), lang, deadline)).data.result;
      if (r) {
        area = { ...(r.city ? { city: r.city } : {}), ...(r.state ? { region: r.state } : {}), ...(r.country_code ? { country: r.country_code } : {}) };
        if (!Object.keys(area).length) area = null;
      }
    } catch {
      area = null;
    }

    const found = await resolvePlaces(env, req, q, near, lang, area, deadline);
    if ("unavailable" in found) return plain(found.unavailable);

    const smart: Place[] = [];
    for (const c of [...found.candidates].sort((a, b) => b.confidence - a.confidence)) {
      if (deadline.left() < 2500) break;
      let row: NominatimPlace | null = null;
      try {
        row = await geocodeAddress(env, ctx, c, area?.country ?? "", lang, deadline);
      } catch {
        row = null;
      }
      if (!row) continue;
      const p = place(row, null);
      if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon)) continue;
      smart.push({
        name: c.name,
        label: candidateAddress(c),
        lat: p.lat,
        lon: p.lon,
        category: "business",
        type: c.category ?? "business",
        source: "smart",
        confidence: round(c.confidence, 2),
        address: candidateAddress(c),
        ...(c.phone ? { phone: c.phone } : {}),
        ...(c.why ? { why: c.why } : {}),
      });
    }
    if (!smart.length && backupError) throw backupError;
    const results = dedupePlaces([...smart, ...backup.map(({ km: _km, far: _far, ...p }) => p)]);
    // a failed backup is not cached: next time Nominatim gets another chance
    return { results, note: found.note, smart: !backupError };
  }, (d) => (d.smart ? ttl : 0));
  const d = got.data;
  return {
    data: {
      results: rankPlaces(d.results, near, limit),
      attribution: ATTRIBUTION,
      mode: d.smart ? ("smart" as const) : ("address" as const),
      ...(d.note ? { note: d.note } : {}),
      ...(d.unavailable ? { smart_unavailable: d.unavailable } : {}),
    },
    hit: got.hit,
    // the answer holds distances from this car's point: the car may reuse it briefly
    ttl: Math.min(got.ttl || 0, 300),
  };
}

/** GET /api/maps/geocode: coordinates, postcodes and addresses through Nominatim, business-like queries smart. */
async function geocode(env: Env, ctx: ExecutionContext, req: Request, q: string, near: LatLon | null, limit: number, lang: string, accountKey: string, now: number) {
  const kind = classifyQuery(q);
  if (kind === "place" && near && env.MAPS_SMART !== "false") {
    return smartSearch(env, ctx, req, q, near, limit, lang, accountKey, now, new Deadline(n(env.MAPS_SMART_DEADLINE_MS, 45_000)));
  }
  const got = await search(env, ctx, q, near, limit, lang, new Deadline(n(env.MAPS_DEADLINE_MS, 25_000)));
  // looked like an address but OpenStreetMap knows nothing by that name ("Starbucks Main St"): try the smart search
  if (kind === "address" && near && env.MAPS_SMART !== "false" && !got.data.results.length) {
    return smartSearch(env, ctx, req, q, near, limit, lang, accountKey, now, new Deadline(n(env.MAPS_SMART_DEADLINE_MS, 45_000)));
  }
  return got;
}

async function reverse(env: Env, ctx: ExecutionContext, p: LatLon, lang: string, deadline: Deadline) {
  const ttl = n(env.GEOCODE_CACHE_SECONDS, 7 * 24 * 3600);
  return cached(env, ctx, keys.reverse(p, lang), ttl, async () => {
    const r = (await nominatim(env, "/reverse", {
      lat: fix(p.lat, 4), lon: fix(p.lon, 4), format: "jsonv2", zoom: "18", addressdetails: "1", "accept-language": lang,
    }, deadline)) as NominatimPlace | null;
    if (!r || r.error) return { result: null, attribution: ATTRIBUTION };
    const a = r.address ?? {};
    return {
      result: {
        ...place(r, null),
        road: a.road ?? null,
        house_number: a.house_number ?? null,
        city: a.city ?? a.town ?? a.village ?? a.hamlet ?? null,
        postcode: a.postcode ?? null,
        state: a.state ?? null,
        country_code: a.country_code ? a.country_code.toUpperCase() : null,
      },
      attribution: ATTRIBUTION,
    };
  });
}

// ── Routing (Valhalla) ───────────────────────────────────────────

export type RouteProfile = "fastest" | "eco";
/**
 * Valhalla auto costing_options for profile "eco" (names and ranges per Valhalla's route API reference: top_speed
 * 10..252 km/h, auto default 140; use_highways 0..1, default 0.5). No use_hills: Valhalla supports it only for
 * bicycle, motor_scooter and pedestrian.
 */
export const ECO_COSTING = { top_speed: 105, use_highways: 0.3 } as const;

/** A speed along the route: from km_from_start on, about kmh (null: unknown). */
export type SpeedStep = { km_from_start: number; kmh: number | null };

/** Average speed of each maneuver (Valhalla's length / time), as changes along the route. Always available. */
export function maneuverSpeeds(maneuvers: Maneuver[]): SpeedStep[] {
  const out: SpeedStep[] = [];
  for (const m of maneuvers) {
    if (m.km <= 0) continue;
    const kmh = m.min > 0 ? Math.round(m.km / (m.min / 60)) : null;
    if (!out.length || out[out.length - 1].kmh !== kmh) out.push({ km_from_start: m.km_from_start, kmh });
  }
  return out;
}

/** Valhalla maneuver types (odin/maneuver.h), as words the car can switch on. */
const MANEUVER_TYPES = [
  "none", "start", "start_right", "start_left", "destination", "destination_right", "destination_left", "becomes",
  "continue", "slight_right", "right", "sharp_right", "uturn_right", "uturn_left", "sharp_left", "left", "slight_left",
  "ramp_straight", "ramp_right", "ramp_left", "exit_right", "exit_left", "stay_straight", "stay_right", "stay_left",
  "merge", "roundabout_enter", "roundabout_exit", "ferry_enter", "ferry_exit", "transit", "transit_transfer",
  "transit_remain_on", "transit_connection_start", "transit_connection_transfer", "transit_connection_destination",
  "post_transit_connection_destination", "merge_right", "merge_left", "elevator_enter", "steps_enter",
  "escalator_enter", "building_enter", "building_exit",
];

/** Valhalla turn-lane direction bits (baldr/turnlanes.h) as navigation indications. */
const LANE_BITS: [number, string][] = [
  [1, "none"], [2, "straight"], [4, "sharp left"], [8, "left"], [16, "slight left"], [32, "slight right"],
  [64, "right"], [128, "sharp right"], [256, "uturn"], [512, "merge to left"], [1024, "merge to right"],
];
export function laneIndications(mask: number): string[] {
  return LANE_BITS.filter(([bit]) => (mask & bit) !== 0).map(([, name]) => name);
}

/** The parts of Valhalla's /route answer the gateway reads. */
interface ValhallaSignElement {
  text?: string;
}
interface ValhallaLane {
  directions?: number;
  valid?: number;
  active?: number;
}
interface ValhallaManeuver {
  type?: number;
  instruction?: string;
  verbal_pre_transition_instruction?: string;
  verbal_post_transition_instruction?: string;
  verbal_transition_alert_instruction?: string;
  street_names?: string[];
  begin_street_names?: string[];
  length?: number;
  time?: number;
  begin_shape_index?: number;
  lanes?: ValhallaLane[];
  roundabout_exit_count?: number;
  sign?: {
    exit_number_elements?: ValhallaSignElement[];
    exit_toward_elements?: ValhallaSignElement[];
    exit_branch_elements?: ValhallaSignElement[];
    exit_name_elements?: ValhallaSignElement[];
    guide_branch_elements?: ValhallaSignElement[];
    guide_toward_elements?: ValhallaSignElement[];
  };
}
interface ValhallaLeg {
  shape?: string;
  maneuvers?: ValhallaManeuver[];
  summary?: { length?: number; time?: number };
}
export interface ValhallaTrip {
  legs?: ValhallaLeg[];
  summary?: { length?: number; time?: number };
}

export interface Lane {
  indications: string[];
  valid: boolean;
  active: boolean;
  /** The arrow to highlight in this lane (Valhalla's single valid/active bit), or null. */
  valid_indication: string | null;
  active_indication: string | null;
}

export interface Maneuver {
  type: string;
  instruction: string;
  verbal_pre: string | null;
  verbal_post: string | null;
  verbal_alert: string | null;
  street: string;
  km_from_start: number;
  km: number;
  min: number;
  shape_index: number;
  /** Which leg (0 = to the first via stop, or to the destination when there are none). */
  leg: number;
  lanes?: Lane[];
  exit?: { number?: string; toward?: string; branch?: string; name?: string; guide_branch?: string; guide_toward?: string };
  roundabout_exit?: number;
}

const signText = (els: ValhallaSignElement[] | undefined) =>
  Array.isArray(els) ? els.map((e) => String(e?.text ?? "")).filter(Boolean).join(" / ") : "";

interface CompactTrip {
  km: number;
  min: number;
  distance: number;
  polyline: string;
  maneuvers: Maneuver[];
  legs: { km: number; min: number }[];
  points: LatLon[];
}

/**
 * One Valhalla trip (all its legs) as one polyline and one maneuver list. Via points are stops ("break"), so each
 * starts a new leg; an intermediate leg's arrival is kept as "waypoint" (or waypoint_right/left), so the driver
 * hears they've reached the stop, and every maneuver says which leg it's on.
 */
export function compactTrip(trip: ValhallaTrip | undefined, units: "km" | "mi"): CompactTrip {
  const f = units === "mi" ? KM_PER_MI : 1;
  const points: LatLon[] = [];
  const maneuvers: Maneuver[] = [];
  const legsOut: { km: number; min: number }[] = [];
  let km = 0;
  const legs = Array.isArray(trip?.legs) ? trip.legs : [];
  legs.forEach((leg, li) => {
    const shape = decodePolyline(String(leg.shape ?? ""));
    // legs share their joint point: keep it once
    const offset = li > 0 && points.length > 0 ? points.length - 1 : points.length;
    points.push(...(li > 0 && points.length > 0 ? shape.slice(1) : shape));
    const ms = Array.isArray(leg.maneuvers) ? leg.maneuvers : [];
    let legKm = 0;
    let legMin = 0;
    ms.forEach((m) => {
      const type = Number(m.type);
      const lengthKm = Number(m.length ?? 0) * f;
      let name = MANEUVER_TYPES[type] ?? String(type);
      if (li < legs.length - 1 && type >= 4 && type <= 6) name = name.replace("destination", "waypoint");
      const out: Maneuver = {
        type: name,
        instruction: String(m.instruction ?? ""),
        verbal_pre: m.verbal_pre_transition_instruction ?? null,
        verbal_post: m.verbal_post_transition_instruction ?? null,
        verbal_alert: m.verbal_transition_alert_instruction ?? null,
        street: String(m.street_names?.[0] ?? m.begin_street_names?.[0] ?? ""),
        km_from_start: round(km, 3),
        km: round(lengthKm, 3),
        min: round(Number(m.time ?? 0) / 60, 2),
        shape_index: Number(m.begin_shape_index ?? 0) + offset,
        leg: li,
      };
      if (Array.isArray(m.lanes) && m.lanes.length) {
        out.lanes = m.lanes.map((l) => {
          const valid = laneIndications(Number(l.valid ?? 0))[0] ?? null;
          const active = laneIndications(Number(l.active ?? 0))[0] ?? null;
          return {
            indications: laneIndications(Number(l.directions ?? 0)),
            valid: Number(l.valid ?? 0) !== 0 || Number(l.active ?? 0) !== 0,
            active: Number(l.active ?? 0) !== 0,
            valid_indication: valid ?? active,
            active_indication: active,
          };
        });
      }
      if (m.sign) {
        const exit = {
          number: signText(m.sign.exit_number_elements),
          toward: signText(m.sign.exit_toward_elements),
          branch: signText(m.sign.exit_branch_elements),
          name: signText(m.sign.exit_name_elements),
          guide_branch: signText(m.sign.guide_branch_elements),
          guide_toward: signText(m.sign.guide_toward_elements),
        };
        const kept = Object.fromEntries(Object.entries(exit).filter(([, v]) => v));
        if (Object.keys(kept).length) out.exit = kept;
      }
      if (m.roundabout_exit_count) out.roundabout_exit = Number(m.roundabout_exit_count);
      maneuvers.push(out);
      km += lengthKm;
      legKm += lengthKm;
      legMin += Number(m.time ?? 0) / 60;
    });
    legsOut.push({
      km: round(leg.summary?.length !== undefined ? Number(leg.summary.length) * f : legKm, 2),
      min: round(leg.summary?.time !== undefined ? Number(leg.summary.time) / 60 : legMin, 1),
    });
  });
  const lengthUnits = Number(trip?.summary?.length ?? 0);
  return {
    km: round(lengthUnits * f, 2),
    distance: round(lengthUnits, 2),
    min: round(Number(trip?.summary?.time ?? 0) / 60, 1),
    polyline: encodePolyline(points),
    maneuvers,
    legs: legsOut,
    points,
  };
}

/** X-Routing-Key goes only to our own server: never to the public FOSSGIS host, and only to ROUTING_KEY_HOST if set. */
export function routingHeaders(env: Env, root: string): Record<string, string> {
  const h: Record<string, string> = { "Content-Type": "application/json" };
  const host = hostOf(root);
  const only = (env.ROUTING_KEY_HOST ?? "").trim().toLowerCase();
  if (env.ROUTING_KEY && host && host !== PUBLIC_ROUTING_HOST && (!only || only === host)) h["X-Routing-Key"] = env.ROUTING_KEY;
  return h;
}

async function valhalla(env: Env, path: string, body: unknown, deadline: Deadline): Promise<{ status: number; data: any }> {
  const root = base(env.ROUTING_URL, DEFAULTS.ROUTING_URL);
  await gate(env, `routing:${hostOf(root)}`, routingInterval(env, root), deadline);
  const res = await upstream(`${root}${path}`, { method: "POST", body: JSON.stringify(body), headers: routingHeaders(env, root), timeoutMs: 20_000, deadline });
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}

/**
 * Splits a line into pieces Valhalla's /trace_attributes accepts (at most maxKm and maxPoints each); consecutive
 * pieces share their joint point. Returns [first, last] point indexes.
 */
export function traceChunks(points: LatLon[], maxKm = TRACE_MAX_KM, maxPoints = TRACE_MAX_POINTS): [number, number][] {
  const out: [number, number][] = [];
  if (points.length < 2) return out;
  let start = 0;
  let km = 0;
  for (let i = 1; i < points.length; i++) {
    const d = haversineKm(points[i - 1], points[i]);
    if (i - 1 > start && (km + d > maxKm || i - start + 1 > maxPoints)) {
      out.push([start, i - 1]);
      start = i - 1;
      km = 0;
    }
    km += d;
  }
  out.push([start, points.length - 1]);
  return out;
}

type SpeedLimit = { km_from_start: number; kmh: number | null | "none" };

/**
 * Speed limits along the route as changes: [{ km_from_start, kmh }] (kmh null: unknown, "none": no limit), one
 * /trace_attributes call per piece of the route. partial: some pieces failed or weren't asked (time ran out); their
 * stretch reads as unknown. null when no piece worked.
 */
async function speedLimits(env: Env, points: LatLon[], deadline: Deadline): Promise<{ limits: SpeedLimit[]; speeds: SpeedStep[]; partial: boolean } | null> {
  const cum = cumulativeKm(points);
  const pieces = traceChunks(points);
  const out: SpeedLimit[] = [];
  const speeds: SpeedStep[] = [];
  const pushSpeed = (km: number, kmh: number | null) => {
    if (!speeds.length || speeds[speeds.length - 1].kmh !== kmh) speeds.push({ km_from_start: round(km, 3), kmh });
  };
  const push = (km: number, kmh: SpeedLimit["kmh"]) => {
    if (!out.length || out[out.length - 1].kmh !== kmh) out.push({ km_from_start: round(km, 3), kmh });
  };
  let partial = false;
  let worked = 0;
  for (const [i, [s, e]] of pieces.entries()) {
    if (i >= TRACE_MAX_PIECES || deadline.left() < 3000) {
      partial = true;
      push(cum[s], null);
      pushSpeed(cum[s], null);
      break;
    }
    try {
      const { status, data } = await valhalla(env, "/trace_attributes", {
        encoded_polyline: encodePolyline(points.slice(s, e + 1)),
        shape_match: "edge_walk",
        costing: "auto",
        units: "kilometers",
        filters: { attributes: ["edge.speed_limit", "edge.speed", "edge.length"], action: "include" },
      }, deadline);
      if (status !== 200 || !Array.isArray(data?.edges)) throw new Error("trace");
      let km = cum[s];
      for (const edge of data.edges as { speed_limit?: unknown; speed?: unknown; length?: unknown }[]) {
        const raw = edge.speed_limit;
        push(km, raw === "unlimited" ? "none" : Number(raw) > 0 ? Math.round(Number(raw)) : null);
        // edge speeds in 5 km/h steps, so a long route stays a short list
        pushSpeed(km, Number(edge.speed) > 0 ? Math.round(Number(edge.speed) / 5) * 5 : null);
        km += Number(edge.length ?? 0);
      }
      worked++;
    } catch {
      partial = true;
      push(cum[s], null);
      pushSpeed(cum[s], null);
    }
  }
  return worked ? { limits: out, speeds, partial } : null;
}

/** Elevation (m) every step_km along the line (MAPS_ELEVATION: Open-Meteo, our own Valhalla's /height, or off). */
async function elevation(env: Env, points: LatLon[], deadline: Deadline): Promise<{ step_km: number; m: (number | null)[] } | null> {
  const source = (env.MAPS_ELEVATION ?? "open-meteo").trim().toLowerCase();
  if (points.length < 2 || source === "false" || source === "off") return null;
  const total = cumulativeKm(points).at(-1)!;
  const step = Math.max(1, Math.ceil(total / 400));
  const samples = sampleAlong(points, step);
  const clean = (xs: unknown[]) => xs.map((x) => (x !== null && Number.isFinite(Number(x)) ? Math.round(Number(x)) : null));
  try {
    if (source === "valhalla") {
      const { status, data } = await valhalla(env, "/height", { range: false, shape: samples.map((p) => ({ lat: round(p.lat, 5), lon: round(p.lon, 5) })) }, deadline);
      if (status !== 200 || !Array.isArray(data?.height) || data.height.length !== samples.length) return null;
      return { step_km: step, m: clean(data.height) };
    }
    const batches: LatLon[][] = [];
    for (let i = 0; i < samples.length; i += 100) batches.push(samples.slice(i, i + 100));
    if (!(await meteoBudget(env, batches.length))) return null;
    const parts = await Promise.all(
      batches.map(async (b) => {
        const res = await upstream(
          meteoUrl(env, "/v1/elevation", { latitude: b.map((p) => fix(p.lat, 5)).join(","), longitude: b.map((p) => fix(p.lon, 5)).join(",") }),
          { timeoutMs: 10_000, deadline },
        );
        if (!res.ok) throw new Error("elevation");
        const d = (await res.json()) as { elevation?: unknown[] };
        if (!Array.isArray(d.elevation) || d.elevation.length !== b.length) throw new Error("elevation");
        return clean(d.elevation);
      }),
    );
    return { step_km: step, m: parts.flat() };
  } catch {
    return null;
  }
}

/** Valhalla's "there is no route" errors (others, like limits exceeded, are a bad request, not a missing road). */
const NO_ROUTE_CODES = new Set([170, 171, 442, 443]);

async function route(env: Env, ctx: ExecutionContext, body: Record<string, unknown>, deadline: Deadline, countSearch: () => Promise<void>) {
  const from = roundPoint(latLon(body.from, "from"));
  const toRaw = body.to as Record<string, unknown> | undefined;
  const units: "km" | "mi" = body.units === "mi" ? "mi" : body.units === undefined || body.units === "km" ? "km" : bad('units is "km" or "mi".');
  if (body.costing !== undefined && body.costing !== "auto") bad('costing is "auto".');
  const lang = locale(body.locale);
  const alternates = body.alternates === undefined ? 0 : Number(body.alternates);
  if (!Number.isInteger(alternates) || alternates < 0 || alternates > 2) bad("alternates is 0, 1 or 2.");
  const profile: RouteProfile =
    body.profile === undefined || body.profile === null || body.profile === "fastest" ? "fastest" : body.profile === "eco" ? "eco" : bad('profile is "fastest" or "eco".');
  const viaRaw = body.via === undefined ? [] : body.via;
  if (!Array.isArray(viaRaw) || viaRaw.length > 5) bad("via is a list of up to 5 points.");
  const via = (viaRaw as unknown[]).map((v, i) => roundPoint(latLon(v, `via[${i}]`)));
  let heading: number | null = null;
  if (body.heading !== undefined && body.heading !== null) {
    const h = Number(body.heading);
    if (!Number.isFinite(h) || h < 0 || h >= 360) bad("heading is 0 to 359 degrees.");
    heading = headingBucket(h);
  }

  let to: LatLon;
  let destination: Place | null = null;
  if (toRaw && typeof toRaw === "object" && typeof toRaw.query === "string") {
    const q = toRaw.query.trim();
    if (!q || q.length > 200) bad("to.query is 1 to 200 characters.");
    await countSearch();
    const found = (await search(env, ctx, q, from, 1, lang, deadline)).data.results;
    if (!found.length) throw new HttpError(404, "Couldn't find that place.", { code: "not_found" });
    destination = found[0];
    to = roundPoint(found[0]);
  } else {
    to = roundPoint(latLon(toRaw, "to"));
  }

  const speed = env.MAPS_SPEED_LIMITS !== "false";
  const ttl = n(env.ROUTE_CACHE_SECONDS, 900);
  const key = keys.route({ from, to, via, units, locale: lang, alternates, speed, heading, profile });
  const degraded = (d: { speed_limits: unknown; speed_limits_partial: boolean; elevation: unknown; alternates: { elevation: unknown }[] }) =>
    (speed && (d.speed_limits === null || d.speed_limits_partial)) || d.elevation === null || d.alternates.some((a) => a.elevation === null);
  const got = await cached(env, ctx, key, ttl, async () => {
    const start: Record<string, unknown> = { lat: from.lat, lon: from.lon, type: "break" };
    if (heading !== null) Object.assign(start, { heading, heading_tolerance: 45 });
    const { status, data } = await valhalla(env, "/route", {
      locations: [start, ...via.map((p) => ({ lat: p.lat, lon: p.lon, type: "break" })), { lat: to.lat, lon: to.lon, type: "break" }],
      costing: "auto",
      ...(profile === "eco" ? { costing_options: { auto: { ...ECO_COSTING } } } : {}),
      units: units === "mi" ? "miles" : "kilometers",
      language: lang,
      directions_type: "instructions",
      turn_lanes: true,
      ...(alternates > 0 && via.length === 0 ? { alternates } : {}),
    }, deadline);
    if (status === 400 && data?.error_code !== undefined) {
      const detail = String(data.error ?? "");
      if (NO_ROUTE_CODES.has(Number(data.error_code))) {
        throw new HttpError(422, "No route found between those places.", { code: "no_route", detail });
      }
      throw new HttpError(400, "The route service can't plan that trip (too long, or too many stops?).",
        { code: "route_rejected", error_code: Number(data.error_code), detail });
    }
    if (status !== 200 || !data?.trip) unavailable();
    const main = compactTrip(data.trip, units);
    const altTrips: CompactTrip[] = (Array.isArray(data.alternates) ? data.alternates : [])
      .map((a: { trip?: ValhallaTrip }) => compactTrip(a.trip, units))
      .filter((t: CompactTrip) => t.points.length >= 2);
    const [limits, elev, altElev] = await Promise.all([
      speed ? speedLimits(env, main.points, deadline) : Promise.resolve(null),
      elevation(env, main.points, deadline),
      Promise.all(altTrips.map((t) => elevation(env, t.points, deadline))),
    ]);
    // each candidate with what the car needs to score its energy: polyline, maneuvers, legs, elevation, speeds
    const alts = altTrips.map(({ points: _p, ...rest }, i) => ({ ...rest, speeds: maneuverSpeeds(rest.maneuvers), elevation: altElev[i] }));
    const { points: _points, ...rest } = main;
    return {
      units, profile, ...rest,
      speeds: maneuverSpeeds(rest.maneuvers),
      edge_speeds: limits?.speeds ?? null,
      speed_limits: limits?.limits ?? null,
      speed_limits_partial: limits?.partial ?? false,
      elevation: elev, alternates: alts,
      ...(alternates > 0 && via.length > 0 ? { alternates_skipped: "via" } : {}),
      attribution: ATTRIBUTION,
    };
  }, (d) => (degraded(d) ? DEGRADED_TTL : ttl));
  return { data: { ...got.data, destination }, hit: got.hit, ttl: got.ttl };
}

// ── Chargers along a route (Overpass) ────────────────────────────

/** A 0.25 degree tile, by its south-west corner. */
export interface Tile {
  lat: number;
  lon: number;
}
export const TILE_DEG = 0.25;
const tileOf = (lat: number, lon: number): Tile => ({ lat: Math.floor(lat / TILE_DEG) * TILE_DEG, lon: Math.floor(lon / TILE_DEG) * TILE_DEG });
const tileId = (t: Tile) => `${t.lat.toFixed(2)},${t.lon.toFixed(2)}`;

export interface Charger {
  id: string;
  name: string | null;
  operator: string | null;
  network: string | null;
  lat: number;
  lon: number;
  kw: number | null;
  plugs: { type: string; count: number | null; kw: number | null }[];
  capacity: number | null;
  fee: string | null;
  hours: string | null;
}

/**
 * The largest power in a tag like "150 kW", "50kW;22 kW" or "22000 W", in kW. Volts and amps ("230 V", "16 A") are
 * not power; a number without a unit only counts when it is the whole value ("11000" = W, "22" = kW).
 */
export function parseKw(v: unknown): number | null {
  if (typeof v !== "string" || !v.trim()) return null;
  const s = v.trim().toLowerCase();
  const plain = /^\d+(?:[.,]\d+)?$/.test(s);
  let best: number | null = null;
  for (const m of s.matchAll(/(\d+(?:[.,]\d+)?)\s*(mw|kva|kw|w|v|a)?(?![a-z])/g)) {
    let x = Number(m[1].replace(",", "."));
    const unit = m[2] ?? "";
    if (unit === "v" || unit === "a") continue;
    if (!unit && !plain) continue;
    if (unit === "w" || (!unit && x > 1000)) x /= 1000;
    if (unit === "mw") x *= 1000;
    if (Number.isFinite(x) && x > 0 && x < 2000 && (best === null || x > best)) best = round(x, 1);
  }
  return best;
}

interface OverpassElement {
  type?: string;
  id?: number;
  lat?: number;
  lon?: number;
  center?: { lat?: number; lon?: number };
  tags?: Record<string, string>;
}

export function charger(el: OverpassElement): Charger | null {
  const lat = Number(el.lat ?? el.center?.lat);
  const lon = Number(el.lon ?? el.center?.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const t = el.tags ?? {};
  const plugs: Charger["plugs"] = [];
  for (const [k, v] of Object.entries(t)) {
    const m = /^socket:([a-z0-9_]+)$/.exec(k);
    if (!m) continue;
    const count = Number.parseInt(v, 10);
    if (v === "no" || count === 0) continue;
    plugs.push({ type: m[1], count: Number.isFinite(count) ? count : null, kw: parseKw(t[`socket:${m[1]}:output`]) });
  }
  plugs.sort((a, b) => (b.kw ?? 0) - (a.kw ?? 0) || a.type.localeCompare(b.type));
  const kws = [parseKw(t["charging_station:output"]), parseKw(t.maxpower), ...plugs.map((p) => p.kw)].filter((x): x is number => x !== null);
  const cap = Number.parseInt(t.capacity ?? "", 10);
  return {
    id: `${el.type}/${el.id}`,
    name: t.name ?? null,
    operator: t.operator ?? t.brand ?? null,
    network: t.network ?? null,
    lat: round(lat, 6),
    lon: round(lon, 6),
    kw: kws.length ? Math.max(...kws) : null,
    plugs,
    capacity: Number.isFinite(cap) ? cap : null,
    fee: t.fee ?? null,
    hours: t.opening_hours ?? null,
  };
}

/**
 * One Overpass query for up to 16 tiles; chargers bucketed by tile. A station drawn as an area whose centre falls
 * outside these tiles is kept in the nearest of them (its own tile may be in another batch or already cached).
 */
async function overpassTiles(env: Env, tiles: Tile[], deadline: Deadline): Promise<Map<string, Charger[]>> {
  const parts = tiles.map((t) => `nwr["amenity"="charging_station"](${t.lat},${t.lon},${t.lat + TILE_DEG},${t.lon + TILE_DEG});`).join("");
  const urls = (env.OVERPASS_URLS?.trim() ? env.OVERPASS_URLS : DEFAULTS.OVERPASS_URLS).split(",").map((s) => s.trim()).filter(Boolean);
  for (const url of urls) {
    const timeoutMs = Math.min(n(env.OVERPASS_TIMEOUT_MS, 20_000), deadline.left() - 500);
    if (timeoutMs < 3000) break;
    const query = `[out:json][timeout:${Math.max(2, Math.floor(timeoutMs / 1000) - 1)}];(${parts});out center tags qt;`;
    let res: Response;
    try {
      await gate(env, `overpass:${hostOf(url)}`, n(env.OVERPASS_MIN_INTERVAL_MS, 1000), deadline);
      res = await upstream(url, {
        method: "POST",
        body: new URLSearchParams({ data: query }).toString(),
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        timeoutMs,
        deadline,
      });
    } catch {
      continue;
    }
    if (!res.ok) continue;
    const data = (await res.json().catch(() => null)) as { elements?: OverpassElement[]; remark?: string } | null;
    // a timed-out query answers 200 with a remark and partial elements: try the next server
    if (!data || !Array.isArray(data.elements) || /runtime error|timed out/i.test(data.remark ?? "")) continue;
    const out = new Map<string, Charger[]>(tiles.map((t) => [tileId(t), []]));
    const seen = new Set<string>();
    for (const el of data.elements) {
      const c = charger(el);
      if (!c || seen.has(c.id)) continue;
      seen.add(c.id);
      let list = out.get(tileId(tileOf(c.lat, c.lon)));
      if (!list) {
        const nearest = tiles.reduce((best, t) =>
          haversineKm(c, { lat: t.lat + TILE_DEG / 2, lon: t.lon + TILE_DEG / 2 }) < haversineKm(c, { lat: best.lat + TILE_DEG / 2, lon: best.lon + TILE_DEG / 2 }) ? t : best);
        list = out.get(tileId(nearest))!;
      }
      list.push(c);
    }
    return out;
  }
  return unavailable();
}

/** The tiles a corridor of corridorKm around the line touches. */
export function corridorTiles(points: LatLon[], corridorKm: number): Tile[] {
  const out = new Map<string, Tile>();
  const dLat = corridorKm / 110.574;
  for (const p of sampleAlong(points, Math.max(0.5, corridorKm / 2))) {
    const dLon = corridorKm / (111.32 * Math.max(0.05, Math.cos((p.lat * Math.PI) / 180)));
    const sw = tileOf(p.lat - dLat, p.lon - dLon);
    const ne = tileOf(p.lat + dLat, p.lon + dLon);
    for (let la = sw.lat; la <= ne.lat + 1e-9; la += TILE_DEG) {
      for (let lo = sw.lon; lo <= ne.lon + 1e-9; lo += TILE_DEG) {
        const t = { lat: round(la, 2), lon: round(lo, 2) };
        out.set(tileId(t), t);
      }
    }
  }
  return [...out.values()];
}

/** Distance (km) from p to the line and how far along the line its nearest point is. */
function nearestOnLine(p: LatLon, line: LatLon[], cum: number[], segs: number[]): { off: number; along: number } {
  let best = { off: Infinity, along: 0 };
  const kx = 111.32 * Math.cos((p.lat * Math.PI) / 180);
  const ky = 110.574;
  for (const i of segs) {
    const a = line[i];
    const b = line[i + 1];
    const ax = (a.lon - p.lon) * kx;
    const ay = (a.lat - p.lat) * ky;
    const bx = (b.lon - p.lon) * kx;
    const by = (b.lat - p.lat) * ky;
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 > 0 ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / len2)) : 0;
    const off = Math.hypot(ax + t * dx, ay + t * dy);
    if (off < best.off) best = { off, along: cum[i] + t * (cum[i + 1] - cum[i]) };
  }
  return best;
}

/** Socket types (OSM socket:<type>, and OCM's mapped to them) that are DC fast charging. */
const DC_SOCKETS = new Set(["type2_combo", "type1_combo", "ccs", "chademo", "tesla_supercharger", "tesla_supercharger_ccs", "nacs", "j3400"]);

/**
 * dc_only: 40 kW or more, any DC socket, or neither power nor sockets tagged (a DC network's site mapped with a name
 * only is kept; the car decides). A station with only AC sockets, or a known power under 40 kW and no DC socket, goes.
 */
export function dcCandidate(c: Pick<Charger, "kw" | "plugs">): boolean {
  if (c.kw !== null && c.kw >= 40) return true;
  if (c.plugs.some((p) => DC_SOCKETS.has(p.type))) return true;
  return c.kw === null && c.plugs.length === 0;
}

/** Open Charge Map's connection title as an OSM socket type, or null for ones the car can't use or doesn't list. */
export function ocmSocket(title: unknown): string | null {
  const t = typeof title === "string" ? title.toLowerCase() : "";
  if (t.includes("ccs") && t.includes("type 2")) return "type2_combo";
  if (t.includes("ccs") || t.includes("combo")) return "type1_combo";
  if (t.includes("chademo")) return "chademo";
  if (t.includes("nacs") || t.includes("j3400") || t.includes("tesla")) return "nacs";
  if (t.includes("type 2") || t.includes("mennekes")) return "type2";
  if (t.includes("j1772") || t.includes("type 1")) return "type1";
  return null;
}

/** An Open Charge Map /v3/poi site (compact=false) as a gateway charger ("ocm/<id>"), or null. */
export function ocmCharger(p: any): Charger | null {
  const a = p?.AddressInfo;
  const lat = Number(a?.Latitude);
  const lon = Number(a?.Longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(Number(p?.ID))) return null;
  const byType = new Map<string, { type: string; count: number | null; kw: number | null }>();
  for (const c of Array.isArray(p.Connections) ? p.Connections : []) {
    const type = ocmSocket(c?.ConnectionType?.Title);
    if (!type) continue;
    const kw = Number(c?.PowerKW);
    const q = Number(c?.Quantity);
    const prev = byType.get(type);
    const k = Number.isFinite(kw) && kw > 0 && kw < 2000 ? round(kw, 1) : null;
    byType.set(type, {
      type,
      count: (prev?.count ?? 0) + (Number.isFinite(q) && q > 0 ? q : 1),
      kw: prev?.kw != null && (k === null || prev.kw > k) ? prev.kw : k,
    });
  }
  const plugs = [...byType.values()].sort((x, y) => (y.kw ?? 0) - (x.kw ?? 0) || x.type.localeCompare(y.type));
  const kws = plugs.map((x) => x.kw).filter((x): x is number => x !== null);
  const op = typeof p.OperatorInfo?.Title === "string" && !p.OperatorInfo.Title.startsWith("(Unknown") ? p.OperatorInfo.Title : null;
  const points = Number(p.NumberOfPoints);
  return {
    id: `ocm/${Number(p.ID)}`,
    name: typeof a.Title === "string" && a.Title ? a.Title : op,
    operator: op,
    network: null,
    lat: round(lat, 6),
    lon: round(lon, 6),
    kw: kws.length ? Math.max(...kws) : null,
    plugs,
    capacity: Number.isFinite(points) && points > 0 ? points : null,
    fee: null,
    hours: null,
  };
}

/**
 * Open Charge Map's DC sites within [corridorKm] of the line, when OPEN_CHARGE_MAP_KEY is set: one polyline query
 * (the line thinned to ~300 points, precision 5, as OCM reads it), cached a day. Never throws: state "off" (no key),
 * "failed" or the number of sites.
 */
async function ocmAlong(env: Env, ctx: ExecutionContext, points: LatLon[], km: number, corridorKm: number, deadline: Deadline):
    Promise<{ list: Charger[] | null; state: number | "off" | "failed" }> {
  const key = env.OPEN_CHARGE_MAP_KEY?.trim();
  if (!key) return { list: null, state: "off" };
  try {
    const line = sampleAlong(points, Math.max(1, km / 300));
    const url = `${(env.OCM_URL?.trim() || DEFAULTS.OCM_URL).replace(/\/+$/, "")}/v3/poi?output=json&compact=false&verbose=false` +
      `&maxresults=1000&levelid=3&distanceunit=KM&distance=${round(corridorKm, 1)}&polyline=${encodeURIComponent(encodePolyline(line, 5))}`;
    const ttl = n(env.CHARGERS_CACHE_SECONDS, 24 * 3600);
    const cacheKey = cacheUrl(env, `chargers/ocm/v1/${(await sha256(url)).slice(0, 40)}`);
    const hit = ttl > 0 ? await caches.default.match(cacheKey) : undefined;
    if (hit) {
      const list = (await hit.json()) as Charger[];
      return { list, state: list.length };
    }
    const res = await upstream(url, { headers: { "X-API-Key": key }, timeoutMs: Math.min(15_000, deadline.left() - 1000), deadline });
    if (!res.ok) return { list: null, state: "failed" };
    const data = (await res.json().catch(() => null)) as unknown;
    if (!Array.isArray(data)) return { list: null, state: "failed" };
    const list = data.map(ocmCharger).filter((c): c is Charger => c !== null);
    if (ttl > 0) {
      ctx.waitUntil(caches.default.put(cacheKey, new Response(JSON.stringify(list), {
        headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${ttl}` },
      })).catch(() => {}));
    }
    return { list, state: list.length };
  } catch {
    return { list: null, state: "failed" };
  }
}

async function chargersAlong(env: Env, ctx: ExecutionContext, body: Record<string, unknown>, deadline: Deadline) {
  if (typeof body.polyline !== "string" || body.polyline.length < 4 || body.polyline.length > 200_000) bad("Give the route as polyline (precision 6).");
  let points: LatLon[];
  try {
    points = decodePolyline(body.polyline as string);
  } catch {
    return bad("That polyline can't be read (precision 6 expected).");
  }
  if (points.length < 2 || points.some((p) => Math.abs(p.lat) > 90 || Math.abs(p.lon) > 180)) bad("That polyline can't be read (precision 6 expected).");
  const corridor = body.corridor_km === undefined ? 5 : Number(body.corridor_km);
  if (!Number.isFinite(corridor) || corridor < 0.5 || corridor > 25) bad("corridor_km is 0.5 to 25.");
  const minKw = body.min_kw === undefined || body.min_kw === null ? null : Number(body.min_kw);
  if (minKw !== null && (!Number.isFinite(minKw) || minKw < 0 || minKw > 1000)) bad("min_kw is 0 to 1000.");
  if (body.dc_only !== undefined && typeof body.dc_only !== "boolean") bad("dc_only is true or false.");
  const dcOnly = body.dc_only === true;

  // Bound the work before any sampling: a crafted line zig-zagging across the globe would otherwise make millions of points.
  const tooLong = () => new HttpError(413, "That route is too long for one charger search. Ask for it in parts.", { code: "too_long" });
  if (points.length > MAX_POLYLINE_POINTS) throw tooLong();
  const cum = cumulativeKm(points);
  if (cum[cum.length - 1] > MAX_CORRIDOR_ROUTE_KM) throw tooLong();
  const tiles = corridorTiles(points, corridor);
  if (tiles.length > MAX_CHARGER_TILES) throw tooLong();

  // Open Charge Map (when configured) at the same time as Overpass
  const ocmPromise = ocmAlong(env, ctx, points, cum[cum.length - 1], corridor, deadline);
  // Per tile from the cache; the rest in Overpass queries of up to 16 tiles, while time lasts.
  const ttl = n(env.CHARGERS_CACHE_SECONDS, 24 * 3600);
  const byTile = new Map<string, Charger[]>();
  const missing: Tile[] = [];
  await Promise.all(
    tiles.map(async (t) => {
      const hit = ttl > 0 ? await caches.default.match(cacheUrl(env, keys.chargerTile(t))) : undefined;
      if (hit) byTile.set(tileId(t), (await hit.json()) as Charger[]);
      else missing.push(t);
    }),
  );
  let partial = false;
  let failure: unknown = null;
  for (let i = 0; i < missing.length; i += 16) {
    let got: Map<string, Charger[]>;
    try {
      got = await overpassTiles(env, missing.slice(i, i + 16), deadline);
    } catch (e) {
      // keep what earlier batches and the cache found
      partial = true;
      failure = e;
      break;
    }
    for (const [id, list] of got) {
      byTile.set(id, list);
      const t = missing.find((m) => tileId(m) === id)!;
      if (ttl > 0) {
        ctx.waitUntil(
          caches.default
            .put(cacheUrl(env, keys.chargerTile(t)), new Response(JSON.stringify(list), {
              headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${ttl}` },
            }))
            .catch(() => {}),
        );
      }
    }
  }
  const ocm = await ocmPromise;
  const osmTiles = byTile.size;
  // nothing from Overpass at all: OCM's sites alone are still an answer (partial), else the failure
  if (partial && byTile.size === 0 && !ocm.list?.length) throw failure;
  if (ocm.list?.length) {
    const osmAll = [...byTile.values()].flat();
    for (const o of ocm.list) {
      const twin = osmAll.find((c) => haversineKm(c, o) * 1000 <= 60);
      if (twin) {
        // the same site: OSM kept, OCM fills what it lacks
        if (twin.kw === null) twin.kw = o.kw;
        if (!twin.plugs.length) twin.plugs = o.plugs;
        if (!twin.operator) twin.operator = o.operator;
        continue;
      }
      const id = tileId(tileOf(o.lat, o.lon));
      if (!byTile.has(id)) byTile.set(id, []);
      byTile.get(id)!.push(o);
    }
  }

  // Segments of the route by tile, so each charger is checked only against the road near it (the decoded points,
  // not a resampled chord, so winding roads measure true).
  const segsByTile = new Map<string, number[]>();
  for (let i = 0; i < points.length - 1; i++) {
    for (const t of corridorTiles([points[i], points[i + 1]], corridor)) {
      const id = tileId(t);
      if (!segsByTile.has(id)) segsByTile.set(id, []);
      segsByTile.get(id)!.push(i);
    }
  }
  const found: (Charger & { km_from_start: number; off_route_km: number })[] = [];
  const seen = new Set<string>();
  for (const list of byTile.values()) {
    for (const c of list) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      if (minKw !== null && (c.kw === null || c.kw < minKw)) continue;
      if (dcOnly && !dcCandidate(c)) continue;
      const segs = segsByTile.get(tileId(tileOf(c.lat, c.lon)));
      if (!segs) continue;
      const { off, along } = nearestOnLine(c, points, cum, segs);
      if (off <= corridor) found.push({ ...c, km_from_start: round(along, 2), off_route_km: round(off, 2) });
    }
  }
  found.sort((a, b) => a.km_from_start - b.km_from_start);
  return {
    data: {
      corridor_km: corridor, min_kw: minKw, dc_only: dcOnly, count: found.length, truncated: found.length > MAX_CHARGERS, partial,
      chargers: found.slice(0, MAX_CHARGERS),
      sources: { osm: partial ? (osmTiles ? "partial" : "failed") : "ok", ocm: ocm.state },
      attribution: ocm.list?.length ? `${ATTRIBUTION}; Open Charge Map (CC BY 4.0)` : ATTRIBUTION,
    },
    hit: missing.length === 0,
    ttl: partial ? 0 : Math.min(ttl, 3600),
  };
}

// ── Weather (Open-Meteo) ─────────────────────────────────────────

/** An Open-Meteo URL; with OPEN_METEO_KEY the paid API (the key only ever goes to *.open-meteo.com). */
function meteoUrl(env: Env, path: string, params: Record<string, string>): string {
  const key = env.OPEN_METEO_KEY?.trim();
  const root = base(env.OPEN_METEO_URL, key ? DEFAULTS.OPEN_METEO_PAID_URL : DEFAULTS.OPEN_METEO_URL);
  const host = hostOf(root);
  const q = new URLSearchParams(params);
  if (key && (host === "open-meteo.com" || host.endsWith(".open-meteo.com"))) q.set("apikey", key);
  return `${root}${path}?${q}`;
}

async function weather(env: Env, ctx: ExecutionContext, p: LatLon, units: "metric" | "imperial", deadline: Deadline) {
  const ttl = n(env.WEATHER_CACHE_SECONDS, 900);
  return cached(env, ctx, keys.weather(p, units), ttl, async () => {
    if (!(await meteoBudget(env))) {
      throw new HttpError(429, "The weather service has reached today's limit for all cars. It resets at midnight UTC.",
        { code: "rate_limited", reason: "meteo_daily" }, { "Retry-After": dayInfo(Date.now()).retry });
    }
    const res = await upstream(meteoUrl(env, "/v1/forecast", {
      latitude: fix(p.lat, 2),
      longitude: fix(p.lon, 2),
      current: "temperature_2m,apparent_temperature,wind_speed_10m,wind_direction_10m,wind_gusts_10m,precipitation,weather_code,is_day",
      hourly: "temperature_2m,wind_speed_10m,wind_direction_10m,wind_gusts_10m,precipitation_probability,precipitation,weather_code",
      forecast_hours: "12",
      timezone: "auto",
      temperature_unit: units === "imperial" ? "fahrenheit" : "celsius",
      wind_speed_unit: units === "imperial" ? "mph" : "kmh",
      precipitation_unit: units === "imperial" ? "inch" : "mm",
    }), { timeoutMs: 10_000, deadline });
    if (!res.ok) unavailable();
    const d = (await res.json().catch(unavailable)) as Record<string, any>;
    const c = d.current ?? {};
    const h = d.hourly ?? {};
    return {
      units: { temp: units === "imperial" ? "F" : "C", wind: units === "imperial" ? "mph" : "km/h", precip: units === "imperial" ? "in" : "mm" },
      timezone: d.timezone ?? null,
      elevation_m: d.elevation ?? null,
      current: {
        time: c.time ?? null,
        temp: c.temperature_2m ?? null,
        feels: c.apparent_temperature ?? null,
        wind: c.wind_speed_10m ?? null,
        wind_dir: c.wind_direction_10m ?? null,
        gust: c.wind_gusts_10m ?? null,
        precip: c.precipitation ?? null,
        code: c.weather_code ?? null,
        is_day: c.is_day === undefined ? null : c.is_day === 1,
      },
      hourly: {
        time: h.time ?? [],
        temp: h.temperature_2m ?? [],
        wind: h.wind_speed_10m ?? [],
        wind_dir: h.wind_direction_10m ?? [],
        gust: h.wind_gusts_10m ?? [],
        precip_prob: h.precipitation_probability ?? [],
        precip: h.precipitation ?? [],
        code: h.weather_code ?? [],
      },
      attribution: "Weather data by Open-Meteo.com",
    };
  });
}

// ── Tiles ────────────────────────────────────────────────────────

const OFM_ATTRIBUTION = `<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> <a href="https://www.openmaptiles.org/" target="_blank">© OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>`;

/** Where our own tile archive is, or null (OWN_TILES "false", or routing on the public FOSSGIS host). */
function ownArchive(env: Env, ctx: ExecutionContext): ArchiveDeps | null {
  if ((env.OWN_TILES ?? "auto") === "false") return null;
  const root = base(env.ROUTING_URL, DEFAULTS.ROUTING_URL);
  if (!hostOf(root) || hostOf(root) === PUBLIC_ROUTING_HOST) return null;
  const { "Content-Type": _drop, ...key } = routingHeaders(env, root);
  return {
    url: `${root}${ARCHIVE_PATH}`,
    headers: { "User-Agent": USER_AGENT, ...key },
    cacheKey: (k) => cacheUrl(env, k),
    ctx,
  };
}

/** "auto": our style goes first only while the archive answers (checked at most once a minute while it doesn't). */
async function ownTilesUp(env: Env, d: ArchiveDeps | null): Promise<boolean> {
  if (!d) return false;
  if (env.OWN_TILES === "true") return true;
  return (await archiveHeader({ ...d, timeoutMs: 3000 })) !== null;
}

const siteRoot = (env: Env) => base(env.SITE_URL, "https://hardware.oceanlive.org");
const ownTilesUrl = (env: Env) => `${siteRoot(env)}/api/maps/tiles/v1/{z}/{x}/{y}.mvt`;
/** The style's content hash: in its URL (?v=) and in style_versions, so Nova refetches a changed style. */
const ownStyleVersion = (env: Env, name: StyleName) => styleVersion(name, ownTilesUrl(env));
const styleUrl = (env: Env, name: StyleName) => `${siteRoot(env)}/api/maps/styles/${name}.json?v=${ownStyleVersion(env, name)}`;

/**
 * Where our archive has tiles (tiles-region.geojson): Canada, the USA (with Alaska and Hawaii), Puerto Rico, Mexico.
 * Elsewhere our map would be empty above the lowest zooms (tiles are 204), so cars there keep OpenFreeMap's worldwide
 * map. Unknown country (no cf, e.g. local tests) counts as inside.
 */
const OWN_TILES_COUNTRIES = new Set(["CA", "US", "MX", "PR"]);
const inOwnRegion = (req: Request) => {
  const c = (req as Request & { cf?: { country?: unknown } }).cf?.country;
  return typeof c !== "string" || OWN_TILES_COUNTRIES.has(c.toUpperCase());
};

async function tilesInfo(req: Request, env: Env, ctx: ExecutionContext): Promise<{ data: Record<string, unknown>; ttl: number }> {
  const root = base(env.TILES_URL, DEFAULTS.TILES_URL);
  const ofm = { liberty: `${root}/styles/liberty`, bright: `${root}/styles/bright`, positron: `${root}/styles/positron` };
  const offline = { max_tiles: 3000, max_mb: 50, max_parallel: 4, user_started: true, user_agent: USER_AGENT };
  const d = ownArchive(env, ctx);
  const here = inOwnRegion(req);
  if (here && (await ownTilesUp(env, d))) {
    const dark = styleUrl(env, "oceanlive-dark");
    return {
      ttl: 3600,
      data: {
        // Ocean Live's own style and tiles, named by their own keys: Nova from this version on picks
        // "oceanlive-dark" first. style_url and the OpenFreeMap keys stay as they were, so Nova builds from before
        // (OpenFreeMap credit line, no fallback) keep loading OpenFreeMap.
        style_url: ofm.liberty,
        styles: { "oceanlive-dark": dark, "oceanlive-light": styleUrl(env, "oceanlive-light"), ...ofm },
        style_versions: { "oceanlive-dark": ownStyleVersion(env, "oceanlive-dark"), "oceanlive-light": ownStyleVersion(env, "oceanlive-light") },
        // OpenFreeMap stays as the fallback (loaded straight from its CDN, never through this server).
        fallback_style_url: ofm.liberty,
        own_tiles: { tilejson: `${siteRoot(env)}/api/maps/tiles/v1.json`, tiles: `${siteRoot(env)}/api/maps/tiles/v1/{z}/{x}/{y}.mvt`, maxzoom: 15 },
        direct: false,
        attribution: TILES_ATTRIBUTION,
        fallback_attribution: OFM_ATTRIBUTION,
        offline,
      },
    };
  }
  return {
    // short while our own tiles are expected but not answering, so the list flips soon after they appear; an hour
    // outside our region (a car may drive into it)
    ttl: !d ? 86_400 : here ? 300 : 3600,
    data: {
      style_url: ofm.liberty,
      styles: ofm,
      // OpenFreeMap's terms don't allow re-serving its data, so the car loads tiles straight from its CDN.
      direct: true,
      attribution: OFM_ATTRIBUTION,
      offline,
    },
  };
}

const PUBLIC_HEADERS = { "Access-Control-Allow-Origin": "*", "X-Content-Type-Options": "nosniff" };

/** Our own tiles, TileJSON and styles. Public, per-network limited. Returns null for any other path. */
async function ownTilesRoute(req: Request, env: Env, ctx: ExecutionContext, path: string, now: number): Promise<Response | null> {
  const tile = parseTilePath(path);
  const style = /^\/api\/maps\/styles\/([a-z-]+)\.json$/.exec(path)?.[1];
  const isTileJson = path === "/api/maps/tiles/v1.json";
  if (!tile && !style && !isTileJson && !path.startsWith("/api/maps/tiles/v1/")) return null;
  if (req.method !== "GET" && req.method !== "HEAD") return json({ error: "Use GET." }, 405, { Allow: "GET, HEAD" });
  if (style !== undefined && !(STYLE_NAMES as readonly string[]).includes(style)) return json({ error: "Not found." }, 404);
  if (!tile && !style && !isTileJson) return json({ error: "Not found." }, 404);
  const d = ownArchive(env, ctx);
  // 503, not 404: MapLibre draws a 404 tile as empty (no error), so a car still on a cached copy of our style would
  // show a blank map; errors make Nova switch to OpenFreeMap.
  if (!d) return json({ error: "Our own map tiles aren't set up here.", code: "no_own_tiles" }, 503, { "Retry-After": "3600" });
  // tiles count against the network's limit only when the edge cache misses (readTile's onMiss): no D1 write per hit
  const limit = async () => checkNetwork(env, await netHash(req), "tiles", now);
  if (!tile) await limit();
  const tilesBase = `${siteRoot(env)}/api/maps/tiles/v1`;
  const body = (b: BodyInit | null) => (req.method === "HEAD" ? null : b);
  try {
    if (style) {
      const s = oceanLiveStyle(style as StyleName, ownTilesUrl(env));
      const v = ownStyleVersion(env, style as StyleName);
      return new Response(body(JSON.stringify(s)), {
        headers: {
          ...PUBLIC_HEADERS,
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "public, max-age=86400",
          ETag: `"${v}"`,
          "X-Style-Version": v,
        },
      });
    }
    if (isTileJson) {
      const tj = await tileJson(d, tilesBase, TILES_ATTRIBUTION);
      return new Response(body(JSON.stringify(tj)), {
        headers: { ...PUBLIC_HEADERS, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "public, max-age=3600" },
      });
    }
    const t = await readTile(d, tile!.z, tile!.x, tile!.y, limit);
    const headers = { ...PUBLIC_HEADERS, "Cache-Control": `public, max-age=${TILE_CLIENT_TTL}`, "X-Cache": t.hit ? "hit" : "miss" };
    if (t.status === 204) return new Response(null, { status: 204, headers });
    return new Response(body(t.data), { headers: { ...headers, "Content-Type": "application/x-protobuf" } });
  } catch (e) {
    if (e instanceof ArchiveError) {
      return json({ error: "The map tiles didn't load. Try again in a minute.", code: "tiles_unavailable" }, e.status === 503 ? 503 : 502, { "Retry-After": "60" });
    }
    throw e;
  }
}

async function tilesProxy(env: Env, ctx: ExecutionContext, rest: string): Promise<Response> {
  if (!/^[A-Za-z0-9._\-/]{1,200}$/.test(rest) || rest.includes("..")) return json({ error: "Not found." }, 404);
  const target = `${base(env.TILES_URL, DEFAULTS.TILES_URL)}/${rest}`;
  const cache = caches.default;
  const key = new Request(cacheUrl(env, `tiles/${rest}`));
  const hit = await cache.match(key);
  if (hit) return hit;
  let up: Response;
  try {
    up = await fetch(target, { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(15_000) });
  } catch {
    return json({ error: "The map service didn't answer. Try again in a minute.", code: "upstream" }, 502);
  }
  if (!up.ok) return new Response(null, { status: up.status === 404 ? 404 : 502 });
  const res = new Response(up.body, {
    headers: {
      "Content-Type": up.headers.get("Content-Type") ?? "application/octet-stream",
      ...(up.headers.get("Content-Encoding") ? { "Content-Encoding": up.headers.get("Content-Encoding")! } : {}),
      "Cache-Control": "public, max-age=604800",
    },
  });
  ctx.waitUntil(cache.put(key, res.clone()).catch(() => {}));
  return res;
}

// ── Router ───────────────────────────────────────────────────────

async function readBody(req: Request, max: number): Promise<Record<string, unknown>> {
  if (!(req.headers.get("Content-Type") ?? "").toLowerCase().startsWith("application/json")) {
    throw new HttpError(415, "Send JSON.", { code: "bad_request" });
  }
  const raw = await req.text();
  if (raw.length > max) throw new HttpError(413, "That's too big.", { code: "too_big" });
  try {
    const v = JSON.parse(raw);
    if (v && typeof v === "object" && !Array.isArray(v)) return v;
  } catch {
    // fall through
  }
  return bad("The body isn't valid JSON.");
}

const ROUTES: Record<string, { method: "GET" | "POST"; kind: Kind }> = {
  "/api/maps/route": { method: "POST", kind: "route" },
  "/api/maps/geocode": { method: "GET", kind: "geocode" },
  "/api/maps/reverse": { method: "GET", kind: "reverse" },
  "/api/maps/chargers-along": { method: "POST", kind: "chargers" },
  "/api/maps/weather": { method: "GET", kind: "weather" },
};

const answer = (data: unknown, hit: boolean, ttl: number) =>
  json(data, 200, { "Cache-Control": ttl > 0 ? `private, max-age=${Math.floor(ttl)}` : "no-store", "X-Cache": hit ? "hit" : "miss" });

/** Sign-in, the MAPS_ACCOUNTS list and the limits for one request; returns the account id. */
async function admit(req: Request, env: Env, ctx: ExecutionContext, kind: Kind, now: number): Promise<{ account: string; accountKey: string }> {
  const net = await netHash(req);
  await checkNetwork(env, net, kind, now);
  const account = await carAccount(req, env, ctx, net, now);
  if (!allowed(env, account)) {
    throw new HttpError(403, "Maps aren't turned on for this Ocean Live account yet.", { code: "not_enabled" });
  }
  await checkAccount(env, account, net, kind, now);
  return { account, accountKey: await accountHash(account) };
}

export async function handle(req: Request, env: Env, ctx: ExecutionContext, path: string, now: number): Promise<Response> {
  if (env.MAPS !== "true") return json({ error: "Not found." }, 404);
  // Only on our own host: on workers.dev the edge cache stores nothing, so every call would go upstream.
  if (hostOf(req.url) !== hostOf(base(env.SITE_URL, "https://hardware.oceanlive.org"))) return json({ error: "Not found." }, 404);
  try {
    if (path === "/api/maps/tiles" || path === "/api/maps/tiles/style") {
      if (req.method !== "GET" && req.method !== "HEAD") return json({ error: "Use GET." }, 405, { Allow: "GET, HEAD" });
      const info = await tilesInfo(req, env, ctx);
      return json(info.data, 200, { "Cache-Control": `public, max-age=${info.ttl}` });
    }
    const own = await ownTilesRoute(req, env, ctx, path, now);
    if (own) return own;
    if (path.startsWith("/api/maps/tiles/")) {
      if (req.method !== "GET" && req.method !== "HEAD") return json({ error: "Use GET." }, 405, { Allow: "GET, HEAD" });
      if (env.TILES_PROXY !== "true") {
        return json({ error: "Load map tiles straight from the style in GET /api/maps/tiles.", code: "not_proxied" }, 404);
      }
      await admit(req, env, ctx, "tiles", now);
      return await tilesProxy(env, ctx, path.slice("/api/maps/tiles/".length));
    }
    const r = ROUTES[path];
    if (!r) return json({ error: "Not found." }, 404);
    if (req.method !== r.method) return json({ error: `Use ${r.method}.` }, 405, { Allow: r.method });

    const { accountKey } = await admit(req, env, ctx, r.kind, now);
    const deadline = new Deadline(n(env.MAPS_DEADLINE_MS, 25_000));
    const url = new URL(req.url);

    switch (path) {
      case "/api/maps/route": {
        // a {query} destination is a place search too: it counts against the search cap
        const countSearch = () => enforce(env, [kindCheck(env, accountKey, "geocode", now)], now);
        const got = await route(env, ctx, await readBody(req, 16 * 1024), deadline, countSearch);
        return answer(got.data, got.hit, got.ttl);
      }
      case "/api/maps/geocode": {
        const q = (url.searchParams.get("q") ?? "").trim();
        if (q.length < 2 || q.length > 200) bad("Give the search as q= (2 to 200 characters).");
        const nearRaw = url.searchParams.get("near");
        let near: LatLon | null = null;
        if (nearRaw) {
          const [lat, lon] = nearRaw.split(",");
          near = latLon({ lat, lon }, "near");
        }
        const limitRaw = url.searchParams.get("limit");
        const limit = limitRaw === null ? 5 : Math.min(5, Math.max(1, Math.floor(Number(limitRaw)) || 5));
        const lang = locale(url.searchParams.get("lang"));
        const got = await geocode(env, ctx, req, q, near, limit, lang, accountKey, now);
        return answer(got.data, got.hit, got.ttl);
      }
      case "/api/maps/reverse": {
        const p = pointParam(url, "lat", "lon", "the point");
        const got = await reverse(env, ctx, p, locale(url.searchParams.get("lang")), deadline);
        return answer(got.data, got.hit, got.ttl);
      }
      case "/api/maps/chargers-along": {
        const got = await chargersAlong(env, ctx, await readBody(req, 256 * 1024), deadline);
        return answer(got.data, got.hit, got.ttl);
      }
      case "/api/maps/weather": {
        const p = pointParam(url, "lat", "lon", "the point");
        const u = url.searchParams.get("units") ?? "metric";
        if (u !== "metric" && u !== "imperial") bad('units is "metric" or "imperial".');
        const got = await weather(env, ctx, p, u as "metric" | "imperial", deadline);
        return answer(got.data, got.hit, got.ttl);
      }
    }
    return json({ error: "Not found." }, 404);
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message, ...e.extra }, e.status, e.headers);
    throw e;
  }
}
