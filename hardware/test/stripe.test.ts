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
let pages = 0;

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
  pages = 0;
  await env.DB.batch(["preorders", "late_refunds", "build_steps", "counters", "login_links", "sessions", "stripe_events"].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(typeof input === "string" ? input : (input as Request).url);
    if (url.hostname !== "api.stripe.com") throw new Error(`unexpected fetch ${url}`);
    const path = url.pathname.replace("/v1/", "");
    const headers = new Headers(init?.headers);
    stripeCalls.push({ path, body: new URLSearchParams(String(init?.body ?? "")), key: headers.get("Idempotency-Key") });
    if (path === "checkout/sessions") {
      // each page made is open until it's paid or expired
      const id = `cs_test_${++pages}`;
      const b = new URLSearchParams(String(init?.body ?? ""));
      sessions[id] = { id, status: "open", metadata: { reservation: b.get("metadata[reservation]"), kind: b.get("metadata[kind]") } };
      return Response.json({ id, url: "https://checkout.stripe.com/c/pay/cs_1" });
    }
    if (path.startsWith("checkout/sessions/") && path.endsWith("/expire")) {
      const one = sessions[path.split("/")[2]];
      if (!one || one.status !== "open") return Response.json({ error: { message: "Only open sessions can be expired" } }, { status: 400 });
      one.status = "expired";
      return Response.json(one);
    }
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
    const made = stripeCalls.filter((c) => c.path === "checkout/sessions");
    expect(made[1].body.get("payment_method_types[0]")).toBe("card");
    // the bank page left open was closed first, so the deposit can't be paid on both
    expect(stripeCalls.some((c) => c.path === "checkout/sessions/cs_test_1/expire")).toBe(true);
    expect(sessions.cs_test_1.status).toBe("expired");
    expect(sessions.cs_test_2.status).toBe("open");
  });

  it("won't make a second page once the first one was paid, until Stripe's answer is in", async () => {
    const { token, id } = await depositAsked();
    await call("/api/reservation/pay", { token, method: "card" });
    sessions.cs_test_1.status = "complete";
    sessions.cs_test_1.payment_status = "paid";
    const again = await call("/api/reservation/pay", { token, method: "bank" });
    expect(again.status).toBe(409);
    expect(stripeCalls.filter((c) => c.path === "checkout/sessions")).toHaveLength(1);
    // once the deposit is recorded, the balance gets its own page whatever happened to the deposit's
    await hook(evt("checkout.session.completed", session(id, "deposit", 10000, { payment_status: "paid" })));
    expect((await status(id)).status).toBe("deposit_paid");
  });

  it("refunds a bank payment that clears after they cancelled, once, and doesn't ask a cancelled person to pay again", async () => {
    const { id, token } = await depositAsked();
    await hook(evt("checkout.session.completed", session(id, "deposit", 10000, { payment_status: "unpaid" })));
    expect(await status(id)).toMatchObject({ status: "deposit_requested", pay_state: "processing", deposit_pi: `pi_deposit_${id}` });
    sent = [];
    await call("/api/reservation/cancel", { token });
    expect(stripeCalls.some((c) => c.path === "refunds")).toBe(false);
    expect(await status(id)).toMatchObject({ status: "cancelled", pay_state: "" });
    // days later it clears: refunded automatically, and the admin is told
    sent = [];
    await hook(evt("checkout.session.async_payment_succeeded", session(id, "deposit", 10000, { payment_status: "paid" })));
    let refunds = stripeCalls.filter((c) => c.path === "refunds");
    expect(refunds).toHaveLength(1);
    expect(refunds[0].body.get("payment_intent")).toBe(`pi_deposit_${id}`);
    expect(await status(id)).toMatchObject({ status: "cancelled", refunded_cents: 10000 });
    expect(sent.filter((m) => m.to === env.ADMIN_EMAIL && m.text.includes("refunded automatically"))).toHaveLength(1);
    // the same payment again (another event, or their return from Stripe): counted and announced once
    sent = [];
    await hook(evt("checkout.session.completed", session(id, "deposit", 10000, { payment_status: "paid" })));
    refunds = stripeCalls.filter((c) => c.path === "refunds");
    expect(refunds).toHaveLength(1);
    expect((await status(id)).refunded_cents).toBe(10000);
    expect(sent).toHaveLength(0);
    // a bank payment bouncing after the cancellation: the admin hears, the person isn't asked to pay
    await hook(evt("checkout.session.async_payment_failed", session(id, "balance", 69900, { payment_status: "unpaid" })));
    expect(sent.some((m) => m.to === "sam@example.com")).toBe(false);
    expect(sent.some((m) => m.to === env.ADMIN_EMAIL && m.text.includes("Nothing was asked of them"))).toBe(true);
  });

  it("starts over with no old payments when a cancelled reservation is confirmed again", async () => {
    const { id, token } = await depositAsked();
    await hook(evt("checkout.session.completed", session(id, "deposit", 10000, { payment_status: "paid" })));
    await call("/api/reservation/cancel", { token });
    expect(await status(id)).toMatchObject({ status: "cancelled", refunded_cents: 10000 });
    // they open their link again and confirm, are asked for the deposit again, pay, and cancel again
    await call("/api/reservation/confirm", { token });
    expect(await status(id)).toMatchObject({ status: "confirmed", refunded_cents: 0, deposit_pi: null, pay_state: "" });
    await env.DB.prepare("UPDATE preorders SET status = 'deposit_requested' WHERE id = ?1").bind(id).run();
    await hook(evt("checkout.session.completed", { ...session(id, "deposit", 10000, { payment_status: "paid" }), payment_intent: `pi_again_${id}` }));
    expect(await status(id)).toMatchObject({ status: "deposit_paid", deposit_pi: `pi_again_${id}` });
    stripeCalls = [];
    await call("/api/reservation/cancel", { token });
    const refund = stripeCalls.find((c) => c.path === "refunds")!;
    expect([refund.body.get("payment_intent"), refund.body.get("amount")]).toEqual([`pi_again_${id}`, "10000"]);
    expect(await status(id)).toMatchObject({ status: "cancelled", refunded_cents: 10000 });
  });

  it("lets the admin refund the balance too after a cancellation that followed paying in full", async () => {
    const { id, token, cookie } = await depositAsked();
    await hook(evt("checkout.session.completed", session(id, "deposit", 10000, { payment_status: "paid" })));
    await call("/api/admin/preorders/request", { product: "supernova", kind: "balance" }, cookie, ADMIN);
    await hook(evt("checkout.session.completed", session(id, "balance", 69900, { payment_status: "paid" })));
    expect((await status(id)).status).toBe("paid");
    // the balance email sent a fresh link: use it (written here instead of read from the email)
    await env.DB.prepare("UPDATE preorders SET token_hash = ?2 WHERE id = ?1").bind(id, await sha256(token)).run();
    await call("/api/reservation/cancel", { token });
    expect((await status(id)).status).toBe("cancelled");
    // marking it confirmed would lose track of the money: refused until it's refunded
    expect((await call("/api/admin/preorders/mark", { id, status: "confirmed" }, cookie, ADMIN)).status).toBe(409);
    stripeCalls = [];
    expect((await call("/api/admin/preorders/refund", { id }, cookie, ADMIN)).body).toMatchObject({ refunded: 79900 });
    expect(stripeCalls.map((c) => [c.body.get("payment_intent"), c.body.get("amount")])).toEqual([
      [`pi_balance_${id}`, "69900"], [`pi_deposit_${id}`, "10000"],
    ]);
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
    expect(view).toMatchObject({ product: "quasar", productName: "Driftwood Quasar", status: "deposit_requested", price: 50000, owed: { kind: "deposit", amount: 10000 } });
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

  /** A SuperNova whose balance is asked for, reserved at `price` (59900: before the $799 price), deposit paid. */
  async function atBalance(email: string, price: number, status = "balance_requested", product = "supernova"): Promise<{ token: string; id: number }> {
    const token = randomTokenFor(email);
    const now = Date.now() - 86_400_000;
    await env.DB.prepare(`INSERT INTO preorders (product, email, name, status, token_hash, price_cents, deposit_cents, created_at, confirmed_at,
        paid_at, balance_requested_at, deposit_pi, batch, sig_name, sig_at, sig_version)
      VALUES (?1, ?2, 'Sam', ?3, ?4, ?5, 10000, ?6, ?6, ?6, ?6, ?7, 1, 'Sam Jones', ?6, '2026-11-28.4')`)
      .bind(product, email, status, await sha256(token), price, now, `pi_deposit_${email}`).run();
    const id = (await env.DB.prepare("SELECT id FROM preorders WHERE email = ?1").bind(email).first<{ id: number }>())!.id;
    return { token, id };
  }
  const randomTokenFor = (email: string) => (email.replace(/[^a-z0-9]/g, "") + "x".repeat(43)).slice(0, 43);
  const balanceSession = (id: number, amount: number, warranty: boolean) => ({
    object: "checkout.session", amount_total: amount, payment_intent: `pi_balance_${id}`, payment_status: "paid",
    metadata: { reservation: String(id), kind: "balance", amount: String(amount), product: "supernova", ...(warranty ? { warranty: "1", warranty_cents: "7900" } : {}) },
  });
  const row = async (id: number) => env.DB.prepare("SELECT status, warranty_cents, refunded_cents FROM preorders WHERE id = ?1").bind(id).first<any>();

  it("offers the 3-year add-on only at the balance of a Driftwood Harbor reserved below $799", async () => {
    const old = await atBalance("old@example.com", 59900);
    const now = await atBalance("new@example.com", 79900);
    const early = await atBalance("early@example.com", 59900, "deposit_requested");
    const light = await atBalance("light@example.com", 17900, "balance_requested", "light");
    expect((await call("/api/reservation", { token: old.token })).body).toMatchObject({ warranty: false, warrantyOffer: 7900, owed: { kind: "balance", amount: 49900 } });
    expect((await call("/api/reservation", { token: now.token })).body).toMatchObject({ warranty: true, warrantyOffer: 0 });
    expect((await call("/api/reservation", { token: early.token })).body).toMatchObject({ warranty: false, warrantyOffer: 0 });
    expect((await call("/api/reservation", { token: light.token })).body).toMatchObject({ warranty: false, warrantyOffer: 0 });
    // asking for it where it isn't offered is refused, and makes no payment page
    const refused = await call("/api/reservation/pay", { token: now.token, method: "card", warranty: true });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toContain("already included");
    expect((await call("/api/reservation/pay", { token: early.token, method: "card", warranty: true })).status).toBe(400);
    expect((await call("/api/reservation/pay", { token: light.token, method: "card", warranty: true })).status).toBe(400);
    expect(stripeCalls).toHaveLength(0);
  });

  it("adds $79 to the balance as its own line when chosen, records it, mentions it, and refunds it", async () => {
    const { token, id } = await atBalance("old@example.com", 59900);
    // the page sends only a yes: an amount or price from it is ignored
    const r = await call("/api/reservation/pay", { token, method: "card", warranty: true, amount: 100, warrantyCents: 1, price: 1 });
    expect(r.body.url).toBeTruthy();
    const b = stripeCalls[0].body;
    expect(b.get("line_items[0][price_data][unit_amount]")).toBe("49900");
    expect(b.get("line_items[1][price_data][unit_amount]")).toBe("7900");
    expect(b.get("line_items[1][price_data][product_data][name]")).toBe("3 years of hardware and support");
    expect(b.get("metadata[amount]")).toBe("57800");
    expect(b.get("metadata[warranty]")).toBe("1");
    sent = [];
    await hook(evt("checkout.session.completed", balanceSession(id, 57800, true)));
    expect(await row(id)).toMatchObject({ status: "paid", warranty_cents: 7900 });
    expect(sent.some((m) => m.subject.includes("doesn't match"))).toBe(false);
    const receipt = sent.find((m) => m.to === "old@example.com")!;
    expect(receipt.text).toContain("$578 payment is in");
    expect(receipt.text).toContain("$79 add-on for 3 years of hardware and support");
    expect((await call("/api/reservation", { token })).body).toMatchObject({ status: "paid", warranty: true, warrantyOffer: 0 });
    const cookie = await signIn();
    const list = (await call("/api/admin/preorders", undefined, cookie, ADMIN)).body;
    expect(list.preorders.find((x: any) => x.id === id)).toMatchObject({ warranty: 7900, canAddWarranty: false });
    // refunds count the add-on: balance with it first, then the deposit
    stripeCalls = [];
    expect((await call("/api/admin/preorders/refund", { id }, cookie, ADMIN)).body).toMatchObject({ refunded: 67800, total: 67800 });
    expect(stripeCalls.map((c) => [c.body.get("payment_intent"), c.body.get("amount")])).toEqual([
      [`pi_balance_${id}`, "57800"], ["pi_deposit_old@example.com", "10000"],
    ]);
  });

  it("leaves the balance as before when the add-on isn't chosen", async () => {
    const { token, id } = await atBalance("old@example.com", 59900);
    await call("/api/reservation/pay", { token, method: "bank" });
    const b = stripeCalls[0].body;
    expect(b.get("line_items[0][price_data][unit_amount]")).toBe("49900");
    expect(b.has("line_items[1][price_data][unit_amount]")).toBe(false);
    expect(b.get("metadata[amount]")).toBe("49900");
    expect(b.has("metadata[warranty]")).toBe(false);
    sent = [];
    // metadata claiming the add-on without the money for it doesn't set it on a page that didn't have it
    await hook(evt("checkout.session.completed", balanceSession(id, 49900, false)));
    expect(await row(id)).toMatchObject({ status: "paid", warranty_cents: 0 });
    expect(sent.find((m) => m.to === "old@example.com")!.text).not.toContain("3 years");
    expect((await call("/api/reservation", { token })).body).toMatchObject({ warranty: false, warrantyOffer: 0 });
    const cookie = await signIn();
    expect((await call("/api/admin/preorders/refund", { id }, cookie, ADMIN)).body).toMatchObject({ refunded: 59900 });
  });

  it("lets the admin record the add-on by hand with a balance paid outside Stripe", async () => {
    const { id } = await atBalance("old@example.com", 59900);
    const now = await atBalance("new@example.com", 79900);
    const cookie = await signIn();
    expect((await call("/api/admin/preorders/mark", { id: now.id, status: "paid", warranty: true }, cookie, ADMIN)).status).toBe(400);
    expect((await call("/api/admin/preorders/mark", { id, status: "deposit_paid", warranty: true }, cookie, ADMIN)).status).toBe(400);
    expect((await call("/api/admin/preorders/mark", { id, status: "paid", warranty: true }, cookie, ADMIN)).body.ok).toBe(true);
    expect(await row(id)).toMatchObject({ status: "paid", warranty_cents: 7900 });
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
