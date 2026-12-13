import {
  createExecutionContext,
  env,
  waitOnExecutionContext,
} from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import worker, { type Env } from "../src/index";
import {
  cleanTtsText,
  TTS_CACHE_MAX_CHARS,
  TTS_DEFAULT_VOICE,
  TTS_MAX_CHARS,
  TTS_MODEL,
  TTS_TIMEOUT_MS,
  ttsBytes,
  ttsCacheable,
  ttsVoice,
} from "../src/tts";

const API = "https://api.oceanlive.org";
const db = () => env.LOG_DB!;

let n = 0;
const uniq = () =>
  `${Date.now().toString(36)}-${++n}-${Math.random().toString(36).slice(2)}`;
const ip = () => `198.51.100.${(++n % 250) + 1}`;
/** A clock in its own month, so every counter starts at 0 in every test. */
const ownMonth = () => {
  const t = Date.UTC(2100 + (++n % 800), n % 12, 15, 12);
  return () => t;
};

async function sha256Hex(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function account() {
  const id = crypto.randomUUID();
  const token = `tok_${crypto.randomUUID().replace(/-/g, "")}`;
  const now = new Date().toISOString();
  await db().batch([
    db()
      .prepare(
        "INSERT INTO accounts (id, email, name, created, last_seen) VALUES (?, ?, NULL, ?, ?)",
      )
      .bind(id, `${id}@example.com`, now, now),
    db()
      .prepare(
        "INSERT INTO sessions (token_hash, account_id, created, last_used, expires) VALUES (?, ?, ?, ?, ?)",
      )
      .bind(
        await sha256Hex(token),
        id,
        now,
        now,
        new Date(Date.now() + 86_400_000).toISOString(),
      ),
  ]);
  return { id, auth: { Authorization: `Bearer ${token}` } };
}

const MP3 = new Uint8Array([0xff, 0xfb, 0x90, 0x64, 1, 2, 3, 4, 5, 6]);

/** A mock of the AI binding that answers like Aura's binding: a stream of MP3 bytes. */
function ai(
  reply: (input: Record<string, unknown>) => unknown = () =>
    new Blob([MP3]).stream(),
) {
  const calls: { model: string; input: Record<string, any> }[] = [];
  const run = vi.fn(async (model: string, input: Record<string, unknown>) => {
    calls.push({ model, input });
    return reply(input);
  });
  return { binding: { run } as unknown as Ai, calls, run };
}

function server(vars: Partial<Env> = {}) {
  const e: Env = {
    ...env,
    ANTHROPIC_API_KEY: "test",
    COPILOT: "true",
    COPILOT_TTS: "true",
    ASK_NOW: ownMonth(),
    ...vars,
  };
  return async (url: string, init: RequestInit = {}) => {
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request(url, init), e, ctx);
    await waitOnExecutionContext(ctx);
    return res;
  };
}
type Call = ReturnType<typeof server>;

