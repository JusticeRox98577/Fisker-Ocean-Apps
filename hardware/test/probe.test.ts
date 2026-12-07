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
  if (init.method === "POST") headers.set("Origin", ORIGIN);
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(`${ORIGIN}${path}`, { ...init, headers }), testEnv(), ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

async function signIn() {
  sent = [];
  await call("/api/admin/login", { method: "POST", body: "{}", headers: { "Content-Type": "application/json" } });
  const token = sent[0].text.match(/#login=([A-Za-z0-9_-]+)/)![1];
  const res = await call("/api/admin/session", { method: "POST", body: JSON.stringify({ token }), headers: { "Content-Type": "application/json" } });
  return res.headers.get("Set-Cookie")!.split(";")[0];
}

const post = (body: string, ip = "1.2.3.4") =>
  call("/api/box/probe", { method: "POST", body, headers: { "Content-Type": "text/plain", "CF-Connecting-IP": ip } });

describe("car probe reports", () => {
  it("keeps a report and gives it to the admin only", async () => {
    const res = await post("Nova Car Probe report 2026-12-06\nhello");
    expect(res.status).toBe(200);
    const { id } = (await res.json()) as { id: string };
    expect(id).toMatch(/^\d{8}T\d{6}Z-[0-9a-f]{8}$/);

    expect((await call("/api/admin/probe")).status).toBe(401);
    expect((await call(`/api/admin/probe/download?id=${id}`)).status).toBe(401);

    const cookie = await signIn();
    const list = (await (await call("/api/admin/probe", { cookie })).json()) as { reports: { id: string; size: number }[] };
    expect(list.reports.map((r) => r.id)).toContain(id);
    const file = await call(`/api/admin/probe/download?id=${id}`, { cookie });
    expect(file.status).toBe(200);
    expect(await file.text()).toBe("Nova Car Probe report 2026-12-06\nhello");
    expect((await call("/api/admin/probe/download?id=../releases/x", { cookie })).status).toBe(404);
  });

  it("refuses anything that is not a probe report", async () => {
    expect((await post("hello")).status).toBe(400);
    expect((await post("")).status).toBe(400);
    expect((await call("/api/box/probe")).status).toBe(405);
  });

  it("limits each network to 40 an hour", async () => {
    for (let i = 0; i < 40; i++) expect((await post("Nova Car Probe report x", "9.9.9.9")).status).toBe(200);
    expect((await post("Nova Car Probe report x", "9.9.9.9")).status).toBe(429);
    expect((await post("Nova Car Probe report x", "8.8.8.8")).status).toBe(200);
  });
});
