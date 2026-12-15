import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env, MailService } from "../src/env";
import worker from "../src/index";
import { signWebhook } from "../src/stripe";

const ORIGIN = "https://preorder.oceanlive.org";
const ADMIN = "https://hardware.oceanlive.org";
const WHSEC = "whsec_test_secret";
const SIG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACgAAAAKCAIAAABJ+IsHAAAAGElEQVR4nGP4P0CAYdTiUYtHLR61mFwAAIZRq437tEJBAAAAAElFTkSuQmCC";

let sent: { to: string; subject: string; text: string }[] = [];
const mail: MailService = { send: async (n) => { sent.push(n); return { ok: true }; } };
let stripeKey: string | undefined = "sk_test_x";
const testEnv = (): Env => ({ ...env, MAIL: mail, PREORDER_URL: ORIGIN, PER_IP_PER_HOUR: "1000", STRIPE_SECRET_KEY: stripeKey, STRIPE_WEBHOOK_SECRET: WHSEC });

/** Calls to Stripe's API, answered by a fake. */
let stripeCalls: { path: string; body: URLSearchParams; key: string | null }[] = [];
/** What the fake Stripe says about a Checkout page when asked (GET checkout/sessions/<id>). */
let sessions: Record<string, Record<string, unknown>> = {};
let made = 0;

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

async function hook(event: Record<string, unknown>) {
  const body = JSON.stringify(event);
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(`${ADMIN}/api/stripe/webhook`, {
    method: "POST", body,
    headers: { "Content-Type": "application/json", "Stripe-Signature": await signWebhook(WHSEC, body, Date.now()) },
  }), testEnv(), ctx);
  await waitOnExecutionContext(ctx);
  return { status: res.status, body: (await res.json()) as any };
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

const setStock = (sku: string, qty: number) => env.DB.prepare("INSERT OR REPLACE INTO shop_stock (sku, qty) VALUES (?1, ?2)").bind(sku, qty).run();
const stockOf = async (sku: string) => (await env.DB.prepare("SELECT qty FROM shop_stock WHERE sku = ?1").bind(sku).first<{ qty: number }>())?.qty ?? 0;
const orderRow = (id: number) => env.DB.prepare("SELECT * FROM shop_orders WHERE id = ?1").bind(id).first<any>();

let n = 0;
const evt = (type: string, object: Record<string, unknown>) => ({ id: `evt_shop_${++n}`, type, data: { object } });
/** A Checkout page for order `id` as Stripe sends it in events (API 2024-06-20: shipping_details on top). */
const paidSession = (id: number, extra: Record<string, unknown> = {}) => ({
  object: "checkout.session", id: `cs_test_${id}`, status: "complete", payment_status: "paid", amount_total: 0,
  payment_intent: `pi_shop_${id}`, metadata: { kind: "shop", order: String(id) },
  customer_details: { email: "buyer@example.com", name: "Pat Buyer" },
  shipping_details: { name: "Pat Buyer", address: { line1: "1 Main St", city: "Seattle", state: "WA", postal_code: "98101", country: "US" } },
  ...extra,
});

async function buy(items: { sku: string; qty: number }[]): Promise<number> {
  const r = await call("/api/shop/checkout", { items });
  expect(r.status).toBe(200);
  return r.body.order;
}

beforeEach(async () => {
  sent = [];
  stripeCalls = [];
  sessions = {};
  made = 0;
  stripeKey = "sk_test_x";
  await env.DB.batch(["shop_orders", "shop_stock", "preorders", "counters", "login_links", "sessions", "stripe_events"].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(typeof input === "string" ? input : (input as Request).url);
    if (url.hostname !== "api.stripe.com") throw new Error(`unexpected fetch ${url}`);
    const path = url.pathname.replace("/v1/", "");
    const headers = new Headers(init?.headers);
    const body = new URLSearchParams(String(init?.body ?? ""));
    stripeCalls.push({ path, body, key: headers.get("Idempotency-Key") });
    if (path === "checkout/sessions") {
      const id = `cs_test_${body.get("metadata[order]") ?? ++made}`;
      return Response.json({ id, url: `https://checkout.stripe.com/c/pay/${id}` });
    }
    if (path.startsWith("checkout/sessions/")) {
      const one = sessions[path.split("/")[2]];
      return one ? Response.json(one) : Response.json({ error: { message: "No such checkout.session" } }, { status: 404 });
    }
    return Response.json({ error: { message: "not faked" } }, { status: 404 });
  });
});
afterEach(() => vi.restoreAllMocks());