function say(
  call: Call,
  auth: Record<string, string>,
  body: unknown,
  net = ip(),
) {
  return call(`${API}/copilot/tts`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "CF-Connecting-IP": net,
      ...auth,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("POST /copilot/tts", () => {
  it("is off unless COPILOT_TTS and COPILOT are true", async () => {
    const a = await account();
    const m = ai();
    for (const vars of [
      { COPILOT_TTS: "false" },
      { COPILOT_TTS: undefined },
      { COPILOT: "false" },
    ]) {
      const res = await say(server({ AI: m.binding, ...vars }), a.auth, {
        text: "Okay.",
      });
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "not_found" });
    }
    expect(m.run).not.toHaveBeenCalled();
  });

  it("POST only, accounts only, allow-list and admin block, 503 without the AI binding", async () => {
    const a = await account();
    const m = ai();
    expect(
      (
        await server({ AI: m.binding })(`${API}/copilot/tts`, {
          headers: a.auth,
        })
      ).status,
    ).toBe(405);
    const anon = await say(server({ AI: m.binding }), {}, { text: "Okay." });
    expect(anon.status).toBe(401);
    expect(await anon.json()).toEqual({ error: "signin_required" });
    const other = await say(
      server({ AI: m.binding, COPILOT_ACCOUNTS: "someone-else" }),
      a.auth,
      { text: "Okay." },
    );
    expect(other.status).toBe(429);
    expect(await other.json()).toEqual({
      error: "rate_limited",
      reason: "not_enabled",
    });
    await env.ASK_KV.put(`limit:${a.id}`, "0");
    const blocked = await say(server({ AI: m.binding }), a.auth, {
      text: "Okay.",
    });
    expect(await blocked.json()).toEqual({
      error: "rate_limited",
      reason: "blocked",
    });
    await env.ASK_KV.delete(`limit:${a.id}`);
    const off = await say(server({ AI: undefined }), a.auth, { text: "Okay." });
    expect(off.status).toBe(503);
    expect(await off.json()).toEqual({
      error: "tts_unavailable",
      reason: "not_configured",
    });
    expect(m.run).not.toHaveBeenCalled();
  });

  it("speaks: text and voice to Aura 2 as MP3, returns audio/mpeg", async () => {
    const a = await account();
    const m = ai();
    const text = `Opening Media ${uniq()}.`;
    const res = await say(server({ AI: m.binding }), a.auth, {
      text: `  ${text}\n`,
      voice: "Orion",
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("audio/mpeg");
    expect(res.headers.get("x-tts-cache")).toBe("miss");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(MP3);
    expect(m.calls).toHaveLength(1);
    expect(m.calls[0].model).toBe(TTS_MODEL);
    expect(m.calls[0].model).toBe("@cf/deepgram/aura-2-en");
    expect(m.calls[0].input).toEqual({
      text,
      speaker: "orion",
      encoding: "mp3",
    });
  });

  it("caches the same voice and text: the second request doesn't call the model", async () => {
    const a = await account();
    const m = ai();
    const call = server({ AI: m.binding });
    const text = `Okay ${uniq()}.`;
    expect((await say(call, a.auth, { text })).headers.get("x-tts-cache")).toBe(
      "miss",
    );
    const again = await say(call, a.auth, { text: `${text} ` });
    expect(again.status).toBe(200);
    expect(again.headers.get("x-tts-cache")).toBe("hit");
    expect(again.headers.get("content-type")).toBe("audio/mpeg");
    expect(new Uint8Array(await again.arrayBuffer())).toEqual(MP3);
    expect(m.run).toHaveBeenCalledTimes(1);
    // Another voice is another clip.
    expect(
      (await say(call, a.auth, { text, voice: "athena" })).headers.get(
        "x-tts-cache",
      ),
    ).toBe("miss");
    expect(m.run).toHaveBeenCalledTimes(2);
    expect(m.calls[0].input.speaker).toBe(TTS_DEFAULT_VOICE);
  });

  it("keeps only short replies as audio: a long answer is not cached unless asked", async () => {
    const a = await account();
    const m = ai();
    const call = server({ AI: m.binding });
    // A copilot answer (over TTS_CACHE_MAX_CHARS): made each time, never kept.
    const long = `Your range is about two hundred miles and the nearest fast charger is ten minutes away ${uniq()}.`;
    expect(long.length).toBeGreaterThan(TTS_CACHE_MAX_CHARS);
    expect((await say(call, a.auth, { text: long })).status).toBe(200);
    expect(
      (await say(call, a.auth, { text: long })).headers.get("x-tts-cache"),
    ).toBe("miss");
    expect(m.run).toHaveBeenCalledTimes(2);
    // A short one the client says not to keep (say, an address): not kept either.
    const short = `Go to ${uniq()}.`;
    await say(call, a.auth, { text: short, cache: false });
    expect(
      (await say(call, a.auth, { text: short, cache: false })).headers.get(
        "x-tts-cache",
      ),
    ).toBe("miss");
    expect(m.run).toHaveBeenCalledTimes(4);
    // A longer fixed reply the client marks: kept.
    const fixed = `I can't change that from here, but I can open the screen where you can change it yourself. ${uniq()}`;
    await say(call, a.auth, { text: fixed, cache: true });
    expect(
      (await say(call, a.auth, { text: fixed, cache: true })).headers.get(
        "x-tts-cache",
      ),
    ).toBe("hit");
    expect(m.run).toHaveBeenCalledTimes(5);
    expect(ttsCacheable(TTS_CACHE_MAX_CHARS, undefined)).toBe(true);
    expect(ttsCacheable(TTS_CACHE_MAX_CHARS + 1, undefined)).toBe(false);
    expect(ttsCacheable(TTS_CACHE_MAX_CHARS + 1, true)).toBe(true);
    expect(ttsCacheable(5, false)).toBe(false);
    expect(ttsCacheable(5, "yes")).toBe(true);
  });

  it("checks the request before counting or calling the model", async () => {
    const a = await account();
    const m = ai();
    const call = server({ AI: m.binding });
    const bad = async (body: unknown, status: number, error: string) => {
      const res = await say(call, a.auth, body);
      expect(res.status).toBe(status);
      expect(((await res.json()) as { error: string }).error).toBe(error);
    };
    await bad("not json", 400, "bad_request");
    await bad({}, 400, "bad_text");
    await bad({ text: 42 }, 400, "bad_text");
    await bad({ text: " \n\t " }, 400, "bad_text");
    await bad({ text: "x".repeat(TTS_MAX_CHARS + 1) }, 413, "too_long");
    await bad({ text: "Hi", voice: "darth" }, 400, "bad_voice");
    await bad({ text: "Hi", voice: 7 }, 400, "bad_voice");
    await bad(JSON.stringify({ text: "y".repeat(9000) }), 413, "too_long");
    expect(m.run).not.toHaveBeenCalled();
    const counters = await db()
      .prepare("SELECT COUNT(*) AS c FROM copilot_counters WHERE key LIKE ?")
      .bind(`t:a:${a.id}:%`)
      .first<{ c: number }>();
    expect(counters?.c).toBe(0);
  });

  it("per-account daily cap (COPILOT_TTS_DAILY), cache hits included", async () => {
    const a = await account();
    const m = ai();
    const call = server({ AI: m.binding, COPILOT_TTS_DAILY: "2" });
    const text = `Done ${uniq()}.`;
    expect((await say(call, a.auth, { text })).status).toBe(200);
    expect((await say(call, a.auth, { text })).status).toBe(200);
    const third = await say(call, a.auth, { text });
    expect(third.status).toBe(429);
    expect(await third.json()).toEqual({
      error: "rate_limited",
      reason: "daily_limit",
    });
  });

  it("per-network daily cap (COPILOT_TTS_IP_DAILY)", async () => {
    const a = await account();
    const b = await account();
    const m = ai();
    const call = server({ AI: m.binding, COPILOT_TTS_IP_DAILY: "1" });
    const net = ip();
    expect(
      (await say(call, a.auth, { text: `One ${uniq()}` }, net)).status,
    ).toBe(200);
    const res = await say(call, b.auth, { text: `Two ${uniq()}` }, net);
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({
      error: "rate_limited",
      reason: "network",
    });
  });

  it("monthly character cap (COPILOT_TTS_MONTHLY_CHARS): misses only, refusals give their characters back", async () => {
    const a = await account();
    const m = ai();
    const clock = ownMonth();
    const call = server({
      AI: m.binding,
      ASK_NOW: clock,
      COPILOT_TTS_MONTHLY_CHARS: "20",
    });
    const month = `t:ch:${new Date(clock()).toISOString().slice(0, 7)}`;
    const used = async () =>
      (
        await db()
          .prepare("SELECT n FROM copilot_counters WHERE key = ?")
          .bind(month)
          .first<{ n: number }>()
      )?.n ?? 0;
    const twelve = `ab${uniq()}`.slice(0, 12);
    expect((await say(call, a.auth, { text: twelve })).status).toBe(200);
    expect(await used()).toBe(12);
    // A hit doesn't count.
    expect(
      (await say(call, a.auth, { text: twelve })).headers.get("x-tts-cache"),
    ).toBe("hit");
    expect(await used()).toBe(12);
    const over = await say(call, a.auth, { text: `cd${uniq()}`.slice(0, 12) });
    expect(over.status).toBe(503);
    expect(await over.json()).toEqual({
      error: "tts_unavailable",
      reason: "budget",
    });
    expect(await used()).toBe(12);
    expect(m.run).toHaveBeenCalledTimes(1);
  });

  it("a failed call gives its characters back; an empty reply is 502 and stays counted", async () => {
    const a = await account();
    const clock = ownMonth();
    const month = `t:ch:${new Date(clock()).toISOString().slice(0, 7)}`;
    const used = async () =>
      (
        await db()
          .prepare("SELECT n FROM copilot_counters WHERE key = ?")
          .bind(month)
          .first<{ n: number }>()
      )?.n ?? 0;
    const failing = ai(() => {
      throw new Error("model said: secret text");
    });
    const res = await say(
      server({ AI: failing.binding, ASK_NOW: clock }),
      a.auth,
      { text: "Hello there" },
    );
    expect(res.status).toBe(502);
    const body = await res.text();
    expect(JSON.parse(body)).toEqual({
      error: "tts_unavailable",
      reason: "upstream",
    });
    expect(body).not.toContain("secret");
    expect(await used()).toBe(0);
    const empty = ai(() => new Uint8Array(0));
    const res2 = await say(
      server({ AI: empty.binding, ASK_NOW: clock }),
      a.auth,
      { text: "Hello again" },
    );
    expect(res2.status).toBe(502);
    expect(await used()).toBe(11);
  });

  it("times out after TTS_TIMEOUT_MS with 502 timeout", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const a = await account();
      const m = ai(() => new Promise(() => undefined));
      const pending = say(server({ AI: m.binding }), a.auth, {
        text: `Slow ${uniq()}`,
      });
      await vi.waitFor(() => expect(m.run).toHaveBeenCalled());
      await vi.advanceTimersByTimeAsync(TTS_TIMEOUT_MS + 10);
      const res = await pending;
      expect(res.status).toBe(502);
      expect(await res.json()).toEqual({
        error: "tts_unavailable",
        reason: "timeout",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("never logs the text", async () => {
    const a = await account();
    const m = ai();
    const log = vi.spyOn(console, "log");
    const secret = `My secret destination ${uniq()}`;
    await say(server({ AI: m.binding }), a.auth, { text: secret });
    const lines = log.mock.calls.map((c) => c.join(" "));
    log.mockRestore();
    expect(lines.some((l) => l.includes("copilot_tts"))).toBe(true);
    expect(lines.some((l) => l.includes(secret))).toBe(false);
  });

  it("pure helpers: text cleaning, voices, reading the model's answer", async () => {
    expect(cleanTtsText("  Hello\u0000\n  world\t ")).toBe("Hello world");
    expect(ttsVoice(undefined)).toBe("luna");
    expect(ttsVoice("")).toBe("luna");
    expect(ttsVoice(" ASTERIA ")).toBe("asteria");
    expect(ttsVoice("nobody")).toBeNull();
    expect(ttsVoice(3)).toBeNull();
    expect(await ttsBytes(new Blob([MP3]).stream())).toEqual(MP3);
    expect(await ttsBytes(MP3.buffer.slice(0))).toEqual(MP3);
    expect(await ttsBytes(new Response(MP3))).toEqual(MP3);
    expect(
      await ttsBytes({ audio: btoa(String.fromCharCode(...MP3)) }),
    ).toEqual(MP3);
    expect(await ttsBytes({ audio: "%%%" })).toBeNull();
    expect(await ttsBytes(null)).toBeNull();
    expect(await ttsBytes({ text: "no audio" })).toBeNull();
  });
});
