/**
 * Ocean Live's own map tiles: vector tiles read out of one PMTiles file on our routing server and cached at the edge.
 *
 *   GET /api/maps/tiles/v1/{z}/{x}/{y}.mvt         one vector tile (z 0..15, higher is 404; the map scales z15 for closer views)
 *   GET /api/maps/tiles/v1.json                    TileJSON for the same tiles
 *   GET /api/maps/styles/oceanlive-dark.json       the Ocean Live map style (and oceanlive-light.json; mapstyle.ts)
 *
 * Where the tiles are: {ROUTING_URL}/tiles/na.pmtiles (hardware/valhalla/tiles.sh puts North America there, Caddy
 * serves it with the same X-Routing-Key as routing; the key goes to ROUTING_URL's host, or only to ROUTING_KEY_HOST
 * when that is set, never to the public FOSSGIS host, and with the public host as ROUTING_URL there are no own tiles
 * at all; redirects are never followed, so the key can't be carried to another host). A PMTiles file is a header,
 * directories and tiles; the 'pmtiles' library finds a tile's byte range through the directories, and this file
 * fetches exactly those bytes with HTTP Range requests.
 *
 * Caching, so a tile costs our server almost nothing:
 *   - the header (first 16 KB, with the root directory) for an hour, leaf directories and metadata for 7 days (keyed
 *     by the file's ETag, so they can never mix two versions), all in caches.default, plus in memory per isolate
 *   - every tile answer for 7 days at the edge, keyed by z/x/y and the ETag; cars get Cache-Control max-age 1 day
 *   - when tiles.sh swaps in a new file its ETag changes: the next read sees a different ETag, drops the cached
 *     header and starts over with the new file (old tile answers simply stop being asked for)
 *
 * Tiles are stored gzip-compressed in the archive; the library unpacks them, and cars get plain Mapbox Vector Tiles
 * (application/x-protobuf; Cloudflare compresses on the way out where the client asks for it). A tile outside the
 * archive (another continent) is 204 No Content, which MapLibre treats as an empty tile.
 *
 * Public, like the style list: no sign-in (a map must draw before anyone signs in), held to MAPS_TILES_IP_PER_MINUTE
 * (1200) per network (for tiles only counted when the edge cache misses, so cached tiles cost no database write),
 * only on SITE_URL's host, off with MAPS. OWN_TILES: "auto" (default) offers the Ocean Live style in /api/maps/tiles
 * only while the archive answers, "true" always, "false" never (tile and style paths then answer 503, so a car with a
 * cached copy of our style counts tile errors and switches to OpenFreeMap).
 *
 * Cost: ~$0. The file sits on the routing server we already pay for; Cloudflare's edge cache and Workers requests
 * are inside Workers Paid; Protomaps' builds are free to download (ODbL data, attribution in the style).
 */
import { EtagMismatch, PMTiles, ResolvedValueCache, bytesToHeader, type RangeResponse, type Source } from "pmtiles";
import { sha256 } from "./util";

export const TILE_PATH = /^\/api\/maps\/tiles\/v1\/(\d{1,2})\/(\d{1,9})\/(\d{1,9})\.mvt$/;
export const ARCHIVE_PATH = "/tiles/na.pmtiles";
const HEADER_BYTES = 16_384;
const HEADER_TTL = 3600;
const PART_TTL = 7 * 86_400;
const TILE_EDGE_TTL = 7 * 86_400;
export const TILE_CLIENT_TTL = 86_400;
/** The archive's top zoom (tiles.sh TILES_MAXZOOM); the style scales z15 for closer views, so nothing asks higher. */
export const MAX_ZOOM = 15;

export interface ArchiveDeps {
  /** Archive URL, e.g. https://routing.oceanlive.org/tiles/na.pmtiles. */
  url: string;
  /** Headers for the archive host (X-Routing-Key, User-Agent). */
  headers: Record<string, string>;
  /** Cache key URL for a normalised key (maps.ts cacheUrl). */
  cacheKey: (key: string) => string;
  ctx: ExecutionContext;
  timeoutMs?: number;
}

/** Error with an HTTP status for the archive (not found, bad answer, too slow). */
export class ArchiveError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** Where the tile data starts and ends in each archive version: reads inside it aren't cached as parts. */
const layout = new Map<string, { start: number; end: number }>();

const hex = async (s: string, n = 16) => (await sha256(s)).slice(0, n);

/**
 * A PMTiles Source over HTTP Range requests, with the header and directories kept in the Workers Cache API.
 * Refuses an answer from a different version of the file (ETag) with EtagMismatch, which makes the library start
 * over; the cached header is dropped first so the retry reads the new file.
 */
