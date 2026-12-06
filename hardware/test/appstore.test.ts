import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../src/index";

const ORIGIN = "https://hardware.oceanlive.org";
const KEY = "k".repeat(40);

async function call(path: string, init: RequestInit = {}) {
  const ctx = createExecutionContext();
  const sha = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(KEY)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const res = await worker.fetch(new Request(`${ORIGIN}${path}`, init), { ...env, RELEASE_KEY_SHA256: sha } as any, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

describe("app store catalog", () => {
  it("stores a catalog with the key and serves it to anyone", async () => {
    expect((await call("/api/store/catalog")).status).toBe(404);
    const body = JSON.stringify({ built: 1, apps: [{ p: "org.example", n: "Example" }] });
    expect((await call("/api/admin/store", { method: "POST", body })).status).toBe(401);
    expect((await call("/api/admin/store", { method: "POST", body, headers: { Authorization: "Bearer wrong-key-wrong-key-wrong-key-wrong" } })).status).toBe(401);
    const up = await call("/api/admin/store", { method: "POST", body, headers: { Authorization: `Bearer ${KEY}` } });
    expect(up.status).toBe(200);
    const got = (await (await call("/api/store/catalog")).json()) as any;
    expect(got.apps[0].p).toBe("org.example");
  });

  it("refuses something that isn't a catalog", async () => {
    const h = { Authorization: `Bearer ${KEY}` };
    expect((await call("/api/admin/store", { method: "POST", body: "nope", headers: h })).status).toBe(400);
    expect((await call("/api/admin/store", { method: "POST", body: '{"apps":[]}', headers: h })).status).toBe(400);
  });
});
