import { env } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { senderCaps, sendNotice } from "../src/notify";
import { PNG_B64 } from "./fixtures";

function mockResend() {
  return vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => Response.json({ id: "re_n1" }));
}

describe("sendNotice (for other Workers)", () => {
  it("sends from a mailbox here and keeps a copy in Sent", async () => {
    const resend = mockResend();
    const e: Env = { ...env, RESEND_API_KEY: "test", RESEND_FETCH: resend as unknown as typeof fetch };
    const r = await sendNotice(e, { from: "justice@oceanlive.org", to: "tester@example.com", subject: "You've been picked", text: "Hi" });
    expect(r).toEqual({ ok: true });
    const payload = JSON.parse(String(resend.mock.calls[0][1]?.body));
    expect(payload.from).toMatch(/justice@oceanlive\.org/);
    expect(payload.to).toEqual(["tester@example.com"]);
    const row = await env.DB.prepare("SELECT folder, subject FROM messages WHERE mailbox = 'justice@oceanlive.org' AND subject = ?1")
      .bind("You've been picked")
      .first();
    expect(row).toEqual({ folder: "sent", subject: "You've been picked" });
  });

  it("refuses a sender that isn't a mailbox, more than one recipient, or an empty notice", async () => {
    const resend = mockResend();
    const e: Env = { ...env, RESEND_API_KEY: "test", RESEND_FETCH: resend as unknown as typeof fetch };
    expect(await sendNotice(e, { from: "ceo@bank.com", to: "a@example.com", subject: "x", text: "y" })).toMatchObject({ ok: false });
    expect(await sendNotice(e, { from: "nobody@oceanlive.org", to: "a@example.com", subject: "x", text: "y" })).toMatchObject({ ok: false });
    expect(await sendNotice(e, { from: "justice@oceanlive.org", to: "a@example.com, b@example.com", subject: "x", text: "y" })).toMatchObject({ ok: false });
    expect(await sendNotice(e, { from: "justice@oceanlive.org", to: "a@example.com", subject: "", text: "y" })).toMatchObject({ ok: false });
    expect(resend).not.toHaveBeenCalled();
  });

  it("passes on Resend's refusal", async () => {
    const resend = vi.fn(async () => Response.json({ message: "domain not verified" }, { status: 403 }));
    const e: Env = { ...env, RESEND_API_KEY: "test", RESEND_FETCH: resend as unknown as typeof fetch };
    const r = await sendNotice(e, { from: "justice@oceanlive.org", to: "a@example.com", subject: "x", text: "y" });
    expect(r).toEqual({ ok: false, error: "Resend didn't send it: domain not verified" });
  });

  it("sets Reply-To and attaches files when given", async () => {
    const resend = mockResend();
    const e: Env = { ...env, RESEND_API_KEY: "test", RESEND_FETCH: resend as unknown as typeof fetch };
    const png = Uint8Array.from(atob(PNG_B64), (c) => c.charCodeAt(0));
    const r = await sendNotice(e, {
      from: "justice@oceanlive.org",
      to: "owner@example.com",
      subject: "Report with a photo",
      text: "See the photo",
      replyTo: "reporter@example.com",
      attachments: [{ filename: "photo-1.png", contentType: "image/png", content: png }],
    });
    expect(r).toEqual({ ok: true });
    const payload = JSON.parse(String(resend.mock.calls[0][1]?.body));
    expect(payload.reply_to).toEqual(["reporter@example.com"]);
    expect(payload.attachments).toEqual([{ filename: "photo-1.png", content: PNG_B64, content_type: "image/png" }]);
  });

  it("refuses a bad Reply-To or too many or empty attachments, and sends no Reply-To by default", async () => {
    const resend = mockResend();
    const e: Env = { ...env, RESEND_API_KEY: "test", RESEND_FETCH: resend as unknown as typeof fetch };
    const base = { from: "justice@oceanlive.org", to: "a@example.com", subject: "x", text: "y" };
    expect(await sendNotice(e, { ...base, replyTo: "not an address" })).toMatchObject({ ok: false });
    expect(await sendNotice(e, { ...base, replyTo: "a@example.com\r\nBcc: b@example.com" })).toMatchObject({ ok: false });
    const one = { filename: "a.png", contentType: "image/png", content: new Uint8Array([1]) };
    expect(await sendNotice(e, { ...base, attachments: Array(6).fill(one) })).toMatchObject({ ok: false });
    expect(await sendNotice(e, { ...base, attachments: [{ ...one, content: new Uint8Array() }] })).toMatchObject({ ok: false });
    expect(resend).not.toHaveBeenCalled();
    expect(await sendNotice(e, base)).toEqual({ ok: true });
    const payload = JSON.parse(String(resend.mock.calls[0][1]?.body));
    expect(payload.reply_to).toBeUndefined();
    expect(payload.attachments).toBeUndefined();
  });

  it("escapes what a form sent in the HTML version (the site's Nova reports quote what owners typed)", async () => {
    const resend = mockResend();
    const e: Env = { ...env, RESEND_API_KEY: "test", RESEND_FETCH: resend as unknown as typeof fetch };
    const text = "> <script>alert(1)</script>\n> <img src=x onerror=alert(1)> & more";
    expect(await sendNotice(e, { from: "justice@oceanlive.org", to: "a@example.com", subject: "Nova report <b>x</b>", text })).toEqual({ ok: true });
    const payload = JSON.parse(String(resend.mock.calls[0][1]?.body));
    expect(payload.text).toBe(text);
    expect(payload.html).not.toMatch(/<script|<img src=x|<b>x/);
    expect(payload.html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("stops a sender at its own NOTICE_PER_DAY cap and leaves other senders alone", async () => {
    const resend = mockResend();
    const e: Env = { ...env, RESEND_API_KEY: "test", RESEND_FETCH: resend as unknown as typeof fetch, NOTICE_PER_DAY: "Justice@OceanLive.org=2, bad, x=" };
    expect(senderCaps(e.NOTICE_PER_DAY)).toEqual(new Map([["justice@oceanlive.org", 2]]));
    const base = { from: "justice@oceanlive.org", to: "a@example.com", subject: "capped", text: "y" };
    const now = Date.UTC(2031, 0, 1);
    expect(await sendNotice(e, base, now)).toEqual({ ok: true });
    expect(await sendNotice(e, base, now)).toEqual({ ok: true });
    expect(await sendNotice(e, base, now)).toMatchObject({ ok: false, error: expect.stringMatching(/notices for today/) });
    expect(resend).toHaveBeenCalledTimes(2);
    // A day later it can send again.
    expect(await sendNotice(e, base, now + 24 * 3600 * 1000 + 1)).toEqual({ ok: true });
  });
});
