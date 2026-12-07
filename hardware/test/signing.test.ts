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

describe("signing keys", () => {
  it("stores and returns a key file only with the release key", async () => {
    const h = { Authorization: `Bearer ${KEY}` };
    expect((await call("/api/admin/signing?name=k.jks", { method: "PUT", body: "x" })).status).toBe(401);
    expect((await call("/api/admin/signing?name=k.jks", { method: "PUT", body: "secret", headers: h })).status).toBe(200);
    expect((await call("/api/admin/signing?name=k.jks")).status).toBe(401);
    expect(await (await call("/api/admin/signing?name=k.jks", { headers: h })).text()).toBe("secret");
    expect((await call("/api/admin/signing?name=../x", { headers: h })).status).toBe(400);
  });
});
