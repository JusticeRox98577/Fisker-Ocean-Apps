/**
 * Nova's driver profiles, saved to the driver's Ocean Live account: GET, PUT and DELETE /nova/profile on api.oceanlive.org.
 *
 * A profile in Nova remembers one driver's look and layout, places and routes, and media choices. A profile the driver
 * links to an Ocean Live account (the same email-code sign-in as the copilot) is saved here, so it survives a
 * reinstall and follows the driver to another Ocean with Nova. Unlinked profiles never reach the server. One profile
 * per account: the profile is the driver's. Voice and copilot settings are not part of it (they stay with the car).
 *
 *   Authorization: Bearer <session token>   (any signed-in account; COPILOT_ACCOUNTS does not apply)
 *
 *   GET /nova/profile
 *     If-None-Match: "3"                     (optional; the version Nova has)
 *     200 {"version": 3, "updated": "<ISO>", "saved": "<ISO>", "data": {...}}   ETag: "3"
 *     304 (no body)  the profile is still at the version in If-None-Match
 *     404 {"error": "no_profile"}
 *
 *   PUT /nova/profile
 *     Content-Type: application/json
 *     If-Match: "3"                          (optional; the version this edit started from, overrides `version`)
 *     {"version": 3, "updated": "<ISO>", "data": {"name": "...", "look": {...}, "places": {...}, "routes": {...}, "media": {...}}}
 *     `version` (or If-Match; one of them is required) is the server version the edit started from, 0 for a profile
 *     the server doesn't have yet. `updated` is when the driver last changed it (Nova's clock; a time in the future,
 *     or a missing one, becomes the server's time). Likewise a section's own `_updated` time (ms since 1970, which
 *     Nova uses to merge two cars' copies section by section) later than the server's time becomes the server's time,
 *     so a car whose clock runs fast can't win every merge.
 *     200 {"version": 4, "updated": "<ISO>", "saved": "<ISO>"}   ETag: "4"
 *     409 {"error": "conflict", "profile": {version, updated, saved, data}}   the server holds another version (or,
 *         with version 0, already has one): Nova merges or picks, then sends again with that version.
 *         "profile" is null when the server has none. A profile Nova never saved here sends again with version 0; one
 *         it had saved (version > 0) was removed from the account on another car, and Nova then stops saving it
 *         (unlinks it on that car) rather than putting it back. A 404 on GET after a save means the same.
 *     400 {"error": "bad_request", "reason": ...}  reasons: json, body, version, updated, data, section, key, depth
 *     413 {"error": "too_large"}  data over 64 KB (serialized), or the body over 80 KB
 *     429 {"error": "rate_limited", "reason": "daily_limit"}
 *
 *   DELETE /nova/profile   (the driver unlinked the profile, or chose to remove it from the account)
 *     200 {"deleted": true|false}
 *
 *   All: 401 signin_required, 405 method, 503 profiles_unavailable {reason}.
 *
 * Validation is light, so new Nova versions can add settings without a server change: `data` is a JSON object; the
 * known sections `look`, `places`, `routes` and `media` must be objects when present, and `name` a string of at most
 * 60 characters; other top-level keys are kept as they are, but at most 16 of them and each at most 4 KB serialized.
 * Keys are at most 64 characters and nesting at most 12 levels deep.
 *
 * Limit: NOVA_PROFILE_DAILY_WRITES saves and deletes per account per UTC day (default 120), counted atomically in D1
 * (copilot_counters, key n:a:<account>:<day>, as copilot.ts). A refused write (400, 409, 413) still counts, so a
 * broken client can't hammer the database.
 *
 * Privacy: the profile's contents are never logged. One log line per request: the account ID, the method, the size
 * in bytes, the version and the status. Deleting the account deletes its profile and counters (auth.ts).
 */
import { sessionAccount } from "./auth";
import { intVar, type Env } from "./index";

export interface ProfilesEnv {
  /** Saves and deletes of a Nova profile per account per UTC day. Default 120. */
  NOVA_PROFILE_DAILY_WRITES?: string;
}

/** Largest `data`, serialized as JSON (UTF-8 bytes). */
export const PROFILE_MAX_DATA = 64 * 1024;
/** Largest request body (data plus version, updated and whitespace). */
export const PROFILE_MAX_BODY = 80 * 1024;
/** Largest unknown top-level key, serialized. */
export const PROFILE_MAX_EXTRA = 4 * 1024;
export const PROFILE_MAX_EXTRA_KEYS = 16;
export const PROFILE_MAX_KEY = 64;
export const PROFILE_MAX_DEPTH = 12;
export const PROFILE_MAX_NAME = 60;
export const PROFILE_SECTIONS = ["look", "places", "routes", "media"] as const;
const DEFAULT_DAILY_WRITES = 120;
const DAY = 86_400_000;

