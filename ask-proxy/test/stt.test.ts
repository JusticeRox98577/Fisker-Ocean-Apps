import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import worker, { type Env } from "../src/index";
import { parseWav, STT_MAX_BODY, STT_MODEL, STT_TIMEOUT_MS, sttLanguage } from "../src/stt";

const API = "https://api.oceanlive.org";
const DEVICE = "0123456789abcdef0123456789abcdef";
const db = () => env.LOG_DB!;

let n = 0;
const uniq = () => `${Date.now().toString(36)}${++n}`;
const ip = () => `203.0.113.${(++n % 250) + 1}`;
/** A clock in its own month, so the monthly and daily counters start at 0 in every test. */
const ownMonth = () => {
  const t = Date.UTC(2100 + (++n % 800), n % 12, 15, 12);
  return () => t;
};

async function sha256Hex(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function account() {
  const id = crypto.randomUUID();
  const token = `tok_${crypto.randomUUID().replace(/-/g, "")}`;
  const now = new Date().toISOString();
  await db().batch([
    db().prepare("INSERT INTO accounts (id, email, name, created, last_seen) VALUES (?, ?, NULL, ?, ?)").bind(id, `${id}@example.com`, now, now),
    db()
      .prepare("INSERT INTO sessions (token_hash, account_id, created, last_used, expires) VALUES (?, ?, ?, ?, ?)")
      .bind(await sha256Hex(token), id, now, now, new Date(Date.now() + 86_400_000).toISOString()),
  ]);
  return { id, auth: { Authorization: `Bearer ${token}` } };
}

interface WavOpts {
  seconds?: number;
  rate?: number;
  channels?: number;
  bits?: number;
  format?: number;
  /** Extra chunk before "data" (e.g. LIST). */
  extra?: boolean;
  /** Write 0xFFFFFFFF as the data size (streaming writers). */
  openSize?: boolean;
  riff?: string;
}

function wav(o: WavOpts = {}): Uint8Array {
  const rate = o.rate ?? 16000;
  const channels = o.channels ?? 1;
  const bits = o.bits ?? 16;
  const block = channels * (bits / 8);
  const dataBytes = Math.round((o.seconds ?? 1) * rate) * block;
  const extra = o.extra ? 8 + 5 + 1 : 0; // "LIST", size 5, 5 bytes + 1 pad
  const buf = new Uint8Array(44 + extra + dataBytes);
  const v = new DataView(buf.buffer);
  const put = (off: number, s: string) => [...s].forEach((c, i) => (buf[off + i] = c.charCodeAt(0)));
  put(0, o.riff ?? "RIFF");
  v.setUint32(4, buf.length - 8, true);
  put(8, "WAVE");
  put(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, o.format ?? 1, true);
  v.setUint16(22, channels, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * block, true);
  v.setUint16(32, block, true);
  v.setUint16(34, bits, true);
  let off = 36;
  if (o.extra) {
    put(off, "LIST");
    v.setUint32(off + 4, 5, true);
    off += 14;
  }
  put(off, "data");
  v.setUint32(off + 4, o.openSize ? 0xffffffff : dataBytes, true);
  // A quiet tone, so the samples aren't all zero.
  for (let i = off + 8; i + 1 < buf.length; i += 2) v.setInt16(i, Math.round(1000 * Math.sin(i / 20)), true);
  return buf;
}

function b64(bytes: Uint8Array) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function ai(reply: (input: Record<string, unknown>) => unknown = () => ({ text: " find a charger with coffee ", word_count: 4 })) {
  const calls: { model: string; input: Record<string, any> }[] = [];
  const run = vi.fn(async (model: string, input: Record<string, unknown>) => {
    calls.push({ model, input });
    return reply(input);
  });
  return { binding: { run } as unknown as Ai, calls, run };
}

function server(vars: Partial<Env> = {}) {
  const e: Env = { ...env, ANTHROPIC_API_KEY: "test", COPILOT: "true", COPILOT_STT: "true", ASK_NOW: ownMonth(), ...vars };
  return async (url: string, init: RequestInit = {}) => {
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request(url, init), e, ctx);
    await waitOnExecutionContext(ctx);
    return res;
  };
}
type Call = ReturnType<typeof server>;

