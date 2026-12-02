import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env, MailService } from "../src/env";
import worker from "../src/index";
import { form, signWebhook, verifyWebhook } from "../src/stripe";
import { sha256 } from "../src/util";

const ORIGIN = "https://preorder.oceanlive.org";
const ADMIN = "https://hardware.oceanlive.org";
const SIG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACgAAAAKCAIAAABJ+IsHAAAAGElEQVR4nGP4P0CAYdTiUYtHLR61mFwAAIZRq437tEJBAAAAAElFTkSuQmCC";
const WHSEC = "whsec_test_secret";

let sent: { to: string; subject: string; text: string }[] = [];
const mail: MailService = { send: async (n) => { sent.push(n); return { ok: true }; } };
const testEnv = (): Env => ({ ...env, MAIL: mail, PREORDER_URL: ORIGIN, PER_IP_PER_HOUR: "1000", STRIPE_SECRET_KEY: "sk_test_x", STRIPE_WEBHOOK_SECRET: WHSEC });

/** Calls to Stripe's API, answered by a fake. */
let stripeCalls: { path: string; body: URLSearchParams; key: string | null }[] = [];
let refundFails = false;
/** What the fake Stripe says about a Checkout page when asked (GET checkout/sessions/<id>). */
let sessions: Record<string, Record<string, unknown>> = {};

async function call(path: string, body?: unknown, cookie?: string, origin = ORIGIN) {
  const headers = new Headers();
  if (body !== undefined) {
    headers.set("Content-Type", "application/json");
    headers.set("Origin", origin);
  }
  if (cookie) headers.set("Cookie", cookie);
  const ctx = createExecutionContext();
  const res = await worker.fetch(
    new Request(`${origin}${path}`, body === undefined ? { headers } : { method: "POST", headers, body: JSON.stringify(body) }),
    testEnv(), ctx,
  );
  await waitOnExecutionContext(ctx);
  const type = res.headers.get("Content-Type") ?? "";
  return { status: res.status, body: type.includes("json") ? ((await res.json()) as any) : await res.text() };
}

async function hook(event: Record<string, unknown>, sig?: string) {
  const body = JSON.stringify(event);
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(`${ADMIN}/api/stripe/webhook`, {
    method: "POST", body,
    headers: { "Content-Type": "application/json", "Stripe-Signature": sig ?? (await signWebhook(WHSEC, body, Date.now())) },
  }), testEnv(), ctx);
  await waitOnExecutionContext(ctx);
  return { status: res.status, body: (await res.json()) as any };
}

