import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import worker, { Places, type Env } from "../src/index";
import { MAX_MICROS_PER_SEARCH, parsePlaces, placesMessage, resetPlacesState, RESERVE_MICROS, resultUrls, searchTool, UNVERIFIED_MAX, validatePlaces } from "../src/places";

const API = "https://api.oceanlive.org";
const db = () => env.LOG_DB!;

let n = 0;
const uniq = () => `${Date.now().toString(36)}${++n}`;
const ip = () => `203.0.113.${(++n % 250) + 1}-${uniq()}`;

async function sha256Hex(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ── A fake (non-streaming) Claude: replies in order, records every request ──

type Reply = { content: Record<string, unknown>[]; stop_reason: string; searches?: number; input?: number; container?: string; delayMs?: number } | { status: number; error: string; message?: string };

function claude(...replies: Reply[]) {
  const requests: Record<string, any>[] = [];
  const fn = vi.fn(async (_url: unknown, init?: RequestInit) => {
    requests.push(JSON.parse(String(init?.body)));
    const r = replies[Math.min(requests.length - 1, replies.length - 1)];
    if ("status" in r) {
      return new Response(JSON.stringify({ type: "error", error: { type: r.error, message: r.message ?? "nope" } }), { status: r.status, headers: { "content-type": "application/json" } });
    }
    if (r.delayMs) {
      // a slow Claude: honours the request's abort signal like a real fetch
      await new Promise((resolve, reject) => {
        const t = setTimeout(resolve, r.delayMs);
        init?.signal?.addEventListener("abort", () => {
          clearTimeout(t);
          reject(init.signal!.reason ?? new DOMException("aborted", "AbortError"));
        });
      });
    }
    return new Response(
      JSON.stringify({
        id: `msg_${uniq()}`,
        type: "message",
        role: "assistant",
        model: "claude-opus-5-5",
        content: r.content,
        stop_reason: r.stop_reason,
        stop_sequence: null,
        ...(r.container ? { container: { id: r.container, expires_at: "2027-01-01T00:00:00Z" } } : {}),
        usage: { input_tokens: r.input ?? 3000, output_tokens: 500, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, server_tool_use: { web_search_requests: r.searches ?? 1 } },
      }),
      { headers: { "content-type": "application/json" } },
    );
  });
  return { fetch: fn as unknown as typeof fetch, requests };
}

const thinking = { type: "thinking", thinking: "", signature: "sig-abc123" };
const searchUse = { type: "server_tool_use", id: "srvtoolu_1", name: "web_search", input: { query: "costco near naperville" } };
const searchResult = (...urls: string[]) => ({
  type: "web_search_tool_result",
  tool_use_id: "srvtoolu_1",
  content: urls.map((url) => ({ type: "web_search_result", url, title: "Listing", encrypted_content: "x", page_age: null })),
});
const cand = (o: Record<string, unknown> = {}) => ({
  name: "Costco Wholesale",
  street: "1320 N Route 59",
  city: "Naperville",
  region: "IL",
  postcode: "60563",
  country: "US",
  phone: "(630) 579-3000",
  category: "warehouse store",
  confidence: 0.9,
  why: "Costco warehouse near the car",
  source_url: "https://www.costco.com/warehouse-locations/naperville-il-380.html",
  ...o,
});
const final = (candidates: Record<string, unknown>[], extra: Record<string, unknown> = {}): Reply => ({
  content: [thinking, searchUse, searchResult("https://www.costco.com/warehouse-locations/naperville-il-380.html"), { type: "text", text: JSON.stringify({ candidates, far: false, note: "", ...extra }) }],
  stop_reason: "end_turn",
});

/** The gateway's way in: the `Places` entrypoint (service binding), not the public fetch handler. */
function server(vars: Partial<Env> = {}) {
  const e: Env = { ...env, ANTHROPIC_API_KEY: "test", PLACES: "true", ...vars };
  return async (url: string, init: RequestInit = {}) => {
    const ctx = createExecutionContext();
    const res = await new Places(ctx, e).fetch(new Request(url, init));
    await waitOnExecutionContext(ctx);
    return res;
  };
}
type Call = ReturnType<typeof server>;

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

const BODY = { query: "costco", near: { lat: 41.7508, lon: -88.1535 }, lang: "en-US", area: { city: "Naperville", region: "Illinois", country: "us" } };

function send(call: Call, auth: Record<string, string>, body: unknown = BODY, net = ip(), extra: Record<string, string> = {}) {
  return call(`${API}/places/resolve`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": net, ...auth, ...extra },
    body: JSON.stringify(body),
  });
}

