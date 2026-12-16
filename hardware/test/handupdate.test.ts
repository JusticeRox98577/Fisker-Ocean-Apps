import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { Env, MailService } from "../src/env";
import { check, NEEDS, VISIT } from "../src/handupdate";
import worker from "../src/index";

const SITE = "https://hardware.oceanlive.org";

let sent: { to: string; subject: string; text: string }[] = [];
let mailOk = true;
const mail: MailService = { send: async (n) => { sent.push(n); return mailOk ? { ok: true } : { ok: false, error: "down" }; } };
let perIp = "1000";
const testEnv = (): Env => ({ ...env, MAIL: mail, PER_IP_PER_HOUR: perIp });

async function call(path: string, opts: { body?: unknown; cookie?: string; origin?: string; ip?: string; method?: string } = {}) {
  const headers = new Headers();
  if (opts.body !== undefined) {
    headers.set("Content-Type", "application/json");
    headers.set("Origin", opts.origin ?? SITE);
  }
  if (opts.cookie) headers.set("Cookie", opts.cookie);
  if (opts.ip) headers.set("CF-Connecting-IP", opts.ip);
  const ctx = createExecutionContext();
  const init: RequestInit = { headers, method: opts.method ?? (opts.body === undefined ? "GET" : "POST") };
  if (opts.body !== undefined) init.body = JSON.stringify(opts.body);
  const res = await worker.fetch(new Request(`${SITE}${path}`, init), testEnv(), ctx);
  await waitOnExecutionContext(ctx);
  const type = res.headers.get("Content-Type") ?? "";
  return { status: res.status, type, headers: res.headers, body: type.includes("json") ? ((await res.json()) as any) : await res.text() };
}

const good = {
  name: "Sam Jones", email: "Sam@Example.com", area: "Pullman", times: "Saturday mornings\nor weekday evenings",
  need: "car-data", notes: "The screen froze once.", version: "2.0", heard: "Ocean owners forum",
};

async function signIn(): Promise<string> {
  sent = [];
  await call("/api/admin/login", { body: {} });
  const token = sent[0].text.match(/#login=([A-Za-z0-9_-]+)/)![1];
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(`${SITE}/api/admin/session`, {
    method: "POST", headers: { "Content-Type": "application/json", Origin: SITE }, body: JSON.stringify({ token }),
  }), testEnv(), ctx);
  await waitOnExecutionContext(ctx);
  sent = [];
  return res.headers.get("Set-Cookie")!.split(";")[0];
}

const rows = () => env.DB.prepare("SELECT * FROM hand_updates ORDER BY id").all<Record<string, unknown>>().then((r) => r.results);

beforeEach(async () => {
  sent = [];
  mailOk = true;
  perIp = "1000";
  await env.DB.batch(["hand_updates", "counters", "login_links", "sessions"].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
});

describe("checking a request", () => {
  it("accepts a full request and tidies it", () => {
    const r = check({ ...good, name: "  Sam\u0000 Jones ", heard: "" });
    expect(r).toEqual({ ok: true, value: { ...good, name: "Sam Jones", email: "sam@example.com", heard: "" } });
  });
  it.each([
    [{ name: "" }, "Enter your name."],
    [{ email: "not-an-email" }, "Enter a valid email address."],
    [{ area: "  " }, "Tell me where you are."],
    [{ times: "" }, "Tell me which days and times suit you."],
    [{ need: "" }, "Choose what you need."],
    [{ need: "toString" }, "Choose what you need."],
    [{ need: "reflash-the-car" }, "Choose what you need."],
  ])("refuses %o", (change, error) => {
    expect(check({ ...good, ...change })).toEqual({ ok: false, error });
  });
  it("cuts long answers", () => {
    const r = check({ ...good, notes: "x".repeat(5000), version: "9".repeat(100) });
    expect(r.ok && r.value.notes.length).toBe(1000);
    expect(r.ok && r.value.version.length).toBe(40);
  });
  it("needs only optional extras to be optional", () => {
    expect(check({ name: "A", email: "a@b.co", area: "Seattle", times: "Any", need: "other" }).ok).toBe(true);
  });
});

describe("the page's details", () => {
  it("serves the EDIT block and the choices", async () => {
    const r = await call("/api/hand-update/info");
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ open: true, visit: VISIT, needs: NEEDS });
    expect(r.body.visit.price).toBe("Free");
    expect(JSON.stringify(r.body)).not.toMatch(/—/);
  });
  it("serves the page at /hand-update", async () => {
    const r = await call("/hand-update");
    expect(r.status).toBe(200);
    expect(r.body).toContain('id="hand-form"');
    const html = await call("/hand-update.html");
    expect(html.status === 200 ? html.body : html.headers.get("Location")).toMatch(/hand-form|\/hand-update$/);
  });
});

