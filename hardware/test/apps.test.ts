import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../src/index";

const ORIGIN = "https://hardware.oceanlive.org";
const KEY = "k".repeat(40);
const ID = "0123456789abcdef0123456789abcdef";

async function call(path: string, init: RequestInit = {}, extra: Record<string, string> = {}) {
  const ctx = createExecutionContext();
  const sha = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(KEY)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const res = await worker.fetch(new Request(`${ORIGIN}${path}`, init), { ...env, RELEASE_KEY_SHA256: sha, ...extra } as any, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

describe("app library", () => {
  it("lists and serves apps only to an approved library ID", async () => {
    const apk = Uint8Array.from([0x50, 0x4b, 3, 4, 9, 9]);
    const up = await call("/api/admin/apps?package=org.mozilla.firefox&label=Firefox&version=42", { method: "POST", body: apk, headers: { Authorization: `Bearer ${KEY}` } });
    expect(up.status).toBe(200);
    // a stored copy is hidden from an unapproved ID (the list is still answered) and its file refused
    const hidden = (await (await call(`/api/apps?id=${ID}`)).json()) as any;
    expect(hidden.apps).toEqual([]);
    expect((await call(`/api/apps/file?id=${ID}&package=org.mozilla.firefox`)).status).toBe(403);
    expect((await call(`/api/apps?id=nope`)).status).toBe(400);
    await env.RELEASES!.put(`apps-allow/${ID}`, "1");
    const list = (await (await call(`/api/apps?id=${ID}`)).json()) as any;
    expect(list.apps.map((a: any) => [a.package, a.version])).toEqual([["org.mozilla.firefox", 42]]);
    const f = await call(`/api/apps/file?id=${ID}&package=org.mozilla.firefox`);
    expect(new Uint8Array(await f.arrayBuffer())).toEqual(apk);
    expect((await call(`/api/apps/file?id=${"f".repeat(32)}&package=org.mozilla.firefox`)).status).toBe(403);
  });

  it("lists link entries that point to the maker's download to every library ID", async () => {
    const up = await call("/api/admin/apps?package=org.mozilla.firefox&label=Firefox&version=7&url=https%3A%2F%2Farchive.mozilla.org%2Ff.apk", { method: "POST", headers: { Authorization: `Bearer ${KEY}` } });
    expect(up.status).toBe(200);
    const list = (await (await call(`/api/apps?id=${ID}`)).json()) as any;
    expect(list.apps[0].url).toBe("https://archive.mozilla.org/f.apk");
    expect((await call("/api/admin/apps?package=a.b&version=1&url=http%3A%2F%2Fx", { method: "POST", headers: { Authorization: `Bearer ${KEY}` } })).status).toBe(400);
  });

  it("refuses uploads without the key and files that aren't APKs", async () => {
    expect((await call("/api/admin/apps?package=a.b&version=1", { method: "POST", body: "x", headers: { Authorization: "Bearer " + "x".repeat(40) } })).status).toBe(401);
    expect((await call("/api/admin/apps?package=a.b&version=1", { method: "POST", body: "nope", headers: { Authorization: `Bearer ${KEY}` } })).status).toBe(400);
  });
});