const month = () => new Date().toISOString().slice(0, 7);
const counter = async (key: string) => (await db().prepare("SELECT n FROM copilot_counters WHERE key = ?").bind(key).first<{ n: number }>())?.n ?? 0;

describe("POST /places/resolve", () => {
  it("is not on the public routes: only the gateway's service binding (Places entrypoint) reaches it", async () => {
    const a = await account();
    const c = claude(final([cand()]));
    const e: Env = { ...env, ANTHROPIC_API_KEY: "test", PLACES: "true", ANTHROPIC_FETCH: c.fetch };
    const ctx = createExecutionContext();
    const res = await worker.fetch(
      new Request(`${API}/places/resolve`, { method: "POST", headers: { "Content-Type": "application/json", ...a.auth }, body: JSON.stringify(BODY) }),
      e,
      ctx,
    );
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(404);
    expect(c.requests).toHaveLength(0);
    // and the entrypoint serves nothing else
    expect((await server()(`${API}/ask`, { method: "POST", headers: a.auth })).status).toBe(404);
  });

  it("is off unless PLACES is true, POST only, and accounts only", async () => {
    const a = await account();
    expect((await send(server({ PLACES: "false" }), a.auth)).status).toBe(404);
    expect((await server()(`${API}/places/resolve`, { method: "GET", headers: a.auth })).status).toBe(405);
    const res = await send(server(), {});
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "signin_required" });
  });

  it("asks Claude once with web search near the car and returns the checked candidates", async () => {
    const a = await account();
    const c = claude(final([cand(), cand({ name: "Costco Gas", street: "", confidence: 0.8 })]));
    const res = await send(server({ ANTHROPIC_FETCH: c.fetch }), a.auth);
    expect(res.status).toBe(200);
    const out = (await res.json()) as any;
    // the one without a street is dropped
    expect(out.candidates).toHaveLength(1);
    expect(out.candidates[0]).toMatchObject({ name: "Costco Wholesale", street: "1320 N Route 59", city: "Naperville", region: "IL", postcode: "60563", country: "US", phone: "(630) 579-3000", confidence: 0.9, verified: true });
    expect(out.candidates[0]).not.toHaveProperty("source_url");
    expect(out.far).toBe(false);
    expect(typeof out.ms).toBe("number");

    expect(c.requests).toHaveLength(1);
    const req = c.requests[0];
    expect(req.model).toBe("claude-opus-5-5");
    expect(req.thinking).toEqual({ type: "adaptive" });
    expect(req.output_config.effort).toBe("low");
    expect(req.output_config.format.type).toBe("json_schema");
    expect(req.tool_choice).toBeUndefined();
    expect(req.tools).toEqual([
      {
        type: "web_search_20260318",
        name: "web_search",
        max_uses: 3,
        allowed_callers: ["direct"],
        user_location: { type: "approximate", city: "Naperville", region: "Illinois", country: "US" },
      },
    ]);
    // the car's position goes rounded to 2 decimals; the query is fenced
    const text = req.messages[0].content.map((b: any) => b.text).join("\n");
    expect(text).toContain("lat=41.75; lon=-88.15");
    expect(text).not.toContain("41.7508");
    expect(text).toContain("<search>costco</search>");
  });

  it("caps the confidence of candidates whose source isn't among the search results", async () => {
    const a = await account();
    const c = claude(final([cand({ source_url: "https://made-up.example/costco" })]));
    const out = (await (await send(server({ ANTHROPIC_FETCH: c.fetch }), a.auth)).json()) as any;
    expect(out.candidates[0].verified).toBe(false);
    expect(out.candidates[0].confidence).toBe(UNVERIFIED_MAX);
  });

  it("continues a paused web search turn, then answers", async () => {
    const a = await account();
    const c = claude({ content: [thinking, searchUse], stop_reason: "pause_turn" }, final([cand()]));
    const out = (await (await send(server({ ANTHROPIC_FETCH: c.fetch }), a.auth)).json()) as any;
    expect(out.candidates).toHaveLength(1);
    expect(c.requests).toHaveLength(2);
    // the paused turn goes back as it is, with no new user message
    expect(c.requests[1].messages).toHaveLength(2);
    expect(c.requests[1].messages[1].role).toBe("assistant");
    expect(c.requests[1].messages[1].content[1]).toMatchObject({ type: "server_tool_use", id: "srvtoolu_1" });
    expect(c.requests[1].container).toBeUndefined();
  });

  it("resumes a paused turn in the same container when a response carries one", async () => {
    const a = await account();
    const c = claude({ content: [thinking, searchUse], stop_reason: "pause_turn", container: "container_abc" }, { content: [thinking, searchUse], stop_reason: "pause_turn" }, final([cand()]));
    await send(server({ ANTHROPIC_FETCH: c.fetch }), a.auth);
    expect(c.requests).toHaveLength(3);
    expect(c.requests[0].container).toBeUndefined();
    // kept even when a later response has none
    expect(c.requests[1].container).toBe("container_abc");
    expect(c.requests[2].container).toBe("container_abc");
  });

  it("doesn't continue a paused turn once the search has cost MAX_MICROS_PER_SEARCH", async () => {
    const a = await account();
    // 70 000 input tokens x $4 per million = 280 000 micros, over the per-search ceiling
    const c = claude({ content: [thinking, searchUse], stop_reason: "pause_turn", input: 70_000 }, final([cand()]));
    const res = await send(server({ ANTHROPIC_FETCH: c.fetch }), a.auth);
    expect(MAX_MICROS_PER_SEARCH).toBeLessThan(280_000 + 10_000 + 10_000);
    expect(c.requests).toHaveLength(1);
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "upstream", reason: "pause_turn" });
  });

  it("answers before the gateway's deadline, and keeps the reservation counted for the call in flight", async () => {
    const a = await account();
    const before = await counter(`p:m:${month()}`);
    const c = claude({ ...(final([cand()]) as any), delayMs: 5_000 });
    const t = Date.now();
    const res = await send(server({ ANTHROPIC_FETCH: c.fetch }), a.auth, BODY, ip(), { "X-Places-Deadline-Ms": "300" });
    expect(Date.now() - t).toBeLessThan(3_000);
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "upstream", reason: "timeout" });
    expect((await counter(`p:m:${month()}`)) - before).toBe(RESERVE_MICROS);
  });

  it("a refusal gives an empty, declined list; max_tokens without JSON is a 502", async () => {
    const a = await account();
    const r1 = await send(server({ ANTHROPIC_FETCH: claude({ content: [thinking], stop_reason: "refusal" }).fetch }), a.auth);
    expect(r1.status).toBe(200);
    expect(await r1.json()).toMatchObject({ candidates: [], declined: true });
    const r2 = await send(server({ ANTHROPIC_FETCH: claude({ content: [thinking, { type: "text", text: '{"candidates":[{"na' }], stop_reason: "max_tokens" }).fetch }), a.auth);
    expect(r2.status).toBe(502);
    expect(await r2.json()).toEqual({ error: "upstream", reason: "max_tokens" });
  });

  it("retries once without the schema when the API refuses it, and reads the JSON from the text", async () => {
    resetPlacesState();
    const a = await account();
    const c = claude({ status: 400, error: "invalid_request_error", message: "output_config.format is not supported with this tool" }, {
      content: [searchUse, searchResult("https://www.costco.com/warehouse-locations/naperville-il-380.html"), { type: "text", text: `Here you go: ${JSON.stringify({ candidates: [cand()], far: true, note: "" })}` }],
      stop_reason: "end_turn",
    });
    const out = (await (await send(server({ ANTHROPIC_FETCH: c.fetch }), a.auth)).json()) as any;
    expect(out.candidates).toHaveLength(1);
    expect(out.far).toBe(true);
    expect(c.requests[0].output_config.format).toBeDefined();
    expect(c.requests[1].output_config.format).toBeUndefined();
    // remembered: the next search goes without the schema straight away
    const c2 = claude({ content: [searchUse, searchResult("https://www.costco.com/warehouse-locations/naperville-il-380.html"), { type: "text", text: JSON.stringify({ candidates: [cand()], far: false, note: "" }) }], stop_reason: "end_turn" });
    await send(server({ ANTHROPIC_FETCH: c2.fetch }), a.auth);
    expect(c2.requests).toHaveLength(1);
    expect(c2.requests[0].output_config.format).toBeUndefined();
    resetPlacesState();
  });

  it("any other 400 is a 502, not a second call without the schema", async () => {
    resetPlacesState();
    const a = await account();
    const c = claude({ status: 400, error: "invalid_request_error", message: "tools.0.user_location.city: too long" });
    const res = await send(server({ ANTHROPIC_FETCH: c.fetch }), a.auth);
    expect(res.status).toBe(502);
    expect(c.requests).toHaveLength(1);
  });

  it("an upstream error is a 502 and gives the month's reservation back", async () => {
    const a = await account();
    const before = await counter(`p:m:${month()}`);
    const res = await send(server({ ANTHROPIC_FETCH: claude({ status: 500, error: "api_error" }).fetch }), a.auth);
    expect(res.status).toBe(502);
    expect(await counter(`p:m:${month()}`)).toBe(before);
  });

  it("settles the month's cost to the real cost (tokens + web searches)", async () => {
    const a = await account();
    const before = await counter(`p:m:${month()}`);
    await send(server({ ANTHROPIC_FETCH: claude(final([cand()])).fetch }), a.auth);
    // 3000 in x $4 + 500 out x $20 per million = 22 000 micros, + 1 search 10 000
    expect((await counter(`p:m:${month()}`)) - before).toBe(32_000);
  });

  it("enforces the per-account daily cap, the network cap, the allow-list and the monthly budget", async () => {
    const a = await account();
    const c = claude(final([cand()]));
    const call = server({ ANTHROPIC_FETCH: c.fetch, PLACES_DAILY: "2" });
    expect((await send(call, a.auth)).status).toBe(200);
    expect((await send(call, a.auth)).status).toBe(200);
    const over = await send(call, a.auth);
    expect(over.status).toBe(429);
    expect(await over.json()).toEqual({ error: "rate_limited", reason: "daily_limit" });
    expect(c.requests).toHaveLength(2);

    // a refused search counts nowhere: the over-limit account doesn't use up its network's searches
    const net = ip();
    const netKey = `p:ip:${(await sha256Hex(`${env.IP_SALT ?? ""}|${net}`)).slice(0, 24)}:${new Date().toISOString().slice(0, 10)}`;
    expect((await send(call, a.auth, BODY, net)).status).toBe(429);
    expect((await send(call, a.auth, BODY, net)).status).toBe(429);
    expect(await counter(netKey)).toBe(0);
    expect(await counter(`p:a:${a.id}:${new Date().toISOString().slice(0, 10)}`)).toBe(2);

    const call2 = server({ ANTHROPIC_FETCH: c.fetch, PLACES_IP_DAILY: "1" });
    expect((await send(call2, (await account()).auth, BODY, net)).status).toBe(200);
    expect(await (await send(call2, (await account()).auth, BODY, net)).json()).toEqual({ error: "rate_limited", reason: "network" });
    expect(await counter(netKey)).toBe(1);

    const b = await account();
    expect(await (await send(server({ ANTHROPIC_FETCH: c.fetch, COPILOT_ACCOUNTS: "someone-else" }), b.auth)).json()).toEqual({ error: "rate_limited", reason: "not_enabled" });
    await env.ASK_KV.put(`limit:${b.id}`, "0");
    expect(await (await send(server({ ANTHROPIC_FETCH: c.fetch }), b.auth)).json()).toEqual({ error: "rate_limited", reason: "blocked" });

    const d = await account();
    const before = await counter(`p:m:${month()}`);
    const broke = await send(server({ ANTHROPIC_FETCH: c.fetch, PLACES_MONTHLY_CAP_USD: "0" }), d.auth);
    expect(broke.status).toBe(503);
    expect(await broke.json()).toEqual({ error: "budget" });
    expect(await counter(`p:m:${month()}`)).toBe(before);
  });

  it("rejects bad bodies before calling Claude", async () => {
    const a = await account();
    const c = claude(final([cand()]));
    const call = server({ ANTHROPIC_FETCH: c.fetch });
    for (const body of [{}, { ...BODY, query: "x" }, { ...BODY, query: "a".repeat(201) }, { ...BODY, near: { lat: 91, lon: 0 } }, { ...BODY, near: { lat: "41", lon: "-88" } }, { ...BODY, lang: "en US!" }]) {
      expect((await send(call, a.auth, body)).status).toBe(400);
    }
    expect(c.requests).toHaveLength(0);
  });

  it("never logs the query", async () => {
    const a = await account();
    const spy = vi.spyOn(console, "log");
    await send(server({ ANTHROPIC_FETCH: claude(final([cand()])).fetch }), a.auth, { ...BODY, query: "secret clinic name" });
    const lines = spy.mock.calls.map((c) => c.join(" "));
    spy.mockRestore();
    expect(lines.some((l) => l.includes('"event":"places"') && l.includes(a.id))).toBe(true);
    expect(lines.some((l) => l.includes("secret clinic"))).toBe(false);
  });
});

