import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../src/index";

const ORIGIN = "https://hardware.oceanlive.org";
const KEY = "k".repeat(40);
let sha = "";
async function call(path: string, init: RequestInit = {}, extra: Record<string, unknown> = {}) {
  if (!sha) sha = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(KEY)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(path.startsWith("http") ? path : `${ORIGIN}${path}`, init), { ...env, RELEASE_KEY_SHA256: sha, ...extra } as any, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}
const FILE = "inbox/00112233445566aa/big.img";
const body = new Uint8Array(1000).map((_, i) => i % 251);
const link = (b: unknown, key = KEY) => call("/api/admin/inbox/link", { method: "POST", body: JSON.stringify(b),
  headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" } });

describe("inbox download links", () => {
  it("needs the release key and an existing file", async () => {
    await (env as any).RELEASES.put(FILE, body);
    expect((await link({ key: FILE }, "x".repeat(40))).status).toBe(401);
    expect((await link({ key: "inbox/00112233445566aa/none.img" })).status).toBe(404);
    expect((await link({ key: "releases/app.apk" })).status).toBe(400);
    expect((await link({ key: FILE, hours: 49 })).status).toBe(400);
    expect((await call("/api/admin/inbox/link", { headers: { Authorization: `Bearer ${KEY}` } })).status).toBe(405);
  });

  it("downloads the whole file and byte ranges, and refuses tampered or expired links", async () => {
    await (env as any).RELEASES.put(FILE, body);
    const r = await link({ key: FILE, hours: 2 });
    expect(r.status).toBe(200);
    const { url } = await r.json() as { url: string };
    const full = await call(url);
    expect(full.status).toBe(200);
    expect(new Uint8Array(await full.arrayBuffer())).toEqual(body);
    const part = await call(url, { headers: { Range: "bytes=100-199" } });
    expect(part.status).toBe(206);
    expect(part.headers.get("Content-Range")).toBe("bytes 100-199/1000");
    expect(new Uint8Array(await part.arrayBuffer())).toEqual(body.slice(100, 200));
    const tail = await call(url, { headers: { Range: "bytes=900-" } });
    expect(new Uint8Array(await tail.arrayBuffer())).toEqual(body.slice(900));
    expect((await call(url, { headers: { Range: "bytes=1000-" } })).status).toBe(416);
    const u = new URL(url);
    const other = new URL(url); other.searchParams.set("key", "inbox/00112233445566aa/other.img");
    expect((await call(other.toString())).status).toBe(403);
    const later = new URL(url); later.searchParams.set("exp", String(Number(u.searchParams.get("exp")) + 3600));
    expect((await call(later.toString())).status).toBe(403);
    const bad = new URL(url); bad.searchParams.set("sig", "0".repeat(64));
    expect((await call(bad.toString())).status).toBe(403);
    // the same link under a different server secret is useless
    expect((await call(url, {}, { RELEASE_KEY_SHA256: "f".repeat(64) })).status).toBe(403);
  });

  it("expires", async () => {
    await (env as any).RELEASES.put(FILE, body);
    const { url } = await (await link({ key: FILE, hours: 1 })).json() as { url: string };
    const u = new URL(url);
    const realNow = Date.now;
    Date.now = () => realNow() + 2 * 3600_000;
    try { expect((await call(u.toString())).status).toBe(410); } finally { Date.now = realNow; }
  });
});
