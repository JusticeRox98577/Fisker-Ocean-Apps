import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../src/index";

const ORIGIN = "https://hardware.oceanlive.org";
const KEY = "k".repeat(40);
const CAR = "0123456789abcdef0123456789abcdef";

async function call(path: string, init: RequestInit = {}) {
  const ctx = createExecutionContext();
  const sha = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(KEY)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const res = await worker.fetch(new Request(`${ORIGIN}${path}`, init), { ...env, RELEASE_KEY_SHA256: sha } as any, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}
const key = { Authorization: `Bearer ${KEY}` };

describe("remote diagnostics", () => {
  it("runs a command on an approved car and returns the output", async () => {
    expect((await call(`/api/admin/remote?id=${CAR}`, { method: "POST", body: "uptime", headers: key })).status).toBe(403);
    expect((await call(`/api/admin/remote/allow?id=${CAR}`, { method: "POST" })).status).toBe(401);
    expect((await call(`/api/admin/remote/allow?id=${CAR}`, { method: "POST", headers: key })).status).toBe(200);
    const q = (await (await call(`/api/admin/remote?id=${CAR}`, { method: "POST", body: "uptime", headers: key })).json()) as any;
    expect((await call(`/api/admin/remote?id=${CAR}&n=${q.n}`, { headers: key })).status).toBe(202);
    const job = (await (await call(`/api/remote/next?id=${CAR}`)).json()) as any;
    expect(job).toEqual({ n: q.n, command: "uptime" });
    expect((await call(`/api/remote/next?id=${CAR}`)).status).toBe(204);
    expect((await call(`/api/remote/result?id=${CAR}&n=${q.n}`, { method: "POST", body: "up 3 days" })).status).toBe(200);
    expect(await (await call(`/api/admin/remote?id=${CAR}&n=${q.n}`, { headers: key })).text()).toBe("up 3 days");
  });

  it("refuses cars that aren't approved, outputs for commands never given, and queuing without the key", async () => {
    const other = "f".repeat(32);
    expect((await call(`/api/remote/next?id=${other}`)).status).toBe(403);
    await call(`/api/admin/remote/allow?id=${CAR}`, { method: "POST", headers: key });
    expect((await call(`/api/remote/result?id=${CAR}&n=1700000000000`, { method: "POST", body: "x" })).status).toBe(404);
    expect((await call(`/api/admin/remote?id=${CAR}`, { method: "POST", body: "id" })).status).toBe(401);
  });
});
