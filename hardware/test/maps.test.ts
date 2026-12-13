import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import worker from "../src/index";
import {
  USER_AGENT,
  cacheUrl,
  charger,
  corridorTiles,
  decodePolyline,
  encodePolyline,
  keys,
  laneIndications,
  network,
  parseKw,
  routingHeaders,
  traceChunks,
  type LatLon,
} from "../src/maps";

const SITE = "https://hardware.oceanlive.org";
const GOOD = "good-session-token-0123456789";

/** The ask Worker as the ACCOUNTS binding: GOOD (and tokens starting "car-") are signed in. */
let accountCalls: string[] = [];
let accountsDown = false;
const accounts = {
  fetch: async (input: RequestInfo | URL) => {
    const req = input as Request;
    const auth = req.headers.get("Authorization") ?? "";
    accountCalls.push(`${new URL(req.url).pathname} ${auth}`);
    if (accountsDown) return new Response("oops", { status: 500 });
    const token = auth.replace("Bearer ", "");
    if (token === GOOD) return Response.json({ id: "acct-1", email: "x@example.com", name: null });
    if (token.startsWith("car-")) return Response.json({ id: `acct-${token}` });
    return Response.json({ error: "signin_required" }, { status: 401 });
  },
} as unknown as Fetcher;

const testEnv = (extra: Partial<Env> = {}): Env => ({
  ...env,
  MAPS: "true",
  MAPS_ACCOUNTS: "*",
  ACCOUNTS: accounts,
  // the tests mock the public server; production points ROUTING_URL at our own (wrangler.jsonc)
  ROUTING_URL: "https://valhalla1.openstreetmap.de",
  ROUTING_MIN_INTERVAL_MS: "0",
  GEOCODE_MIN_INTERVAL_MS: "0",
  OVERPASS_MIN_INTERVAL_MS: "0",
  ...extra,
});

/** Every upstream call the gateway made. */
let calls: { url: URL; method: string; headers: Headers; body: string }[] = [];
let handlers: Record<string, (url: URL, body: string) => Response | Promise<Response>> = {};

async function call(path: string, opts: { body?: unknown; token?: string | null; env?: Partial<Env>; ip?: string; method?: string; site?: string } = {}) {
  const headers = new Headers({ "CF-Connecting-IP": opts.ip ?? "198.51.100.7" });
  if (opts.token !== null) headers.set("Authorization", `Bearer ${opts.token ?? GOOD}`);
  if (opts.body !== undefined) headers.set("Content-Type", "application/json");
  const ctx = createExecutionContext();
  const res = await worker.fetch(
    new Request(`${opts.site ?? SITE}${path}`, {
      method: opts.method ?? (opts.body !== undefined ? "POST" : "GET"),
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    }),
    testEnv(opts.env),
    ctx,
  );
  await waitOnExecutionContext(ctx);
  const type = res.headers.get("Content-Type") ?? "";
  return { status: res.status, headers: res.headers, body: type.includes("json") ? ((await res.json()) as any) : await res.text() };
}

beforeEach(async () => {
  accountCalls = [];
  accountsDown = false;
  calls = [];
  handlers = {};
  await env.DB.prepare("DELETE FROM counters").run();
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const req = input instanceof Request ? input : new Request(String(input), init);
    const url = new URL(req.url);
    const body = init?.body !== undefined ? String(init.body) : await req.text();
    calls.push({ url, method: init?.method ?? req.method, headers: new Headers(init?.headers ?? req.headers), body });
    const h = handlers[url.hostname];
    if (!h) throw new Error(`unexpected fetch ${url}`);
    return h(url, body);
  });
});
afterEach(() => vi.restoreAllMocks());

// ── Fakes ────────────────────────────────────────────────────────

/** A straight east-west line at lat, from lon0 to lon1, one point every 0.01 degrees. */
function line(lat: number, lon0: number, lon1: number): LatLon[] {
  const pts: LatLon[] = [];
  for (let lon = lon0; lon <= lon1 + 1e-9; lon += 0.01) pts.push({ lat, lon: Math.round(lon * 1e6) / 1e6 });
  return pts;
}

function valhallaRoute(points: LatLon[], units: "kilometers" | "miles") {
  const f = units === "miles" ? 1 / 1.609344 : 1;
  return {
    trip: {
      status: 0,
      units,
      summary: { length: 6.8 * f, time: 540 },
      legs: [
        {
          shape: encodePolyline(points),
          maneuvers: [
            { type: 1, instruction: "Drive east on Unter den Linden.", verbal_pre_transition_instruction: "Drive east on Unter den Linden.",
              verbal_post_transition_instruction: "Continue for 2 kilometers.", street_names: ["Unter den Linden"], length: 2 * f, time: 150, begin_shape_index: 0 },
            { type: 10, instruction: "Turn right onto A 100.", verbal_transition_alert_instruction: "Turn right onto A 100.",
              verbal_pre_transition_instruction: "Turn right onto A 100.", street_names: ["A 100"], length: 3 * f, time: 200, begin_shape_index: 3,
              lanes: [{ directions: 2 }, { directions: 2 | 64, valid: 64, active: 64 }, { directions: 64, valid: 64 }],
              sign: { exit_number_elements: [{ text: "12" }], exit_toward_elements: [{ text: "Dresden" }, { text: "Leipzig" }] } },
            { type: 26, instruction: "Enter the roundabout and take the 2nd exit.", roundabout_exit_count: 2, length: 1.8 * f, time: 190, begin_shape_index: 6 },
            { type: 4, instruction: "You have arrived at your destination.", length: 0, time: 0, begin_shape_index: points.length - 1 },
          ],
        },
      ],
    },
  };
}

function okValhalla(points: LatLon[]) {
  return async (url: URL, body: string) => {
    const req = JSON.parse(body);
    if (url.pathname === "/route") return Response.json(valhallaRoute(points, req.units));
    if (url.pathname === "/trace_attributes") {
      return Response.json({ edges: [
        { speed_limit: 50, length: 1 }, { speed_limit: 50, length: 1 }, { speed_limit: 0, length: 0.5 },
        { speed_limit: 100, length: 2 }, { speed_limit: "unlimited", length: 2 },
      ] });
    }
    return new Response("no", { status: 404 });
  };
}