export class RangeSource implements Source {
  constructor(private readonly d: ArchiveDeps) {}

  getKey(): string {
    return this.d.url;
  }

  private async headerKey(): Promise<string> {
    return this.d.cacheKey(`pmtiles/v1/${await hex(this.d.url)}/header`);
  }

  async getBytes(offset: number, length: number, _signal?: AbortSignal, etag?: string): Promise<RangeResponse> {
    const isHeader = offset === 0 && length === HEADER_BYTES && !etag;
    const span = etag ? layout.get(etag) : undefined;
    const isPart = !isHeader && !!etag && !!span && !(offset >= span.start && offset < span.end);
    const key = isHeader
      ? await this.headerKey()
      : isPart
        ? this.d.cacheKey(`pmtiles/v1/${await hex(this.d.url)}/${await hex(etag!)}/${offset}-${length}`)
        : null;
    if (key) {
      const hit = await caches.default.match(key);
      if (hit) {
        const data = await hit.arrayBuffer();
        const tag = hit.headers.get("X-Archive-Etag") ?? undefined;
        if (isHeader && tag) this.remember(data, tag);
        return { data, etag: tag };
      }
    }

    const res = await this.fetchRange(offset, length);
    const got = res.headers.get("ETag") ?? undefined;
    const tag = got && !got.startsWith("W/") ? got : undefined;
    if (res.status === 416 || (etag && tag && tag !== etag)) {
      await res.body?.cancel();
      await caches.default.delete(await this.headerKey()).catch(() => false);
      throw new EtagMismatch("The tile archive changed while reading it.");
    }
    if (res.status !== 206 && res.status !== 200) {
      await res.body?.cancel();
      throw new ArchiveError(res.status === 404 ? 503 : 502, `tile archive answered ${res.status}`);
    }
    // A server that ignores Range would send the whole file (tens of GB): only accept what was asked for.
    const len = Number(res.headers.get("Content-Length") ?? "NaN");
    if (res.status === 200 && !(len <= length)) {
      await res.body?.cancel();
      throw new ArchiveError(502, "tile archive ignored the Range request");
    }
    const data = await res.arrayBuffer();
    if (data.byteLength > length) throw new ArchiveError(502, "tile archive sent more than asked");
    if (isHeader && tag) this.remember(data, tag);
    if (key && tag) {
      const ttl = isHeader ? HEADER_TTL : PART_TTL;
      const copy = new Response(data, {
        headers: { "Content-Type": "application/octet-stream", "Cache-Control": `public, max-age=${ttl}`, "X-Archive-Etag": tag },
      });
      this.d.ctx.waitUntil(caches.default.put(key, copy).catch(() => {}));
    }
    return { data, etag: tag };
  }

  private remember(data: ArrayBuffer, tag: string) {
    try {
      const h = bytesToHeader(data.slice(0, 127), tag);
      layout.set(tag, { start: h.tileDataOffset, end: h.tileDataOffset + (h.tileDataLength ?? Number.MAX_SAFE_INTEGER) });
      if (layout.size > 8) layout.delete(layout.keys().next().value!);
    } catch {
      // not a PMTiles header: the library reports it
    }
  }

  private async fetchRange(offset: number, length: number): Promise<Response> {
    try {
      return await fetch(this.d.url, {
        headers: { ...this.d.headers, Range: `bytes=${offset}-${offset + length - 1}` },
        signal: AbortSignal.timeout(this.d.timeoutMs ?? 10_000),
        // a redirect is answered as an error (3xx isn't 200/206): fetch would carry X-Routing-Key to the new host
        redirect: "manual",
      });
    } catch {
      throw new ArchiveError(502, "tile archive didn't answer");
    }
  }
}

/**
 * Directories in memory per isolate (Workers can't share promises between requests, so ResolvedValueCache). Small on
 * purpose: a decoded North America leaf is ~15-30k entries (1-3 MB of JS objects) and the isolate (128 MB) also runs
 * the rest of the gateway; the Cache API keeps the compressed leaves anyway.
 */
const memory = new ResolvedValueCache(16);
/** When each archive's header was last read into memory: re-read hourly, so a swapped file shows up within ~2 h. */
const headerAge = new Map<string, number>();

export function archive(d: ArchiveDeps): PMTiles {
  // A new Source per request (it holds this request's ctx); the memory cache is shared, keyed by URL and ETag.
  const source = new RangeSource(d);
  const seen = headerAge.get(d.url);
  if (seen === undefined || Date.now() - seen > HEADER_TTL * 1000) {
    memory.cache.delete(d.url);
    headerAge.set(d.url, Date.now());
  }
  return new PMTiles(source, memory);
}

