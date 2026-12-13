/**
 * Nova's speech-to-text for the voice copilot: POST /copilot/stt on api.oceanlive.org.
 *
 * Nova records what the driver says after "Hey Nova", trims leading and trailing silence, and sends it here as a WAV
 * file (16 kHz, mono, PCM16, at most 30 s); the reply is the text, which Nova then sends to POST /copilot as the
 * question. Transcription runs on Cloudflare Workers AI (binding AI, model STT_MODEL, Whisper large v3 turbo).
 *
 *   POST /copilot/stt?lang=en&device=<AppLibrary id, 32 hex>
 *   Authorization: Bearer <session token>   (the same Ocean Live session as /copilot)
 *   Content-Type: audio/wav
 *   X-Nova-Version, Accept-Language
 *   200 {"text": "...", "ms": <server ms for this request>}  (text is "" when nothing was said)
 * `device` is accepted for the contract but not used or logged; a missing or malformed `lang` means auto-detect.
 *   400 bad_audio, 401 signin_required, 404 not_found (COPILOT_STT or COPILOT not "true"), 405 method,
 *   413 too_long, 429 rate_limited {reason}, 502/503 stt_unavailable {reason}
 *
 * Auth and access as /copilot: signed-in accounts only, the COPILOT_ACCOUNTS allow-list and the admin `limit:<account>`
 * "0" override apply, and COPILOT must be on too. The WAV header (RIFF/WAVE, PCM, 16 kHz, mono, 16-bit) and the size
 * are checked before the model is called.
 *
 * Limits, counted atomically in D1 (copilot_counters, the same INSERT ... ON CONFLICT ... RETURNING as copilot.ts):
 * COPILOT_STT_DAILY requests per account per UTC day (key s:a:<account>:<day>), COPILOT_STT_IP_DAILY per network per
 * day (s:ip:<hash>:<day>), and COPILOT_STT_MONTHLY_MINUTES of audio per calendar month across accounts
 * (s:sec:<month>, in seconds; a hard cap). The audio's seconds are reserved before the call and given back if the
 * request is refused or the call fails outright; after a timeout or a malformed reply they stay counted, since the
 * model ran (or is still running) and is billed.
 *
 * Privacy: the audio and the text are never stored or logged. One log line per request (console, Workers Logs): the
 * account ID, the audio's duration, the model's time and the status. Nothing else (no IP, device, language or text).
 */
import { bearer, clientNetwork, sessionAccount, sha256Hex } from "./auth";
import { intVar, type Env } from "./index";

export interface SttEnv {
  /** "true" turns POST /copilot/stt on (COPILOT must be "true" too). Default off (404). */
  COPILOT_STT?: string;
  /** Speech-to-text requests per account per UTC day. Default 100. */
  COPILOT_STT_DAILY?: string;
  /** Speech-to-text requests per network (IP) per UTC day, across accounts. Default 400. */
  COPILOT_STT_IP_DAILY?: string;
  /** Minutes of audio per calendar month (UTC), across accounts. Then 503 until the next month. Default 600. */
  COPILOT_STT_MONTHLY_MINUTES?: string;
  /** Workers AI binding ([ai] in wrangler.toml). Without it 503 stt_unavailable. */
  AI?: Ai;
}

export const STT_MODEL = "@cf/openai/whisper-large-v3-turbo";
export const STT_SAMPLE_RATE = 16_000;
/** Longest audio accepted, in seconds (plus STT_SLACK_SECONDS for the recorder's rounding). */
export const STT_MAX_SECONDS = 30;
const STT_SLACK_SECONDS = 0.25;
/** Bytes per second of 16 kHz mono PCM16. */
const BYTES_PER_SECOND = STT_SAMPLE_RATE * 2;
/** Largest body: 30 s of audio plus room for the header and extra chunks (about 1 MB). */
export const STT_MAX_BODY = Math.ceil((STT_MAX_SECONDS + STT_SLACK_SECONDS) * BYTES_PER_SECOND) + 4096;
/** Shorter than this (after Nova's trimming) holds no words: "" without calling the model. */
export const STT_MIN_SECONDS = 0.1;
/** Longest the model may take before the request gives up with 502. */
export const STT_TIMEOUT_MS = 20_000;
/** Longest text returned (Whisper on 30 s of speech gives far less). */
export const STT_MAX_TEXT = 2000;