/** Open-Meteo: elevation = 30 + index; forecast with a few hours. */
function okMeteo(url: URL) {
  if (url.pathname === "/v1/elevation") {
    const n = (url.searchParams.get("latitude") ?? "").split(",").length;
    return Response.json({ elevation: Array.from({ length: n }, (_, i) => 30 + i + 0.4) });
  }
  return Response.json({
    timezone: "Europe/Berlin", elevation: 40,
    current: { time: "2026-12-13T10:00", temperature_2m: 3.1, apparent_temperature: -0.5, wind_speed_10m: 14, wind_direction_10m: 250,
      wind_gusts_10m: 30, precipitation: 0, weather_code: 3, is_day: 1 },
    hourly: { time: ["2026-12-13T10:00", "2026-12-13T11:00"], temperature_2m: [3.1, 3.6], wind_speed_10m: [14, 16], wind_direction_10m: [250, 260],
      wind_gusts_10m: [28, 33], precipitation_probability: [10, 20], precipitation: [0, 0.1], weather_code: [3, 61] },
  });
}

const upstreamCalls = () => calls.filter((c) => c.url.hostname !== "hardware.oceanlive.org");

// ── Pure helpers ─────────────────────────────────────────────────

describe("helpers", () => {
  it("encodes and decodes precision-6 polylines", () => {
    const pts = [{ lat: 52.520008, lon: 13.404954 }, { lat: 52.516275, lon: 13.377704 }, { lat: -33.8688, lon: 151.2093 }];
    expect(decodePolyline(encodePolyline(pts))).toEqual(pts);
    // the classic Google example at precision 5
    expect(decodePolyline("_p~iF~ps|U_ulLnnqC_mqNvxq`@", 5)).toEqual([
      { lat: 38.5, lon: -120.2 }, { lat: 40.7, lon: -120.95 }, { lat: 43.252, lon: -126.453 },
    ]);
    expect(() => decodePolyline("_p~iF~ps|U_", 6)).toThrow();
  });

  it("turns Valhalla lane bits into indications", () => {
    expect(laneIndications(2)).toEqual(["straight"]);
    expect(laneIndications(2 | 8)).toEqual(["straight", "left"]);
    expect(laneIndications(64 | 256)).toEqual(["right", "uturn"]);
  });

  it("reads charger power and plugs from OSM tags", () => {
    expect(parseKw("150 kW")).toBe(150);
    expect(parseKw("50kW;22 kW")).toBe(50);
    expect(parseKw("22000 W")).toBe(22);
    expect(parseKw("11000")).toBe(11);
    expect(parseKw("7,4 kW")).toBe(7.4);
    expect(parseKw("")).toBeNull();
    // volts and amps are not power; a bare number only counts as the whole value
    expect(parseKw("230 V")).toBeNull();
    expect(parseKw("3.7 kW; 16 A")).toBe(3.7);
    expect(parseKw("400 V; 125 A; 50 kW")).toBe(50);
    expect(parseKw("22")).toBe(22);
    expect(parseKw("22 and 11")).toBeNull();
    const c = charger({ type: "way", id: 5, center: { lat: 1, lon: 2 }, tags: {
      name: "Hub", operator: "Ionity", capacity: "6", "socket:type2_combo": "6", "socket:type2_combo:output": "350 kW",
      "socket:type2": "2", "socket:type2:output": "22 kW", "socket:chademo": "no",
    } });
    expect(c).toMatchObject({ id: "way/5", name: "Hub", operator: "Ionity", lat: 1, lon: 2, kw: 350, capacity: 6,
      plugs: [{ type: "type2_combo", count: 6, kw: 350 }, { type: "type2", count: 2, kw: 22 }] });
  });

  it("normalises cache keys: rounded coordinates, lower-case queries", () => {
    expect(keys.geocode("  Brandenburger   TOR ", { lat: 52.5163, lon: 13.3777 }, 5, "de-DE")).toBe(
      keys.geocode("brandenburger tor", { lat: 52.53, lon: 13.41 }, 5, "de-de"),
    );
    expect(keys.geocode("brandenburger tor", null, 5, "en")).toBe("geocode/v1/brandenburger%20tor/-/5/en");
    expect(keys.reverse({ lat: 52.516281, lon: 13.377695 }, "en")).toBe(keys.reverse({ lat: 52.51632, lon: 13.37772 }, "en"));
    expect(keys.weather({ lat: 52.5212, lon: 13.4049 }, "metric")).toBe("weather/v1/52.52,13.40/metric");
    expect(keys.weather({ lat: -0.001, lon: 0.001 }, "metric")).toBe("weather/v1/0.00,0.00/metric");
    const r = { from: { lat: 52.520011, lon: 13.40496 }, to: { lat: 48.1371, lon: 11.5754 }, via: [], units: "km", locale: "en-US", alternates: 0, speed: true };
    expect(keys.route(r)).toBe(keys.route({ ...r, from: { lat: 52.52003, lon: 13.40502 } }));
    expect(keys.route(r)).not.toBe(keys.route({ ...r, units: "mi" }));
    expect(keys.route(r)).toBe("route/v2/52.5200,13.4050/48.1371,11.5754/-/km/en-us/0/1/-");
    // heading in 15 degree buckets
    expect(keys.route({ ...r, heading: 92 })).toBe(keys.route({ ...r, heading: 88 }));
    expect(keys.route({ ...r, heading: 92 })).not.toBe(keys.route(r));
    expect(keys.route({ ...r, heading: 359 })).toBe(keys.route({ ...r, heading: 0 }));
    expect(keys.chargerTile({ lat: 52.5, lon: 13.25 })).toBe("chargers/v1/52.50,13.25");
    expect(cacheUrl(testEnv(), "x/y")).toBe("https://hardware.oceanlive.org/__maps-cache/x/y");
  });

  it("groups IPv6 addresses by /64", () => {
    expect(network("2001:db8:1:2:3:4:5:6")).toBe("2001:db8:1:2::/64");
    expect(network("2001:db8:1:2::9")).toBe("2001:db8:1:2::/64");
    expect(network("203.0.113.9")).toBe("203.0.113.9");
    expect(network("::ffff:203.0.113.9")).toBe("203.0.113.9");
  });

  it("splits long lines into pieces /trace_attributes accepts, sharing the joint point", () => {
    const long = line(45, 0, 6); // ~472 km, 601 points
    const pieces = traceChunks(long);
    expect(pieces.length).toBe(3);
    expect(pieces[0][0]).toBe(0);
    expect(pieces.at(-1)![1]).toBe(long.length - 1);
    for (let i = 1; i < pieces.length; i++) expect(pieces[i][0]).toBe(pieces[i - 1][1]);
    expect(traceChunks(long, 10_000, 100).every(([a, b]) => b - a + 1 <= 100)).toBe(true);
    expect(traceChunks(line(45, 0, 0.1))).toEqual([[0, 10]]);
  });

  it("sends X-Routing-Key only to our own routing host", () => {
    const e = testEnv({ ROUTING_KEY: "k" });
    expect(routingHeaders(e, "https://valhalla1.openstreetmap.de")["X-Routing-Key"]).toBeUndefined();
    expect(routingHeaders(e, "https://routing.example.org")["X-Routing-Key"]).toBe("k");
    const pinned = testEnv({ ROUTING_KEY: "k", ROUTING_KEY_HOST: "routing.example.org" });
    expect(routingHeaders(pinned, "https://routing.example.org")["X-Routing-Key"]).toBe("k");
    expect(routingHeaders(pinned, "https://elsewhere.example.org")["X-Routing-Key"]).toBeUndefined();
  });

  it("finds the tiles a corridor touches", () => {
    const tiles = corridorTiles(line(52.6, 13.3, 13.4), 5);
    expect(tiles).toContainEqual({ lat: 52.5, lon: 13.25 });
    expect(tiles).toContainEqual({ lat: 52.5, lon: 13 });
    expect(tiles).not.toContainEqual({ lat: 52.5, lon: 13.5 });
    expect(tiles.every((t) => t.lat === 52.5 || t.lat === 52.75)).toBe(true);
  });
});