/** Per isolate: after a failed check, the archive counts as down for a minute (no upstream call meanwhile). */
const downUntil = new Map<string, number>();

/** Header (with ETag) or null when the archive is missing / unreachable. */
export async function archiveHeader(d: ArchiveDeps) {
  if (Date.now() < (downUntil.get(d.url) ?? 0)) return null;
  try {
    return await archive(d).getHeader();
  } catch {
    downUntil.set(d.url, Date.now() + 60_000);
    return null;
  }
}

export type TileResult = { status: 200; data: ArrayBuffer; hit: boolean } | { status: 204; hit: boolean };

/**
 * One tile, from the edge cache or the archive. Throws ArchiveError when the archive can't be read. [onMiss] runs
 * before the archive is asked for a tile the edge cache doesn't have (the per-network limit: hits cost nothing).
 */
export async function readTile(d: ArchiveDeps, z: number, x: number, y: number, onMiss?: () => Promise<void>): Promise<TileResult> {
  const p = archive(d);
  let header;
  try {
    header = await p.getHeader();
  } catch (e) {
    throw e instanceof ArchiveError ? e : new ArchiveError(502, "tile archive unreadable");
  }
  const key = d.cacheKey(`tiles/v1/${await hex(header.etag ?? "none")}/${z}/${x}/${y}`);
  const hit = await caches.default.match(key);
  if (hit) {
    if (hit.headers.get("X-Empty") === "1") return { status: 204, hit: true };
    return { status: 200, data: await hit.arrayBuffer(), hit: true };
  }
  if (onMiss) await onMiss();
  let tile: RangeResponse | undefined;
  try {
    tile = z < header.minZoom || z > header.maxZoom ? undefined : await p.getZxy(z, x, y);
  } catch (e) {
    if (e instanceof ArchiveError) throw e;
    if (e instanceof EtagMismatch) throw new ArchiveError(503, "tile archive is being replaced");
    throw new ArchiveError(502, "tile archive unreadable");
  }
  const empty = !tile || tile.data.byteLength === 0;
  // the library starts over when the file was swapped mid-read: then this tile is the new file's, so it isn't stored
  // under the old file's key (a --rollback brings the old ETag back)
  const now = await p.getHeader().catch(() => null);
  if (!now || now.etag !== header.etag) return empty ? { status: 204, hit: false } : { status: 200, data: tile!.data, hit: false };
  const stored = new Response(empty ? null : tile!.data, {
    headers: {
      "Content-Type": "application/x-protobuf",
      "Cache-Control": `public, max-age=${TILE_EDGE_TTL}`,
      ...(empty ? { "X-Empty": "1" } : {}),
    },
  });
  d.ctx.waitUntil(caches.default.put(key, stored).catch(() => {}));
  return empty ? { status: 204, hit: false } : { status: 200, data: tile!.data, hit: false };
}

/** TileJSON for the gateway's tile URL template. */
export async function tileJson(d: ArchiveDeps, tilesBase: string, attribution: string) {
  const p = archive(d);
  let h;
  try {
    h = await p.getHeader();
  } catch (e) {
    throw e instanceof ArchiveError ? e : new ArchiveError(e instanceof EtagMismatch ? 503 : 502, "tile archive unreadable");
  }
  let layers: unknown = [];
  try {
    const meta = (await p.getMetadata()) as { vector_layers?: unknown };
    layers = meta?.vector_layers ?? [];
  } catch {
    // the tiles still work without the layer list
  }
  return {
    tilejson: "3.0.0",
    name: "Ocean Live",
    scheme: "xyz",
    tiles: [`${tilesBase}/{z}/{x}/{y}.mvt`],
    minzoom: h.minZoom,
    maxzoom: h.maxZoom,
    bounds: [h.minLon, h.minLat, h.maxLon, h.maxLat],
    center: [h.centerLon, h.centerLat, h.centerZoom],
    vector_layers: layers,
    attribution,
  };
}

/** z/x/y from a tile path, or null when it isn't one (or x/y are outside the zoom level, or z is above 15). */
export function parseTilePath(path: string): { z: number; x: number; y: number } | null {
  const m = TILE_PATH.exec(path);
  if (!m) return null;
  const [z, x, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (z > MAX_ZOOM || x >= 2 ** z || y >= 2 ** z) return null;
  return { z, x, y };
}

/** For tests: forget everything kept in memory. */
export function resetArchiveMemory() {
  memory.cache.clear();
  layout.clear();
  headerAge.clear();
  downUntil.clear();
}