const DEFAULT_DAILY = 100;
const DEFAULT_IP_DAILY = 400;
const DEFAULT_MONTHLY_MINUTES = 600;

/** The timeout's own rejection (an error from the model that happens to say "timeout" is still "upstream"). */
const TIMEOUT = new Error("timeout");

const WAV_TYPES = new Set(["audio/wav", "audio/x-wav", "audio/wave", "audio/vnd.wave"]);

export class BadAudio extends Error {}
export class TooLong extends Error {}

export interface WavInfo {
  /** Offset and length of the PCM samples in the file. */
  dataOffset: number;
  dataBytes: number;
  seconds: number;
}

/**
 * Checks a WAV file: RIFF/WAVE, a "fmt " chunk with PCM (format 1), 1 channel, 16 kHz, 16 bits, then a "data" chunk.
 * Throws BadAudio for anything else and TooLong past STT_MAX_SECONDS. A data size larger than the file (streaming
 * writers leave 0xFFFFFFFF there) is cut to what the file holds.
 */
export function parseWav(buf: Uint8Array): WavInfo {
  const bad = (why: string): never => {
    throw new BadAudio(why);
  };
  if (buf.length < 44) bad("short");
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const tag = (o: number) => String.fromCharCode(buf[o], buf[o + 1], buf[o + 2], buf[o + 3]);
  if (tag(0) !== "RIFF" || tag(8) !== "WAVE") bad("riff");
  let fmt = false;
  let off = 12;
  while (off + 8 <= buf.length) {
    const id = tag(off);
    const size = v.getUint32(off + 4, true);
    const body = off + 8;
    if (id === "fmt ") {
      if (size < 16 || body + 16 > buf.length) bad("fmt");
      const format = v.getUint16(body, true);
      const channels = v.getUint16(body + 2, true);
      const rate = v.getUint32(body + 4, true);
      const byteRate = v.getUint32(body + 8, true);
      const blockAlign = v.getUint16(body + 12, true);
      const bits = v.getUint16(body + 14, true);
      if (format !== 1) bad("format");
      if (channels !== 1) bad("channels");
      if (rate !== STT_SAMPLE_RATE) bad("rate");
      if (bits !== 16 || blockAlign !== 2 || byteRate !== BYTES_PER_SECOND) bad("bits");
      fmt = true;
    } else if (id === "data") {
      if (!fmt) bad("order");
      let bytes = Math.min(size, buf.length - body);
      bytes -= bytes % 2;
      if (bytes <= 0) bad("empty");
      const seconds = bytes / BYTES_PER_SECOND;
      if (seconds > STT_MAX_SECONDS + STT_SLACK_SECONDS) throw new TooLong("duration");
      return { dataOffset: body, dataBytes: bytes, seconds };
    }
    // Chunks are padded to an even length.
    off = body + size + (size % 2);
  }
  return bad(fmt ? "data" : "fmt");
}

/** Whisper's 2-letter language codes (its tokenizer's list; "jw" is Whisper's own code for Javanese). */
const WHISPER_LANGUAGES = new Set(
  ("en zh de es ru ko fr ja pt tr pl ca nl ar sv it id hi fi vi he uk el ms cs ro da hu ta no th ur hr bg lt la mi ml " +
    "cy sk te fa lv bn sr az sl kn et mk br eu is hy ne mn bs kk sq sw gl mr pa si km sn yo so af oc ka be tg sd gu am " +
    "yi lo uz fo ht ps tk nn mt sa lb my bo tl mg as tt ln ha ba jw su").split(" "),
);
/** Legacy or alternative ISO 639-1 codes (Java's Locale.getLanguage() still gives iw, in and ji) to Whisper's. */
const LANGUAGE_ALIASES: Record<string, string> = { iw: "he", in: "id", ji: "yi", nb: "no", jv: "jw" };