// ── Auth ─────────────────────────────────────────────────────────

describe("car auth", () => {
  it("needs an Ocean Live session (401 with a plain message)", async () => {
    for (const token of [null, "short", "has spaces in it 1234567890"]) {
      const r = await call("/api/maps/weather?lat=1&lon=1", { token });
      expect(r.status).toBe(401);
      expect(r.body).toMatchObject({ code: "signin_required", error: "Sign in to Ocean Live in Nova to use maps." });
    }
    expect(accountCalls).toEqual([]);
    expect(upstreamCalls()).toEqual([]);
  });

  it("asks the account server with the same bearer token, and caches the answer", async () => {
    const bad = "bad-token-abcdefghijklmnop";
    expect((await call("/api/maps/weather?lat=1&lon=1", { token: bad })).status).toBe(401);
    expect((await call("/api/maps/weather?lat=1&lon=1", { token: bad })).status).toBe(401);
    expect(accountCalls).toEqual([`/account Bearer ${bad}`]);

    handlers["api.open-meteo.com"] = okMeteo;
    const token = "car-auth-cache-0000000001";
    expect((await call("/api/maps/weather?lat=10.1&lon=10.1", { token })).status).toBe(200);
    expect((await call("/api/maps/weather?lat=10.1&lon=10.1", { token })).status).toBe(200);
    expect(accountCalls.filter((c) => c.includes(token))).toHaveLength(1);
  });

  it("says so when the account server is down (503), without caching that", async () => {
    accountsDown = true;
    const token = "car-down-00000000000000001";
    const r = await call("/api/maps/weather?lat=1&lon=1", { token });
    expect(r.status).toBe(503);
    expect(r.body.code).toBe("auth_unavailable");
    accountsDown = false;
    handlers["api.open-meteo.com"] = okMeteo;
    expect((await call("/api/maps/weather?lat=11.1&lon=11.1", { token })).status).toBe(200);
  });

  it("is off unless MAPS is \"true\"", async () => {
    expect((await call("/api/maps/weather?lat=1&lon=1", { env: { MAPS: "false" } })).status).toBe(404);
    expect((await call("/api/maps/weather?lat=1&lon=1", { env: { MAPS: undefined } })).status).toBe(404);
    // the shipped config turns maps on (our own routing server is live), with routing on our own host
    expect((env as unknown as Env).MAPS).toBe("true");
    expect((env as unknown as Env).ROUTING_URL).toBe("https://routing.oceanlive.org");
  });

  it("answers only on SITE_URL's host (not workers.dev, where the edge cache stores nothing)", async () => {
    const r = await call("/api/maps/weather?lat=1&lon=1", { site: "https://ocean-live-hardware.example.workers.dev" });
    expect(r.status).toBe(404);
    expect(accountCalls).toEqual([]);
  });

  it("lets only the cars' accounts in (MAPS_ACCOUNTS), not every Ocean Live account", async () => {
    handlers["api.open-meteo.com"] = okMeteo;
    const off = await call("/api/maps/weather?lat=1&lon=1", { env: { MAPS_ACCOUNTS: undefined } });
    expect(off.status).toBe(403);
    expect(off.body.code).toBe("not_enabled");
    const e = { MAPS_ACCOUNTS: "acct-x, acct-1" };
    expect((await call("/api/maps/weather?lat=1&lon=1", { env: e })).status).toBe(200);
    expect((await call("/api/maps/weather?lat=1&lon=1", { env: e, token: "car-stranger-0000000001" })).status).toBe(403);
  });

  it("limits failed sign-ins per network before asking the account server again", async () => {
    for (let i = 0; i < 25; i++) {
      const r = await call("/api/maps/weather?lat=1&lon=1", { token: `random-token-${String(i).padStart(10, "0")}` });
      expect(r.status).toBe(i < 20 ? 401 : 429);
      if (i >= 20) expect(r.body.reason).toBe("signin_failures");
    }
    expect(accountCalls).toHaveLength(20);
    // another network is not affected
    expect((await call("/api/maps/weather?lat=1&lon=1", { token: "random-token-other00001", ip: "203.0.113.77" })).status).toBe(401);
  });

  it("counts requests per network before sign-in, so floods without a session are capped too", async () => {
    const e = { MAPS_IP_PER_MINUTE: "3" };
    for (let i = 0; i < 3; i++) expect((await call("/api/maps/weather?lat=1&lon=1", { token: null, env: e })).status).toBe(401);
    const r = await call("/api/maps/weather?lat=1&lon=1", { token: null, env: e });
    expect(r.status).toBe(429);
    expect(r.body.reason).toBe("network");
  });

  it("checks methods and unknown paths", async () => {
    expect((await call("/api/maps/route")).status).toBe(405);
    expect((await call("/api/maps/nope")).status).toBe(404);
  });
});

// ── Limits ───────────────────────────────────────────────────────

