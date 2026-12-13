/**
 * Nova's natural voice: POST /copilot/tts on api.oceanlive.org.
 *
 * Nova sends the short reply it is about to say (a command confirmation, a copilot answer, a navigation prompt) and
 * gets back spoken audio (MP3, which Android's MediaPlayer plays on every version Nova runs on). Speech is made by
 * Cloudflare Workers AI (binding AI, model TTS_MODEL, Deepgram Aura 2, English). Without the server, or offline, Nova
 * speaks with its offline voice instead.
 *
 *   POST /copilot/tts
 *   Authorization: Bearer <session token>   (the same Ocean Live session as /copilot)
 *   Content-Type: application/json
 *   {"text": "Opening Media.", "voice": "luna", "cache": true}
 *     voice optional, from TTS_VOICES (default TTS_DEFAULT_VOICE); cache optional, see Cache below
 *   200 audio/mpeg (the MP3), X-Tts-Cache: hit | miss
 *   400 bad_request | bad_text | bad_voice, 401 signin_required, 404 not_found (COPILOT_TTS or COPILOT off),
 *   405 method, 413 too_long, 429 rate_limited {reason}, 502/503 tts_unavailable {reason}
 *
 * Auth and access as /copilot/stt: signed-in accounts only, the COPILOT_ACCOUNTS allow-list and the admin
 * `limit:<account>` "0" override apply, and COPILOT must be on too.
 *
 * Cache: the same (voice, text) gives the same audio, so a short reply's MP3 is kept in the Workers Cache API for 30
 * days, keyed by the SHA-256 of model, voice and text (never the text itself). "Okay.", "Opening Media." and friends
 * cost nothing after the first time. Only short texts are kept (TTS_CACHE_MAX_CHARS or fewer, the fixed replies),
 * unless the request says otherwise: "cache": true keeps a longer fixed reply, "cache": false keeps nothing. So a
 * one-off copilot answer is not stored as audio. A cache hit still counts against the account's and the network's
 * daily requests, not the month's characters.
 *
 * Limits, counted atomically in D1 (copilot_counters, as stt.ts): COPILOT_TTS_DAILY requests per account per UTC day
 * (t:a:<account>:<day>), COPILOT_TTS_IP_DAILY per network per day (t:ip:<hash>:<day>), and COPILOT_TTS_MONTHLY_CHARS
 * characters sent to the model per calendar month across accounts (t:ch:<month>, a hard cap). The characters are
 * reserved before the call and given back if the request is refused or the call fails outright; after a timeout or
 * an empty reply they stay counted (the model ran and is billed).
 *
 * Privacy: the text is never stored in D1 or logged; only the audio of short replies sits in the cache, under a hash.
 * One log line per request: the account ID, the text's length, cache hit, miss or off, the model's time and the status.
 */
import { bearer, clientNetwork, sessionAccount, sha256Hex } from "./auth";
import { intVar, type Env } from "./index";

export interface TtsEnv {
  /** "true" turns POST /copilot/tts on (COPILOT must be "true" too). Off when unset (404). */
  COPILOT_TTS?: string;
  /** Speech requests per account per UTC day (cache hits included). Default 500. */
  COPILOT_TTS_DAILY?: string;
  /** Speech requests per network (IP) per UTC day, across accounts. Default 2000. */
  COPILOT_TTS_IP_DAILY?: string;
  /** Characters sent to the model per calendar month (UTC), across accounts. Then 503 until next month. Default 300000. */
  COPILOT_TTS_MONTHLY_CHARS?: string;
}

export const TTS_MODEL = "@cf/deepgram/aura-2-en";
/** The voices Nova may ask for (a few of Aura 2's English speakers, clear over road noise). */
export const TTS_VOICES = [
  "luna",
  "asteria",
  "athena",
  "hera",
  "orion",
  "apollo",
  "arcas",
  "zeus",
] as const;
export const TTS_DEFAULT_VOICE = "luna";
/** Longest text, in characters (a spoken reply is a sentence or two; copilot speech is kept short). */
export const TTS_MAX_CHARS = 600;
/** Largest request body (the JSON around the text). */
export const TTS_MAX_BODY = 8 * 1024;
/** Longest the model may take before the request gives up with 502. */
export const TTS_TIMEOUT_MS = 15_000;
/** How long a clip stays in the cache. */
export const TTS_CACHE_SECONDS = 30 * 86_400;
/** Longest text cached without being asked to (the fixed replies are shorter; copilot answers mostly longer). */
export const TTS_CACHE_MAX_CHARS = 80;
/** Largest audio accepted from the model (600 characters of speech is well under this). */
export const TTS_MAX_AUDIO = 4 * 1024 * 1024;

const DEFAULT_DAILY = 500;
const DEFAULT_IP_DAILY = 2000;
const DEFAULT_MONTHLY_CHARS = 300_000;

const TIMEOUT = new Error("timeout");

/** Account counter key prefix (deleted with the account, see auth.ts). */
export const ttsCounterKeys = (account: string) => [`t:a:${account}:`];