export class BadProfile extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

const enc = new TextEncoder();
const bytes = (s: string) => enc.encode(s).length;

/**
 * Checks a profile's `data` (see the file comment) and returns it serialized. Throws BadProfile, or "too_large" as the
 * reason when it is over PROFILE_MAX_DATA.
 */
export function checkProfileData(data: unknown): string {
  if (!isObject(data)) throw new BadProfile("data");
  checkDepth(data, 1);
  let extra = 0;
  for (const [key, value] of Object.entries(data)) {
    if ((PROFILE_SECTIONS as readonly string[]).includes(key)) {
      if (!isObject(value)) throw new BadProfile("section");
    } else if (key === "name") {
      if (typeof value !== "string" || value.length > PROFILE_MAX_NAME) throw new BadProfile("name");
    } else {
      if (++extra > PROFILE_MAX_EXTRA_KEYS) throw new BadProfile("key");
      if (bytes(JSON.stringify(value) ?? "null") > PROFILE_MAX_EXTRA) throw new BadProfile("key");
    }
  }
  const text = JSON.stringify(data);
  if (bytes(text) > PROFILE_MAX_DATA) throw new BadProfile("too_large");
  return text;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function checkDepth(v: unknown, depth: number) {
  if (typeof v !== "object" || v === null) return;
  if (depth > PROFILE_MAX_DEPTH) throw new BadProfile("depth");
  if (Array.isArray(v)) {
    for (const x of v) checkDepth(x, depth + 1);
    return;
  }
  for (const [k, x] of Object.entries(v)) {
    if (k.length > PROFILE_MAX_KEY) throw new BadProfile("key");
    checkDepth(x, depth + 1);
  }
}

/** The version in an If-Match header ("3", 3 or W/"3"), undefined without one, NaN when malformed. */
export function ifMatchVersion(h: string | null): number | undefined {
  if (h === null) return undefined;
  const m = /^\s*(?:W\/)?"?(\d{1,9})"?\s*$/.exec(h);
  return m ? Number(m[1]) : NaN;
}

function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });
}

const COUNTER_SQL =
  "INSERT INTO copilot_counters (key, n, expires) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET n = n + excluded.n RETURNING n";

/** Account counter key prefix (deleted with the account, see auth.ts). */
export const profileCounterKeys = (account: string) => [`n:a:${account}:`];

/** The only log line: account, method, size, version, status. Never the profile's contents. */
function logLine(account: string | null, method: string, size: number, version: number | null, status: number) {
  console.log(JSON.stringify({ event: "nova_profile", account, method, bytes: size, version, status }));
}

interface Row {
  data: string;
  version: number;
  updated: string;
  saved: string;
}

const profileOf = (r: Row) => ({ version: r.version, updated: r.updated, saved: r.saved, data: JSON.parse(r.data) as unknown });
const etag = (v: number) => ({ ETag: `"${v}"` });

/** If-None-Match names [version] ("3", W/"3", or a list of them). */
function noneMatch(h: string | null, version: number): boolean {
  if (h === null) return false;
  return h.split(",").some((t) => ifMatchVersion(t) === version);
}

/** Section `_updated` times later than [now] become [now] (Nova's clock can be wrong). Changes [data] in place. */
export function clampSectionTimes(data: unknown, now: number) {
  if (!isObject(data)) return;
  for (const name of PROFILE_SECTIONS) {
    const sec = data[name];
    if (isObject(sec) && typeof sec._updated === "number" && sec._updated > now) sec._updated = now;
  }
}

/** The body as text, read only up to [max] bytes; null when it is longer. */
async function readLimited(request: Request, max: number): Promise<string | null> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    parts.push(value);
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.byteLength;
  }
  return new TextDecoder().decode(all);
}