describe("limits", () => {
  beforeEach(() => {
    handlers["api.open-meteo.com"] = okMeteo;
  });

  it("caps requests per car per minute (429, Retry-After)", async () => {
    const e = { MAPS_PER_MINUTE: "2" };
    expect((await call("/api/maps/weather?lat=20&lon=20", { env: e })).status).toBe(200);
    expect((await call("/api/maps/weather?lat=20&lon=20", { env: e })).status).toBe(200);
    const r = await call("/api/maps/weather?lat=20&lon=20", { env: e });
    expect(r.status).toBe(429);
    expect(r.body).toMatchObject({ code: "rate_limited", reason: "per_minute", error: "Too many map requests from this car. Wait a minute and try again." });
    expect(r.headers.get("Retry-After")).toBe("60");
    // another car is not affected
    expect((await call("/api/maps/weather?lat=20&lon=20", { env: e, token: "car-other-000000000000001" })).status).toBe(200);
  });

  it("caps each kind per car per day, and all requests per day", async () => {
    let r = await call("/api/maps/weather?lat=21&lon=21", { env: { MAPS_WEATHER_DAILY: "1" } });
    expect(r.status).toBe(200);
    r = await call("/api/maps/weather?lat=21&lon=21", { env: { MAPS_WEATHER_DAILY: "1" } });
    expect(r.status).toBe(429);
    expect(r.body.reason).toBe("daily_weather");
    expect(r.body.error).toContain("today's weather requests");
    expect(Number(r.headers.get("Retry-After"))).toBeGreaterThan(0);

    r = await call("/api/maps/weather?lat=21&lon=21", { env: { MAPS_DAILY: "2" } });
    expect(r.status).toBe(429);
    expect(r.body.reason).toBe("daily_limit");
  });

  it("caps requests per network, across cars, and for all cars together", async () => {
    const e = { MAPS_IP_PER_MINUTE: "2" };
    expect((await call("/api/maps/weather?lat=22&lon=22", { env: e, token: "car-net-a-00000000000001" })).status).toBe(200);
    expect((await call("/api/maps/weather?lat=22&lon=22", { env: e, token: "car-net-b-00000000000001" })).status).toBe(200);
    const r = await call("/api/maps/weather?lat=22&lon=22", { env: e, token: "car-net-c-00000000000001" });
    expect(r.status).toBe(429);
    expect(r.body.reason).toBe("network");
    expect((await call("/api/maps/weather?lat=22&lon=22", { env: e, token: "car-net-c-00000000000001", ip: "203.0.113.50" })).status).toBe(200);

    const g = await call("/api/maps/weather?lat=22&lon=22", { env: { MAPS_GLOBAL_DAILY: "3" }, ip: "203.0.113.51" });
    expect(g.status).toBe(429);
    expect(g.body.reason).toBe("global");
  });

  it("doesn't let refused requests use up the shared daily cap", async () => {
    const e = { MAPS_PER_MINUTE: "1" };
    for (let i = 0; i < 10; i++) await call("/api/maps/weather?lat=23&lon=23", { env: e });
    const day = new Date().toISOString().slice(0, 10);
    const all = await env.DB.prepare("SELECT count FROM counters WHERE key = ?1").bind(`maps:d:all:${day}`).first<{ count: number }>();
    expect(all?.count).toBe(1);
    // and the refused car's own minute counter stops at its cap
    const mins = await env.DB.prepare("SELECT count FROM counters WHERE key LIKE 'maps:m:a:%'").all<{ count: number }>();
    expect(mins.results.map((r) => r.count)).toEqual([1]);
  });
});

// ── Route ────────────────────────────────────────────────────────