/** The text as it is spoken and hashed: control characters and runs of spaces become one space, trimmed. */
export function cleanTtsText(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim();
}

/** The voice to use: a known one (any case), the default when none is given, null for an unknown one. */
export function ttsVoice(voice: unknown): string | null {
  if (voice === undefined || voice === null || voice === "")
    return TTS_DEFAULT_VOICE;
  if (typeof voice !== "string") return null;
  const v = voice.trim().toLowerCase();
  return (TTS_VOICES as readonly string[]).includes(v) ? v : null;
}

/** Whether a clip is kept in the cache: as the request asks ("cache": true or false), else only a short text. */
export function ttsCacheable(chars: number, asked: unknown): boolean {
  if (asked === true) return true;
  if (asked === false) return false;
  return chars <= TTS_CACHE_MAX_CHARS;
}

/** The cache key for a clip: a URL holding only the hash of model, voice and text. */
export async function ttsCacheKey(
  origin: string,
  voice: string,
  text: string,
): Promise<string> {
  return `${origin}/copilot/tts/clip/${await sha256Hex(`${TTS_MODEL}|${voice}|${text}`)}`;
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function audio(
  bytes: Uint8Array | ArrayBuffer,
  cache: "hit" | "miss",
): Response {
  return new Response(bytes, {
    status: 200,
    headers: {
      "content-type": "audio/mpeg",
      "cache-control": "no-store",
      "x-tts-cache": cache,
    },
  });
}

/** Reads a stream into bytes; null past TTS_MAX_AUDIO. */
async function readAll(
  stream: ReadableStream<Uint8Array>,
): Promise<Uint8Array | null> {
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > TTS_MAX_AUDIO) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    parts.push(value);
  }
  const all = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    all.set(p, o);
    o += p.byteLength;
  }
  return all;
}

/** The model's answer as bytes: a stream (Aura's binding), bytes, a Response, or {audio: base64} (older TTS models). */
export async function ttsBytes(out: unknown): Promise<Uint8Array | null> {
  if (!out) return null;
  if (out instanceof Uint8Array) return out;
  if (out instanceof ArrayBuffer) return new Uint8Array(out);
  if (out instanceof ReadableStream)
    return readAll(out as ReadableStream<Uint8Array>);
  if (out instanceof Response) return out.body ? readAll(out.body) : null;
  const b64 = (out as { audio?: unknown }).audio;
  if (typeof b64 === "string") {
    try {
      const s = atob(b64);
      const bytes = new Uint8Array(s.length);
      for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
      return bytes;
    } catch {
      return null;
    }
  }
  return null;
}

const COUNTER_SQL =
  "INSERT INTO copilot_counters (key, n, expires) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET n = n + excluded.n RETURNING n";

/** The only log line: account, text length, cache, server time, status. Never the text, IP or voice. */
function logLine(
  account: string | null,
  chars: number,
  cache: string,
  ms: number,
  status: number,
) {
  console.log(
    JSON.stringify({ event: "copilot_tts", account, chars, cache, ms, status }),
  );
}

