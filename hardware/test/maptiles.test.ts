import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { zxyToTileId } from "pmtiles";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import worker from "../src/index";
import { DARK, LIGHT, oceanLiveStyle, scaleSize, styleVersion } from "../src/mapstyle";
import { cacheUrl } from "../src/maps";
import { resetArchiveMemory } from "../src/maptiles";
import { sha256 } from "../src/util";

const SITE = "https://hardware.oceanlive.org";
const ROUTING = "https://routing.example.org";
const KEY = "k".repeat(64);

// ── A small PMTiles v3 archive, built here ───────────────────────

function varint(out: number[], v: number) {
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80);
    v = Math.floor(v / 128);
  }
  out.push(v);
}

interface DirEntry { tileId: number; offset: number; length: number; runLength: number }

function directory(entries: DirEntry[]): Uint8Array {
  const out: number[] = [];
  varint(out, entries.length);
  let last = 0;
  for (const e of entries) { varint(out, e.tileId - last); last = e.tileId; }
  for (const e of entries) varint(out, e.runLength);
  for (const e of entries) varint(out, e.length);
  entries.forEach((e, i) => {
    const prev = entries[i - 1];
    varint(out, i > 0 && prev.offset + prev.length === e.offset ? 0 : e.offset + 1);
  });
  return new Uint8Array(out);
}

async function gzip(b: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());
}

const enc = new TextEncoder();
/** Uncompressed "tile" bytes: a recognisable payload per z/x/y (and archive version). */
const payload = (z: number, x: number, y: number, v: string) => enc.encode(`mvt ${v} ${z}/${x}/${y}`);

/** Root: z0 tile, NYC z10 tile, and a leaf directory holding one z15 tile. Tiles gzip-compressed, directories not. */
async function buildArchive(v: string): Promise<Uint8Array> {
  const root = [[0, 0, 0], [10, 301, 384]] as const;
  const leafTile = [15, 9647, 12316] as const;
  const blobs: Uint8Array[] = [];
  const rootEntries: DirEntry[] = [];
  let off = 0;
  for (const [z, x, y] of root) {
    const g = await gzip(payload(z, x, y, v));
    rootEntries.push({ tileId: zxyToTileId(z, x, y), offset: off, length: g.length, runLength: 1 });
    blobs.push(g);
    off += g.length;
  }
  const lg = await gzip(payload(...leafTile, v));
  const leaf = directory([{ tileId: zxyToTileId(...leafTile), offset: off, length: lg.length, runLength: 1 }]);
  blobs.push(lg);
  off += lg.length;
  rootEntries.push({ tileId: zxyToTileId(...leafTile), offset: 0, length: leaf.length, runLength: 0 });
  const rootDir = directory(rootEntries);
  const meta = enc.encode(JSON.stringify({ vector_layers: [{ id: "roads" }, { id: "water" }], name: "test" }));
  const tileData = new Uint8Array(off);
  let p = 0;
  for (const b of blobs) { tileData.set(b, p); p += b.length; }

  const H = 127;
  const rootOff = H, metaOff = rootOff + rootDir.length, leafOff = metaOff + meta.length, dataOff = leafOff + leaf.length;
  const buf = new Uint8Array(dataOff + tileData.length);
  const dv = new DataView(buf.buffer);
  buf.set(enc.encode("PMTiles"), 0);
  dv.setUint8(7, 3);
  const u64 = (at: number, n: number) => { dv.setUint32(at, n % 2 ** 32, true); dv.setUint32(at + 4, Math.floor(n / 2 ** 32), true); };
  u64(8, rootOff); u64(16, rootDir.length); u64(24, metaOff); u64(32, meta.length); u64(40, leafOff); u64(48, leaf.length);
  u64(56, dataOff); u64(64, tileData.length); u64(72, 4); u64(80, 3); u64(88, 3);
  dv.setUint8(96, 1); dv.setUint8(97, 1); dv.setUint8(98, 2); dv.setUint8(99, 1); dv.setUint8(100, 0); dv.setUint8(101, 15);
  dv.setInt32(102, -1700000000, true); dv.setInt32(106, 140000000, true); dv.setInt32(110, -520000000, true); dv.setInt32(114, 830000000, true);
  dv.setUint8(118, 3); dv.setInt32(119, -1000000000, true); dv.setInt32(123, 400000000, true);
  buf.set(rootDir, rootOff); buf.set(meta, metaOff); buf.set(leaf, leafOff); buf.set(tileData, dataOff);
  return buf;
}

