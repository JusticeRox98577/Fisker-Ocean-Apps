import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import worker, { type Env } from "../src/index";
import { BadProfile, checkProfileData, ifMatchVersion, PROFILE_MAX_DATA } from "../src/profiles";

const API = "https://api.oceanlive.org";
const URL_ = `${API}/nova/profile`;
const db = () => env.LOG_DB!;

let n = 0;
/** A clock on its own day, so the daily write counter starts at 0 in every test. */
const ownDay = () => {
  const t = Date.UTC(2200 + (++n % 700), n % 12, 10, 12);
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

function server(vars: Partial<Env> = {}) {
  // COPILOT_ACCOUNTS set to someone else: profiles don't use the copilot's allow-list.
  const e: Env = { ...env, ANTHROPIC_API_KEY: "test", COPILOT_ACCOUNTS: "someone-else", ASK_NOW: ownDay(), ...vars };
  return async (url: string, init: RequestInit = {}) => {
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request(url, init), e, ctx);
    await waitOnExecutionContext(ctx);
    return res;
  };
}
type Call = ReturnType<typeof server>;

const profile = (extra: Record<string, unknown> = {}) => ({
  name: "Alex",
  look: { theme: "nova-dark", dock: { tabs: ["home", "map", "media"], position: "left" }, floating: "bottom-right", mapTheme: "auto", units: "metric" },
  places: { home: { name: "Home", lat: 52.37, lon: 4.89 }, work: null, favourites: [], recents: [] },
  routes: { reservePct: 15, stopChargePct: 80, minChargerKw: 50, caution: "normal" },
  media: { source: "bluetooth", pinnedApp: "com.spotify.music" },
  ...extra,
});