/**
 * The 2-letter language for Whisper: ?lang=, else Accept-Language's first tag, else none (Whisper detects it). A code
 * Whisper doesn't know is left out (auto-detect) rather than sent, so it can't fail the model call.
 */
export function sttLanguage(param: string | null, acceptLanguage: string | null): string | undefined {
  const two = (s: string | null | undefined) => {
    const m = /^([A-Za-z]{2})(?:[-_][A-Za-z0-9]{1,8})*$/.exec((s ?? "").trim());
    if (!m) return undefined;
    const code = m[1].toLowerCase();
    const lang = LANGUAGE_ALIASES[code] ?? code;
    return WHISPER_LANGUAGES.has(lang) ? lang : undefined;
  };
  if (param) return two(param);
  return two((acceptLanguage ?? "").split(",")[0]?.split(";")[0]);
}

/** Reads at most `max` bytes of the body; null when it is longer. */
async function readBody(request: Request, max: number): Promise<Uint8Array | null> {
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.byteLength;
  }
  return out;
}

function base64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

const COUNTER_SQL =
  "INSERT INTO copilot_counters (key, n, expires) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET n = n + excluded.n RETURNING n";

/** Account counter key prefix (deleted with the account, see auth.ts). */
export const sttCounterKeys = (account: string) => [`s:a:${account}:`];

/** The only log line: account, duration, server time, status. Never audio, text, IP or device. */
function logLine(account: string | null, seconds: number, ms: number, status: number) {
  console.log(JSON.stringify({ event: "copilot_stt", account, seconds: Math.round(seconds * 100) / 100, ms, status }));
}