// ── Harness ──────────────────────────────────────────────────────

let archiveBytes: Uint8Array | null = null;
let etag = '"v1"';
let ignoreRange = false;
let calls: { url: string; range: string | null; key: string | null }[] = [];

const testEnv = (extra: Partial<Env> = {}): Env => ({
  ...env,
  MAPS: "true",
  ROUTING_URL: ROUTING,
  ROUTING_KEY: KEY,
  ROUTING_KEY_HOST: "routing.example.org",
  ...extra,
});

async function call(path: string, opts: { env?: Partial<Env>; ip?: string; method?: string; site?: string; country?: string } = {}) {
  const ctx = createExecutionContext();
  const res = await worker.fetch(
    new Request(`${opts.site ?? SITE}${path}`, {
      method: opts.method ?? "GET",
      headers: { "CF-Connecting-IP": opts.ip ?? "203.0.113.9" },
      ...(opts.country ? { cf: { country: opts.country } } : {}),
    } as RequestInit),
    testEnv(opts.env),
    ctx,
  );
  await waitOnExecutionContext(ctx);
  const type = res.headers.get("Content-Type") ?? "";
  const body = type.includes("json") ? ((await res.json()) as any) : new TextDecoder().decode(await res.arrayBuffer());
  return { status: res.status, headers: res.headers, body };
}

let version = 0;
async function useArchive(v: string) {
  archiveBytes = await buildArchive(v);
  etag = `"${v}"`;
}

/** Like a new isolate an hour later: memory and the cached header are gone. */
async function forgetHeader() {
  resetArchiveMemory();
  const key = cacheUrl(testEnv(), `pmtiles/v1/${(await sha256(`${ROUTING}/tiles/na.pmtiles`)).slice(0, 16)}/header`);
  await caches.default.delete(key);
}

