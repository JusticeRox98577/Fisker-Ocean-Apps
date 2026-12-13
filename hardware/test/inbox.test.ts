import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { Env, MailService } from "../src/env";
import worker from "../src/index";

const ORIGIN = "https://hardware.oceanlive.org";
let sent: { text: string }[] = [];
const mail: MailService = { send: async (n) => { sent.push(n); return { ok: true }; } };
const testEnv = (): Env => ({ ...env, MAIL: mail });

async function call(path: string, init: RequestInit & { cookie?: string } = {}) {
  const headers = new Headers(init.headers);
  if (init.cookie) headers.set("Cookie", init.cookie);
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(`${ORIGIN}${path}`, { ...init, headers }), testEnv(), ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

async function signIn() {
  sent = [];
  const h = { "Content-Type": "application/json", Origin: ORIGIN };
  await call("/api/admin/login", { method: "POST", body: "{}", headers: h });
  const token = sent[0].text.match(/#login=([A-Za-z0-9_-]+)/)![1];
  const res = await call("/api/admin/session", { method: "POST", body: JSON.stringify({ token }), headers: h });
  return res.headers.get("Set-Cookie")!.split(";")[0];
}

describe("the Inbox", () => {
  it("deletes a file only on a JSON request from the admin page itself", async () => {
    const key = "inbox/0123456789abcdef/log.txt";
    await env.RELEASES!.put(key, "hello");
    const cookie = await signIn();
    const body = JSON.stringify({ key });
    // a form post from a sibling subdomain: same-site, so the cookie goes along
    const sibling = await call("/api/admin/inbox/delete", {
      method: "POST", body, cookie, headers: { "Content-Type": "text/plain", Origin: "https://status.oceanlive.org", "Sec-Fetch-Site": "same-site" },
    });
    expect(sibling.status).toBe(403);
    // not JSON, even from this origin
    expect((await call("/api/admin/inbox/delete", { method: "POST", body, cookie, headers: { "Content-Type": "text/plain", Origin: ORIGIN } })).status).toBe(400);
    expect(await env.RELEASES!.get(key)).not.toBeNull();
    const ok = await call("/api/admin/inbox/delete", { method: "POST", body, cookie, headers: { "Content-Type": "application/json", Origin: ORIGIN } });
    expect(ok.status).toBe(200);
    expect(await env.RELEASES!.get(key)).toBeNull();
  });
});