describe("reserving", () => {
  it("stores it, emails the owner and confirms to the visitor", async () => {
    const r = await call("/api/hand-update", { body: good, ip: "1.2.3.4" });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ok: true, emailed: true });
    const [row] = await rows();
    expect(row).toMatchObject({ name: "Sam Jones", email: "sam@example.com", area: "Pullman", need: "car-data", status: "new", version: "2.0" });
    const owner = sent.find((m) => m.to === env.ADMIN_EMAIL)!;
    expect(owner.subject).toBe("Car data upgrade request: Sam Jones, Pullman");
    expect(owner.text).toContain("sam@example.com");
    expect(owner.text).toContain("Saturday mornings");
    expect(owner.text).toContain("/admin");
    const visitor = sent.find((m) => m.to === "sam@example.com")!;
    expect(visitor.subject).toBe("Your Driftwood car data upgrade request");
    expect(visitor.text).toContain(VISIT.shellLink);
    expect(visitor.text).not.toContain(env.ADMIN_EMAIL);
    for (const m of sent) expect(m.text).not.toMatch(/—/);
  });

  it("still stores it when the mail service is down, and says the confirmation didn't go", async () => {
    mailOk = false;
    const r = await call("/api/hand-update", { body: good });
    expect(r.body).toEqual({ ok: true, emailed: false });
    expect(await rows()).toHaveLength(1);
  });

  it("refuses bad answers with a plain message", async () => {
    const r = await call("/api/hand-update", { body: { ...good, email: "nope" } });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("Enter a valid email address.");
    expect(await rows()).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  it("answers a bot in the honeypot as if it worked, and keeps nothing", async () => {
    const r = await call("/api/hand-update", { body: { ...good, website: "http://spam.example" } });
    expect(r.body).toEqual({ ok: true, emailed: true });
    expect(await rows()).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  it("refuses other sites, other methods and non-JSON", async () => {
    expect((await call("/api/hand-update", { body: good, origin: "https://evil.example" })).status).toBe(403);
    expect((await call("/api/hand-update")).status).toBe(405);
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request(`${SITE}/api/hand-update`, { method: "POST", headers: { Origin: SITE, "Content-Type": "text/plain" }, body: "x" }), testEnv(), ctx);
    expect(res.status).toBe(415);
    const big = await call("/api/hand-update", { body: { ...good, notes: "x".repeat(20_000) } });
    expect(big.status).toBe(413);
    expect(await rows()).toHaveLength(0);
  });

  it("limits requests per network per hour", async () => {
    perIp = "2";
    for (let i = 0; i < 2; i++) expect((await call("/api/hand-update", { body: { ...good, email: `p${i}@example.com` }, ip: "5.6.7.8" })).status).toBe(200);
    const third = await call("/api/hand-update", { body: good, ip: "5.6.7.8" });
    expect(third.status).toBe(429);
    expect(third.body.error).toMatch(/try again in an hour/);
    // another network is fine
    expect((await call("/api/hand-update", { body: good, ip: "9.9.9.9" })).status).toBe(200);
    expect(await rows()).toHaveLength(3);
  });

  it("sends one address at most 3 confirmations a day", async () => {
    for (let i = 0; i < 4; i++) await call("/api/hand-update", { body: good, ip: `10.0.0.${i}` });
    expect(sent.filter((m) => m.to === "sam@example.com")).toHaveLength(3);
    expect(sent.filter((m) => m.to === env.ADMIN_EMAIL)).toHaveLength(4);
    expect(await rows()).toHaveLength(4);
  });
});

describe("emails can't carry someone else's message", () => {
  it("the visitor's confirmation repeats nothing they typed", async () => {
    const sneaky = { ...good, name: "Win https://evil.example/a", area: "https://evil.example/b", times: "https://evil.example/c", notes: "https://evil.example/d" };
    await call("/api/hand-update", { body: sneaky });
    const visitor = sent.find((m) => m.to === "sam@example.com")!;
    expect(visitor.text).not.toContain("evil.example");
    expect(visitor.text).toContain("Car data upgrade for Driftwood");
  });

  it("the owner's email has no link alone in its own paragraph", async () => {
    await call("/api/hand-update", { body: { ...good, notes: "hi\n\nhttps://evil.example", times: "any\n\nhttps://evil.example/t" } });
    const owner = sent.find((m) => m.to === env.ADMIN_EMAIL)!;
    for (const para of owner.text.split(/\n\s*\n/)) expect(para.trim()).not.toMatch(/^https?:\/\/evil\S*$/);
    expect(owner.text).toContain("hi\nhttps://evil.example");
  });

  it("caps confirmations across all addresses per day", async () => {
    for (let i = 0; i < 52; i++) await call("/api/hand-update", { body: { ...good, email: `v${i}@example.com` }, ip: `10.1.${i}.1` });
    expect(sent.filter((m) => m.to !== env.ADMIN_EMAIL)).toHaveLength(50);
    expect(sent.filter((m) => m.to === env.ADMIN_EMAIL)).toHaveLength(52);
  });
});

describe("admin", () => {
  it("needs the owner signed in for every admin route", async () => {
    expect((await call("/api/admin/hand-updates")).status).toBe(401);
    expect((await call("/api/admin/hand-updates?format=csv")).status).toBe(401);
    expect((await call("/api/admin/hand-updates/status", { body: { id: 1, status: "done" } })).status).toBe(401);
    expect((await call("/api/admin/hand-updates/delete", { body: { id: 1 } })).status).toBe(401);
    expect((await call("/api/admin/hand-updates", { cookie: "hw_admin=forged-session-value-123456" })).status).toBe(401);
  });

  it("lists newest first, sets status, downloads CSV and deletes", async () => {
    await call("/api/hand-update", { body: { ...good, name: "First" } });
    await new Promise((r) => setTimeout(r, 5));
    await call("/api/hand-update", { body: { ...good, name: "=Second", email: "b@example.com", need: "other" } });
    const cookie = await signIn();

    const list = await call("/api/admin/hand-updates", { cookie });
    expect(list.status).toBe(200);
    expect(list.body.requests.map((r: any) => r.name)).toEqual(["=Second", "First"]);
    expect(list.body.requests[0]).toMatchObject({ status: "new", needLabel: "Something else" });
    const id = list.body.requests[1].id;

    const set = await call("/api/admin/hand-updates/status", { cookie, body: { id, status: "scheduled" } });
    expect(set.body).toEqual({ ok: true, id, status: "scheduled" });
    expect((await call("/api/admin/hand-updates/status", { cookie, body: { id, status: "lost" } })).status).toBe(400);
    expect((await call("/api/admin/hand-updates/status", { cookie, body: { id: 99999, status: "done" } })).status).toBe(404);
    expect((await call("/api/admin/hand-updates/status", { cookie, body: { id, status: "done" }, origin: "https://evil.example" })).status).toBe(403);
    expect((await call("/api/admin/hand-updates/status", { cookie })).status).toBe(405);

    const csv = await call("/api/admin/hand-updates?format=csv", { cookie });
    expect(csv.type).toContain("text/csv");
    expect(csv.headers.get("Content-Disposition")).toMatch(/driftwood-hand-updates-\d{4}-\d{2}-\d{2}\.csv/);
    const lines = (csv.body as string).trim().split("\r\n");
    expect(lines[0]).toBe("id,created_at,status,name,email,area,times,need,notes,version,heard,updated_at");
    expect(lines[1]).toContain("'=Second");
    expect(csv.body).toContain("scheduled");

    const del = await call("/api/admin/hand-updates/delete", { cookie, body: { id } });
    expect(del.body).toEqual({ ok: true, deleted: true });
    expect((await call("/api/admin/hand-updates/delete", { cookie, body: { id } })).body).toEqual({ ok: true, deleted: false });
    expect((await call("/api/admin/hand-updates/delete", { cookie, body: { id: "1" } })).status).toBe(400);
    expect((await rows()).map((r) => r.name)).toEqual(["=Second"]);
  });
});