describe("POST /api/maps/route", () => {
  it("asks Valhalla once and returns a compact route with lanes, voice lines, speed limits and elevation", async () => {
    const pts = line(52.52, 13.4, 13.5);
    handlers["valhalla1.openstreetmap.de"] = okValhalla(pts);
    handlers["api.open-meteo.com"] = okMeteo;
    const body = { from: { lat: 52.52, lon: 13.4 }, to: { lat: 52.52, lon: 13.5 }, costing: "auto", units: "km", locale: "de-DE" };
    const r = await call("/api/maps/route", { body });
    expect(r.status).toBe(200);
    expect(r.headers.get("X-Cache")).toBe("miss");

    const route = calls.find((c) => c.url.pathname === "/route")!;
    expect(route.url.origin).toBe("https://valhalla1.openstreetmap.de");
    expect(route.headers.get("User-Agent")).toBe(USER_AGENT);
    expect(route.headers.get("X-Routing-Key")).toBeNull();
    expect(JSON.parse(route.body)).toMatchObject({
      locations: [{ lat: 52.52, lon: 13.4, type: "break" }, { lat: 52.52, lon: 13.5, type: "break" }],
      costing: "auto", units: "kilometers", language: "de-DE", turn_lanes: true, directions_type: "instructions",
    });

    const b = r.body;
    expect(decodePolyline(b.polyline)).toEqual(pts);
    expect(b).toMatchObject({ units: "km", km: 6.8, distance: 6.8, min: 9, destination: null, alternates: [], attribution: "© OpenStreetMap contributors" });
    expect(b.maneuvers).toHaveLength(4);
    expect(b.maneuvers[0]).toMatchObject({ type: "start", street: "Unter den Linden", km_from_start: 0, km: 2,
      verbal_pre: "Drive east on Unter den Linden.", verbal_post: "Continue for 2 kilometers." });
    expect(b.maneuvers[1]).toMatchObject({
      type: "right", instruction: "Turn right onto A 100.", km_from_start: 2, verbal_alert: "Turn right onto A 100.",
      lanes: [
        { indications: ["straight"], valid: false, active: false, valid_indication: null, active_indication: null },
        { indications: ["straight", "right"], valid: true, active: true, valid_indication: "right", active_indication: "right" },
        { indications: ["right"], valid: true, active: false, valid_indication: "right", active_indication: null },
      ],
      exit: { number: "12", toward: "Dresden / Leipzig" },
    });
    expect(b.maneuvers[2]).toMatchObject({ type: "roundabout_enter", roundabout_exit: 2, km_from_start: 5 });
    expect(b.maneuvers[3]).toMatchObject({ type: "destination", km_from_start: 6.8 });
    expect(b.speed_limits_partial).toBe(false);
    expect(r.headers.get("Cache-Control")).toBe("private, max-age=900");
    expect(b.speed_limits).toEqual([
      { km_from_start: 0, kmh: 50 }, { km_from_start: 2, kmh: null }, { km_from_start: 2.5, kmh: 100 }, { km_from_start: 4.5, kmh: "none" },
    ]);
    const trace = JSON.parse(calls.find((c) => c.url.pathname === "/trace_attributes")!.body);
    expect(trace).toMatchObject({ encoded_polyline: b.polyline, shape_match: "edge_walk" });
    // ~6.8 km line: a point every km plus the end
    expect(b.elevation.step_km).toBe(1);
    expect(b.elevation.m).toHaveLength(8);
    expect(b.elevation.m[0]).toBe(30);

    // the same trip from a few metres away: from the cache, no upstream calls
    const before = upstreamCalls().length;
    const again = await call("/api/maps/route", { body: { ...body, from: { lat: 52.520004, lon: 13.400003 } } });
    expect(again.headers.get("X-Cache")).toBe("hit");
    expect(again.body.polyline).toBe(b.polyline);
    expect(upstreamCalls().length).toBe(before);
  });

  it("converts miles to km_from_start, sends X-Routing-Key to our own server, skips speed limits when off", async () => {
    const pts = line(48.1, 11.5, 11.6);
    handlers["routing.example.org"] = okValhalla(pts);
    handlers["api.open-meteo.com"] = okMeteo;
    const r = await call("/api/maps/route", {
      body: { from: { lat: 48.1, lon: 11.5 }, to: { lat: 48.1, lon: 11.6 }, units: "mi", alternates: 1 },
      env: { ROUTING_URL: "https://routing.example.org/", ROUTING_KEY: "k-123", ROUTING_MIN_INTERVAL_MS: undefined, MAPS_SPEED_LIMITS: "false" },
    });
    expect(r.status).toBe(200);
    const route = calls.find((c) => c.url.pathname === "/route")!;
    expect(route.url.href).toBe("https://routing.example.org/route");
    expect(route.headers.get("X-Routing-Key")).toBe("k-123");
    expect(JSON.parse(route.body)).toMatchObject({ units: "miles", alternates: 1 });
    expect(calls.some((c) => c.url.pathname === "/trace_attributes")).toBe(false);
    expect(r.body).toMatchObject({ units: "mi", km: 6.8, speed_limits: null });
    expect(r.body.distance).toBeCloseTo(6.8 / 1.609344, 1);
    expect(r.body.maneuvers[1].km_from_start).toBeCloseTo(2, 3);
    expect(r.body.maneuvers[2].km_from_start).toBeCloseTo(5, 3);
  });

  it("finds a destination by name first (Nominatim, near the start)", async () => {
    const pts = line(50.1, 8.6, 8.7);
    handlers["valhalla1.openstreetmap.de"] = okValhalla(pts);
    handlers["api.open-meteo.com"] = okMeteo;
    handlers["nominatim.openstreetmap.org"] = () =>
      Response.json([{ lat: "50.1", lon: "8.7", name: "Römer", display_name: "Römer, Frankfurt", category: "tourism", type: "attraction",
        address: { city: "Frankfurt am Main", country_code: "de" } }]);
    const r = await call("/api/maps/route", { body: { from: { lat: 50.1, lon: 8.6 }, to: { query: "Römer Frankfurt" } } });
    expect(r.status).toBe(200);
    expect(r.body.destination).toMatchObject({ name: "Römer", lat: 50.1, lon: 8.7, label: "Frankfurt am Main, DE" });
    const search = calls.find((c) => c.url.hostname === "nominatim.openstreetmap.org")!;
    expect(search.url.searchParams.get("q")).toBe("römer frankfurt");
    expect(search.url.searchParams.get("limit")).toBe("1");
    expect(JSON.parse(calls.find((c) => c.url.pathname === "/route")!.body).locations[1]).toMatchObject({ lat: 50.1, lon: 8.7 });

    handlers["nominatim.openstreetmap.org"] = () => Response.json([]);
    const none = await call("/api/maps/route", { body: { from: { lat: 50.1, lon: 8.6 }, to: { query: "nowhere at all xyz" } } });
    expect(none.status).toBe(404);
    expect(none.body.error).toBe("Couldn't find that place.");
  });

  it("says when there is no route (422) and when Valhalla is down (502)", async () => {
    handlers["valhalla1.openstreetmap.de"] = () => Response.json({ error_code: 442, error: "No path could be found for input" }, { status: 400 });
    const r = await call("/api/maps/route", { body: { from: { lat: 40, lon: -30 }, to: { lat: 41, lon: -31 } } });
    expect(r.status).toBe(422);
    expect(r.body).toMatchObject({ code: "no_route", error: "No route found between those places." });
    handlers["valhalla1.openstreetmap.de"] = () => Response.json({ error_code: 154, error: "Path distance exceeds the max distance limit" }, { status: 400 });
    const lim = await call("/api/maps/route", { body: { from: { lat: 40.2, lon: -30 }, to: { lat: 41, lon: -31 } } });
    expect(lim.status).toBe(400);
    expect(lim.body).toMatchObject({ code: "route_rejected", error_code: 154 });
    handlers["valhalla1.openstreetmap.de"] = () => new Response("bad gateway", { status: 502 });
    const d = await call("/api/maps/route", { body: { from: { lat: 40.5, lon: -30 }, to: { lat: 41, lon: -31 } } });
    expect(d.status).toBe(502);
    expect(d.body.code).toBe("upstream");
  });

  it("refuses bad bodies with plain messages", async () => {
    const bads = [
      { from: { lat: 95, lon: 0 }, to: { lat: 1, lon: 1 } },
      { from: { lat: 1, lon: 1 } },
      { from: { lat: 1, lon: 1 }, to: { lat: 1, lon: 2 }, units: "furlongs" },
      { from: { lat: 1, lon: 1 }, to: { lat: 1, lon: 2 }, costing: "bicycle" },
      { from: { lat: 1, lon: 1 }, to: { lat: 1, lon: 2 }, via: new Array(6).fill({ lat: 1, lon: 1 }) },
      { from: { lat: 1, lon: 1 }, to: { lat: 1, lon: 2 }, alternates: 3 },
    ];
    for (const body of bads) {
      const r = await call("/api/maps/route", { body });
      expect(r.status).toBe(400);
      expect(typeof r.body.error).toBe("string");
    }
    expect(upstreamCalls()).toEqual([]);
  });

  it("sends via points as stops (break) and joins the legs into one polyline and one maneuver list", async () => {
    const a = line(45, 7, 7.05);
    const b = line(45, 7.05, 7.1);
    const leg = (pts: LatLon[]) => ({
      shape: encodePolyline(pts),
      summary: { length: 1, time: 60 },
      maneuvers: [
        { type: 1, instruction: "Go", length: 1, time: 60, begin_shape_index: 0 },
        { type: 5, instruction: "Arrive", length: 0, time: 0, begin_shape_index: pts.length - 1 },
      ],
    });
    handlers["valhalla1.openstreetmap.de"] = (url) =>
      url.pathname === "/route" ? Response.json({ trip: { summary: { length: 2, time: 120 }, legs: [leg(a), leg(b)] } }) : Response.json({ edges: [] });
    handlers["api.open-meteo.com"] = okMeteo;
    const r = await call("/api/maps/route", { body: { from: { lat: 45, lon: 7 }, via: [{ lat: 45, lon: 7.05 }], to: { lat: 45, lon: 7.1 } } });
    expect(r.status).toBe(200);
    expect(JSON.parse(calls.find((c) => c.url.pathname === "/route")!.body).locations.map((l: any) => l.type)).toEqual(["break", "break", "break"]);
    expect(decodePolyline(r.body.polyline)).toEqual([...a, ...b.slice(1)]);
    expect(r.body.maneuvers.map((m: any) => [m.type, m.leg, m.shape_index, m.km_from_start])).toEqual([
      ["start", 0, 0, 0], ["waypoint_right", 0, 5, 1], ["start", 1, 5, 1], ["destination_right", 1, 10, 2],
    ]);
    expect(r.body.legs).toEqual([{ km: 1, min: 1 }, { km: 1, min: 1 }]);
  });

  it("sends the car's heading and the same rounded points the cache key uses", async () => {
    const pts = line(47, 8, 8.1);
    handlers["valhalla1.openstreetmap.de"] = okValhalla(pts);
    handlers["api.open-meteo.com"] = okMeteo;
    const r = await call("/api/maps/route", { body: { from: { lat: 47.000049, lon: 8.000051 }, to: { lat: 47.0123456, lon: 8.1 }, heading: 93 } });
    expect(r.status).toBe(200);
    const sent = JSON.parse(calls.find((c) => c.url.pathname === "/route")!.body);
    expect(sent.locations[0]).toEqual({ lat: 47, lon: 8.0001, type: "break", heading: 90, heading_tolerance: 45 });
    expect(sent.locations[1]).toMatchObject({ lat: 47.0123, lon: 8.1 });
    expect((await call("/api/maps/route", { body: { from: { lat: 47, lon: 8 }, to: { lat: 47, lon: 8.1 }, heading: 400 } })).status).toBe(400);
  });

  it("gets speed limits for long routes in pieces, and marks a route missing some as partial (cached briefly)", async () => {
    const pts = line(45, 0, 6); // ~472 km: 3 pieces
    let traces = 0;
    handlers["valhalla1.openstreetmap.de"] = (url, body) => {
      if (url.pathname === "/route") return Response.json(valhallaRoute(pts, JSON.parse(body).units));
      traces++;
      const piece = decodePolyline(JSON.parse(body).encoded_polyline);
      if (traces === 2) return Response.json({ error_code: 154, error: "Path distance exceeds the max distance limit" }, { status: 400 });
      const km = piece.slice(1).reduce((s, p, i) => s + Math.hypot(p.lon - piece[i].lon, p.lat - piece[i].lat) * 78.8, 0);
      return Response.json({ edges: [{ speed_limit: traces === 1 ? 100 : 120, length: km }] });
    };
    handlers["api.open-meteo.com"] = okMeteo;
    const r = await call("/api/maps/route", { body: { from: { lat: 45, lon: 0 }, to: { lat: 45, lon: 6 } } });
    expect(r.status).toBe(200);
    expect(traces).toBe(3);
    expect(r.body.speed_limits_partial).toBe(true);
    expect(r.body.speed_limits.map((s: any) => s.kmh)).toEqual([100, null, 120]);
    expect(r.body.speed_limits[1].km_from_start).toBeGreaterThan(150);
    expect(r.body.speed_limits[2].km_from_start).toBeGreaterThan(300);
    expect(r.headers.get("Cache-Control")).toBe("private, max-age=60");
  });

  it("caches a route briefly when elevation is missing (Open-Meteo's daily budget used up)", async () => {
    const pts = line(46, 8, 8.1);
    handlers["valhalla1.openstreetmap.de"] = okValhalla(pts);
    const r = await call("/api/maps/route", { body: { from: { lat: 46, lon: 8 }, to: { lat: 46, lon: 8.1 } }, env: { MAPS_METEO_DAILY: "0" } });
    expect(r.status).toBe(200);
    expect(r.body.elevation).toBeNull();
    expect(r.headers.get("Cache-Control")).toBe("private, max-age=60");
    expect(calls.some((c) => c.url.hostname === "api.open-meteo.com")).toBe(false);
  });

  it("counts a {query} destination against the search cap", async () => {
    handlers["nominatim.openstreetmap.org"] = () => Response.json([]);
    const r = await call("/api/maps/route", { body: { from: { lat: 50.1, lon: 8.6 }, to: { query: "somewhere" } }, env: { MAPS_GEOCODE_DAILY: "0" } });
    expect(r.status).toBe(429);
    expect(r.body.reason).toBe("daily_geocode");
    expect(upstreamCalls()).toEqual([]);
  });
});