const tokenIn = (text: string) => text.match(/\/reservation#([A-Za-z0-9_-]+)/)![1];

async function reserve(email: string, product = "supernova"): Promise<string> {
  sent = [];
  await call("/api/preorder", { product, email, name: "Sam", consent: true, signedName: "Sam Jones", signature: SIG });
  return tokenIn(sent[0].text);
}

async function signIn(): Promise<string> {
  sent = [];
  await call("/api/admin/login", {}, undefined, ADMIN);
  const token = sent[0].text.match(/#login=([A-Za-z0-9_-]+)/)![1];
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(`${ADMIN}/api/admin/session`, {
    method: "POST", headers: { "Content-Type": "application/json", Origin: ADMIN }, body: JSON.stringify({ token }),
  }), testEnv(), ctx);
  await waitOnExecutionContext(ctx);
  return res.headers.get("Set-Cookie")!.split(";")[0];
}

/** Ten confirmed SuperNova reservations, the deposit asked for (no pasted link: Stripe), sam@ the first. */
async function depositAsked(): Promise<{ token: string; id: number; cookie: string }> {
  for (let i = 0; i < 10; i++) {
    const t = await reserve(i ? `p${i}@example.com` : "sam@example.com");
    await call("/api/reservation/confirm", { token: t });
  }
  const cookie = await signIn();
  sent = [];
  const r = await call("/api/admin/preorders/request", { product: "supernova", kind: "deposit" }, cookie, ADMIN);
  expect(r.body).toMatchObject({ ok: true, sent: 10 });
  const mine = sent.find((m) => m.to === "sam@example.com")!;
  expect(mine.text).toContain("Pay it from your reservation page, by bank account or card");
  const row = await env.DB.prepare("SELECT id FROM preorders WHERE email = 'sam@example.com'").first<{ id: number }>();
  return { token: tokenIn(mine.text), id: row!.id, cookie };
}

const session = (id: number, kind: string, amount: number, extra: Record<string, unknown>) => ({
  object: "checkout.session", amount_total: amount, payment_intent: `pi_${kind}_${id}`,
  metadata: { reservation: String(id), kind, amount: String(amount), product: "supernova" }, ...extra,
});
let n = 0;
const evt = (type: string, object: Record<string, unknown>) => ({ id: `evt_${++n}`, type, data: { object } });
const status = async (id: number) => env.DB.prepare("SELECT status, pay_state, deposit_pi, refunded_cents FROM preorders WHERE id = ?1").bind(id).first<any>();

beforeEach(async () => {
  sent = [];
  stripeCalls = [];
  refundFails = false;
  sessions = {};
  await env.DB.batch(["preorders", "build_steps", "counters", "login_links", "sessions", "stripe_events"].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(typeof input === "string" ? input : (input as Request).url);
    if (url.hostname !== "api.stripe.com") throw new Error(`unexpected fetch ${url}`);
    const path = url.pathname.replace("/v1/", "");
    const headers = new Headers(init?.headers);
    stripeCalls.push({ path, body: new URLSearchParams(String(init?.body ?? "")), key: headers.get("Idempotency-Key") });
    if (path === "checkout/sessions") return Response.json({ id: "cs_1", url: "https://checkout.stripe.com/c/pay/cs_1" });
    if (path.startsWith("checkout/sessions/")) {
      const one = sessions[path.split("/")[2]];
      return one ? Response.json(one) : Response.json({ error: { message: "No such checkout.session" } }, { status: 404 });
    }
    if (path === "refunds") {
      return refundFails ? Response.json({ error: { message: "No such payment" } }, { status: 400 }) : Response.json({ id: "re_1", status: "succeeded" });
    }
    return Response.json({ error: { message: "not faked" } }, { status: 404 });
  });
});
afterEach(() => vi.restoreAllMocks());

describe("stripe helpers", () => {
  it("flattens nested params the way Stripe takes them", () => {
    expect(form({ a: 1, b: { c: "x" }, d: ["p", "q"], e: [{ f: 2 }], skip: undefined }).toString())
      .toBe("a=1&b%5Bc%5D=x&d%5B0%5D=p&d%5B1%5D=q&e%5B0%5D%5Bf%5D=2");
  });

  it("checks webhook signatures and their age", async () => {
    const now = Date.now();
    const h = await signWebhook(WHSEC, "{}", now);
    expect(await verifyWebhook(WHSEC, h, "{}", now)).toBe(true);
    expect(await verifyWebhook(WHSEC, h, "{ }", now)).toBe(false);
    expect(await verifyWebhook("whsec_other", h, "{}", now)).toBe(false);
    expect(await verifyWebhook(WHSEC, h, "{}", now + 10 * 60 * 1000)).toBe(false);
    expect(await verifyWebhook(WHSEC, null, "{}", now)).toBe(false);
  });
});

