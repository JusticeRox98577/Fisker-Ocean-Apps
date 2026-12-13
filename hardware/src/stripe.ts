/**
 * Stripe, through its REST API (no SDK: plain fetch, form-encoded bodies, as Stripe documents).
 *
 * Used by the pre-orders and the parts shop (shop.ts). Pre-orders: each person pays their own deposit or balance from their reservation page
 * through a Stripe Checkout page made for exactly that amount. Bank payments (ACH, us_bank_account) are
 * offered first because they cost 0.8% capped at $5 against 2.9% + 30¢ for a card; they take a few days
 * to clear, which the webhook follows. Nothing is saved or charged without the person paying on Stripe's
 * page.
 *
 * Secrets (wrangler secret put): STRIPE_SECRET_KEY (sk_live_… or sk_test_…), STRIPE_WEBHOOK_SECRET
 * (whsec_…, from the webhook endpoint for https://hardware.oceanlive.org/api/stripe/webhook).
 */
import type { Env } from "./env";

export const stripeOn = (env: Env) => !!env.STRIPE_SECRET_KEY;

/** Flattens { a: { b: 1 }, c: ["x"] } into a[b]=1&c[0]=x, the way Stripe's API takes nested params. */
export function form(params: Record<string, unknown>, prefix = "", out = new URLSearchParams()): URLSearchParams {
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) v.forEach((x, i) => (typeof x === "object" ? form(x as Record<string, unknown>, `${key}[${i}]`, out) : out.append(`${key}[${i}]`, String(x))));
    else if (typeof v === "object") form(v as Record<string, unknown>, key, out);
    else out.append(key, String(v));
  }
  return out;
}

export type StripeResult = { ok: true; data: Record<string, any> } | { ok: false; error: string; status: number };

async function call(env: Env, method: "GET" | "POST", path: string, params: Record<string, unknown> = {}, idempotencyKey?: string): Promise<StripeResult> {
  if (!env.STRIPE_SECRET_KEY) return { ok: false, error: "Payments aren't set up yet.", status: 503 };
  const headers: Record<string, string> = { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, "Stripe-Version": "2024-06-20" };
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  let url = `https://api.stripe.com/v1/${path}`;
  let body: string | undefined;
  if (method === "POST") {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    body = form(params).toString();
  } else if (Object.keys(params).length) url += `?${form(params)}`;
  try {
    const res = await fetch(url, { method, headers, body });
    const data = (await res.json().catch(() => ({}))) as Record<string, any>;
    if (res.ok) return { ok: true, data };
    console.error("stripe error", res.status, data?.error?.type, data?.error?.code, data?.error?.message);
    return { ok: false, error: data?.error?.message || `Stripe answered ${res.status}.`, status: res.status };
  } catch (e) {
    console.error("stripe unreachable", e instanceof Error ? e.message : e);
    return { ok: false, error: "Couldn't reach the payment provider. Please try again in a minute.", status: 502 };
  }
}

export interface Checkout {
  /** US cents. */
  amount: number;
  email: string;
  /** What the person sees on Stripe's page and their statement line. */
  name: string;
  description: string;
  /** bank: ACH only (no card fee); card: cards (and Apple / Google Pay). */
  method: "bank" | "card";
  /** More lines on the same page (an add-on), each US cents; `amount` is the first line only. */
  extras?: { name: string; description: string; amount: number }[];
  metadata: Record<string, string>;
  successUrl: string;
  cancelUrl: string;
}

/** A Stripe Checkout page for one payment. Returns its URL. */
export async function checkout(env: Env, c: Checkout): Promise<StripeResult> {
  return call(env, "POST", "checkout/sessions", {
    mode: "payment",
    customer_email: c.email,
    payment_method_types: c.method === "bank" ? ["us_bank_account"] : ["card"],
    // bank: the person links their account through Stripe (Financial Connections) and it's verified there
    ...(c.method === "bank" ? { payment_method_options: { us_bank_account: { verification_method: "automatic" } } } : {}),
    line_items: [{ name: c.name, description: c.description, amount: c.amount }, ...(c.extras ?? [])].map((l) => (
      { quantity: 1, price_data: { currency: "usd", unit_amount: l.amount, product_data: { name: l.name, description: l.description } } })),
    payment_intent_data: { description: `${c.name}: ${c.description}`, metadata: c.metadata },
    metadata: c.metadata,
    success_url: c.successUrl,
    cancel_url: c.cancelUrl,
    // the page is made when they press Pay, so a short life is enough
    expires_at: Math.floor(Date.now() / 1000) + 60 * 60,
  });
}