/** POST /copilot/stt. See the file comment. */
export async function handleStt(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  if (env.COPILOT_STT !== "true" || env.COPILOT !== "true") return json({ error: "not_found" }, 404);
  if (request.method !== "POST") return json({ error: "method" }, 405);
  const db = env.LOG_DB;
  if (!env.AI || !db) return json({ error: "stt_unavailable", reason: "not_configured" }, 503);
  const clock = env.ASK_NOW ?? Date.now;
  // "ms" in the answer: the server's time for this request, from here.
  const t0 = clock();
  const elapsed = () => Math.max(0, Math.round(clock() - t0));

  let seconds = 0;
  let accountId: string | null = null;
  const done = (res: Response, ms = 0) => {
    logLine(accountId, seconds, ms, res.status);
    return res;
  };

  // Accounts only, like /copilot (the body is not read before the account is known).
  const account = await sessionAccount(request, env, bearer(request));
  if (!account) return done(json({ error: "signin_required" }, 401));
  accountId = account.id;
  const limited = (reason: string) => json({ error: "rate_limited", reason }, 429);
  const allow = (env.COPILOT_ACCOUNTS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (allow.length && !allow.includes(account.id)) return done(limited("not_enabled"));
  const override = await env.ASK_KV.get(`limit:${account.id}`);
  if (override !== null && intVar(override, NaN) === 0) return done(limited("blocked"));

  // The audio: a WAV file of the right kind and size, checked before anything is counted or the model is called.
  const type = (request.headers.get("Content-Type") ?? "").split(";")[0].trim().toLowerCase();
  if (!WAV_TYPES.has(type)) return done(json({ error: "bad_audio", reason: "content_type" }, 400));
  const declared = parseInt(request.headers.get("Content-Length") ?? "0", 10);
  if (declared > STT_MAX_BODY) return done(json({ error: "too_long" }, 413));
  const body = await readBody(request, STT_MAX_BODY);
  if (!body) return done(json({ error: "too_long" }, 413));
  let wav: WavInfo;
  try {
    wav = parseWav(body);
  } catch (e) {
    if (e instanceof TooLong) return done(json({ error: "too_long" }, 413));
    return done(json({ error: "bad_audio", ...(e instanceof BadAudio ? { reason: e.message } : {}) }, 400));
  }
  seconds = wav.seconds;
  // Nothing said (Nova trimmed it to almost nothing): no model call, nothing counted.
  if (seconds < STT_MIN_SECONDS) return done(json({ text: "", ms: elapsed() }), elapsed());

  // Limits: atomic D1 counters. The month's seconds are reserved now and given back on a refusal or a failed call.
  const now = clock();
  const day = new Date(now).toISOString().slice(0, 10);
  const dayEnds = new Date(Date.parse(`${day}T00:00:00Z`) + 2 * 86_400_000).toISOString();
  const monthEnds = new Date(Date.parse(`${day}T00:00:00Z`) + 40 * 86_400_000).toISOString();
  const monthKey = `s:sec:${day.slice(0, 7)}`;
  const ipKey = `s:ip:${(await sha256Hex(`${env.IP_SALT ?? ""}|${clientNetwork(request)}`)).slice(0, 24)}:${day}`;
  const reserve = Math.ceil(seconds);
  let counted: D1Result<{ n: number }>[];
  try {
    counted = await db.batch<{ n: number }>([
      db.prepare(COUNTER_SQL).bind(`s:a:${account.id}:${day}`, 1, dayEnds),
      db.prepare(COUNTER_SQL).bind(ipKey, 1, dayEnds),
      db.prepare(COUNTER_SQL).bind(monthKey, reserve, monthEnds),
    ]);
  } catch {
    return done(json({ error: "stt_unavailable", reason: "counters" }, 503));
  }
  const value = (i: number) => counted[i]?.results?.[0]?.n ?? 0;
  const unreserve = async () => {
    try {
      await db.prepare(COUNTER_SQL).bind(monthKey, -reserve, monthEnds).run();
    } catch {
      // Best effort: a failed write never fails the request.
    }
  };
  const refuse = async (res: Response) => {
    await unreserve();
    return done(res);
  };
  // A hard cap: a request that would take the month past it is refused (and its seconds given back).
  if (value(2) > intVar(env.COPILOT_STT_MONTHLY_MINUTES, DEFAULT_MONTHLY_MINUTES) * 60)
    return refuse(json({ error: "stt_unavailable", reason: "budget" }, 503));
  if (value(0) > intVar(env.COPILOT_STT_DAILY, DEFAULT_DAILY)) return refuse(limited("daily_limit"));
  if (value(1) > intVar(env.COPILOT_STT_IP_DAILY, DEFAULT_IP_DAILY)) return refuse(limited("network"));

  // The model: base64 WAV in, text out. vad_filter drops silence and noise Whisper would otherwise "hear" words in.
  const lang = sttLanguage(new URL(request.url).searchParams.get("lang"), request.headers.get("Accept-Language"));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const run = env.AI.run(STT_MODEL, {
      audio: base64(body),
      task: "transcribe",
      vad_filter: true,
      // One short utterance: no carry-over between segments (avoids repetition loops).
      condition_on_previous_text: false,
      ...(lang ? { language: lang } : {}),
    });
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(TIMEOUT), STT_TIMEOUT_MS);
    });
    const out = (await Promise.race([run, timeout])) as { text?: unknown } | null;
    const ms = elapsed();
    // A malformed reply: the model ran (and is billed), so its seconds stay counted.
    if (!out || typeof out.text !== "string") {
      return done(json({ error: "stt_unavailable", reason: "upstream" }, 502), ms);
    }
    const text = out.text.replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim().slice(0, STT_MAX_TEXT);
    return done(json({ text, ms }), ms);
  } catch (e) {
    const ms = elapsed();
    const timedOut = e === TIMEOUT;
    // A timeout doesn't cancel env.AI.run: the model still runs and is billed, so its seconds stay counted. A call that
    // failed outright gives them back.
    if (!timedOut) ctx.waitUntil(unreserve());
    // Never the error's message: it could echo the request.
    return done(json({ error: "stt_unavailable", reason: timedOut ? "timeout" : "upstream" }, 502), ms);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