describe("the parts catalog", () => {
  it("lists the parts, all out of stock until stock is set, the kit never orderable", async () => {
    const r = (await call("/api/shop")).body;
    expect(r).toMatchObject({ open: true, shipping: 700, freeFrom: 7500 });
    expect(r.items.map((i: any) => i.sku)).toEqual(["hsd-z-05", "hsd-coupler", "lead-power", "lead-can", "lead-wake", "fuse-5a-5", "install-kit", "shell-key"]);
    expect(r.items.every((i: any) => !i.inStock)).toBe(true);
    const kit = r.items.find((i: any) => i.sku === "install-kit");
    expect(kit).toMatchObject({ price: 9900, orderable: false, note: "Coming soon: after it's been tested in a car" });
    // the Shell key is shown without a price and with the do-it-yourself guide, and can't be bought
    const shell = r.items.find((i: any) => i.sku === "shell-key");
    expect(shell).toMatchObject({ price: null, orderable: false, note: "Price coming soon" });
    expect(shell.guide.href).toBe("https://oceanlive.org/driftwood-shell");

    await setStock("hsd-z-05", 3);
    await setStock("lead-can", 50);
    await setStock("install-kit", 5);
    const again = (await call("/api/shop")).body.items;
    expect(again.find((i: any) => i.sku === "hsd-z-05")).toMatchObject({ inStock: true, left: 3, price: 3900 });
    // no exact count above 10
    expect(again.find((i: any) => i.sku === "lead-can")).toMatchObject({ inStock: true, left: null });
    expect(again.find((i: any) => i.sku === "install-kit")).toMatchObject({ inStock: false });
  });

  it("refuses unknown parts, the install kit, bad quantities and parts out of stock", async () => {
    await setStock("hsd-z-05", 2);
    await setStock("install-kit", 5);
    const bad = async (items: unknown, status: number, text: string) => {
      const r = await call("/api/shop/checkout", { items });
      expect(r.status).toBe(status);
      expect(r.body.error).toContain(text);
    };
    await bad([], 400, "empty");
    await bad("nope", 400, "empty");
    await bad([{ sku: "nope", qty: 1 }], 400, "isn't sold here");
    await bad([{ sku: "install-kit", qty: 1 }], 400, "can't be ordered yet");
    await setStock("shell-key", 5);
    await bad([{ sku: "shell-key", qty: 1 }], 400, "can't be ordered yet");
    await bad([{ sku: "hsd-z-05", qty: 0 }], 400, "Choose how many");
    await bad([{ sku: "hsd-z-05", qty: 1.5 }], 400, "Choose how many");
    await bad([{ sku: "hsd-z-05", qty: 5 }], 400, "up to 4");
    await bad([{ sku: "hsd-z-05", qty: 3 }], 409, "Only 2");
    // the same part twice counts together
    await bad([{ sku: "hsd-z-05", qty: 2 }, { sku: "hsd-z-05", qty: 1 }], 409, "Only 2");
    await bad([{ sku: "lead-wake", qty: 1 }], 409, "out of stock");
    expect(stripeCalls).toHaveLength(0);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM shop_orders").first("n")).toBe(0);
  });

  it("says so when Stripe isn't set up, and checks where the request comes from", async () => {
    await setStock("hsd-z-05", 2);
    stripeKey = undefined;
    const r = await call("/api/shop/checkout", { items: [{ sku: "hsd-z-05", qty: 1 }] });
    expect(r.status).toBe(503);
    expect(r.body.error).toContain("isn't open yet");
    expect((await call("/api/shop")).body.open).toBe(false);
    stripeKey = "sk_test_x";
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request(`${ORIGIN}/api/shop/checkout`, {
      method: "POST", headers: { "Content-Type": "application/json", Origin: "https://evil.example" }, body: JSON.stringify({ items: [{ sku: "hsd-z-05", qty: 1 }] }),
    }), testEnv(), ctx);
    expect(res.status).toBe(403);
  });
});