function put(call: Call, auth: Record<string, string>, body: unknown, headers: Record<string, string> = {}) {
  return call(URL_, { method: "PUT", headers: { "Content-Type": "application/json", ...auth, ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
}

describe("/nova/profile", () => {
  it("needs a signed-in account", async () => {
    const call = server();
    expect((await call(URL_)).status).toBe(401);
    expect((await put(call, { Authorization: "Bearer nope" }, { version: 0, data: profile() })).status).toBe(401);
    expect((await call(URL_, { method: "POST" })).status).toBe(405);
  });

  it("saves, reads back and updates a profile with versions", async () => {
    const a = await account();
    const call = server();
    const none = await call(URL_, { headers: a.auth });
    expect(none.status).toBe(404);
    expect(await none.json()).toEqual({ error: "no_profile" });

    const updated = "2020-01-02T03:04:05.000Z";
    const r1 = await put(call, a.auth, { version: 0, updated, data: profile() });
    expect(r1.status).toBe(200);
    expect(r1.headers.get("ETag")).toBe('"1"');
    const b1 = (await r1.json()) as { version: number; updated: string; saved: string };
    expect(b1.version).toBe(1);
    expect(b1.updated).toBe(updated);

    const g = await call(URL_, { headers: a.auth });
    expect(g.status).toBe(200);
    expect(g.headers.get("ETag")).toBe('"1"');
    const got = (await g.json()) as { version: number; updated: string; data: unknown };
    expect(got).toMatchObject({ version: 1, updated, data: profile() });

    // If-Match wins over the body's version.
    const r2 = await put(call, a.auth, { version: 99, data: profile({ name: "Sam" }) }, { "If-Match": '"1"' });
    expect(r2.status).toBe(200);
    expect(((await r2.json()) as { version: number }).version).toBe(2);
    const r3 = await put(call, a.auth, { version: 2, data: profile({ name: "Kim" }) });
    expect(((await r3.json()) as { version: number }).version).toBe(3);
    const after = (await (await call(URL_, { headers: a.auth })).json()) as { version: number; data: { name: string } };
    expect(after.version).toBe(3);
    expect(after.data.name).toBe("Kim");
  });

  it("refuses a stale save with 409 and the server copy", async () => {
    const a = await account();
    const call = server();
    await put(call, a.auth, { version: 0, data: profile() });
    await put(call, a.auth, { version: 1, data: profile({ name: "Car B" }) });
    // Another car still at version 1.
    const stale = await put(call, a.auth, { version: 1, data: profile({ name: "Car A" }) });
    expect(stale.status).toBe(409);
    expect(stale.headers.get("ETag")).toBe('"2"');
    const body = (await stale.json()) as { error: string; profile: { version: number; data: { name: string } } };
    expect(body.error).toBe("conflict");
    expect(body.profile.version).toBe(2);
    expect(body.profile.data.name).toBe("Car B");
    // Creating again (version 0) when one exists: also a conflict.
    expect((await put(call, a.auth, { version: 0, data: profile() })).status).toBe(409);
    // A newer version than the server's: conflict too.
    expect((await put(call, a.auth, { version: 7, data: profile() })).status).toBe(409);
    // Nothing changed.
    const cur = (await (await call(URL_, { headers: a.auth })).json()) as { version: number; data: { name: string } };
    expect(cur).toMatchObject({ version: 2, data: { name: "Car B" } });
  });

  it("409 with profile null when the server has none and the client sends a version", async () => {
    const a = await account();
    const res = await put(server(), a.auth, { version: 3, data: profile() });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "conflict", profile: null });
  });

  it("only one save wins when two start from the same version", async () => {
    const a = await account();
    const call = server();
    await put(call, a.auth, { version: 0, data: profile() });
    const [x, y] = await Promise.all([put(call, a.auth, { version: 1, data: profile({ name: "X" }) }), put(call, a.auth, { version: 1, data: profile({ name: "Y" }) })]);
    expect([x.status, y.status].sort()).toEqual([200, 409]);
  });

  it("keeps each account's profile separate", async () => {
    const a = await account();
    const b = await account();
    const call = server();
    await put(call, a.auth, { version: 0, data: profile({ name: "A" }) });
    expect((await call(URL_, { headers: b.auth })).status).toBe(404);
    await put(call, b.auth, { version: 0, data: profile({ name: "B" }) });
    const ga = (await (await call(URL_, { headers: a.auth })).json()) as { data: { name: string } };
    expect(ga.data.name).toBe("A");
  });

  it("validates the body", async () => {
    const a = await account();
    const call = server();
    const reason = async (res: Response) => ((await res.json()) as { reason?: string }).reason;
    let res = await put(call, a.auth, "{not json");
    expect(res.status).toBe(400);
    expect(await reason(res)).toBe("json");
    res = await put(call, a.auth, [1, 2]);
    expect(await reason(res)).toBe("body");
    res = await put(call, a.auth, { data: profile() });
    expect(await reason(res)).toBe("version");
    res = await put(call, a.auth, { version: -1, data: profile() });
    expect(await reason(res)).toBe("version");
    res = await put(call, a.auth, { version: 1.5, data: profile() });
    expect(await reason(res)).toBe("version");
    res = await put(call, a.auth, { data: profile() }, { "If-Match": "abc" });
    expect(await reason(res)).toBe("version");
    res = await put(call, a.auth, { version: 0, updated: "yesterday", data: profile() });
    expect(await reason(res)).toBe("updated");
    res = await put(call, a.auth, { version: 0, data: "x" });
    expect(await reason(res)).toBe("data");
    res = await put(call, a.auth, { version: 0, data: profile({ look: [1] }) });
    expect(await reason(res)).toBe("section");
    res = await put(call, a.auth, { version: 0, data: profile({ name: "x".repeat(61) }) });
    expect(await reason(res)).toBe("name");
    // Nothing was saved.
    expect((await call(URL_, { headers: a.auth })).status).toBe(404);
  });

  it("keeps unknown keys, within limits", async () => {
    const a = await account();
    const call = server();
    const ok = await put(call, a.auth, { version: 0, data: profile({ future: { x: 1 } }) });
    expect(ok.status).toBe(200);
    const got = (await (await call(URL_, { headers: a.auth })).json()) as { data: { future: unknown } };
    expect(got.data.future).toEqual({ x: 1 });
    const big = await put(call, a.auth, { version: 1, data: profile({ future: "x".repeat(5000) }) });
    expect(big.status).toBe(400);
    const many: Record<string, number> = {};
    for (let i = 0; i < 17; i++) many[`k${i}`] = i;
    expect((await put(call, a.auth, { version: 1, data: profile(many) })).status).toBe(400);
  });

  it("refuses data over 64 KB with 413", async () => {
    const a = await account();
    const call = server();
    const favourites = Array.from({ length: 800 }, (_, i) => ({ name: `Place ${i} ${"x".repeat(60)}`, lat: 1, lon: 2 }));
    const res = await put(call, a.auth, { version: 0, data: profile({ places: { favourites } }) });
    expect(res.status).toBe(413);
    const huge = await put(call, a.auth, JSON.stringify({ version: 0, data: { places: { x: "y".repeat(100_000) } } }));
    expect(huge.status).toBe(413);
  });

  it("never stores an updated time in the future", async () => {
    const a = await account();
    const clock = ownDay();
    const call = server({ ASK_NOW: clock });
    const res = await put(call, a.auth, { version: 0, updated: "2999-01-01T00:00:00Z", data: profile() });
    const body = (await res.json()) as { updated: string };
    expect(Date.parse(body.updated)).toBe(clock());
  });

  it("clamps section times in the future to the server's time", async () => {
    const a = await account();
    const clock = ownDay();
    const call = server({ ASK_NOW: clock });
    const data = profile({ look: { theme: "x", _updated: 9_999_999_999_999 }, routes: { reservePct: 10, _updated: 1000 } });
    expect((await put(call, a.auth, { version: 0, data })).status).toBe(200);
    const got = (await (await call(URL_, { headers: a.auth })).json()) as { data: { look: { _updated: number }; routes: { _updated: number } } };
    expect(got.data.look._updated).toBe(clock());
    expect(got.data.routes._updated).toBe(1000);
  });

  it("answers 304 when the profile is still at the version Nova has", async () => {
    const a = await account();
    const call = server();
    await put(call, a.auth, { version: 0, data: profile() });
    const same = await call(URL_, { headers: { ...a.auth, "If-None-Match": '"1"' } });
    expect(same.status).toBe(304);
    expect(same.headers.get("ETag")).toBe('"1"');
    expect(await same.text()).toBe("");
    const older = await call(URL_, { headers: { ...a.auth, "If-None-Match": 'W/"0", "7"' } });
    expect(older.status).toBe(200);
  });

  it("refuses a body over the limit without a Content-Length (chunked)", async () => {
    const a = await account();
    const call = server();
    const big = new TextEncoder().encode(JSON.stringify({ version: 0, data: { places: { x: "y".repeat(100_000) } } }));
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < big.length; i += 8192) c.enqueue(big.slice(i, i + 8192));
        c.close();
      },
    });
    const res = await call(URL_, { method: "PUT", headers: { "Content-Type": "application/json", ...a.auth }, body: stream, duplex: "half" } as RequestInit);
    expect(res.status).toBe(413);
  });

  it("limits writes per account per day", async () => {
    const a = await account();
    const call = server({ NOVA_PROFILE_DAILY_WRITES: "3" });
    expect((await put(call, a.auth, { version: 0, data: profile() })).status).toBe(200);
    expect((await put(call, a.auth, { version: 1, data: profile() })).status).toBe(200);
    // A refused write counts too.
    expect((await put(call, a.auth, { version: 9, data: profile() })).status).toBe(409);
    const limited = await put(call, a.auth, { version: 2, data: profile() });
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: "rate_limited", reason: "daily_limit" });
    expect((await call(URL_, { method: "DELETE", headers: a.auth })).status).toBe(429);
    // Reads aren't limited.
    expect((await call(URL_, { headers: a.auth })).status).toBe(200);
  });

  it("DELETE removes the profile", async () => {
    const a = await account();
    const call = server();
    await put(call, a.auth, { version: 0, data: profile() });
    const d = await call(URL_, { method: "DELETE", headers: a.auth });
    expect(await d.json()).toEqual({ deleted: true });
    expect((await call(URL_, { headers: a.auth })).status).toBe(404);
    expect(await (await call(URL_, { method: "DELETE", headers: a.auth })).json()).toEqual({ deleted: false });
    // Saved again from scratch.
    expect((await put(call, a.auth, { version: 0, data: profile() })).status).toBe(200);
  });

  it("never logs the profile's contents", async () => {
    const a = await account();
    const lines: string[] = [];
    const grab = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
    const log = vi.spyOn(console, "log").mockImplementation(grab);
    const err = vi.spyOn(console, "error").mockImplementation(grab);
    const warn = vi.spyOn(console, "warn").mockImplementation(grab);
    const secret = "Secret-Street-42";
    try {
      const call = server();
      await put(call, a.auth, { version: 0, data: profile({ name: secret, places: { home: { name: secret } } }) });
      await call(URL_, { headers: a.auth });
      await put(call, a.auth, { version: 0, data: profile({ name: secret }) });
      const mine = lines.filter((l) => l.includes("nova_profile"));
      expect(mine).toHaveLength(3);
      expect(Object.keys(JSON.parse(mine[0])).sort()).toEqual(["account", "bytes", "event", "method", "status", "version"]);
      for (const l of lines) expect(l).not.toContain(secret);
    } finally {
      log.mockRestore();
      err.mockRestore();
      warn.mockRestore();
    }
  });

  it("the profile and its counters go with the account", async () => {
    const a = await account();
    const call = server();
    await put(call, a.auth, { version: 0, data: profile() });
    const count = async (sql: string, arg: string) => (await db().prepare(sql).bind(arg).first<{ c: number }>())!.c;
    expect(await count("SELECT COUNT(*) AS c FROM nova_profiles WHERE account_id = ?", a.id)).toBe(1);
    expect(await count("SELECT COUNT(*) AS c FROM copilot_counters WHERE key LIKE ?", `n:a:${a.id}:%`)).toBe(1);
    const res = await call(`${API}/account`, { method: "DELETE", headers: a.auth });
    expect(res.status).toBe(200);
    expect(await count("SELECT COUNT(*) AS c FROM nova_profiles WHERE account_id = ?", a.id)).toBe(0);
    expect(await count("SELECT COUNT(*) AS c FROM copilot_counters WHERE key LIKE ?", `n:a:${a.id}:%`)).toBe(0);
  });
});

describe("checkProfileData", () => {
  it("accepts a profile and refuses deep nesting and long keys", () => {
    expect(JSON.parse(checkProfileData(profile()))).toEqual(profile());
    let deep: unknown = 1;
    for (let i = 0; i < 13; i++) deep = { d: deep };
    expect(() => checkProfileData({ look: deep })).toThrow(BadProfile);
    expect(() => checkProfileData({ look: { ["k".repeat(65)]: 1 } })).toThrow(BadProfile);
    try {
      checkProfileData({ places: { x: "y".repeat(PROFILE_MAX_DATA) } });
      expect.unreachable();
    } catch (e) {
      expect((e as BadProfile).reason).toBe("too_large");
    }
  });

  it("reads If-Match", () => {
    expect(ifMatchVersion(null)).toBeUndefined();
    expect(ifMatchVersion('"3"')).toBe(3);
    expect(ifMatchVersion("3")).toBe(3);
    expect(ifMatchVersion('W/"12"')).toBe(12);
    expect(ifMatchVersion("*")).toBeNaN();
  });
});