/**
 * A Stripe Checkout page from params made by the caller (the parts shop, shop.ts: several line items and
 * shipping). `key` makes a retry return the same page instead of a second one.
 */
export async function checkoutWith(env: Env, params: Record<string, unknown>, key?: string): Promise<StripeResult> {
  return call(env, "POST", "checkout/sessions", params, key);
}

/** Closes a Checkout page that is still open, so it can't be paid any more. */
export async function expire(env: Env, id: string): Promise<StripeResult> {
  if (!/^cs_(test|live)_[A-Za-z0-9]+$/.test(id)) return { ok: false, error: "Not a Checkout page id.", status: 400 };
  return call(env, "POST", `checkout/sessions/${id}/expire`);
}

/** Refunds a payment (all of it, or `amount` cents). The key stops a double-click refunding twice. */
export async function refund(env: Env, paymentIntent: string, amount: number | null, key: string): Promise<StripeResult> {
  return call(env, "POST", "refunds", { payment_intent: paymentIntent, ...(amount ? { amount } : {}) }, key);
}

const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

/** Equal-time string compare. */
function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/**
 * Checks a webhook's Stripe-Signature header ("t=…,v1=…[,v1=…]"): HMAC-SHA256 of "t.body" with the
 * endpoint's secret, and a timestamp within 5 minutes of now.
 */
export async function verifyWebhook(secret: string, header: string | null, body: string, now: number): Promise<boolean> {
  if (!secret || !header) return false;
  const parts = header.split(",").map((p) => p.trim().split("=", 2) as [string, string]);
  const t = Number(parts.find(([k]) => k === "t")?.[1]);
  const sigs = parts.filter(([k]) => k === "v1").map(([, v]) => v);
  if (!Number.isFinite(t) || !sigs.length || Math.abs(now / 1000 - t) > 300) return false;
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = hex(await crypto.subtle.sign("HMAC", key, enc.encode(`${t}.${body}`)));
  return sigs.some((s) => same(s, mac));
}

/** For tests and the Stripe CLI: a valid header for `body` at `now`. */
export async function signWebhook(secret: string, body: string, now: number): Promise<string> {
  const t = Math.floor(now / 1000);
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return `t=${t},v1=${hex(await crypto.subtle.sign("HMAC", key, enc.encode(`${t}.${body}`)))}`;
}

/** One Checkout page, as Stripe has it now (status, payment_status, metadata, payment_intent). */
export async function session(env: Env, id: string): Promise<StripeResult> {
  if (!/^cs_(test|live)_[A-Za-z0-9]+$/.test(id)) return { ok: false, error: "Not a Checkout page id.", status: 400 };
  return call(env, "GET", `checkout/sessions/${id}`);
}

/** For /admin: which Stripe account and mode the key belongs to, and its latest Checkout pages. */
export async function status(env: Env): Promise<Record<string, unknown>> {
  const key = env.STRIPE_SECRET_KEY ?? "";
  if (!key) return { configured: false };
  const mode = key.startsWith("sk_live_") || key.startsWith("rk_live_") ? "live" : key.startsWith("sk_test_") || key.startsWith("rk_test_") ? "test" : "unknown";
  const [acct, list] = await Promise.all([call(env, "GET", "account"), call(env, "GET", "checkout/sessions", { limit: 8 })]);
  return {
    configured: true, mode, webhookSecret: !!env.STRIPE_WEBHOOK_SECRET,
    account: acct.ok ? { id: acct.data.id, name: acct.data.settings?.dashboard?.display_name || acct.data.business_profile?.name || "", charges: acct.data.charges_enabled } : { error: acct.error },
    sessions: list.ok ? (list.data.data as Record<string, any>[]).map((s) => ({
      id: s.id, created: s.created * 1000, status: s.status, paymentStatus: s.payment_status, amount: s.amount_total,
      reservation: s.metadata?.reservation ?? null, kind: s.metadata?.kind ?? null, livemode: s.livemode,
    })) : { error: list.error },
  };
}