// ── Geocode ──────────────────────────────────────────────────────

describe("geocode and reverse", () => {
  const berlin = [
    { lat: "52.5162746", lon: "13.3777041", name: "Brandenburger Tor", display_name: "Brandenburger Tor, Pariser Platz, Mitte, Berlin, Deutschland",
      category: "tourism", type: "attraction", address: { road: "Pariser Platz", city: "Berlin", country_code: "de" } },
  ];

  it("searches Nominatim politely and caches by normalised query", async () => {
    handlers["nominatim.openstreetmap.org"] = () => Response.json(berlin);
    const r = await call("/api/maps/geocode?q=Brandenburger%20Tor&near=52.52,13.40&lang=de");
    expect(r.status).toBe(200);
    expect(r.body.results).toEqual([
      { name: "Brandenburger Tor", label: "Pariser Platz, Berlin, DE", lat: 52.516275, lon: 13.377704, category: "tourism", type: "attraction", km: 2.4 },
    ]);
    const c = calls[0];
    expect(c.url.pathname).toBe("/search");
    expect(c.headers.get("User-Agent")).toBe(USER_AGENT);
    expect(Object.fromEntries(c.url.searchParams)).toMatchObject({
      q: "brandenburger tor", format: "jsonv2", limit: "5", "accept-language": "de", viewbox: "12.4,53.5,14.4,51.5", bounded: "0",
    });
    const again = await call("/api/maps/geocode?q=%20BRANDENBURGER%20%20tor%20&near=52.53,13.41&lang=de");
    expect(again.headers.get("X-Cache")).toBe("hit");
    expect(calls).toHaveLength(1);

    expect((await call("/api/maps/geocode?q=x")).status).toBe(400);
    expect((await call("/api/maps/geocode?q=abc&near=200,1")).status).toBe(400);
  });

  it("reverse-geocodes a point", async () => {
    handlers["nominatim.openstreetmap.org"] = () =>
      Response.json({ lat: "52.5", lon: "13.4", display_name: "12, Unter den Linden, Berlin", category: "building", type: "yes",
        address: { house_number: "12", road: "Unter den Linden", city: "Berlin", postcode: "10117", country_code: "de" } });
    const r = await call("/api/maps/reverse?lat=52.500012&lon=13.400034");
    expect(r.status).toBe(200);
    expect(r.body.result).toMatchObject({ name: "12 Unter den Linden", road: "Unter den Linden", house_number: "12", city: "Berlin", postcode: "10117", country_code: "DE" });
    expect(calls[0].url.searchParams.get("lat")).toBe("52.5000");
    expect(calls[0].url.searchParams.get("zoom")).toBe("18");
    expect((await call("/api/maps/reverse?lat=52.5&lon=")).status).toBe(400);
  });

  it("keeps to 1 request per second on the public Nominatim (a shared gate)", async () => {
    handlers["nominatim.openstreetmap.org"] = () => Response.json([]);
    const e = { GEOCODE_MIN_INTERVAL_MS: "300" };
    await call("/api/maps/geocode?q=gate%20one", { env: e });
    const t0 = Date.now();
    await call("/api/maps/geocode?q=gate%20two", { env: e });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(250);
    expect(calls).toHaveLength(2);

    // can't wait that long: 503 busy
    const busy = await call("/api/maps/geocode?q=gate%20three", { env: { GEOCODE_MIN_INTERVAL_MS: "5000", GATE_MAX_WAIT_MS: "100" } });
    expect(busy.status).toBe(503);
    expect(busy.body.code).toBe("busy");
    expect(busy.headers.get("Retry-After")).toBe("5");

    // and never waits past the request's deadline, whatever GATE_MAX_WAIT_MS says
    const slow = { GEOCODE_MIN_INTERVAL_MS: "60000", GATE_MAX_WAIT_MS: "60000", MAPS_DEADLINE_MS: "1500" };
    expect((await call("/api/maps/geocode?q=gate%20four", { env: slow })).status).toBe(200);
    const t1 = Date.now();
    const late = await call("/api/maps/geocode?q=gate%20five", { env: slow });
    expect(late.status).toBe(503);
    expect(Date.now() - t1).toBeLessThan(1500);
  });

  it("counts address lookups on their own, smaller daily cap", async () => {
    handlers["nominatim.openstreetmap.org"] = () => Response.json({ error: "Unable to geocode" });
    const e = { MAPS_REVERSE_DAILY: "1" };
    expect((await call("/api/maps/reverse?lat=1&lon=1", { env: e })).status).toBe(200);
    const r = await call("/api/maps/reverse?lat=1&lon=1", { env: e });
    expect(r.status).toBe(429);
    expect(r.body.reason).toBe("daily_reverse");
  });
});