describe("checking out", () => {
  it("makes a card Checkout page with the server's prices, US shipping and the order in metadata", async () => {
    await setStock("hsd-z-05", 4);
    await setStock("fuse-5a-5", 10);
    // the page can't set prices: anything else it sends is ignored
    const r = await call("/api/shop/checkout", { items: [{ sku: "hsd-z-05", qty: 1, price: 1 }, { sku: "fuse-5a-5", qty: 2 }] });
    expect(r.status).toBe(200);
    const id = r.body.order;
    expect(r.body.url).toBe(`https://checkout.stripe.com/c/pay/cs_test_${id}`);
    const b = stripeCalls[0].body;
    expect(stripeCalls[0].key).toBe(`shop-${id}`);
    expect(b.get("mode")).toBe("payment");
    expect(b.get("payment_method_types[0]")).toBe("card");
    expect(b.get("payment_method_types[1]")).toBeNull();
    expect(b.get("line_items[0][price_data][unit_amount]")).toBe("3900");
    expect(b.get("line_items[0][quantity]")).toBe("1");
    expect(b.get("line_items[0][price_data][currency]")).toBe("usd");
    expect(b.get("line_items[1][price_data][unit_amount]")).toBe("600");
    expect(b.get("line_items[1][quantity]")).toBe("2");
    expect(b.get("shipping_address_collection[allowed_countries][0]")).toBe("US");
    expect(b.get("shipping_address_collection[allowed_countries][1]")).toBeNull();
    expect(b.get("shipping_options[0][shipping_rate_data][fixed_amount][amount]")).toBe("700");
    expect(b.get("shipping_options[1][shipping_rate_data][type]")).toBeNull();
    expect(b.get("metadata[kind]")).toBe("shop");
    expect(b.get("metadata[order]")).toBe(String(id));
    expect(b.get("success_url")).toBe(`${ORIGIN}/parts?order=${id}&session={CHECKOUT_SESSION_ID}`);
    expect(b.get("cancel_url")).toBe(`${ORIGIN}/parts?order=${id}&cancelled=1`);
    expect(await orderRow(id)).toMatchObject({ status: "pending", subtotal_cents: 5100, shipping_cents: 700, total_cents: 5800, stripe_session: `cs_test_${id}` });
    // nothing is taken from stock until it's paid
    expect(await stockOf("hsd-z-05")).toBe(4);
  });

  it("ships free from $75", async () => {
    await setStock("hsd-z-05", 4);
    const id = await buy([{ sku: "hsd-z-05", qty: 2 }]);
    const b = stripeCalls[0].body;
    expect(b.get("shipping_options[0][shipping_rate_data][fixed_amount][amount]")).toBe("0");
    expect(b.get("shipping_options[0][shipping_rate_data][display_name]")).toBe("Free shipping (US)");
    expect(await orderRow(id)).toMatchObject({ subtotal_cents: 7800, shipping_cents: 0, total_cents: 7800 });
  });
});