/** POST /copilot/tts. See the file comment. */
export async function handleTts(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  if (env.COPILOT_TTS !== "true" || env.COPILOT !== "true")
    return json({ error: "not_found" }, 404);
  if (request.method !== "POST") return json({ error: "method" }, 405);
  const db = env.LOG_DB;
  if (!env.AI || !db)
    return json({ error: "tts_unavailable", reason: "not_configured" }, 503);
  const clock = env.ASK_NOW ?? Date.now;
  const t0 = clock();
  const elapsed = () => Math.max(0, Math.round(clock() - t0));

  let chars = 0;
  let cache = "-";
  let accountId: string | null = null;
  const done = (res: Response, ms = 0) => {
    logLine(accountId, chars, cache, ms, res.status);
    return res;
  };

  // Accounts only (the body is not read before the account is known).
  const account = await sessionAccount(request, env, bearer(request));
  if (!account) return done(json({ error: "signin_required" }, 401));
  accountId = account.id;
  const limited = (reason: string) =>
    json({ error: "rate_limited", reason }, 429);
  const allow = (env.COPILOT_ACCOUNTS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (allow.length && !allow.includes(account.id))
    return done(limited("not_enabled"));
  const override = await env.ASK_KV.get(`limit:${account.id}`);
  if (override !== null && intVar(override, NaN) === 0)
    return done(limited("blocked"));

  // The request: {"text", "voice"?}, checked before anything is counted.
  const declared = parseInt(request.headers.get("Content-Length") ?? "0", 10);
  if (declared > TTS_MAX_BODY) return done(json({ error: "too_long" }, 413));
  let raw: string;
  try {
    raw = await request.text();
  } catch {
    return done(json({ error: "bad_request" }, 400));
  }
  if (raw.length > TTS_MAX_BODY) return done(json({ error: "too_long" }, 413));
  let body: { text?: unknown; voice?: unknown; cache?: unknown } | null;
  try {
    body = JSON.parse(raw);
  } catch {
    return done(json({ error: "bad_request" }, 400));
  }
  if (!body || typeof body !== "object" || typeof body.text !== "string")
    return done(json({ error: "bad_text" }, 400));
  const text = cleanTtsText(body.text);
  chars = text.length;
  if (!text) return done(json({ error: "bad_text" }, 400));
  if (text.length > TTS_MAX_CHARS)
    return done(json({ error: "too_long" }, 413));
  const voice = ttsVoice(body.voice);
  if (!voice)
    return done(json({ error: "bad_voice", voices: TTS_VOICES }, 400));

  // Daily counters first (cache hits count too, so a loop on one phrase is still limited).
  const now = clock();
  const day = new Date(now).toISOString().slice(0, 10);
  const dayEnds = new Date(
    Date.parse(`${day}T00:00:00Z`) + 2 * 86_400_000,
  ).toISOString();
  const monthEnds = new Date(
    Date.parse(`${day}T00:00:00Z`) + 40 * 86_400_000,
  ).toISOString();
  const monthKey = `t:ch:${day.slice(0, 7)}`;
  const ipKey = `t:ip:${(await sha256Hex(`${env.IP_SALT ?? ""}|${clientNetwork(request)}`)).slice(0, 24)}:${day}`;
  let counted: D1Result<{ n: number }>[];
  try {
    counted = await db.batch<{ n: number }>([
      db.prepare(COUNTER_SQL).bind(`t:a:${account.id}:${day}`, 1, dayEnds),
      db.prepare(COUNTER_SQL).bind(ipKey, 1, dayEnds),
    ]);
  } catch {
    return done(json({ error: "tts_unavailable", reason: "counters" }, 503));
  }
  const value = (r: D1Result<{ n: number }> | undefined) =>
    r?.results?.[0]?.n ?? 0;
  if (value(counted[0]) > intVar(env.COPILOT_TTS_DAILY, DEFAULT_DAILY))
    return done(limited("daily_limit"));
  if (value(counted[1]) > intVar(env.COPILOT_TTS_IP_DAILY, DEFAULT_IP_DAILY))
    return done(limited("network"));

  // The cache: the same voice and text, made before (short replies only, see the file comment).
  const key = await ttsCacheKey(new URL(request.url).origin, voice, text);
  const cacheable = ttsCacheable(text.length, body.cache);
  const store: Cache | null =
    cacheable && typeof caches !== "undefined" ? caches.default : null;
  try {
    const hit = store ? await store.match(key) : undefined;
    if (hit) {
      cache = "hit";
      return done(audio(await hit.arrayBuffer(), "hit"), elapsed());
    }
  } catch {
    // A cache that can't be read is a miss.
  }
  cache = cacheable ? "miss" : "off";

  // The month's characters: reserved now, given back on a refusal or a failed call. A hard cap.
  let month: D1Result<{ n: number }>;
  try {
    month = await db
      .prepare(COUNTER_SQL)
      .bind(monthKey, text.length, monthEnds)
      .all<{ n: number }>();
  } catch {
    return done(json({ error: "tts_unavailable", reason: "counters" }, 503));
  }
  const unreserve = async () => {
    try {
      await db
        .prepare(COUNTER_SQL)
        .bind(monthKey, -text.length, monthEnds)
        .run();
    } catch {
      // Best effort: a failed write never fails the request.
    }
  };
  if (
    value(month) > intVar(env.COPILOT_TTS_MONTHLY_CHARS, DEFAULT_MONTHLY_CHARS)
  ) {
    await unreserve();
    return done(json({ error: "tts_unavailable", reason: "budget" }, 503));
  }

  // The model: text in, MP3 out.
  const ai = env.AI as unknown as {
    run(model: string, input: Record<string, unknown>): Promise<unknown>;
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const run = ai.run(TTS_MODEL, { text, speaker: voice, encoding: "mp3" });
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(TIMEOUT), TTS_TIMEOUT_MS);
    });
    const bytes = await ttsBytes(await Promise.race([run, timeout]));
    const ms = elapsed();
    // Nothing usable came back: the model ran (and is billed), so the characters stay counted.
    if (!bytes || bytes.byteLength === 0)
      return done(
        json({ error: "tts_unavailable", reason: "upstream" }, 502),
        ms,
      );
    if (store) {
      const kept = new Response(bytes.slice(), {
        headers: {
          "content-type": "audio/mpeg",
          "cache-control": `public, max-age=${TTS_CACHE_SECONDS}`,
        },
      });
      ctx.waitUntil(store.put(key, kept).catch(() => undefined));
    }
    return done(audio(bytes, "miss"), ms);
  } catch (e) {
    const ms = elapsed();
    const timedOut = e === TIMEOUT;
    // A timeout doesn't stop the model (billed): its characters stay counted. An outright failure gives them back.
    if (!timedOut) ctx.waitUntil(unreserve());
    // Never the error's message: it could echo the text.
    return done(
      json(
        { error: "tts_unavailable", reason: timedOut ? "timeout" : "upstream" },
        502,
      ),
      ms,
    );
  } finally {
    if (timer) clearTimeout(timer);
  }
}