// ── Chargers ─────────────────────────────────────────────────────

describe("POST /api/maps/chargers-along", () => {
  // A route along lat 53.1 from lon 9.1 to 9.4 (~20 km).
  const route = line(53.1, 9.1, 9.4);
  const el = (id: number, lat: number, lon: number, tags: Record<string, string>) => ({ type: "node", id, lat, lon, tags: { amenity: "charging_station", ...tags } });
  const elements = [
    el(1, 53.1, 9.3, { name: "Fast", operator: "EnBW", "socket:type2_combo": "4", "socket:type2_combo:output": "300 kW" }), // on the line, 13.4 km in
    el(2, 53.13, 9.15, { name: "Slow", "socket:type2": "2", "socket:type2:output": "11 kW" }), // ~3.3 km off
    el(3, 53.2, 9.2, { name: "Too far" }), // ~11 km off
    el(4, 53.1, 9.12, { name: "Unknown power" }),
  ];

  it("queries Overpass per tile, filters by distance to the line, sorts along the route and caches tiles", async () => {
    handlers["overpass-api.de"] = () => Response.json({ elements });
    const r = await call("/api/maps/chargers-along", { body: { polyline: encodePolyline(route), corridor_km: 5 } });
    expect(r.status).toBe(200);
    expect(r.body.chargers.map((c: any) => c.name)).toEqual(["Unknown power", "Slow", "Fast"]);
    expect(r.body).toMatchObject({ count: 3, truncated: false, partial: false });
    const fast = r.body.chargers[2];
    expect(fast).toMatchObject({ id: "node/1", operator: "EnBW", kw: 300, off_route_km: 0, plugs: [{ type: "type2_combo", count: 4, kw: 300 }] });
    expect(fast.km_from_start).toBeCloseTo(13.4, 0);
    expect(r.body.chargers[1].off_route_km).toBeCloseTo(3.3, 0);

    const q = new URLSearchParams(calls[0].body).get("data")!;
    expect(calls).toHaveLength(1);
    expect(calls[0].headers.get("User-Agent")).toBe(USER_AGENT);
    expect(q).toMatch(/^\[out:json\]\[timeout:\d+\];\(/);
    expect(q).toContain('nwr["amenity"="charging_station"](53,9,53.25,9.25);');

    // min_kw keeps only known power at or above it; tiles come from the cache
    const fastOnly = await call("/api/maps/chargers-along", { body: { polyline: encodePolyline(route), min_kw: 50 } });
    expect(fastOnly.body.chargers.map((c: any) => c.name)).toEqual(["Fast"]);
    expect(fastOnly.headers.get("X-Cache")).toBe("hit");
    expect(calls).toHaveLength(1);
  });

  it("tries the next Overpass server when one is busy, and fails plainly when all are", async () => {
    const other = line(54.1, 10.1, 10.2);
    handlers["overpass-api.de"] = () => new Response("rate limited", { status: 429 });
    handlers["overpass.private.coffee"] = () => Response.json({ elements: [el(9, 54.1, 10.15, { name: "Backup" })] });
    const r = await call("/api/maps/chargers-along", { body: { polyline: encodePolyline(other) } });
    expect(r.status).toBe(200);
    expect(r.body.chargers.map((c: any) => c.name)).toEqual(["Backup"]);
    expect(calls.map((c) => c.url.hostname)).toEqual(["overpass-api.de", "overpass.private.coffee"]);

    handlers["overpass.private.coffee"] = () => Response.json({ elements: [], remark: "runtime error: Query timed out" });
    const down = await call("/api/maps/chargers-along", { body: { polyline: encodePolyline(line(55.1, 11.1, 11.2)) } });
    expect(down.status).toBe(502);
  });

  it("keeps a station mapped as an area when its centre falls in another batch's tile", async () => {
    const long = line(57.1, 9.1, 13.3); // ~250 km: 18 tiles, two Overpass batches
    let queries = 0;
    handlers["overpass-api.de"] = (_url, body) => {
      queries++;
      const q = new URLSearchParams(body).get("data")!;
      const inThis = q.includes("(57,13,57.25,13.25);");
      // the way's centre is in tile 57,13 but only the batch WITHOUT that tile returns it
      return Response.json({ elements: inThis ? [] : [{ type: "way", id: 77, center: { lat: 57.1, lon: 13.1 }, tags: { amenity: "charging_station", name: "Area hub" } }] });
    };
    const r = await call("/api/maps/chargers-along", { body: { polyline: encodePolyline(long) } });
    expect(r.status).toBe(200);
    expect(queries).toBe(2);
    expect(r.body.chargers.map((c: any) => c.id)).toEqual(["way/77"]);
  });

  it("returns what it found with partial: true when a later Overpass batch fails", async () => {
    const long = line(51.1, 5.1, 9.3);
    let queries = 0;
    handlers["overpass-api.de"] = () => {
      queries++;
      return queries === 1 ? Response.json({ elements: [] }) : new Response("busy", { status: 504 });
    };
    handlers["overpass.private.coffee"] = () => new Response("busy", { status: 504 });
    const r = await call("/api/maps/chargers-along", { body: { polyline: encodePolyline(long) } });
    expect(r.status).toBe(200);
    expect(r.body.partial).toBe(true);
    expect(r.headers.get("Cache-Control")).toBe("no-store");
  });

  it("refuses crafted or oversized lines before doing any work (413)", async () => {
    // zig-zag between (0,0) and (0,170): thousands of km per segment
    const zig = Array.from({ length: 2000 }, (_, i) => ({ lat: 0, lon: i % 2 ? 170 : 0 }));
    const t0 = Date.now();
    const z = await call("/api/maps/chargers-along", { body: { polyline: encodePolyline(zig) } });
    expect(z.status).toBe(413);
    expect(Date.now() - t0).toBeLessThan(2000);
    // ~640 km at a 25 km corridor is more than 48 tiles
    const wide = await call("/api/maps/chargers-along", { body: { polyline: encodePolyline(line(50, 0, 9)), corridor_km: 25 } });
    expect(wide.status).toBe(413);
    expect(upstreamCalls()).toEqual([]);
  });

  it("refuses bad polylines and corridors", async () => {
    expect((await call("/api/maps/chargers-along", { body: { polyline: "!!!!" } })).status).toBe(400);
    expect((await call("/api/maps/chargers-along", { body: { polyline: encodePolyline(route), corridor_km: 100 } })).status).toBe(400);
    expect((await call("/api/maps/chargers-along", { body: {} })).status).toBe(400);
    // a very long route in one go
    const long = await call("/api/maps/chargers-along", { body: { polyline: encodePolyline([{ lat: 40, lon: -5 }, { lat: 60, lon: 25 }]), corridor_km: 25 } });
    expect(long.status).toBe(413);
    expect(upstreamCalls()).toEqual([]);
  });
});

// ── Weather ──────────────────────────────────────────────────────

describe("GET /api/maps/weather", () => {
  it("returns current + hourly from Open-Meteo, cached per ~1 km", async () => {
    handlers["api.open-meteo.com"] = okMeteo;
    const r = await call("/api/maps/weather?lat=52.5212&lon=13.4049&units=imperial");
    expect(r.status).toBe(200);
    expect(r.headers.get("Cache-Control")).toBe("private, max-age=900");
    expect(r.body).toMatchObject({
      units: { temp: "F", wind: "mph" },
      current: { temp: 3.1, feels: -0.5, wind: 14, wind_dir: 250, gust: 30, code: 3, is_day: true },
      hourly: { temp: [3.1, 3.6], gust: [28, 33], precip_prob: [10, 20], code: [3, 61] },
    });
    const p = calls[0].url.searchParams;
    expect(calls[0].url.pathname).toBe("/v1/forecast");
    expect(p.get("latitude")).toBe("52.52");
    expect(p.get("temperature_unit")).toBe("fahrenheit");
    expect(p.get("wind_speed_unit")).toBe("mph");
    expect(p.get("forecast_hours")).toBe("12");
    const again = await call("/api/maps/weather?lat=52.5241&lon=13.4012&units=imperial");
    expect(again.headers.get("X-Cache")).toBe("hit");
    expect(calls).toHaveLength(1);
    expect((await call("/api/maps/weather?lat=52.5&lon=13.4&units=kelvin")).status).toBe(400);
  });

  it("keeps Open-Meteo under its daily budget for all cars, and sends a paid key only to open-meteo.com", async () => {
    handlers["api.open-meteo.com"] = okMeteo;
    const e = { MAPS_METEO_DAILY: "1" };
    expect((await call("/api/maps/weather?lat=30&lon=30", { env: e })).status).toBe(200);
    const r = await call("/api/maps/weather?lat=31&lon=31", { env: e, token: "car-meteo-000000000000001" });
    expect(r.status).toBe(429);
    expect(r.body.reason).toBe("meteo_daily");

    handlers["customer-api.open-meteo.com"] = okMeteo;
    expect((await call("/api/maps/weather?lat=32&lon=32", { env: { OPEN_METEO_KEY: "paid-1", OPEN_METEO_URL: undefined } })).status).toBe(200);
    const paid = calls.at(-1)!;
    expect(paid.url.hostname).toBe("customer-api.open-meteo.com");
    expect(paid.url.searchParams.get("apikey")).toBe("paid-1");
    handlers["weather.example.org"] = okMeteo;
    await call("/api/maps/weather?lat=33&lon=33", { env: { OPEN_METEO_KEY: "paid-1", OPEN_METEO_URL: "https://weather.example.org" } });
    expect(calls.at(-1)!.url.searchParams.get("apikey")).toBeNull();
  });
});

// ── Tiles ────────────────────────────────────────────────────────

describe("tiles", () => {
  it("gives the OpenFreeMap style for direct use, without sign-in", async () => {
    const r = await call("/api/maps/tiles", { token: null });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ style_url: "https://tiles.openfreemap.org/styles/liberty", direct: true, offline: { max_tiles: 3000, max_parallel: 4 } });
    expect(r.headers.get("Cache-Control")).toBe("public, max-age=86400");
  });

  it("doesn't proxy OpenFreeMap; proxies a self-hosted tile server only when TILES_PROXY is on", async () => {
    const off = await call("/api/maps/tiles/planet/20261201/1/1/1.pbf", { token: null });
    expect(off.status).toBe(404);
    expect(off.body.code).toBe("not_proxied");
    expect(upstreamCalls()).toEqual([]);

    handlers["tiles.example.org"] = () => new Response("PBF", { headers: { "Content-Type": "application/x-protobuf" } });
    const e = { TILES_PROXY: "true", TILES_URL: "https://tiles.example.org" };
    // signed-in cars only
    expect((await call("/api/maps/tiles/planet/1/2/3.pbf", { token: null, env: e })).status).toBe(401);
    const on = await call("/api/maps/tiles/planet/1/2/3.pbf", { env: e });
    expect(on.status).toBe(200);
    expect(on.body).toBe("PBF");
    expect(on.headers.get("Cache-Control")).toBe("public, max-age=604800");
    expect(calls[0].url.href).toBe("https://tiles.example.org/planet/1/2/3.pbf");
    expect((await call("/api/maps/tiles/../secret", { env: e })).status).toBe(404);
    const capped = await call("/api/maps/tiles/planet/1/2/4.pbf", { env: { ...e, MAPS_TILES_DAILY: "1" } });
    expect(capped.status).toBe(429);
    expect(capped.body.reason).toBe("daily_tiles");
  });
});