describe("the shop's webhook", () => {
  it("marks the order paid, takes the stock, emails the buyer and the admin, once", async () => {
    await setStock("hsd-z-05", 4);
    await setStock("lead-can", 3);
    const id = await buy([{ sku: "hsd-z-05", qty: 1 }, { sku: "lead-can", qty: 2 }]);
    const e = evt("checkout.session.completed", paidSession(id, { amount_total: 7600 }));
    expect((await hook(e)).body).toEqual({ ok: true });
    const o = await orderRow(id);
    expect(o).toMatchObject({ status: "paid", payment_intent: `pi_shop_${id}`, email: "buyer@example.com", name: "Pat Buyer", stock_note: "" });
    expect(JSON.parse(o.shipping_address)).toMatchObject({ line1: "1 Main St", city: "Seattle" });
    expect(await stockOf("hsd-z-05")).toBe(3);
    expect(await stockOf("lead-can")).toBe(1);
    const receipt = sent.find((m) => m.to === "buyer@example.com")!;
    expect(receipt.subject).toContain(`order ${id}`);
    expect(receipt.text).toContain("2 x Driftwood CAN lead");
    expect(receipt.text).toContain("Total paid: $76");
    const notice = sent.find((m) => m.to === env.ADMIN_EMAIL)!;
    expect(notice.subject).toContain("New parts order");
    expect(notice.text).toContain("1 Main St");

    // the same event again, and a second event for the same page: nothing more happens
    sent = [];
    expect((await hook(e)).body).toEqual({ ok: true, duplicate: true });
    await hook(evt("checkout.session.completed", paidSession(id, { amount_total: 7600 })));
    expect(sent).toHaveLength(0);
    expect(await stockOf("hsd-z-05")).toBe(3);
    expect(await stockOf("lead-can")).toBe(1);
  });

  it("reads the newer collected_information.shipping_details too", async () => {
    await setStock("fuse-5a-5", 2);
    const id = await buy([{ sku: "fuse-5a-5", qty: 1 }]);
    const s = paidSession(id, { amount_total: 1300 }) as Record<string, unknown>;
    delete s.shipping_details;
    s.collected_information = { shipping_details: { name: "Robin Roe", address: { line1: "9 Elm Rd", city: "Austin", state: "TX", postal_code: "78701", country: "US" } } };
    await hook(evt("checkout.session.completed", s));
    expect(await orderRow(id)).toMatchObject({ status: "paid", name: "Robin Roe" });
    expect(sent.find((m) => m.to === env.ADMIN_EMAIL)!.text).toContain("9 Elm Rd");
  });

  it("keeps an order whose stock ran short, never going below 0, and flags it to the admin", async () => {
    await setStock("hsd-coupler", 2);
    const a = await buy([{ sku: "hsd-coupler", qty: 2 }]);
    const b = await buy([{ sku: "hsd-coupler", qty: 1 }]);
    await hook(evt("checkout.session.completed", paidSession(a, { amount_total: 6500 })));
    sent = [];
    await hook(evt("checkout.session.completed", paidSession(b, { amount_total: 3600 })));
    expect(await stockOf("hsd-coupler")).toBe(0);
    expect((await orderRow(b)).status).toBe("paid");
    expect((await orderRow(b)).stock_note).toContain("had 0");
    expect(sent.find((m) => m.to === env.ADMIN_EMAIL)!.subject).toContain("stock ran short");
  });

  it("ignores an unpaid completion and cancels the order when the page expires", async () => {
    await setStock("lead-power", 2);
    const id = await buy([{ sku: "lead-power", qty: 1 }]);
    await hook(evt("checkout.session.completed", paidSession(id, { payment_status: "unpaid" })));
    expect((await orderRow(id)).status).toBe("pending");
    await hook(evt("checkout.session.expired", paidSession(id, { status: "expired", payment_status: "unpaid" })));
    expect((await orderRow(id)).status).toBe("cancelled");
    expect(await stockOf("lead-power")).toBe(2);
    // a payment can't revive it, and another order's page doesn't count
    await hook(evt("checkout.session.completed", paidSession(id)));
    expect((await orderRow(id)).status).toBe("cancelled");
    const other = await buy([{ sku: "lead-power", qty: 1 }]);
    await hook(evt("checkout.session.completed", paidSession(other, { id: "cs_test_someoneelse" })));
    expect((await orderRow(other)).status).toBe("pending");
    expect(sent).toHaveLength(0);
  });

  it("leaves the pre-order payments to the pre-order code", async () => {
    // a reservation's payment event: no shop order changes, and the pre-order path still answers
    await setStock("lead-wake", 1);
    const id = await buy([{ sku: "lead-wake", qty: 1 }]);
    const r = await hook(evt("checkout.session.completed", {
      object: "checkout.session", amount_total: 10000, payment_status: "paid", payment_intent: "pi_x",
      metadata: { reservation: String(id), kind: "deposit", amount: "10000", product: "supernova" },
    }));
    expect(r.body).toEqual({ ok: true });
    expect((await orderRow(id)).status).toBe("pending");
    expect(await stockOf("lead-wake")).toBe(1);

    // and a real reservation's deposit is still marked paid
    sent = [];
    await call("/api/preorder", { product: "light", email: "sam@example.com", name: "Sam", consent: true, signedName: "Sam Jones", signature: SIG });
    const token = sent[0].text.match(/\/reservation#([A-Za-z0-9_-]+)/)![1];
    await call("/api/reservation/confirm", { token });
    const row = await env.DB.prepare("SELECT id FROM preorders WHERE email = 'sam@example.com'").first<{ id: number }>();
    await env.DB.prepare("UPDATE preorders SET status = 'deposit_requested' WHERE id = ?1").bind(row!.id).run();
    await hook(evt("checkout.session.completed", {
      object: "checkout.session", amount_total: 10000, payment_status: "paid", payment_intent: "pi_dep",
      metadata: { reservation: String(row!.id), kind: "deposit", amount: "10000", product: "light" },
    }));
    expect(await env.DB.prepare("SELECT status, deposit_pi FROM preorders WHERE id = ?1").bind(row!.id).first()).toEqual({ status: "deposit_paid", deposit_pi: "pi_dep" });
  });
});

describe("coming back from Stripe", () => {
  it("asks Stripe how it went, only with the order's own page id", async () => {
    await setStock("lead-can", 2);
    const id = await buy([{ sku: "lead-can", qty: 1 }]);
    expect((await call(`/api/shop/order?id=${id}&session=cs_test_wrong`)).status).toBe(404);
    expect((await call(`/api/shop/order?id=${id}&session=nope`)).status).toBe(404);
    // not paid yet
    sessions[`cs_test_${id}`] = { ...paidSession(id, { amount_total: 2200 }), status: "open", payment_status: "unpaid" };
    expect((await call(`/api/shop/order?id=${id}&session=cs_test_${id}`)).body).toMatchObject({ status: "pending" });
    // paid on Stripe's page, before the webhook
    sessions[`cs_test_${id}`] = paidSession(id, { amount_total: 2200 });
    const r = (await call(`/api/shop/order?id=${id}&session=cs_test_${id}`)).body;
    expect(r).toMatchObject({ id, status: "paid", total: 2200, line: expect.stringContaining("Paid, thanks") });
    expect(r.email).toBeUndefined();
    expect(await stockOf("lead-can")).toBe(1);
    // the webhook afterwards: nothing more happens
    sent = [];
    await hook(evt("checkout.session.completed", paidSession(id, { amount_total: 2200 })));
    expect(sent).toHaveLength(0);
    expect(await stockOf("lead-can")).toBe(1);
  });
});

describe("the shop in /admin", () => {
  it("sets stock, lists orders newest first, and marks one shipped with an email", async () => {
    const cookie = await signIn();
    expect((await call("/api/admin/shop/stock", { sku: "hsd-z-05", qty: 5 })).status).toBe(401);
    expect((await call("/api/admin/shop/stock", { sku: "nope", qty: 5 }, cookie, ADMIN)).status).toBe(400);
    expect((await call("/api/admin/shop/stock", { sku: "hsd-z-05", qty: -1 }, cookie, ADMIN)).status).toBe(400);
    expect((await call("/api/admin/shop/stock", { sku: "hsd-z-05", qty: 5 }, cookie, ADMIN)).body).toEqual({ ok: true, sku: "hsd-z-05", qty: 5 });
    const first = await buy([{ sku: "hsd-z-05", qty: 1 }]);
    const second = await buy([{ sku: "hsd-z-05", qty: 2 }]);
    await hook(evt("checkout.session.completed", paidSession(first, { amount_total: 4600 })));

    const list = (await call("/api/admin/shop", undefined, cookie, ADMIN)).body;
    expect(list.items.find((i: any) => i.sku === "hsd-z-05").stock).toBe(4);
    expect(list.orders.map((o: any) => o.id)).toEqual([second, first]);
    expect(list.orders[1]).toMatchObject({ status: "paid", total: 4600, address: ["1 Main St", "Seattle WA 98101"] });

    expect((await call("/api/admin/shop/ship", { id: second }, cookie, ADMIN)).status).toBe(409);
    sent = [];
    expect((await call("/api/admin/shop/ship", { id: first, tracking: "USPS 9400 1234" }, cookie, ADMIN)).body).toEqual({ ok: true, emailed: true });
    expect(await orderRow(first)).toMatchObject({ status: "shipped", tracking: "USPS 9400 1234" });
    expect(sent[0]).toMatchObject({ to: "buyer@example.com", subject: expect.stringContaining("has shipped") });
    expect(sent[0].text).toContain("USPS 9400 1234");
    expect((await call("/api/admin/shop/ship", { id: first }, cookie, ADMIN)).status).toBe(409);
  });
});
