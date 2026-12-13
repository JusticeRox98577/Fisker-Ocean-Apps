import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { Env, MailService } from "../src/env";
import worker from "../src/index";

const ORIGIN = "https://hardware.oceanlive.org";
let sent: { text: string }[] = [];
const mail: MailService = { send: async (n) => { sent.push(n); return { ok: true }; } };
let releases: unknown = null;
const testEnv = (): Env => ({ ...env, MAIL: mail, ...(releases ? { RELEASES: releases as R2Bucket } : {}) });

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

  it("counts only real reports against the shared daily budget", async () => {
    await env.DB.prepare("DELETE FROM counters WHERE key = 'probe:all'").run();
    for (let i = 0; i < 5; i++) expect((await post("junk", "7.7.7.7")).status).toBe(400);
    const row = await env.DB.prepare("SELECT count FROM counters WHERE key = 'probe:all'").first<{ count: number }>();
    expect(row).toBeNull();
    await env.DB.prepare("INSERT INTO counters (key, count, reset_at) VALUES ('probe:all', 199, ?1)").bind(Date.now() + 3600_000).run();
    expect((await post("junk", "6.6.6.6")).status).toBe(400);
    expect((await post("Nova Car Probe report x", "6.6.6.6")).status).toBe(200);
    expect((await post("Nova Car Probe report x", "6.6.6.6")).status).toBe(429);
    await env.DB.prepare("DELETE FROM counters WHERE key = 'probe:all'").run();
  });

  it("lists the newest reports when there are more than one page of them", async () => {
    // 2,500 stored reports, listed by R2 oldest first, a page of 1,000 at a time
    const keys = Array.from({ length: 2500 }, (_, i) => `probe/2026${String(1000000 + i).slice(1)}T000000Z-0000abcd.txt`);
    releases = {
      list: async (o: { cursor?: string; limit?: number }) => {
        const from = Number(o.cursor ?? 0);
        const page = keys.slice(from, from + (o.limit ?? 1000));
        const next = from + page.length;
        return { objects: page.map((key) => ({ key, size: 1, uploaded: new Date(0) })), truncated: next < keys.length, cursor: String(next) };
      },
    };
    try {
      const cookie = await signIn();
      const list = (await (await call("/api/admin/probe", { cookie })).json()) as { reports: { id: string }[] };
      expect(list.reports).toHaveLength(1000);
      expect(list.reports[0].id).toBe(keys[2499].slice(6, -4));
      expect(list.reports[999].id).toBe(keys[1500].slice(6, -4));
    } finally {
      releases = null;
    }
  });
});