/** GET, PUT and DELETE /nova/profile. See the file comment. */
export async function handleProfile(request: Request, env: Env): Promise<Response> {
  const method = request.method;
  if (method !== "GET" && method !== "PUT" && method !== "DELETE") return json({ error: "method" }, 405);
  const db = env.LOG_DB;
  if (!db) return json({ error: "profiles_unavailable", reason: "not_configured" }, 503);
  const account = await sessionAccount(request, env);
  if (!account) {
    logLine(null, method, 0, null, 401);
    return json({ error: "signin_required" }, 401);
  }
  const id = account.id;
  const clock = env.ASK_NOW ?? Date.now;

  const read = () => db.prepare("SELECT data, version, updated, saved FROM nova_profiles WHERE account_id = ?").bind(id).first<Row>();

  if (method === "GET") {
    const row = await read();
    if (!row) {
      logLine(id, method, 0, null, 404);
      return json({ error: "no_profile" }, 404);
    }
    if (noneMatch(request.headers.get("If-None-Match"), row.version)) {
      logLine(id, method, 0, row.version, 304);
      return new Response(null, { status: 304, headers: { "cache-control": "no-store", ...etag(row.version) } });
    }
    logLine(id, method, bytes(row.data), row.version, 200);
    return json(profileOf(row), 200, etag(row.version));
  }

  // Writes: count first (atomically), so a client stuck in a loop is stopped whatever it sends.
  const now = clock();
  const day = new Date(now).toISOString().slice(0, 10);
  let writes: number;
  try {
    const c = await db
      .prepare(COUNTER_SQL)
      .bind(`n:a:${id}:${day}`, 1, new Date(Date.parse(day) + 2 * DAY).toISOString())
      .first<{ n: number }>();
    writes = c?.n ?? Infinity;
  } catch {
    logLine(id, method, 0, null, 503);
    return json({ error: "profiles_unavailable", reason: "counters" }, 503);
  }
  if (writes > intVar(env.NOVA_PROFILE_DAILY_WRITES, DEFAULT_DAILY_WRITES)) {
    logLine(id, method, 0, null, 429);
    return json({ error: "rate_limited", reason: "daily_limit" }, 429);
  }

  if (method === "DELETE") {
    const res = await db.prepare("DELETE FROM nova_profiles WHERE account_id = ?").bind(id).run();
    const deleted = (res.meta?.changes ?? 0) > 0;
    logLine(id, method, 0, null, 200);
    return json({ deleted });
  }

  // PUT
  const fail = (status: number, body: unknown, size = 0) => {
    logLine(id, method, size, null, status);
    return json(body, status);
  };
  const declared = Number(request.headers.get("Content-Length") ?? "0");
  if (declared > PROFILE_MAX_BODY) return fail(413, { error: "too_large" });
  // read in pieces and stopped past the limit (a chunked body has no Content-Length)
  const raw = await readLimited(request, PROFILE_MAX_BODY);
  if (raw === null) return fail(413, { error: "too_large" });
  const size = bytes(raw);
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return fail(400, { error: "bad_request", reason: "json" }, size);
  }
  if (!isObject(body)) return fail(400, { error: "bad_request", reason: "body" }, size);

  // The version this edit started from: If-Match wins over the body's `version`.
  let base = ifMatchVersion(request.headers.get("If-Match"));
  if (base === undefined) base = body.version === undefined ? undefined : typeof body.version === "number" ? body.version : NaN;
  if (base === undefined || !Number.isSafeInteger(base) || base < 0) return fail(400, { error: "bad_request", reason: "version" }, size);

  let updated = new Date(now).toISOString();
  if (body.updated !== undefined) {
    const t = typeof body.updated === "string" && body.updated.length <= 40 ? Date.parse(body.updated) : NaN;
    if (!Number.isFinite(t)) return fail(400, { error: "bad_request", reason: "updated" }, size);
    // Nova's clock can be wrong: never later than the server's time.
    updated = new Date(Math.min(t, now)).toISOString();
  }

  clampSectionTimes(body.data, now);
  let text: string;
  try {
    text = checkProfileData(body.data);
  } catch (e) {
    if (e instanceof BadProfile) return e.reason === "too_large" ? fail(413, { error: "too_large" }, size) : fail(400, { error: "bad_request", reason: e.reason }, size);
    throw e;
  }

  const saved = new Date(now).toISOString();
  // Atomic: the row changes only if it is still at `base` (or, for base 0, only if there is none yet).
  const stored =
    base === 0
      ? await db
          .prepare("INSERT INTO nova_profiles (account_id, data, version, updated, saved) VALUES (?, ?, 1, ?, ?) ON CONFLICT(account_id) DO NOTHING RETURNING version")
          .bind(id, text, updated, saved)
          .first<{ version: number }>()
      : await db
          .prepare("UPDATE nova_profiles SET data = ?, version = version + 1, updated = ?, saved = ? WHERE account_id = ? AND version = ? RETURNING version")
          .bind(text, updated, saved, id, base)
          .first<{ version: number }>();
  if (!stored) {
    const row = await read();
    logLine(id, method, size, row?.version ?? null, 409);
    return json({ error: "conflict", profile: row ? profileOf(row) : null }, 409, row ? etag(row.version) : {});
  }
  logLine(id, method, size, stored.version, 200);
  return json({ version: stored.version, updated, saved }, 200, etag(stored.version));
}