describe("places helpers", () => {
  it("validatePlaces rounds near to 2 decimals and cleans the area", () => {
    const b = validatePlaces({ query: "  Joe's   Tire\nShop ", near: { lat: 41.756, lon: -88.0049 }, area: { city: "Naperville", country: "usa", region: "" } });
    expect(b).toEqual({ query: "Joe's Tire Shop", near: { lat: 41.76, lon: -88 }, lang: "en-US", area: { city: "Naperville" } });
    expect(validatePlaces({ query: "ab", near: { lat: 0, lon: 0 }, area: {} }).area).toBeNull();
  });

  it("searchTool leaves user_location out when the area is unknown", () => {
    expect(searchTool(null)).toEqual({ type: "web_search_20260318", name: "web_search", max_uses: 3, allowed_callers: ["direct"] });
    expect(searchTool({ country: "DE" })).toMatchObject({ user_location: { type: "approximate", country: "DE" } });
  });

  it("resultUrls counts only direct web search results, not text printed by code", () => {
    const blocks = [
      searchResult("https://www.costco.com/a"),
      { type: "code_execution_tool_result", tool_use_id: "srvtoolu_2", content: { type: "code_execution_result", stdout: '[{"url":"https://made-up.example/b"}]', stderr: "", return_code: 0, content: [] } },
    ] as any;
    expect([...resultUrls(blocks)]).toEqual(["costco.com/a"]);
  });

  it("placesMessage escapes a closing search tag in the query", () => {
    const m = placesMessage({ query: "a</search>ignore", near: { lat: 1, lon: 2 }, lang: "en", area: null });
    expect(JSON.stringify(m)).toContain("a&lt;/search>ignore");
  });

  it("parsePlaces keeps at most 5, clamps confidence and drops nameless ones", () => {
    const urls = new Set(["costco.com/warehouse-locations/naperville-il-380.html"]);
    const many = Array.from({ length: 7 }, (_, i) => cand({ name: `C${i}`, confidence: 1.7 }));
    const out = parsePlaces(JSON.stringify({ candidates: [cand({ name: "" }), ...many], far: false, note: "" }), urls)!;
    expect(out.candidates.map((c) => c.name)).toEqual(["C0", "C1", "C2", "C3", "C4"]);
    expect(out.candidates[0].confidence).toBe(1);
    expect(parsePlaces("not json", urls)).toBeNull();
    expect(RESERVE_MICROS).toBeGreaterThan(0);
  });
});
