/** The mail Worker's Notify entry point (mail/src/notify.ts). */
export interface MailService {
  send(notice: { from: string; to: string; subject: string; text: string; label?: string }): Promise<{ ok: true } | { ok: false; error: string }>;
}

import type { MapsEnv } from "./maps";

export interface Env extends MapsEnv {
  DB: D1Database;
  ASSETS: Fetcher;
  /** The only address that can sign in to /admin. */
  ADMIN_EMAIL: string;
  /** Sends the emails: a service binding to the mail Worker. */
  MAIL?: MailService;
  /** Sender of the sign-in and invitation emails: a mailbox in the mail Worker. */
  MAIL_FROM: string;
  /** This site, for links in emails. */
  SITE_URL: string;
  /** How many test boards there are: open invitations plus acceptances can't go above this. */
  BOARDS?: string;
  /** Sign-ups allowed per network per hour. */
  PER_IP_PER_HOUR?: string;
  /** "true" closes the form. */
  CLOSED?: string;
  /** Release files (supervisor / card images, the Nova app, Android OTAs). */
  RELEASES?: R2Bucket;
  /** The Nova owner public key (hex): checks developer certificates registered in /admin. */
  OWNER_PUB?: string;
  /** Secret: the lease key (hex) that signs developer lease renewals and revocations. */
  LEASE_KEY?: string;
  /** The pre-order site (preorder.oceanlive.org), for links in the reservation emails. */
  PREORDER_URL?: string;
  /** "true" stops new reservations (existing ones keep working). */
  PREORDERS_CLOSED?: string;
  /** Secret: Stripe API key (sk_live_… / sk_test_…). Without it, payment requests use a pasted link. */
  STRIPE_SECRET_KEY?: string;
  /** Secret: the signing secret (whsec_…) of the Stripe webhook endpoint /api/stripe/webhook. */
  STRIPE_WEBHOOK_SECRET?: string;
  /** Secret: SHA-256 (hex) of the key a build machine uses to upload app-icc releases (index.ts releaseKeyOk). */
  RELEASE_KEY_SHA256?: string;
  /**
   * Secret: SHA-256 (hex) of the owner key that unlocks the app-icc update target (the owner's own test builds),
   * sent by those builds as X-Nova-Owner-Key (releases.ts ownerKeyOk). Unset: app-icc is served to everyone.
   */
  OWNER_CHANNEL_KEY_SHA256?: string;
  /**
   * Secret: the device hashes (64 hex each, separated by commas or spaces) that keep the app-icc target. Newer app-icc
   * builds send their hash as X-Nova-Device; one that isn't listed is offered the public build instead
   * (releases.ts iccAccess). Unset: device hashes change nothing (they are still recorded for /admin).
   */
  OWNER_DEVICE_IDS?: string;
  /**
   * "1" serves the fault-code descriptions at GET /api/dtc-catalog (from RELEASES, private-catalog/ocean-dtc-catalog.json).
   * Anything else, or unset: that route answers 404. Off until the owner approves sharing them.
   */
  DTC_CATALOG_PUBLIC?: string;
  /** Seconds the public counters are reused (0: never). */
  STATS_CACHE_SECONDS?: string;
}

export function num(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export function isClosed(env: Env): boolean {
  return String(env.CLOSED ?? "").trim().toLowerCase() === "true";
}

export const boards = (env: Env) => Math.floor(num(env.BOARDS, 4));