beforeEach(async () => {
  await forgetHeader();
  calls = [];
  ignoreRange = false;
  // a fresh archive version per test, so nothing cached in an earlier test is reused
  await useArchive(`t${++version}-${Date.now()}`);
  await env.DB.prepare("DELETE FROM counters").run();
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const req = input instanceof Request ? input : new Request(String(input), init);
    const url = new URL(req.url);
    const range = req.headers.get("Range");
    calls.push({ url: url.href, range, key: req.headers.get("X-Routing-Key") });
    if (url.href !== `${ROUTING}/tiles/na.pmtiles`) throw new Error(`unexpected fetch ${url}`);
    if (!archiveBytes) return new Response("Not Found", { status: 404 });
    const total = archiveBytes.length;
    const m = /^bytes=(\d+)-(\d+)$/.exec(range ?? "");
    if (!m || ignoreRange) {
      return new Response(archiveBytes.slice(), { headers: { ETag: etag, "Content-Length": String(total) } });
    }
    const start = Number(m[1]);
    if (start >= total) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${total}` } });
    const end = Math.min(Number(m[2]), total - 1);
    const part = archiveBytes.slice(start, end + 1);
    return new Response(part, {
      status: 206,
      headers: { ETag: etag, "Content-Range": `bytes ${start}-${end}/${total}`, "Content-Length": String(part.length) },
    });
  });
});
afterEach(() => vi.restoreAllMocks());

// ── Tiles ────────────────────────────────────────────────────────

describe("own tiles", () => {
  it("serves a tile out of the archive, unpacked, without sign-in, then from the edge cache", async () => {
    const v = etag.slice(1, -1);
    const r = await call("/api/maps/tiles/v1/10/301/384.mvt");
    expect(r.status).toBe(200);
    expect(r.body).toBe(`mvt ${v} 10/301/384`);
    expect(r.headers.get("Content-Type")).toBe("application/x-protobuf");
    expect(r.headers.get("Content-Encoding")).toBeNull();
    expect(r.headers.get("Cache-Control")).toBe("public, max-age=86400");
    expect(r.headers.get("X-Cache")).toBe("miss");
    // Range requests only, each with the key (our host)
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((c) => /^bytes=\d+-\d+$/.test(c.range ?? "") && c.key === KEY)).toBe(true);
    expect(calls[0].range).toBe("bytes=0-16383");

    calls = [];
    const again = await call("/api/maps/tiles/v1/10/301/384.mvt");
    expect(again.body).toBe(`mvt ${v} 10/301/384`);
    expect(again.headers.get("X-Cache")).toBe("hit");
    expect(calls).toEqual([]);
  });

  it("follows a leaf directory, keeps the header in the Cache API, and gives 204 for tiles it doesn't have", async () => {
    const v = etag.slice(1, -1);
    const leaf = await call("/api/maps/tiles/v1/15/9647/12316.mvt");
    expect(leaf.status).toBe(200);
    expect(leaf.body).toBe(`mvt ${v} 15/9647/12316`);

    // a new isolate (memory gone): the header and leaf directory come from the Cache API, only tile bytes are fetched
    resetArchiveMemory();
    calls = [];
    const z0 = await call("/api/maps/tiles/v1/0/0/0.mvt");
    expect(z0.body).toBe(`mvt ${v} 0/0/0`);
    expect(calls.map((c) => c.range)).not.toContain("bytes=0-16383");
    expect(calls).toHaveLength(1);

    expect((await call("/api/maps/tiles/v1/5/1/1.mvt")).status).toBe(204);       // not in the archive
    const cached = await call("/api/maps/tiles/v1/5/1/1.mvt");
    expect(cached.status).toBe(204);
    expect(cached.headers.get("X-Cache")).toBe("hit");
  });

  it("rejects bad paths and methods", async () => {
    expect((await call("/api/maps/tiles/v1/3/8/0.mvt")).status).toBe(404); // x outside zoom 3
    expect((await call("/api/maps/tiles/v1/16/0/0.mvt")).status).toBe(404); // above z15: never cached, never read
    expect((await call("/api/maps/tiles/v1/3/1/1.png")).status).toBe(404);
    expect((await call("/api/maps/tiles/v1/../../x")).status).toBe(404);
    expect((await call("/api/maps/tiles/v1/1/0/0.mvt", { method: "POST" })).status).toBe(405);
    expect((await call("/api/maps/styles/nope.json")).status).toBe(404);
    expect(calls).toEqual([]);
  });

  it("answers only on SITE_URL's host and holds each network to MAPS_TILES_IP_PER_MINUTE (edge-cache misses only)", async () => {
    expect((await call("/api/maps/tiles/v1/0/0/0.mvt", { site: "https://ocean-live-hardware.example.workers.dev" })).status).toBe(404);
    const e = { MAPS_TILES_IP_PER_MINUTE: "2" };
    expect((await call("/api/maps/tiles/v1/0/0/0.mvt", { env: e })).status).toBe(200);  // miss: counted
    // hits from the edge cache don't count (no database write per cached tile)
    for (let i = 0; i < 3; i++) expect((await call("/api/maps/tiles/v1/0/0/0.mvt", { env: e })).headers.get("X-Cache")).toBe("hit");
    expect((await call("/api/maps/tiles/v1/6/1/2.mvt", { env: e })).status).toBe(204);  // second miss
    const over = await call("/api/maps/tiles/v1/6/1/3.mvt", { env: e });
    expect(over.status).toBe(429);
    expect(over.body.code).toBe("rate_limited");
    expect((await call("/api/maps/tiles/v1/6/1/3.mvt", { env: e, ip: "198.51.100.1" })).status).toBe(204);
  });

  it("sends X-Routing-Key only to ROUTING_KEY_HOST", async () => {
    await call("/api/maps/tiles/v1/0/0/0.mvt", { env: { ROUTING_KEY_HOST: "other.example.org" } });
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((c) => c.key === null)).toBe(true);
  });

  it("has no own tiles on the public routing host or with OWN_TILES false (503, so a cached style falls back)", async () => {
    const pub = await call("/api/maps/tiles/v1/0/0/0.mvt", { env: { ROUTING_URL: "https://valhalla1.openstreetmap.de" } });
    expect(pub.status).toBe(503);
    expect(pub.body.code).toBe("no_own_tiles");
    expect(pub.headers.get("Retry-After")).toBe("3600");
    expect((await call("/api/maps/styles/oceanlive-dark.json", { env: { OWN_TILES: "false" } })).status).toBe(503);
    expect((await call("/api/maps/tiles/v1/0/0/0.mvt", { env: { OWN_TILES: "false" } })).status).toBe(503);
    expect(calls).toEqual([]);
  });

  it("picks up a swapped archive (new ETag) instead of mixing versions", async () => {
    const old = etag.slice(1, -1);
    expect((await call("/api/maps/tiles/v1/0/0/0.mvt")).body).toBe(`mvt ${old} 0/0/0`);
    await useArchive(`${old}-new`);
    // header still in memory with the old ETag: the first range read sees the new ETag, drops it and starts over
    const r = await call("/api/maps/tiles/v1/10/301/384.mvt");
    expect(r.status).toBe(200);
    expect(r.body).toBe(`mvt ${old}-new 10/301/384`);
  });

  it("gives 502/503 when the archive is missing or ignores Range, never the whole file", async () => {
    archiveBytes = null;
    const missing = await call("/api/maps/tiles/v1/0/0/0.mvt");
    expect(missing.status).toBe(503);
    expect(missing.body.code).toBe("tiles_unavailable");
    await useArchive(`big-${Date.now()}`);
    ignoreRange = true;
    expect((await call("/api/maps/tiles/v1/0/0/0.mvt")).status).toBe(502);
  });

  it("serves TileJSON with the gateway's own tile URL", async () => {
    const r = await call("/api/maps/tiles/v1.json");
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      tilejson: "3.0.0",
      tiles: [`${SITE}/api/maps/tiles/v1/{z}/{x}/{y}.mvt`],
      minzoom: 0,
      maxzoom: 15,
      vector_layers: [{ id: "roads" }, { id: "water" }],
    });
    expect(r.body.attribution).toContain("OpenStreetMap contributors");
    expect(r.body.attribution).toContain("Protomaps");
  });
});

// ── Style and style list ─────────────────────────────────────────

describe("Ocean Live style", () => {
  it("is a MapLibre style on our own tiles, in Ocean Live colours, with big labels and no clutter", async () => {
    const r = await call("/api/maps/styles/oceanlive-dark.json");
    expect(r.status).toBe(200);
    expect(r.headers.get("Cache-Control")).toBe("public, max-age=86400");
    const s = r.body;
    expect(s.version).toBe(8);
    expect(s.sources.protomaps).toMatchObject({ type: "vector", tiles: [`${SITE}/api/maps/tiles/v1/{z}/{x}/{y}.mvt`], maxzoom: 15 });
    expect(s.sources.protomaps.attribution).toContain("© OpenStreetMap contributors");
    expect(s.sources.protomaps.attribution).toContain("Protomaps");
    expect(s.glyphs).toContain("{fontstack}/{range}.pbf");
    expect(s.sprite).toMatch(/^https:\/\//);
    const byId = Object.fromEntries(s.layers.map((l: any) => [l.id, l]));
    expect(byId.background.paint["background-color"]).toBe(DARK.background);
    expect(byId.earth.paint["fill-color"]).toBe(DARK.earth);
    expect(byId.water.paint["fill-color"]).toBe(DARK.water);
    expect(JSON.stringify(byId.roads_minor.paint["line-color"])).toContain(DARK.minor);
    expect(byId.roads_labels_minor.paint["text-halo-width"]).toBe(2);
    expect(byId.roads_labels_minor.minzoom).toBe(14);
    expect(byId.buildings.minzoom).toBe(14);
    expect(byId.buildings.paint["fill-opacity"]).toBe(1);
    // casings widen with their roads (line-gap-width = road width)
    expect(byId.roads_minor_casing.paint["line-gap-width"]).toEqual(byId.roads_minor.paint["line-width"]);
    expect(byId.roads_major_casing_late.paint["line-gap-width"]).toEqual(byId.roads_major.paint["line-width"]);
    expect(r.headers.get("X-Style-Version")).toBe(styleVersion("oceanlive-dark", `${SITE}/api/maps/tiles/v1/{z}/{x}/{y}.mvt`));
    expect(byId.roads_oneway).toBeUndefined();
    expect(byId.address_label).toBeUndefined();
    expect(byId.pois.minzoom).toBeGreaterThanOrEqual(16);
    expect(byId.roads_labels_major.layout["text-size"]).toBe(15.6); // 12 * 1.3
    expect(s.layers.every((l: any) => l.source === undefined || l.source === "protomaps")).toBe(true);
    // no request to the archive just for the style
    expect(calls).toEqual([]);
    const light = await call("/api/maps/styles/oceanlive-light.json?v=whatever");
    expect(light.status).toBe(200);
    expect(light.body.layers.find((l: any) => l.id === "earth").paint["fill-color"]).toBe(LIGHT.earth);
  });

  it("has readable contrast in both styles: roads on land >= 3:1, labels on halos >= 7:1, water darker than land at night", () => {
    const lum = (h: string) => {
      const v = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
    };
    const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
    for (const road of [DARK.minor, DARK.major, DARK.highway]) expect(ratio(road, DARK.earth)).toBeGreaterThanOrEqual(3);
    expect(lum(DARK.casing)).toBeLessThan(lum(DARK.earth));
    expect(lum(DARK.water)).toBeLessThan(lum(DARK.earth));
    expect(lum(DARK.buildings)).toBeGreaterThan(lum(DARK.earth));
    // by day roads are light fills inside dark casings: the casing carries the contrast with the land
    for (const casing of [LIGHT.casingMinor, LIGHT.casingMajor, LIGHT.casingHighway]) expect(ratio(casing, LIGHT.earth)).toBeGreaterThanOrEqual(3);
    expect(lum(LIGHT.water)).toBeLessThan(lum(LIGHT.earth));
    for (const p of [DARK, LIGHT]) for (const label of [p.label, p.labelMinor, p.labelDim, p.waterLabel]) expect(ratio(label, p.halo)).toBeGreaterThanOrEqual(7);
  });

  it("versions the style by its content, so a changed style gets a new URL", () => {
    const t = `${SITE}/api/maps/tiles/v1/{z}/{x}/{y}.mvt`;
    expect(styleVersion("oceanlive-dark", t)).toMatch(/^[0-9a-f]{12}$/);
    expect(styleVersion("oceanlive-dark", t)).toBe(styleVersion("oceanlive-dark", t));
    expect(styleVersion("oceanlive-dark", t)).not.toBe(styleVersion("oceanlive-light", t));
    expect(styleVersion("oceanlive-dark", t)).not.toBe(styleVersion("oceanlive-dark", "https://elsewhere.example/{z}/{x}/{y}.mvt"));
    expect(oceanLiveStyle("oceanlive-dark", t).layers).toBeDefined();
  });

  it("scales sizes inside zoom expressions, never around them", () => {
    expect(scaleSize(10, 1.5)).toBe(15);
    expect(scaleSize(["interpolate", ["linear"], ["zoom"], 3, 10, 10, 12], 2)).toEqual(["interpolate", ["linear"], ["zoom"], 3, 20, 10, 24]);
    expect(scaleSize(["step", ["zoom"], 8, 10, 12], 2)).toEqual(["step", ["zoom"], 16, 10, 24]);
    expect(scaleSize(["case", ["<", ["get", "r"], 5], 10, 8], 2)).toEqual(["case", ["<", ["get", "r"], 5], 20, 16]);
    expect(scaleSize(["match", ["get", "k"], "a", 10, "b", 12, 8], 2)).toEqual(["match", ["get", "k"], "a", 20, "b", 24, 16]);
    expect(scaleSize(["get", "size"], 2)).toEqual(["get", "size"]);
  });

  it("puts the Ocean Live style first in /api/maps/tiles while our tiles answer, OpenFreeMap as fallback", async () => {
    const r = await call("/api/maps/tiles");
    expect(r.status).toBe(200);
    expect(Object.keys(r.body.styles)[0]).toBe("oceanlive-dark");
    const v = r.body.style_versions;
    expect(v["oceanlive-dark"]).toMatch(/^[0-9a-f]{12}$/);
    expect(v["oceanlive-light"]).toMatch(/^[0-9a-f]{12}$/);
    expect(r.body.styles["oceanlive-dark"]).toBe(`${SITE}/api/maps/styles/oceanlive-dark.json?v=${v["oceanlive-dark"]}`);
    expect(r.body.styles["oceanlive-light"]).toBe(`${SITE}/api/maps/styles/oceanlive-light.json?v=${v["oceanlive-light"]}`);
    // the version in the list is the one the style answers with
    const dark = await call(`/api/maps/styles/oceanlive-dark.json?v=${v["oceanlive-dark"]}`);
    expect(dark.headers.get("X-Style-Version")).toBe(v["oceanlive-dark"]);
    // older Nova builds read style_url / styles.dark: they keep OpenFreeMap (their credit line names it)
    expect(r.body.style_url).toBe("https://tiles.openfreemap.org/styles/liberty");
    expect(r.body.styles.dark).toBeUndefined();
    expect(r.body.styles.positron).toBe("https://tiles.openfreemap.org/styles/positron");
    expect(r.body.fallback_style_url).toBe("https://tiles.openfreemap.org/styles/liberty");
    expect(r.body.attribution).toContain("Protomaps");
    expect(r.headers.get("Cache-Control")).toBe("public, max-age=3600");
  });

  it("keeps OpenFreeMap for cars outside our region (our tiles there would be empty)", async () => {
    const r = await call("/api/maps/tiles", { country: "DE" });
    expect(r.body.styles["oceanlive-dark"]).toBeUndefined();
    expect(r.body.direct).toBe(true);
    expect(r.headers.get("Cache-Control")).toBe("public, max-age=3600");
    const ca = await call("/api/maps/tiles", { country: "CA" });
    expect(ca.body.styles["oceanlive-dark"]).toBe(`${SITE}/api/maps/styles/oceanlive-dark.json?v=${ca.body.style_versions["oceanlive-dark"]}`);
  });

  it("keeps OpenFreeMap first while our archive doesn't answer (briefly cached) or with OWN_TILES false", async () => {
    archiveBytes = null;
    const down = await call("/api/maps/tiles");
    expect(down.body.style_url).toBe("https://tiles.openfreemap.org/styles/liberty");
    expect(down.body.direct).toBe(true);
    expect(down.headers.get("Cache-Control")).toBe("public, max-age=300");
    const off = await call("/api/maps/tiles", { env: { OWN_TILES: "false" } });
    expect(off.body.style_url).toBe("https://tiles.openfreemap.org/styles/liberty");
    expect(off.headers.get("Cache-Control")).toBe("public, max-age=86400");
  });
});