function send(call: Call, auth: Record<string, string>, body: Uint8Array = wav(), opts: { query?: string; headers?: Record<string, string>; net?: string } = {}) {
  return call(`${API}/copilot/stt${opts.query ?? `?lang=en&device=${DEVICE}`}`, {
    method: "POST",
    headers: { "Content-Type": "audio/wav", "X-Nova-Version": "1.9.0", "Accept-Language": "en-US", "CF-Connecting-IP": opts.net ?? ip(), ...auth, ...opts.headers },
    body,
  });
}

describe("POST /copilot/stt", () => {
  it("is off unless COPILOT_STT and COPILOT are true", async () => {
    const a = await account();
    const m = ai();
    for (const vars of [{ COPILOT_STT: "false" }, { COPILOT_STT: undefined }, { COPILOT: "false" }]) {
      const res = await send(server({ AI: m.binding, ...vars }), a.auth);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "not_found" });
    }
    expect(m.run).not.toHaveBeenCalled();
  });

  it("POST only, accounts only, and 503 without the AI binding", async () => {
    const a = await account();
    const m = ai();
    expect((await server({ AI: m.binding })(`${API}/copilot/stt`, { headers: a.auth })).status).toBe(405);
    const res = await send(server({ AI: m.binding }), {});
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "signin_required" });
    const bogus = await send(server({ AI: m.binding }), { Authorization: "Bearer tok_doesnotexist0000000000000000" });
    expect(bogus.status).toBe(401);
    const off = await send(server({ AI: undefined }), a.auth);
    expect(off.status).toBe(503);
    expect(await off.json()).toEqual({ error: "stt_unavailable", reason: "not_configured" });
    expect(m.run).not.toHaveBeenCalled();
  });

  it("transcribes: base64 WAV to Whisper with the language and VAD, returns {text, ms}", async () => {
    const a = await account();
    const m = ai();
    const audio = wav({ seconds: 2.5 });
    const res = await send(server({ AI: m.binding }), a.auth, audio);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const out = (await res.json()) as { text: string; ms: number };
    expect(out.text).toBe("find a charger with coffee");
    expect(typeof out.ms).toBe("number");
    expect(out.ms).toBeGreaterThanOrEqual(0);
    expect(Object.keys(out).sort()).toEqual(["ms", "text"]);
    expect(m.calls).toHaveLength(1);
    expect(m.calls[0].model).toBe(STT_MODEL);
    expect(m.calls[0].model).toBe("@cf/openai/whisper-large-v3-turbo");
    expect(m.calls[0].input).toEqual({ audio: b64(audio), task: "transcribe", vad_filter: true, condition_on_previous_text: false, language: "en" });
  });

  it("language: ?lang, else Accept-Language, else none (auto-detect); bad values are ignored", async () => {
    const a = await account();
    const m = ai();
    const call = server({ AI: m.binding });
    await send(call, a.auth, wav(), { query: `?lang=DE&device=${DEVICE}` });
    await send(call, a.auth, wav(), { query: `?device=${DEVICE}`, headers: { "Accept-Language": "fr-CA,fr;q=0.9,en;q=0.5" } });
    await send(call, a.auth, wav(), { query: "", headers: { "Accept-Language": "" } });
    await send(call, a.auth, wav(), { query: "?lang=english" });
    // Java's legacy codes are mapped; a code Whisper doesn't know is left out (auto-detect), not sent.
    await send(call, a.auth, wav(), { query: `?lang=iw&device=${DEVICE}` });
    await send(call, a.auth, wav(), { query: `?lang=xx&device=${DEVICE}` });
    expect(m.calls.map((c) => c.input.language)).toEqual(["de", "fr", undefined, undefined, "he", undefined]);
    expect("language" in m.calls[5].input).toBe(false);
    expect(sttLanguage("in", null)).toBe("id");
    expect(sttLanguage("ji", null)).toBe("yi");
    expect(sttLanguage("nb-NO", null)).toBe("no");
    expect(sttLanguage(null, "zz-ZZ")).toBeUndefined();
    expect(sttLanguage(null, "nl")).toBe("nl");
    expect(sttLanguage(null, "*")).toBeUndefined();
    expect(sttLanguage("pt-BR", null)).toBe("pt");
  });

  it("empty text when nothing was said, and without a model call for audio under 0.1 s", async () => {
    const a = await account();
    const m = ai(() => ({ text: "   " }));
    const call = server({ AI: m.binding });
    let res = await send(call, a.auth, wav({ seconds: 1 }));
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).text).toBe("");
    res = await send(call, a.auth, wav({ seconds: 0.05 }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ text: "", ms: 0 });
    expect(m.run).toHaveBeenCalledTimes(1);
  });

  it("checks the WAV before calling the model: 400 bad_audio", async () => {
    const a = await account();
    const m = ai();
    const call = server({ AI: m.binding });
    const cases: [Uint8Array, string?][] = [
      [wav({ riff: "RIFX" })],
      [wav({ channels: 2 })],
      [wav({ rate: 44100 })],
      [wav({ rate: 8000 })],
      [wav({ bits: 8 })],
      [wav({ format: 3, bits: 32 })],
      [new Uint8Array(20)],
      [wav({ seconds: 0 })],
      [new TextEncoder().encode("RIFF____WAVEnot a wav file at all, just some text here.")],
    ];
    for (const [body] of cases) {
      const res = await send(call, a.auth, body);
      expect(res.status).toBe(400);
      expect(((await res.json()) as any).error).toBe("bad_audio");
    }
    const wrongType = await send(call, a.auth, wav(), { headers: { "Content-Type": "audio/ogg" } });
    expect(wrongType.status).toBe(400);
    expect(await wrongType.json()).toEqual({ error: "bad_audio", reason: "content_type" });
    expect(m.run).not.toHaveBeenCalled();
  });

  it("accepts audio/x-wav, extra chunks and an open-ended data size", async () => {
    const a = await account();
    const m = ai();
    const call = server({ AI: m.binding });
    expect((await send(call, a.auth, wav(), { headers: { "Content-Type": "audio/x-wav; codecs=1" } })).status).toBe(200);
    expect((await send(call, a.auth, wav({ extra: true }))).status).toBe(200);
    expect((await send(call, a.auth, wav({ openSize: true }))).status).toBe(200);
    expect(m.run).toHaveBeenCalledTimes(3);
  });

  it("413 too_long past 30 s or ~1 MB", async () => {
    const a = await account();
    const m = ai();
    const call = server({ AI: m.binding });
    expect((await send(call, a.auth, wav({ seconds: 30 }))).status).toBe(200);
    let res = await send(call, a.auth, wav({ seconds: 31 }));
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: "too_long" });
    // A body past the limit, whatever is in it.
    const big = new Uint8Array(STT_MAX_BODY + 1);
    big.set(wav({ seconds: 1 }).subarray(0, 44));
    res = await send(call, a.auth, big);
    expect(res.status).toBe(413);
    expect(m.run).toHaveBeenCalledTimes(1);
  });

  it("the copilot's allow-list and the admin block apply", async () => {
    const a = await account();
    const other = await account();
    const m = ai();
    const call = server({ AI: m.binding, COPILOT_ACCOUNTS: ` ${other.id} , x ` });
    let res = await send(call, a.auth);
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: "rate_limited", reason: "not_enabled" });
    expect((await send(call, other.auth)).status).toBe(200);

    await env.ASK_KV.put(`limit:${other.id}`, "0");
    res = await send(call, other.auth);
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: "rate_limited", reason: "blocked" });
    await env.ASK_KV.put(`limit:${other.id}`, "5");
    expect((await send(call, other.auth)).status).toBe(200);
    expect(m.run).toHaveBeenCalledTimes(2);
  });

  it("per-account daily cap (COPILOT_STT_DAILY)", async () => {
    const a = await account();
    const b = await account();
    const m = ai();
    const call = server({ AI: m.binding, COPILOT_STT_DAILY: "2" });
    expect((await send(call, a.auth)).status).toBe(200);
    expect((await send(call, a.auth)).status).toBe(200);
    const res = await send(call, a.auth);
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: "rate_limited", reason: "daily_limit" });
    expect((await send(call, b.auth)).status).toBe(200);
    expect(m.run).toHaveBeenCalledTimes(3);
  });

  it("per-network daily cap (COPILOT_STT_IP_DAILY)", async () => {
    const a = await account();
    const b = await account();
    const m = ai();
    const call = server({ AI: m.binding, COPILOT_STT_IP_DAILY: "1" });
    const net = `198.18.${++n % 250}.7`;
    expect((await send(call, a.auth, wav(), { net })).status).toBe(200);
    const res = await send(call, b.auth, wav(), { net });
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: "rate_limited", reason: "network" });
    // The refused request never reached the model.
    expect(m.run).toHaveBeenCalledTimes(1);
  });

  it("monthly audio cap (COPILOT_STT_MONTHLY_MINUTES), counted in seconds", async () => {
    const a = await account();
    const m = ai();
    const clock = ownMonth();
    const month = new Date(clock()).toISOString().slice(0, 7);
    const call = server({ AI: m.binding, ASK_NOW: clock, COPILOT_STT_MONTHLY_MINUTES: "1" });
    for (let i = 0; i < 2; i++) expect((await send(call, a.auth, wav({ seconds: 24.2 }))).status).toBe(200);
    // A hard cap: 50 s + 25 s would pass 60 s, so it is refused and its seconds given back ...
    const res = await send(call, a.auth, wav({ seconds: 24.2 }));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "stt_unavailable", reason: "budget" });
    const sec = async () => (await db().prepare("SELECT n FROM copilot_counters WHERE key = ?").bind(`s:sec:${month}`).first<{ n: number }>())?.n;
    expect(await sec()).toBe(50);
    // ... while one that still fits goes through.
    expect((await send(call, a.auth, wav({ seconds: 10 }))).status).toBe(200);
    expect(await sec()).toBe(60);
    expect((await send(call, a.auth, wav({ seconds: 1 }))).status).toBe(503);
    expect(await sec()).toBe(60);
    expect(m.run).toHaveBeenCalledTimes(3);
  });

  it("502 stt_unavailable when the model fails, and its seconds are given back", async () => {
    const a = await account();
    const clock = ownMonth();
    const month = new Date(clock()).toISOString().slice(0, 7);
    const m = ai(() => {
      throw new Error("AiError: something with the transcript in it");
    });
    let res = await send(server({ AI: m.binding, ASK_NOW: clock }), a.auth, wav({ seconds: 3 }));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "stt_unavailable", reason: "upstream" });
    const row = await db().prepare("SELECT n FROM copilot_counters WHERE key = ?").bind(`s:sec:${month}`).first<{ n: number }>();
    expect(row?.n).toBe(0);

    // A malformed reply: the model ran and is billed, so its seconds stay counted.
    const clock2 = ownMonth();
    const month2 = new Date(clock2()).toISOString().slice(0, 7);
    const odd = ai(() => ({ nothing: true }));
    res = await send(server({ AI: odd.binding, ASK_NOW: clock2 }), a.auth, wav({ seconds: 2 }));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "stt_unavailable", reason: "upstream" });
    const row2 = await db().prepare("SELECT n FROM copilot_counters WHERE key = ?").bind(`s:sec:${month2}`).first<{ n: number }>();
    expect(row2?.n).toBe(2);
  });

  it("502 timeout when the model takes over 20 s, and its seconds stay counted (the model still runs)", async () => {
    const a = await account();
    const clock = ownMonth();
    const month = new Date(clock()).toISOString().slice(0, 7);
    const m = ai(() => new Promise(() => undefined));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const pending = send(server({ AI: m.binding, ASK_NOW: clock }), a.auth, wav({ seconds: 3 }));
      let settled = false;
      void pending.finally(() => (settled = true));
      // The D1 and KV work before the call is real I/O: keep advancing the fake clock until the request answers.
      for (let i = 0; i < 200 && !settled; i++) {
        await vi.advanceTimersByTimeAsync(STT_TIMEOUT_MS);
        await new Promise<void>((r) => queueMicrotask(r));
        if (!settled) await vi.waitFor(() => undefined, { timeout: 10, interval: 5 }).catch(() => undefined);
      }
      const res = await pending;
      expect(res.status).toBe(502);
      expect(await res.json()).toEqual({ error: "stt_unavailable", reason: "timeout" });
    } finally {
      vi.useRealTimers();
    }
    expect(m.run).toHaveBeenCalledTimes(1);
    const row = await db().prepare("SELECT n FROM copilot_counters WHERE key = ?").bind(`s:sec:${month}`).first<{ n: number }>();
    expect(row?.n).toBe(3);
  });

  it("logs only the account, duration, time and status: never the audio or the text", async () => {
    const a = await account();
    const secret = `secret-words-${uniq()}`;
    const m = ai(() => ({ text: secret }));
    const log = vi.spyOn(console, "log");
    const err = vi.spyOn(console, "error");
    const warn = vi.spyOn(console, "warn");
    try {
      const res = await send(server({ AI: m.binding }), a.auth, wav({ seconds: 2 }), { net: "192.0.2.77" });
      expect(((await res.json()) as any).text).toBe(secret);
      const lines = [...log.mock.calls, ...err.mock.calls, ...warn.mock.calls].map((c) => c.map(String).join(" "));
      const mine = lines.filter((l) => l.includes("copilot_stt"));
      expect(mine).toHaveLength(1);
      const entry = JSON.parse(mine[0]);
      expect(Object.keys(entry).sort()).toEqual(["account", "event", "ms", "seconds", "status"]);
      expect(entry).toMatchObject({ event: "copilot_stt", account: a.id, seconds: 2, status: 200 });
      for (const l of lines) {
        expect(l).not.toContain(secret);
        expect(l).not.toContain("192.0.2.77");
        expect(l).not.toContain(DEVICE);
      }
    } finally {
      log.mockRestore();
      err.mockRestore();
      warn.mockRestore();
    }
  });

  it("the account's speech-to-text counters go with the account", async () => {
    const a = await account();
    const m = ai();
    await send(server({ AI: m.binding }), a.auth);
    const count = async () => (await db().prepare("SELECT COUNT(*) AS c FROM copilot_counters WHERE key LIKE ?").bind(`s:a:${a.id}:%`).first<{ c: number }>())!.c;
    expect(await count()).toBe(1);
    const res = await server()(`${API}/account`, { method: "DELETE", headers: a.auth });
    expect(res.status).toBe(200);
    expect(await count()).toBe(0);
  });
});

describe("parseWav", () => {
  it("reads the data chunk and its duration", () => {
    const w = parseWav(wav({ seconds: 1.5 }));
    expect(w.dataOffset).toBe(44);
    expect(w.dataBytes).toBe(48000);
    expect(w.seconds).toBe(1.5);
    const x = parseWav(wav({ seconds: 1, extra: true }));
    expect(x.dataOffset).toBe(58);
    expect(x.seconds).toBe(1);
    expect(parseWav(wav({ seconds: 1, openSize: true })).seconds).toBe(1);
  });
});