describe("paying through Stripe", () => {
  it("offers nothing to pay until it's asked for", async () => {
    const token = await reserve("sam@example.com");
    const view = (await call("/api/reservation/confirm", { token })).body;
    expect(view.owed).toBeNull();
    expect((await call("/api/reservation/pay", { token, method: "bank" })).status).toBe(409);
    expect(stripeCalls).toHaveLength(0);
  });

  it("makes a bank Checkout page for exactly the deposit, without the token", async () => {
    const { token, id } = await depositAsked();
    expect((await call("/api/reservation", { token })).body.owed).toEqual({ kind: "deposit", amount: 10000 });
    const r = await call("/api/reservation/pay", { token, method: "bank" });
    expect(r.body).toEqual({ url: "https://checkout.stripe.com/c/pay/cs_1" });
    const b = stripeCalls[0].body;
    expect(b.get("line_items[0][price_data][unit_amount]")).toBe("10000");
    expect(b.get("payment_method_types[0]")).toBe("us_bank_account");
    expect(b.get("customer_email")).toBe("sam@example.com");
    expect(b.get("metadata[reservation]")).toBe(String(id));
    expect(b.get("success_url")).toBe(`${ORIGIN}/reservation?paid=1&session={CHECKOUT_SESSION_ID}`);
    expect([...b.values()].some((v) => v.includes(token))).toBe(false);
    await call("/api/reservation/pay", { token, method: "card" });
    expect(stripeCalls[1].body.get("payment_method_types[0]")).toBe("card");
  });

  it("marks a card payment paid from the webhook, once, and emails a receipt", async () => {
    const { id } = await depositAsked();
    sent = [];
    const e = evt("checkout.session.completed", session(id, "deposit", 10000, { payment_status: "paid" }));
    expect((await hook(e)).body).toEqual({ ok: true });
    expect(await status(id)).toMatchObject({ status: "deposit_paid", pay_state: "", deposit_pi: `pi_deposit_${id}` });
    expect(sent.some((m) => m.to === "sam@example.com" && m.subject.includes("deposit received"))).toBe(true);
    sent = [];
    expect((await hook(e)).body).toEqual({ ok: true, duplicate: true });
    expect(sent).toHaveLength(0);
  });

  it("follows a bank payment: clearing, then paid; or bounced, then asked again", async () => {
    const { id, token } = await depositAsked();
    await hook(evt("checkout.session.completed", session(id, "deposit", 10000, { payment_status: "unpaid" })));
    expect(await status(id)).toMatchObject({ status: "deposit_requested", pay_state: "processing" });
    expect((await call("/api/reservation", { token })).body.payState).toBe("processing");
    expect((await call("/api/reservation/pay", { token, method: "bank" })).status).toBe(409);
    sent = [];
    await hook(evt("checkout.session.async_payment_failed", session(id, "deposit", 10000, { payment_status: "unpaid" })));
    expect(await status(id)).toMatchObject({ status: "deposit_requested", pay_state: "failed" });
    const again = sent.find((m) => m.to === "sam@example.com")!;
    expect(again.subject).toContain("didn't go through");
    const fresh = tokenIn(again.text);
    expect((await call("/api/reservation/pay", { token: fresh, method: "card" })).body.url).toBeTruthy();
    await hook(evt("checkout.session.async_payment_succeeded", session(id, "deposit", 10000, { payment_status: "paid" })));
    expect(await status(id)).toMatchObject({ status: "deposit_paid", pay_state: "" });
  });

  it("asks Stripe on the way back, so a payment shows even before the webhook, and counts it once", async () => {
    const { id, token } = await depositAsked();
    sessions.cs_test_abc = { id: "cs_test_abc", status: "complete", ...session(id, "deposit", 10000, { payment_status: "paid" }) };
    sessions.cs_test_other = { id: "cs_test_other", status: "complete", ...session(id + 1, "deposit", 10000, { payment_status: "paid" }) };
    // someone else's payment page doesn't count for this reservation
    expect((await call("/api/reservation", { token, session: "cs_test_other" })).body.status).toBe("deposit_requested");
    sent = [];
    const back = (await call("/api/reservation", { token, session: "cs_test_abc" })).body;
    expect(back).toMatchObject({ status: "deposit_paid", owed: null });
    expect(sent.filter((m) => m.to === "sam@example.com")).toHaveLength(1);
    // the webhook arrives afterwards: nothing more happens
    sent = [];
    await hook(evt("checkout.session.completed", session(id, "deposit", 10000, { payment_status: "paid" })));
    expect(sent).toHaveLength(0);
    expect((await status(id)).status).toBe("deposit_paid");
  });

  it("refuses webhooks without a good signature", async () => {
    const { id } = await depositAsked();
    const r = await hook(evt("checkout.session.completed", session(id, "deposit", 10000, { payment_status: "paid" })), "t=1,v1=00");
    expect(r.status).toBe(400);
    expect((await status(id)).status).toBe("deposit_requested");
  });

  it("refunds the deposit automatically when they cancel, and tells the admin if that fails", async () => {
    const { id, token } = await depositAsked();
    await hook(evt("checkout.session.completed", session(id, "deposit", 10000, { payment_status: "paid" })));
    sent = [];
    await call("/api/reservation/cancel", { token });
    const refund = stripeCalls.find((c) => c.path === "refunds")!;
    expect(refund.body.get("payment_intent")).toBe(`pi_deposit_${id}`);
    expect(refund.body.get("amount")).toBe("10000");
    expect(await status(id)).toMatchObject({ status: "cancelled", refunded_cents: 10000 });
    expect(sent.find((m) => m.to === env.ADMIN_EMAIL)!.text).toContain("refunded through Stripe automatically");

    // someone else: the refund fails, so the admin is asked to do it by hand
    const other = await env.DB.prepare("SELECT id FROM preorders WHERE email = 'p1@example.com'").first<{ id: number }>();
    await hook(evt("checkout.session.completed", session(other!.id, "deposit", 10000, { payment_status: "paid" })));
    sent = [];
    await call("/api/preorder/lookup", { email: "p1@example.com" });
    const t = tokenIn(sent[sent.length - 1].text);
    refundFails = true;
    sent = [];
    await call("/api/reservation/cancel", { token: t });
    const notice = sent.find((m) => m.to === env.ADMIN_EMAIL)!;
    expect(notice.subject).toContain("(refund due)");
    expect(notice.text).toContain("refund $100 by hand");
  });

  it("lets an existing Quasar reservation pay its deposit and get it refunded, though the Quasar is retired", async () => {
    // made before the Quasar was retired: reserve() refuses it now, so it's written straight to the database
    const token = "q".repeat(43);
    const now = Date.now() - 86_400_000;
    await env.DB.prepare(`INSERT INTO preorders (product, email, name, status, token_hash, price_cents, deposit_cents, created_at, confirmed_at,
        deposit_requested_at, bundle, sig_name, sig_at, sig_version)
      VALUES ('quasar', 'ann@example.com', 'Ann', 'deposit_requested', ?1, 50000, 10000, ?2, ?2, ?2, 'light', 'Ann Lee', ?2, '2026-11-28.4')`)
      .bind(await sha256(token), now).run();
    const id = (await env.DB.prepare("SELECT id FROM preorders WHERE email = 'ann@example.com'").first<{ id: number }>())!.id;
    const view = (await call("/api/reservation", { token })).body;
    expect(view).toMatchObject({ product: "quasar", productName: "Nova Quasar", status: "deposit_requested", price: 50000, owed: { kind: "deposit", amount: 10000 } });
    const r = await call("/api/reservation/pay", { token, method: "card" });
    expect(r.body).toEqual({ url: "https://checkout.stripe.com/c/pay/cs_1" });
    expect(stripeCalls[0].body.get("line_items[0][price_data][unit_amount]")).toBe("10000");
    expect(stripeCalls[0].body.get("metadata[reservation]")).toBe(String(id));
    const paid = { ...session(id, "deposit", 10000, { payment_status: "paid" }), metadata: { reservation: String(id), kind: "deposit", amount: "10000", product: "quasar" } };
    await hook(evt("checkout.session.completed", paid));
    expect(await status(id)).toMatchObject({ status: "deposit_paid", deposit_pi: `pi_deposit_${id}` });
    await call("/api/reservation/cancel", { token });
    expect(stripeCalls.find((c) => c.path === "refunds")!.body.get("amount")).toBe("10000");
    expect(await status(id)).toMatchObject({ status: "cancelled", refunded_cents: 10000 });
  });

  it("lets the admin refund part of a payment, balance first", async () => {
    const { id, cookie } = await depositAsked();
    await hook(evt("checkout.session.completed", session(id, "deposit", 10000, { payment_status: "paid" })));
    // the rest of the price, paid
    await call("/api/admin/preorders/request", { product: "supernova", kind: "balance" }, cookie, ADMIN);
    await hook(evt("checkout.session.completed", session(id, "balance", 69900, { payment_status: "paid" })));
    expect((await status(id)).status).toBe("paid");
    stripeCalls = [];
    const r = await call("/api/admin/preorders/refund", { id, amount: 70000 }, cookie, ADMIN);
    expect(r.body).toMatchObject({ ok: true, refunded: 70000, total: 70000 });
    expect(stripeCalls.map((c) => [c.body.get("payment_intent"), c.body.get("amount")])).toEqual([
      [`pi_balance_${id}`, "69900"], [`pi_deposit_${id}`, "100"],
    ]);
    expect((await call("/api/admin/preorders/refund", { id, amount: 10000 }, cookie, ADMIN)).status).toBe(400);
    expect((await call("/api/admin/preorders/refund", { id }, cookie, ADMIN)).body).toMatchObject({ refunded: 9900, total: 79900 });
    expect((await call("/api/admin/preorders/refund", { id }, cookie, ADMIN)).status).toBe(409);
    expect((await call("/api/admin/preorders/refund", { id }, undefined, ADMIN)).status).toBe(401);
  });
});
